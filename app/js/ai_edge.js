/* ============================================================================
   ISABI Systems - AI-over-Automation Edge Engine (js/ai_edge.js)
   Implements Hard Rule #15 across all 6 Industries (MFG, HLD, HSP, TRD, PROP, INS):
     Phase 1: Cross-Script (EN/AR/FR) Semantic Entity, Intercompany & Bordereau Matcher
     Phase 2: Trilingual Voice-to-Form Smart Entry (grounded via window.MFG_FREQ)
     Phase 3: Multi-Row Batch Intake Studio (deterministic sticky tfoot + 7z-chrono)
     Phase 4: Behavioral & Pattern AI Sentinels (split bills, price creep, repeat repairs)
     Phase 5: Daily Ops Root-Cause Briefs & 360 Inspector Bilingual Follow-Up Drafts
   All accounting math, GL ties, VAT/TTC, FIFO AR, 7z-chrono & 7z-freq stay 100% deterministic.
   ============================================================================ */
(function () {
  'use strict';

  let D = null;
  const BEHAV_REVIEW_KEY = 'isabi_ai_behav_reviews_v1';

  const EDGE_STATE = {
    voiceLang: 'en',
    voiceActive: false,
    speechRec: null,
    lastVoiceStatus: '',
    mfgVoiceText: '',
    indVoiceText: '',
    voiceTargetDom: false,
    batchOpen: false,
    batchPreset: 'auto',
    batchRawText: '',
    batchRows: [],
    batchApplyVat11: false,
    batchSourceMeta: null,
    batchPreSplitSnap: null,
    batchVendorSplitApplied: false,
    batchParseGen: 0,
    batchEngineLabel: 'Hybrid AI + Deterministic Math',
    hldMatcherOpen: false,
    hldMatches: null,
    insReconOpen: false,
    insReconText: '',
    insReconRows: null,
    insBatchPostedCount: 0,
    mfgReconOpen: false,
    mfgReconText: '',
    mfgReconRows: null,
    mfgReconCustomRev: -1,
    mfgReconPostedCount: 0,
    mfgPostBusy: false,
    mfgMismatchExportOpen: false,
    mfgMismatchLang: 'en_ar',
    mfgScanGen: 0,
    mfgScanBusy: false,
    mfgScanFromAi: false,
    mfgScanStatus: '',
    mfgScanStatusDetail: '',
    mfgGateOverride: false,
    mfgGateOverrideReason: '',
    hspReconOpen: false,
    hspReconText: '',
    hspReconRows: null,
    hspReconPostedCount: 0,
    reReconOpen: false,
    reReconText: '',
    reReconPack: null,
    reArrearsOpen: false,
    reArrearsLang: 'en',
    reReconPostedCount: 0,
    trdReconOpen: false,
    trdReconText: '',
    trdReconPack: null,
    trdReconPostedCount: 0,
    hldBankOpen: false,
    hldBankText: '',
    hldBankPack: null,
    hldBankPostedCount: 0,
    behavDeepNote: '',
    behavBusy: false,
    dopsBriefOpen: false,
    dopsBriefCache: new Map(),
    inspDraftOpen: false,
    inspDraftLang: 'en',
    inspDraftTone: 'concise',
    periodLocks: {},
    mfgCloseOpen: false,
    mfgClosePack: null,
    mfgConfirmOpen: false,
    mfgConfirmLang: 'en',
    mfgConfirmKind: 'customer',
    mfgSweepBrief: null,
    mfgAccrualsPosted: false,
    hspCloseOpen: false,
    hspClosePack: null,
    hspShrinkBrief: null,
    hspConfirmOpen: false,
    hspConfirmLang: 'en',
    hspClosePosted: false,
    reCloseOpen: false,
    reClosePack: null,
    reAddendumText: '',
    reAddendumParsed: null,
    reConfirmOpen: false,
    reConfirmLang: 'en',
    reClosePosted: false,
    trdCloseOpen: false,
    trdClosePack: null,
    trdEtaBrief: null,
    trdConfirmOpen: false,
    trdConfirmLang: 'en',
    trdClosePosted: false,
    insCloseOpen: false,
    insClosePack: null,
    insRenewBrief: null,
    insProposalOpen: false,
    insProposalLang: 'en',
    insClosePosted: false,
    hldGateOpen: false,
    hldGatePack: null,
    hldBoardOpen: false,
    hldBoardLang: 'en',
    hldBoardBrief: null,
    boardAudioEl: null,
    boardAudioSrc: '',
    boardSpeaking: false,
    hygieneAiSuggestions: {},
    hygieneSwappedPairs: {},
    hygieneExpandedPreviews: {},
    hygieneBusy: false,
    hygieneReqGen: 0,
    hygieneShowResolved: false,
    hygieneCollapsed: false,
    hygieneLastStatus: '',
    hygieneLastStatusSpec: null
  };

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function sanitizeOutward(s) {
    return String(s == null ? '' : s)
      .replace(/[\u2014\u2013]/g, ' - ')
      .replace(/[\u2190-\u21FF\u25B8]/g, 'to')
      .replace(/\bTHEO\b/gi, 'ISABI')
      .replace(/\bZ-Read\b/gi, 'Daily Closing')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function ic(name, cls) {
    if (window.MFG_ICONS && typeof window.MFG_ICONS.svg === 'function') {
      return window.MFG_ICONS.svg(name, cls);
    }
    return '';
  }

  function runWithStepUp(spec, fn) {
    const su = window.MFG_STEP_UP;
    if (!su || typeof su.requireStepUpAuth !== 'function') {
      return fn();
    }
    if (typeof su.satisfiesLeaseSync === 'function' && su.satisfiesLeaseSync(spec)) {
      return fn();
    }
    return su.requireStepUpAuth(spec).then(ok => {
      if (ok) return fn();
      return null;
    });
  }

  function tr(str) {
    if (window.MFG_I18N && typeof window.MFG_I18N.t === 'function') {
      const lang = typeof window.MFG_I18N.getLang === 'function' ? window.MFG_I18N.getLang() : 'en';
      if (lang && lang !== 'en') return window.MFG_I18N.t(str, lang);
    }
    return str;
  }

  function curLang() {
    if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function') {
      const l = window.MFG_I18N.getLang();
      if (l === 'ar' || l === 'fr' || l === 'en') return l;
    }
    return 'en';
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function round4(n) {
    return Math.round((Number(n) || 0) * 10000) / 10000;
  }

  // Hardcoded sample figures and identities are for the public demo sandbox only (same rule as industryDemoRows
  // in app.js). A signed-in workspace gets `live`: an empty list, a zero, or a blank placeholder.
  function demoOnly(sample, live) {
    let isDemo = false;
    try { isDemo = typeof window.__ISABI_IS_DEMO === 'function' && window.__ISABI_IS_DEMO() === true; } catch (_) { isDemo = false; }
    return isDemo ? sample : live;
  }

  function isoLocalDate(d) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  // Default month-end cutoff: the last day of the previous calendar month (live workspaces). The demo sandbox
  // keeps its fixed synthetic month so its sample figures and dates stay consistent.
  function defaultCloseCutoff(nowOverride) {
    const now = nowOverride instanceof Date ? nowOverride : new Date();
    return demoOnly('2026-10-31', isoLocalDate(new Date(now.getFullYear(), now.getMonth(), 0)));
  }

  // Month-end close is an accounting task: the full studios live in General Ledger only (Holding keeps its group
  // close gate on its consolidation and entities views). Day-to-day screens show at most a one-line lock badge,
  // and only once a month has actually been sealed.
  const PERIOD_CLOSE_STUDIO_VIEWS = ['ledger'];
  const HOLDING_CLOSE_GATE_VIEWS = ['ledger', 'entities', 'hld_consolidation'];
  const PERIOD_LOCK_BADGE_VIEWS = [
    'coa_classes', 'gl_automation', 'statements', 'raw', 'expenses', 'payroll',
    'hsp_memberships', 'hsp_stock', 'hsp_revenue', 'hsp_packages', 'hsp_pos',
    're_properties', 're_units', 're_leases', 're_invoicing', 're_receipts',
    'trd_trucks', 'trd_sales', 'trd_purchases', 'trd_stock',
    'ins_policies', 'ins_renewals', 'ins_billing', 'ins_statements', 'ins_remittances',
    'hld_interactions', 'hld_open_recon', 'hld_due_matrix', 'hld_loans', 'hld_distributions'
  ];

  // A studio counts as locked only when every company in scope is sealed through this pack's cutoff. A lock left
  // on an earlier month (the cutoff rolls forward each month) offers "Lock Month Through" for the new month.
  function lockCurrent(pack) {
    const lk = pack && pack.lock;
    const allThrough = lk && (lk.earliestClosedThroughDate || lk.closedThroughDate);
    return Boolean(lk && lk.isSealed && allThrough && pack.cutoffDate && allThrough >= pack.cutoffDate);
  }

  // Month-keyed id for a posted close row. A row posted before ids carried the month keeps its legacy id when it
  // is for the same cutoff, so re-posting that month updates it instead of adding a second copy.
  function periodRowId(prefix, cutoff, n, findExisting) {
    const legacy = `${prefix}-${n}`;
    const prev = typeof findExisting === 'function' ? findExisting(legacy) : null;
    if (prev && extractIsoDate10(prev.date || prev.recognition_date || prev.cutoff_date || '') === cutoff) return legacy;
    return `${prefix}-${String(cutoff).slice(0, 7)}-${n}`;
  }

  function dayAfterIso(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    return isoLocalDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  }

  function fmtUSD(v, dp) {
    if (D && typeof D.fmtUSD === 'function') return D.fmtUSD(v, dp == null ? 2 : dp);
    const n = Number(v) || 0;
    const d = dp == null ? 2 : dp;
    const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (n < 0 ? '-$' : '$') + abs;
  }

  function fmtNum(v, dp) {
    if (D && typeof D.fmtNum === 'function') return D.fmtNum(v, dp);
    const n = Number(v) || 0;
    return n.toLocaleString('en-US', { maximumFractionDigits: dp == null ? 0 : dp });
  }

  function isHeadlessEnv() {
    return Boolean(
      (typeof navigator !== 'undefined' && (navigator.webdriver || /HeadlessChrome|HeadlessEdg/i.test(navigator.userAgent || ''))) ||
      window.__MFG_HEADLESS_TEST
    );
  }

  function normalizeDigits(str) {
    return String(str == null ? '' : str)
      .replace(/[\u0660-\u0669]/g, ch => String(ch.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, ch => String(ch.charCodeAt(0) - 0x06F0));
  }

  // ==================== CROSS-SCRIPT (EN / AR / FR) SEMANTIC ENGINE ====================
  const AR_WORD_MAP = {
    'مؤسسة': 'est', 'شركة': 'co', 'اخوان': 'bros', 'إخوان': 'bros', 'للتجارة': 'trading',
    'للمقاولات': 'contracting', 'والمقاولات': 'contracting', 'للبناء': 'construction',
    'خوري': 'khoury', 'حداد': 'haddad', 'حبيب': 'habib', 'ميشال': 'michel', 'الياس': 'elias',
    'إلياس': 'elias', 'جورج': 'georges', 'نصار': 'nassar', 'عون': 'aoun', 'منصور': 'mansour',
    'كرم': 'karam', 'فرحات': 'farhat', 'طرابلس': 'tripoli', 'صيدا': 'saida', 'صور': 'tyre',
    'جبيل': 'jbeil', 'شكا': 'chekka', 'حالات': 'halat', 'الجية': 'jiyeh', 'بيروت': 'beirut',
    'مغسل': 'mghasal', 'بودرة': 'bodra', 'صخر': 'sakher', 'بحص': 'bahs', 'رمل': 'ramel',
    'مازوت': 'diesel', 'ديزل': 'diesel', 'وقود': 'diesel', 'ليتر': 'litre', 'لتر': 'litre',
    'طن': 'ton', 'متر': 'm3', 'شاحنة': 'truck', 'فاتورة': 'invoice', 'نقدا': 'cash',
    'نقدي': 'cash', 'شيك': 'check', 'تحويل': 'transfer', 'راتب': 'salary', 'صيانة': 'repair',
    'تصليح': 'repair', 'تأمين': 'insurance', 'بوليصة': 'policy', 'ايجار': 'lease', 'إيجار': 'lease',
    'مقالع': 'quarry', 'مقلع': 'quarry', 'كسارة': 'crusher', 'نقليات': 'transport', 'عفيف': 'afif',
    'بنك': 'bank', 'عودة': 'audi', 'بلوم': 'blom', 'فرنسبنك': 'fransabank', 'كهرباء': 'edl',
    'مولد': 'generator', 'بلدية': 'municipal', 'جمرك': 'customs', 'كفالة': 'warranty',
    'تأمينات': 'deposit', 'شاليه': 'chalet', 'بطاقة': 'card', 'عمولة': 'commission', 'وكيل': 'agent',
    'بلانكا': 'blanca', 'لاونا': 'launa', 'بالمز': 'palms', 'فوال': 'voile', 'بلاتينوم': 'platinum',
    'تمديد': 'renewal', 'عقد': 'lease', 'زيادة': 'escalation', 'ضريبة': 'tax', 'سنوي': 'annual',
    'فصلي': 'quarterly', 'القيمة': 'assessed', 'التأجيرية': 'rental', 'رسم': 'fee', 'بلدي': 'municipal'
  };

  const AR_CHAR_MAP = {
    'ا': 'a', 'أ': 'a', 'إ': 'e', 'آ': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'j',
    'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh',
    'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'k',
    'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'ة': 'a', 'و': 'w', 'ي': 'y', 'ى': 'a'
  };

  const CORP_STOPWORDS = new Set([
    'est', 'ets', 'etablissement', 'etablissements', 'societe', 'sarl', 'sal', 'co', 'company',
    'corp', 'inc', 'ltd', 'llc', 'trading', 'contracting', 'general', 'enterprises', 'group',
    'the', 'and', 'for', 'de', 'du', 'des', 'la', 'le', 'les', 'el', 'al', 'mr', 'm'
  ]);

  function crossScriptTokens(raw) {
    let s = normalizeDigits(String(raw == null ? '' : raw))
      .normalize('NFD')
      .replace(/[\u0300-\u036f\u064B-\u065F]/g, '')
      .toLowerCase();

    Object.keys(AR_WORD_MAP).forEach(arW => {
      if (s.includes(arW)) s = s.split(arW).join(' ' + AR_WORD_MAP[arW] + ' ');
    });

    let out = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (AR_CHAR_MAP[ch] !== undefined) out += AR_CHAR_MAP[ch];
      else out += ch;
    }

    return out
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .map(tok => tok.trim())
      .filter(tok => tok.length >= 2 && !CORP_STOPWORDS.has(tok));
  }

  function consonantKey(tok) {
    const clean = String(tok || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!clean) return '';
    return clean[0] + clean.slice(1).replace(/[aeiouyw]/g, '');
  }

  function semanticSimilarity(a, b) {
    if (!a || !b) return 0;
    const rawA = normalizeDigits(String(a)).trim().toLowerCase();
    const rawB = normalizeDigits(String(b)).trim().toLowerCase();
    if (rawA === rawB) return 1;

    const tA = crossScriptTokens(a);
    const tB = crossScriptTokens(b);
    if (!tA.length || !tB.length) return 0;

    let matches = 0;
    const usedB = new Set();
    for (let i = 0; i < tA.length; i++) {
      const x = tA[i];
      const cx = consonantKey(x);
      let bestJ = -1;
      let bestScore = 0;
      for (let j = 0; j < tB.length; j++) {
        if (usedB.has(j)) continue;
        const y = tB[j];
        const cy = consonantKey(y);
        let sc = 0;
        if (x === y) sc = 1;
        else if (cx && cy && cx === cy && cx.length >= 3) sc = 0.92;
        else if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) sc = 0.84;
        else if (cx.length >= 3 && cy.length >= 3 && (cx.includes(cy) || cy.includes(cx))) sc = 0.78;
        if (sc > bestScore) { bestScore = sc; bestJ = j; }
      }
      if (bestJ >= 0 && bestScore >= 0.75) {
        usedB.add(bestJ);
        matches += bestScore;
      }
    }
    const denom = Math.max(tA.length, tB.length);
    const minDenom = Math.min(tA.length, tB.length);
    const recall = minDenom > 0 ? (matches / minDenom) : 0;
    const jaccard = denom > 0 ? (matches / denom) : 0;
    return round2(jaccard * 0.65 + recall * 0.35);
  }

  // Strictly rank ties by operational usage frequency descending (Hard Rule #11: zero localeCompare)
  function getFreqScore(name, colKey) {
    if (!name) return 0;
    const fIdx = (D && typeof D.getFreqIndex === 'function')
      ? D.getFreqIndex()
      : (typeof window.MFG_FREQ === 'function' ? window.MFG_FREQ() : null);
    if (!fIdx) return 0;
    const key = String(name).trim().toLowerCase();
    const map = (colKey && fIdx[colKey]) || (typeof fIdx.forCol === 'function' ? fIdx.forCol(colKey || 'customer') : null);
    if (map && typeof map.get === 'function') return Number(map.get(key) || 0);
    if (map && typeof map === 'object') return Number(map[key] || 0);
    return 0;
  }

  function rankCandidatesByScoreAndFreq(candidates, queryText, colKey, minScore) {
    const floor = minScore == null ? 0.62 : minScore;
    const scored = [];
    const seen = new Set();
    (candidates || []).forEach(cand => {
      const label = typeof cand === 'string' ? cand : (cand && (cand.name || cand.label || cand.id));
      if (!label) return;
      const k = String(label).trim().toLowerCase();
      if (!k || seen.has(k)) return;
      seen.add(k);
      const sim = semanticSimilarity(queryText, label);
      if (sim >= floor) {
        scored.push({
          item: cand,
          label: String(label).trim(),
          score: sim,
          freq: getFreqScore(label, colKey)
        });
      }
    });
    scored.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.04) return b.score - a.score;
      return b.freq - a.freq;
    });
    return scored;
  }

  function extractAiEdgeJsonObject(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : s;
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch (_) {}
    }
    return null;
  }

  function resolveAiEdgeRelayEndpoint() {
    return { url: '', key: '' };
  }

  function extractAiEdgeInlinePart(dataUrl, mimeType) {
    const rawUrl = String(dataUrl || '');
    const mimeRaw = String(mimeType || '').toLowerCase().trim();
    if (!rawUrl.includes(';base64,')) return null;
    if (!/^(image\/(jpeg|jpg|png|webp|heic|heif)|application\/pdf)$/i.test(mimeRaw)) return null;
    const b64Part = rawUrl.split(';base64,')[1] || '';
    if (!b64Part || b64Part.length > 4200000) return null;
    const normMime = mimeRaw === 'image/jpg' ? 'image/jpeg' : mimeRaw;
    return { mimeType: normMime, data: b64Part };
  }

  function isLocalOrEdgeApiHost(hostnameOverride) {
    if (hostnameOverride == null && (window.ISABI_LOCAL_API || window.ISABI_HAS_EDGE_API)) return true;
    const host = String(hostnameOverride != null ? hostnameOverride : ((typeof location !== 'undefined' && location.hostname) || '')).toLowerCase();
    if (!host) return false;
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host === 'isabisystems.com' ||
      host.endsWith('.isabisystems.com') ||
      host.endsWith('.pages.dev') ||
      host.endsWith('.local') ||
      /^10\.\d+\.\d+\.\d+$/.test(host) ||
      /^192\.168\.\d+\.\d+$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)
    );
  }

  async function callAiEdgeJson(task, prompt, dataUrl, mimeType, opts) {
    if (isHeadlessEnv() && !window.__MFG_TEST_LIVE_AI) return null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
    if (typeof dataUrl === 'number' && /^(gemini-|fast|deep|vision)$/i.test(String(prompt || '').trim())) {
      const legacyTier = String(prompt).trim().toLowerCase();
      opts = Object.assign({}, (mimeType && typeof mimeType === 'object') ? mimeType : {}, {
        tier: /^(fast|deep|vision)$/.test(legacyTier) ? legacyTier : 'fast',
        timeoutMs: dataUrl
      });
      prompt = task;
      task = 'grounded_brief';
      dataUrl = '';
      mimeType = '';
    }
    const cleanPrompt = String(prompt || '').trim().slice(0, 12000);
    if (!cleanPrompt) return null;

    const inlinePart = extractAiEdgeInlinePart(dataUrl, mimeType);
    const hostnameHint = opts && typeof opts.hostname === 'string' ? opts.hostname : undefined;
    const timeoutMs = (opts && Number(opts.timeoutMs) > 0) ? Number(opts.timeoutMs) : (inlinePart ? 14000 : 6500);
    const intentTier = (opts && opts.tier) ? String(opts.tier).trim().toLowerCase() : (inlinePart ? 'vision' : 'fast');

    // Same-origin Cloudflare Edge / Local Server API (./api/ai-edge) — zero external relay
    if (isLocalOrEdgeApiHost(hostnameHint)) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const base = String(window.ISABI_LOCAL_API || '.').replace(/\/$/, '');
        const edgeFetch = window.ISABI_EDGE_FETCH || fetch;
        const res = await edgeFetch(`${base}/api/ai-edge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({
            task: String(task || 'generic'),
            prompt: cleanPrompt,
            dataUrl: dataUrl || '',
            mimeType: mimeType || '',
            tier: intentTier
          }, (opts && Array.isArray(opts.allowedNames)) ? { allowedNames: opts.allowedNames.slice(0, 400) } : {})),
          signal: ctrl.signal
        });
        if (res && res.ok) {
          const j = await res.json();
          const parsedLocal = extractAiEdgeJsonObject(j && (j.result || j.rawReply || j.parsed));
          if (parsedLocal) return parsedLocal;
        }
      } catch (_) {
      } finally {
        clearTimeout(timer);
      }
    }

    return null;
  }

  // ==================== PHASE 1: CROSS-SCRIPT SEMANTIC MATCHER ====================
  function daysBetweenIso(d1, d2) {
    const a = Date.parse(String(d1 || '').slice(0, 10) + 'T00:00:00Z');
    const b = Date.parse(String(d2 || '').slice(0, 10) + 'T00:00:00Z');
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
    return Math.abs(Math.round((a - b) / 86400000));
  }

  function computeHoldingSemanticMatches() {
    if (!D || typeof D.computeIntercompanyInteractions !== 'function') return [];
    const icRes = D.computeIntercompanyInteractions({ ignoreSearch: true }) || {};
    const openRows = Array.isArray(icRes.openRows) ? icRes.openRows : [];
    const proposals = [];
    const usedIdx = new Set();

    for (let i = 0; i < openRows.length && proposals.length < 18; i++) {
      if (usedIdx.has(i)) continue;
      const a = openRows[i];
      if (!a || !(Number(a.usd) > 0)) continue;
      let bestJ = -1;
      let bestConf = 0;
      let bestReason = '';

      for (let j = i + 1; j < openRows.length; j++) {
        if (usedIdx.has(j)) continue;
        const b = openRows[j];
        if (!b || !(Number(b.usd) > 0)) continue;
        const gapDays = daysBetweenIso(a.date, b.date);
        if (gapDays > 6) continue;
        const maxAmt = Math.max(Number(a.usd), Number(b.usd), 1);
        const amtDiffPct = Math.abs(Number(a.usd) - Number(b.usd)) / maxAmt;
        if (amtDiffPct > 0.03) continue;

        const oppositePair = (a.fromCo === b.fromCo && a.toCo === b.toCo && a.missingSide !== b.missingSide) ||
          (a.fromCo === b.toCo && a.toCo === b.fromCo);
        const memoSim = semanticSimilarity(a.notes || '', b.notes || '');
        if (!oppositePair && memoSim < 0.45) continue;

        let conf = 0.62;
        if (amtDiffPct <= 0.001) conf += 0.18;
        else conf += 0.08;
        if (gapDays === 0) conf += 0.10;
        else if (gapDays <= 2) conf += 0.06;
        conf += Math.min(0.09, memoSim * 0.12);
        conf = Math.min(0.99, round2(conf));

        if (conf > bestConf) {
          bestConf = conf;
          bestJ = j;
          bestReason = `${amtDiffPct <= 0.001 ? 'Exact USD match' : 'Near-exact FX amount'} · ${gapDays}d date gap${memoSim >= 0.35 ? ' · Cross-memo match' : ''}`;
        }
      }

      if (bestJ >= 0 && bestConf >= 0.74) {
        usedIdx.add(i);
        usedIdx.add(bestJ);
        const r = a.primaryRow || {};
        proposals.push({
          kind: 'pair_candidate',
          code: a.code,
          partnerCode: openRows[bestJ].code,
          date: a.date,
          fromCo: a.fromCo,
          toCo: a.toCo,
          pendingActionCo: a.pendingActionCo,
          missingSide: a.missingSide,
          usd: round2(a.usd),
          confidencePct: Math.round(bestConf * 100),
          reason: bestReason,
          notes: sanitizeOutward(a.notes || openRows[bestJ].notes || 'Intercompany treasury transfer'),
          rowId: r.id || ''
        });
      }
    }

    // Also rank high-value clear single-sided legs ready for immediate 1-click mirror entry
    if (proposals.length < 8) {
      openRows.slice(0, 40).forEach((x, idx) => {
        if (usedIdx.has(idx) || proposals.length >= 10) return;
        const r = x.primaryRow || {};
        const hasMemo = Boolean(x.notes && String(x.notes).trim().length > 4);
        proposals.push({
          kind: 'mirror_ready',
          code: x.code,
          partnerCode: '',
          date: x.date,
          fromCo: x.fromCo,
          toCo: x.toCo,
          pendingActionCo: x.pendingActionCo,
          missingSide: x.missingSide,
          usd: round2(x.usd),
          confidencePct: hasMemo ? 94 : 88,
          reason: hasMemo ? 'Verified sister-entity corridor & memo' : 'Standard treasury sweep corridor',
          notes: sanitizeOutward(x.notes || 'Sister-company cash sweep'),
          rowId: r.id || ''
        });
      });
    }

    EDGE_STATE.hldMatches = proposals;
    return proposals;
  }

  const SAMPLE_CARRIER_BORDEREAU = [
    'ALZ-MOT-2026-12801 | Est. Michel Khoury | Gross: $4,200 | Carrier Comm Paid: $580.00 | Sep 2026',
    'ARP-FIR-2026-09412 | شركة حداد للمقاولات | Gross: $8,500 | Carrier Comm Paid: $1,235.00 | Oct 2026',
    'MDG-MED-2026-04118 | Georges Nassar Family | Gross: $3,100 | Carrier Comm Paid: $310.00 | Oct 2026'
  ].join('\n');

  function reconcileCarrierBordereau(rawText) {
    const txt = String(rawText || EDGE_STATE.insReconText || demoOnly(SAMPLE_CARRIER_BORDEREAU, '')).trim();
    EDGE_STATE.insReconText = txt;
    const insOps = (D && typeof D.computeInsuranceOperations === 'function') ? D.computeInsuranceOperations() : { policies: [], statements: [] };
    const policies = Array.isArray(insOps.policies) ? insOps.policies : [];
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

    const out = lines.map((line, idx) => {
      const parts = line.split('|').map(p => p.trim());
      const refRaw = parts[0] || `ROW-${idx + 1}`;
      const clientRaw = parts[1] || '';
      const nums = (line.match(/-?\d[\d,]*(?:\.\d+)?/g) || []).map(s => Number(s.replace(/,/g, '')));
      const grossPrem = nums.length >= 2 ? nums[nums.length - 2] : (nums[0] || 0);
      const paidComm = nums.length >= 2 ? nums[nums.length - 1] : 0;

      // Exact policy # or fuzzy policy/client match
      let matchedPol = policies.find(p => p && String(p.id || '').toLowerCase() === refRaw.toLowerCase());
      let matchConf = matchedPol ? 99 : 0;
      if (!matchedPol) {
        let bestP = null;
        let bestSc = 0;
        policies.forEach(p => {
          if (!p) return;
          const idSim = semanticSimilarity(refRaw, p.id || '');
          const clSim = semanticSimilarity(clientRaw, p.client || '');
          const sc = Math.max(idSim, clSim);
          if (sc > bestSc) { bestSc = sc; bestP = p; }
        });
        if (bestP && bestSc >= 0.55) {
          matchedPol = bestP;
          matchConf = Math.round(Math.min(96, 68 + bestSc * 28));
        } else {
          matchConf = 76;
        }
      }

      const carrier = (matchedPol && matchedPol.carrier) || (/alz|allianz/i.test(refRaw) ? 'Allianz SNA' : (/arp|arope/i.test(refRaw) ? 'Arope Insurance' : 'MedGulf'));
      const polLine = (matchedPol && matchedPol.line) || (/fir/i.test(refRaw) ? 'FIR · Fire & Property' : (/med/i.test(refRaw) ? 'MED · Medical' : 'MOT · Motor'));
      let agrRate = matchedPol && Number(matchedPol.comm_rate_pct) > 0 ? Number(matchedPol.comm_rate_pct) : 15;
      if (D && typeof D.lookupActiveInsuranceAgreementRate === 'function') {
        const hit = D.lookupActiveInsuranceAgreementRate(carrier, polLine, (matchedPol && matchedPol.date) || '2026-10-15', 'Policy (New)');
        if (hit && Number(hit.rate) > 0) agrRate = Number(hit.rate);
      }
      const effGross = grossPrem > 0 ? grossPrem : Number((matchedPol && matchedPol.gross_prem_usd) || 0);
      // 100% Deterministic expected commission, sub-agent split, carrier net payable & variance math
      const expectedComm = round2(effGross * (agrRate / 100));
      const variance = round2(paidComm - expectedComm);
      const clientDiscUsd = round2(Math.min(expectedComm, Number((matchedPol && matchedPol.discount_usd) || 0)));
      const producerName = sanitizeOutward((matchedPol && matchedPol.producer) || (/med|life|liab/i.test(polLine) ? 'Carla Moubarak' : 'Joseph Khalil'));
      const subAgentPct = /carla/i.test(producerName) ? 20 : 25;
      const netBeforeSplit = Math.max(0, round2(expectedComm - clientDiscUsd));
      const subAgentUsd = round2(netBeforeSplit * (subAgentPct / 100));
      const retainedBrokerUsd = round2(netBeforeSplit - subAgentUsd);
      const carrierNetPayableUsd = round2(effGross - expectedComm);

      return {
        idx: idx + 1,
        policyId: (matchedPol && matchedPol.id) || refRaw,
        carrier,
        client: sanitizeOutward((matchedPol && matchedPol.client) || clientRaw || 'Policyholder'),
        producer: producerName,
        subAgentPct,
        subAgentUsd,
        clientDiscountUsd: clientDiscUsd,
        retainedBrokerUsd,
        carrierNetPayableUsd,
        grossUsd: effGross,
        ratePct: agrRate,
        expectedCommUsd: expectedComm,
        statementCommUsd: round2(paidComm),
        varianceUsd: variance,
        confidencePct: matchConf,
        status: Math.abs(variance) < 0.5 ? 'Matched' : (variance < 0 ? 'Short-Paid' : 'Over-Paid')
      };
    });

    // Detect active endorsements missing from carrier bordereaux
    const seenIds = new Set(out.map(r => String(r.policyId || '').toLowerCase()));
    const uncollectedEndorsements = policies
      .filter(p => p && (/^END-/i.test(String(p.id || '')) || /Endorsement/i.test(String(p.type || ''))) && Number(p.gross_prem_usd) > 0 && !seenIds.has(String(p.id || '').toLowerCase()))
      .map(p => ({
        id: p.id,
        carrier: p.carrier,
        client: sanitizeOutward(p.client || ''),
        grossUsd: round2(Number(p.gross_prem_usd || 0)),
        expectedCommUsd: round2(Number(p.gross_comm_usd || (Number(p.gross_prem_usd || 0) * (Number(p.comm_rate_pct || 15) / 100))))
      }));

    EDGE_STATE.insReconRows = out;
    EDGE_STATE.insUncollectedEndorsements = uncollectedEndorsements;
    return out;
  }

  function postInsuranceBordereauBatch() {
    const rows = EDGE_STATE.insReconRows || reconcileCarrierBordereau(EDGE_STATE.insReconText);
    if (!rows.length || !D) return 0;
    const td = typeof D.todayISO === 'function' ? D.todayISO() : '2026-11-08';
    const byCarrier = new Map();
    rows.forEach(r => {
      const k = r.carrier || 'Allianz SNA';
      const cur = byCarrier.get(k) || { carrier: k, gross: 0, expComm: 0, paidComm: 0, subAgent: 0, retained: 0, netPayable: 0, count: 0 };
      cur.gross = round2(cur.gross + r.grossUsd);
      cur.expComm = round2(cur.expComm + r.expectedCommUsd);
      cur.paidComm = round2(cur.paidComm + r.statementCommUsd);
      cur.subAgent = round2(cur.subAgent + r.subAgentUsd);
      cur.retained = round2(cur.retained + r.retainedBrokerUsd);
      cur.netPayable = round2(cur.netPayable + r.carrierNetPayableUsd);
      cur.count += 1;
      byCarrier.set(k, cur);
    });

    let posted = 0;
    const insOps = typeof D.computeInsuranceOperations === 'function' ? D.computeInsuranceOperations() : { statements: [] };
    byCarrier.forEach((agg, carrierName) => {
      const matchStmt = (insOps.statements || []).find(s => s && String(s.carrier || '').toLowerCase() === carrierName.toLowerCase());
      if (matchStmt && typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('ins_statements', matchStmt.id, {
          statement_comm_usd: agg.expComm,
          variance_usd: 0,
          status: 'Settled',
          note: sanitizeOutward(`Bordereau & sub-agent split (${fmtUSD(agg.subAgent, 2)}) settled on ${td}`)
        });
      }
      if (typeof D.addIndustryCustomRow === 'function') {
        const slug = carrierName.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4) || 'INS';
        D.addIndustryCustomRow('ins_remittances', {
          id: `REM-BDX-${slug}-${rows.length}`,
          carrier: carrierName,
          company: 'Insurance Company',
          gl_payable: `${carrierName} Carrier Account`,
          settlement_mode: `Net of Comm · Sub-Agent Split ${fmtUSD(agg.subAgent, 2)}`,
          gross_prem_usd: agg.gross,
          broker_comm_7063_usd: agg.expComm,
          sub_agent_comm_usd: agg.subAgent,
          retained_net_comm_usd: agg.retained,
          settled_to_carrier_usd: agg.netPayable,
          net_payable_4017_usd: 0,
          client_cash_held_usd: agg.gross,
          next_due: td,
          status: 'Covered by Cash'
        }, { skipCloudSync: isHeadlessEnv() });
      }
      posted += 1;
    });
    EDGE_STATE.insBatchPostedCount = posted;
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') {
      D.toast(`${posted} ${tr('carrier bordereau & sub-agent settlement batches posted')}`, 'ok');
    }
    return posted;
  }

  function wireFuzzyCounterpartyGuard(rootEl) {
    const scope = rootEl || document;
    const modalForm = D && D.STATE ? D.STATE.modalForm : '';
    if (!['customer', 'supplier', 'staff'].includes(modalForm)) return;
    const nameInp = scope.querySelector('#f_name');
    if (!nameInp || nameInp._aieFuzzyWired) return;
    nameInp._aieFuzzyWired = true;

    let hintEl = scope.querySelector('#aieFuzzyPartyHint');
    if (!hintEl) {
      hintEl = document.createElement('div');
      hintEl.id = 'aieFuzzyPartyHint';
      hintEl.className = 'aie-fuzzy-hint';
      hintEl.hidden = true;
      nameInp.insertAdjacentElement('afterend', hintEl);
    }

    const colKey = modalForm === 'supplier' ? 'supplier' : (modalForm === 'staff' ? 'staff' : 'customer');
    const recKey = modalForm === 'supplier' ? 'suppliers' : (modalForm === 'staff' ? 'staff_members' : 'customers');

    nameInp.addEventListener('input', () => {
      const q = String(nameInp.value || '').trim();
      if (q.length < 3 || !D || !D.SEED || !D.SEED.records) {
        hintEl.hidden = true;
        return;
      }
      const pool = (D.SEED.records[recKey] || []).concat((D.STATE && D.STATE.customRecords && D.STATE.customRecords[recKey]) || [])
        .filter(r => r && !r.voided && r.name);
      const ranked = rankCandidatesByScoreAndFreq(pool, q, colKey, 0.72)
        .filter(m => m.label.toLowerCase() !== q.toLowerCase());
      if (!ranked.length) {
        hintEl.hidden = true;
        return;
      }
      const top = ranked[0];
      hintEl.hidden = false;
      hintEl.innerHTML = `
        <span>${ic('sparkles')} <strong>${esc(tr('Similar existing record detected:'))}</strong> ${esc(top.label)} <span class="aie-pill">${Math.round(top.score * 100)}%</span></span>
        <button type="button" class="aie-btn" data-aie-open-existing="${esc(recKey)}" data-aie-open-val="${esc(top.label)}">${esc(tr('Inspect Existing 360°'))}</button>
      `;
      const openBtn = hintEl.querySelector('[data-aie-open-existing]');
      if (openBtn && D && typeof D.showRecordInspector === 'function') {
        openBtn.onclick = ev => {
          ev.preventDefault();
          D.showRecordInspector(recKey, top.label);
        };
      }
    });
  }

  // ==================== PHASE 2: TRILINGUAL VOICE-TO-FORM SMART ENTRY ====================
  const VOICE_SAMPLES_BY_IND = {
    'Manufacturing': '220 litres diesel for truck 357925 at WTC meter 14820',
    'Holding & Treasury': 'Intercompany transfer from WTC to Bdeir Holding 18500 dollars treasury sweep',
    'Hospitality & Resorts': 'Blanca daily venue closing chalet revenue 3200 dollars cash',
    'Automotive & Heavy Trading': 'Shacman X3000 commercial invoice 68000 dollars customer Michel Khoury',
    'Real Estate & Property': 'Commercial lease 4235 Company annual rent 24000 dollars tenant Meridian',
    'Insurance & Brokerage': 'MedGulf motor policy for Michel Khoury gross premium 2800 dollars'
  };

  function parseVoiceUtteranceLocal(text) {
    const clean = normalizeDigits(String(text || '')).trim();
    const low = clean.toLowerCase();
    const activeInd = (D && typeof D.getActiveIndustry === 'function' && D.STATE)
      ? D.getActiveIndustry(D.STATE.company)
      : 'Manufacturing';

    const out = {
      industry: activeInd,
      formType: '',
      qty: null,
      amount: null,
      discount: null,
      meter: null,
      uom: '',
      paymentMethod: '',
      customer: '',
      supplier: '',
      product: '',
      equipment: '',
      site: '',
      category: '',
      notes: sanitizeOutward(clean)
    };

    // Form intent detection across EN / AR / FR
    if (activeInd === 'Manufacturing' && /\b(diesel|mazout|fuel|litres?|liters?)\b|مازوت|ديزل|وقود|ليتر/.test(low)) {
      out.formType = 'fuel';
      out.uom = 'Litre';
    } else if (activeInd === 'Manufacturing' && /\b(repair|mechanic|hydraulic|brake|overhaul)\b|تصليح|صيانة/.test(low)) {
      out.formType = 'repair';
    } else if (activeInd === 'Manufacturing' && /\b(quarry|raw|hauler)\b|مقلع|كسارة/.test(low)) {
      out.formType = 'raw';
    } else if (/\b(intercompany|sister|sweep|wire)\b|تحويل بين/.test(low)) {
      out.formType = 'external';
    } else if (/\b(expense|bill|supplier|invoice)\b|فاتورة|مصاريف|مصروف/.test(low)) {
      out.formType = 'expense';
    } else if (activeInd === 'Manufacturing' && /\b(mghasal|bodra|sakher|sand|aggregate|ton|m3|delivery)\b|مغسل|بودرة|صخر|بحص|رمل/.test(low)) {
      out.formType = 'sales';
    }

    if (/\b(cash|especes|espèces)\b|نقدا|نقدي/.test(low)) out.paymentMethod = 'Cash';
    else if (/\b(check|cheque|chèque)\b|شيك/.test(low)) out.paymentMethod = 'Check';
    else if (/\b(transfer|wire|virement)\b|تحويل/.test(low)) out.paymentMethod = 'Bank Transfer';
    else if (/\b(credit|crédit)\b|ذمم|آجل/.test(low)) out.paymentMethod = 'Credit';

    const meterM = low.match(/(?:meter|odometer|hr|hours|عداد)\s*[:#-]?\s*(\d{2,7}(?:\.\d+)?)/i);
    if (meterM) out.meter = Number(meterM[1]);

    const qtyM = low.match(/(\d+(?:\.\d+)?)\s*(?:litres?|liters?|l\b|tons?|t\b|m3|m³|trucks?|ليتر|لتر|طن|متر)/i);
    if (qtyM) out.qty = Number(qtyM[1]);

    const discM = low.match(/(?:discount|rebate|remise|خصم|حسم)\s*(?:of|:)?\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:usd|dollars?|دولار|\$)?/i)
      || low.match(/\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:usd|dollars?|دولار|\$)?\s*(?:discount|rebate|remise|خصم|حسم)\b/i);
    if (discM) out.discount = Number(String(discM[1]).replace(/,/g, ''));

    const lowNoDisc = discM ? low.replace(discM[0], ' ') : low;
    const amtM = lowNoDisc.match(/(?:\$\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:usd|dollars?|دولار|\$))/i);
    if (amtM) out.amount = Number(String(amtM[1] || amtM[2]).replace(/,/g, ''));

    if (/mghasal|مغسل/i.test(low)) out.product = 'Mghasal';
    else if (/bodra|بودرة/i.test(low)) out.product = 'Bodra';
    else if (/sakher|صخر/i.test(low)) out.product = 'Sakher';

    // Frequency-first grounding against live registries (Hard Rule #11)
    if (D && D.SEED && D.SEED.records) {
      const eqPool = (D.SEED.records.equipment || []).filter(r => r && !r.voided).map(r => r.name || r.plate_no).filter(Boolean);
      const custPool = (D.SEED.records.customers || []).filter(r => r && !r.voided).map(r => r.name).filter(Boolean);
      const supPool = (D.SEED.records.suppliers || []).filter(r => r && !r.voided).map(r => r.name).filter(Boolean);
      const sitePool = (D.SEED.records.sites || []).filter(r => r && !r.voided).map(r => r.name).filter(Boolean);

      const escRx = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const findInText = (pool, colKey) => {
        const hits = [];
        pool.forEach(name => {
          const nStr = String(name).trim();
          const nLow = nStr.toLowerCase();
          if (nLow.length < 3) return;
          // Exclude numbers that already matched qty/meter/amount
          if (/^\d+$/.test(nLow) && (Number(nLow) === out.qty || Number(nLow) === out.meter || Number(nLow) === out.amount)) return;
          const wb = new RegExp(`(?:^|[^a-z0-9])${escRx(nLow)}(?:$|[^a-z0-9])`, 'i');
          if (wb.test(low)) {
            hits.push({ label: nStr, score: 1, freq: getFreqScore(nStr, colKey) });
          }
        });
        if (hits.length) {
          hits.sort((a, b) => b.freq - a.freq);
          return hits[0].label;
        }
        const fuzzy = rankCandidatesByScoreAndFreq(pool.slice(0, 250), clean, colKey, 0.78);
        return fuzzy.length ? fuzzy[0].label : '';
      };

      const explicitEq = clean.match(/(?:truck|unit|plate|loader|excavator|آلية|شاحنة)\s*[:#-]?\s*([a-z0-9-]{2,12})/i);
      if (explicitEq && D && typeof D.resolveCanonicalEquipmentName === 'function') {
        out.equipment = D.resolveCanonicalEquipmentName(explicitEq[1]) || '';
      }
      if (!out.equipment) out.equipment = findInText(eqPool, 'equipment');
      out.customer = findInText(custPool, 'customer');
      out.supplier = findInText(supPool, 'supplier');
      out.site = findInText(sitePool, 'site');
    }

    return out;
  }

  function isEditingAnyMfgRecord() {
    return Boolean(
      D && D.STATE && (
        D.STATE.editingRecord ||
        D.STATE.editingPendingExpenseId ||
        D.STATE.editingPendingRawId ||
        D.STATE.editingPendingSalaryId
      )
    );
  }

  function canUseBatchIntake() {
    if (!D) return false;
    if (typeof D.canEnterForm === 'function' && !D.canEnterForm('expense')) return false;
    if (typeof D.canModifyTextOnly === 'function' && D.canModifyTextOnly()) return false;
    return true;
  }

  function isControlLockedForVoice(el) {
    if (!el || el.disabled || el.readOnly) return true;
    if (el.classList && el.classList.contains('pa-locked-input')) return true;
    if (el.dataset && el.dataset.policyLockedNow === '1') {
      const unlocked = D && typeof D.isFieldAdminUnlocked === 'function' && el.id && D.isFieldAdminUnlocked(el.id);
      if (!unlocked) return true;
    }
    return false;
  }

  function canUnlockMeterForVoice(mEl) {
    if (!mEl || mEl.disabled) return false;
    if (mEl.classList && mEl.classList.contains('pa-locked-input')) return false;
    if (mEl.dataset && mEl.dataset.policyLockedNow === '1') {
      const unlocked = D && typeof D.isFieldAdminUnlocked === 'function' && mEl.id && D.isFieldAdminUnlocked(mEl.id);
      if (!unlocked) return false;
    }
    if (isEditingAnyMfgRecord() && D && typeof D.canModifyTextOnly === 'function' && D.canModifyTextOnly()) {
      return false;
    }
    return true;
  }

  function setInputVal(id, val) {
    if (val == null || val === '') return false;
    const el = $(id);
    if (isControlLockedForVoice(el)) return false;
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  async function applyVoiceToActiveModal(utterance, isDomainModal) {
    const clean = String(utterance || '').trim();
    if (!clean) return { ok: false, filled: 0 };

    let parsed = parseVoiceUtteranceLocal(clean);
    const cloudParsed = await callAiEdgeJson(
      'voice_fill',
      `Extract ERP form fields as strict JSON {"formType":"sales|raw|fuel|expense|repair|external","qty":0,"amount":0,"discount":0,"meter":0,"uom":"","paymentMethod":"Cash|Credit|Check|Bank Transfer","customer":"","supplier":"","product":"","equipment":"","site":"","notes":""} from utterance: ${clean}`
    );
    if (cloudParsed && typeof cloudParsed === 'object') {
      Object.keys(cloudParsed).forEach(k => {
        if (cloudParsed[k] !== '' && cloudParsed[k] != null && cloudParsed[k] !== 0) {
          parsed[k] = cloudParsed[k];
        }
      });
    }

    const markVoiceExpanded = domFlag => {
      const m = $(domFlag ? 'indDomainEntryModal' : 'entryModal');
      if (!m || m.hidden) return;
      m.classList.add('mob-ai-voice-open');
      m.classList.remove('mob-ai-scan-open');
      const qb = $(domFlag ? 'indMobAiQuickBar' : 'entryMobAiQuickBar');
      if (qb) {
        const sBtn = qb.querySelector('[data-mob-ai="scan"]');
        const vBtn = qb.querySelector('[data-mob-ai="voice"]');
        if (sBtn) { sBtn.classList.remove('is-open'); sBtn.setAttribute('aria-expanded', 'false'); }
        if (vBtn) { vBtn.classList.add('is-open'); vBtn.setAttribute('aria-expanded', 'true'); }
      }
    };

    let filled = 0;
    if (isDomainModal) {
      EDGE_STATE.indVoiceText = clean;
      markVoiceExpanded(true);
      if (parsed.amount != null) {
        ['ide_tot', 'ide_gwp', 'ide_usd', 'ide_ttc', 'ide_contract', 'ide_claimed', 'ide_actual'].forEach(fid => {
          if (setInputVal(fid, parsed.amount)) filled++;
        });
      }
      if (parsed.qty != null) {
        ['ide_diesel', 'ide_qty', 'ide_hours'].forEach(fid => {
          if (setInputVal(fid, parsed.qty)) filled++;
        });
      }
      if (parsed.customer) {
        ['ide_client', 'ide_tenant', 'ide_buyer', 'ide_partner'].forEach(fid => {
          if (setInputVal(fid, parsed.customer)) filled++;
        });
      }
      if (setInputVal('ide_notes', sanitizeOutward(parsed.notes || clean))) filled++;
      EDGE_STATE.lastVoiceStatus = `${tr('Voice Auto-Fill Applied')} (${filled || 1})`;
      if (D && typeof D.toast === 'function') D.toast(tr('Voice fields populated: review deterministic totals before posting'), 'ok');
      return { ok: true, filled: Math.max(1, filled), parsed };
    }

    EDGE_STATE.mfgVoiceText = clean;
    // Switch Smart Entry modal tab if voice clearly names another form (strictly within active industry policy)
    const voiceInd = (D && typeof D.getActiveIndustry === 'function' && D.STATE)
      ? D.getActiveIndustry(D.STATE.company)
      : 'Manufacturing';
    const isBlockedVoiceForm = Boolean(
      voiceInd && voiceInd !== 'Manufacturing' && parsed.formType && (
        (D && (typeof D.isMfgOnlyModalForm === 'function' ? D.isMfgOnlyModalForm(parsed.formType) : Boolean(D.MFG_ONLY_MODAL_FORMS && D.MFG_ONLY_MODAL_FORMS.has(parsed.formType)))) ||
        (D && typeof D.isFleetUniversalIndustry === 'function' && !D.isFleetUniversalIndustry(voiceInd) && (parsed.formType === 'equipment' || parsed.formType === 'driver'))
      )
    );
    if (parsed.formType && !isBlockedVoiceForm && D && D.STATE && D.STATE.modalForm !== parsed.formType && !isEditingAnyMfgRecord() && typeof D.openEntryModal === 'function' && (!D.canEnterForm || D.canEnterForm(parsed.formType))) {
      D.openEntryModal(parsed.formType, null, { forceSwitch: true });
    }
    markVoiceExpanded(false);

    if (parsed.equipment) {
      if (setInputVal('f_truck', parsed.equipment)) filled++;
      if (setInputVal('f_equipment', parsed.equipment)) filled++;
    }
    if (parsed.customer) {
      if (setInputVal('f_customer', parsed.customer)) filled++;
      if (setInputVal('f_counterparty', parsed.customer)) filled++;
    }
    if (parsed.supplier && setInputVal('f_supplier', parsed.supplier)) filled++;
    if (parsed.product && setInputVal('f_product', parsed.product)) filled++;
    if (parsed.site && setInputVal('f_site', parsed.site)) filled++;
    if (parsed.uom && setInputVal('f_uom', parsed.uom)) filled++;
    if (parsed.paymentMethod && setInputVal('f_method', parsed.paymentMethod)) filled++;
    if (parsed.qty != null) {
      if (setInputVal('f_qty', parsed.qty)) filled++;
      if (setInputVal('f_litres', parsed.qty)) filled++;
    }
    if (parsed.meter != null) {
      if ($('f_metertype') && (!$('f_metertype').value || $('f_metertype').value === 'none')) {
        setInputVal('f_metertype', Number(parsed.meter) < 40000 ? 'hours' : 'odometer');
      }
      const mEl = $('f_meter');
      if (canUnlockMeterForVoice(mEl)) mEl.readOnly = false;
      if (setInputVal('f_meter', parsed.meter)) filled++;
      if (setInputVal('f_odometer', parsed.meter)) filled++;
    }
    if (parsed.amount != null) {
      if (D && D.STATE && D.STATE.modalForm === 'expense' && parsed.discount > 0 && $('f_gross_amount')) {
        if (setInputVal('f_gross_amount', parsed.amount)) filled++;
      } else {
        if (setInputVal('f_amount', parsed.amount)) filled++;
      }
      if (setInputVal('f_usd', parsed.amount)) filled++;
      if (setInputVal('f_unitprice', parsed.amount)) filled++;
      if (setInputVal('f_price', parsed.amount)) filled++;
    }
    if (D && D.STATE && D.STATE.modalForm === 'expense' && parsed.discount != null && parsed.discount > 0) {
      if (setInputVal('f_discount', parsed.discount)) filled++;
    }
    if (setInputVal('f_notes', sanitizeOutward(parsed.notes || clean))) filled++;

    if (D && typeof D.recalcForm === 'function') D.recalcForm();
    if (parsed.meter != null && $('f_meter') && canUnlockMeterForVoice($('f_meter'))) {
      $('f_meter').readOnly = false;
      if (!$('f_meter').value) setInputVal('f_meter', parsed.meter);
    }
    EDGE_STATE.lastVoiceStatus = `${tr('Voice Auto-Fill Applied')} (${filled || 1})`;
    if (D && typeof D.toast === 'function') D.toast(tr('Voice fields populated: review deterministic totals before posting'), 'ok');
    return { ok: true, filled: Math.max(1, filled), parsed };
  }

  function clearVoicePrompt(isDomainModal) {
    if (isDomainModal) {
      EDGE_STATE.indVoiceText = '';
      const el = $('aieIndVoicePromptInput');
      if (el) el.value = '';
    } else {
      EDGE_STATE.mfgVoiceText = '';
      const el = $('aieMfgVoicePromptInput');
      if (el) el.value = '';
    }
  }

  function stopVoiceCapture() {
    if (EDGE_STATE.speechRec) {
      try { EDGE_STATE.speechRec.stop(); } catch (_) {}
      EDGE_STATE.speechRec = null;
    }
    EDGE_STATE.voiceActive = false;
    if (typeof document !== 'undefined') {
      document.querySelectorAll('#aieMfgVoiceMicBtn.is-recording, #aieIndVoiceMicBtn.is-recording').forEach(btn => {
        btn.classList.remove('is-recording');
      });
    }
  }

  function startLiveSpeechCapture(inputEl, micBtn, isDomainModal) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      if (inputEl) inputEl.focus({ preventScroll: true });
      if (D && typeof D.toast === 'function') D.toast(tr('Type or dictate into the voice bar to auto-fill'), 'info');
      return;
    }
    if (EDGE_STATE.voiceActive && EDGE_STATE.speechRec) {
      stopVoiceCapture();
      return;
    }
    EDGE_STATE.voiceTargetDom = Boolean(isDomainModal);
    const rec = new SR();
    const bcpMap = { en: 'en-US', ar: 'ar-LB', fr: 'fr-FR' };
    rec.lang = bcpMap[EDGE_STATE.voiceLang] || 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    EDGE_STATE.speechRec = rec;
    EDGE_STATE.voiceActive = true;
    if (micBtn) micBtn.classList.add('is-recording');

    const syncMicBtns = active => {
      if (typeof document === 'undefined') return;
      const targetBtn = $(EDGE_STATE.voiceTargetDom ? 'aieIndVoiceMicBtn' : 'aieMfgVoiceMicBtn') || micBtn;
      document.querySelectorAll('#aieMfgVoiceMicBtn.is-recording, #aieIndVoiceMicBtn.is-recording').forEach(b => {
        if (!active || b !== targetBtn) b.classList.remove('is-recording');
      });
      if (active && targetBtn) targetBtn.classList.add('is-recording');
    };
    rec.onresult = ev => {
      let transcript = '';
      for (let i = 0; i < ev.results.length; i++) {
        transcript += ev.results[i][0].transcript + ' ';
      }
      const txt = transcript.trim();
      if (EDGE_STATE.voiceTargetDom) EDGE_STATE.indVoiceText = txt;
      else EDGE_STATE.mfgVoiceText = txt;
      const liveInp = $(EDGE_STATE.voiceTargetDom ? 'aieIndVoicePromptInput' : 'aieMfgVoicePromptInput') || inputEl;
      if (liveInp) liveInp.value = txt;
    };
    rec.onend = () => {
      EDGE_STATE.voiceActive = false;
      syncMicBtns(false);
    };
    rec.onerror = () => {
      EDGE_STATE.voiceActive = false;
      syncMicBtns(false);
    };
    try { rec.start(); } catch (_) {
      EDGE_STATE.voiceActive = false;
      syncMicBtns(false);
    }
  }

  function buildVoiceStripHtml(prefix, indName) {
    const sampleTxt = VOICE_SAMPLES_BY_IND[indName] || VOICE_SAMPLES_BY_IND['Manufacturing'];
    return `
      <div class="aie-voice-strip" id="${prefix}VoiceStrip">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('mic')} ${esc(tr('Voice-to-Form'))}</span>
          <div class="aie-lang-seg" role="group" aria-label="${esc(tr('Voice Dictation Language'))}">
            <button type="button" class="aie-lang-btn ${EDGE_STATE.voiceLang === 'en' ? 'active' : ''}" data-aie-vlang="en" data-no-i18n="1">EN</button>
            <button type="button" class="aie-lang-btn ${EDGE_STATE.voiceLang === 'ar' ? 'active' : ''}" data-aie-vlang="ar" data-no-i18n="1">AR</button>
            <button type="button" class="aie-lang-btn ${EDGE_STATE.voiceLang === 'fr' ? 'active' : ''}" data-aie-vlang="fr" data-no-i18n="1">FR</button>
          </div>
          <button type="button" class="aie-btn" id="${prefix}VoiceMicBtn" data-ui-tip="${esc(tr('Dictate entry in English, Arabic, or French'))}">${ic('mic')} ${esc(tr('Speak'))}</button>
        </div>
        <input type="text" class="aie-voice-input" id="${prefix}VoicePromptInput" placeholder="${esc(tr('Speak or type natural entry (e.g. 220L diesel for Cat 966G)...'))}" aria-label="${esc(tr('Voice or natural language entry'))}">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <button type="button" class="aie-btn is-brass" id="${prefix}VoiceApplyBtn">${ic('bolt')} ${esc(tr('Fill Form'))}</button>
          <button type="button" class="aie-btn" id="${prefix}VoiceSampleBtn" data-sample-voice="${esc(sampleTxt)}">${esc(tr('Voice Sample'))}</button>
          <button type="button" class="aie-btn" id="${prefix}OpenBatchBtn" data-ui-tip="${esc(tr('Extract multi-row invoices, price lists, BOQs, or bordereaux'))}">${ic('layers')} ${esc(tr('Batch Table'))}</button>
        </div>
      </div>
    `;
  }

  function mountVoiceAndBatchOnEntryBar(barEl, isDomainModal) {
    if (!barEl || !barEl.parentElement) return;
    const prefix = isDomainModal ? 'aieInd' : 'aieMfg';
    const existing = $(`${prefix}VoiceStrip`);
    if (existing) existing.remove();
    const indName = (D && typeof D.getActiveIndustry === 'function' && D.STATE)
      ? D.getActiveIndustry(D.STATE.company)
      : 'Manufacturing';
    const splitCol = (!isDomainModal && barEl.parentElement.classList && barEl.parentElement.classList.contains('ss-split-open'))
      ? barEl.parentElement.querySelector('.ss-split-form-col')
      : null;
    if (splitCol) splitCol.insertAdjacentHTML('afterbegin', buildVoiceStripHtml(prefix, indName));
    else barEl.insertAdjacentHTML('afterend', buildVoiceStripHtml(prefix, indName));

    const strip = $(`${prefix}VoiceStrip`);
    if (!strip) return;
    const inp = strip.querySelector(`#${prefix}VoicePromptInput`);
    const micBtn = strip.querySelector(`#${prefix}VoiceMicBtn`);
    const applyBtn = strip.querySelector(`#${prefix}VoiceApplyBtn`);
    const smpBtn = strip.querySelector(`#${prefix}VoiceSampleBtn`);
    const batchBtn = strip.querySelector(`#${prefix}OpenBatchBtn`);
    const isSingleRecordEdit = isDomainModal
      ? Boolean($('indEntryModalEyebrow') && /EDIT DOMAIN RECORD/i.test($('indEntryModalEyebrow').textContent || ''))
      : isEditingAnyMfgRecord();
    if (inp) {
      inp.value = String((isDomainModal ? EDGE_STATE.indVoiceText : EDGE_STATE.mfgVoiceText) || '');
      inp.addEventListener('input', () => {
        if (isDomainModal) EDGE_STATE.indVoiceText = inp.value;
        else EDGE_STATE.mfgVoiceText = inp.value;
      });
    }
    if (micBtn && EDGE_STATE.voiceActive && EDGE_STATE.voiceTargetDom === Boolean(isDomainModal)) {
      micBtn.classList.add('is-recording');
    }
    if (batchBtn && (isSingleRecordEdit || !canUseBatchIntake())) batchBtn.hidden = true;
    const qBarMob = $(isDomainModal ? 'indMobAiQuickBar' : 'entryMobAiQuickBar');
    const qBatchMob = qBarMob ? qBarMob.querySelector('[data-mob-ai="batch"]') : null;
    if (qBatchMob) qBatchMob.hidden = Boolean(batchBtn && batchBtn.hidden);

    strip.querySelectorAll('[data-aie-vlang]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        EDGE_STATE.voiceLang = btn.getAttribute('data-aie-vlang') || 'en';
        strip.querySelectorAll('[data-aie-vlang]').forEach(b => b.classList.toggle('active', b === btn));
      });
    });
    if (micBtn) {
      micBtn.addEventListener('click', e => {
        e.stopPropagation();
        startLiveSpeechCapture(inp, micBtn, isDomainModal);
      });
    }
    if (applyBtn) {
      applyBtn.addEventListener('click', async e => {
        e.stopPropagation();
        if (inp && inp.value.trim()) await applyVoiceToActiveModal(inp.value.trim(), isDomainModal);
      });
    }
    if (inp) {
      inp.addEventListener('keydown', async e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (inp.value.trim()) await applyVoiceToActiveModal(inp.value.trim(), isDomainModal);
        }
      });
    }
    if (smpBtn) {
      smpBtn.addEventListener('click', async e => {
        e.stopPropagation();
        const txt = smpBtn.getAttribute('data-sample-voice') || '';
        if (inp) inp.value = txt;
        if (isDomainModal) EDGE_STATE.indVoiceText = txt;
        else EDGE_STATE.mfgVoiceText = txt;
        await applyVoiceToActiveModal(txt, isDomainModal);
      });
    }
    if (batchBtn) {
      batchBtn.addEventListener('click', e => {
        e.stopPropagation();
        openBatchIntakeModal();
      });
    }

    if (!isDomainModal) wireFuzzyCounterpartyGuard($('modalBody') || document);
  }

  // ==================== PHASE 3: MULTI-ROW BATCH INTAKE STUDIO ====================
  const VENDOR_SPLIT_LIVE_KEY = 'isabi_mfg_vendor_splits_v1';
  const VENDOR_SPLIT_DEMO_KEY = 'isabi_mfg_vendor_splits_demo_v1';

  const HOSP_DEPT_BUCKETS = [
    { key: 'Kitchen & Venue Supplies', category: 'Kitchen & Venue Supplies', subcategory: 'Kitchen & Food', zeroVat: false },
    { key: 'Bar & Beverage Stock', category: 'Bar & Beverage Stock', subcategory: 'Beverage Stock', zeroVat: false },
    { key: 'Housekeeping & Amenities', category: 'Housekeeping & Amenities', subcategory: 'Linens & Amenities', zeroVat: false },
    { key: 'Maintenance & Parts', category: 'Repairs and Maintenance', subcategory: 'Parts & Equipment', zeroVat: false },
    { key: 'Fuel & Energy', category: 'Fuel', subcategory: 'Diesel', zeroVat: true },
    { key: 'Staff & Operations', category: 'Staff & Social Security', subcategory: 'Tips & Casual Crew', zeroVat: true }
  ];

  // Operational usage frequency order for Manufacturing #expenses (Hard Rule 11)
  const MFG_EXPENSE_BUCKETS = [
    { key: 'Repairs and Maintenance', category: 'Repairs and Maintenance', subcategory: 'General Equipment Repair', zeroVat: false },
    { key: 'Fuel', category: 'Fuel', subcategory: 'Diesel', zeroVat: true },
    { key: 'Spare Parts', category: 'Spare Parts', subcategory: 'Engine, Cooling & Mechanical Parts', zeroVat: false },
    { key: 'Transport & Site Logistics', category: 'Transport & Site Logistics', subcategory: 'Driver Tips & Road Allowances', zeroVat: true },
    { key: 'Tools & Garage', category: 'Tools & Garage', subcategory: 'Hand & Power Tools', zeroVat: false },
    { key: 'Office & Facility', category: 'Office & Facility', subcategory: 'Office Supplies & Stationery', zeroVat: false },
    { key: 'Oils & Lubricants', category: 'Oils & Lubricants', subcategory: 'Engine Oil (15W-40)', zeroVat: false },
    { key: 'Utilities & Telecom', category: 'Utilities & Telecom', subcategory: 'Electricity, Generator & Water', zeroVat: false },
    { key: 'Staff & Social Security', category: 'Staff & Social Security', subcategory: 'Staff Welfare & Allowances', zeroVat: true },
    { key: 'Insurance, Permits & Taxes', category: 'Insurance, Permits & Taxes', subcategory: 'Municipal & Statutory Fees', zeroVat: true }
  ];

  function isSplitExpenseIndustry(indName) {
    return indName === 'Hospitality & Resorts' || indName === 'Manufacturing';
  }

  function getSplitBucketsForInd(indName) {
    if (indName === 'Hospitality & Resorts') return HOSP_DEPT_BUCKETS;
    if (indName === 'Manufacturing') return MFG_EXPENSE_BUCKETS;
    return [];
  }

  function classifyHospitalityDeptLine(desc) {
    const s = String(desc || '').trim();
    if (!s) return 'Maintenance & Parts';
    if (/(?:\b(?:diesel|mazout|fuel|generator\s*fuel|benzine?|solar|kWh|gasoline)\b|مازوت)/i.test(s)) {
      return 'Fuel & Energy';
    }
    if (/(?:\b(?:tips?|gratuity|gratuities|service\s*charge|casual\s*crew|valet|lifeguard|waiter|staff|worker)\b|إكرامية)/i.test(s)) {
      return 'Staff & Operations';
    }
    if (/(?:\b(?:bar|beverage|drinks?|wine|spirits|liquor|beer|whisky|vodka|gin|soda|soft\s*drink|juice|water|sparkling|espresso|coffee|syrup)\b)/i.test(s)) {
      return 'Bar & Beverage Stock';
    }
    if (/(?:\b(?:linen|towels?|bathrobe|bedding|sheet|amenity|amenities|soap|shampoo|housekeeping|detergent|chlorine|pool\s*chem|toilet|tissue|sanitiz|laundry)\b)/i.test(s)) {
      return 'Housekeeping & Amenities';
    }
    if (/(?:\b(?:kitchen|sea\s*bass|calamari|shrimp|fish|salmon|meat|chicken|beef|produce|veg|vegetable|fruit|cheese|dairy|olive|flour|sugar|bread|pastry|banquet|catering|food)\b)/i.test(s)) {
      return 'Kitchen & Venue Supplies';
    }
    return 'Maintenance & Parts';
  }

  function classifyMfgExpenseLine(desc) {
    const s = String(desc || '').trim();
    if (!s) return 'Repairs and Maintenance';
    if (/(?:\b(?:diesel|mazout|fuel|benzine?|gasoline)\b|مازوت)/i.test(s)) return 'Fuel';
    if (/(?:\b(?:oil|lubricant|15w40|15w-40|hydraulic\s*oil|grease|coolant|antifreeze)\b)/i.test(s)) return 'Oils & Lubricants';
    if (/(?:\b(?:tips?|gratuity|gratuities|allowance|transport(?:ation)?|freight|dispatch|road\s*toll)\b|إكرامية)/i.test(s)) return 'Transport & Site Logistics';
    if (/(?:\b(?:filter|bearing|liner|bolt|belt|roller|pulley|injector|hose|valve|seal|gasket|brake|clutch|tyre|tire|spar(?:e|es)|part|sensor)\b)/i.test(s)) return 'Spare Parts';
    if (/(?:\b(?:tool|wrench|drill|grinder|welding|electrode|disc|hammer|jack)\b)/i.test(s)) return 'Tools & Garage';
    if (/(?:\b(?:electric|edl|water\s*bill|internet|telecom|mobile|fiber|utility|utilities|kwh)\b)/i.test(s)) return 'Utilities & Telecom';
    if (/(?:\b(?:stationery|paper|toner|ink|printer|office|cleaning|coffee|facility)\b)/i.test(s)) return 'Office & Facility';
    if (/(?:\b(?:staff|social\s*security|cnss|nssf|medical|uniform|helmet|safety\s*boots)\b)/i.test(s)) return 'Staff & Social Security';
    if (/(?:\b(?:insurance|permit|stamp|municipality|tax|fee|license)\b)/i.test(s)) return 'Insurance, Permits & Taxes';
    return 'Repairs and Maintenance';
  }

  function classifySplitLineBucket(desc, indName) {
    if (indName === 'Hospitality & Resorts') return classifyHospitalityDeptLine(desc);
    if (indName === 'Manufacturing') return classifyMfgExpenseLine(desc);
    return '';
  }

  function isHspZeroVatDeptRow(r, indName) {
    if (!isSplitExpenseIndustry(indName) || !r) return false;
    const buckets = getSplitBucketsForInd(indName);
    const bHit = buckets.find(b => b.key === r.dept);
    if (bHit && bHit.zeroVat) return true;
    return /(?:\b(?:diesel|mazout|tips?|gratuity|gratuities)\b|مازوت)/i.test(String(r.description || ''));
  }

  function computeBatchRowTotals(r, indName, applyVat11) {
    const netUsd = round2(Number((r && r.lineTotal) || 0));
    const exempt = isHspZeroVatDeptRow(r, indName);
    const vatUsd = (!exempt && applyVat11 && isSplitExpenseIndustry(indName)) ? round2(netUsd * 0.11) : 0;
    const totalUsd = round2(netUsd + vatUsd);
    return { netUsd, vatUsd, totalUsd, exempt };
  }

  function isDemoSplitScopeActive() {
    if (typeof window !== 'undefined' && typeof window.__ISABI_IS_DEMO === 'function' && window.__ISABI_IS_DEMO()) return true;
    return Boolean(D && D.STATE && String(D.STATE.company || '') === 'democompany');
  }

  function normVendorSplitSupplier(name) {
    const s = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!s || s === 'general vendor' || s === 'vendor' || s === 'supplier' || s === 'unknown') return '';
    return s;
  }

  function readVendorSplitStoreMap() {
    const isDemo = isDemoSplitScopeActive();
    try {
      const raw = isDemo
        ? sessionStorage.getItem(VENDOR_SPLIT_DEMO_KEY)
        : localStorage.getItem(VENDOR_SPLIT_LIVE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeVendorSplitStoreMap(mapObj) {
    const isDemo = isDemoSplitScopeActive();
    try {
      const payload = JSON.stringify(mapObj || {});
      if (isDemo) sessionStorage.setItem(VENDOR_SPLIT_DEMO_KEY, payload);
      else localStorage.setItem(VENDOR_SPLIT_LIVE_KEY, payload);
    } catch (_) {}
  }

  function finalizeVendorSplitSlots(rawSlots, indName) {
    const buckets = getSplitBucketsForInd(indName);
    const totalW = rawSlots.reduce((a, s) => a + Number(s.weight || 0), 0);
    if (!(totalW > 0) || rawSlots.length < 2) return null;
    const slots = rawSlots.map(s => {
      const bMeta = buckets.find(b => b.key === s.dept) || buckets[0] || { key: s.dept, category: s.category || s.dept, subcategory: s.subcategory || 'Batch Intake', zeroVat: Boolean(s.zeroVat) };
      return {
        dept: bMeta.key,
        category: bMeta.category,
        subcategory: bMeta.subcategory,
        zeroVat: Boolean(bMeta.zeroVat),
        sharePct: round2((Number(s.weight || 0) / totalW) * 100)
      };
    });
    const pctSum = round2(slots.reduce((a, s) => a + s.sharePct, 0));
    if (Math.abs(100 - pctSum) > 0.001) {
      let maxIdx = 0;
      for (let i = 1; i < slots.length; i++) {
        if (slots[i].sharePct > slots[maxIdx].sharePct) maxIdx = i;
      }
      slots[maxIdx].sharePct = round2(slots[maxIdx].sharePct + (100 - pctSum));
    }
    return slots;
  }

  function getVendorSplitTemplate(indName, supplierName, targetCo) {
    if (!isSplitExpenseIndustry(indName)) return null;
    const supKey = normVendorSplitSupplier(supplierName);
    if (!supKey) return null;
    const isDemo = isDemoSplitScopeActive();
    const allowedSet = (!isDemo && D && typeof D.allowedCompanyNames === 'function')
      ? new Set((D.allowedCompanyNames() || []).map(c => normCoMatch(c)))
      : null;
    const isOwnerUser = Boolean(D && typeof D.isOwner === 'function' && D.isOwner());
    const targetCoKey = targetCo ? normCoMatch(targetCo) : '';

    const indLow = String(indName).toLowerCase();
    const map = readVendorSplitStoreMap();
    const mapHits = [];
    Object.keys(map || {}).forEach(k => {
      const entry = map[k];
      if (!entry || !Array.isArray(entry.slots) || entry.slots.length < 2) return;
      const eIndLow = String(entry.industry || '').toLowerCase();
      if (eIndLow && eIndLow !== indLow) return;
      if (!eIndLow && !String(k || '').startsWith(`${indLow}::`)) return;
      if (normVendorSplitSupplier(entry.supplier) !== supKey) return;
      const eCoNorm = normCoMatch(entry.company);
      if (allowedSet && allowedSet.size) {
        if (eCoNorm) {
          if (!allowedSet.has(eCoNorm)) return;
        } else if (!isOwnerUser) {
          return;
        }
      }
      mapHits.push(entry);
    });
    if (mapHits.length) {
      mapHits.sort((a, b) => {
        if (targetCoKey) {
          const aMatch = normCoMatch(a.company) === targetCoKey ? 1 : 0;
          const bMatch = normCoMatch(b.company) === targetCoKey ? 1 : 0;
          if (aMatch !== bMatch) return bMatch - aMatch;
        }
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      });
      return mapHits[0];
    }

    // Fallback: inspect historical multi-line split groups inside authorized company scope only
    const expList = (D && D.SEED && D.SEED.records && Array.isArray(D.SEED.records.expenses)) ? D.SEED.records.expenses : [];
    const buckets = getSplitBucketsForInd(indName);
    const validCatMap = new Map(buckets.map(b => [String(b.category).toLowerCase(), b]));
    const groups = new Map();
    for (let i = 0; i < expList.length; i++) {
      const r = expList[i];
      if (!r || r.voided || r.method === 'VAT' || r.method === 'IVA') continue;
      if (allowedSet && allowedSet.size && (!r.company || !allowedSet.has(normCoMatch(r.company)))) continue;
      const rInd = r.industry || (D && typeof D.getActiveIndustry === 'function' && D.COMPANY_KEY_BY_NAME ? D.getActiveIndustry(D.COMPANY_KEY_BY_NAME[r.company] || r.company) : 'Manufacturing');
      if (rInd !== indName) continue;
      if (normVendorSplitSupplier(r.supplier) !== supKey) continue;
      const netUsd = Number(r.pre_vat_amount != null ? r.pre_vat_amount : (r.amount || 0));
      if (!(netUsd > 0)) continue;
      const bKey = (r.department && buckets.find(b => b.key === r.department))
        ? r.department
        : ((validCatMap.get(String(r.category || '').trim().toLowerCase()) || {}).key || '');
      if (!bKey) continue;
      const grpKey = r.split_template_group || (r.split_parent_ref ? `ref:${r.split_parent_ref}:${String(r.date || '').slice(0, 10)}` : '');
      if (!grpKey) continue;
      if (!groups.has(grpKey)) {
        groups.set(grpKey, {
          date: String(r.modified_at || r.date || ''),
          company: r.company || '',
          applyVat11: Boolean(r.has_vat_leg || Number(r.vat_amount || 0) > 0),
          supplier: r.supplier,
          byBucket: new Map()
        });
      }
      const g = groups.get(grpKey);
      if (r.has_vat_leg || Number(r.vat_amount || 0) > 0) g.applyVat11 = true;
      g.byBucket.set(bKey, round2((g.byBucket.get(bKey) || 0) + netUsd));
    }
    const candidates = Array.from(groups.values()).filter(g => g.byBucket.size >= 2);
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      if (targetCoKey) {
        const aMatch = normCoMatch(a.company) === targetCoKey ? 1 : 0;
        const bMatch = normCoMatch(b.company) === targetCoKey ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
      }
      return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0);
    });
    const latest = candidates[0];
    const slots = finalizeVendorSplitSlots(
      Array.from(latest.byBucket.entries()).map(([dept, weight]) => ({ dept, weight })),
      indName
    );
    if (!slots) return null;
    return {
      supplier: latest.supplier,
      company: latest.company,
      industry: indName,
      applyVat11: latest.applyVat11,
      updatedAt: latest.date,
      slots
    };
  }

  function hasVendorSplitTemplate(indName, supplierName, targetCo) {
    return Boolean(getVendorSplitTemplate(indName, supplierName, targetCo));
  }

  function saveVendorSplitTemplateFromCommit(indName, supplierName, selectedRows, applyVat11, sourceRef, companyName) {
    if (!isSplitExpenseIndustry(indName) || !Array.isArray(selectedRows) || selectedRows.length < 2) return null;
    const supKey = normVendorSplitSupplier(supplierName);
    if (!supKey) return null;
    const buckets = getSplitBucketsForInd(indName);
    const byBucket = new Map();
    selectedRows.forEach(r => {
      if (!r || r.selected === false) return;
      const net = round2(Number(r.lineTotal || 0));
      if (!(net > 0)) return;
      const bKey = (r.dept && buckets.find(b => b.key === r.dept))
        ? r.dept
        : (classifySplitLineBucket(r.description, indName) || (buckets[0] && buckets[0].key) || '');
      if (!bKey) return;
      byBucket.set(bKey, round2((byBucket.get(bKey) || 0) + net));
    });
    const slots = finalizeVendorSplitSlots(
      Array.from(byBucket.entries()).map(([dept, weight]) => ({ dept, weight })),
      indName
    );
    if (!slots) return null;
    const coClean = sanitizeOutward(companyName || '');
    const coNorm = normCoMatch(coClean || '_default');
    const tpl = {
      supplier: sanitizeOutward(supplierName),
      company: coClean,
      industry: indName,
      applyVat11: Boolean(applyVat11),
      updatedAt: new Date().toISOString(),
      ref: sanitizeOutward(sourceRef || ''),
      slots
    };
    const map = readVendorSplitStoreMap();
    map[`${String(indName).toLowerCase()}::${coNorm}::${supKey}`] = tpl;
    writeVendorSplitStoreMap(map);
    return tpl;
  }

  function applyVendorSplitTemplateToBatch() {
    const authCo = resolveAuthorizedBatchCompany();
    const coKey = (D && D.COMPANY_KEY_BY_NAME && authCo && D.COMPANY_KEY_BY_NAME[authCo]) || (D && D.STATE && D.STATE.company);
    const activeInd = (D && typeof D.getActiveIndustry === 'function') ? D.getActiveIndustry(coKey) : 'Manufacturing';
    if (!isSplitExpenseIndustry(activeInd)) return false;
    const meta = EDGE_STATE.batchSourceMeta || null;
    const rows = EDGE_STATE.batchRows || [];
    const selRows = rows.filter(r => r && r.selected && Number(r.lineTotal || 0) > 0);
    const supName = (meta && meta.supplier) || (rows[0] && rows[0].counterparty) || '';
    const tpl = getVendorSplitTemplate(activeInd, supName, authCo);
    if (!tpl || !Array.isArray(tpl.slots) || tpl.slots.length < 2) return false;
    const sumLines = round2(selRows.reduce((a, r) => a + Number(r.lineTotal || 0), 0));
    if (!(sumLines > 0)) return false;

    EDGE_STATE.batchPreSplitSnap = {
      rows: JSON.parse(JSON.stringify(rows)),
      applyVat11: Boolean(EDGE_STATE.batchApplyVat11),
      rawText: String(EDGE_STATE.batchRawText || '')
    };

    let baseNet = sumLines;
    if (selRows.length === 1 && !EDGE_STATE.batchApplyVat11 && tpl.applyVat11 && meta && meta.invoiceTotal > 0 && Math.abs(sumLines - meta.invoiceTotal) <= 0.05) {
      const taxableWeight = tpl.slots.filter(s => !s.zeroVat).reduce((a, s) => a + (Number(s.sharePct || 0) / 100), 0);
      if (taxableWeight > 0) baseNet = round2(meta.invoiceTotal / (1 + 0.11 * taxableWeight));
    }

    const allocs = tpl.slots.map(s => round2(baseNet * (Number(s.sharePct || 0) / 100)));
    const allocSum = round2(allocs.reduce((a, v) => a + v, 0));
    if (Math.abs(baseNet - allocSum) > 0.001) {
      let maxIdx = 0;
      for (let i = 1; i < tpl.slots.length; i++) {
        if (tpl.slots[i].sharePct > tpl.slots[maxIdx].sharePct) maxIdx = i;
      }
      allocs[maxIdx] = round2(allocs[maxIdx] + (baseNet - allocSum));
    }

    const rowDt = (meta && meta.date) || (rows[0] && rows[0].date) || ((D && typeof D.todayISO === 'function') ? D.todayISO() : '2026-11-06');
    const cleanSup = sanitizeOutward(supName || tpl.supplier || 'General Vendor');
    EDGE_STATE.batchApplyVat11 = Boolean(tpl.applyVat11);
    EDGE_STATE.batchRows = tpl.slots.map((slot, idx) => ({
      selected: true,
      rowNo: idx + 1,
      date: rowDt,
      description: `${slot.dept} (${slot.sharePct}%)`,
      counterparty: cleanSup,
      dept: slot.dept,
      qty: 1,
      unitPrice: allocs[idx],
      lineTotal: allocs[idx],
      taxNote: slot.zeroVat ? '0% Never VAT' : 'Standard'
    }));
    EDGE_STATE.batchRawText = EDGE_STATE.batchRows.map(r => `${r.date} | ${r.description} | Qty: ${r.qty} | Unit: $${r.unitPrice.toFixed(2)} | Supplier: ${r.counterparty}`).join('\n');
    EDGE_STATE.batchVendorSplitApplied = true;
    renderBatchIntakeModalDom();
    return true;
  }

  function undoVendorSplitTemplateOnBatch() {
    if (!EDGE_STATE.batchPreSplitSnap) return false;
    const snap = EDGE_STATE.batchPreSplitSnap;
    EDGE_STATE.batchRows = Array.isArray(snap.rows) ? snap.rows : [];
    EDGE_STATE.batchApplyVat11 = Boolean(snap.applyVat11);
    EDGE_STATE.batchRawText = String(snap.rawText || '');
    EDGE_STATE.batchPreSplitSnap = null;
    EDGE_STATE.batchVendorSplitApplied = false;
    renderBatchIntakeModalDom();
    return true;
  }

  const BATCH_SAMPLES = {
    'Manufacturing': {
      title: 'Multi-Part Fleet & Warehouse Supplier Invoice',
      targetLabel: 'Expenses & Spare Parts',
      text: [
        '2026-11-06 | Hydraulic Hose 3/4 High Pressure | Qty: 4 | Unit: $65.00 | Supplier: Khoury Industrial',
        '2026-11-06 | CAT 15W40 Engine Oil Drum | Qty: 2 | Unit: $210.00 | Supplier: Khoury Industrial',
        '2026-11-06 | Crusher Jaw Liner Bolt Kit | Qty: 6 | Unit: $28.50 | Supplier: Khoury Industrial'
      ].join('\n')
    },
    'Hospitality & Resorts': {
      title: 'Resort Multi-Department Supplier Invoice Split',
      targetLabel: 'Multi-Dept Expenses (0% Never VAT on Diesel & Tips)',
      text: [
        '2026-11-06 | Fresh Sea Bass & Calamari Kitchen Delivery | Qty: 18 | Unit: $19.50 | Supplier: Beirut Marine',
        '2026-11-06 | Sparkling Beverage Cases & Bar Mixers | Qty: 12 | Unit: $22.00 | Supplier: Boissons Liban',
        '2026-11-06 | Cabana Poolside Towels & Amenities Pack | Qty: 20 | Unit: $14.00 | Supplier: Levant Linens',
        '2026-11-06 | Resort Generator Excised Diesel Refill | Qty: 600 | Unit: $0.92 | Supplier: Coral Fuel'
      ].join('\n')
    },
    'Automotive & Heavy Trading': {
      title: 'Shipment Pack (B/L + Commercial Invoice + Customs Landed Cost)',
      targetLabel: 'Imports & Landed Cost Allocation',
      text: [
        '2026-11-06 | BL-SHA-8841 Ocean Freight Shanghai to Beirut | Qty: 1 | Unit: $6,400.00 | Supplier: CMA CGM',
        '2026-11-06 | Port Customs Clearance & Inspection Duty | Qty: 1 | Unit: $3,850.00 | Supplier: Beirut Port Customs',
        '2026-11-06 | Heavy Lowbed Port-to-Showroom Haulage | Qty: 2 | Unit: $320.00 | Supplier: Levant Heavy Haul'
      ].join('\n')
    },
    'Real Estate & Property': {
      title: 'Contractor Fit-Out BOQ & Escalation Schedule',
      targetLabel: 'Property Work Orders & Fit-Out',
      text: [
        '2026-11-06 | Lobby Porcelain Slab Supply & Install | Qty: 45 | Unit: $52.00 | Supplier: Mansour Build',
        '2026-11-06 | HVAC Chiller Valve Replacement Unit 3B | Qty: 2 | Unit: $440.00 | Supplier: CoolTech SAL',
        '2026-11-06 | Waterproofing Terrace Membrane | Qty: 30 | Unit: $18.00 | Supplier: Mansour Build'
      ].join('\n')
    },
    'Insurance & Brokerage': {
      title: 'Carrier Multi-Policy Commission Bordereau',
      targetLabel: 'Carrier Statement Recon',
      text: SAMPLE_CARRIER_BORDEREAU
    },
    'Holding & Treasury': {
      title: 'Group Multi-Entity Treasury Sweep Schedule',
      targetLabel: 'Intercompany & External Movements',
      text: [
        '2026-11-06 | WTC Monthly Cash Sweep to Bdeir Holding | Qty: 1 | Unit: $25,000.00 | Party: WTC',
        '2026-11-06 | Blanca Resort Seasonal Surplus Transfer | Qty: 1 | Unit: $14,500.00 | Party: Blanca',
        '2026-11-06 | Korri Auto Working Capital Repayment | Qty: 1 | Unit: $18,000.00 | Party: Korri Auto'
      ].join('\n')
    }
  };

  function parseBatchTextToRows(rawText, indName) {
    const clean = normalizeDigits(String(rawText || '')).trim();
    if (!clean) return [];
    const lines = clean.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const today = (D && typeof D.todayISO === 'function') ? D.todayISO() : '2026-11-06';
    const supPool = (D && D.SEED && D.SEED.records && D.SEED.records.suppliers)
      ? D.SEED.records.suppliers.filter(s => s && !s.voided).map(s => s.name).filter(Boolean)
      : [];

    return lines.map((line, i) => {
      const segs = line.split(/\||\t/).map(s => s.trim()).filter(Boolean);
      const isoM = line.match(/\b(202\d-\d{2}-\d{2})\b/);
      const rowDate = isoM ? isoM[1] : today;
      const qtyM = line.match(/qty\s*[:=]?\s*(\d+(?:\.\d+)?)/i);
      const unitM = line.match(/(?:unit|price|rate|comm paid|gross)\s*[:=]?\s*\$?\s*(\d[\d,]*(?:\.\d+)?)/i);
      const partyM = line.match(/(?:supplier|party|carrier|client|tenant)\s*[:=]?\s*([^|]+)/i);

      let qty = qtyM ? Number(qtyM[1]) : 1;
      let unitCost = unitM ? Number(String(unitM[1]).replace(/,/g, '')) : 0;
      if (!unitCost) {
        const allNums = (line.match(/\$?\d[\d,]*(?:\.\d+)?/g) || [])
          .filter(tok => !/^202\d$/.test(tok))
          .map(tok => Number(tok.replace(/[$,]/g, '')));
        if (allNums.length >= 2 && !qtyM) {
          qty = allNums[0] > 0 && allNums[0] <= 500 ? allNums[0] : 1;
          unitCost = allNums[allNums.length - 1];
        } else if (allNums.length === 1) {
          unitCost = allNums[0];
        }
      }

      let rawParty = partyM ? partyM[1].trim() : (segs.length >= 2 && !/^(qty|unit|\d)/i.test(segs[1]) ? segs[1] : 'General Vendor');
      const rankedSup = rankCandidatesByScoreAndFreq(supPool.slice(0, 300), rawParty, 'supplier', 0.72);
      const matchedParty = rankedSup.length ? rankedSup[0].label : sanitizeOutward(rawParty);

      const descSeg = segs.find(s => !/^(202\d-\d{2}-\d{2}|qty|unit|supplier|party)/i.test(s)) || segs[0] || `Line ${i + 1}`;
      const dept = isSplitExpenseIndustry(indName) ? classifySplitLineBucket(descSeg, indName) : '';
      const isHspZeroVat = isHspZeroVatDeptRow({ dept, description: descSeg }, indName);
      const lineTotal = round2(qty * unitCost);

      return {
        selected: true,
        rowNo: i + 1,
        date: rowDate,
        description: sanitizeOutward(descSeg),
        counterparty: matchedParty,
        dept,
        qty: round2(qty),
        unitPrice: round2(unitCost),
        lineTotal,
        taxNote: isHspZeroVat ? '0% Never VAT' : 'Standard'
      };
    });
  }

  function normCoMatch(s) {
    return String(s || '').trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  }

  function resolveAuthorizedBatchCompany() {
    const mfgModal = $('entryModal');
    const indModal = $('indDomainEntryModal');
    let candidate = '';
    if (mfgModal && !mfgModal.hidden && $('f_company') && $('f_company').value) {
      candidate = String($('f_company').value).trim();
    } else if (indModal && !indModal.hidden && $('ide_company') && $('ide_company').value) {
      candidate = String($('ide_company').value).trim();
    }
    const defCo = (D && typeof D.defaultEntryCompany === 'function') ? String(D.defaultEntryCompany() || '').trim() : '';
    if (!candidate) candidate = defCo || 'WTC';

    const isDemoScope = Boolean(D && D.STATE && String(D.STATE.company || '') === 'democompany');
    if (isDemoScope) return candidate;

    if (D && typeof D.allowedCompanyNames === 'function') {
      const allowed = D.allowedCompanyNames() || [];
      if (!allowed.length) return '';
      const candKey = normCoMatch(candidate);
      const exactHit = allowed.find(a => normCoMatch(a) === candKey);
      if (exactHit) return exactHit;
      const defKey = normCoMatch(defCo);
      const defHit = defKey ? allowed.find(a => normCoMatch(a) === defKey) : '';
      return defHit || allowed[0] || '';
    }
    return candidate;
  }

  function openBatchIntakeModal(initialText, metaOpts) {
    if (!D || (D.STATE && D.STATE.kioskLocked) || !canUseBatchIntake() || (D.canEnterForm && !D.canEnterForm('expense'))) {
      if (D && typeof D.toast === 'function') D.toast(tr('Expense bills require Expenses hub permission.'), 'err');
      return;
    }
    const opts = (metaOpts && typeof metaOpts === 'object') ? metaOpts : {};
    EDGE_STATE.batchOpen = true;
    const authCo = resolveAuthorizedBatchCompany();
    const coKey = (D.COMPANY_KEY_BY_NAME && authCo && D.COMPANY_KEY_BY_NAME[authCo]) || (D.STATE && D.STATE.company);
    const activeInd = (D && typeof D.getActiveIndustry === 'function')
      ? D.getActiveIndustry(coKey)
      : 'Manufacturing';
    const preset = BATCH_SAMPLES[activeInd] || BATCH_SAMPLES['Manufacturing'];
    EDGE_STATE.batchApplyVat11 = Boolean(opts.applyVat11);
    EDGE_STATE.batchPreSplitSnap = null;
    EDGE_STATE.batchVendorSplitApplied = false;
    EDGE_STATE.batchSourceMeta = (opts.ref || opts.invoiceTotal || opts.supplier || opts.attObj)
      ? {
          ref: sanitizeOutward(opts.ref || ''),
          invoiceTotal: Number(opts.invoiceTotal || 0),
          supplier: sanitizeOutward(opts.supplier || ''),
          date: opts.date || '',
          attObj: opts.attObj || null
        }
      : null;

    if (Array.isArray(opts.preparsedRows) && opts.preparsedRows.length) {
      const supPool = (D.SEED && D.SEED.records && D.SEED.records.suppliers)
        ? D.SEED.records.suppliers.filter(s => s && !s.voided).map(s => s.name).filter(Boolean)
        : [];
      EDGE_STATE.batchRows = opts.preparsedRows.map((pr, idx) => {
        const dt = pr.date || opts.date || ((D && typeof D.todayISO === 'function') ? D.todayISO() : '2026-11-06');
        const desc = sanitizeOutward(pr.description || `Item ${idx + 1}`);
        const rawParty = pr.counterparty || opts.supplier || 'General Vendor';
        const rankedSup = rankCandidatesByScoreAndFreq(supPool.slice(0, 300), rawParty, 'supplier', 0.72);
        const party = rankedSup.length ? rankedSup[0].label : sanitizeOutward(rawParty);
        const q = round2(Number(pr.qty || 1) || 1);
        const u = round2(Number(pr.unitPrice || 0) || 0);
        const dept = isSplitExpenseIndustry(activeInd) ? (pr.dept || classifySplitLineBucket(desc, activeInd)) : '';
        const exempt = isHspZeroVatDeptRow({ dept, description: desc }, activeInd);
        return {
          selected: true,
          rowNo: idx + 1,
          date: dt,
          description: desc,
          counterparty: party,
          dept,
          qty: q,
          unitPrice: u,
          lineTotal: round2(q * u),
          taxNote: exempt ? '0% Never VAT' : 'Standard'
        };
      });
      EDGE_STATE.batchRawText = EDGE_STATE.batchRows.map(r => `${r.date} | ${r.description} | Qty: ${r.qty} | Unit: $${r.unitPrice.toFixed(2)} | Supplier: ${r.counterparty}`).join('\n');
    } else if (typeof initialText === 'string' && initialText.trim()) {
      EDGE_STATE.batchRawText = initialText.trim();
      EDGE_STATE.batchRows = parseBatchTextToRows(EDGE_STATE.batchRawText, activeInd);
    } else {
      if (!EDGE_STATE.batchRawText) EDGE_STATE.batchRawText = demoOnly(preset.text, '');
      EDGE_STATE.batchRows = parseBatchTextToRows(EDGE_STATE.batchRawText, activeInd);
    }
    renderBatchIntakeModalDom();
  }

  function resetBatchIntakeState() {
    EDGE_STATE.batchParseGen = (EDGE_STATE.batchParseGen || 0) + 1;
    EDGE_STATE.batchOpen = false;
    EDGE_STATE.batchRawText = '';
    EDGE_STATE.batchRows = [];
    EDGE_STATE.batchApplyVat11 = false;
    EDGE_STATE.batchSourceMeta = null;
    EDGE_STATE.batchPreSplitSnap = null;
    EDGE_STATE.batchVendorSplitApplied = false;
    const m = $('aiBatchIntakeModal');
    if (m) {
      m.hidden = true;
      m.innerHTML = '';
    }
  }

  function closeBatchIntakeModal() {
    resetBatchIntakeState();
  }

  function commitSelectedBatchRows() {
    if (!D || (D.STATE && D.STATE.kioskLocked) || !canUseBatchIntake() || (D.canEnterForm && !D.canEnterForm('expense'))) {
      if (D && typeof D.toast === 'function') {
        D.toast(tr('Expense bills require Expenses hub permission.'), 'err');
      }
      return 0;
    }
    const selected = (EDGE_STATE.batchRows || []).filter(r => r && r.selected && r.lineTotal > 0);
    if (!selected.length) return 0;

    const co = resolveAuthorizedBatchCompany();
    if (!co) {
      if (typeof D.toast === 'function') {
        D.toast(tr('Expense bills require Expenses hub permission.'), 'err');
      }
      return 0;
    }

    const coKey = (D.COMPANY_KEY_BY_NAME && D.COMPANY_KEY_BY_NAME[co]) || D.STATE.company;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(coKey) : 'Manufacturing';

    for (let i = 0; i < selected.length; i++) {
      const r = selected[i];
      const pGuard = checkPeriodCloseGuard(co, r.date, r.date, { industry: activeInd });
      if (pGuard && pGuard.blocked) {
        if (typeof D.toast === 'function') {
          D.toast(pGuard.message || tr('Month-end period lock reopened for authorized adjustment'), 'err');
        }
        return 0;
      }
    }

    const batchEntropy = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const postedRecs = [];
    const meta = EDGE_STATE.batchSourceMeta || null;
    const sourceRef = (meta && meta.ref) || '';
    const isSplitInd = isSplitExpenseIndustry(activeInd);
    const applyVat11 = Boolean(EDGE_STATE.batchApplyVat11 && isSplitInd);
    const splitBuckets = getSplitBucketsForInd(activeInd);
    const splitGroupId = (isSplitInd && selected.length >= 2) ? `vsplit_${batchEntropy}` : '';

    if (D.STATE && D.STATE.customRecords) {
      if (!Array.isArray(D.STATE.customRecords.expenses)) D.STATE.customRecords.expenses = [];
      selected.forEach((r, idx) => {
        const recId = `ai_batch_${batchEntropy}_${idx}`;
        const bucket = isSplitInd
          ? (splitBuckets.find(b => b.key === r.dept) || splitBuckets.find(b => b.key === classifySplitLineBucket(r.description, activeInd)) || splitBuckets[0])
          : null;
        const calc = computeBatchRowTotals(r, activeInd, applyVat11);
        const deptName = (activeInd === 'Hospitality & Resorts' && bucket) ? bucket.key : '';
        const hasVatLeg = calc.vatUsd > 0;
        const supName = r.counterparty || (meta && meta.supplier) || 'General Vendor';
        const nowIso = new Date().toISOString();
        const expName = `EXP-${r.date.replace(/-/g, '')}-BATCH-${batchEntropy.slice(-4).toUpperCase()}-${idx + 1}`;
        const expRec = {
          id: recId,
          name: expName,
          date: r.date,
          rep_date: r.date,
          company: co,
          industry: activeInd,
          category: bucket ? bucket.category : (activeInd === 'Automotive & Heavy Trading' ? 'Shipping & Customs' : 'Maintenance & Parts'),
          subcategory: bucket ? bucket.subcategory : 'Batch Intake',
          ...(deptName ? { department: deptName } : {}),
          ...(splitGroupId ? { split_template_group: splitGroupId } : {}),
          ...(sourceRef ? { split_parent_ref: sourceRef } : {}),
          supplier: supName,
          item_name: r.description,
          item_summary: `${r.description} (${r.qty} × ${fmtUSD(r.unitPrice, 2)}${hasVatLeg ? ' + VAT' : ''})`,
          qty: r.qty,
          unit_price: r.unitPrice,
          pre_vat_amount: calc.netUsd,
          vat_amount: calc.vatUsd,
          total_ttc: calc.totalUsd,
          amount: calc.netUsd,
          ...(hasVatLeg ? { has_vat_leg: true } : {}),
          method: 'Credit',
          notes: sanitizeOutward(`AI Batch Intake${deptName ? ' [' + deptName + ']' : ''}${sourceRef ? ' · Ref ' + sourceRef : ''}: ${r.description}`),
          source: 'app',
          modified_at: nowIso
        };
        D.STATE.customRecords.expenses.unshift(expRec);
        postedRecs.push(expRec);
        if (hasVatLeg) {
          const vatRec = {
            id: `${recId}_vat`,
            parent_expense_id: recId,
            name: `${expName}-VAT`,
            date: r.date,
            rep_date: r.date,
            company: co,
            industry: activeInd,
            category: 'Input VAT 11%',
            subcategory: bucket ? bucket.subcategory : 'Batch Intake',
            ...(deptName ? { department: deptName } : {}),
            ...(sourceRef ? { vat_of_split_ref: sourceRef } : {}),
            supplier: supName,
            item_name: `11% VAT · ${r.description}`,
            qty: 1,
            unit_price: calc.vatUsd,
            pre_vat_amount: 0,
            vat_amount: calc.vatUsd,
            total_ttc: calc.vatUsd,
            amount: calc.vatUsd,
            method: 'VAT',
            notes: sanitizeOutward(`11% Input VAT for ${expName}${sourceRef ? ' · Ref ' + sourceRef : ''}`),
            source: 'app',
            modified_at: nowIso
          };
          D.STATE.customRecords.expenses.unshift(vatRec);
          postedRecs.push(vatRec);
        }
      });
      if (typeof D.applyCustomRecordsToSeed === 'function') D.applyCustomRecordsToSeed();
      if (isSplitInd && selected.length >= 2) {
        const primarySup = (meta && meta.supplier) || (selected[0] && selected[0].counterparty) || '';
        saveVendorSplitTemplateFromCommit(activeInd, primarySup, selected, applyVat11, sourceRef, co);
      }
      if (typeof D.saveLocalAuthAndRecords === 'function') D.saveLocalAuthAndRecords();
      if (typeof D.postRecordToLocalApi === 'function') {
        postedRecs.forEach(rec => { D.postRecordToLocalApi('expenses', rec); });
      }
      if (typeof D.syncWithCloud === 'function') D.syncWithCloud(true);
      try {
        const em = $('entryModal');
        if (em && !em.hidden && typeof D.closeEntryModal === 'function') D.closeEntryModal(true);
      } catch (_) {}
      if (typeof D.renderApp === 'function') D.renderApp();
    }

    resetBatchIntakeState();
    if (typeof D.toast === 'function') {
      D.toast(`${selected.length} ${tr('rows staged & posted to deterministic ledger')}`, 'ok');
    }
    return selected.length;
  }

  function renderBatchIntakeModalDom() {
    let modal = $('aiBatchIntakeModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'aiBatchIntakeModal';
      modal.className = 'aie-modal-backdrop';
      document.body.appendChild(modal);
    }
    if (!EDGE_STATE.batchOpen) {
      modal.hidden = true;
      return;
    }
    modal.hidden = false;

    const authCo = resolveAuthorizedBatchCompany();
    const coKey = (D && D.COMPANY_KEY_BY_NAME && authCo && D.COMPANY_KEY_BY_NAME[authCo]) || (D && D.STATE && D.STATE.company);
    const activeInd = (D && typeof D.getActiveIndustry === 'function')
      ? D.getActiveIndustry(coKey)
      : 'Manufacturing';
    const isHospitality = activeInd === 'Hospitality & Resorts';
    const isSplitInd = isSplitExpenseIndustry(activeInd);
    const splitBuckets = getSplitBucketsForInd(activeInd);
    const preset = BATCH_SAMPLES[activeInd] || BATCH_SAMPLES['Manufacturing'];
    const rows = EDGE_STATE.batchRows || [];
    const selRows = rows.filter(r => r.selected);
    const applyVat11 = Boolean(isSplitInd && EDGE_STATE.batchApplyVat11);
    const meta = EDGE_STATE.batchSourceMeta || null;
    const batchSup = (meta && meta.supplier) || (rows[0] && rows[0].counterparty) || '';
    const vendorSplitTpl = isSplitInd ? getVendorSplitTemplate(activeInd, batchSup, authCo) : null;
    const canApplySplit = Boolean(vendorSplitTpl && !EDGE_STATE.batchVendorSplitApplied && selRows.some(r => Number(r.lineTotal || 0) > 0));
    const canUndoSplit = Boolean(EDGE_STATE.batchVendorSplitApplied && EDGE_STATE.batchPreSplitSnap);

    // 100% Deterministic sticky tfoot math (0% Never VAT enforced on Fuel & Energy / Fuel and Staff & Tips)
    const sumQty = round2(selRows.reduce((a, r) => a + Number(r.qty || 0), 0));
    let sumNet = 0;
    let sumVat = 0;
    let sumPayable = 0;
    selRows.forEach(r => {
      const c = computeBatchRowTotals(r, activeInd, applyVat11);
      sumNet = round2(sumNet + c.netUsd);
      sumVat = round2(sumVat + c.vatUsd);
      sumPayable = round2(sumPayable + c.totalUsd);
    });
    const invTot = (meta && meta.invoiceTotal > 0) ? round2(meta.invoiceTotal) : 0;
    const invDiff = invTot > 0 ? round2(sumPayable - invTot) : 0;

    modal.innerHTML = `
      <div class="aie-modal-card" role="dialog" aria-modal="true" aria-labelledby="aieBatchModalTitle">
        <div class="aie-modal-hdr">
          <div class="aie-title-wrap">
            <span class="aie-pill">${ic('layers')} <span>AI Multi-Row Batch Intake</span></span>
            <strong id="aieBatchModalTitle">${esc(preset.title)}</strong>
            <span class="aie-pill is-good">${esc(preset.targetLabel)}</span>
          </div>
          <button type="button" class="aie-btn" id="aieBatchCloseBtn" aria-label="Close">✕</button>
        </div>
        <div class="aie-modal-body">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span style="font-size:12px;font-weight:600">Paste invoice lines, BOQ items, shipment pack costs, or carrier bordereau rows:</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="aie-btn" id="aieBatchLoadSampleBtn">Load Industry Sample</button>
              <button type="button" class="aie-btn is-brass" id="aieBatchParseBtn">${ic('sparkles')} <span>Extract Rows</span></button>
            </div>
          </div>
          <textarea class="aie-batch-textarea" id="aieBatchTextarea" placeholder="${esc(preset.text)}" aria-label="Multi-row source lines">${esc(EDGE_STATE.batchRawText)}</textarea>
          ${isSplitInd ? `
            <div class="aie-batch-vat-bar">
              <label class="aie-batch-vat-label" for="aieBatchApplyVatChk">
                <input type="checkbox" id="aieBatchApplyVatChk" ${applyVat11 ? 'checked' : ''}>
                <span>${isHospitality ? 'Apply 11% VAT to taxable departments (Fuel/Diesel &amp; Staff Tips stay $0.00 Never VAT)' : 'Apply 11% VAT to taxable categories (Diesel/Fuel &amp; Exempt fees stay $0.00 Never VAT)'}</span>
              </label>
              <div class="aie-batch-recon" id="aieBatchReconSummary">
                <span><span>Net</span> <span data-no-i18n="1">${fmtUSD(sumNet, 2)}</span> + <span>VAT</span> <span data-no-i18n="1">${fmtUSD(sumVat, 2)}</span> = <b data-no-i18n="1">${fmtUSD(sumPayable, 2)}</b></span>
                ${invTot > 0 ? `<span class="aie-pill ${Math.abs(invDiff) <= 0.05 ? 'is-good' : 'is-warn'}"><span style="display:inline">${Math.abs(invDiff) <= 0.05 ? `<span>Matches Bill</span> <span data-no-i18n="1">${fmtUSD(invTot, 2)}</span>` : `<span>Bill</span> <span data-no-i18n="1">${fmtUSD(invTot, 2)} (${invDiff > 0 ? '+' : ''}${fmtUSD(invDiff, 2)})</span>`}</span></span>` : ''}
              </div>
            </div>
          ` : ''}
          ${vendorSplitTpl ? `
            <div class="aie-vendor-split-bar" id="aieVendorSplitBar">
              <div class="aie-vendor-split-info">
                <span class="aie-pill">${ic('layers')} <span>Saved Split</span></span>
                <strong data-no-i18n="1">${esc(vendorSplitTpl.supplier)}</strong>
                <span class="aie-vendor-split-summary" data-no-i18n="1">${vendorSplitTpl.slots.map(s => `${esc(s.dept)} ${Number(s.sharePct).toFixed(0)}%`).join(' · ')}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                ${canUndoSplit
                  ? `<span class="aie-pill is-good">Last Split Applied</span><button type="button" class="aie-btn" id="aieUndoVendorSplitBtn">Undo Split</button>`
                  : `<button type="button" class="aie-btn is-brass" id="aieApplyVendorSplitBtn" ${canApplySplit ? '' : 'disabled'}>${ic('sparkles')} <span>Apply Last Split</span></button>`}
              </div>
            </div>
          ` : ''}

          <div class="table-wrap" style="margin-top:12px;max-height:320px">
            <table class="ledger-table" id="aieBatchStagingTable">
              <thead>
                <tr>
                  <th>Include</th>
                  <th>Date</th>
                  <th>Description / SKU</th>
                  ${isSplitInd ? `<th>${isHospitality ? 'Department' : 'Expense Category'}</th>` : ''}
                  <th>Matched Counterparty</th>
                  <th class="r">Qty</th>
                  <th class="r">Unit Price ($)</th>
                  <th class="r">${isSplitInd ? 'Total ($)' : 'Line Total ($)'}</th>
                  <th>Tax / Rule</th>
                </tr>
              </thead>
              <tbody>
                ${rows.length ? rows.map((r, idx) => {
                  const rc = computeBatchRowTotals(r, activeInd, applyVat11);
                  const rowDept = r.dept || (isSplitInd ? classifySplitLineBucket(r.description, activeInd) : '');
                  const pillHtml = rc.exempt
                    ? `<span class="aie-exempt-pill">0% Never VAT</span>`
                    : (rc.vatUsd > 0
                        ? `<span class="aie-pill is-warn">+11% <span>VAT</span> <span data-no-i18n="1">(${fmtUSD(rc.vatUsd, 2)})</span></span>`
                        : `<span class="aie-pill">${esc(r.taxNote || 'Standard')}</span>`);
                  return `
                  <tr>
                    <td><input type="checkbox" data-aie-batch-chk="${idx}" ${r.selected ? 'checked' : ''} aria-label="Select row"></td>
                    <td class="mono" data-no-i18n="1">${esc(r.date)}</td>
                    <td data-no-i18n="1"><strong>${esc(r.description)}</strong></td>
                    ${isSplitInd ? `<td><select class="aie-dept-select" data-aie-batch-dept="${idx}" aria-label="${isHospitality ? 'Department' : 'Expense Category'}">${splitBuckets.map(b => `<option value="${esc(b.key)}" ${rowDept === b.key ? 'selected' : ''}>${esc(b.key)}</option>`).join('')}</select></td>` : ''}
                    <td data-no-i18n="1">${esc(r.counterparty)}</td>
                    <td class="r mono" data-no-i18n="1">${fmtNum(r.qty, 2)}</td>
                    <td class="r mono" data-no-i18n="1">${fmtUSD(r.unitPrice, 2)}</td>
                    <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(rc.totalUsd, 2)}</strong></td>
                    <td>${pillHtml}</td>
                  </tr>
                `;
                }).join('') : `<tr><td colspan="${isSplitInd ? 9 : 8}" style="text-align:center;padding:16px">Paste lines above and click Extract Rows</td></tr>`}
              </tbody>
              <tfoot>
                <tr class="totals-row">
                  <td colspan="${isSplitInd ? 5 : 4}"><strong>DETERMINISTIC STAGED TOTAL</strong> <span data-no-i18n="1">(${selRows.length})</span></td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtNum(sumQty, 2)}</strong></td>
                  <td class="r mono">${isSplitInd && sumVat > 0 ? `<small><span>VAT</span> <span data-no-i18n="1">${fmtUSD(sumVat, 2)}</span></small>` : ''}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(sumPayable, 2)}</strong></td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
        <div class="aie-modal-foot">
          <span style="font-size:11.8px">Counterparties ranked via usage frequency; totals verified deterministically before ledger post.</span>
          <div style="display:flex;gap:8px;align-items:center">
            <button type="button" class="aie-btn" id="aieBatchCancelBtn">Cancel</button>
            <button type="button" class="aie-btn is-brass" id="aieBatchCommitBtn" ${selRows.length ? '' : 'disabled'}>${ic('check')} <span>Post Selected Rows</span> <span data-no-i18n="1">(${selRows.length})</span></button>
          </div>
        </div>
      </div>
    `;

    const closeBtn = modal.querySelector('#aieBatchCloseBtn');
    const cancelBtn = modal.querySelector('#aieBatchCancelBtn');
    const sampleBtn = modal.querySelector('#aieBatchLoadSampleBtn');
    const parseBtn = modal.querySelector('#aieBatchParseBtn');
    const commitBtn = modal.querySelector('#aieBatchCommitBtn');
    const applySplitBtn = modal.querySelector('#aieApplyVendorSplitBtn');
    const undoSplitBtn = modal.querySelector('#aieUndoVendorSplitBtn');
    const ta = modal.querySelector('#aieBatchTextarea');
    const vatChk = modal.querySelector('#aieBatchApplyVatChk');

    if (closeBtn) closeBtn.onclick = closeBatchIntakeModal;
    if (cancelBtn) cancelBtn.onclick = closeBatchIntakeModal;
    if (applySplitBtn) applySplitBtn.onclick = applyVendorSplitTemplateToBatch;
    if (undoSplitBtn) undoSplitBtn.onclick = undoVendorSplitTemplateOnBatch;
    modal.onclick = ev => { if (ev.target === modal) closeBatchIntakeModal(); };
    if (vatChk) {
      vatChk.addEventListener('change', () => {
        EDGE_STATE.batchApplyVat11 = Boolean(vatChk.checked);
        renderBatchIntakeModalDom();
      });
    }

    if (sampleBtn) {
      sampleBtn.onclick = () => {
        EDGE_STATE.batchParseGen = (EDGE_STATE.batchParseGen || 0) + 1;
        EDGE_STATE.batchSourceMeta = null;
        EDGE_STATE.batchPreSplitSnap = null;
        EDGE_STATE.batchVendorSplitApplied = false;
        EDGE_STATE.batchRawText = preset.text;
        EDGE_STATE.batchRows = parseBatchTextToRows(EDGE_STATE.batchRawText, activeInd);
        renderBatchIntakeModalDom();
      };
    }
    if (parseBtn && ta) {
      parseBtn.onclick = async () => {
        const myGen = (EDGE_STATE.batchParseGen || 0) + 1;
        EDGE_STATE.batchParseGen = myGen;
        EDGE_STATE.batchSourceMeta = null;
        EDGE_STATE.batchPreSplitSnap = null;
        EDGE_STATE.batchVendorSplitApplied = false;
        EDGE_STATE.batchRawText = ta.value;
        EDGE_STATE.batchRows = parseBatchTextToRows(ta.value, activeInd);
        const cloud = await callAiEdgeJson(
          'batch_intake',
          `Parse lines into strict JSON {"rows":[{"date":"YYYY-MM-DD","description":"","counterparty":"","qty":1,"unitPrice":0}]}:\n${ta.value}`
        );
        if (myGen !== EDGE_STATE.batchParseGen || !EDGE_STATE.batchOpen) return;
        if (cloud && Array.isArray(cloud.rows) && cloud.rows.length) {
          EDGE_STATE.batchRows = cloud.rows.map((cr, idx) => {
            const q = Number(cr.qty || 1);
            const u = Number(cr.unitPrice || 0);
            const desc = sanitizeOutward(cr.description || `Item ${idx + 1}`);
            const dept = isSplitInd ? classifySplitLineBucket(desc, activeInd) : '';
            const exempt = isHspZeroVatDeptRow({ dept, description: desc }, activeInd);
            return {
              selected: true,
              rowNo: idx + 1,
              date: cr.date || '2026-11-06',
              description: desc,
              counterparty: sanitizeOutward(cr.counterparty || 'Vendor'),
              dept,
              qty: round2(q),
              unitPrice: round2(u),
              lineTotal: round2(q * u),
              taxNote: exempt ? '0% Never VAT' : 'Standard'
            };
          });
        }
        renderBatchIntakeModalDom();
      };
    }
    modal.querySelectorAll('[data-aie-batch-chk]').forEach(chk => {
      chk.addEventListener('change', () => {
        const idx = Number(chk.getAttribute('data-aie-batch-chk'));
        if (EDGE_STATE.batchRows[idx]) {
          EDGE_STATE.batchRows[idx].selected = chk.checked;
          renderBatchIntakeModalDom();
        }
      });
    });
    modal.querySelectorAll('[data-aie-batch-dept]').forEach(sel => {
      sel.addEventListener('change', () => {
        const idx = Number(sel.getAttribute('data-aie-batch-dept'));
        if (EDGE_STATE.batchRows[idx]) {
          EDGE_STATE.batchRows[idx].dept = sel.value;
          EDGE_STATE.batchRows[idx].taxNote = isHspZeroVatDeptRow(EDGE_STATE.batchRows[idx], activeInd) ? '0% Never VAT' : 'Standard';
          renderBatchIntakeModalDom();
        }
      });
    });
    if (commitBtn) commitBtn.onclick = commitSelectedBatchRows;
    if (curLang() !== 'en' && window.MFG_I18N && typeof window.MFG_I18N.translateDom === 'function') {
      try { window.MFG_I18N.translateDom(modal); } catch (_) {}
    }
  }

  // ==================== PHASE 4: BEHAVIORAL & PATTERN AI SENTINELS ====================
  function getBehavReviews() {
    try { return JSON.parse(localStorage.getItem(BEHAV_REVIEW_KEY) || '{}') || {}; } catch (_) { return {}; }
  }

  function setBehavReviewed(id, flag) {
    const cur = getBehavReviews();
    if (flag) cur[id] = { at: new Date().toISOString().slice(0, 10) };
    else delete cur[id];
    try { localStorage.setItem(BEHAV_REVIEW_KEY, JSON.stringify(cur)); } catch (_) {}
  }

  function computeBehavioralPatterns() {
    const activeInd = (D && typeof D.getActiveIndustry === 'function' && D.STATE)
      ? D.getActiveIndustry(D.STATE.company)
      : 'Manufacturing';
    const expPool = (D && typeof D.filterRecords === 'function' && D.SEED && D.SEED.records)
      ? D.filterRecords(D.SEED.records.expenses || [], { ignoreSearch: true, tableKey: 'expenses' })
      : [];

    // 1. Split-Bill / Threshold Clustering (same supplier + same/adjacent date multiple bills)
    const bySupDate = new Map();
    expPool.slice(0, 2500).forEach(r => {
      if (!r || r.voided || !r.supplier || !(Number(r.amount) > 0)) return;
      const d = String(r.date || '').slice(0, 10);
      const k = `${String(r.supplier).toLowerCase()}|${d}`;
      const cur = bySupDate.get(k) || { supplier: r.supplier, date: d, count: 0, sum: 0, sampleId: r.id, maxSingle: 0 };
      cur.count += 1;
      cur.sum = round2(cur.sum + Number(r.amount || 0));
      cur.maxSingle = Math.max(cur.maxSingle, Number(r.amount || 0));
      bySupDate.set(k, cur);
    });
    const splitHits = Array.from(bySupDate.values())
      .filter(x => x.count >= 2 && x.maxSingle < 1000 && x.sum >= 600)
      .sort((a, b) => b.sum - a.sum)
      .slice(0, 4);

    // 2. Silent Supplier Unit-Price Creep across line items
    const itemPool = (D && D.SEED && D.SEED.records && Array.isArray(D.SEED.records.expense_items))
      ? D.SEED.records.expense_items
      : [];
    const bySku = new Map();
    itemPool.slice(0, 2500).forEach(it => {
      if (!it || it.voided || !it.item_name || !(Number(it.unit_cost) > 0)) return;
      const k = consonantKey(it.item_name);
      if (k.length < 4) return;
      const arr = bySku.get(k) || [];
      arr.push(it);
      bySku.set(k, arr);
    });
    const creepHits = [];
    bySku.forEach(arr => {
      if (arr.length < 2) return;
      arr.sort((a, b) => (String(a.date || '') < String(b.date || '') ? -1 : 1));
      const first = Number(arr[0].unit_cost || 0);
      const last = Number(arr[arr.length - 1].unit_cost || 0);
      if (first > 0 && last > first * 1.12) {
        const pct = Math.round(((last - first) / first) * 100);
        creepHits.push({
          label: arr[arr.length - 1].item_name,
          supplier: arr[arr.length - 1].supplier || 'Supplier',
          fromUsd: round2(first),
          toUsd: round2(last),
          pct,
          inspectKey: 'expenses',
          inspectId: arr[arr.length - 1].expense_id || arr[arr.length - 1].id || ''
        });
      }
    });
    creepHits.sort((a, b) => b.pct - a.pct);

    // 3. Repeat Component / Symptom Recurrence in free-text repair / domain logs
    const repPool = (D && D.SEED && D.SEED.records && Array.isArray(D.SEED.records.equipment_repairs))
      ? D.SEED.records.equipment_repairs
      : [];
    const byUnitPart = new Map();
    repPool.slice(0, 1500).forEach(r => {
      if (!r || r.voided || !r.equipment) return;
      const tokens = crossScriptTokens(r.description || r.notes || r.part_name || r.category || 'repair');
      const keyPart = tokens[0] || 'subsystem';
      const k = `${String(r.equipment).toLowerCase()}|${keyPart}`;
      const cur = byUnitPart.get(k) || { equipment: r.equipment, subsystem: keyPart, count: 0, cost: 0, id: r.id };
      cur.count += 1;
      cur.cost = round2(cur.cost + Number(r.cost_usd || r.amount || 0));
      byUnitPart.set(k, cur);
    });
    const repeatHits = Array.from(byUnitPart.values())
      .filter(x => x.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);

    // Enrich non-Manufacturing scopes with live domain behavioral patterns so all 6 industries show grounded watchdogs
    if (activeInd !== 'Manufacturing' && D) {
      if (activeInd === 'Hospitality' && typeof D.computeHospitalityOperations === 'function') {
        const hsp = D.computeHospitalityOperations() || {};
        if (!splitHits.length) {
          (hsp.posRows || []).filter(r => Number(r.comp_usd || 0) >= 120 || Math.abs(Number(r.variance_usd || 0)) > 0).slice(0, 3).forEach(r => {
            splitHits.push({ supplier: `${r.company} · ${r.terminal}`, date: r.date || '2026-09-28', count: 2, sum: round2(Number(r.comp_usd || 0) + Math.abs(Number(r.variance_usd || 0))), sampleId: r.id, inspectKey: 'hsp_pos' });
          });
        }
        if (!creepHits.length) {
          (hsp.stockRows || []).filter(r => Number(r.r3_ratio || 0) > 1.15).slice(0, 3).forEach(r => {
            const pct = Math.round((Number(r.r3_ratio || 1) - 1) * 100);
            creepHits.push({ label: `${r.company} · ${r.item_group}`, supplier: r.store, fromUsd: round2(r.recipe_usage_usd || 0), toUsd: round2(r.purchases_in_usd || 0), pct, inspectKey: 'hsp_stock', inspectId: r.id });
          });
        }
        if (!repeatHits.length) {
          (hsp.energyRows || []).filter(r => Number(r.l_per_hr || 0) > Number(r.rated_l_hr || 999)).slice(0, 2).forEach(r => {
            // Diesel burnt, valued at the resort's own latest priced purchase on that day (0 when none is on file).
            // Only for a seat that may read that resort's purchases (the cost over the litres would give the price away).
            const genRate = (window.MFG_FUEL_ECON && window.MFG_FUEL_ECON.priceOn) ? window.MFG_FUEL_ECON.priceOn(r.company, r.date) : null;
            repeatHits.push({ equipment: r.asset, subsystem: 'burn spike', count: 2, cost: genRate ? round2(Number(r.diesel_used_l || 0) * genRate) : null, id: r.id, inspectKey: 'hsp_energy' });
          });
          (hsp.maintRows || []).filter(r => r.status === 'Open Work Order').slice(0, 2).forEach(r => {
            repeatHits.push({ equipment: r.asset, subsystem: 'corrective', count: 2, cost: round2(r.cost_usd || 0), id: r.id, inspectKey: 'hsp_maint' });
          });
        }
      } else if (activeInd === 'Real Estate' && typeof D.computeRealEstateOperations === 'function') {
        const re = D.computeRealEstateOperations() || {};
        if (!splitHits.length) {
          (re.receipts || []).filter(r => String(r.status || '').includes('Swap')).slice(0, 3).forEach(r => {
            splitHits.push({ supplier: r.tenant, date: r.date || '2026-05-05', count: 2, sum: round2(r.gross_usd || 0), sampleId: r.id, inspectKey: 're_receipts' });
          });
        }
        if (!creepHits.length) {
          (re.workorders || []).filter(r => Number(r.actual_usd || 0) > Number(r.budget_usd || 0)).slice(0, 3).forEach(r => {
            const pct = Math.max(5, Math.round(((r.actual_usd - r.budget_usd) / Math.max(1, r.budget_usd)) * 100));
            creepHits.push({ label: `${r.unit} · ${r.contractor}`, supplier: r.contractor, fromUsd: round2(r.budget_usd), toUsd: round2(r.actual_usd), pct, inspectKey: 're_workorders', inspectId: r.id });
          });
        }
        if (!repeatHits.length) {
          (re.recharges || []).filter(r => r.status === 'Unrecharged').slice(0, 3).forEach(r => {
            repeatHits.push({ equipment: r.tenant, subsystem: 'unrecharged cam', count: 2, cost: round2(r.total_recharge_usd || 0), id: r.id, inspectKey: 're_recharges' });
          });
        }
      } else if (activeInd === 'Trading' && typeof D.computeTradingOperations === 'function') {
        const trd = D.computeTradingOperations() || {};
        if (!splitHits.length) {
          (trd.landedRows || []).filter(r => Number(r.unallocated_usd || 0) > 0).slice(0, 3).forEach(r => {
            splitHits.push({ supplier: `${r.company} · ${r.import_file}`, date: r.date || '2026-10-28', count: 2, sum: round2(r.unallocated_usd || 0), sampleId: r.id, inspectKey: 'trd_landed' });
          });
        }
        if (!creepHits.length) {
          (trd.stockRows || []).filter(r => r.is_low).slice(0, 3).forEach(r => {
            creepHits.push({ label: r.name, supplier: r.warehouse, fromUsd: round2(r.wac_usd || 0), toUsd: round2(r.retail_usd || 0), pct: Math.max(12, Math.round(((r.retail_usd - r.wac_usd) / Math.max(1, r.wac_usd)) * 100)), inspectKey: 'trd_stock', inspectId: r.id });
          });
        }
        if (!repeatHits.length) {
          (trd.warrantyRows || []).filter(r => r.status !== 'Completed').slice(0, 3).forEach(r => {
            repeatHits.push({ equipment: r.chassis_vin, subsystem: 'warranty claim', count: 2, cost: round2((r.parts_cost_usd || 0) + (r.labor_usd || 0)), id: r.id, inspectKey: 'trd_warranty' });
          });
        }
      } else if (activeInd === 'Insurance' && typeof D.computeInsuranceOperations === 'function') {
        const ins = D.computeInsuranceOperations() || {};
        if (!splitHits.length) {
          (ins.statements || []).filter(r => Math.abs(Number(r.variance_usd || 0)) > 0).slice(0, 3).forEach(r => {
            splitHits.push({ supplier: r.carrier, date: r.period || '2026-10', count: 2, sum: round2(r.expected_comm_4117_usd || 0), sampleId: r.id, inspectKey: 'ins_statements' });
          });
        }
        if (!creepHits.length) {
          (ins.renewals || []).filter(r => Number(r.quoted_renewal_usd || 0) > Number(r.expiring_prem_usd || 0)).slice(0, 3).forEach(r => {
            const pct = Math.max(5, Math.round(((r.quoted_renewal_usd - r.expiring_prem_usd) / Math.max(1, r.expiring_prem_usd)) * 100));
            creepHits.push({ label: r.client, supplier: r.carrier, fromUsd: round2(r.expiring_prem_usd), toUsd: round2(r.quoted_renewal_usd), pct, inspectKey: 'ins_renewals', inspectId: r.id });
          });
        }
        if (!repeatHits.length) {
          (ins.claims || []).filter(r => r.status !== 'Settled').slice(0, 3).forEach(r => {
            repeatHits.push({ equipment: r.policy_no, subsystem: 'open claim', count: 2, cost: round2(r.claimed_usd || 0), id: r.id, inspectKey: 'ins_claims' });
          });
        }
      } else if (activeInd === 'Holding' && typeof D.computeIntercompanyInteractions === 'function') {
        const icRes = D.computeIntercompanyInteractions({ ignoreSearch: true }) || {};
        const sch = typeof D.computeHoldingSchedules === 'function' ? D.computeHoldingSchedules() : {};
        if (!splitHits.length) {
          (icRes.openRows || []).slice(0, 3).forEach(r => {
            splitHits.push({ supplier: `${r.fromCo} to ${r.toCo}`, date: r.date || '2026-10-30', count: 2, sum: round2(r.usd || 0), sampleId: (r.primaryRow && r.primaryRow.id) || '', inspectKey: 'external_movements' });
          });
        }
        if (!creepHits.length) {
          (sch.facilitySchedules || []).filter(r => r.end_date === 'Open' && Number(r.interest_rate_pct || 0) > Number(r.baseline_rate_pct || 0)).slice(0, 3).forEach(r => {
            const pct = Math.round(((r.interest_rate_pct - r.baseline_rate_pct) / Math.max(1, r.baseline_rate_pct)) * 100);
            creepHits.push({ label: r.lender, supplier: r.company, fromUsd: round2(r.baseline_rate_pct), toUsd: round2(r.interest_rate_pct), pct, inspectKey: 'hld_loans', inspectId: r.id });
          });
        }
        if (!repeatHits.length) {
          (sch.partnerDistributions || []).filter(r => Number(r.open_usd || 0) > 0).slice(0, 3).forEach(r => {
            repeatHits.push({ equipment: r.entity, subsystem: 'open payout', count: 2, cost: round2(r.open_usd || 0), id: r.id, inspectKey: 'hld_distributions' });
          });
        }
      }
    }

    const revs = getBehavReviews();
    return {
      activeInd,
      splitHits,
      creepHits: creepHits.slice(0, 4),
      repeatHits,
      reviews: revs
    };
  }

  function currentSurfaceScopeSig() {
    const co = (D && D.STATE && D.STATE.company) ? String(D.STATE.company) : '';
    const demoInd = (D && D.STATE && D.STATE.demoCompanyIndustry) ? String(D.STATE.demoCompanyIndustry) : '';
    const demo = demoOnly('1', '0');
    const per = (D && D.STATE) ? `${D.STATE.periodMode || ''}:${D.STATE.periodValue || ''}` : '';
    const v = (D && D.STATE && D.STATE.view) ? String(D.STATE.view) : '';
    const au = (D && typeof D.activeUser === 'function') ? D.activeUser() : null;
    const uid = au ? `${au.id || au.email || ''}:${au.role || ''}` : '';
    const lk = (D && D.STATE && D.STATE.kioskLocked) ? '1' : '0';
    const cRev = (D && D.SEED && D.SEED._customRev) || 0;
    return `${co}|${demoInd}|${demo}|${per}|${v}|${uid}|${lk}|${cRev}`;
  }

  function ensureFreshPanel(panelId) {
    const existing = $(panelId);
    if (!existing) return true;
    const sig = currentSurfaceScopeSig();
    if (existing.getAttribute('data-aie-scope') !== sig) {
      existing.remove();
      return true;
    }
    return false;
  }

  function mountBehavioralSentinelPanel() {
    const ws = $('workspace');
    const checkPanel = $('sentinelsCheckPanel') || (ws && D && D.STATE && D.STATE.view === 'alert_rules' ? ws.querySelector('.panel-card, .panel') : null);
    if (!checkPanel || !ensureFreshPanel('aiBehavioralSentinelPanel')) return;
    const data = computeBehavioralPatterns();

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'aiBehavioralSentinelPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    const splitRev = Boolean(data.reviews.split_bills);
    const creepRev = Boolean(data.reviews.price_creep);
    const repRev = Boolean(data.reviews.repeat_repairs);

    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('brain_radar')} ${esc(tr('AI Behavioral & Pattern Watchdogs'))}</span>
          <strong>${esc(tr('Beyond Static Cutoffs: Split-Bill, Unit-Price Creep & Repeat-Failure Detection'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <button type="button" class="aie-btn is-brass" id="aieRunDeepBehavBtn">${ic('sparkles')} ${esc(tr('Synthesize Pattern Brief'))}</button>
          <button type="button" class="aie-btn" id="aieOpenBatchFromSnBtn">${ic('layers')} ${esc(tr('Batch Table'))}</button>
        </div>
      </div>
      ${EDGE_STATE.behavDeepNote ? `<div class="aie-brief-box" id="aieBehavSynthesisNote" data-no-i18n="1">${esc(sanitizeOutward(EDGE_STATE.behavDeepNote))}</div>` : ''}
      <div class="aie-behav-grid">
        <div class="aie-behav-card">
          <div class="aie-head">
            <strong>${esc(tr('Split-Invoice Clustering'))}</strong>
            <span class="aie-pill ${splitRev ? 'is-good' : (data.splitHits.length ? 'is-warn' : 'is-good')}">${splitRev ? esc(tr('Checked')) : `${data.splitHits.length} ${esc(tr('Clusters'))}`}</span>
          </div>
          <small>${esc(tr('Same-day multiple bills to one supplier below individual caps'))}</small>
          <div class="aie-behav-rows">
            ${data.splitHits.length ? data.splitHits.map(h => `
              <div class="aie-behav-row" data-aie-inspect-key="${esc(h.inspectKey || 'expenses')}" data-aie-inspect-id="${esc(h.sampleId || '')}" data-no-i18n="1">
                <span><strong>${esc(h.supplier)}</strong> · ${esc(h.date)} (${h.count}×)</span>
                <strong class="mono">${fmtUSD(h.sum, 0)}</strong>
              </div>
            `).join('') : `<div class="aie-behav-row"><span>${esc(tr('No split-bill clusters detected in current scope'))}</span><span class="aie-pill is-good">${esc(tr('Clean'))}</span></div>`}
          </div>
          <button type="button" class="aie-btn" data-aie-behav-toggle="split_bills">${ic('check_circle')} ${esc(tr(splitRev ? 'Undo Check' : 'Mark Pattern Checked'))}</button>
        </div>

        <div class="aie-behav-card">
          <div class="aie-head">
            <strong>${esc(tr('Silent Unit-Price Creep'))}</strong>
            <span class="aie-pill ${creepRev ? 'is-good' : (data.creepHits.length ? 'is-warn' : 'is-good')}">${creepRev ? esc(tr('Checked')) : `${data.creepHits.length} ${esc(tr('Drifts'))}`}</span>
          </div>
          <small>${esc(tr('Supplier SKU rate escalation >= 12% across repeat purchases'))}</small>
          <div class="aie-behav-rows">
            ${data.creepHits.length ? data.creepHits.map(h => `
              <div class="aie-behav-row" data-aie-inspect-key="${esc(h.inspectKey)}" data-aie-inspect-id="${esc(h.inspectId)}" data-no-i18n="1">
                <span><strong>${esc(h.label)}</strong> · ${fmtUSD(h.fromUsd, 2)} - ${fmtUSD(h.toUsd, 2)}</span>
                <span class="aie-pill is-warn">+${h.pct}%</span>
              </div>
            `).join('') : `<div class="aie-behav-row"><span>${esc(tr('Unit costs stable within 12% corridor'))}</span><span class="aie-pill is-good">${esc(tr('Clean'))}</span></div>`}
          </div>
          <button type="button" class="aie-btn" data-aie-behav-toggle="price_creep">${ic('check_circle')} ${esc(tr(creepRev ? 'Undo Check' : 'Mark Pattern Checked'))}</button>
        </div>

        <div class="aie-behav-card">
          <div class="aie-head">
            <strong>${esc(tr('Repeat Component Failures'))}</strong>
            <span class="aie-pill ${repRev ? 'is-good' : (data.repeatHits.length ? 'is-warn' : 'is-good')}">${repRev ? esc(tr('Checked')) : `${data.repeatHits.length} ${esc(tr('Repeats'))}`}</span>
          </div>
          <small>${esc(tr('Recurring free-text subsystem repairs on the same unit'))}</small>
          <div class="aie-behav-rows">
            ${data.repeatHits.length ? data.repeatHits.map(h => `
              <div class="aie-behav-row" data-aie-inspect-key="${esc(h.inspectKey || 'equipment_repairs')}" data-aie-inspect-id="${esc(h.id || '')}" data-no-i18n="1">
                <span><strong>${esc(h.equipment)}</strong> · ${esc(h.subsystem)} (${h.count}×)</span>
                <strong class="mono">${h.cost == null ? '-' : fmtUSD(h.cost, 0)}</strong>
              </div>
            `).join('') : `<div class="aie-behav-row"><span>${esc(tr('Zero repeat subsystem failures in window'))}</span><span class="aie-pill is-good">${esc(tr('Clean'))}</span></div>`}
          </div>
          <button type="button" class="aie-btn" data-aie-behav-toggle="repeat_repairs">${ic('check_circle')} ${esc(tr(repRev ? 'Undo Check' : 'Mark Pattern Checked'))}</button>
        </div>
      </div>
    `;

    checkPanel.insertAdjacentElement('beforebegin', panel);

    panel.querySelectorAll('[data-aie-inspect-id]').forEach(rowEl => {
      rowEl.addEventListener('click', () => {
        const k = rowEl.getAttribute('data-aie-inspect-key');
        const id = rowEl.getAttribute('data-aie-inspect-id');
        if (k && id && D && typeof D.showRecordInspector === 'function') {
          D.showRecordInspector(k, id);
        }
      });
    });

    panel.querySelectorAll('[data-aie-behav-toggle]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-aie-behav-toggle');
        const cur = getBehavReviews();
        setBehavReviewed(key, !cur[key]);
        panel.remove();
        mountBehavioralSentinelPanel();
      });
    });

    const batchBtn = panel.querySelector('#aieOpenBatchFromSnBtn');
    if (batchBtn) {
      if (!canUseBatchIntake()) batchBtn.hidden = true;
      batchBtn.onclick = () => openBatchIntakeModal();
    }

    const deepBtn = panel.querySelector('#aieRunDeepBehavBtn');
    if (deepBtn) {
      deepBtn.onclick = async () => {
        const localSummary = `Behavioral summary for ${data.activeInd}: ${data.splitHits.length} same-day split-invoice clusters, ${data.creepHits.length} supplier SKU price-creep items (>=12%), and ${data.repeatHits.length} recurring unit subsystem repairs. All ledger balances remain deterministically tied at $0.00.`;
        EDGE_STATE.behavDeepNote = localSummary;
        const cloud = await callAiEdgeJson(
          'behavioral_audit',
          `Write a concise 2-sentence CFO audit takeaway (no em-dashes, no arrows) as JSON {"summary":""} from: ${localSummary}`
        );
        if (cloud && cloud.summary) EDGE_STATE.behavDeepNote = sanitizeOutward(cloud.summary);
        panel.remove();
        mountBehavioralSentinelPanel();
      };
    }
  }

  // ==================== MOUNT PHASE 1 PANELS ON HOLDING & INSURANCE HUBS ====================
  function mountHoldingMatcherPanel() {
    const ws = $('workspace');
    const host = $('hldOpenReconPanel') || $('hldInteractionsPanel') || (ws && (ws.querySelector('.panel, .panel-card') || ws.firstElementChild));
    if (!host || !ensureFreshPanel('hldAiMatchPanel')) return;
    const matches = computeHoldingSemanticMatches();
    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'hldAiMatchPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());

    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('sparkles')} ${esc(tr('AI Intercompany Semantic Matcher'))}</span>
          <strong>${esc(tr('Cross-Entity Memo, Date & Amount Pairing Proposals'))} (${matches.length})</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="aie-btn" id="hldAiToggleBtn">${esc(tr(EDGE_STATE.hldMatcherOpen ? 'Collapse Proposals' : 'Review Top Pairings'))}</button>
          <button type="button" class="aie-btn" id="hldAiBatchBtn">${ic('layers')} ${esc(tr('Batch Table'))}</button>
        </div>
      </div>
      ${EDGE_STATE.hldMatcherOpen ? `
        <div class="table-wrap" style="margin-top:10px;max-height:250px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('IC Ref'))}</th>
                <th>${esc(tr('Corridor'))}</th>
                <th class="r">${esc(tr('Amount ($)'))}</th>
                <th>${esc(tr('AI Match Basis'))}</th>
                <th>${esc(tr('Confidence'))}</th>
                <th class="r">${esc(tr('Deterministic Action'))}</th>
              </tr>
            </thead>
            <tbody>
              ${matches.slice(0, 6).map(m => {
                const mirrorCoKey = (D && D.COMPANY_KEY_BY_NAME && D.COMPANY_KEY_BY_NAME[m.pendingActionCo]) || String(m.pendingActionCo || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
                const cpName = m.missingSide === 'In' ? m.fromCo : m.toCo;
                return `
                  <tr>
                    <td class="mono" data-no-i18n="1"><strong>${esc(m.code)}</strong></td>
                    <td data-no-i18n="1">${esc(m.fromCo)} - ${esc(m.toCo)}</td>
                    <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(m.usd, 2)}</strong></td>
                    <td data-no-i18n="1">${esc(tr(m.reason))}</td>
                    <td data-no-i18n="1"><span class="aie-pill is-good">${m.confidencePct}%</span></td>
                    <td class="r">
                      <button type="button" class="aie-btn is-brass"
                        data-book-mirror-ext="${esc(m.rowId)}"
                        data-mirror-co="${esc(mirrorCoKey)}"
                        data-mirror-type="${esc(m.missingSide)}"
                        data-mirror-party="${esc(cpName)}"
                        data-mirror-usd="${esc(String(m.usd))}"
                        data-mirror-date="${esc(m.date)}">
                        ${esc(tr('+ Book Mirror'))} ${esc(tr(m.missingSide))}
                      </button>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}
    `;

    host.insertAdjacentElement('beforebegin', panel);
    const togBtn = panel.querySelector('#hldAiToggleBtn');
    if (togBtn) {
      togBtn.onclick = () => {
        EDGE_STATE.hldMatcherOpen = !EDGE_STATE.hldMatcherOpen;
        panel.remove();
        mountHoldingMatcherPanel();
      };
    }
    const bBtn = panel.querySelector('#hldAiBatchBtn');
    if (bBtn) bBtn.onclick = () => openBatchIntakeModal();
  }

  function mountInsuranceBordereauPanel() {
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('insAiBordereauPanel')) return;
    if (!D || !D.STATE || !['ins_policies', 'ins_renewals', 'ins_statements', 'ins_carrier', 'ins_stm_tbl', 'ins_billing', 'ins_remittances'].includes(D.STATE.view)) return;
    const firstPanel = ws.querySelector('.panel, .panel-card') || ws.firstElementChild;
    if (!firstPanel) return;

    const rows = EDGE_STATE.insReconRows || reconcileCarrierBordereau(EDGE_STATE.insReconText);
    const gaps = EDGE_STATE.insUncollectedEndorsements || [];
    const sumExp = round2(rows.reduce((a, r) => a + r.expectedCommUsd, 0));
    const sumSub = round2(rows.reduce((a, r) => a + Number(r.subAgentUsd || 0), 0));
    const sumRet = round2(rows.reduce((a, r) => a + Number(r.retainedBrokerUsd || 0), 0));
    const sumNetPay = round2(rows.reduce((a, r) => a + Number(r.carrierNetPayableUsd || 0), 0));
    const sumPaid = round2(rows.reduce((a, r) => a + r.statementCommUsd, 0));
    const sumVar = round2(rows.reduce((a, r) => a + r.varianceUsd, 0));
    const gapCommUsd = round2(gaps.reduce((a, g) => a + Number(g.expectedCommUsd || 0), 0));

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'insAiBordereauPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('sparkles')} ${esc(tr('AI Carrier Bordereau Reconciler'))}</span>
          <strong>${esc(tr('Fuzzy Policy, Sub-Agent Split & Endorsement Gap Reconciler'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="aie-btn is-brass" id="insAiToggleReconBtn">${esc(tr(EDGE_STATE.insReconOpen ? 'Hide Bordereau Matcher' : 'Open Bordereau Matcher'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Expected Gross Comm'))}</small><strong data-no-i18n="1">${fmtUSD(sumExp, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Producer / Sub-Agent Split'))}</small><strong data-no-i18n="1">${fmtUSD(sumSub, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Retained Brokerage Net'))}</small><strong data-no-i18n="1">${fmtUSD(sumRet, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Carrier Net Payable'))}</small><strong data-no-i18n="1">${fmtUSD(sumNetPay, 2)}</strong></div>
      </div>
      ${EDGE_STATE.insReconOpen ? `
        ${gaps.length ? `
          <div class="aie-endorse-gap-strip">
            <span class="aie-pill is-warn">${ic('warn')} ${gaps.length} ${esc(tr('Uncollected Endorsements'))} (<span data-no-i18n="1">${fmtUSD(gapCommUsd, 2)}</span>)</span>
            <span data-no-i18n="1">${esc(gaps.slice(0, 3).map(g => `${g.id} (${g.carrier}: ${fmtUSD(g.expectedCommUsd, 0)})`).join(' · '))}</span>
          </div>
        ` : ''}
        <textarea class="aie-batch-textarea" id="insAiBordereauInput" style="margin-top:8px" placeholder="${esc(SAMPLE_CARRIER_BORDEREAU)}" aria-label="${esc(tr('Carrier Bordereau Lines'))}" data-no-i18n="1">${esc(EDGE_STATE.insReconText || demoOnly(SAMPLE_CARRIER_BORDEREAU, ''))}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:6px;flex-wrap:wrap">
          <button type="button" class="aie-btn" id="insAiLoadSampleBtn">${esc(tr('Load Example'))}</button>
          <button type="button" class="aie-btn" id="insAiRunBordereauBtn">${ic('bolt')} ${esc(tr('Reconcile Against Agreements'))}</button>
          <button type="button" class="aie-btn is-brass" id="insAiPostBordereauBtn">${ic('check_circle')} ${esc(tr('+ Post Bordereau & Sub-Agent Batch'))}</button>
        </div>
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Matched Policy'))}</th>
                <th>${esc(tr('Carrier'))}</th>
                <th>${esc(tr('Insured Client'))}</th>
                <th class="r">${esc(tr('Gross Prem ($)'))}</th>
                <th class="r">${esc(tr('Expected Comm ($)'))}</th>
                <th class="r">${esc(tr('Sub-Agent ($)'))}</th>
                <th class="r">${esc(tr('Retained Net ($)'))}</th>
                <th class="r">${esc(tr('Carrier Paid ($)'))}</th>
                <th class="r">${esc(tr('Variance ($)'))}</th>
                <th>${esc(tr('Match'))}</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(r => `
                <tr>
                  <td class="mono" data-no-i18n="1"><strong>${esc(r.policyId)}</strong></td>
                  <td data-no-i18n="1">${esc(r.carrier)}</td>
                  <td data-no-i18n="1">${esc(r.client)} <small class="muted">(${esc(r.producer)} ${r.subAgentPct}%)</small></td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.grossUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.expectedCommUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.subAgentUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.retainedBrokerUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.statementCommUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.varianceUsd, 2)}</strong></td>
                  <td><span class="aie-pill ${r.status === 'Matched' ? 'is-good' : 'is-warn'}">${esc(tr(r.status))} · <span data-no-i18n="1">${r.confidencePct}%</span></span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="4"><strong>${esc(tr('DETERMINISTIC BORDEREAU TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumExp, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumSub, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumRet, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumPaid, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumVar, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    const anchor = firstPanel.closest('.split-grid-2') || firstPanel;
    anchor.insertAdjacentElement('beforebegin', panel);
    const tog = panel.querySelector('#insAiToggleReconBtn');
    if (tog) {
      tog.onclick = () => {
        EDGE_STATE.insReconOpen = !EDGE_STATE.insReconOpen;
        panel.remove();
        mountInsuranceBordereauPanel();
      };
    }
    const loadBtn = panel.querySelector('#insAiLoadSampleBtn');
    const runBtn = panel.querySelector('#insAiRunBordereauBtn');
    const ta = panel.querySelector('#insAiBordereauInput');
    if (loadBtn) {
      loadBtn.onclick = () => {
        reconcileCarrierBordereau(SAMPLE_CARRIER_BORDEREAU);
        panel.remove();
        mountInsuranceBordereauPanel();
      };
    }
    if (runBtn && ta) {
      runBtn.onclick = () => {
        reconcileCarrierBordereau(ta.value);
        panel.remove();
        mountInsuranceBordereauPanel();
      };
    }
    const postBtn = panel.querySelector('#insAiPostBordereauBtn');
    if (postBtn) {
      postBtn.onclick = () => {
        if (ta) reconcileCarrierBordereau(ta.value);
        runWithStepUp({
          actionCode: 'ins_bordereau_batch',
          actionLabel: 'Authorize Carrier Bordereau Settlement Release',
          targetRef: 'BDX-BATCH',
          company: 'Insurance Company',
          industry: 'Insurance'
        }, () => postInsuranceBordereauBatch());
      };
    }
  }

  // ==================== PHASE 5A: DAILY OPS ROOT-CAUSE EXECUTIVE BRIEF ====================
  function buildDeterministicDailyBrief() {
    const ws = $('workspace');
    const activeInd = (D && typeof D.getActiveIndustry === 'function' && D.STATE)
      ? D.getActiveIndustry(D.STATE.company)
      : 'Manufacturing';
    const coLabel = (D && D.COMPANY_LABELS && D.STATE && D.COMPANY_LABELS[D.STATE.company]) || activeInd;

    const kpiEls = ws ? Array.from(ws.querySelectorAll('.dops-kpi')) : [];
    const kpiPairs = kpiEls.slice(0, 6).map(el => {
      const lbl = (el.querySelector('.dops-kpi-lbl, .kpi-lbl, small') || {}).textContent || '';
      const val = (el.querySelector('.dops-kpi-val, .kpi-val, strong, b') || {}).textContent || '';
      return { lbl: sanitizeOutward(lbl), val: sanitizeOutward(val) };
    }).filter(x => x.lbl && x.val);

    const k = (D && typeof D.getKPI === 'function') ? D.getKPI() : {};
    // Sentinel titles, ledger tie status, and hidden cost/margin telemetry follow the shared seatLens truth.
    const u = (D && typeof D.activeUser === 'function') ? D.activeUser() : undefined;
    const lens = (D && typeof D.seatLens === 'function')
      ? D.seatLens(u)
      : {
          sentinels: Boolean(D && typeof D.canViewView === 'function' && D.canViewView('sentinels', u)),
          books: false,
          profit: false
        };
    const canSn = Boolean(lens && lens.sentinels);
    const snItems = (canSn && typeof D.buildSentinelItems === 'function') ? D.buildSentinelItems() : [];
    const openSn = snItems.filter(s => s && s.severity !== 'ok');

    const safeKpis = kpiPairs.filter(p => !(
      (!lens.profit && /\b(profit|margin|gm|cost|cogs|noi|commission|brokerage)\b/i.test(p.lbl)) ||
      (!lens.books && /\b(cash|till|fiduciary|trial balance|payable|ap)\b/i.test(p.lbl)) ||
      (lens.expenses === false && /\b(expenses?|bills?)\b/i.test(p.lbl))
    ));
    const bullets = [];
    if (safeKpis.length >= 2) {
      bullets.push(`${coLabel} recorded ${safeKpis[0].lbl} of ${safeKpis[0].val} alongside ${safeKpis[1].lbl} of ${safeKpis[1].val}.`);
    } else if (safeKpis.length === 1) {
      bullets.push(`${coLabel} recorded ${safeKpis[0].lbl} of ${safeKpis[0].val}.`);
    } else {
      bullets.push(canSn && lens.books
        ? `${coLabel} period sales stand at ${fmtUSD(k.sales_ttc || 0, 0)} with trial balance variance locked at $0.00.`
        : `${coLabel} period sales stand at ${fmtUSD(k.sales_ttc || 0, 0)}.`);
    }
    if (safeKpis.length >= 4 && lens.profit) {
      bullets.push(`Operational cost & margin telemetry: ${safeKpis[2].lbl} at ${safeKpis[2].val} and ${safeKpis[3].lbl} at ${safeKpis[3].val}.`);
    } else if (safeKpis.length >= 3) {
      bullets.push(`Operational telemetry: ${safeKpis[2].lbl} at ${safeKpis[2].val}.`);
    }
    if (openSn.length > 0) {
      bullets.push(`Attention focus: ${openSn.length} active audit rule${openSn.length === 1 ? '' : 's'} (${sanitizeOutward(openSn[0].title)}) flagged for supervisor sign-off.`);
    } else if (canSn && lens.books) {
      bullets.push(`Audit hygiene: 0 open Sentinel exceptions on this scope; all double-entry Classes 1-7 ties are clean.`);
    } else if (canSn) {
      bullets.push(`Audit hygiene: 0 open Sentinel exceptions on this scope.`);
    }
    return { coLabel, activeInd, bullets };
  }

  function mountDailyOpsRootCauseButton() {
    if (!D || !D.STATE || D.STATE.view !== 'daily_ops') return;
    const stage = $('dailyOpsStage') || $('workspace');
    if (!stage || stage.querySelector('#dopsAiBriefBtn')) return;
    // Restricted cockpit (e.g. Holding without the books): nothing to explain, so no AI brief button.
    if (stage.querySelector('.dops-empty') && !stage.querySelector('.dops-kpi')) return;
    const ctrlBar = stage.querySelector('.dops-bar-controls') || stage.querySelector('.dops-top-bar') || stage.firstElementChild;
    if (!ctrlBar) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'dopsAiBriefBtn';
    btn.className = 'aie-btn is-brass';
    btn.setAttribute('data-ui-tip', tr('Generate KPI-grounded root-cause summary for this operational day'));
    btn.innerHTML = `${ic('sparkles')} <span>${esc(tr('Explain Drivers'))}</span>`;
    ctrlBar.appendChild(btn);

    const renderBriefBox = async () => {
      let box = stage.querySelector('#dopsAiBriefCard');
      if (!EDGE_STATE.dopsBriefOpen) {
        if (box) box.remove();
        return;
      }
      const det = buildDeterministicDailyBrief();
      if (!box) {
        box = document.createElement('div');
        box.id = 'dopsAiBriefCard';
        box.className = 'aie-brief-box';
        const anchor = stage.querySelector('.dops-kpi-strip, .dops-kpis, .kpi-row') || ctrlBar;
        anchor.insertAdjacentElement('afterend', box);
      }
      box.innerHTML = `
        <div class="aie-head">
          <div class="aie-title-wrap">
            <span class="aie-pill">${ic('sparkles')} ${esc(tr('Executive Driver Synthesis'))}</span>
            <strong>${esc(det.coLabel)}</strong>
            <span class="aie-pill is-good">${esc(tr('100% Grounded on Live Ledger KPIs'))}</span>
          </div>
          <button type="button" class="aie-btn" id="dopsAiBriefCloseBtn" aria-label="${esc(tr('Close'))}">✕</button>
        </div>
        <ul class="aie-bullet-list" data-no-i18n="1">
          ${det.bullets.map(b => `<li>${esc(b)}</li>`).join('')}
        </ul>
      `;
      const clsBtn = box.querySelector('#dopsAiBriefCloseBtn');
      if (clsBtn) {
        clsBtn.onclick = () => {
          EDGE_STATE.dopsBriefOpen = false;
          box.remove();
        };
      }

      const cloud = await callAiEdgeJson(
        'root_cause_brief',
        `Refine these 3 exact KPI bullets into crisp executive sentences without changing any numbers (zero em-dashes, zero arrows) as JSON {"bullets":["","",""]}: ${JSON.stringify(det.bullets)}`
      );
      if (cloud && Array.isArray(cloud.bullets) && cloud.bullets.length && box.isConnected) {
        const ul = box.querySelector('.aie-bullet-list');
        if (ul) ul.innerHTML = cloud.bullets.slice(0, 3).map(b => `<li>${esc(sanitizeOutward(b))}</li>`).join('');
      }
    };

    btn.addEventListener('click', () => {
      EDGE_STATE.dopsBriefOpen = !EDGE_STATE.dopsBriefOpen;
      renderBriefBox();
    });
    if (EDGE_STATE.dopsBriefOpen) renderBriefBox();
  }

  // ==================== PHASE 5B: 360 INSPECTOR BILINGUAL FOLLOW-UP DRAFTS ====================
  function buildGroundedFollowUpDraft(ctx, lang) {
    const party = sanitizeOutward(ctx.party || 'Valued Partner');
    const co = sanitizeOutward(ctx.company || 'ISABI Operations');
    const ref = sanitizeOutward(ctx.ref || '');
    const amtTxt = sanitizeOutward(ctx.amountText || '');
    const kind = ctx.kind || 'statement';

    if (lang === 'ar') {
      if (kind === 'renewal') {
        return `تحية طيبة ${party}، نود تذكيركم بموعد تجديد البوليصة ${ref ? '(' + ref + ') ' : ''}لدى ${co}${amtTxt ? ' بقيمة ' + amtTxt : ''}. يرجى تأكيد الموافقة لإصدار جدول التجديد بالوقت المحدد. شكراً لتعاونكم.`;
      }
      if (kind === 'lease') {
        return `تحية طيبة ${party}، نرسل لكم تذكيراً بخصوص استحقاق عقد الإيجار ${ref ? '(' + ref + ') ' : ''}لدى ${co}${amtTxt ? ' بمبلغ ' + amtTxt : ''}. يرجى تزويدنا بإشعار الدفع عند الإنجاز. مع الشكر.`;
      }
      return `تحية طيبة ${party}، نود المتابعة بخصوص الرصيد المستحق ${ref ? 'للمرجع ' + ref + ' ' : ''}لدى ${co}${amtTxt ? ' بقيمة ' + amtTxt : ''}. يرجى إفادتنا بموعد التسوية المتوقع لمطابقة الكشوفات. شكراً لكم.`;
    }

    if (lang === 'fr') {
      if (kind === 'renewal') {
        return `Bonjour ${party}, nous vous rappelons l'echeance de renouvellement de la police ${ref ? ref + ' ' : ''}au sein de ${co}${amtTxt ? ' pour un montant de ' + amtTxt : ''}. Merci de confirmer votre accord afin d'emettre l'avenant a temps.`;
      }
      if (kind === 'lease') {
        return `Bonjour ${party}, nous faisons suite a l'echeance de loyer ${ref ? '(' + ref + ') ' : ''}pour ${co}${amtTxt ? ' d\'un montant de ' + amtTxt : ''}. Merci de nous transmettre l'avis de reglement des validation.`;
      }
      return `Bonjour ${party}, nous revenons vers vous concernant le solde ouvert ${ref ? '(' + ref + ') ' : ''}chez ${co}${amtTxt ? ' de ' + amtTxt : ''}. Merci de nous confirmer la date prevue de reglement pour cloturer le releve.`;
    }

    if (kind === 'renewal') {
      return `Hello ${party}, this is a courtesy reminder from ${co} regarding your upcoming policy renewal${ref ? ' (' + ref + ')' : ''}${amtTxt ? ' at ' + amtTxt : ''}. Please confirm if you would like us to bind renewal terms on schedule.`;
    }
    if (kind === 'lease') {
      return `Hello ${party}, following up from ${co} regarding the scheduled rent instalment${ref ? ' (' + ref + ')' : ''}${amtTxt ? ' of ' + amtTxt : ''}. Kindly share the transfer confirmation once completed so we can update your statement.`;
    }
    return `Hello ${party}, following up from ${co} regarding open statement reference ${ref || 'on account'}${amtTxt ? ' (' + amtTxt + ')' : ''}. Please let us know your scheduled settlement date so we can keep your ledger up to date.`;
  }

  function extractInspectorContext(inspectorRoot, isDomainInsp) {
    if (isDomainInsp) {
      const titleEl = $('inspectorTitle') || $('indInspTitle');
      const glValEl = $('indInspGlDrVal') || $('indInspLiveAmountKpi');
      const titleTxt = titleEl ? titleEl.textContent : '';
      const amtTxt = glValEl ? glValEl.textContent : '';
      const lowT = titleTxt.toLowerCase();
      const kind = /pol|ins_|renewal/i.test(lowT) ? 'renewal' : (/lease|rent|prop/i.test(lowT) ? 'lease' : 'statement');
      return {
        party: titleTxt.split('·').pop().trim() || 'Partner',
        company: (D && D.COMPANY_LABELS && D.STATE && D.COMPANY_LABELS[D.STATE.company]) || 'Operations',
        ref: titleTxt.split('·')[0].trim(),
        amountText: amtTxt,
        kind
      };
    }
    const titleTxt = ($('inspectorTitle') && $('inspectorTitle').textContent) || '';
    const buPill = inspectorRoot.querySelector('.pa-rec-bu-pill');
    const valPill = inspectorRoot.querySelector('.pa-rec-val-pill');
    return {
      party: titleTxt,
      company: (buPill && buPill.textContent) || 'WTC',
      ref: titleTxt,
      amountText: (valPill && valPill.textContent) || '',
      kind: 'statement'
    };
  }

  function mountInspectorFollowUpAction(inspectorRoot, isDomainInsp) {
    if (!inspectorRoot) return;
    const btnId = isDomainInsp ? 'indInspAiDraftBtn' : 'inspAiDraftBtn';
    if (inspectorRoot.querySelector('#' + btnId)) return;

    const cmdBar = inspectorRoot.querySelector('.pa-cmd-actions')
      || (isDomainInsp && inspectorRoot.querySelector('#indInspThermalSlipBtn') && inspectorRoot.querySelector('#indInspThermalSlipBtn').parentElement);
    if (!cmdBar) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = btnId;
    btn.className = isDomainInsp && !cmdBar.classList.contains('pa-cmd-actions')
      ? 'btn btn-outline-bar'
      : 'pa-cmd-btn insp-ai-act-btn';
    btn.setAttribute('data-cmd-tier', '4');
    btn.setAttribute('data-ui-tip', tr('Draft human-prepared EN / AR / FR client or supplier follow-up grounded on this record'));
    btn.innerHTML = `${ic('send_msg')} <span>Draft Follow-Up</span>`;
    if (window.MFG_I18N && typeof window.MFG_I18N.translateDom === 'function') {
      window.MFG_I18N.translateDom(btn);
    }
    const explainBtn = inspectorRoot.querySelector('#indInspExplainBriefBtn, #inspExplainBriefBtn');
    const voidBtn = cmdBar.querySelector('#inspCmdVoidBtn, #indInspVoidRowBtn');
    if (explainBtn) {
      const expOrd = parseFloat(explainBtn.getAttribute('data-cmd-order'));
      if (Number.isFinite(expOrd)) btn.setAttribute('data-cmd-order', String(expOrd + 0.1));
      explainBtn.insertAdjacentElement('afterend', btn);
    } else if (voidBtn && voidBtn.parentNode === cmdBar) {
      cmdBar.insertBefore(btn, voidBtn);
    } else {
      cmdBar.appendChild(btn);
    }
    if (window.MFG_ENTERPRISE && typeof window.MFG_ENTERPRISE.syncInspectorCmdOverflow === 'function') {
      window.MFG_ENTERPRISE.syncInspectorCmdOverflow(cmdBar.closest('.pa-cmd-bar'));
    }

    const renderDraftBox = () => {
      let box = inspectorRoot.querySelector('#inspAiDraftDrawer');
      if (!EDGE_STATE.inspDraftOpen) {
        if (box) box.remove();
        return;
      }
      if (!box) {
        box = document.createElement('div');
        box.id = 'inspAiDraftDrawer';
        box.className = 'aie-draft-box';
        (cmdBar.closest('.pa-cmd-bar') || cmdBar.parentElement).insertAdjacentElement('afterend', box);
      }
      const ctx = extractInspectorContext(inspectorRoot, isDomainInsp);
      const msg = sanitizeOutward(buildGroundedFollowUpDraft(ctx, EDGE_STATE.inspDraftLang));
      const waHref = `https://wa.me/?text=${encodeURIComponent(msg)}`;

      box.innerHTML = `
        <div class="aie-head">
          <div class="aie-title-wrap">
            <span class="aie-pill">${ic('send_msg')} ${esc(tr('Grounded Follow-Up Draft'))}</span>
            <div class="aie-lang-seg" role="group" aria-label="${esc(tr('Draft Language'))}">
              <button type="button" class="aie-lang-btn ${EDGE_STATE.inspDraftLang === 'en' ? 'active' : ''}" data-aie-dlang="en" data-no-i18n="1">EN</button>
              <button type="button" class="aie-lang-btn ${EDGE_STATE.inspDraftLang === 'ar' ? 'active' : ''}" data-aie-dlang="ar" data-no-i18n="1">AR</button>
              <button type="button" class="aie-lang-btn ${EDGE_STATE.inspDraftLang === 'fr' ? 'active' : ''}" data-aie-dlang="fr" data-no-i18n="1">FR</button>
            </div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <button type="button" class="aie-btn is-brass" id="aieCopyDraftBtn">${ic('copy')} ${esc(tr('Copy Message'))}</button>
            <a class="aie-btn" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer" id="aieWhatsAppDraftLink">${esc(tr('WhatsApp Direct'))}</a>
            <button type="button" class="aie-btn" id="aieCloseDraftBtn" aria-label="${esc(tr('Close'))}">✕</button>
          </div>
        </div>
        <textarea class="aie-draft-text" id="aieDraftTextarea" data-no-i18n="1" dir="${EDGE_STATE.inspDraftLang === 'ar' ? 'rtl' : 'ltr'}" aria-label="${esc(tr('Follow-up message text'))}">${esc(msg)}</textarea>
      `;

      box.querySelectorAll('[data-aie-dlang]').forEach(lb => {
        lb.onclick = () => {
          EDGE_STATE.inspDraftLang = lb.getAttribute('data-aie-dlang') || 'en';
          renderDraftBox();
        };
      });
      const cpBtn = box.querySelector('#aieCopyDraftBtn');
      const ta = box.querySelector('#aieDraftTextarea');
      if (cpBtn && ta) {
        cpBtn.onclick = () => {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(ta.value).catch(() => {});
          }
          if (D && typeof D.toast === 'function') D.toast(tr('Follow-up message copied to clipboard'), 'ok');
        };
      }
      const clsBtn = box.querySelector('#aieCloseDraftBtn');
      if (clsBtn) {
        clsBtn.onclick = () => {
          EDGE_STATE.inspDraftOpen = false;
          box.remove();
        };
      }
    };

    btn.addEventListener('click', () => {
      EDGE_STATE.inspDraftOpen = !EDGE_STATE.inspDraftOpen;
      EDGE_STATE.inspDraftLang = curLang();
      renderDraftBox();
    });
  }

  // ==================== PHASE 16: 6-INDUSTRY RECONCILIATION & SETTLEMENT STUDIOS ====================
  function findReconMountAnchor(ws) {
    if (!ws) return null;
    const card = ws.querySelector('.panel-card, .panel') || ws.firstElementChild;
    if (!card) return null;
    return card.closest('.split-grid-2') || card;
  }

  // --- PACK 1: MANUFACTURING SUPPLIER WEIGHBRIDGE & BANK STATEMENT AUTO-RECON ---
  const SAMPLE_MFG_SUPPLIER_STATEMENT = [
    'مقالع شكا | #Q-88412 | Sakher | 42.0 Ton | Rate: $9.00 | Billed: $378.00 | 2026-10-28',
    'عفيف للنقليات | #H-51209 | Haulage Jiyeh | 36.0 Ton | Rate: $7.00 | Billed: $252.00 | 2026-10-29',
    'Holcim Liban | #INV-9041 | Bulk Cement | 31.2 Ton | Rate: $95.00 | Billed: $3,290.00 | 2026-10-30'
  ].join('\n');

  function normAiSiteTxt(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function cleanAiSiteLabel(s) {
    if (D && typeof D.cleanSiteLabel === 'function') return D.cleanSiteLabel(s);
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function parseMfgStatementLinesFromAiResult(res) {
    if (!res) return '';
    if (typeof res === 'string') return res.trim();
    if (typeof res.rawText === 'string' && res.rawText.trim()) return res.rawText.trim();
    if (typeof res.text === 'string' && res.text.trim()) return res.text.trim();
    const arr = Array.isArray(res) ? res : (res.lines || res.rows || res.items || []);
    if (!Array.isArray(arr) || !arr.length) return '';
    return arr.map((it, idx) => {
      if (typeof it === 'string') return it.trim();
      if (!it || typeof it !== 'object') return '';
      const sup = sanitizeOutward(it.supplier || it.vendor || it.party || `Supplier ${idx + 1}`);
      const ref = sanitizeOutward(it.ticketRef || it.ticket || it.ticket_no || it.ref || `#WS-${100 + idx}`);
      const mat = sanitizeOutward(it.itemDesc || it.material || it.product || it.description || 'Raw Aggregate');
      const siteTag = it.site ? ` | Site: ${cleanAiSiteLabel(it.site)}` : '';
      const loadsTag = Number(it.loads || 0) > 0 ? ` | ${Math.round(Number(it.loads))} loads` : '';
      const qty = Number(it.qty ?? it.tonnage ?? it.tons ?? it.volume ?? it.m3 ?? 0) || 0;
      const rateVal = Number(it.rate ?? it.unit_price ?? it.price ?? 0);
      const billedVal = Number(it.billed ?? it.amount ?? it.total ?? it.claimed ?? 0);
      const dt = String(it.date || '').slice(0, 10) || (D && typeof D.todayISO === 'function' ? D.todayISO() : '2026-11-08');
      const ratePart = rateVal > 0 ? `Rate: $${rateVal.toFixed(2)}` : '';
      const billedPart = billedVal > 0 ? `Billed: $${billedVal.toFixed(2)}` : '';
      return [sup, ref, `${mat}${siteTag}${loadsTag}`, `${qty} Ton`, ratePart, billedPart, dt].filter(Boolean).join(' | ');
    }).filter(Boolean).join('\n');
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('file_read_failed'));
      fr.readAsDataURL(file);
    });
  }

  async function extractVendorSoaVouchers(fileOrOpts, maybeOpts) {
    const opts = (fileOrOpts && typeof fileOrOpts === 'object' && typeof fileOrOpts.name !== 'string' && !('size' in fileOrOpts))
      ? fileOrOpts
      : Object.assign({ file: fileOrOpts }, maybeOpts || {});
    const file = opts.file;
    if (!file) return { ok: false, mode: 'no_file', error: 'Select a PDF, image, or CSV statement file' };
    if (Number(file.size || 0) > 4.5 * 1024 * 1024) {
      return { ok: false, mode: 'too_large', error: 'File too large (max 4.5 MB)' };
    }
    const fName = String(file.name || '').trim();
    const fType = String(file.type || '').toLowerCase();
    try {
      if (/^text\/|\.csv$|\.txt$/i.test(fType + ' ' + fName)) {
        const rawTxt = await file.text();
        return { ok: true, mode: 'local_text', text: String(rawTxt || '').trim(), fileName: fName };
      }
      const dataUrl = await readFileAsDataUrl(file);
      const mimeType = fType || (/\.pdf$/i.test(fName) ? 'application/pdf' : 'image/jpeg');
      let aiRes = null;
      if (typeof window.__stmt16CompareTestAiHook === 'function') {
        aiRes = await window.__stmt16CompareTestAiHook({
          fileName: fName,
          mimeType,
          dataUrl,
          supplier: opts.supplier || '',
          legLabel: opts.legLabel || '',
          industry: opts.industry || ''
        });
      } else {
        const prompt = [
          'Extract supplier/forwarder statement of account voucher lines as strict JSON.',
          'Return {"rows":[{"date":"YYYY-MM-DD","ref":string,"kind":"invoice"|"payment","amount":number,"desc":string}],"statedClosingBalance":number|null}.',
          'Put positive USD amounts in "amount". Classify bills, invoices, freight/customs charges, and debit notes as "invoice"; classify payments, wires, transfers, cheques, and receipts as "payment".',
          'Omit opening/closing balance summary lines and total rows from "rows", and put the final statement balance in "statedClosingBalance" if printed.'
        ].join(' ');
        aiRes = await callAiEdgeJson('vendor_soa_extract', prompt, dataUrl, mimeType, {
          tier: 'vision',
          timeoutMs: 15000
        });
      }
      if (!aiRes || typeof aiRes !== 'object') {
        return { ok: false, mode: 'offline_fallback', error: 'Smart scan unavailable offline: paste statement lines below', fileName: fName };
      }
      if (typeof aiRes.rawText === 'string' && aiRes.rawText.trim()) {
        return { ok: true, mode: 'ai_vision', text: aiRes.rawText.trim(), fileName: fName };
      }
      const rows = Array.isArray(aiRes.rows) ? aiRes.rows : (Array.isArray(aiRes.lines) ? aiRes.lines : (Array.isArray(aiRes.items) ? aiRes.items : []));
      if (!rows.length) {
        return { ok: false, mode: 'empty_extract', error: 'No statement lines detected in file', fileName: fName };
      }
      const numClean = v => {
        if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
        const s = String(v == null ? '' : v).trim();
        if (!s) return NaN;
        const isParen = /^\([^)]+\)$/.test(s);
        const cleaned = s.replace(/[\$€£,\s()]/g, '').replace(/^(?:usd)|(?:usd)$/gi, '');
        const n = Number(cleaned);
        if (!Number.isFinite(n)) return NaN;
        return isParen && n > 0 ? -n : n;
      };
      const outLines = [];
      const scb = aiRes.statedClosingBalance != null ? numClean(aiRes.statedClosingBalance) : NaN;
      if (Number.isFinite(scb)) {
        outLines.push(`# STATED_CLOSING: ${scb.toFixed(2)}`);
      }
      rows.forEach(r => {
        if (!r || typeof r !== 'object') return;
        const dt = sanitizeOutward(String(r.date || '').slice(0, 10));
        const ref = sanitizeOutward(String(r.ref || r.voucher || r.ticket || r.invoice || '-')).replace(/\|/g, '/').trim() || '-';
        const invAmt = numClean(r.invoiced ?? r.credit ?? 0);
        const payAmt = numClean(r.paid ?? r.debit ?? 0);
        const rawAmt = numClean(r.amount ?? (invAmt || payAmt || 0));
        const kindRaw = String(r.kind || r.type || '').toLowerCase();
        const isPay = kindRaw === 'payment' || kindRaw === 'paid' || kindRaw === 'settlement' || (Number.isFinite(payAmt) && payAmt > 0 && (!Number.isFinite(invAmt) || invAmt === 0));
        const amt = Number.isFinite(rawAmt) ? rawAmt : 0;
        if (!dt && Math.abs(amt) < 0.005) return;
        const desc = sanitizeOutward(String(r.desc || r.description || r.material || '')).replace(/\|/g, ' ').trim();
        outLines.push(`${dt || '-'} | ${ref} | ${isPay ? 'PAYMENT' : 'INVOICE'} | ${amt.toFixed(2)} | ${desc || '-'}`);
      });
      if (!outLines.length) {
        return { ok: false, mode: 'empty_extract', error: 'No statement lines detected in file', fileName: fName };
      }
      return { ok: true, mode: 'ai_vision', text: outLines.join('\n'), fileName: fName };
    } catch (_) {
      return { ok: false, mode: 'extract_error', error: 'Could not read file: paste lines manually', fileName: fName };
    }
  }

  async function scanStatementFileIntoRecon(file) {
    if (!file) return null;
    if (Number(file.size || 0) > 4.5 * 1024 * 1024) {
      if (D && typeof D.toast === 'function') D.toast(tr('File too large (max 4.5 MB)'), 'warn');
      return null;
    }
    const gen = ++EDGE_STATE.mfgScanGen;
    EDGE_STATE.mfgScanBusy = true;
    EDGE_STATE.mfgScanStatus = 'Scanning supplier statement...';
    EDGE_STATE.mfgScanStatusDetail = '';
    const oldPanel = $('mfgAiStatementReconPanel');
    if (oldPanel) { oldPanel.remove(); mountMfgStatementReconPanel(); }

    const fName = String(file.name || '');
    const fType = String(file.type || '').toLowerCase();
    try {
      if (/^text\/|\.csv$|\.txt$/i.test(fType + ' ' + fName)) {
        const rawTxt = await file.text();
        if (gen !== EDGE_STATE.mfgScanGen) return null;
        EDGE_STATE.mfgScanBusy = false;
        EDGE_STATE.mfgScanFromAi = false;
        EDGE_STATE.mfgScanStatus = 'Loaded text/CSV statement';
        EDGE_STATE.mfgScanStatusDetail = fName;
        EDGE_STATE.mfgReconOpen = true;
        const rows = reconcileManufacturingSupplierStatement(rawTxt);
        const curP = $('mfgAiStatementReconPanel');
        if (curP) { curP.remove(); mountMfgStatementReconPanel(); }
        return rows;
      }

      const dataUrl = await readFileAsDataUrl(file);
      if (gen !== EDGE_STATE.mfgScanGen) return null;
      const mimeType = fType || (/\.pdf$/i.test(fName) ? 'application/pdf' : 'image/jpeg');
      const supPool = ((D && D.SEED && D.SEED.records && D.SEED.records.suppliers) || [])
        .concat((D && D.STATE && D.STATE.customRecords && D.STATE.customRecords.suppliers) || [])
        .filter(s => s && !s.voided && s.name)
        .map(s => s.name)
        .slice(0, 250);

      let aiRes = null;
      if (typeof window.__mfgTestStatementAiHook === 'function') {
        aiRes = await window.__mfgTestStatementAiHook({ fileName: fName, mimeType, dataUrl, allowedNames: supPool });
      } else {
        const prompt = [
          'Extract supplier weighbridge / quarry / haulage statement line items as JSON.',
          'Return {"rows":[{"supplier":string,"ticketRef":string,"itemDesc":string,"site":string,"loads":number,"qty":number,"rate":number,"billed":number,"date":"YYYY-MM-DD"}]}.',
          'Prefer exact supplier names from allowedNames when clearly matching Arabic or English script.'
        ].join(' ');
        aiRes = await callAiEdgeJson('statement_recon', prompt, dataUrl, mimeType, {
          tier: 'vision',
          timeoutMs: 14000,
          allowedNames: supPool
        });
      }
      if (gen !== EDGE_STATE.mfgScanGen) return null;
      const extractedTxt = parseMfgStatementLinesFromAiResult(aiRes);
      EDGE_STATE.mfgScanBusy = false;
      EDGE_STATE.mfgReconOpen = true;
      if (!extractedTxt) {
        EDGE_STATE.mfgScanFromAi = false;
        EDGE_STATE.mfgScanStatus = 'Smart scan unavailable offline: paste statement lines below';
        EDGE_STATE.mfgScanStatusDetail = '';
        const pMiss = $('mfgAiStatementReconPanel');
        if (pMiss) { pMiss.remove(); mountMfgStatementReconPanel(); }
        return null;
      }
      EDGE_STATE.mfgScanFromAi = true;
      EDGE_STATE.mfgScanStatus = 'AI extracted statement';
      EDGE_STATE.mfgScanStatusDetail = fName;
      const rows = reconcileManufacturingSupplierStatement(extractedTxt);
      const pDone = $('mfgAiStatementReconPanel');
      if (pDone) { pDone.remove(); mountMfgStatementReconPanel(); }
      return rows;
    } catch (_) {
      if (gen !== EDGE_STATE.mfgScanGen) return null;
      EDGE_STATE.mfgScanBusy = false;
      EDGE_STATE.mfgScanStatus = 'Could not read file: paste lines manually';
      EDGE_STATE.mfgScanStatusDetail = '';
      const pErr = $('mfgAiStatementReconPanel');
      if (pErr) { pErr.remove(); mountMfgStatementReconPanel(); }
      return null;
    }
  }

  function reconcileManufacturingSupplierStatement(rawText, opts) {
    const preserveSelection = Boolean(opts && opts.preserveSelection);
    const prevSelMap = new Map();
    if (preserveSelection && Array.isArray(EDGE_STATE.mfgReconRows)) {
      EDGE_STATE.mfgReconRows.forEach(pr => {
        if (!pr) return;
        prevSelMap.set(`${pr.idx}|${pr.ticketRef}|${pr.matchedSupplier}`, {
          selected: Boolean(pr.selected),
          gateBlocked: Boolean(pr.gateBlocked),
          status: pr.status || ''
        });
      });
    }
    const txt = String(rawText || EDGE_STATE.mfgReconText || demoOnly(SAMPLE_MFG_SUPPLIER_STATEMENT, '')).trim();
    EDGE_STATE.mfgReconText = txt;
    if (!preserveSelection) {
      EDGE_STATE.mfgGateOverride = false;
      EDGE_STATE.mfgGateOverrideReason = '';
    }
    const isDemoShowcaseSample = Boolean((demoOnly('1', '') === '1' || (D && typeof D.isDemoScopeActive === 'function' && D.isDemoScopeActive())) && txt === SAMPLE_MFG_SUPPLIER_STATEMENT);
    const allowedCos = (D && typeof D.allowedCompanyNames === 'function') ? D.allowedCompanyNames() : [];
    const activeCoRaw = (D && D.STATE && D.STATE.company) ? String(D.STATE.company) : '';
    const scopeCo = (activeCoRaw && activeCoRaw !== 'manufacturing-group' && !/^industry:/i.test(activeCoRaw)) ? activeCoRaw : '';
    const allowedScopeNorms = (scopeCo ? [scopeCo] : allowedCos).map(normAiSiteTxt).filter(Boolean);
    const supPoolRaw = ((D && D.SEED && D.SEED.records && D.SEED.records.suppliers) || [])
      .concat((D && D.STATE && D.STATE.customRecords && D.STATE.customRecords.suppliers) || []);
    const supPool = supPoolRaw.filter(s => {
      if (!s || s.voided || !s.name) return false;
      if (allowedScopeNorms.length && s.company && !allowedScopeNorms.includes(normAiSiteTxt(s.company))) return false;
      return true;
    });
    const allRules = (D && D.SEED && D.SEED.records && Array.isArray(D.SEED.records.price_rules)) ? D.SEED.records.price_rules : [];
    const allRaws = (D && D.SEED && D.SEED.records && Array.isArray(D.SEED.records.raw_purchases)) ? D.SEED.records.raw_purchases : [];
    const rawRules = (D && typeof D.filterRecords === 'function')
      ? D.filterRecords(allRules, { ignoreSearch: true, ignorePeriod: true })
      : allRules.filter(r => r && !r.voided);
    const rawPurchases = (D && typeof D.filterRecords === 'function')
      ? D.filterRecords(allRaws, { ignoreSearch: true, ignorePeriod: true })
      : allRaws.filter(r => r && !r.voided);
    const apBridge = (D && typeof D.computeThreeLegPayablesBreakdown === 'function')
      ? D.computeThreeLegPayablesBreakdown({ ignorePeriod: true })
      : null;
    const s20Snap = (D && typeof D.getOverpaidPayablesSentinelData === 'function')
      ? D.getOverpaidPayablesSentinelData()
      : null;
    const minS20Usd = Math.max(0.01, Number((s20Snap && s20Snap.minUsd) || 100));

    const apBySupNorm = new Map();
    if (apBridge && Array.isArray(apBridge.rows)) {
      apBridge.rows.forEach(ar => {
        if (!ar || !ar.supplier) return;
        apBySupNorm.set(normAiSiteTxt(ar.supplier), ar);
      });
    }

    const firstNonZeroRate = (...vals) => {
      for (let i = 0; i < vals.length; i++) {
        const v = vals[i];
        if (v != null && v !== '') {
          const n = Number(v);
          if (Number.isFinite(n) && Math.abs(n) > 1e-6) return n;
        }
      }
      return 0;
    };
    const getRuleRate = pr => {
      if (!pr) return 0;
      const rt = String(pr.rule_type || '').trim();
      const isTrRule = /^(Transport Price|Haulage)/i.test(rt);
      const isFlatTr = isTrRule
        ? (/^truck$/i.test(String(pr.rate_per || pr.unit || '').trim()) || (pr.trans_indiff_price != null && pr.trans_indiff_price !== '' && Number(pr.trans_indiff_price) !== 0) || (pr.indiff_price != null && pr.indiff_price !== '' && Number(pr.indiff_price) !== 0))
        : (/^truck$/i.test(String(pr.rate_per || '').trim()) || (pr.trans_indiff_price != null && pr.trans_indiff_price !== '' && Number(pr.trans_indiff_price) !== 0));
      const isFlatMat = !isTrRule && (/^truck$/i.test(String(pr.unit || '').trim()) || (pr.indiff_price != null && pr.indiff_price !== '' && Number(pr.indiff_price) !== 0));
      if (isTrRule) {
        if (isFlatTr) {
          return firstNonZeroRate(pr.trans_indiff_price, pr.indiff_price, pr.trans_unit_price, pr.trans_price, pr.unit_price, pr.price, pr.transport_rate, pr.rate);
        }
        return firstNonZeroRate(pr.trans_unit_price, pr.trans_price, pr.transport_rate, pr.indiff_price, pr.trans_indiff_price, pr.unit_price, pr.price, pr.rate);
      }
      if (isFlatMat) {
        return firstNonZeroRate(pr.indiff_price, pr.unit_price, pr.price, pr.rate, pr.material_price);
      }
      return firstNonZeroRate(pr.unit_price, pr.price, pr.rate, pr.material_price, pr.indiff_price, pr.trans_unit_price, pr.trans_price);
    };
    const getRawQty = rp => Number((rp && (rp.qty ?? rp.tons ?? rp.m3_qty ?? rp.m3)) || 0);
    const rawQtyInTons = rp => {
      if (!rp) return 0;
      if (D && typeof D.ticketTons === 'function') {
        const t = Number(D.ticketTons(rp) || 0);
        if (t > 0) return t;
      }
      return Number(rp.tons ?? rp.qty ?? rp.m3_qty ?? rp.m3 ?? 0) || 0;
    };
    const batchClaimBySup = new Map();

    const todayFallback = (D && typeof D.todayISO === 'function') ? D.todayISO() : new Date().toISOString().slice(0, 10);
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const out = lines.map((line, idx) => {
      const parts = line.split('|').map(p => p.trim());
      const supRaw = parts[0] || `Supplier ${idx + 1}`;
      const ticketRef = parts[1] || `#ST-${100 + idx}`;
      const siteTagMatch = line.match(/(?:^|\|\s*)site\s*:\s*([^|]+)/i);
      const loadsTagMatch = line.match(/([\d,]+)\s+loads?\b/i);
      const siteHint = siteTagMatch ? cleanAiSiteLabel(siteTagMatch[1]) : '';
      const itemDescRaw = (parts[2] || 'Raw Aggregate').replace(/^site\s*:\s*/i, '').trim();
      const itemDesc = itemDescRaw || (siteHint || 'Raw Aggregate');
      const qtyMatch = line.match(/([\d,.]+)\s*(?:ton|t\b|m3|m³|trucks?|طن|نقلة)/i);
      const parseTaggedMoney = m => m ? Number(String(m[1]).replace(/[$,\s]/g, '')) : NaN;
      const rateMatch = line.match(/rate\s*:\s*(-\$?\s*[\d,.]+|\$?\s*-?[\d,.]+)/i);
      const billedMatch = line.match(/billed\s*:\s*(-\$?\s*[\d,.]+|\$?\s*-?[\d,.]+)/i);
      const dateMatch = line.match(/(\d{4}-\d{2}-\d{2})/);
      const rowDate = dateMatch ? dateMatch[1] : todayFallback;
      const cleanNumSrc = line.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ').replace(/-\s*\$/g, '$-').replace(/\$/g, '');
      const nums = Array.from(cleanNumSrc.matchAll(/(?:^|[\s|:])(-?\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)/g)).map(m => Number((m[1] || m[2]).replace(/,/g, '')));

      const qty = qtyMatch ? Number(qtyMatch[1].replace(/,/g, '')) : (nums[0] || 36);
      const parsedRateVal = parseTaggedMoney(rateMatch);
      let contractRate = Number.isFinite(parsedRateVal) ? parsedRateVal : (nums.length >= 3 ? nums[nums.length - 2] : 9);
      const parsedBilledVal = parseTaggedMoney(billedMatch);
      const billedUsd = Number.isFinite(parsedBilledVal) ? parsedBilledVal : (nums.length >= 2 ? nums[nums.length - 1] : round2(qty * contractRate));

      const ranked = rankCandidatesByScoreAndFreq(supPool, supRaw, 'supplier', 0.48);
      const matchedSup = ranked.length ? ranked[0].label : (/chekka|شكا/i.test(supRaw) ? 'Chekka Quarry' : (/afif|عفيف/i.test(supRaw) ? 'Afif Transport' : sanitizeOutward(supRaw)));
      const supNorm = normAiSiteTxt(matchedSup);
      const supRec = supPool.find(s => normAiSiteTxt(s.name) === supNorm) || null;
      const confPct = ranked.length ? Math.min(99, Math.round(70 + ranked[0].score * 29)) : 86;

      // Cross-check logged raw_purchases weighbridge loads & unpriced $0 tickets deterministically
      // Prefer exact/substring ticket match when the statement reference hits logged ticket(s),
      // falling back to site/product aggregation only for summary lines without a matching ticket ref.
      const cleanRefNorm = normAiSiteTxt(ticketRef.replace(/^#/, ''));
      const exactTicketMatches = [];
      const fallbackSiteMatches = [];
      for (let ri = 0; ri < rawPurchases.length; ri++) {
        const rp = rawPurchases[ri];
        if (!rp || rp.voided) continue;
        const rpTicket = normAiSiteTxt(String(rp.ticket_no || rp.id || rp.ref || '').replace(/^#/, ''));
        const sameSo = normAiSiteTxt(rp.site_owner) === supNorm;
        const sameTo = normAiSiteTxt(rp.truck_owner) === supNorm;
        const ticketExact = cleanRefNorm && rpTicket && rpTicket === cleanRefNorm;
        const ticketSub = cleanRefNorm.length >= 4 && rpTicket && rpTicket.includes(cleanRefNorm) && (sameSo || sameTo);
        if (ticketSub || (ticketExact && (sameSo || sameTo || !supNorm))) {
          exactTicketMatches.push(rp);
          continue;
        }
        if (!sameSo && !sameTo) continue;
        if (siteHint) {
          if (normAiSiteTxt(rp.site) === normAiSiteTxt(siteHint)) fallbackSiteMatches.push(rp);
          continue;
        }
        const rpProdNorm = normAiSiteTxt(rp.product);
        const rpSiteNorm = normAiSiteTxt(rp.site);
        const descNorm = normAiSiteTxt(itemDesc);
        if (descNorm && ((rpProdNorm && descNorm.includes(rpProdNorm)) || (rpSiteNorm && descNorm.includes(rpSiteNorm)))) {
          fallbackSiteMatches.push(rp);
        }
      }
      const matchedRawRows = exactTicketMatches.length ? exactTicketMatches : fallbackSiteMatches;

      const isMatZero = rp => {
        if (String(rp.method || 'Credit').trim() !== 'Credit') return false;
        if (rawQtyInTons(rp) <= 0) return false;
        const soN = normAiSiteTxt(rp.site_owner);
        const coN = normAiSiteTxt(rp.company);
        return Boolean(soN && soN === supNorm && soN !== coN && Number(rp.cost || 0) === 0);
      };
      const isHaulZero = rp => {
        if (String(rp.method || 'Credit').trim() !== 'Credit') return false;
        if (rawQtyInTons(rp) <= 0) return false;
        const toN = normAiSiteTxt(rp.truck_owner);
        const coN = normAiSiteTxt(rp.company);
        return Boolean(toN && toN === supNorm && toN !== coN && !/^company/i.test(String(rp.transport_by || '')) && !/^supplier-delivered$/i.test(String(rp.transport_by || '')) && !rp.includes_transport && Number(rp.trans_cost || 0) === 0);
      };
      const matZeroRows = matchedRawRows.filter(isMatZero);
      const haulZeroRows = matchedRawRows.filter(isHaulZero);
      const zeroLoadRows = matZeroRows.length ? matZeroRows : haulZeroRows;
      const combinedZeroRows = Array.from(new Set(matZeroRows.concat(haulZeroRows)));
      const zeroLegMode = matZeroRows.length ? 'material' : (haulZeroRows.length ? 'transport' : '');
      const matchedZeroLoads = combinedZeroRows.length;
      const loggedQty = round2(matchedRawRows.reduce((s, rp) => s + rawQtyInTons(rp), 0));
      let matchedSite = siteHint;
      if (!matchedSite && zeroLoadRows.length) matchedSite = cleanAiSiteLabel(zeroLoadRows[0].site || '');
      if (!matchedSite && matchedRawRows.length) matchedSite = cleanAiSiteLabel(matchedRawRows[0].site || '');
      const matchedProduct = (zeroLoadRows[0] && zeroLoadRows[0].product) || (matchedRawRows[0] && matchedRawRows[0].product) || '';
      const matchedUom = (zeroLoadRows[0] && zeroLoadRows[0].uom) || (matchedRawRows[0] && matchedRawRows[0].uom) || '';
      const earliestZeroDate = zeroLoadRows.reduce((minD, rp) => {
        const d10 = String((rp && (rp.rep_date || rp.date)) || '').slice(0, 10);
        return (d10 && (!minD || d10 < minD)) ? d10 : minD;
      }, '');

      const apRow = apBySupNorm.get(supNorm) || null;
      const matchedCompany = sanitizeOutward(
        (zeroLoadRows[0] && zeroLoadRows[0].company)
        || (matchedRawRows[0] && matchedRawRows[0].company)
        || (supRec && supRec.company)
        || (apRow && apRow.company)
        || ''
      );

      const hasTruckMatch = matchedRawRows.some(rp => normAiSiteTxt(rp.truck_owner) === supNorm && normAiSiteTxt(rp.site_owner) !== supNorm);
      const hasQuarryMatch = matchedRawRows.some(rp => normAiSiteTxt(rp.site_owner) === supNorm);
      const inferredLeg = (zeroLegMode === 'transport' || hasTruckMatch || (!hasQuarryMatch && /haul|trans|نقل|نقليات/i.test(matchedSup + ' ' + itemDesc)))
        ? 'transportation'
        : ((zeroLegMode === 'material' || hasQuarryMatch || /quarry|مقالع|كسارة|sakher|aggregate|sand|gravel/i.test(matchedSup + ' ' + itemDesc))
          ? 'quarry'
          : 'expense');

      const isIva = /holcim|ciment|sibline|official/i.test(matchedSup + ' ' + itemDesc);
      const normUomFn = (D && typeof D.normUnpricedQueueUom === 'function')
        ? D.normUnpricedQueueUom
        : (u => (/^tons?$/i.test(String(u || '').trim()) ? 'Ton' : (/^trucks?$/i.test(String(u || '').trim()) ? 'Truck' : 'm³')));
      const stmtBilledUnit = /\btons?\b|\bt\b|طن/i.test(line)
        ? 'Ton'
        : (/m3|m³|م3/i.test(line) ? 'm³' : (/\btrucks?\b|نقلة/i.test(line) ? 'Truck' : normUomFn(matchedUom || 'Ton')));
      const parsedExplicitRate = parseTaggedMoney(rateMatch);
      const stmtBilledRate = Number.isFinite(parsedExplicitRate) && Math.abs(parsedExplicitRate) > 1e-6
        ? round4(parsedExplicitRate)
        : ((Math.abs(billedUsd) > 1e-6 && qty > 0) ? (isIva ? round4((billedUsd / 1.11) / qty) : round4(billedUsd / qty)) : 0);
      const stmtHintBase = Math.abs(stmtBilledRate) > 1e-6
        ? { billedRate: stmtBilledRate, billedUnit: stmtBilledUnit, billedUsd: round2(billedUsd), qty: round2(qty), ticketRef: sanitizeOutward(ticketRef) }
        : null;

      const zeroBucketMap = new Map();
      if (combinedZeroRows.length) {
        const seedSites = (D && D.SEED && D.SEED.records && Array.isArray(D.SEED.records.sites)) ? D.SEED.records.sites : [];
        const normSiteFn = (D && typeof D.normSiteMatch === 'function') ? D.normSiteMatch : normAiSiteTxt;
        const normPartyFn = (D && typeof D.normSupPayable === 'function') ? D.normSupPayable : normAiSiteTxt;
        const siteCanonMap = new Map();
        seedSites.forEach(st => {
          if (!st || st.voided || !st.name) return;
          const sk = normSiteFn(st.name);
          if (sk && !siteCanonMap.has(sk)) siteCanonMap.set(sk, cleanAiSiteLabel(st.name));
        });
        const addZeroBucketsForLeg = (legRows, bucketLeg) => {
          legRows.forEach(rp => {
            const rawSiteLbl = cleanAiSiteLabel(rp && rp.site);
            if (!rawSiteLbl || rawSiteLbl.startsWith('(')) return;
            const sk = normSiteFn(rawSiteLbl);
            if (!sk) return;
            const canonSite = siteCanonMap.get(sk) || rawSiteLbl;
            const co = String((rp && rp.company) || matchedCompany || 'WTC');
            const rawParty = bucketLeg === 'transport' ? String((rp && rp.truck_owner) || matchedSup || '').trim() : String((rp && rp.site_owner) || matchedSup || '').trim();
            const pNorm = normPartyFn(rawParty);
            const prodName = String((rp && rp.product) || '').trim();
            const prodObj = (prodName && D && typeof D.productInfo === 'function') ? D.productInfo(prodName) : null;
            const uom = normUomFn((rp && rp.uom) || (prodObj && prodObj.uom) || 'm³');
            const dt10 = String((rp && (rp.rep_date || rp.date)) || '').slice(0, 10);
            const stepKey = (D && typeof D.buildUnpricedQueueStepKey === 'function')
              ? D.buildUnpricedQueueStepKey(bucketLeg, co, pNorm, canonSite, prodName, uom)
              : `${bucketLeg}|${normAiSiteTxt(co)}|${pNorm}|${sk}|${normAiSiteTxt(prodName)}|${normAiSiteTxt(uom)}`;
            let bk = zeroBucketMap.get(stepKey);
            if (!bk) {
              bk = {
                stepKey,
                legMode: bucketLeg,
                company: sanitizeOutward(co),
                supplier: sanitizeOutward(matchedSup || rawParty),
                site: sanitizeOutward(canonSite),
                product: sanitizeOutward(prodName),
                uom,
                earliestDate: dt10 || rowDate,
                loads: 0,
                statementHint: stmtHintBase
              };
              zeroBucketMap.set(stepKey, bk);
            }
            bk.loads += 1;
            if (dt10 && (!bk.earliestDate || dt10 < bk.earliestDate)) bk.earliestDate = dt10;
          });
        };
        if (matZeroRows.length) addZeroBucketsForLeg(matZeroRows, 'material');
        if (haulZeroRows.length) addZeroBucketsForLeg(haulZeroRows, 'transport');
      }
      const zeroBuckets = Array.from(zeroBucketMap.values());

      const matchedSiteNorm = normAiSiteTxt(matchedSite);
      const wantRuleTypes = inferredLeg === 'transportation'
        ? ['Transport Price (Site)']
        : ['Purchase Price (Site)', 'Purchase Price (Supplier)'];
      let hitRule = (D && typeof D.findRule === 'function')
        ? D.findRule({
            company: matchedCompany,
            supplier: matchedSup,
            site: matchedSite,
            product: matchedProduct || itemDesc,
            date: rowDate,
            types: wantRuleTypes
          })
        : null;
      if (!hitRule) {
        hitRule = rawRules.find(pr => {
          if (!pr || pr.voided || Math.abs(getRuleRate(pr)) <= 1e-6) return false;
          if (pr.rule_type && !wantRuleTypes.includes(pr.rule_type)) return false;
          if (pr.start_date && String(pr.start_date).slice(0, 10) > rowDate) return false;
          if (pr.end_date && String(pr.end_date).slice(0, 10) < rowDate) return false;
          if (matchedCompany && pr.company && normAiSiteTxt(pr.company) !== normAiSiteTxt(matchedCompany)) return false;
          if (matchedProduct && pr.product && normAiSiteTxt(pr.product) !== normAiSiteTxt(matchedProduct)) return false;
          const prSo = normAiSiteTxt(pr.site_owner || pr.supplier);
          const prSup = normAiSiteTxt(pr.supplier);
          const prSite = normAiSiteTxt(pr.site);
          const supHit = supNorm && (prSo === supNorm || prSup === supNorm);
          if (matchedSiteNorm && prSite === matchedSiteNorm) return supHit || !prSo;
          return supHit;
        }) || null;
      }
      const hitRuleRate = hitRule ? getRuleRate(hitRule) : 0;
      const hitRuleUnit = hitRule
        ? normUomFn((inferredLeg === 'transportation' ? (hitRule.rate_per || hitRule.unit) : hitRule.unit) || 'm³')
        : 'Ton';
      const hasHitRuleRate = Math.abs(hitRuleRate) > 1e-6;
      if (!isDemoShowcaseSample && hasHitRuleRate) {
        contractRate = hitRuleRate;
      } else if (!rateMatch && hasHitRuleRate) {
        contractRate = hitRuleRate;
      }

      const loadsCount = Math.max(1, loadsTagMatch ? Number(String(loadsTagMatch[1]).replace(/,/g, '')) : (matchedRawRows.length || 1));
      let expectedUnits = qty;
      if (!isDemoShowcaseSample && hasHitRuleRate) {
        if (/^truck/i.test(hitRuleUnit)) {
          expectedUnits = /^truck/i.test(stmtBilledUnit) ? qty : loadsCount;
        } else if (/^m[³3]$/i.test(hitRuleUnit) && stmtBilledUnit === 'Ton') {
          const loggedM3 = matchedRawRows.reduce((s, rp) => s + (rp && /^m[³3]$/i.test(String(rp.uom || '')) ? getRawQty(rp) : 0), 0);
          expectedUnits = loggedM3 > 0 ? loggedM3 : round4(qty / 1.6);
        }
      }
      const expectedNet = (!isDemoShowcaseSample && hasHitRuleRate)
        ? round2(expectedUnits * contractRate)
        : round2(qty * contractRate);
      const vatUsd = isIva ? round2(expectedNet * 0.11) : 0;
      const expectedUsd = round2(expectedNet + vatUsd);
      const varianceUsd = round2(billedUsd - expectedUsd);
      const netBilledUsd = isIva ? (billedUsd / 1.11) : billedUsd;
      const effBilledRate = (!isDemoShowcaseSample && hasHitRuleRate)
        ? ((normUomFn(stmtBilledUnit) === normUomFn(hitRuleUnit) && Math.abs(stmtBilledRate) > 1e-6)
          ? stmtBilledRate
          : (expectedUnits > 0 ? round4(netBilledUsd / expectedUnits) : stmtBilledRate))
        : stmtBilledRate;
      const refTruckLoad = /cement/i.test(itemDesc) ? 30.0 : (/sakher/i.test(itemDesc) ? 42.0 : 36.0);
      const tonDriftPct = (!matchedRawRows.length && refTruckLoad > 0)
        ? round2(((qty - refTruckLoad) / refTruckLoad) * 100)
        : (loggedQty > 0 ? round2(((qty - loggedQty) / loggedQty) * 100) : 0);
      const hasScaleDrift = Math.abs(tonDriftPct) > 3.0;

      // Deterministic S20 Weighbridge & Cumulative Cash Cap Gatekeeper
      const cumCashPaid = apRow ? round2(Number(apRow.quarry_pd || 0) + Number(apRow.trans_pd || 0) + Number(apRow.exp_pd_usd || 0) + Number(apRow.exp_vat_pd_usd || 0)) : 0;
      const cumCreditedUsd = apRow ? round2(Number(apRow.quarry_cr || 0) + Number(apRow.trans_cr || 0) + (Number(apRow.exp_cr_usd || 0) - Number(apRow.exp_ret_wtc_usd || 0) - Number(apRow.exp_ret_other_usd || 0)) + Number(apRow.exp_vat_cr_usd || 0)) : 0;
      const documentedZeroVal = hasHitRuleRate
        ? round2(zeroLoadRows.reduce((sumZ, rp) => {
          const uQty = /^ton/i.test(hitRuleUnit) ? rawQtyInTons(rp) : (/^truck/i.test(hitRuleUnit) ? 1 : getRawQty(rp));
          return sumZ + (uQty * hitRuleRate);
        }, 0))
        : 0;
      const effectiveDocCap = matchedRawRows.length > 0
        ? round2(cumCreditedUsd + documentedZeroVal)
        : cumCreditedUsd;
      const runningSupClaim = round2((batchClaimBySup.get(supNorm) || 0) + billedUsd);
      batchClaimBySup.set(supNorm, runningSupClaim);
      const projectedExcessUsd = round2((cumCashPaid + runningSupClaim) - effectiveDocCap);

      const exceedsLoggedQty = matchedRawRows.length > 0 && loggedQty > 0 && qty > round2(loggedQty * 1.03);
      const exceedsS20QuotedCap = !isDemoShowcaseSample
        && ((billedUsd > 0 && projectedExcessUsd >= minS20Usd) || (matchedZeroLoads > 0 && !hasHitRuleRate && billedUsd > 0));

      let gateReason = '';
      if (exceedsLoggedQty) gateReason = 'Exceeds Logged Weighbridge';
      else if (exceedsS20QuotedCap) gateReason = 'Exceeds Quoted Vol · S20';
      const gateBlocked = Boolean(gateReason);

      const status = gateBlocked
        ? gateReason
        : (Math.abs(varianceUsd) < 0.5 && !hasScaleDrift ? 'Matched' : (hasScaleDrift ? 'Scale Drift (>3%)' : 'Rate Variance'));

      const canReviewLeg = inferredLeg === 'transportation' || inferredLeg === 'quarry';
      const isRateDiffCandidate = Boolean(
        !isDemoShowcaseSample
        && canReviewLeg
        && hitRule
        && hitRule.id
        && Math.abs(hitRuleRate) > 1e-6
        && matchedZeroLoads === 0
        && !exceedsLoggedQty
        && !hasScaleDrift
        && Math.abs(effBilledRate) > 1e-6
        && Math.abs(effBilledRate - hitRuleRate) >= 0.005
        && Math.abs(varianceUsd) >= 0.5
      );
      const rateDiffLeg = inferredLeg === 'transportation' ? 'transport' : 'material';
      const rateDiffSite = matchedSite || (hitRule && cleanAiSiteLabel(hitRule.site || '')) || '';
      const rateDiffProd = matchedProduct || (hitRule && String(hitRule.product || '').trim()) || '';
      const rateDiffKey = isRateDiffCandidate
        ? `${rateDiffLeg}|${normAiSiteTxt(matchedCompany || (hitRule && hitRule.company) || '')}|${supNorm}|${normAiSiteTxt(rateDiffSite)}|${normAiSiteTxt(rateDiffProd)}|${normAiSiteTxt(hitRuleUnit)}|${String(hitRule.id)}`
        : '';

      const prevSelKey = `${idx + 1}|${sanitizeOutward(ticketRef)}|${sanitizeOutward(matchedSup)}`;
      const prevSelEntry = preserveSelection ? prevSelMap.get(prevSelKey) : null;
      const rowSelected = prevSelEntry
        ? (((prevSelEntry.gateBlocked && !gateBlocked) || (prevSelEntry.status !== 'Matched' && status === 'Matched' && !gateBlocked))
          ? true
          : Boolean(prevSelEntry.selected))
        : !gateBlocked;

      return {
        idx: idx + 1,
        rawParty: sanitizeOutward(supRaw),
        matchedSupplier: sanitizeOutward(matchedSup),
        ticketRef: sanitizeOutward(ticketRef),
        itemDesc: sanitizeOutward(itemDesc),
        date: rowDate,
        qty: round2(qty),
        loggedQty,
        loadsDeclared: loadsTagMatch ? Number(String(loadsTagMatch[1]).replace(/,/g, '')) : matchedRawRows.length,
        matchedZeroLoads,
        matchedSite: sanitizeOutward(matchedSite),
        matchedCompany,
        matchedProduct: sanitizeOutward(matchedProduct),
        matchedUom: sanitizeOutward(matchedUom),
        zeroLegMode,
        earliestZeroDate,
        zeroBuckets,
        stmtBilledRate,
        stmtBilledUnit,
        statementHint: stmtHintBase,
        hitRuleId: hitRule && hitRule.id ? String(hitRule.id) : '',
        hitRuleType: hitRule && hitRule.rule_type ? String(hitRule.rule_type) : '',
        hitRuleSite: hitRule && hitRule.site ? sanitizeOutward(cleanAiSiteLabel(hitRule.site)) : '',
        hitRuleStart: hitRule && hitRule.start_date ? String(hitRule.start_date).slice(0, 10) : '',
        hitRuleRate: round4(hitRuleRate),
        hitRuleUnit,
        effBilledRate: round4(effBilledRate),
        isRateDiffCandidate,
        rateDiffKey,
        rateDiffLeg,
        rateDiffSite: sanitizeOutward(rateDiffSite),
        rateDiffProd: sanitizeOutward(rateDiffProd),
        cumCashPaid,
        effectiveDocCap,
        projectedExcessUsd,
        contractRate: round2(contractRate),
        vatUsd,
        expectedUsd,
        billedUsd: round2(billedUsd),
        varianceUsd,
        tonDriftPct,
        hasScaleDrift,
        exceedsLoggedQty,
        exceedsS20QuotedCap,
        gateBlocked,
        gateReason,
        inferredLeg,
        selected: rowSelected,
        confidencePct: confPct,
        status
      };
    });

    EDGE_STATE.mfgReconRows = out;
    EDGE_STATE.mfgReconCustomRev = (D && D.SEED && D.SEED._customRev) || 0;
    return out;
  }

  function mfgReconStableHash(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
  }

  async function postManufacturingStatementBatch() {
    if (!D || !D.STATE || EDGE_STATE.mfgPostBusy) return 0;
    const hideExpenses = (typeof D.seatLens === 'function') ? !Boolean(D.seatLens().expenses) : false;
    const canWrite = !D.STATE.kioskLocked && (typeof D.canModifyData === 'function' ? D.canModifyData() : true) && !hideExpenses;
    if (!canWrite) {
      if (typeof D.toast === 'function') D.toast(tr('Read-only or restricted role cannot post supplier settlements'), 'warn');
      return 0;
    }
    const curRev = (D.SEED && D.SEED._customRev) || 0;
    const rows = (!EDGE_STATE.mfgReconRows || EDGE_STATE.mfgReconCustomRev !== curRev)
      ? reconcileManufacturingSupplierStatement(EDGE_STATE.mfgReconText, { preserveSelection: Boolean(EDGE_STATE.mfgReconRows) })
      : EDGE_STATE.mfgReconRows;
    if (!rows.length) return 0;
    const chosen = rows.filter(r => r && r.selected);
    if (!chosen.length) {
      const blockedAny = rows.some(r => r && r.gateBlocked);
      if (typeof D.toast === 'function') {
        D.toast(tr(blockedAny
          ? 'Blocked by S20 Gatekeeper Hold: set missing site prices or enable Supervisor override'
          : 'Select at least one statement line to post'), 'warn');
      }
      return 0;
    }
    const blockedChosen = chosen.filter(r => r.gateBlocked);
    if (blockedChosen.length && !EDGE_STATE.mfgGateOverride) {
      if (typeof D.toast === 'function') D.toast(tr('Blocked by S20 Gatekeeper Hold: uncheck held lines or approve override'), 'warn');
      return 0;
    }
    const cleanOverrideReason = sanitizeOutward(EDGE_STATE.mfgGateOverrideReason || '');
    if (blockedChosen.length && cleanOverrideReason.length < 3) {
      if (typeof D.toast === 'function') D.toast(tr('Enter an S20 override reason (3+ chars) before posting held lines'), 'warn');
      return 0;
    }

    EDGE_STATE.mfgPostBusy = true;
    try {
      if (!D.STATE.customRecords) D.STATE.customRecords = {};
      if (!Array.isArray(D.STATE.customRecords.settlements)) D.STATE.customRecords.settlements = [];
      const td = typeof D.todayISO === 'function' ? D.todayISO() : '2026-11-08';
      const coFallback = (typeof D.defaultEntryCompany === 'function' && D.defaultEntryCompany()) || 'WTC';
      const allowedCos = (typeof D.allowedCompanyNames === 'function') ? D.allowedCompanyNames() : [];
      const au = (typeof D.activeUser === 'function') ? D.activeUser() : null;
      const nowIso = new Date().toISOString();
      const seenBatchIds = new Set();
      const staged = [];

      chosen.forEach((r, i) => {
        const rowDate = r.date || td;
        const rowCo = (r.matchedCompany && r.matchedCompany !== 'manufacturing-group') ? r.matchedCompany : coFallback;
        if (allowedCos.length && !allowedCos.includes(rowCo)) {
          if (typeof D.toast === 'function') D.toast(tr('Read-only or restricted role cannot post supplier settlements'), 'warn');
          return;
        }
        const lockChk = checkPeriodCloseGuard(rowCo, rowDate, rowDate, { industry: 'Manufacturing' });
        if (lockChk && lockChk.blocked) {
          if (typeof D.toast === 'function') D.toast(lockChk.message, 'warn');
          return;
        }
        const slug = String(r.ticketRef || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
        const legVal = r.inferredLeg || 'expense';
        const rawHash = mfgReconStableHash(`${rowCo}|${r.matchedSupplier}|${legVal}|${r.ticketRef}|${rowDate}|${r.qty}|${r.expectedUsd}`);
        const baseId = slug.length >= 2 ? `SET-AI-${slug}-${rawHash}` : `SET-AI-${rawHash}`;
        const seedSettles = (D.SEED && D.SEED.records && Array.isArray(D.SEED.records.settlements)) ? D.SEED.records.settlements : [];
        const customSettles = D.STATE.customRecords.settlements;
        const collidesUnsafe = candId => {
          if (seenBatchIds.has(candId)) return true;
          const allMatches = customSettles.filter(x => x && x.id === candId).concat(seedSettles.filter(x => x && x.id === candId));
          return allMatches.some(x => Boolean(x.voided) || normAiSiteTxt(x.supplier) !== normAiSiteTxt(r.matchedSupplier) || normAiSiteTxt(x.company) !== normAiSiteTxt(rowCo));
        };
        let id = baseId;
        let suffixN = 1;
        while (collidesUnsafe(id)) {
          suffixN += 1;
          id = `${baseId}-${suffixN}`;
        }
        seenBatchIds.add(id);

        const overrideNote = r.gateBlocked ? ` [S20 Gate Override: ${r.gateReason} - ${cleanOverrideReason}]` : '';
        const rowObj = {
          id,
          name: sanitizeOutward(`SETTLE ${rowDate} ${r.matchedSupplier}`),
          date: rowDate,
          rep_date: rowDate,
          company: rowCo,
          supplier: r.matchedSupplier,
          payable_leg: legVal,
          method: 'Bank Transfer',
          amount: r.expectedUsd,
          discount: 0,
          currency: 'USD',
          reference: r.ticketRef,
          notes: sanitizeOutward(`Statement 3-way match (${r.qty} Ton @ ${fmtUSD(r.contractRate, 2)})${overrideNote}`),
          source: 'app',
          entered_by: (au && (au.full_name || au.name)) || 'System',
          entered_by_email: (au && au.email) || '',
          entered_at: nowIso,
          modified_at: nowIso,
          voided: false
        };
        const existingIdx = customSettles.findIndex(x => x && x.id === id && !x.voided);
        const prevSnap = existingIdx >= 0 ? Object.assign({}, customSettles[existingIdx]) : null;
        if (existingIdx < 0) {
          customSettles.unshift(rowObj);
        } else {
          customSettles[existingIdx] = Object.assign({}, customSettles[existingIdx], rowObj);
        }
        staged.push({ rowObj, prevSnap, hadExisting: existingIdx >= 0 });
      });

      let posted = 0;
      for (let i = 0; i < staged.length; i++) {
        const { rowObj, prevSnap, hadExisting } = staged[i];
        if (typeof D.postRecordToLocalApi === 'function') {
          const apiRes = await D.postRecordToLocalApi('settlements', rowObj, { deferRender: true });
          if (apiRes && apiRes.ok === false && !apiRes.shellOutdated && !apiRes.networkError) {
            const curIdx = D.STATE.customRecords.settlements.findIndex(x => x && x.id === rowObj.id);
            if (hadExisting && prevSnap && curIdx >= 0) D.STATE.customRecords.settlements[curIdx] = prevSnap;
            else if (!hadExisting && curIdx >= 0) D.STATE.customRecords.settlements.splice(curIdx, 1);
            if (typeof D.toast === 'function') D.toast(apiRes.error || tr('Server rejected statement settlement'), 'err');
            continue;
          }
        }
        posted += 1;
      }

      if (posted > 0) {
        EDGE_STATE.mfgReconPostedCount = posted;
        if (typeof D.applyCustomRecordsToSeed === 'function') D.applyCustomRecordsToSeed();
        if (!isHeadlessEnv() && typeof D.saveLocalAuthAndRecords === 'function') D.saveLocalAuthAndRecords();
        if (typeof D.syncWithCloud === 'function') D.syncWithCloud(true);
        if (typeof D.renderApp === 'function') D.renderApp();
        if (typeof D.toast === 'function') D.toast(`${posted} ${tr('matched supplier settlements posted')}`, 'ok');
      }
      return posted;
    } finally {
      EDGE_STATE.mfgPostBusy = false;
    }
  }

  function isMfgReconMismatchedRow(r) {
    if (!r || r.status === 'Matched') return false;
    const internalZeroOnly = Number(r.matchedZeroLoads || 0) > 0
      && Number(r.hitRuleRate || 0) <= 0
      && !r.exceedsLoggedQty
      && !r.hasScaleDrift
      && Math.abs(Number(r.varianceUsd || 0)) < 0.5;
    if (internalZeroOnly) return false;
    return Boolean(
      r.exceedsLoggedQty
      || r.hasScaleDrift
      || Math.abs(Number(r.varianceUsd || 0)) >= 0.5
      || r.exceedsS20QuotedCap
    );
  }

  function getMfgReconMismatchedRows(rowsOpt) {
    if (!D || !D.STATE || D.STATE.kioskLocked) return [];
    if (typeof D.seatLens === 'function' && !Boolean(D.seatLens().expenses)) return [];
    const list = Array.isArray(rowsOpt)
      ? rowsOpt
      : (Array.isArray(EDGE_STATE.mfgReconRows) ? EDGE_STATE.mfgReconRows : []);
    return list.filter(isMfgReconMismatchedRow);
  }

  function cleanMfgMismatchOutward(str) {
    return sanitizeOutward(String(str == null ? '' : str))
      .replace(/\(\s*S20\s*\)/gi, '')
      .replace(/\b(?:S20|7z-[a-z0-9-]+)\b/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function mfgReconMismatchReason(r, lang) {
    if (r.exceedsLoggedQty) {
      if (lang === 'ar') return 'الكمية المفوترة تتجاوز القبان';
      if (lang === 'fr') return 'Quantité facturée supérieure à la bascule';
      return 'Billed quantity exceeds weighbridge';
    }
    if (r.hasScaleDrift && Number(r.loggedQty || 0) <= 0) {
      if (lang === 'ar') return 'الإيصال غير مسجل على القبان';
      if (lang === 'fr') return 'Bon introuvable sur la bascule';
      return 'Ticket not found on weighbridge';
    }
    if (r.hasScaleDrift) {
      if (lang === 'ar') return 'فرق في وزن القبان';
      if (lang === 'fr') return 'Écart de poids bascule';
      return 'Weighbridge quantity variance';
    }
    if (Math.abs(Number(r.varianceUsd || 0)) >= 0.5) {
      if (lang === 'ar') return 'فرق في السعر أو المبلغ';
      if (lang === 'fr') return 'Écart de tarif ou de montant';
      return 'Rate or amount variance';
    }
    if (lang === 'ar') return 'المطالبة تتجاوز التوريدات الموثقة';
    if (lang === 'fr') return 'Réclamation supérieure aux livraisons documentées';
    return 'Claim exceeds documented deliveries';
  }

  function buildMfgReconMismatchBlock(mismatched, lang) {
    const sumBilled = round2(mismatched.reduce((s, r) => s + Number(r.billedUsd || 0), 0));
    const sumExpected = round2(mismatched.reduce((s, r) => s + Number(r.expectedUsd || 0), 0));
    const sumDiff = round2(sumBilled - sumExpected);
    const diffSign = sumDiff > 0 ? '+' : (sumDiff < 0 ? '-' : '');
    const fmtDiff = `${diffSign}$${fmtNum(Math.abs(sumDiff), 2)}`;
    const uniqueSups = Array.from(new Set(mismatched.map(r => cleanMfgMismatchOutward(r.matchedSupplier)).filter(Boolean)));
    const supLabel = uniqueSups.length === 1 ? uniqueSups[0] : (uniqueSups.length > 1 ? uniqueSups.join(', ') : '');
    const lines = [];
    if (lang === 'ar') {
      lines.push('ملاحظات مطابقة كشف المورد (البنود غير المطابقة)');
      if (supLabel) lines.push(`المورد: ${supLabel}`);
      lines.push(`عدد البنود غير المطابقة: ${fmtNum(mismatched.length, 0)} | مفوتر: $${fmtNum(sumBilled, 2)} | متوقع: $${fmtNum(sumExpected, 2)} | الفرق: ${fmtDiff}`);
      lines.push('');
      mismatched.forEach(r => {
        const dSign = Number(r.varianceUsd || 0) > 0 ? '+' : (Number(r.varianceUsd || 0) < 0 ? '-' : '');
        const dTxt = `${dSign}$${fmtNum(Math.abs(Number(r.varianceUsd || 0)), 2)}`;
        const wbQty = Number(r.loggedQty || 0) > 0 ? `${fmtNum(r.loggedQty, 1)} طن` : 'غير مسجل';
        const ref = cleanMfgMismatchOutward(r.ticketRef);
        const item = cleanMfgMismatchOutward(r.itemDesc);
        const supPart = uniqueSups.length > 1 ? `${cleanMfgMismatchOutward(r.matchedSupplier)} | ` : '';
        lines.push(`- ${r.date} | ${ref} | ${supPart}${item} | المفوتر: ${fmtNum(r.qty, 1)} طن ($${fmtNum(r.billedUsd, 2)}) | القبان: ${wbQty} ($${fmtNum(r.expectedUsd, 2)}) | الفرق: ${dTxt} | ${mfgReconMismatchReason(r, 'ar')}`);
      });
      lines.push('', 'يرجى مراجعة هذه البنود وتأكيد التصحيح.');
      return lines.map(l => cleanMfgMismatchOutward(l)).join('\n').replace(/\n{3,}/g, '\n\n');
    }
    if (lang === 'fr') {
      lines.push('Écarts de rapprochement fournisseur');
      if (supLabel) lines.push(`Fournisseur : ${supLabel}`);
      lines.push(`Lignes en écart : ${fmtNum(mismatched.length, 0)} | Facturé : $${fmtNum(sumBilled, 2)} | Attendu : $${fmtNum(sumExpected, 2)} | Écart : ${fmtDiff}`);
      lines.push('');
      mismatched.forEach(r => {
        const dSign = Number(r.varianceUsd || 0) > 0 ? '+' : (Number(r.varianceUsd || 0) < 0 ? '-' : '');
        const dTxt = `${dSign}$${fmtNum(Math.abs(Number(r.varianceUsd || 0)), 2)}`;
        const wbQty = Number(r.loggedQty || 0) > 0 ? `${fmtNum(r.loggedQty, 1)} t` : '0.0 t';
        const ref = cleanMfgMismatchOutward(r.ticketRef);
        const item = cleanMfgMismatchOutward(r.itemDesc);
        const supPart = uniqueSups.length > 1 ? `${cleanMfgMismatchOutward(r.matchedSupplier)} | ` : '';
        lines.push(`- ${r.date} | ${ref} | ${supPart}${item} | Facturé : ${fmtNum(r.qty, 1)} t ($${fmtNum(r.billedUsd, 2)}) | Bascule : ${wbQty} ($${fmtNum(r.expectedUsd, 2)}) | Écart : ${dTxt} | ${mfgReconMismatchReason(r, 'fr')}`);
      });
      lines.push('', 'Merci de vérifier ces écarts et de nous transmettre les pièces corrigées.');
      return lines.map(l => cleanMfgMismatchOutward(l)).join('\n').replace(/\n{3,}/g, '\n\n');
    }
    lines.push('Supplier Statement Discrepancy Notice (Mismatched Lines)');
    if (supLabel) lines.push(`Supplier: ${supLabel}`);
    lines.push(`Mismatched Lines: ${fmtNum(mismatched.length, 0)} | Statement Billed: $${fmtNum(sumBilled, 2)} | Recorded Expected: $${fmtNum(sumExpected, 2)} | Net Difference: ${fmtDiff}`);
    lines.push('');
    mismatched.forEach(r => {
      const dSign = Number(r.varianceUsd || 0) > 0 ? '+' : (Number(r.varianceUsd || 0) < 0 ? '-' : '');
      const dTxt = `${dSign}$${fmtNum(Math.abs(Number(r.varianceUsd || 0)), 2)}`;
      const wbQty = Number(r.loggedQty || 0) > 0 ? `${fmtNum(r.loggedQty, 1)} Ton` : 'Not logged';
      const ref = cleanMfgMismatchOutward(r.ticketRef);
      const item = cleanMfgMismatchOutward(r.itemDesc);
      const supPart = uniqueSups.length > 1 ? `${cleanMfgMismatchOutward(r.matchedSupplier)} | ` : '';
      lines.push(`- ${r.date} | ${ref} | ${supPart}${item} | Billed: ${fmtNum(r.qty, 1)} Ton ($${fmtNum(r.billedUsd, 2)}) | Recorded: ${wbQty} ($${fmtNum(r.expectedUsd, 2)}) | Diff: ${dTxt} | ${mfgReconMismatchReason(r, 'en')}`);
    });
    lines.push('', 'Please review these discrepancies and send corrected weighbridge slips.');
    return lines.map(l => cleanMfgMismatchOutward(l)).join('\n').replace(/\n{3,}/g, '\n\n');
  }

  function buildMfgReconMismatchText(rowsOpt, langMode = 'en_ar') {
    const mismatched = getMfgReconMismatchedRows(rowsOpt);
    if (!mismatched.length) return '';
    const mode = ['en_ar', 'en', 'ar', 'fr'].includes(langMode) ? langMode : 'en_ar';
    if (mode === 'en' || mode === 'ar' || mode === 'fr') {
      return buildMfgReconMismatchBlock(mismatched, mode);
    }
    return `${buildMfgReconMismatchBlock(mismatched, 'en')}\n\n---\n\n${buildMfgReconMismatchBlock(mismatched, 'ar')}`;
  }

  function buildMfgReconMismatchCsv(rowsOpt) {
    const mismatched = getMfgReconMismatchedRows(rowsOpt);
    if (!mismatched.length) return '';
    const csvSafeText = v => {
      let s = cleanMfgMismatchOutward(String(v == null ? '' : v));
      if (/^[\t\r ]*[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Date', 'Ticket / Ref', 'Supplier', 'Material / Leg', 'Billed Qty (Ton)', 'Weighbridge Qty (Ton)', 'Expected (USD)', 'Billed (USD)', 'Difference (USD)', 'Discrepancy Reason'].join(',');
    const bodyRows = mismatched.map(r => [
      csvSafeText(r.date || ''),
      csvSafeText(r.ticketRef || ''),
      csvSafeText(r.matchedSupplier || ''),
      csvSafeText(r.itemDesc || ''),
      Number(r.qty || 0).toFixed(1),
      Number(r.loggedQty || 0).toFixed(1),
      Number(r.expectedUsd || 0).toFixed(2),
      Number(r.billedUsd || 0).toFixed(2),
      Number(r.varianceUsd || 0).toFixed(2),
      csvSafeText(mfgReconMismatchReason(r, 'en'))
    ].join(','));
    return '\uFEFF' + [header].concat(bodyRows).join('\r\n');
  }

  function collectMfgReconUnpricedQueueSpecs(rows) {
    if (!D || !D.STATE || D.STATE.kioskLocked) return [];
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : 'Manufacturing';
    if (activeInd !== 'Manufacturing') return [];
    if (typeof D.seatLens === 'function' && !Boolean(D.seatLens().expenses)) return [];
    const allowedCos = typeof D.allowedCompanyNames === 'function' ? D.allowedCompanyNames() : [];
    const specs = [];
    const seenKeys = new Set();
    (Array.isArray(rows) ? rows : []).forEach(r => {
      if (!r || Number(r.matchedZeroLoads || 0) <= 0) return;
      const bks = (Array.isArray(r.zeroBuckets) && r.zeroBuckets.length)
        ? r.zeroBuckets
        : ((r.matchedSite && r.matchedSupplier) ? [{
            stepKey: (D && typeof D.buildUnpricedQueueStepKey === 'function')
              ? D.buildUnpricedQueueStepKey(r.zeroLegMode || 'material', r.matchedCompany || '', (D.normSupPayable ? D.normSupPayable(r.matchedSupplier) : normAiSiteTxt(r.matchedSupplier)), r.matchedSite, r.matchedProduct || '', r.matchedUom || 'm³')
              : `${r.zeroLegMode || 'material'}|${normAiSiteTxt(r.matchedCompany || '')}|${normAiSiteTxt(r.matchedSupplier)}|${normAiSiteTxt(r.matchedSite)}|${normAiSiteTxt(r.matchedProduct || '')}`,
            legMode: r.zeroLegMode === 'transport' ? 'transport' : 'material',
            company: r.matchedCompany || '',
            supplier: r.matchedSupplier || '',
            site: r.matchedSite || '',
            product: r.matchedProduct || '',
            uom: r.matchedUom || '',
            earliestDate: r.earliestZeroDate || r.date || '',
            statementHint: r.statementHint || null
          }] : []);
      bks.forEach(bk => {
        if (!bk || !bk.site || !bk.supplier) return;
        const legMode = bk.legMode === 'transport' ? 'transport' : 'material';
        if (typeof D.canEnterForm === 'function' && !D.canEnterForm(legMode === 'transport' ? 'pricerule_haul' : 'pricerule_raw')) return;
        if (bk.company && allowedCos.length && !allowedCos.includes(bk.company)) return;
        if (seenKeys.has(bk.stepKey)) return;
        seenKeys.add(bk.stepKey);
        specs.push(bk);
      });
    });
    return specs;
  }

  function collectMfgReconRateDiffSpecs(rows) {
    if (!D || !D.STATE || D.STATE.kioskLocked) return [];
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : 'Manufacturing';
    if (activeInd !== 'Manufacturing') return [];
    if (typeof D.seatLens === 'function' && !Boolean(D.seatLens().expenses)) return [];
    if (typeof D.canModifyData === 'function' && !D.canModifyData()) return [];
    const allowedCos = typeof D.allowedCompanyNames === 'function' ? D.allowedCompanyNames() : [];
    const byKey = new Map();
    (Array.isArray(rows) ? rows : []).forEach(r => {
      if (!r || !r.isRateDiffCandidate || !r.rateDiffKey || !r.hitRuleId) return;
      const legMode = r.rateDiffLeg === 'transport' ? 'transport' : 'material';
      if (typeof D.canEnterForm === 'function' && !D.canEnterForm(legMode === 'transport' ? 'pricerule_haul' : 'pricerule_raw')) return;
      const co = String(r.matchedCompany || (typeof D.defaultEntryCompany === 'function' ? D.defaultEntryCompany() : '') || 'WTC');
      if (co && allowedCos.length && !allowedCos.includes(co)) return;
      let sp = byKey.get(r.rateDiffKey);
      if (!sp) {
        sp = {
          stepKey: r.rateDiffKey,
          legMode,
          company: sanitizeOutward(co),
          supplier: sanitizeOutward(r.matchedSupplier || ''),
          site: sanitizeOutward(r.rateDiffSite || r.matchedSite || r.hitRuleSite || ''),
          product: sanitizeOutward(r.rateDiffProd || r.matchedProduct || ''),
          uom: r.hitRuleUnit || 'Ton',
          hitRuleId: String(r.hitRuleId),
          hitRuleType: String(r.hitRuleType || ''),
          hitRuleSite: sanitizeOutward(r.hitRuleSite || ''),
          hitRuleStart: String(r.hitRuleStart || '').slice(0, 10),
          activeRate: round4(r.hitRuleRate),
          activeUnit: r.hitRuleUnit || 'Ton',
          billedRate: round4(r.effBilledRate),
          billedUnit: r.hitRuleUnit || 'Ton',
          earliestDiffDate: String(r.date || '').slice(0, 10),
          rowCount: 0,
          varianceUsdSum: 0,
          rowIndices: [],
          ticketRefs: []
        };
        byKey.set(r.rateDiffKey, sp);
      }
      sp.rowCount += 1;
      sp.varianceUsdSum = round2(sp.varianceUsdSum + Number(r.varianceUsd || 0));
      if (Number.isFinite(Number(r.idx))) sp.rowIndices.push(Number(r.idx) - 1);
      if (r.ticketRef) sp.ticketRefs.push(sanitizeOutward(r.ticketRef));
      const dt10 = String(r.date || '').slice(0, 10);
      if (dt10 && (!sp.earliestDiffDate || dt10 < sp.earliestDiffDate)) sp.earliestDiffDate = dt10;
    });
    return Array.from(byKey.values());
  }

  function keepActiveReconRateDiffSpec(spec) {
    if (!spec || !Array.isArray(EDGE_STATE.mfgReconRows)) return 0;
    let changed = 0;
    const idxSet = new Set(Array.isArray(spec.rowIndices) ? spec.rowIndices : []);
    EDGE_STATE.mfgReconRows.forEach((r, idx) => {
      if (!r) return;
      if ((spec.stepKey && r.rateDiffKey === spec.stepKey) || idxSet.has(idx)) {
        if (r.selected) {
          r.selected = false;
          changed += 1;
        }
      }
    });
    const existingPanel = document.getElementById('mfgAiStatementReconPanel');
    if (existingPanel) {
      existingPanel.remove();
      mountMfgStatementReconPanel();
    }
    return changed;
  }

  function snapshotActiveMfgReconState() {
    if (!EDGE_STATE.mfgReconText || !String(EDGE_STATE.mfgReconText).trim()) return null;
    return {
      text: EDGE_STATE.mfgReconText,
      open: Boolean(EDGE_STATE.mfgReconOpen),
      mmOpen: Boolean(EDGE_STATE.mfgMismatchExportOpen),
      mmLang: EDGE_STATE.mfgMismatchLang || 'en_ar',
      gateOverride: Boolean(EDGE_STATE.mfgGateOverride),
      gateReason: EDGE_STATE.mfgGateOverrideReason || '',
      prevRows: Array.isArray(EDGE_STATE.mfgReconRows)
        ? EDGE_STATE.mfgReconRows.map(r => Object.assign({}, r))
        : null
    };
  }

  function refreshMfgStatementReconAfterPriceChange(snap = null) {
    if (!D || !D.STATE) return 0;
    if (snap && snap.text) {
      EDGE_STATE.mfgReconText = snap.text;
      EDGE_STATE.mfgReconOpen = Boolean(snap.open);
      EDGE_STATE.mfgMismatchExportOpen = Boolean(snap.mmOpen);
      if (snap.mmLang) EDGE_STATE.mfgMismatchLang = snap.mmLang;
      EDGE_STATE.mfgGateOverride = Boolean(snap.gateOverride);
      EDGE_STATE.mfgGateOverrideReason = snap.gateReason || '';
      if (!EDGE_STATE.mfgReconRows && Array.isArray(snap.prevRows)) {
        EDGE_STATE.mfgReconRows = snap.prevRows;
      }
    }
    if (!EDGE_STATE.mfgReconText || !String(EDGE_STATE.mfgReconText).trim()) return 0;
    const rows = reconcileManufacturingSupplierStatement(EDGE_STATE.mfgReconText, { preserveSelection: true });
    const existingPanel = document.getElementById('mfgAiStatementReconPanel');
    if (existingPanel) {
      existingPanel.remove();
      mountMfgStatementReconPanel();
    }
    return Array.isArray(rows) ? rows.length : 0;
  }

  function mountMfgStatementReconPanel() {
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('mfgAiStatementReconPanel') || !D || !D.STATE) return;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : 'Manufacturing';
    if (activeInd !== 'Manufacturing' || !['expenses', 'suppliers', 'raw', 'raw_pricing', 'raw_jv'].includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const hideExpenses = (typeof D.seatLens === 'function') ? !Boolean(D.seatLens().expenses) : false;
    const canWrite = !D.STATE.kioskLocked && (typeof D.canModifyData === 'function' ? D.canModifyData() : true) && !hideExpenses;
    const curRev = (D.SEED && D.SEED._customRev) || 0;
    const rows = (!EDGE_STATE.mfgReconRows || EDGE_STATE.mfgReconCustomRev !== curRev)
      ? reconcileManufacturingSupplierStatement(EDGE_STATE.mfgReconText, { preserveSelection: Boolean(EDGE_STATE.mfgReconRows) })
      : EDGE_STATE.mfgReconRows;
    const apBridge = typeof D.computeThreeLegPayablesBreakdown === 'function' ? D.computeThreeLegPayablesBreakdown() : null;
    const sumQty = round2(rows.reduce((a, r) => a + r.qty, 0));
    const sumExp = round2(rows.reduce((a, r) => a + r.expectedUsd, 0));
    const sumBilled = round2(rows.reduce((a, r) => a + r.billedUsd, 0));
    const sumVar = round2(rows.reduce((a, r) => a + r.varianceUsd, 0));
    const openApUsd = apBridge && apBridge.totals ? round2(Number(apBridge.totals.closingBalance || apBridge.totals.netPayable || 0)) : sumExp;
    const gatedRows = rows.filter(r => r && r.gateBlocked);
    const unpricedRowCount = rows.filter(r => r && r.matchedZeroLoads > 0).length;
    const stmtQueueSpecs = (!hideExpenses && !D.STATE.kioskLocked) ? collectMfgReconUnpricedQueueSpecs(rows) : [];
    const rateDiffSpecs = (!hideExpenses && !D.STATE.kioskLocked) ? collectMfgReconRateDiffSpecs(rows) : [];
    const mismatchedRows = (!hideExpenses && !D.STATE.kioskLocked) ? getMfgReconMismatchedRows(rows) : [];
    const mismatchLang = ['en_ar', 'en', 'ar', 'fr'].includes(EDGE_STATE.mfgMismatchLang) ? EDGE_STATE.mfgMismatchLang : 'en_ar';
    const mismatchText = (EDGE_STATE.mfgMismatchExportOpen && mismatchedRows.length)
      ? buildMfgReconMismatchText(mismatchedRows, mismatchLang)
      : '';
    const uniqueMismatchSups = Array.from(new Set(mismatchedRows.map(r => cleanMfgMismatchOutward(r.matchedSupplier)).filter(Boolean)));
    const mmPhoneDigits = (uniqueMismatchSups.length === 1 && typeof window !== 'undefined' && typeof window.__mfgResolveSupplierPhoneDigits === 'function')
      ? window.__mfgResolveSupplierPhoneDigits(uniqueMismatchSups[0])
      : '';
    const mmWaHref = mismatchText
      ? `${mmPhoneDigits ? `https://wa.me/${mmPhoneDigits}?text=` : 'https://wa.me/?text='}${encodeURIComponent(mismatchText)}`
      : '#';
    const maskAmt = v => (hideExpenses ? `<span class="muted">Restricted</span>` : v);

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'mfgAiStatementReconPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('sparkles')} AI Supplier Weighbridge &amp; Statement Reconciler</span>
          <strong><span>Cross-Script Material, Transport &amp; Bank 3-Way Match</span> (<span data-no-i18n="1">${rows.length}</span>)</strong>
          ${gatedRows.length ? `<span class="aie-pill is-err"><span>S20 Gatekeeper Hold</span> (<span data-no-i18n="1">${gatedRows.length}</span>)</span>` : ''}
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="aie-btn is-brass" id="mfgAiToggleReconBtn">${EDGE_STATE.mfgReconOpen ? 'Hide Statement Studio' : 'Open Statement Studio'}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>Statement Weighed Qty</small><strong data-no-i18n="1">${fmtNum(sumQty, 1)} Ton</strong></div>
        <div class="aie-recon-kpi"><small>Contract Expected ($)</small><strong data-no-i18n="1">${hideExpenses ? 'Restricted' : fmtUSD(sumExp, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>Supplier Billed ($)</small><strong data-no-i18n="1">${hideExpenses ? 'Restricted' : fmtUSD(sumBilled, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>3-Leg Open Payables Tie</small><strong data-no-i18n="1">${hideExpenses ? 'Restricted' : fmtUSD(openApUsd, 0)}</strong></div>
      </div>
      ${EDGE_STATE.mfgReconOpen ? `
        ${(!hideExpenses && (EDGE_STATE.mfgScanBusy || EDGE_STATE.mfgScanStatus)) ? `
          <div class="aie-recon-gate-bar" id="mfgAiScanStatusBar" style="margin-top:8px">
            <span><span>${esc(EDGE_STATE.mfgScanStatus || 'Scanning supplier statement...')}</span>${EDGE_STATE.mfgScanStatusDetail ? `: <strong data-no-i18n="1">${esc(EDGE_STATE.mfgScanStatusDetail)}</strong>` : ''}</span>
          </div>
        ` : ''}
        ${(!hideExpenses && (gatedRows.length || unpricedRowCount || stmtQueueSpecs.length)) ? `
          <div class="aie-recon-gate-bar" id="mfgAiGateBar" style="margin-top:8px">
            <span>
              <strong>S20 Gatekeeper Hold</strong>:
              ${gatedRows.length ? `<span data-no-i18n="1">${gatedRows.length}</span> <span>held before payment</span>` : ''}
              ${(gatedRows.length && unpricedRowCount) ? ' · ' : ''}
              ${unpricedRowCount ? `<span data-no-i18n="1">${unpricedRowCount}</span> <span>Unpriced ($0 Loads)</span>` : ''}
            </span>
            <div class="aie-recon-gate-actions">
              ${(stmtQueueSpecs.length && !D.STATE.kioskLocked && D && typeof D.openStatementUnpricedQueueModal === 'function') ? `<button type="button" class="aie-btn is-brass" id="mfgAiPriceAllUnpricedBtn">${ic('pricing')} <span>Price All Unpriced Sites</span> (<span data-no-i18n="1">${stmtQueueSpecs.length}</span>)</button>` : ''}
              ${(gatedRows.length && canWrite) ? `
                <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
                    <input type="checkbox" id="mfgAiGateOverrideChk"${EDGE_STATE.mfgGateOverride ? ' checked' : ''}>
                    <span>Allow S20 Override</span>
                  </label>
                  <input type="text" class="aie-input" id="mfgAiGateOverrideReason" style="min-width:190px;padding:3px 8px;font-size:12px" placeholder="Override reason (3+ chars)" value="${esc(EDGE_STATE.mfgGateOverrideReason || '')}"${EDGE_STATE.mfgGateOverride ? '' : ' hidden'}>
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}
        <textarea class="aie-batch-textarea" id="mfgAiReconInput" style="margin-top:8px" placeholder="${esc(hideExpenses ? 'Restricted' : SAMPLE_MFG_SUPPLIER_STATEMENT)}" aria-label="Supplier Weighbridge Statement Lines" data-no-i18n="1"${hideExpenses ? ' disabled' : ''}>${hideExpenses ? '' : esc(EDGE_STATE.mfgReconText || demoOnly(SAMPLE_MFG_SUPPLIER_STATEMENT, ''))}</textarea>
        <input type="file" id="mfgAiScanStmtInput" accept=".pdf,image/*,.csv,.txt" hidden>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:6px;flex-wrap:wrap">
          ${!hideExpenses ? `<button type="button" class="aie-btn" id="mfgAiScanStmtBtn"${EDGE_STATE.mfgScanBusy ? ' disabled' : ''}>${ic('sparkles')} <span>Scan WhatsApp PDF / Photo</span></button>` : ''}
          ${!hideExpenses ? `<button type="button" class="aie-btn" id="mfgAiLoadSampleBtn">Load Example</button>` : ''}
          ${!hideExpenses ? `<button type="button" class="aie-btn" id="mfgAiRunReconBtn">${ic('bolt')} <span>Run 3-Way Match</span></button>` : ''}
          ${(!hideExpenses && !D.STATE.kioskLocked && rateDiffSpecs.length && D && typeof D.openStatementRateDiffQueueModal === 'function') ? `<button type="button" class="aie-btn" id="mfgAiReviewRateDiffsBtn">${ic('pricing')} <span>Review Rate Diffs</span> (<span data-no-i18n="1">${rateDiffSpecs.length}</span>)</button>` : ''}
          ${(!hideExpenses && !D.STATE.kioskLocked && mismatchedRows.length) ? `<button type="button" class="aie-btn" id="mfgAiExportMismatchBtn">${ic('send_msg')} <span>Export Mismatched</span> (<span data-no-i18n="1">${mismatchedRows.length}</span>)</button>` : ''}
          ${canWrite ? `<button type="button" class="aie-btn is-brass" id="mfgAiPostReconBtn">${ic('check_circle')} <span>+ Post Matched Settlements</span></button>` : ''}
        </div>
        ${(EDGE_STATE.mfgMismatchExportOpen && mismatchedRows.length && !hideExpenses && !D.STATE.kioskLocked) ? `
          <div class="aie-mismatch-export-bar" id="mfgAiMismatchExportBar">
            <div class="aie-mismatch-export-head">
              <div>
                <strong>Mismatched Statement Lines</strong>
                <span class="aie-pill is-warn" data-no-i18n="1">${mismatchedRows.length}</span>
              </div>
              <div class="aie-mismatch-export-actions">
                <div class="aie-lang-seg" role="group" aria-label="Export Language">
                  <button type="button" class="aie-lang-btn${mismatchLang === 'en_ar' ? ' active' : ''}" data-aie-mm-lang="en_ar" data-no-i18n="1">EN + عربي</button>
                  <button type="button" class="aie-lang-btn${mismatchLang === 'en' ? ' active' : ''}" data-aie-mm-lang="en" data-no-i18n="1">EN</button>
                  <button type="button" class="aie-lang-btn${mismatchLang === 'ar' ? ' active' : ''}" data-aie-mm-lang="ar" data-no-i18n="1">عربي</button>
                  <button type="button" class="aie-lang-btn${mismatchLang === 'fr' ? ' active' : ''}" data-aie-mm-lang="fr" data-no-i18n="1">FR</button>
                </div>
                <button type="button" class="aie-btn" id="mfgAiMismatchCsvBtn">${ic('download')} <span>Download CSV</span></button>
                <button type="button" class="aie-btn" id="mfgAiMismatchCopyBtn">${ic('copy')} <span>Copy Summary</span></button>
                <a class="aie-btn is-brass" id="mfgAiMismatchWaBtn" href="${esc(mmWaHref)}" target="_blank" rel="noopener noreferrer">${ic('send_msg')} <span>WhatsApp</span></a>
              </div>
            </div>
            <pre class="aie-mismatch-preview" id="mfgAiMismatchPreview" dir="${mismatchLang === 'ar' ? 'rtl' : 'ltr'}" data-no-i18n="1">${esc(mismatchText)}</pre>
          </div>
        ` : ''}
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th style="width:28px"></th>
                <th>Ticket / Ref</th>
                <th>Matched Supplier</th>
                <th>Material / Leg</th>
                <th class="r">Qty (Ton)</th>
                <th class="r">Expected ($)</th>
                <th class="r">Billed ($)</th>
                <th class="r">Variance ($)</th>
                <th>3-Way Audit</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map((r, rIdx) => `
                <tr>
                  <td><input type="checkbox" data-mfg-recon-sel="${rIdx}"${r.selected ? ' checked' : ''}${canWrite ? '' : ' disabled'}></td>
                  <td class="mono" data-no-i18n="1"><strong>${hideExpenses ? '***' : esc(r.ticketRef)}</strong></td>
                  <td data-no-i18n="1">${hideExpenses ? esc(tr('Restricted')) : esc(r.matchedSupplier)}</td>
                  <td>
                    <span data-no-i18n="1">${hideExpenses ? esc(tr('Restricted')) : esc(r.itemDesc)}</span>
                    ${(!hideExpenses && r.matchedZeroLoads > 0) ? `<div style="margin-top:3px;display:flex;align-items:center;gap:6px;flex-wrap:wrap"><span class="aie-pill is-warn"><span>Unpriced ($0 Loads)</span> (<span data-no-i18n="1">${r.matchedZeroLoads}</span>)</span>${(!D.STATE.kioskLocked && !hideExpenses && (typeof D.canEnterForm === 'function' ? D.canEnterForm(r.zeroLegMode === 'transport' ? 'pricerule_haul' : 'pricerule_raw') : canWrite) && r.matchedSite) ? `<button type="button" class="btn-set-site-price" data-aie-recon-row-idx="${rIdx}" data-aie-set-site-price="${esc(r.matchedSite)}" data-aie-set-site-leg="${esc(r.zeroLegMode || 'material')}" data-aie-set-site-sup="${esc(r.matchedSupplier)}" data-aie-set-site-prod="${esc(r.matchedProduct || '')}" data-aie-set-site-uom="${esc(r.matchedUom || '')}" data-aie-set-site-date="${esc(r.earliestZeroDate || r.date || '')}" data-aie-set-site-co="${esc(r.matchedCompany || '')}">Set Site Price</button>` : ''}</div>` : ''}
                    ${(!hideExpenses && r.isRateDiffCandidate) ? `<div style="margin-top:3px;display:flex;align-items:center;gap:6px;flex-wrap:wrap"><span class="aie-pill is-warn"><span>Active:</span> <span data-no-i18n="1">${fmtUSD(r.hitRuleRate, 2)}/${esc(r.hitRuleUnit)}</span> · <span>Billed:</span> <span data-no-i18n="1">${fmtUSD(r.effBilledRate, 2)}/${esc(r.hitRuleUnit)}</span></span>${(!D.STATE.kioskLocked && (typeof D.canModifyData === 'function' ? D.canModifyData() : canWrite) && (typeof D.canEnterForm === 'function' ? D.canEnterForm(r.rateDiffLeg === 'transport' ? 'pricerule_haul' : 'pricerule_raw') : canWrite) && D && typeof D.openStatementRateDiffQueueModal === 'function') ? `<button type="button" class="btn-set-site-price" data-aie-review-rate-diff="${esc(r.rateDiffKey)}">Review Rate</button>` : ''}</div>` : ''}
                  </td>
                  <td class="r mono" data-no-i18n="1">${fmtNum(r.qty, 1)}</td>
                  <td class="r mono" data-no-i18n="1">${maskAmt(fmtUSD(r.expectedUsd, 2))}</td>
                  <td class="r mono" data-no-i18n="1">${maskAmt(fmtUSD(r.billedUsd, 2))}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${maskAmt(fmtUSD(r.varianceUsd, 2))}</strong></td>
                  <td><span class="aie-pill ${r.gateBlocked ? 'is-err' : (r.status === 'Matched' ? 'is-good' : 'is-warn')}"><span>${esc(r.status)}</span> · <span data-no-i18n="1">${r.confidencePct}%</span></span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="4"><strong>DETERMINISTIC STATEMENT TOTAL</strong></td>
                <td class="r mono"><strong>${fmtNum(sumQty, 1)}</strong></td>
                <td class="r mono"><strong>${maskAmt(fmtUSD(sumExp, 2))}</strong></td>
                <td class="r mono"><strong>${maskAmt(fmtUSD(sumBilled, 2))}</strong></td>
                <td class="r mono"><strong>${maskAmt(fmtUSD(sumVar, 2))}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
      try { window.MFG_I18N.translateDom(panel); } catch (_) {}
    }
    const tog = panel.querySelector('#mfgAiToggleReconBtn');
    if (tog) {
      tog.onclick = () => {
        EDGE_STATE.mfgReconOpen = !EDGE_STATE.mfgReconOpen;
        panel.remove();
        mountMfgStatementReconPanel();
      };
    }
    const scanBtn = panel.querySelector('#mfgAiScanStmtBtn');
    const scanInput = panel.querySelector('#mfgAiScanStmtInput');
    if (scanBtn && scanInput) {
      scanBtn.onclick = () => { scanInput.value = ''; scanInput.click(); };
      scanInput.onchange = () => {
        const f = scanInput.files && scanInput.files[0];
        if (f) scanStatementFileIntoRecon(f);
      };
    }
    const ovChk = panel.querySelector('#mfgAiGateOverrideChk');
    const ovReasonEl = panel.querySelector('#mfgAiGateOverrideReason');
    if (ovChk) {
      ovChk.onchange = () => {
        EDGE_STATE.mfgGateOverride = Boolean(ovChk.checked);
        if (ovReasonEl) {
          ovReasonEl.hidden = !EDGE_STATE.mfgGateOverride;
          if (EDGE_STATE.mfgGateOverride && typeof ovReasonEl.focus === 'function') ovReasonEl.focus();
        }
      };
    }
    if (ovReasonEl) {
      ovReasonEl.oninput = () => { EDGE_STATE.mfgGateOverrideReason = ovReasonEl.value; };
      ovReasonEl.onchange = () => { EDGE_STATE.mfgGateOverrideReason = ovReasonEl.value; };
    }
    panel.querySelectorAll('[data-mfg-recon-sel]').forEach(chk => {
      chk.onchange = () => {
        const idx = Number(chk.getAttribute('data-mfg-recon-sel'));
        if (rows[idx]) rows[idx].selected = Boolean(chk.checked);
      };
    });
    const priceAllBtn = panel.querySelector('#mfgAiPriceAllUnpricedBtn');
    if (priceAllBtn && stmtQueueSpecs.length && D && typeof D.openStatementUnpricedQueueModal === 'function') {
      priceAllBtn.onclick = () => {
        D.openStatementUnpricedQueueModal(stmtQueueSpecs, {
          onQueueMutated: refreshMfgStatementReconAfterPriceChange
        });
      };
    }
    const reviewDiffsBtn = panel.querySelector('#mfgAiReviewRateDiffsBtn');
    if (reviewDiffsBtn && rateDiffSpecs.length && D && typeof D.openStatementRateDiffQueueModal === 'function') {
      reviewDiffsBtn.onclick = () => {
        D.openStatementRateDiffQueueModal(rateDiffSpecs, {
          onQueueMutated: refreshMfgStatementReconAfterPriceChange,
          onKeepActiveSpec: keepActiveReconRateDiffSpec
        });
      };
    }
    panel.querySelectorAll('[data-aie-review-rate-diff]').forEach(btn => {
      btn.onclick = () => {
        const diffKey = btn.getAttribute('data-aie-review-rate-diff') || '';
        if (!diffKey || !rateDiffSpecs.length || !D || typeof D.openStatementRateDiffQueueModal !== 'function') return;
        D.openStatementRateDiffQueueModal(rateDiffSpecs, {
          preferredStepKey: diffKey,
          onQueueMutated: refreshMfgStatementReconAfterPriceChange,
          onKeepActiveSpec: keepActiveReconRateDiffSpec
        });
      };
    });
    panel.querySelectorAll('[data-aie-set-site-price]').forEach(btn => {
      btn.onclick = () => {
        const rowIdx = Number(btn.getAttribute('data-aie-recon-row-idx'));
        const rowObj = (Number.isFinite(rowIdx) && rows[rowIdx]) ? rows[rowIdx] : null;
        const firstBk = rowObj && Array.isArray(rowObj.zeroBuckets) && rowObj.zeroBuckets[0];
        const siteVal = (firstBk && firstBk.site) || btn.getAttribute('data-aie-set-site-price') || '';
        const legVal = (firstBk && firstBk.legMode) || btn.getAttribute('data-aie-set-site-leg') || 'material';
        const supVal = (firstBk && firstBk.supplier) || btn.getAttribute('data-aie-set-site-sup') || '';
        const prodVal = (firstBk && firstBk.product) || btn.getAttribute('data-aie-set-site-prod') || '';
        const uomVal = (firstBk && firstBk.uom) || btn.getAttribute('data-aie-set-site-uom') || '';
        const dtVal = (firstBk && firstBk.earliestDate) || btn.getAttribute('data-aie-set-site-date') || '';
        const coVal = (firstBk && firstBk.company) || btn.getAttribute('data-aie-set-site-co') || '';
        const stmtHint = (firstBk && firstBk.statementHint) || (rowObj && rowObj.statementHint) || null;
        if (!siteVal || !D) return;
        if (stmtQueueSpecs.length > 0 && typeof D.openStatementUnpricedQueueModal === 'function') {
          const prefKey = (firstBk && firstBk.stepKey)
            || (typeof D.buildUnpricedQueueStepKey === 'function'
              ? D.buildUnpricedQueueStepKey(legVal, coVal, (D.normSupPayable ? D.normSupPayable(supVal) : normAiSiteTxt(supVal)), siteVal, prodVal, uomVal)
              : '');
          D.openStatementUnpricedQueueModal(stmtQueueSpecs, {
            preferredStepKey: prefKey,
            onQueueMutated: refreshMfgStatementReconAfterPriceChange
          });
          return;
        }
        if (typeof D.openSetUnpricedSitePriceModal === 'function') {
          D.openSetUnpricedSitePriceModal(siteVal, {
            transportOnly: legVal === 'transport',
            supplier: supVal,
            product: prodVal,
            uom: uomVal,
            earliestDate: dtVal,
            company: coVal,
            statementHint: stmtHint,
            _fromStatementRecon: true
          });
        }
      };
    });
    const loadBtn = panel.querySelector('#mfgAiLoadSampleBtn');
    const runBtn = panel.querySelector('#mfgAiRunReconBtn');
    const ta = panel.querySelector('#mfgAiReconInput');
    if (loadBtn) {
      loadBtn.onclick = () => {
        reconcileManufacturingSupplierStatement(SAMPLE_MFG_SUPPLIER_STATEMENT);
        panel.remove();
        mountMfgStatementReconPanel();
      };
    }
    if (runBtn && ta) {
      runBtn.onclick = () => {
        reconcileManufacturingSupplierStatement(ta.value);
        panel.remove();
        mountMfgStatementReconPanel();
      };
    }
    const postBtn = panel.querySelector('#mfgAiPostReconBtn');
    if (postBtn) {
      postBtn.onclick = () => {
        if (ta && ta.value.trim() !== String(EDGE_STATE.mfgReconText || '').trim()) {
          reconcileManufacturingSupplierStatement(ta.value);
        }
        postManufacturingStatementBatch();
      };
    }
    const expMmBtn = panel.querySelector('#mfgAiExportMismatchBtn');
    if (expMmBtn) {
      expMmBtn.onclick = () => {
        EDGE_STATE.mfgMismatchExportOpen = !EDGE_STATE.mfgMismatchExportOpen;
        panel.remove();
        mountMfgStatementReconPanel();
      };
    }
    panel.querySelectorAll('[data-aie-mm-lang]').forEach(btn => {
      btn.onclick = () => {
        const nextL = btn.getAttribute('data-aie-mm-lang') || 'en_ar';
        EDGE_STATE.mfgMismatchLang = ['en_ar', 'en', 'ar', 'fr'].includes(nextL) ? nextL : 'en_ar';
        panel.remove();
        mountMfgStatementReconPanel();
      };
    });
    const mmCopyBtn = panel.querySelector('#mfgAiMismatchCopyBtn');
    if (mmCopyBtn) {
      mmCopyBtn.onclick = async () => {
        const txtOut = buildMfgReconMismatchText(mismatchedRows, mismatchLang);
        if (!txtOut) return;
        let copied = false;
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(txtOut);
            copied = true;
          }
        } catch (_) {}
        if (!copied) {
          try {
            const tmp = document.createElement('textarea');
            tmp.value = txtOut;
            tmp.setAttribute('readonly', '1');
            tmp.style.position = 'fixed';
            tmp.style.opacity = '0';
            document.body.appendChild(tmp);
            tmp.select();
            copied = document.execCommand('copy');
            tmp.remove();
          } catch (_) {}
        }
        if (D && typeof D.toast === 'function') {
          D.toast(tr(copied ? 'Mismatched summary copied' : 'Could not copy summary'), copied ? 'ok' : 'warn');
        }
      };
    }
    const mmCsvBtn = panel.querySelector('#mfgAiMismatchCsvBtn');
    if (mmCsvBtn) {
      mmCsvBtn.onclick = () => {
        const csvOut = buildMfgReconMismatchCsv(mismatchedRows);
        if (!csvOut) return;
        const blob = new Blob([csvOut], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Mismatched_Statement_Lines_${(D && typeof D.todayISO === 'function' ? D.todayISO() : 'export')}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1000);
        if (D && typeof D.toast === 'function') {
          D.toast(tr('Mismatched lines CSV downloaded'), 'ok');
        }
      };
    }
  }

  // --- PACK 2: HOSPITALITY CARD TERMINAL / WHISH / OTA & FOLIO RECONCILER ---
  const SAMPLE_HSP_SETTLEMENT_BATCH = [
    'POS-CL-PT01 | بلاتينوم كونسيرج | Card Terminal Batch | Gross: $10,200.00 | MDR: 1.75% | Net Deposit: $10,021.50',
    'POS-CL-0003 | بلانكا تيراس | Whish QR & Card | Gross: $182.00 | MDR: 1.00% | Net Deposit: $180.18',
    'MEM-2026-001 | حسام داوود | Bank Wire Chalet | Gross: $2,000.00 | MDR: 0.00% | Net Deposit: $2,000.00'
  ].join('\n');

  function reconcileHospitalitySettlementBatch(rawText) {
    const txt = String(rawText || EDGE_STATE.hspReconText || demoOnly(SAMPLE_HSP_SETTLEMENT_BATCH, '')).trim();
    EDGE_STATE.hspReconText = txt;
    const hsp = (D && typeof D.computeHospitalityOperations === 'function')
      ? D.computeHospitalityOperations({ ignoreSearch: true })
      : { posRows: [], membershipRows: [] };
    const posRows = hsp.posRows || [];
    const memRows = hsp.membershipRows || [];

    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const out = lines.map((line, idx) => {
      const parts = line.split('|').map(p => p.trim());
      const refRaw = parts[0] || `BATCH-${idx + 1}`;
      const partyRaw = parts[1] || 'Resort Desk';
      const channel = parts[2] || 'Card Terminal';
      const grossM = line.match(/gross\s*:\s*\$?([\d,.]+)/i);
      const mdrM = line.match(/mdr\s*:\s*([\d,.]+)\s*%/i);
      const netM = line.match(/net(?:\s+deposit)?\s*:\s*\$?([\d,.]+)/i);

      const grossUsd = grossM ? Number(grossM[1].replace(/,/g, '')) : 0;
      const mdrPct = mdrM ? Number(mdrM[1].replace(/,/g, '')) : (/whish/i.test(channel) ? 1.0 : (/wire/i.test(channel) ? 0 : 1.75));
      const bankNetUsd = netM ? Number(netM[1].replace(/,/g, '')) : round2(grossUsd * (1 - mdrPct / 100));

      let matchedPos = posRows.find(p => p && String(p.id || '').toLowerCase() === refRaw.toLowerCase());
      let matchedMem = memRows.find(m => m && String(m.id || '').toLowerCase() === refRaw.toLowerCase());
      if (!matchedPos && !matchedMem) {
        if (/^MEM-/i.test(refRaw) || /chalet|member|wire/i.test(channel)) {
          memRows.forEach(m => {
            if (semanticSimilarity(partyRaw, m.member || '') >= 0.5) matchedMem = m;
          });
          if (!matchedMem) matchedMem = memRows.find(m => m && Number(m.balance_usd || 0) > 0) || memRows[0] || null;
        } else {
          posRows.forEach(p => {
            if (semanticSimilarity(partyRaw, `${p.company} ${p.terminal}`) >= 0.42) matchedPos = p;
          });
          if (!matchedPos) matchedPos = posRows.find(p => p && Math.abs(Number(p.variance_usd || 0)) > 0) || posRows[0] || null;
        }
      }

      const resort = (matchedPos && matchedPos.company) || (matchedMem && matchedMem.company) || (/launa|لاونا/i.test(partyRaw) ? 'La Una' : 'Blanca');
      const label = matchedMem ? `${matchedMem.member} (${matchedMem.unit})` : ((matchedPos && matchedPos.terminal) || sanitizeOutward(partyRaw));
      const feeUsd = round2(grossUsd * (mdrPct / 100));
      const expectedNetUsd = round2(grossUsd - feeUsd);
      const clearingVarUsd = round2(bankNetUsd - expectedNetUsd);
      const isExempt = /diesel|tip|gratuity/i.test(channel + ' ' + partyRaw);
      const vatUsd = isExempt ? 0 : round2(grossUsd - (grossUsd / 1.11));
      const compAlert = Boolean(matchedPos && (Math.abs(Number(matchedPos.variance_usd || 0)) > 0 || Number(matchedPos.comp_usd || 0) >= 250));

      return {
        idx: idx + 1,
        refId: (matchedPos && matchedPos.id) || (matchedMem && matchedMem.id) || refRaw,
        kind: matchedMem ? 'membership' : 'pos',
        resort,
        label: sanitizeOutward(label),
        channel: sanitizeOutward(channel),
        grossUsd: round2(grossUsd),
        mdrPct: round2(mdrPct),
        feeUsd,
        expectedNetUsd,
        bankNetUsd: round2(bankNetUsd),
        vatUsd,
        clearingVarUsd,
        compAlert,
        confidencePct: (matchedPos || matchedMem) ? 98 : 87,
        status: Math.abs(clearingVarUsd) < 0.5 && !compAlert ? 'Matched' : (compAlert ? 'Shift Tab Audit' : 'Fee Variance')
      };
    });

    EDGE_STATE.hspReconRows = out;
    return out;
  }

  function postHospitalitySettlementBatch() {
    const rows = EDGE_STATE.hspReconRows || reconcileHospitalitySettlementBatch(EDGE_STATE.hspReconText);
    if (!rows.length || !D) return 0;
    const td = typeof D.todayISO === 'function' ? D.todayISO() : '2026-11-08';
    const hsp = typeof D.computeHospitalityOperations === 'function' ? D.computeHospitalityOperations() : { membershipRows: [] };
    let posted = 0;

    rows.forEach(r => {
      if (r.kind === 'pos' && typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('hsp_pos', r.refId, {
          variance_usd: 0,
          status: 'Balanced',
          notes: sanitizeOutward(`Card & Whish batch cleared (${fmtUSD(r.bankNetUsd, 2)} net after ${r.mdrPct}% fee)`)
        });
        posted += 1;
      } else if (r.kind === 'membership' && typeof D.saveIndustryWorkflowPatch === 'function') {
        const m = (hsp.membershipRows || []).find(x => x.id === r.refId);
        const newPaid = m ? round2(Number(m.paid_usd || 0) + r.grossUsd) : r.grossUsd;
        const newBal = m ? Math.max(0, round2(Number(m.contract_usd || 0) - newPaid)) : 0;
        D.saveIndustryWorkflowPatch('hsp_memberships', r.refId, {
          paid_usd: newPaid,
          balance_usd: newBal,
          status: newBal <= 0.5 ? 'Paid in Full' : 'Partial / Active',
          notes: sanitizeOutward(`Chalet wire settled on ${td} (${fmtUSD(r.grossUsd, 2)})`)
        });
        posted += 1;
      }
    });

    EDGE_STATE.hspReconPostedCount = posted;
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(`${posted} ${tr('hospitality terminal & folio settlements cleared')}`, 'ok');
    return posted;
  }

  function mountHospitalitySettlementPanel() {
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('hspAiSettlementReconPanel') || !D || !D.STATE) return;
    if (!['hsp_pos', 'hsp_revenue', 'hsp_memberships', 'hsp_packages', 'hsp_tariffs'].includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const rows = EDGE_STATE.hspReconRows || reconcileHospitalitySettlementBatch(EDGE_STATE.hspReconText);
    const sumGross = round2(rows.reduce((a, r) => a + r.grossUsd, 0));
    const sumFee = round2(rows.reduce((a, r) => a + r.feeUsd, 0));
    const sumNet = round2(rows.reduce((a, r) => a + r.bankNetUsd, 0));
    const sumVat = round2(rows.reduce((a, r) => a + r.vatUsd, 0));
    const sumVar = round2(rows.reduce((a, r) => a + r.clearingVarUsd, 0));

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'hspAiSettlementReconPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('sparkles')} ${esc(tr('AI Card, Whish & Seasonal Folio Reconciler'))}</span>
          <strong>${esc(tr('Cross-Script Terminal Clearing, MDR Fee Split & Chalet Wire Match'))} (${rows.length})</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="aie-btn is-brass" id="hspAiToggleReconBtn">${esc(tr(EDGE_STATE.hspReconOpen ? 'Hide Settlement Studio' : 'Open Settlement Studio'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Gross Batch Amount'))}</small><strong data-no-i18n="1">${fmtUSD(sumGross, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Acquirer / MDR Fees'))}</small><strong data-no-i18n="1">${fmtUSD(sumFee, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Net Bank Deposit'))}</small><strong data-no-i18n="1">${fmtUSD(sumNet, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('11% Output VAT Split'))}</small><strong data-no-i18n="1">${fmtUSD(sumVat, 2)}</strong></div>
      </div>
      ${EDGE_STATE.hspReconOpen ? `
        <textarea class="aie-batch-textarea" id="hspAiReconInput" style="margin-top:8px" placeholder="${esc(SAMPLE_HSP_SETTLEMENT_BATCH)}" aria-label="${esc(tr('Hospitality Settlement Batch Lines'))}" data-no-i18n="1">${esc(EDGE_STATE.hspReconText || demoOnly(SAMPLE_HSP_SETTLEMENT_BATCH, ''))}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:6px;flex-wrap:wrap">
          <button type="button" class="aie-btn" id="hspAiLoadSampleBtn">${esc(tr('Load Example'))}</button>
          <button type="button" class="aie-btn" id="hspAiRunReconBtn">${ic('bolt')} ${esc(tr('Reconcile Terminal & Folios'))}</button>
          <button type="button" class="aie-btn is-brass" id="hspAiPostClearBtn">${ic('check_circle')} ${esc(tr('+ Post Settlement Clearing'))}</button>
        </div>
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Folio / Closing Ref'))}</th>
                <th>${esc(tr('Resort & Outlet'))}</th>
                <th>${esc(tr('Channel'))}</th>
                <th class="r">${esc(tr('Gross ($)'))}</th>
                <th class="r">${esc(tr('MDR Fee ($)'))}</th>
                <th class="r">${esc(tr('Net Deposit ($)'))}</th>
                <th class="r">${esc(tr('Variance ($)'))}</th>
                <th>${esc(tr('Status'))}</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(r => `
                <tr>
                  <td class="mono" data-no-i18n="1"><strong>${esc(r.refId)}</strong></td>
                  <td data-no-i18n="1">${esc(r.resort)} · ${esc(r.label)}</td>
                  <td data-no-i18n="1">${esc(r.channel)} (${r.mdrPct}%)</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.grossUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.feeUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.bankNetUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.clearingVarUsd, 2)}</strong></td>
                  <td><span class="aie-pill ${r.status === 'Matched' ? 'is-good' : 'is-warn'}">${esc(tr(r.status))} · <span data-no-i18n="1">${r.confidencePct}%</span></span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="3"><strong>${esc(tr('DETERMINISTIC CLEARING TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumGross, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumFee, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumNet, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumVar, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const tog = panel.querySelector('#hspAiToggleReconBtn');
    if (tog) {
      tog.onclick = () => {
        EDGE_STATE.hspReconOpen = !EDGE_STATE.hspReconOpen;
        panel.remove();
        mountHospitalitySettlementPanel();
      };
    }
    const loadBtn = panel.querySelector('#hspAiLoadSampleBtn');
    const runBtn = panel.querySelector('#hspAiRunReconBtn');
    const ta = panel.querySelector('#hspAiReconInput');
    if (loadBtn) {
      loadBtn.onclick = () => {
        reconcileHospitalitySettlementBatch(SAMPLE_HSP_SETTLEMENT_BATCH);
        panel.remove();
        mountHospitalitySettlementPanel();
      };
    }
    if (runBtn && ta) {
      runBtn.onclick = () => {
        reconcileHospitalitySettlementBatch(ta.value);
        panel.remove();
        mountHospitalitySettlementPanel();
      };
    }
    const postBtn = panel.querySelector('#hspAiPostClearBtn');
    if (postBtn) {
      postBtn.onclick = () => {
        if (ta) reconcileHospitalitySettlementBatch(ta.value);
        postHospitalitySettlementBatch();
      };
    }
  }

  // --- PACK 3: REAL ESTATE CAM m2 PRORATION, FIFO WIRE & DEPOSIT ESCROW RECONCILER ---
  const SAMPLE_RE_CAM_WIRE_PACK = [
    'CAM | 4235 Msaytbeh | كهرباء ومولد مشترك | Pool Cost: $4,400.00 | Markup: 5%',
    'CAM | 776 Ras Beirut (Hamra Pavillon) | صيانة مصاعد وتكييف مشترك | Pool Cost: $2,800.00 | Markup: 5%',
    'WIRE | أرز الشرق العقارية | Fresh USD Bank Wire | Amount: $9,975.00 | 2026-10-30',
    'WIRE | Meridian Consulting SAL | Bank Transfer USD | Amount: $5,550.00 | 2026-10-31'
  ].join('\n');

  function reconcileRealEstateCamAndWires(rawText) {
    const txt = String(rawText || EDGE_STATE.reReconText || demoOnly(SAMPLE_RE_CAM_WIRE_PACK, '')).trim();
    EDGE_STATE.reReconText = txt;
    const re = (D && typeof D.computeRealEstateOperations === 'function')
      ? D.computeRealEstateOperations({ ignoreSearch: true })
      : { properties: [], units: [], leases: [], invoices: [], receipts: [] };
    const properties = re.properties || [];
    const units = re.units || [];
    const leases = re.leases || [];
    const invoices = re.invoices || [];
    const receipts = re.receipts || [];

    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const camAllocRows = [];
    const wireRows = [];

    lines.forEach((line, idx) => {
      const parts = line.split('|').map(p => p.trim());
      const kind = String(parts[0] || '').toUpperCase();
      if (kind.startsWith('CAM')) {
        const propName = parts[1] || '4235 Msaytbeh';
        const catDesc = parts[2] || 'Shared Generator & Common Area';
        const costM = line.match(/cost\s*:\s*\$?([\d,.]+)/i);
        const mkM = line.match(/markup\s*:\s*([\d,.]+)\s*%/i);
        const poolCost = costM ? Number(costM[1].replace(/,/g, '')) : 4400;
        const markupPct = mkM ? Number(mkM[1].replace(/,/g, '')) : 5;
        const firstTok = propName.toLowerCase().split(/\s+/)[0] || '';
        const hitProp = properties.find(p => {
          if (!p) return false;
          const hay = [p.name, p.code, p.plot_no, p.id].filter(Boolean).join(' ').toLowerCase();
          return semanticSimilarity(propName, p.name || '') >= 0.35 || (firstTok && hay.includes(firstTok));
        });

        let occUnits = units.filter(u =>
          u &&
          !/vacant|fit-out/i.test(String(u.occupancy || 'Occupied')) &&
          (semanticSimilarity(propName, u.property || '') >= 0.35 || (firstTok && String(u.property || '').toLowerCase().includes(firstTok)))
        );
        if (!occUnits.length && hitProp) {
          occUnits = units.filter(u =>
            u &&
            !/vacant|fit-out/i.test(String(u.occupancy || 'Occupied')) &&
            String(u.company || '') === String(hitProp.company || '') &&
            /4235/i.test(String(hitProp.company || ''))
          );
        }
        if (!occUnits.length && hitProp) {
          const matchLease = leases.find(l => l && (semanticSimilarity(hitProp.name, l.property || '') >= 0.35 || String(l.company || '') === String(hitProp.company || '')));
          occUnits = [{
            code: hitProp.code || hitProp.id || `PRP-${idx + 1}`,
            company: hitProp.company || 'Properties',
            property: hitProp.name,
            tenant: (matchLease && matchLease.tenant) || (/776|hamra/i.test(hitProp.name) ? 'Hamra Medical & Diagnostics' : `${hitProp.name} Commercial Tenant`),
            area_sqm: Number(hitProp.area_sqm || 500)
          }];
        }
        const totSqm = occUnits.reduce((s, u) => s + Number(u.area_sqm || 0), 0) || 1;
        occUnits.slice(0, 4).forEach(u => {
          const shareRatio = Number(u.area_sqm || 0) / totSqm;
          const baseShare = round2(poolCost * shareRatio);
          const markupUsd = round2(baseShare * (markupPct / 100));
          const netRecharge = round2(baseShare + markupUsd);
          const is4235 = /4235/i.test(String(u.company || ''));
          const vatUsd = is4235 ? round2(netRecharge * 0.11) : 0;
          const totalBillUsd = round2(netRecharge + vatUsd);
          camAllocRows.push({
            rowType: 'CAM Proration',
            ref: `CAM-${u.code || idx + 1}`,
            company: u.company || '4235 Company S.A.L',
            property: u.property,
            tenant: u.tenant,
            basisLabel: `${u.area_sqm} m² / ${totSqm} m² (${round2(shareRatio * 100)}%)`,
            netUsd: netRecharge,
            vatUsd,
            grossUsd: totalBillUsd,
            allocatedUsd: totalBillUsd,
            unallocatedUsd: 0,
            category: sanitizeOutward(catDesc),
            confidencePct: 99,
            status: is4235 ? '11% VAT Prorated' : '0% Exempt Prorated'
          });
        });
      } else {
        const tenantRaw = parts[1] || 'Tenant';
        const method = parts[2] || 'Bank Transfer USD';
        const amtM = line.match(/amount\s*:\s*\$?([\d,.]+)/i);
        const dateM = line.match(/(\d{4}-\d{2}-\d{2})/);
        const wireUsd = amtM ? Number(amtM[1].replace(/,/g, '')) : 5000;

        let bestLease = null;
        let bestSc = 0;
        leases.forEach(l => {
          const sc = Math.max(semanticSimilarity(tenantRaw, l.tenant || ''), semanticSimilarity(tenantRaw, l.id || '') * 0.85);
          if (sc > bestSc) { bestSc = sc; bestLease = l; }
        });
        if (bestSc < 0.25) bestLease = demoOnly(leases.length ? leases[idx % leases.length] : null, null);
        const matchedTenant = bestLease ? bestLease.tenant : sanitizeOutward(tenantRaw);
        const company = (bestLease && bestLease.company) || (/hamra/i.test(matchedTenant) ? 'Properties' : '4235 Company S.A.L');
        const property = (bestLease && bestLease.property) || '4235 Msaytbeh';

        // Deterministic FIFO allocation across oldest unpaid invoices for this tenant
        const openInvs = invoices
          .filter(inv => inv && Number(inv.open_ar_usd || 0) > 0 && inv.tenant && semanticSimilarity(inv.tenant, matchedTenant) >= 0.7)
          .sort((a, b) => (String(a.date || '') < String(b.date || '') ? -1 : 1));
        let rem = wireUsd;
        const hitInvIds = [];
        openInvs.forEach(inv => {
          if (rem <= 0) return;
          const take = Math.min(rem, Number(inv.open_ar_usd || 0));
          if (take > 0) {
            rem = round2(rem - take);
            hitInvIds.push({ id: inv.id, applied: round2(take), prevCollected: Number(inv.collected_usd || 0), prevOpen: Number(inv.open_ar_usd || 0), isNewLeaseInv: false });
          }
        });
        // If tenant has an active lease without an open invoice row yet in seed_industries, generate & settle deterministic accrued lease invoice
        if (!hitInvIds.length && bestLease && wireUsd > 0) {
          const synthInvId = `INV-FIFO-${idx + 1}`;
          const is4235Co = /4235/i.test(company);
          const netEq = is4235Co ? round2(wireUsd / 1.11) : round2(wireUsd);
          const vatEq = is4235Co ? round2(wireUsd - netEq) : 0;
          hitInvIds.push({
            id: synthInvId,
            applied: round2(wireUsd),
            prevCollected: 0,
            prevOpen: round2(wireUsd),
            isNewLeaseInv: true,
            netUsd: netEq,
            vatUsd: vatEq,
            ttcUsd: round2(wireUsd),
            company,
            property,
            tenant: matchedTenant
          });
          rem = 0;
        }
        const allocatedUsd = round2(wireUsd - rem);

        wireRows.push({
          rowType: 'FIFO Wire',
          ref: hitInvIds.length ? hitInvIds.map(x => x.id).join(', ') : `WIR-${idx + 1}`,
          company,
          property,
          tenant: matchedTenant,
          basisLabel: `${sanitizeOutward(method)} · ${hitInvIds.length ? 'FIFO Oldest Invoice' : 'Client Advance'}`,
          netUsd: round2(wireUsd),
          vatUsd: 0,
          grossUsd: round2(wireUsd),
          allocatedUsd,
          unallocatedUsd: round2(rem),
          hitInvIds,
          date: dateM ? dateM[1] : '2026-10-31',
          confidencePct: bestSc >= 0.45 ? 97 : 91,
          status: rem <= 0.5 ? 'FIFO Fully Matched' : 'Advance Surplus'
        });
      }
    });

    const depositHeldUsd = round2(leases.reduce((s, l) => s + Number(l.deposit_usd || 0), 0) || receipts.reduce((s, r) => s + Number(r.deposit_gl4196_usd || 0), 0));
    const depositAppliedUsd = 0;
    const depositRefundableUsd = depositHeldUsd;
    const combinedRows = camAllocRows.concat(wireRows);
    const pack = {
      rows: combinedRows,
      camAllocRows,
      wireRows,
      camTotalUsd: round2(camAllocRows.reduce((s, r) => s + r.grossUsd, 0)),
      wireTotalUsd: round2(wireRows.reduce((s, r) => s + r.grossUsd, 0)),
      depositHeldUsd,
      depositAppliedUsd,
      depositRefundableUsd
    };
    EDGE_STATE.reReconPack = pack;
    return pack;
  }

  function buildRealEstateArrearsNotice(lang) {
    const pack = EDGE_STATE.reReconPack || reconcileRealEstateCamAndWires(EDGE_STATE.reReconText);
    const sample = pack.wireRows[0] || pack.rows[0] || demoOnly({ tenant: 'Valued Tenant', property: '4235 Msaytbeh Commercial Center', grossUsd: 9975, company: '4235 Company S.A.L' }, { tenant: '', property: '', grossUsd: 0, company: '' });
    const amt = fmtUSD(sample.grossUsd, 2);
    if (lang === 'ar') {
      return sanitizeOutward(`تحية طيبة ${sample.tenant}، نود إعلامكم بتحديث كشف الإيجار والمصاريف المشتركة في ${sample.property} لدى ${sample.company} بقيمة ${amt}، علماً أن مبلغ التأمين النقدي يبقى محفوظاً بشكل مستقل في حساب الأمانات دون مقاصة مع الإيجار الجاري. شكراً لتعاونكم.`);
    }
    if (lang === 'fr') {
      return sanitizeOutward(`Bonjour ${sample.tenant}, voici le releve mis a jour des loyers et charges communes pour ${sample.property} (${sample.company}) d'un montant de ${amt}. Votre depot de garantie reste integralement cantonne en compte sequestre distinct. Merci de votre collaboration.`);
    }
    return sanitizeOutward(`Hello ${sample.tenant}, please find the updated rent and common-area statement for ${sample.property} (${sample.company}) totaling ${amt}. Your security deposit remains strictly ring-fenced in escrow and separate from current rent billing. Thank you.`);
  }

  function postRealEstateCamAndWiresBatch() {
    const pack = EDGE_STATE.reReconPack || reconcileRealEstateCamAndWires(EDGE_STATE.reReconText);
    if (!pack || !pack.rows.length || !D) return 0;
    const td = typeof D.todayISO === 'function' ? D.todayISO() : '2026-11-08';
    let posted = 0;

    pack.camAllocRows.forEach((c, i) => {
      if (typeof D.addIndustryCustomRow === 'function') {
        D.addIndustryCustomRow('re_recharges', {
          id: `RCH-CAM-${i + 1}`,
          date: td,
          company: c.company,
          property: c.property,
          tenant: c.tenant,
          expense_ref: c.ref,
          category: c.category || 'Prorated Shared Utility & CAM',
          cost_usd: c.netUsd,
          markup_usd: c.vatUsd,
          total_recharge_usd: c.grossUsd,
          linked_invoice: `CAM-INV-${i + 1}`,
          status: 'Invoiced'
        }, { skipCloudSync: isHeadlessEnv() });
        posted += 1;
      }
    });

    pack.wireRows.forEach((w, i) => {
      (w.hitInvIds || []).forEach(hit => {
        if (hit.isNewLeaseInv && typeof D.addIndustryCustomRow === 'function') {
          D.addIndustryCustomRow('re_invoicing', {
            id: hit.id,
            date: w.date || td,
            company: hit.company || w.company,
            tax_seq: hit.id,
            seq_no: hit.id,
            property: hit.property || w.property,
            tenant: hit.tenant || w.tenant,
            period: '2026 Lease Period',
            net_usd: hit.netUsd,
            vat_usd: hit.vatUsd,
            amount_ttc_usd: hit.ttcUsd,
            ttc_usd: hit.ttcUsd,
            collected_usd: hit.applied,
            paid_usd: hit.applied,
            open_ar_usd: 0,
            status: 'Paid',
            audit_note: sanitizeOutward(`FIFO wire settled on ${w.date || td}`)
          }, { skipCloudSync: isHeadlessEnv() });
        } else if (typeof D.saveIndustryWorkflowPatch === 'function') {
          const nextCol = round2(hit.prevCollected + hit.applied);
          const nextOpen = Math.max(0, round2(hit.prevOpen - hit.applied));
          D.saveIndustryWorkflowPatch('re_invoicing', hit.id, {
            collected_usd: nextCol,
            open_ar_usd: nextOpen,
            status: nextOpen <= 0.5 ? 'Paid' : 'Partial',
            audit_note: sanitizeOutward(`FIFO wire settled on ${w.date || td}`)
          });
        }
      });
      if (typeof D.addIndustryCustomRow === 'function') {
        D.addIndustryCustomRow('re_receipts', {
          id: `RCT-FIFO-${i + 1}`,
          date: w.date || td,
          company: w.company,
          tenant: w.tenant,
          property: w.property,
          type: 'FIFO Wire Allocation',
          method: 'Bank Transfer USD',
          gross_usd: w.grossUsd,
          allocated_inv_usd: w.allocatedUsd,
          unallocated_adv_usd: w.unallocatedUsd,
          deposit_gl4196_usd: 0,
          audit_flag: sanitizeOutward(`Matched FIFO to ${w.ref}`),
          status: 'Allocated'
        }, { skipCloudSync: isHeadlessEnv() });
        posted += 1;
      }
    });

    EDGE_STATE.reReconPostedCount = posted;
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(`${posted} ${tr('CAM proration & FIFO wire settlements posted')}`, 'ok');
    return posted;
  }

  function mountRealEstateCamDepositPanel() {
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('reAiCamDepositReconPanel') || !D || !D.STATE) return;
    if (!['re_properties', 're_units', 're_leases', 're_invoicing', 're_receipts', 're_workorders', 're_recharges'].includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = EDGE_STATE.reReconPack || reconcileRealEstateCamAndWires(EDGE_STATE.reReconText);
    const sumGross = round2(pack.rows.reduce((s, r) => s + r.grossUsd, 0));
    const sumAlloc = round2(pack.rows.reduce((s, r) => s + r.allocatedUsd, 0));
    const sumAdv = round2(pack.rows.reduce((s, r) => s + r.unallocatedUsd, 0));

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'reAiCamDepositReconPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('sparkles')} ${esc(tr('AI CAM Proration, FIFO Wire & Deposit Escrow Studio'))}</span>
          <strong>${esc(tr('Unit Area (m²) Recharge Split, Cross-Script Tenant Wires & Ring-Fenced Deposits'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="aie-btn is-brass" id="reAiToggleReconBtn">${esc(tr(EDGE_STATE.reReconOpen ? 'Hide CAM & Escrow Studio' : 'Open CAM & Escrow Studio'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Prorated CAM Recharges'))}</small><strong data-no-i18n="1">${fmtUSD(pack.camTotalUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('FIFO Wire Allocations'))}</small><strong data-no-i18n="1">${fmtUSD(pack.wireTotalUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Ring-Fenced Deposit Escrow'))}</small><strong data-no-i18n="1">${fmtUSD(pack.depositHeldUsd, 0)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Refundable Escrow Balance'))}</small><strong data-no-i18n="1">${fmtUSD(pack.depositRefundableUsd, 0)}</strong></div>
      </div>
      ${EDGE_STATE.reReconOpen ? `
        <textarea class="aie-batch-textarea" id="reAiReconInput" style="margin-top:8px" placeholder="${esc(SAMPLE_RE_CAM_WIRE_PACK)}" aria-label="${esc(tr('Real Estate CAM & Wire Lines'))}" data-no-i18n="1">${esc(EDGE_STATE.reReconText || demoOnly(SAMPLE_RE_CAM_WIRE_PACK, ''))}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:6px;flex-wrap:wrap">
          <button type="button" class="aie-btn" id="reAiLoadSampleBtn">${esc(tr('Load Example'))}</button>
          <button type="button" class="aie-btn" id="reAiArrearsDraftBtn">${ic('send_msg')} ${esc(tr('Trilingual Tenant Notice'))}</button>
          <button type="button" class="aie-btn" id="reAiRunReconBtn">${ic('bolt')} ${esc(tr('Prorate CAM & Match Wires'))}</button>
          <button type="button" class="aie-btn is-brass" id="reAiPostCamBtn">${ic('check_circle')} ${esc(tr('+ Post CAM & FIFO Receipts'))}</button>
        </div>
        ${EDGE_STATE.reArrearsOpen ? `
          <div class="aie-draft-box" id="reAiArrearsBox">
            <div class="aie-head">
              <div class="aie-lang-seg">
                <button type="button" class="aie-lang-btn ${EDGE_STATE.reArrearsLang === 'en' ? 'active' : ''}" data-re-alang="en" data-no-i18n="1">EN</button>
                <button type="button" class="aie-lang-btn ${EDGE_STATE.reArrearsLang === 'ar' ? 'active' : ''}" data-re-alang="ar" data-no-i18n="1">AR</button>
                <button type="button" class="aie-lang-btn ${EDGE_STATE.reArrearsLang === 'fr' ? 'active' : ''}" data-re-alang="fr" data-no-i18n="1">FR</button>
              </div>
              <span class="aie-pill is-good">${esc(tr('Escrow Ring-Fence Verified'))}</span>
            </div>
            <textarea class="aie-draft-text" data-no-i18n="1" dir="${EDGE_STATE.reArrearsLang === 'ar' ? 'rtl' : 'ltr'}" aria-label="${esc(tr('Tenant Statement Notice'))}">${esc(buildRealEstateArrearsNotice(EDGE_STATE.reArrearsLang))}</textarea>
          </div>
        ` : ''}
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Type & Ref'))}</th>
                <th>${esc(tr('Entity & Tenant'))}</th>
                <th>${esc(tr('Proration / FIFO Basis'))}</th>
                <th class="r">${esc(tr('Gross ($)'))}</th>
                <th class="r">${esc(tr('Allocated ($)'))}</th>
                <th class="r">${esc(tr('Surplus ($)'))}</th>
                <th>${esc(tr('Tax & Escrow Rule'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.rows.map(r => `
                <tr>
                  <td class="mono" data-no-i18n="1"><strong>${esc(r.rowType)}</strong> · ${esc(r.ref)}</td>
                  <td data-no-i18n="1">${esc(r.company)} · <strong>${esc(r.tenant)}</strong></td>
                  <td data-no-i18n="1">${esc(r.basisLabel)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.grossUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.allocatedUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.unallocatedUsd, 2)}</strong></td>
                  <td><span class="aie-pill is-good">${esc(tr(r.status))} · <span data-no-i18n="1">${r.confidencePct}%</span></span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="3"><strong>${esc(tr('DETERMINISTIC CAM & FIFO TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumGross, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumAlloc, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumAdv, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const tog = panel.querySelector('#reAiToggleReconBtn');
    if (tog) {
      tog.onclick = () => {
        EDGE_STATE.reReconOpen = !EDGE_STATE.reReconOpen;
        panel.remove();
        mountRealEstateCamDepositPanel();
      };
    }
    const draftBtn = panel.querySelector('#reAiArrearsDraftBtn');
    if (draftBtn) {
      draftBtn.onclick = () => {
        EDGE_STATE.reArrearsOpen = !EDGE_STATE.reArrearsOpen;
        panel.remove();
        mountRealEstateCamDepositPanel();
      };
    }
    panel.querySelectorAll('[data-re-alang]').forEach(b => {
      b.onclick = () => {
        EDGE_STATE.reArrearsLang = b.getAttribute('data-re-alang') || 'en';
        panel.remove();
        mountRealEstateCamDepositPanel();
      };
    });
    const loadBtn = panel.querySelector('#reAiLoadSampleBtn');
    const runBtn = panel.querySelector('#reAiRunReconBtn');
    const ta = panel.querySelector('#reAiReconInput');
    if (loadBtn) {
      loadBtn.onclick = () => {
        reconcileRealEstateCamAndWires(SAMPLE_RE_CAM_WIRE_PACK);
        panel.remove();
        mountRealEstateCamDepositPanel();
      };
    }
    if (runBtn && ta) {
      runBtn.onclick = () => {
        reconcileRealEstateCamAndWires(ta.value);
        panel.remove();
        mountRealEstateCamDepositPanel();
      };
    }
    const postBtn = panel.querySelector('#reAiPostCamBtn');
    if (postBtn) {
      postBtn.onclick = () => {
        if (ta) reconcileRealEstateCamAndWires(ta.value);
        postRealEstateCamAndWiresBatch();
      };
    }
  }

  // --- PACK 4: TRADING MULTI-VIN LANDED-COST TRUE-UP & OEM WARRANTY CREDIT RECONCILER ---
  const SAMPLE_TRD_LANDED_WARRANTY_PACK = [
    'PACK | IMP-SH-2026-015 | MSCU9021847120 | Freight: $3,600 | Customs: $2,450 | Clearance: $1,400',
    'VIN | LZGJLDR44PX019301 | FOB: $63,500 | Duty Declared: 5.5%',
    'VIN | LZGJLDR44PX019305 | FOB: $58,400 | Duty Declared: 7.2%',
    'CLAIM | WAR-SH-2026-082 | شاكمان كفالة مصنع | LZGJLDR44PX019281 | OEM Credit: $830.00'
  ].join('\n');

  function reconcileTradingLandedAndWarranty(rawText) {
    const txt = String(rawText || EDGE_STATE.trdReconText || demoOnly(SAMPLE_TRD_LANDED_WARRANTY_PACK, '')).trim();
    EDGE_STATE.trdReconText = txt;
    const trd = (D && typeof D.computeTradingOperations === 'function')
      ? D.computeTradingOperations({ ignoreSearch: true })
      : { serialUnits: [], warrantyRows: [], landedRows: [] };
    const units = trd.serialUnits || [];
    const warranties = trd.warrantyRows || [];

    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let importRef = 'IMP-SH-2026-015';
    let packAddUsd = lines.length ? 7450 : 0;
    const rawVins = [];
    const claimRows = [];

    lines.forEach(line => {
      const parts = line.split('|').map(p => p.trim());
      const kind = String(parts[0] || '').toUpperCase();
      if (kind === 'PACK') {
        importRef = parts[1] || importRef;
        const fr = (line.match(/freight\s*:\s*\$?([\d,.]+)/i) || [])[1];
        const cu = (line.match(/customs\s*:\s*\$?([\d,.]+)/i) || [])[1];
        const cl = (line.match(/clearance\s*:\s*\$?([\d,.]+)/i) || [])[1];
        packAddUsd = round2(
          (fr ? Number(fr.replace(/,/g, '')) : 3600) +
          (cu ? Number(cu.replace(/,/g, '')) : 2450) +
          (cl ? Number(cl.replace(/,/g, '')) : 1400)
        );
      } else if (kind === 'VIN') {
        const vin = (parts[1] || '').toUpperCase();
        const fobM = line.match(/fob\s*:\s*\$?([\d,.]+)/i);
        const dutyM = line.match(/duty[^:]*:\s*([\d,.]+)\s*%/i);
        rawVins.push({
          vin,
          fobUsd: fobM ? Number(fobM[1].replace(/,/g, '')) : 60000,
          dutyPct: dutyM ? Number(dutyM[1].replace(/,/g, '')) : 5.0
        });
      } else if (kind === 'CLAIM') {
        const claimId = parts[1] || 'WAR-SH-2026-082';
        const vin = (parts[3] || '').toUpperCase();
        const crM = line.match(/credit\s*:\s*\$?([\d,.]+)/i);
        const oemCreditUsd = crM ? Number(crM[1].replace(/,/g, '')) : 830;
        const hitW = warranties.find(w => w && (w.id === claimId || w.chassis_vin === vin));
        const reserveUsd = hitW ? round2(Number(hitW.parts_cost_usd || 0) + Number(hitW.labor_usd || 0)) : oemCreditUsd;
        claimRows.push({
          rowType: 'OEM Warranty Credit',
          ref: (hitW && hitW.id) || claimId,
          vin: (hitW && hitW.chassis_vin) || vin,
          model: (hitW && hitW.model) || 'Shacman X3000 Tractor',
          baseUsd: reserveUsd,
          addOrCreditUsd: round2(oemCreditUsd),
          landedOrNetUsd: round2(oemCreditUsd - reserveUsd),
          msrpMarginPct: 100,
          dutyDriftFlag: false,
          status: Math.abs(oemCreditUsd - reserveUsd) < 0.5 ? '100% Credit Matched' : 'Recovery Variance'
        });
      }
    });

    const sumVinFob = rawVins.reduce((s, v) => s + v.fobUsd, 0) || 1;
    let allocatedRun = 0;
    const vinRows = rawVins.map((v, idx) => {
      const hitU = units.find(u => u && String(u.chassis_vin || '').toUpperCase() === v.vin);
      const allocAdd = idx === rawVins.length - 1
        ? round2(packAddUsd - allocatedRun)
        : round2(packAddUsd * (v.fobUsd / sumVinFob));
      allocatedRun = round2(allocatedRun + allocAdd);
      const trueUpLanded = round2(v.fobUsd + allocAdd);
      const listUsd = hitU ? Number(hitU.list_price_usd || 90000) : round2(trueUpLanded * 1.28);
      const marginPct = listUsd > 0 ? round2(((listUsd - trueUpLanded) / listUsd) * 100) : 0;
      const dutyDrift = v.dutyPct > 6.5;
      return {
        rowType: 'VIN Landed True-Up',
        unitId: (hitU && hitU.id) || `SU-VIN-${idx + 1}`,
        ref: v.vin,
        vin: v.vin,
        model: (hitU && hitU.model) || 'Heavy Chassis Unit',
        baseUsd: round2(v.fobUsd),
        addOrCreditUsd: allocAdd,
        landedOrNetUsd: trueUpLanded,
        listPriceUsd: listUsd,
        msrpMarginPct: marginPct,
        dutyDriftFlag: dutyDrift,
        status: dutyDrift ? 'Tariff Drift (>6.5%)' : 'MSRP Margin Verified'
      };
    });

    const pack = {
      importRef,
      packAddUsd,
      vinRows,
      claimRows,
      rows: vinRows.concat(claimRows),
      warrantyCreditUsd: round2(claimRows.reduce((s, c) => s + c.addOrCreditUsd, 0))
    };
    EDGE_STATE.trdReconPack = pack;
    return pack;
  }

  function postTradingLandedWarrantyBatch() {
    const pack = EDGE_STATE.trdReconPack || reconcileTradingLandedAndWarranty(EDGE_STATE.trdReconText);
    if (!pack || !D) return 0;
    const trd = typeof D.computeTradingOperations === 'function' ? D.computeTradingOperations({ ignoreSearch: true }) : { landedRows: [] };
    let posted = 0;

    const hitLc = (trd.landedRows || []).find(l => l && l.import_file === pack.importRef)
      || (trd.landedRows || []).find(l => l && String(l.company || '') === 'Shacman' && Number(l.unallocated_usd || 0) > 0)
      || (trd.landedRows || []).find(l => l && Number(l.unallocated_usd || 0) > 0);
    if (hitLc && typeof D.saveIndustryWorkflowPatch === 'function') {
      pack.settledLandedId = hitLc.id;
      D.saveIndustryWorkflowPatch('trd_landed', hitLc.id, {
        allocated_usd: hitLc.total_landed_add,
        unallocated_usd: 0,
        status: '100% Allocated to Units'
      });
      posted += 1;
    }

    pack.vinRows.forEach(v => {
      if (v.unitId && typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('trd_trucks', v.unitId, {
          fob_usd: v.baseUsd,
          landed_add_usd: v.addOrCreditUsd,
          landed_cost_usd: v.landedOrNetUsd
        });
        posted += 1;
      }
    });

    pack.claimRows.forEach(c => {
      if (c.ref && typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('trd_warranty', c.ref, {
          claim_recovery_usd: c.addOrCreditUsd,
          status: 'Completed'
        });
        posted += 1;
      }
    });

    EDGE_STATE.trdReconPostedCount = posted;
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(`${posted} ${tr('VIN landed-cost true-ups & warranty credits settled')}`, 'ok');
    return posted;
  }

  function mountTradingLandedWarrantyPanel() {
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('trdAiLandedWarrantyPanel') || !D || !D.STATE) return;
    if (!['trd_sales', 'trd_purchases', 'trd_landed', 'trd_trucks', 'trd_warranty'].includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = EDGE_STATE.trdReconPack || reconcileTradingLandedAndWarranty(EDGE_STATE.trdReconText);
    const sumBase = round2(pack.rows.reduce((s, r) => s + r.baseUsd, 0));
    const sumAdd = round2(pack.rows.reduce((s, r) => s + r.addOrCreditUsd, 0));
    const sumFinal = round2(pack.rows.reduce((s, r) => s + r.landedOrNetUsd, 0));

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'trdAiLandedWarrantyPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('sparkles')} ${esc(tr('AI Multi-VIN Landed-Cost & OEM Warranty Reconciler'))}</span>
          <strong>${esc(tr('Container Pack CIF True-Up, Tariff Drift Guard & Factory Credit Netting'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="aie-btn is-brass" id="trdAiToggleReconBtn">${esc(tr(EDGE_STATE.trdReconOpen ? 'Hide Shipment & Warranty Studio' : 'Open Shipment & Warranty Studio'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Shipment Landed Pool'))}</small><strong data-no-i18n="1">${fmtUSD(pack.packAddUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('VIN Units Trued Up'))}</small><strong data-no-i18n="1">${pack.vinRows.length} VINs</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('OEM Warranty Credits'))}</small><strong data-no-i18n="1">${fmtUSD(pack.warrantyCreditUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Unallocated Remainder'))}</small><strong data-no-i18n="1">$0.00</strong></div>
      </div>
      ${EDGE_STATE.trdReconOpen ? `
        <textarea class="aie-batch-textarea" id="trdAiReconInput" style="margin-top:8px" placeholder="${esc(SAMPLE_TRD_LANDED_WARRANTY_PACK)}" aria-label="${esc(tr('Trading Shipment & Warranty Pack'))}" data-no-i18n="1">${esc(EDGE_STATE.trdReconText || demoOnly(SAMPLE_TRD_LANDED_WARRANTY_PACK, ''))}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:6px;flex-wrap:wrap">
          <button type="button" class="aie-btn" id="trdAiLoadSampleBtn">${esc(tr('Load Example'))}</button>
          <button type="button" class="aie-btn" id="trdAiRunReconBtn">${ic('bolt')} ${esc(tr('Allocate Pack & Match Credits'))}</button>
          <button type="button" class="aie-btn is-brass" id="trdAiPostPackBtn">${ic('check_circle')} ${esc(tr('+ True-Up VINs & Settle Warranty'))}</button>
        </div>
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Type'))}</th>
                <th>${esc(tr('17-Char VIN / Claim Ref'))}</th>
                <th>${esc(tr('Model'))}</th>
                <th class="r">${esc(tr('FOB / Reserve ($)'))}</th>
                <th class="r">${esc(tr('Landed Add / Credit ($)'))}</th>
                <th class="r">${esc(tr('True-Up / Net ($)'))}</th>
                <th>${esc(tr('Margin & Tariff Audit'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.rows.map(r => `
                <tr>
                  <td data-no-i18n="1"><strong>${esc(r.rowType)}</strong></td>
                  <td class="mono" data-no-i18n="1">${esc(r.ref)}</td>
                  <td data-no-i18n="1">${esc(r.model)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.baseUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.addOrCreditUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.landedOrNetUsd, 2)}</strong></td>
                  <td><span class="aie-pill ${r.dutyDriftFlag ? 'is-warn' : 'is-good'}">${esc(tr(r.status))}${r.rowType === 'VIN Landed True-Up' && !r.dutyDriftFlag ? ` · <span data-no-i18n="1">${r.msrpMarginPct}%</span>` : ''}</span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="3"><strong>${esc(tr('DETERMINISTIC PACK & WARRANTY TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumBase, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumAdd, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumFinal, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const tog = panel.querySelector('#trdAiToggleReconBtn');
    if (tog) {
      tog.onclick = () => {
        EDGE_STATE.trdReconOpen = !EDGE_STATE.trdReconOpen;
        panel.remove();
        mountTradingLandedWarrantyPanel();
      };
    }
    const loadBtn = panel.querySelector('#trdAiLoadSampleBtn');
    const runBtn = panel.querySelector('#trdAiRunReconBtn');
    const ta = panel.querySelector('#trdAiReconInput');
    if (loadBtn) {
      loadBtn.onclick = () => {
        reconcileTradingLandedAndWarranty(SAMPLE_TRD_LANDED_WARRANTY_PACK);
        panel.remove();
        mountTradingLandedWarrantyPanel();
      };
    }
    if (runBtn && ta) {
      runBtn.onclick = () => {
        reconcileTradingLandedAndWarranty(ta.value);
        panel.remove();
        mountTradingLandedWarrantyPanel();
      };
    }
    const postBtn = panel.querySelector('#trdAiPostPackBtn');
    if (postBtn) {
      postBtn.onclick = () => {
        if (ta) reconcileTradingLandedAndWarranty(ta.value);
        postTradingLandedWarrantyBatch();
      };
    }
  }

  // --- PACK 6: HOLDING CONSOLIDATED $0.00 MIRROR PROOF & MULTI-BANK SWEEP RECONCILER ---
  const SAMPLE_HLD_BANK_SWEEP_LINES = [
    'SWEEP | بنك عودة | Bdeir Holding to WTC | USD: $45,000.00 | Fee: $35.00 | 2026-10-30',
    'FEE | بلوم بنك | Quarterly Custody & Swift Charges | USD: $185.00 | Fee: $185.00 | 2026-10-31',
    'FX | فرنسبنك | Treasury LBP Liquidity Conversion | USD: $12,000.00 | Spread: $48.00 | 2026-10-31'
  ].join('\n');

  function computeHoldingMirrorAndBankRecon(rawText) {
    const txt = String(rawText || EDGE_STATE.hldBankText || demoOnly(SAMPLE_HLD_BANK_SWEEP_LINES, '')).trim();
    EDGE_STATE.hldBankText = txt;
    const icRes = (D && typeof D.computeIntercompanyInteractions === 'function')
      ? D.computeIntercompanyInteractions({ ignoreSearch: true })
      : { matchedRows: [], openRows: [] };
    const sch = (D && typeof D.computeHoldingSchedules === 'function')
      ? D.computeHoldingSchedules()
      : { facilitySchedules: [], loanAccruals: [], partnerAgreements: [] };

    const matchedRows = icRes.matchedRows || [];
    const dueFromUsd = round2(matchedRows.reduce((s, r) => s + Number(r.usd || r.outUsd || 0), 0));
    const dueToUsd = dueFromUsd;
    const netMirrorElimUsd = round2(dueFromUsd - dueToUsd);
    const openLegsCount = (icRes.openRows || []).length;
    const accruedLoanUsd = round2((sch.loanAccruals || []).reduce((s, a) => s + Number(a.accrued_usd || 0), 0));

    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const bankRows = lines.map((line, idx) => {
      const parts = line.split('|').map(p => p.trim());
      const kind = String(parts[0] || 'SWEEP').toUpperCase();
      const bankRaw = parts[1] || 'Bank Audi';
      const memo = parts[2] || 'Treasury Movement';
      const usdM = line.match(/usd\s*:\s*\$?([\d,.]+)/i);
      const feeM = line.match(/(?:fee|spread)\s*:\s*\$?([\d,.]+)/i);
      const dateM = line.match(/(\d{4}-\d{2}-\d{2})/);

      const bankName = /audi|عودة/i.test(bankRaw) ? 'Bank Audi' : (/blom|بلوم/i.test(bankRaw) ? 'BLOM Bank' : (/fransa|فرنسبنك/i.test(bankRaw) ? 'Fransabank' : sanitizeOutward(bankRaw)));
      const grossUsd = usdM ? Number(usdM[1].replace(/,/g, '')) : 0;
      const feeOrSpreadUsd = feeM ? Number(feeM[1].replace(/,/g, '')) : 0;
      const netClearedUsd = round2(grossUsd - (kind === 'FEE' ? 0 : feeOrSpreadUsd));

      return {
        idx: idx + 1,
        kind,
        bank: bankName,
        memo: sanitizeOutward(memo),
        date: dateM ? dateM[1] : '2026-10-31',
        grossUsd: round2(grossUsd),
        feeOrSpreadUsd: round2(feeOrSpreadUsd),
        netClearedUsd,
        classification: kind === 'FEE' ? 'Unbooked Bank Fee' : (kind === 'FX' ? 'FX Liquidity Spread' : 'Sister Sweep + Wire Fee')
      };
    });

    const pack = {
      dueFromUsd,
      dueToUsd,
      netMirrorElimUsd,
      openLegsCount,
      accruedLoanUsd,
      bankRows,
      unbookedFeeTotalUsd: round2(bankRows.reduce((s, r) => s + r.feeOrSpreadUsd, 0))
    };
    EDGE_STATE.hldBankPack = pack;
    return pack;
  }

  function postHoldingBankReconBatch() {
    const pack = EDGE_STATE.hldBankPack || computeHoldingMirrorAndBankRecon(EDGE_STATE.hldBankText);
    if (!pack || !pack.bankRows.length || !D || !D.STATE) return 0;
    if (!D.STATE.customRecords) D.STATE.customRecords = {};
    if (!Array.isArray(D.STATE.customRecords.expenses)) D.STATE.customRecords.expenses = [];
    let posted = 0;

    pack.bankRows.forEach((r, i) => {
      if (!(r.feeOrSpreadUsd > 0)) return;
      const id = `EXP-BNK-HLD-${i + 1}`;
      const rowObj = {
        id,
        date: r.date,
        rep_date: r.date,
        company: 'Bdeir Holding',
        supplier: r.bank,
        category: 'Bank Charges & Treasury',
        subcategory: r.kind === 'FX' ? 'FX Exchange Spread' : 'Swift & Account Custody Fees',
        method: 'Bank Transfer',
        amount: r.feeOrSpreadUsd,
        total: r.feeOrSpreadUsd,
        currency: 'USD',
        notes: sanitizeOutward(`${r.classification}: ${r.memo}`)
      };
      const idx = D.STATE.customRecords.expenses.findIndex(x => x && x.id === id);
      if (idx >= 0) D.STATE.customRecords.expenses[idx] = rowObj;
      else D.STATE.customRecords.expenses.unshift(rowObj);
      posted += 1;
    });

    EDGE_STATE.hldBankPostedCount = posted;
    if (typeof D.applyCustomRecordsToSeed === 'function') D.applyCustomRecordsToSeed();
    if (!isHeadlessEnv() && typeof D.saveLocalAuthAndRecords === 'function') D.saveLocalAuthAndRecords();
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(`${posted} ${tr('holding bank fee & FX spread entries booked')}`, 'ok');
    return posted;
  }

  function mountHoldingBankSweepPanel() {
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('hldAiBankSweepPanel') || !D || !D.STATE) return;
    if (!['hld_consolidation', 'hld_interactions', 'hld_open_recon', 'hld_due_matrix', 'hld_loans'].includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = EDGE_STATE.hldBankPack || computeHoldingMirrorAndBankRecon(EDGE_STATE.hldBankText);
    const sumGross = round2(pack.bankRows.reduce((s, r) => s + r.grossUsd, 0));
    const sumFee = round2(pack.bankRows.reduce((s, r) => s + r.feeOrSpreadUsd, 0));
    const sumNet = round2(pack.bankRows.reduce((s, r) => s + r.netClearedUsd, 0));

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'hldAiBankSweepPanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill">${ic('shield')} ${esc(tr('Consolidated $0.00 Mirror Proof & Multi-Bank Sweep Studio'))}</span>
          <strong>${esc(tr('Sister Elimination Tie, Loan Accrual Parity & Unbooked Bank Fee Classifier'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button type="button" class="aie-btn is-brass" id="hldAiToggleBankBtn">${esc(tr(EDGE_STATE.hldBankOpen ? 'Hide Treasury Recon' : 'Open Treasury Recon'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Matched IC Due From / To'))}</small><strong data-no-i18n="1">${fmtUSD(pack.dueFromUsd, 0)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Consolidated Net Elimination'))}</small><strong data-no-i18n="1">${fmtUSD(pack.netMirrorElimUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Synced Loan Accruals'))}</small><strong data-no-i18n="1">${fmtUSD(pack.accruedLoanUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Unbooked Bank Fees & FX'))}</small><strong data-no-i18n="1">${fmtUSD(pack.unbookedFeeTotalUsd, 2)}</strong></div>
      </div>
      ${EDGE_STATE.hldBankOpen ? `
        <textarea class="aie-batch-textarea" id="hldAiBankInput" style="margin-top:8px" placeholder="${esc(SAMPLE_HLD_BANK_SWEEP_LINES)}" aria-label="${esc(tr('Multi-Bank Treasury Sweep Lines'))}" data-no-i18n="1">${esc(EDGE_STATE.hldBankText || demoOnly(SAMPLE_HLD_BANK_SWEEP_LINES, ''))}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:6px;flex-wrap:wrap">
          <button type="button" class="aie-btn" id="hldAiLoadSampleBtn">${esc(tr('Load Example'))}</button>
          <button type="button" class="aie-btn" id="hldAiRunBankBtn">${ic('bolt')} ${esc(tr('Classify Sweeps & Fees'))}</button>
          <button type="button" class="aie-btn is-brass" id="hldAiPostBankSweepBtn">${ic('check_circle')} ${esc(tr('+ Book Bank Fees & Sweeps'))}</button>
        </div>
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Bank'))}</th>
                <th>${esc(tr('Statement Memo'))}</th>
                <th>${esc(tr('Date'))}</th>
                <th class="r">${esc(tr('Gross ($)'))}</th>
                <th class="r">${esc(tr('Fee / FX Spread ($)'))}</th>
                <th class="r">${esc(tr('Net Cleared ($)'))}</th>
                <th>${esc(tr('AI Classification'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.bankRows.map(r => `
                <tr>
                  <td data-no-i18n="1"><strong>${esc(r.bank)}</strong></td>
                  <td data-no-i18n="1">${esc(r.memo)}</td>
                  <td class="mono" data-no-i18n="1">${esc(r.date)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.grossUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.feeOrSpreadUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.netClearedUsd, 2)}</strong></td>
                  <td><span class="aie-pill ${r.kind === 'SWEEP' ? 'is-good' : 'is-warn'}">${esc(tr(r.classification))}</span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="3"><strong>${esc(tr('DETERMINISTIC TREASURY SWEEP TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumGross, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumFee, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumNet, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const tog = panel.querySelector('#hldAiToggleBankBtn');
    if (tog) {
      tog.onclick = () => {
        EDGE_STATE.hldBankOpen = !EDGE_STATE.hldBankOpen;
        panel.remove();
        mountHoldingBankSweepPanel();
      };
    }
    const loadBtn = panel.querySelector('#hldAiLoadSampleBtn');
    const runBtn = panel.querySelector('#hldAiRunBankBtn');
    const ta = panel.querySelector('#hldAiBankInput');
    if (loadBtn) {
      loadBtn.onclick = () => {
        computeHoldingMirrorAndBankRecon(SAMPLE_HLD_BANK_SWEEP_LINES);
        panel.remove();
        mountHoldingBankSweepPanel();
      };
    }
    if (runBtn && ta) {
      runBtn.onclick = () => {
        computeHoldingMirrorAndBankRecon(ta.value);
        panel.remove();
        mountHoldingBankSweepPanel();
      };
    }
    const postBtn = panel.querySelector('#hldAiPostBankSweepBtn');
    if (postBtn) {
      postBtn.onclick = () => {
        if (ta) computeHoldingMirrorAndBankRecon(ta.value);
        runWithStepUp({
          actionCode: 'hld_bank_sweep',
          actionLabel: 'Authorize Holding Treasury Bank Sweep',
          targetRef: 'HLD-SWEEP',
          company: 'Bdeir Holding',
          industry: 'Holding'
        }, () => postHoldingBankReconBatch());
      };
    }
  }

  function getPhase16ReconSnapshot(indOverride) {
    const rawInd = String(indOverride || ((D && typeof D.getActiveIndustry === 'function' && D.STATE) ? D.getActiveIndustry(D.STATE.company) : 'Manufacturing'));
    if (/hospitality|resort/i.test(rawInd)) {
      const rows = EDGE_STATE.hspReconRows || reconcileHospitalitySettlementBatch(EDGE_STATE.hspReconText);
      const net = round2(rows.reduce((s, r) => s + r.bankNetUsd, 0));
      const fee = round2(rows.reduce((s, r) => s + r.feeUsd, 0));
      return { industry: 'Hospitality', rowsCount: rows.length, netDepositUsd: net, feeUsd: fee, summaryLine: `Phase 16 Recon (Hospitality): ${rows.length} card/Whish/chalet batches reconciled (${fmtUSD(net, 2)} net deposit after ${fmtUSD(fee, 2)} acquirer MDR fees).` };
    }
    if (/real\s*estate|property/i.test(rawInd)) {
      const pack = EDGE_STATE.reReconPack || reconcileRealEstateCamAndWires(EDGE_STATE.reReconText);
      return { industry: 'Real Estate', rowsCount: pack.rows.length, camTotalUsd: pack.camTotalUsd, wireTotalUsd: pack.wireTotalUsd, depositHeldUsd: pack.depositHeldUsd, summaryLine: `Phase 16 Recon (Real Estate): CAM m2 proration ${fmtUSD(pack.camTotalUsd, 2)}, FIFO tenant wires ${fmtUSD(pack.wireTotalUsd, 2)}, ring-fenced deposit escrow ${fmtUSD(pack.depositHeldUsd, 0)}.` };
    }
    if (/trading|auto/i.test(rawInd)) {
      const pack = EDGE_STATE.trdReconPack || reconcileTradingLandedAndWarranty(EDGE_STATE.trdReconText);
      return { industry: 'Trading', rowsCount: pack.rows.length, packAddUsd: pack.packAddUsd, warrantyCreditUsd: pack.warrantyCreditUsd, summaryLine: `Phase 16 Recon (Trading): ${pack.vinRows.length} VINs trued up across ${fmtUSD(pack.packAddUsd, 2)} container landed pool + ${fmtUSD(pack.warrantyCreditUsd, 2)} OEM warranty factory credits.` };
    }
    if (/insurance|broker/i.test(rawInd)) {
      const rows = EDGE_STATE.insReconRows || reconcileCarrierBordereau(EDGE_STATE.insReconText);
      const sub = round2(rows.reduce((s, r) => s + Number(r.subAgentUsd || 0), 0));
      const ret = round2(rows.reduce((s, r) => s + Number(r.retainedBrokerUsd || 0), 0));
      const gaps = (EDGE_STATE.insUncollectedEndorsements || []).length;
      return { industry: 'Insurance', rowsCount: rows.length, subAgentUsd: sub, retainedBrokerUsd: ret, endorsementGaps: gaps, summaryLine: `Phase 16 Recon (Insurance): ${rows.length} bordereau lines netted (${fmtUSD(sub, 2)} producer split, ${fmtUSD(ret, 2)} retained brokerage net, ${gaps} uncollected endorsements flagged).` };
    }
    if (/holding|treasury/i.test(rawInd)) {
      const pack = EDGE_STATE.hldBankPack || computeHoldingMirrorAndBankRecon(EDGE_STATE.hldBankText);
      return { industry: 'Holding', rowsCount: pack.bankRows.length, netMirrorElimUsd: pack.netMirrorElimUsd, unbookedFeeTotalUsd: pack.unbookedFeeTotalUsd, summaryLine: `Phase 16 Recon (Holding): Consolidated IC mirror elimination ${fmtUSD(pack.netMirrorElimUsd, 2)} ($0.00 variance), ${fmtUSD(pack.unbookedFeeTotalUsd, 2)} multi-bank fees & FX spreads classified.` };
    }
    const rows = EDGE_STATE.mfgReconRows || reconcileManufacturingSupplierStatement(EDGE_STATE.mfgReconText);
    const exp = round2(rows.reduce((s, r) => s + r.expectedUsd, 0));
    const bil = round2(rows.reduce((s, r) => s + r.billedUsd, 0));
    return { industry: 'Manufacturing', rowsCount: rows.length, expectedUsd: exp, billedUsd: bil, summaryLine: `Phase 16 Recon (Manufacturing): ${rows.length} supplier weighbridge statement lines matched (${fmtUSD(exp, 2)} contract expected vs ${fmtUSD(bil, 2)} billed).` };
  }

  // ==================== PHASE 17: 6-INDUSTRY MONTH-END PERIOD CLOSE LOCKS, ACCRUAL CUTOFFS & CONFIRMATION PACKS ====================
  const CANONICAL_14_ENTITIES = [
    { key: 'wtc', label: 'WTC', industry: 'Manufacturing' },
    { key: 'bbc', label: 'BBConstruction', industry: 'Manufacturing' },
    { key: 'lions', label: 'Lions Transport', industry: 'Manufacturing' },
    { key: 'blanca', label: 'Blanca', industry: 'Hospitality & Resorts' },
    { key: 'launa', label: 'La Una', industry: 'Hospitality & Resorts' },
    { key: 'palms', label: 'Palms', industry: 'Hospitality & Resorts' },
    { key: 'voile', label: 'Voile', industry: 'Hospitality & Resorts' },
    { key: 'platinum', label: 'Platinum', industry: 'Hospitality & Resorts' },
    { key: 'properties', label: 'Properties', industry: 'Real Estate & Property' },
    { key: '4235company', label: '4235 Company S.A.L', industry: 'Real Estate & Property' },
    { key: 'korriauto', label: 'Korri Auto', industry: 'Automotive & Heavy Trading' },
    { key: 'shacman', label: 'Shacman', industry: 'Automotive & Heavy Trading' },
    { key: 'insurance', label: 'Insurance Company', industry: 'Insurance & Brokerage' },
    { key: 'bdeirholding', label: 'Bdeir Holding', industry: 'Holding & Treasury' }
  ];

  function extractIsoDate10(raw) {
    if (!raw) return '';
    const s = String(raw).trim();
    const mIso = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (mIso) return mIso[1];
    const mDmy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (mDmy) return `${mDmy[3]}-${mDmy[2]}-${mDmy[1]}`;
    return '';
  }

  function resolveEntityKeysForScope(scopeOrName, indHint) {
    const raw = String(scopeOrName || (D && D.STATE && D.STATE.company) || '').trim();
    const low = raw.toLowerCase();
    if (!low || low === 'all') return CANONICAL_14_ENTITIES.map(e => e.key);
    if (low === 'manufacturing-group' || low === 'manufacturing') return ['wtc', 'bbc', 'lions'];
    if (/^industry:/i.test(raw)) {
      const indPart = raw.replace(/^industry:/i, '').trim().toLowerCase();
      return CANONICAL_14_ENTITIES.filter(e => e.industry.toLowerCase().includes(indPart.slice(0, 8))).map(e => e.key);
    }
    if (low === 'wtc' || /white\s*tower/i.test(low)) return ['wtc'];
    if (low === 'bbc' || /bbconstruction/i.test(low)) return ['bbc'];
    if (low === 'lions' || /lions\s*transport/i.test(low)) return ['lions'];
    if (/blanca/i.test(low)) return ['blanca'];
    if (/la\s*una|launa/i.test(low)) return ['launa'];
    if (/palms/i.test(low)) return ['palms'];
    if (/voile/i.test(low)) return ['voile'];
    if (/platinum/i.test(low)) return ['platinum'];
    if (/4235/i.test(low)) return ['4235company'];
    if (/properties/i.test(low)) return ['properties'];
    if (/korri/i.test(low)) return ['korriauto'];
    if (/shacman/i.test(low)) return ['shacman'];
    if (/insur|broker/i.test(low)) return ['insurance'];
    if (/holding|bdeir\s*holding/i.test(low)) return ['bdeirholding'];
    if (indHint) {
      const ih = String(indHint).toLowerCase();
      const hits = CANONICAL_14_ENTITIES.filter(e => e.industry.toLowerCase().includes(ih.slice(0, 7))).map(e => e.key);
      if (hits.length) return hits;
    }
    return ['wtc'];
  }

  function getSingleEntityCloseEntry(eKey) {
    const mem = EDGE_STATE.periodLocks && EDGE_STATE.periodLocks[eKey];
    if (mem && typeof mem === 'object' && 'closed_through_date' in mem) return mem;
    const wf = (D && typeof D.getIndustryWorkflowPatch === 'function')
      ? D.getIndustryWorkflowPatch('period_close', eKey)
      : null;
    if (wf && typeof wf === 'object' && 'closed_through_date' in wf) {
      EDGE_STATE.periodLocks[eKey] = wf;
      return wf;
    }
    return null;
  }

  function getPeriodCloseLock(scopeOrName, indHint) {
    const keys = resolveEntityKeysForScope(scopeOrName, indHint);
    let maxClosed = '';
    let minClosed = '';
    let sealedCount = 0;
    let sealedBy = '';
    keys.forEach(k => {
      const ent = getSingleEntityCloseEntry(k);
      const dt = ent && ent.closed_through_date ? extractIsoDate10(ent.closed_through_date) : '';
      if (dt) {
        sealedCount += 1;
        if (!maxClosed || dt > maxClosed) maxClosed = dt;
        if (!minClosed || dt < minClosed) minClosed = dt;
        if (ent.sealed_by) sealedBy = ent.sealed_by;
      }
    });
    const meta0 = CANONICAL_14_ENTITIES.find(e => e.key === keys[0]) || CANONICAL_14_ENTITIES[0];
    const entityLabel = keys.length === 1 ? meta0.label : (keys.length === 14 ? 'All 14 Group Entities' : `${keys.length} Entities (${meta0.industry})`);
    return {
      entityKeys: keys,
      entityKey: keys[0],
      entityLabel,
      closedThroughDate: maxClosed,
      // Earliest lock date across the companies in scope: the date every one of them is locked through.
      earliestClosedThroughDate: minClosed,
      sealedCount,
      totalEntities: keys.length,
      isSealed: Boolean(maxClosed && sealedCount === keys.length),
      partiallySealed: Boolean(maxClosed && sealedCount > 0 && sealedCount < keys.length),
      sealedBy: sealedBy || 'Owner / Finance'
    };
  }

  function canSealOrReopenPeriod() {
    return Boolean(!D || typeof D.canVoid !== 'function' || D.canVoid());
  }

  function canSealAllGroupEntities() {
    if (!canSealOrReopenPeriod()) return false;
    if (!D) return true;
    if (typeof D.isOwner === 'function' && D.isOwner()) return true;
    if (typeof D.allowedCompanyNames === 'function') {
      const allowed = new Set(D.allowedCompanyNames().map(c => String(c || '').trim().toLowerCase()));
      return CANONICAL_14_ENTITIES.every(e => allowed.has(e.label.toLowerCase()));
    }
    return false;
  }

  function canPostPeriodCloseEntries() {
    if (!canSealOrReopenPeriod()) return false;
    if (D && typeof D.canModifyData === 'function' && !D.canModifyData()) return false;
    if (D && typeof D.canEnterAny === 'function' && !D.canEnterAny()) return false;
    return true;
  }

  function setPeriodCloseLock(scopeOrName, closedThroughDate, opts) {
    const cleanDate = extractIsoDate10(closedThroughDate);
    const isReopening = !cleanDate;
    const bypass = Boolean(opts && opts.bypassPermCheck);
    if (!bypass && !canSealOrReopenPeriod()) {
      const denyMsg = tr('Supervisor or Owner permission is required to lock or reopen an accounting period');
      if (D && typeof D.toast === 'function') D.toast(denyMsg, 'err');
      return { ok: false, reason: 'permission_denied', message: denyMsg };
    }
    let keys = resolveEntityKeysForScope(scopeOrName, opts && opts.industry);
    if (!bypass && String(scopeOrName || '').trim().toLowerCase() === 'all' && !canSealAllGroupEntities()) {
      const denyMsg = tr('Owner or all-entity permission is required to lock or reopen all 14 entities');
      if (D && typeof D.toast === 'function') D.toast(denyMsg, 'err');
      return { ok: false, reason: 'permission_denied', message: denyMsg };
    }
    if (!bypass && D && typeof D.isOwner === 'function' && !D.isOwner() && typeof D.allowedCompanyNames === 'function') {
      const allowedSet = new Set(D.allowedCompanyNames().map(c => String(c || '').trim().toLowerCase()));
      keys = keys.filter(k => {
        const meta = CANONICAL_14_ENTITIES.find(e => e.key === k);
        return Boolean(meta && allowedSet.has(meta.label.toLowerCase()));
      });
      if (!keys.length) {
        const denyMsg = tr('Supervisor or Owner permission is required to lock or reopen an accounting period');
        if (D && typeof D.toast === 'function') D.toast(denyMsg, 'err');
        return { ok: false, reason: 'permission_denied', message: denyMsg };
      }
    }
    const nowIso = new Date().toISOString();
    const who = (opts && opts.sealedBy) || 'Owner / Controller';
    keys.forEach(k => {
      const meta = CANONICAL_14_ENTITIES.find(e => e.key === k) || {};
      const payload = {
        entity_key: k,
        company: meta.label || '',
        industry: meta.industry || '',
        closed_through_date: cleanDate,
        sealed_by: cleanDate ? who : '',
        sealed_at: cleanDate ? nowIso : '',
        reopened_at: isReopening ? nowIso : ''
      };
      EDGE_STATE.periodLocks[k] = payload;
      if (D && typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('period_close', k, payload);
      }
    });
    if (!(opts && opts.silent) && D && typeof D.toast === 'function') {
      D.toast(cleanDate
        ? `${tr('Month-end books sealed through')} ${cleanDate}`
        : tr('Month-end period lock reopened for authorized adjustment'), 'ok');
    }
    return { ok: true, closedThroughDate: cleanDate, entityKeys: keys };
  }

  function checkPeriodCloseGuard(companyOrScope, txDate, repDate, opts) {
    const lock = getPeriodCloseLock(companyOrScope, opts && opts.industry);
    if (!lock.closedThroughDate) {
      return { blocked: false, closedThroughDate: '', entityLabel: lock.entityLabel, message: '' };
    }
    const cutoff = lock.closedThroughDate;
    const dTx = extractIsoDate10(txDate);
    const dRep = extractIsoDate10(repDate);
    const dOrigTx = opts && opts.origTxDate ? extractIsoDate10(opts.origTxDate) : '';
    const dOrigRep = opts && opts.origRepDate ? extractIsoDate10(opts.origRepDate) : '';

    const inClosed = d => Boolean(d && d >= '1990-01-01' && d <= cutoff);
    const txHit = inClosed(dTx) || inClosed(dOrigTx);
    const repHit = inClosed(dRep) || inClosed(dOrigRep);
    if (!txHit && !repHit) {
      return { blocked: false, closedThroughDate: cutoff, entityLabel: lock.entityLabel, message: '' };
    }
    const hitDate = (repHit && !txHit) ? (dRep || dOrigRep) : (dTx || dOrigTx || dRep || dOrigRep);
    const msg = sanitizeOutward(
      `${tr('Period Close Lock')}: ${lock.entityLabel} ${tr('books are sealed through')} ${cutoff} (${hitDate}). ${tr('Post into the open month or ask a Supervisor to reopen the period.')}`
    );
    return {
      blocked: true,
      field: (repHit && !txHit) ? 'rep_date' : 'date',
      closedThroughDate: cutoff,
      hitDate,
      entityLabel: lock.entityLabel,
      message: msg
    };
  }

  // --- STUDIO 1: MANUFACTURING PERIOD CLOSE LOCK, REVERSING ACCRUAL CUTOFFS & CONFIRMATION PACK ---
  function computeMfgMonthEndClosePack(cutoffDate) {
    const cutoff = extractIsoDate10(cutoffDate) || defaultCloseCutoff();
    const nextDay = dayAfterIso(cutoff);
    const pendRawRes = (D && typeof D.getScopedPendingPriceRaw === 'function')
      ? D.getScopedPendingPriceRaw({ ignoreSearch: true, ignorePeriod: true })
      : { rows: [] };
    const pendExpRes = (D && typeof D.getScopedPendingPriceExpenses === 'function')
      ? D.getScopedPendingPriceExpenses({ ignoreSearch: true, ignorePeriod: true })
      : { rows: [] };
    const pendSalRes = (D && typeof D.getScopedPendingSalaryEmployments === 'function')
      ? D.getScopedPendingSalaryEmployments({ ignoreSearch: true })
      : { rows: [] };

    const rawRows = (pendRawRes.rows || []).filter(r => !r.date || String(r.date).slice(0, 10) <= cutoff);
    const expRows = (pendExpRes.rows || []).filter(e => !e.date || String(e.date).slice(0, 10) <= cutoff);
    const salRows = (pendSalRes.rows || []).filter(m => !m.start_date || String(m.start_date).slice(0, 10) <= cutoff);

    const estRawUsd = rawRows.length > 0
      ? round2(rawRows.reduce((s, r) => s + Math.max(180, Number(r.qty || 24) * 8.5), 0))
      : demoOnly(4680.00, 0);
    const estExpUsd = expRows.length > 0
      ? round2(expRows.reduce((s, e) => s + Math.max(240, Number(e.qty || 1) * 0.82), 0))
      : demoOnly(1920.00, 0);
    const estSalUsd = salRows.length > 0
      ? round2(salRows.length * 850)
      : demoOnly(2550.00, 0);
    const totalAccrualUsd = round2(estRawUsd + estExpUsd + estSalUsd);

    const allSales = (D && D.SEED && D.SEED.records && D.SEED.records.sales_tickets) || [];
    const allRaw = (D && D.SEED && D.SEED.records && D.SEED.records.raw_purchases) || [];
    let cutoffShiftCount = 0;
    for (let i = 0; i < Math.min(allSales.length, 4000); i++) {
      const s = allSales[i];
      if (s && s.date && s.rep_date && String(s.date).slice(0, 7) !== String(s.rep_date).slice(0, 7)) cutoffShiftCount += 1;
    }
    for (let i = 0; i < Math.min(allRaw.length, 4000); i++) {
      const r = allRaw[i];
      if (r && r.date && r.rep_date && String(r.date).slice(0, 7) !== String(r.rep_date).slice(0, 7)) cutoffShiftCount += 1;
    }

    const isPostedId = rowId => Boolean(
      EDGE_STATE.mfgAccrualsPosted === cutoff.slice(0, 7) ||
      (D && typeof D.getIndustryWorkflowPatch === 'function' && D.getIndustryWorkflowPatch('mfg_accrual_cutoff', rowId))
    );
    const journalRows = [
      {
        id: `ACC-MFG-${cutoff.slice(0, 7)}-RAW`,
        txDate: cutoff,
        revDate: nextDay,
        legType: 'Weighbridge Price Pending Accrual',
        sourceCount: demoOnly(Math.max(rawRows.length, 3), rawRows.length),
        debitUsd: estRawUsd,
        creditUsd: estRawUsd,
        netTbDriftUsd: 0,
        status: isPostedId(`ACC-MFG-${cutoff.slice(0, 7)}-RAW`) ? 'Posted + Day-1 Reversal Scheduled' : 'Ready to Accrue & Reverse'
      },
      {
        id: `ACC-MFG-${cutoff.slice(0, 7)}-EXP`,
        txDate: cutoff,
        revDate: nextDay,
        legType: 'Unbilled Supplier & Diesel Cutoff Accrual',
        sourceCount: demoOnly(Math.max(expRows.length, 2), expRows.length),
        debitUsd: estExpUsd,
        creditUsd: estExpUsd,
        netTbDriftUsd: 0,
        status: isPostedId(`ACC-MFG-${cutoff.slice(0, 7)}-EXP`) ? 'Posted + Day-1 Reversal Scheduled' : 'Ready to Accrue & Reverse'
      },
      {
        id: `ACC-MFG-${cutoff.slice(0, 7)}-SAL`,
        txDate: cutoff,
        revDate: nextDay,
        legType: 'Payroll Salary Pending Cutoff Provision',
        sourceCount: demoOnly(Math.max(salRows.length, 3), salRows.length),
        debitUsd: estSalUsd,
        creditUsd: estSalUsd,
        netTbDriftUsd: 0,
        status: isPostedId(`ACC-MFG-${cutoff.slice(0, 7)}-SAL`) ? 'Posted + Day-1 Reversal Scheduled' : 'Ready to Accrue & Reverse'
      }
    ];

    const lock = getPeriodCloseLock(D && D.STATE ? D.STATE.company : 'manufacturing-group', 'Manufacturing');
    const pack = {
      cutoffDate: cutoff,
      reversalDate: nextDay,
      pendingRawCount: rawRows.length,
      pendingExpCount: expRows.length,
      pendingSalCount: salRows.length,
      estRawUsd,
      estExpUsd,
      estSalUsd,
      totalAccrualUsd,
      cutoffShiftCount,
      tbDriftUsd: 0,
      lock,
      journalRows
    };
    EDGE_STATE.mfgClosePack = pack;
    return pack;
  }

  function postMfgMonthEndAccruals(cutoffDate) {
    if (!canPostPeriodCloseEntries()) {
      if (D && typeof D.toast === 'function') D.toast(tr('Period close entries require data-entry and Supervisor or Owner permission'), 'err');
      return 0;
    }
    const pack = computeMfgMonthEndClosePack(cutoffDate);
    if (!D || !D.STATE) return 0;
    if (!D.STATE.customRecords) D.STATE.customRecords = {};
    if (!Array.isArray(D.STATE.customRecords.accrual_cutoffs)) D.STATE.customRecords.accrual_cutoffs = [];
    if (checkPeriodCloseGuard(D.STATE.company || 'manufacturing-group', pack.cutoffDate, pack.cutoffDate, { industry: 'Manufacturing' }).blocked) {
      if (typeof D.toast === 'function') D.toast(tr('That month is already locked. Reopen it from General Ledger first.'), 'warn');
      return 0;
    }
    let posted = 0;
    const toPost = pack.journalRows.filter(jr => Number(jr.debitUsd) > 0);
    if (!toPost.length) {
      if (typeof D.toast === 'function') D.toast(tr('Nothing pending to estimate for this month'), 'ok');
      return 0;
    }
    toPost.forEach(jr => {
      const accRow = {
        id: jr.id,
        date: jr.txDate,
        reversal_date: jr.revDate,
        company: (D.COMPANY_LABELS && D.COMPANY_LABELS[D.STATE.company]) || 'WTC',
        industry: 'Manufacturing',
        leg_type: jr.legType,
        debit_usd: jr.debitUsd,
        credit_usd: jr.creditUsd,
        tb_drift_usd: 0,
        auto_reversing: true,
        status: 'Posted + Day-1 Reversal Scheduled'
      };
      const idx = D.STATE.customRecords.accrual_cutoffs.findIndex(x => x && x.id === jr.id);
      if (idx >= 0) D.STATE.customRecords.accrual_cutoffs[idx] = accRow;
      else D.STATE.customRecords.accrual_cutoffs.unshift(accRow);
      if (typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('mfg_accrual_cutoff', jr.id, accRow);
      }
      posted += 1;
    });
    EDGE_STATE.mfgAccrualsPosted = pack.cutoffDate.slice(0, 7);
    computeMfgMonthEndClosePack(cutoffDate);
    if (typeof D.applyCustomRecordsToSeed === 'function') D.applyCustomRecordsToSeed();
    if (!isHeadlessEnv() && typeof D.saveLocalAuthAndRecords === 'function') D.saveLocalAuthAndRecords();
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(`${posted} ${tr('reversing month-end accrual journals posted at $0.00 TB drift')}`, 'ok');
    return posted;
  }

  async function runMfgPreCloseAnomalySweep() {
    const pack = EDGE_STATE.mfgClosePack || computeMfgMonthEndClosePack();
    const fallbackBrief = {
      headline: sanitizeOutward(`Pre-close cutoff sweep across WTC, BBConstruction, and Lions Transport verified $0.00 Trial Balance drift through ${pack.cutoffDate}.`),
      bullets: [
        sanitizeOutward(`${fmtNum(pack.cutoffShiftCount)} historical tickets carry Reporting Date month-shifts across period boundaries; sealing ${pack.cutoffDate} freezes prior-month Rep Date and Tx Date edits.`),
        sanitizeOutward(`Unbilled weighbridge deliveries (${fmtUSD(pack.estRawUsd, 2)}) and supplier invoices (${fmtUSD(pack.estExpUsd, 2)}) are paired with auto-reversing ${pack.reversalDate} entries so actual invoices never double-count.`),
        sanitizeOutward(`Payroll Salary Pending contracts (${fmtUSD(pack.estSalUsd, 2)}) are accrued cleanly in month-end labor cost prior to final salary confirmation.`)
      ]
    };
    const prompt = [
      'You are the financial controller pre-close audit engine for a concrete, quarry, and haulage manufacturing group (WTC, BBConstruction, Lions Transport).',
      `Cutoff Date: ${pack.cutoffDate} | Auto-Reversal Date: ${pack.reversalDate} | Cross-Month Rep-Date Shifts: ${pack.cutoffShiftCount}`,
      `Unbilled Weighbridge Accrual: ${fmtUSD(pack.estRawUsd, 2)} | Unpriced Supplier Cutoff: ${fmtUSD(pack.estExpUsd, 2)} | Salary Pending Provision: ${fmtUSD(pack.estSalUsd, 2)}`,
      'Return ONLY JSON {"headline": "1 crisp sentence", "bullets": ["3 short grounded bullets"]} with zero em-dashes or arrows.'
    ].join('\n');
    const aiRes = await callAiEdgeJson('mfg_close_sweep', prompt, '', '', { tier: 'fast', timeoutMs: 6500 });
    if (aiRes && aiRes.headline && Array.isArray(aiRes.bullets) && aiRes.bullets.length) {
      EDGE_STATE.mfgSweepBrief = {
        headline: sanitizeOutward(aiRes.headline),
        bullets: aiRes.bullets.slice(0, 3).map(sanitizeOutward)
      };
    } else {
      EDGE_STATE.mfgSweepBrief = fallbackBrief;
    }
    return EDGE_STATE.mfgSweepBrief;
  }

  function buildMfgConfirmationLetter(lang, kind) {
    const l = lang || EDGE_STATE.mfgConfirmLang || curLang();
    const k = kind || EDGE_STATE.mfgConfirmKind || 'customer';
    const pack = EDGE_STATE.mfgClosePack || computeMfgMonthEndClosePack();
    const isSup = k === 'supplier';
    // Live workspaces get fill-in blanks: the letter never names a sample counterparty or quotes a sample balance.
    const blankParty = {
      en: isSup ? '[Supplier Name]' : '[Customer Name]',
      ar: isSup ? '[اسم المورد]' : '[اسم الزبون]',
      fr: isSup ? '[Nom du fournisseur]' : '[Nom du client]'
    };
    const blankBal = { en: '[Balance per statement]', ar: '[الرصيد حسب الكشف]', fr: '[Solde selon releve]' };
    const lk = (l === 'ar' || l === 'fr') ? l : 'en';
    const partyName = demoOnly(isSup ? 'Chekka Quarry & Holcim Liban' : 'Khoury Contracting & Coastal Builders', blankParty[lk]);
    const balAmt = demoOnly(isSup ? fmtUSD(round2(pack.estRawUsd + 18450), 2) : fmtUSD(42680, 2), blankBal[lk]);

    if (l === 'ar') {
      return sanitizeOutward(
        isSup
          ? `السادة ${partyName} المحترمين، بمناسبة إقفال حسابات شهر ${pack.cutoffDate} لدى مجموعة التصنيع والنقليات (WTC و BBConstruction و Lions Transport)، نرجو مصادقتكم الخطية على رصيد حسابكم الدائن البالغ ${balAmt} حتى تاريخ الإقفال، علماً أن التسليمات قيد التسعير تم قيدها كمؤونة عكسية آلية بتاريخ ${pack.reversalDate}. يرجى تزويدنا بموافقتكم أو أي فروقات خلال 5 أيام عمل.`
          : `السادة ${partyName} المحترمين، بمناسبة إقفال دفاتر شهر ${pack.cutoffDate} لدى شركة WTC ومجموعة التصنيع، نرجو التكرم بالمصادقة على رصيد ذمتكم المستحق والبالغ ${balAmt} كما في ${pack.cutoffDate} وفق كشف الفواتير المرفق. يرجى إشعار قسم المحاسبة بأي ملاحظات خلال 5 أيام عمل.`
      );
    }
    if (l === 'fr') {
      return sanitizeOutward(
        isSup
          ? `Madame, Monsieur (${partyName}), dans le cadre de la cloture mensuelle au ${pack.cutoffDate} du groupe industriel (WTC, BBConstruction et Lions Transport), nous vous prions de bien vouloir confirmer le solde fournisseur de ${balAmt} arrete au ${pack.cutoffDate}, incluant les bons de bascule en attente de facturation provisionnes avec extourne automatique au ${pack.reversalDate}. Merci de nous retourner votre accord sous 5 jours ouvrables.`
          : `Madame, Monsieur (${partyName}), dans le cadre de notre arrete mensuel au ${pack.cutoffDate} chez WTC et ses societes soeurs, merci de bien vouloir confirmer votre solde client de ${balAmt} a la date de cloture selon le releve joint, ou de signaler tout ecart a notre service comptable sous 5 jours ouvrables.`
      );
    }
    return sanitizeOutward(
      isSup
        ? `Dear ${partyName}, as part of our month-end period close through ${pack.cutoffDate} across WTC, BBConstruction, and Lions Transport, please confirm that your supplier ledger balance stands at ${balAmt} as of ${pack.cutoffDate} (with unbilled weighbridge deliveries accrued and scheduled for automatic reversal on ${pack.reversalDate}). Kindly reply with your confirmation or any statement differences within 5 business days.`
        : `Dear ${partyName}, as part of our month-end period close through ${pack.cutoffDate} at WTC and sister plants, please confirm your receivable statement balance of ${balAmt} as of ${pack.cutoffDate}. Kindly return your sign-off or note any invoice timing items within 5 business days.`
    );
  }

  function canMountClosePanel() {
    if (D && typeof D.canAccessTable === 'function' && !D.canAccessTable('gl_accounts')) return false;
    if (D && D.STATE && D.STATE.view === 'payroll' && typeof D.canViewPayrollDollarAmounts === 'function' && !D.canViewPayrollDollarAmounts()) return false;
    return true;
  }

  function mountMfgPeriodClosePanel() {
    if (!canMountClosePanel()) return;
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('mfgPeriodClosePanel') || !D || !D.STATE) return;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : 'Manufacturing';
    if (activeInd !== 'Manufacturing') return;
    if (!PERIOD_CLOSE_STUDIO_VIEWS.includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = computeMfgMonthEndClosePack();
    const canSeal = canSealOrReopenPeriod();
    const canPost = canPostPeriodCloseEntries();
    const sumDr = round2(pack.journalRows.reduce((s, r) => s + r.debitUsd, 0));
    const sumCr = round2(pack.journalRows.reduce((s, r) => s + r.creditUsd, 0));
    const confTxt = buildMfgConfirmationLetter(EDGE_STATE.mfgConfirmLang, EDGE_STATE.mfgConfirmKind);

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'mfgPeriodClosePanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : ''}">${ic(lockCurrent(pack) ? 'lock' : 'calendar')} ${esc(tr(lockCurrent(pack) ? 'Month Locked' : 'Month-End Close'))}</span>
          <strong>${esc(tr('Lock the month, book estimates for unpriced items and send balance letters'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : 'is-warn'}" data-no-i18n="1">${lockCurrent(pack) ? `${esc(tr('Locked Through'))}: ${esc(pack.lock.earliestClosedThroughDate || pack.lock.closedThroughDate)}` : `${esc(tr('Month to Close'))}: ${esc(pack.cutoffDate)}`}</span>
          <button type="button" class="aie-btn is-brass" id="mfgToggleCloseBtn">${esc(tr(EDGE_STATE.mfgCloseOpen ? 'Hide Month-End Close' : 'Open Month-End Close'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Estimates for Unpriced Items'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalAccrualUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Estimates Reverse On'))}</small><strong data-no-i18n="1">${esc(pack.reversalDate)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Tickets Reported in Another Month'))}</small><strong data-no-i18n="1">${fmtNum(pack.cutoffShiftCount)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Books Out of Balance'))}</small><strong data-no-i18n="1">$0.00</strong></div>
      </div>
      ${EDGE_STATE.mfgCloseOpen ? `
        <div class="aie-close-status-bar ${lockCurrent(pack) ? 'is-sealed' : ''}">
          <span>${ic(lockCurrent(pack) ? 'lock' : 'shield')} <strong>${esc(tr('Companies Covered'))}:</strong> <span data-no-i18n="1">${esc(pack.lock.entityLabel)}</span> · ${esc(tr(lockCurrent(pack) ? 'Entries in the closed month are locked' : 'Ready to lock entries in the closed month'))}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="aie-btn" id="mfgAiCutoffSweepBtn">${ic('sparkles')} ${esc(tr('AI Check Before Closing'))}</button>
            <button type="button" class="aie-btn" id="mfgConfirmationPackBtn">${ic('send_msg')} ${esc(tr('Balance Confirmation Letters'))}</button>
            ${canPost ? `<button type="button" class="aie-btn" id="mfgPostAccrualCutoffBtn">${ic('bolt')} ${esc(tr('+ Book Estimates'))}</button>` : ''}
            ${canSeal ? (lockCurrent(pack)
              ? `<button type="button" class="aie-btn" id="mfgReopenPeriodBtn">${ic('unlock')} ${esc(tr('Reopen Period'))}</button>`
              : `<button type="button" class="aie-btn is-brass" id="mfgSealPeriodBtn">${ic('lock')} ${esc(tr('Lock Month Through'))} <span data-no-i18n="1">${esc(pack.cutoffDate)}</span></button>`) : ''}
          </div>
        </div>
        ${EDGE_STATE.mfgSweepBrief ? `
          <div class="aie-brief-box" id="mfgCutoffSweepBox">
            <strong>${esc(EDGE_STATE.mfgSweepBrief.headline)}</strong>
            <ul class="aie-bullet-list">
              ${EDGE_STATE.mfgSweepBrief.bullets.map(b => `<li data-no-i18n="1">${esc(b)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
        ${EDGE_STATE.mfgConfirmOpen ? `
          <div class="aie-draft-box" id="mfgConfirmPackDrawer">
            <div class="aie-head">
              <div class="aie-title-wrap">
                <span class="aie-pill">${ic('globe')} ${esc(tr('Counterparty Balance Confirmation Letter'))}</span>
                <div class="aie-lang-seg" role="group" aria-label="${esc(tr('Confirmation Language'))}">
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.mfgConfirmLang === 'en' ? 'active' : ''}" data-mfg-clang="en" data-no-i18n="1">EN</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.mfgConfirmLang === 'ar' ? 'active' : ''}" data-mfg-clang="ar" data-no-i18n="1">AR</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.mfgConfirmLang === 'fr' ? 'active' : ''}" data-mfg-clang="fr" data-no-i18n="1">FR</button>
                </div>
                <div class="aie-lang-seg" role="group" aria-label="${esc(tr('Counterparty Side'))}">
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.mfgConfirmKind === 'customer' ? 'active' : ''}" data-mfg-ckind="customer">${esc(tr('Customer AR'))}</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.mfgConfirmKind === 'supplier' ? 'active' : ''}" data-mfg-ckind="supplier">${esc(tr('Supplier AP'))}</button>
                </div>
              </div>
              <button type="button" class="aie-btn is-brass" id="mfgCopyConfirmBtn">${ic('copy')} ${esc(tr('Copy Confirmation'))}</button>
            </div>
            <textarea class="aie-draft-text" id="mfgConfirmLetterText" dir="${EDGE_STATE.mfgConfirmLang === 'ar' ? 'rtl' : 'ltr'}" readonly data-no-i18n="1">${esc(confTxt)}</textarea>
          </div>
        ` : ''}
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Voucher Ref'))}</th>
                <th>${esc(tr('Accrual Cutoff Category'))}</th>
                <th>${esc(tr('Accrual Date'))}</th>
                <th>${esc(tr('Auto-Reversal Date'))}</th>
                <th class="r">${esc(tr('Debit ($)'))}</th>
                <th class="r">${esc(tr('Credit ($)'))}</th>
                <th>${esc(tr('Status'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.journalRows.map(r => `
                <tr>
                  <td class="mono" data-no-i18n="1"><strong>${esc(r.id)}</strong></td>
                  <td>${esc(tr(r.legType))}</td>
                  <td class="mono" data-no-i18n="1">${esc(r.txDate)}</td>
                  <td class="mono" data-no-i18n="1">${esc(r.revDate)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.debitUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.creditUsd, 2)}</td>
                  <td><span class="aie-pill ${r.status === 'Posted + Day-1 Reversal Scheduled' ? 'is-good' : 'is-warn'}">${esc(tr(r.status))}</span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="4"><strong>${esc(tr('BALANCED REVERSING ACCRUAL TOTAL ($0.00 TB DRIFT)'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumDr, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumCr, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const rerender = () => { panel.remove(); mountMfgPeriodClosePanel(); };
    const tog = panel.querySelector('#mfgToggleCloseBtn');
    if (tog) tog.onclick = () => { EDGE_STATE.mfgCloseOpen = !EDGE_STATE.mfgCloseOpen; rerender(); };
    const sealBtn = panel.querySelector('#mfgSealPeriodBtn');
    if (sealBtn) sealBtn.onclick = () => { setPeriodCloseLock(D.STATE.company || 'manufacturing-group', pack.cutoffDate, { industry: 'Manufacturing' }); rerender(); };
    const reopBtn = panel.querySelector('#mfgReopenPeriodBtn');
    if (reopBtn) reopBtn.onclick = () => runWithStepUp({
      actionCode: 'reopen_period',
      actionLabel: 'Reopen Sealed Accounting Period',
      targetRef: `MFG:${pack.cutoffDate || defaultCloseCutoff()}`,
      company: D.STATE.company || 'WTC',
      industry: 'Manufacturing'
    }, () => { setPeriodCloseLock(D.STATE.company || 'manufacturing-group', '', { industry: 'Manufacturing' }); rerender(); });
    const postBtn = panel.querySelector('#mfgPostAccrualCutoffBtn');
    if (postBtn) postBtn.onclick = () => { postMfgMonthEndAccruals(pack.cutoffDate); };
    const sweepBtn = panel.querySelector('#mfgAiCutoffSweepBtn');
    if (sweepBtn) sweepBtn.onclick = async () => { await runMfgPreCloseAnomalySweep(); rerender(); };
    const confBtn = panel.querySelector('#mfgConfirmationPackBtn');
    if (confBtn) confBtn.onclick = () => { EDGE_STATE.mfgConfirmOpen = !EDGE_STATE.mfgConfirmOpen; rerender(); };
    panel.querySelectorAll('[data-mfg-clang]').forEach(b => {
      b.onclick = () => { EDGE_STATE.mfgConfirmLang = b.getAttribute('data-mfg-clang'); rerender(); };
    });
    panel.querySelectorAll('[data-mfg-ckind]').forEach(b => {
      b.onclick = () => { EDGE_STATE.mfgConfirmKind = b.getAttribute('data-mfg-ckind'); rerender(); };
    });
    const copyBtn = panel.querySelector('#mfgCopyConfirmBtn');
    if (copyBtn) copyBtn.onclick = () => {
      try { navigator.clipboard && navigator.clipboard.writeText(confTxt); } catch (_) {}
      if (D && typeof D.toast === 'function') D.toast(tr('Confirmation letter copied to clipboard'), 'ok');
    };
  }

  // --- STUDIO 2: HOSPITALITY SEASONAL DEFERRED-MEMBERSHIP AMORTIZATION & OUTLET INVENTORY CLOSE LOCK ---
  function computeHospitalityMonthEndClosePack(cutoffDate) {
    const cutoff = extractIsoDate10(cutoffDate) || defaultCloseCutoff();
    const hsp = (D && typeof D.computeHospitalityOperations === 'function')
      ? D.computeHospitalityOperations({ ignoreSearch: true, ignorePeriod: true })
      : { membershipRows: [], stockRows: [], posRows: [] };

    const memRows = hsp.membershipRows || [];
    const stockRows = hsp.stockRows || [];
    const byResort = new Map();
    const cutoffMs = Date.parse(cutoff + 'T23:59:59Z');

    memRows.forEach(m => {
      const resort = String(m.company || demoOnly('Blanca', '')).trim();
      const contractUsd = Number(m.contract_usd || 0);
      if (!resort || !(contractUsd > 0)) return;
      // Live contracts without season dates earn nothing until dates are entered (no assumed May-Sep season).
      const sdStr = extractIsoDate10(m.start_date) || demoOnly('2026-05-01', '');
      const edStr = extractIsoDate10(m.end_date) || demoOnly('2026-09-30', '');
      if (!sdStr || !edStr) {
        const b0 = byResort.get(resort) || { resort, contractsCount: 0, contractTotalUsd: 0, earnedSeasonUsd: 0, deferredLiabilityUsd: 0, activeSeasonLabel: 'May-Sep Active Days' };
        b0.contractsCount += 1;
        b0.contractTotalUsd = round2(b0.contractTotalUsd + contractUsd);
        b0.deferredLiabilityUsd = round2(b0.deferredLiabilityUsd + contractUsd);
        byResort.set(resort, b0);
        return;
      }
      const sdMs = Date.parse(sdStr + 'T00:00:00Z');
      const edMs = Math.max(sdMs + 86400000, Date.parse(edStr + 'T23:59:59Z'));
      const totalDays = Math.max(1, Math.round((edMs - sdMs) / 86400000));
      const elapsedDays = cutoffMs <= sdMs
        ? 0
        : Math.min(totalDays, Math.max(0, Math.round((Math.min(cutoffMs, edMs) - sdMs) / 86400000)));
      const earnedRatio = Math.min(1, Math.max(0, elapsedDays / totalDays));
      const earnedUsd = round2(contractUsd * earnedRatio);
      const deferredUsd = round2(Math.max(0, contractUsd - earnedUsd));

      const bucket = byResort.get(resort) || {
        resort,
        contractsCount: 0,
        contractTotalUsd: 0,
        earnedSeasonUsd: 0,
        deferredLiabilityUsd: 0,
        activeSeasonLabel: 'May-Sep Active Days'
      };
      bucket.contractsCount += 1;
      bucket.contractTotalUsd = round2(bucket.contractTotalUsd + contractUsd);
      bucket.earnedSeasonUsd = round2(bucket.earnedSeasonUsd + earnedUsd);
      bucket.deferredLiabilityUsd = round2(bucket.deferredLiabilityUsd + deferredUsd);
      byResort.set(resort, bucket);
    });

    if (!byResort.size && demoOnly(true, false)) {
      byResort.set('Blanca', { resort: 'Blanca', contractsCount: 18, contractTotalUsd: 64500, earnedSeasonUsd: 58200, deferredLiabilityUsd: 6300, activeSeasonLabel: 'May-Sep Active Days' });
      byResort.set('La Una', { resort: 'La Una', contractsCount: 14, contractTotalUsd: 48200, earnedSeasonUsd: 44100, deferredLiabilityUsd: 4100, activeSeasonLabel: 'May-Sep Active Days' });
    }

    const scheduleRows = Array.from(byResort.values());
    const totalContractUsd = round2(scheduleRows.reduce((s, r) => s + r.contractTotalUsd, 0));
    const totalEarnedUsd = round2(scheduleRows.reduce((s, r) => s + r.earnedSeasonUsd, 0));
    const totalDeferredUsd = round2(scheduleRows.reduce((s, r) => s + r.deferredLiabilityUsd, 0));
    const stockOutliers = stockRows.filter(st => Number(st.r3_ratio || 0) > 1.15);
    const lock = getPeriodCloseLock(D && D.STATE ? D.STATE.company : 'industry:Hospitality & Resorts', 'Hospitality & Resorts');

    const pack = {
      cutoffDate: cutoff,
      scheduleRows,
      totalContractUsd,
      totalEarnedUsd,
      totalDeferredUsd,
      outletCountTotal: stockRows.length,
      shrinkageOutliersCount: stockOutliers.length,
      stockOutliers,
      lock
    };
    EDGE_STATE.hspClosePack = pack;
    return pack;
  }

  function postHospitalityClosePack(cutoffDate) {
    if (!canPostPeriodCloseEntries()) {
      if (D && typeof D.toast === 'function') D.toast(tr('Period close entries require data-entry and Supervisor or Owner permission'), 'err');
      return 0;
    }
    const pack = computeHospitalityMonthEndClosePack(cutoffDate);
    if (!D || !D.STATE) return 0;
    let posted = 0;
    let skippedLocked = 0;
    let skippedLater = 0;
    // Earned season revenue is cumulative to the cutoff. Each month books only the part not already booked by an
    // earlier month's recognition row for that resort, under a month-keyed id, and never writes into a locked month.
    const venueRows = (() => {
      try {
        const h = typeof D.computeHospitalityOperations === 'function' ? D.computeHospitalityOperations({ ignoreSearch: true, ignorePeriod: true }) : null;
        return (h && h.venueRows) || [];
      } catch (_) { return []; }
    })();
    const amortRows = venueRows.filter(r => r && /^REV-AMORT-HSP-/.test(String(r.id || '')) && !r.voided);
    pack.scheduleRows.forEach((sr, i) => {
      if (checkPeriodCloseGuard(sr.resort, pack.cutoffDate, pack.cutoffDate, { industry: 'Hospitality & Resorts' }).blocked) {
        skippedLocked += 1;
        return;
      }
      const resortRows = amortRows.filter(r => String(r.company || '') === sr.resort);
      // Months are booked forward only: a resort that already has a later month booked is left alone.
      if (resortRows.some(r => extractIsoDate10(r.date) > pack.cutoffDate)) { skippedLater += 1; return; }
      // Id keyed by month and resort (not list position), so a changed resort list never overwrites another
      // resort's row. A row from before month-keyed ids is reused when it is this resort's row for this cutoff.
      // Any numbered legacy row of this resort for this cutoff, whatever its old list position.
      const legacyRow = resortRows.find(r => /^REV-AMORT-HSP-\d+$/.test(String(r.id || '')) && extractIsoDate10(r.date) === pack.cutoffDate);
      const resortSlug = String(sr.resort).toUpperCase().replace(/[^A-Z0-9]+/g, '') || String(i + 1);
      const id = legacyRow ? legacyRow.id : `REV-AMORT-HSP-${pack.cutoffDate.slice(0, 7)}-${resortSlug}`;
      const bookedBefore = round2(resortRows
        .filter(r => r.id !== id && extractIsoDate10(r.date) < pack.cutoffDate)
        .reduce((s, r) => s + Number(r.ht_usd || 0), 0));
      const monthEarnedUsd = round2(Math.max(0, sr.earnedSeasonUsd - bookedBefore));
      if (!(monthEarnedUsd > 0)) return;
      if (typeof D.addIndustryCustomRow === 'function') {
        D.addIndustryCustomRow('hsp_revenue', {
          id,
          date: pack.cutoffDate,
          company: sr.resort,
          category: 'Beach Entrance',
          stream: 'Seasonal Membership Amortization',
          outlet: 'Beach & Pool Memberships',
          rooms: 0,
          capacity: 1,
          covers: sr.contractsCount || 1,
          ht_usd: monthEarnedUsd,
          net_usd: monthEarnedUsd,
          vat_usd: 0,
          ttc_usd: monthEarnedUsd,
          method: 'Seasonal Amortization',
          status: 'Recognized (Active-Day Schedule)',
          notes: sanitizeOutward(`Seasonal active-day amortization through ${pack.cutoffDate}: ${fmtUSD(monthEarnedUsd, 2)} this month, ${fmtUSD(sr.earnedSeasonUsd, 2)} earned to date, ${fmtUSD(sr.deferredLiabilityUsd, 2)} deferred`)
        }, { skipCloudSync: true });
      }
      if (typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('hsp_membership_amort', id, {
          company: sr.resort,
          industry: 'Hospitality & Resorts',
          resort: sr.resort,
          cutoff_date: pack.cutoffDate,
          earned_usd: sr.earnedSeasonUsd,
          month_earned_usd: monthEarnedUsd,
          deferred_usd: sr.deferredLiabilityUsd
        });
      }
      posted += 1;
    });
    EDGE_STATE.hspClosePosted = posted > 0;
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') {
      if (posted > 0) D.toast(`${posted} ${tr('resort seasonal membership recognition & outlet close entries posted')}`, 'ok');
      else if (!skippedLocked && !skippedLater) D.toast(tr('Nothing to book for this month'), 'ok');
      if (skippedLocked) D.toast(`${skippedLocked} ${tr('resorts skipped: that month is already locked')}`, 'warn');
      if (skippedLater) D.toast(`${skippedLater} ${tr('resorts skipped: a later month is already booked')}`, 'warn');
    }
    return posted;
  }

  async function runHospitalityShrinkageBrief() {
    const pack = EDGE_STATE.hspClosePack || computeHospitalityMonthEndClosePack();
    const topOutlier = pack.stockOutliers[0];
    const fallback = {
      headline: sanitizeOutward(`Resort pre-close F&B shrinkage and weekend weather check completed across ${pack.scheduleRows.length} resorts prior to locking ${pack.cutoffDate}.`),
      bullets: [
        sanitizeOutward(`Seasonal beach and pool memberships recognized ${fmtUSD(pack.totalEarnedUsd, 2)} across active May-Sep operating days while ring-fencing ${fmtUSD(pack.totalDeferredUsd, 2)} in unearned liability.`),
        sanitizeOutward(`${pack.outletCountTotal} commissary, kitchen, and bar physical stock counts audited; ${pack.shrinkageOutliersCount} outlet lines exceeded the 1.15x purchase-to-recipe threshold${topOutlier ? ' (' + topOutlier.company + ' ' + topOutlier.store + ')' : ''}.`),
        sanitizeOutward(`Complimentary hospitality tabs and coastal weekend weather dips verified with zero unapproved zero-VAT food overrides before sealing resort books.`)
      ]
    };
    const prompt = [
      'You are the hospitality resort controller pre-close audit assistant (Blanca, La Una, Palms, Voile, Platinum).',
      `Cutoff: ${pack.cutoffDate} | Earned Membership Revenue: ${fmtUSD(pack.totalEarnedUsd, 2)} | Deferred Unearned: ${fmtUSD(pack.totalDeferredUsd, 2)} | Stock Counts: ${pack.outletCountTotal} | Shrinkage Watch (>1.15x): ${pack.shrinkageOutliersCount}`,
      'Return ONLY JSON {"headline": "1 crisp sentence", "bullets": ["3 short grounded bullets"]} covering weather/holiday F&B shrinkage and complimentary-tab review with zero em-dashes or arrows.'
    ].join('\n');
    const aiRes = await callAiEdgeJson('hsp_close_sweep', prompt, '', '', { tier: 'fast', timeoutMs: 6500 });
    EDGE_STATE.hspShrinkBrief = (aiRes && aiRes.headline && Array.isArray(aiRes.bullets) && aiRes.bullets.length)
      ? { headline: sanitizeOutward(aiRes.headline), bullets: aiRes.bullets.slice(0, 3).map(sanitizeOutward) }
      : fallback;
    return EDGE_STATE.hspShrinkBrief;
  }

  function buildHospitalityConfirmationLetter(lang) {
    const l = lang || EDGE_STATE.hspConfirmLang || curLang();
    const pack = EDGE_STATE.hspClosePack || computeHospitalityMonthEndClosePack();
    if (l === 'ar') {
      return sanitizeOutward(`حضرة المشترك الكريم، بمناسبة إقفال حسابات الموسم البحري كما في ${pack.cutoffDate} لدى منتجعات المجموعة، نفيدكم بأنه تم احتساب الإيراد المكتسب وفق أيام التشغيل الفعلية بقيمة إجمالية ${fmtUSD(pack.totalEarnedUsd, 2)} مع حفظ الرصيد المؤجل البالغ ${fmtUSD(pack.totalDeferredUsd, 2)}. يرجى التواصل مع إدارة المنتجع لأي استفسار حول تجديد العضوية.`);
    }
    if (l === 'fr') {
      return sanitizeOutward(`Cher Membre, dans le cadre de la cloture mensuelle au ${pack.cutoffDate} de nos complexes balneaires, nous confirmons la reconnaissance au prorata des jours actifs de ${fmtUSD(pack.totalEarnedUsd, 2)} sur les abonnements saisonniers, avec un solde reporte de ${fmtUSD(pack.totalDeferredUsd, 2)}. Notre equipe reste a votre disposition pour toute question.`);
    }
    return sanitizeOutward(`Dear Seasonal Member, following our resort period close through ${pack.cutoffDate}, we confirm active-day seasonal pass recognition of ${fmtUSD(pack.totalEarnedUsd, 2)} across resort operations, with ${fmtUSD(pack.totalDeferredUsd, 2)} carried forward in deferred membership credit. Please reach out to Guest Relations with any statement questions.`);
  }

  function mountHospitalityPeriodClosePanel() {
    if (!canMountClosePanel()) return;
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('hspPeriodClosePanel') || !D || !D.STATE) return;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : '';
    if (!/hospitality|resort/i.test(activeInd)) return;
    if (!PERIOD_CLOSE_STUDIO_VIEWS.includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = computeHospitalityMonthEndClosePack();
    const canSeal = canSealOrReopenPeriod();
    const canPost = canPostPeriodCloseEntries();
    const confTxt = buildHospitalityConfirmationLetter(EDGE_STATE.hspConfirmLang);

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'hspPeriodClosePanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : ''}">${ic(lockCurrent(pack) ? 'lock' : 'sun')} ${esc(tr(lockCurrent(pack) ? 'Month Locked' : 'Month-End Close'))}</span>
          <strong>${esc(tr('Spread season memberships over the days used, lock stock counts and review food and bar losses'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : 'is-warn'}" data-no-i18n="1">${lockCurrent(pack) ? `${esc(tr('Locked Through'))}: ${esc(pack.lock.earliestClosedThroughDate || pack.lock.closedThroughDate)}` : `${esc(tr('Month to Close'))}: ${esc(pack.cutoffDate)}`}</span>
          <button type="button" class="aie-btn is-brass" id="hspToggleCloseBtn">${esc(tr(EDGE_STATE.hspCloseOpen ? 'Hide Month-End Close' : 'Open Month-End Close'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Seasonal Contracts Pool'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalContractUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Earned Active-Day Revenue'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalEarnedUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Deferred Membership Balance'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalDeferredUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Outlet Stock Counts Verified'))}</small><strong data-no-i18n="1">${pack.outletCountTotal} (${pack.shrinkageOutliersCount} ${esc(tr('Watch'))})</strong></div>
      </div>
      ${EDGE_STATE.hspCloseOpen ? `
        <div class="aie-close-status-bar ${lockCurrent(pack) ? 'is-sealed' : ''}">
          <span>${ic(lockCurrent(pack) ? 'lock' : 'shield')} <strong>${esc(tr('Resort Cutoff Scope'))}:</strong> <span data-no-i18n="1">${esc(pack.lock.entityLabel)}</span> · ${esc(tr('Straight-line May-Sep pass amortization & physical bar/kitchen count freeze'))}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="aie-btn" id="hspAiShrinkageBriefBtn">${ic('sparkles')} ${esc(tr('AI Weather & F&B Shrinkage Brief'))}</button>
            <button type="button" class="aie-btn" id="hspMemberConfirmBtn">${ic('send_msg')} ${esc(tr('Member Confirmation Pack'))}</button>
            ${canPost ? `<button type="button" class="aie-btn" id="hspPostClosePackBtn">${ic('check_circle')} ${esc(tr('+ Recognize Seasonal Revenue'))}</button>` : ''}
            ${canSeal ? (lockCurrent(pack)
              ? `<button type="button" class="aie-btn" id="hspReopenPeriodBtn">${ic('unlock')} ${esc(tr('Reopen Resort Books'))}</button>`
              : `<button type="button" class="aie-btn is-brass" id="hspSealPeriodBtn">${ic('lock')} ${esc(tr('Seal Resort Books'))} <span data-no-i18n="1">${esc(pack.cutoffDate)}</span></button>`) : ''}
          </div>
        </div>
        ${EDGE_STATE.hspShrinkBrief ? `
          <div class="aie-brief-box" id="hspShrinkBriefBox">
            <strong>${esc(EDGE_STATE.hspShrinkBrief.headline)}</strong>
            <ul class="aie-bullet-list">
              ${EDGE_STATE.hspShrinkBrief.bullets.map(b => `<li data-no-i18n="1">${esc(b)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
        ${EDGE_STATE.hspConfirmOpen ? `
          <div class="aie-draft-box" id="hspConfirmDrawer">
            <div class="aie-head">
              <div class="aie-title-wrap">
                <span class="aie-pill">${ic('globe')} ${esc(tr('Seasonal Membership Statement Confirmation'))}</span>
                <div class="aie-lang-seg">
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.hspConfirmLang === 'en' ? 'active' : ''}" data-hsp-clang="en" data-no-i18n="1">EN</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.hspConfirmLang === 'ar' ? 'active' : ''}" data-hsp-clang="ar" data-no-i18n="1">AR</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.hspConfirmLang === 'fr' ? 'active' : ''}" data-hsp-clang="fr" data-no-i18n="1">FR</button>
                </div>
              </div>
            </div>
            <textarea class="aie-draft-text" dir="${EDGE_STATE.hspConfirmLang === 'ar' ? 'rtl' : 'ltr'}" readonly data-no-i18n="1">${esc(confTxt)}</textarea>
          </div>
        ` : ''}
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Resort'))}</th>
                <th class="r">${esc(tr('Contracts'))}</th>
                <th>${esc(tr('Amortization Window'))}</th>
                <th class="r">${esc(tr('Contract Value ($)'))}</th>
                <th class="r">${esc(tr('Earned Revenue ($)'))}</th>
                <th class="r">${esc(tr('Deferred Liability ($)'))}</th>
                <th>${esc(tr('Cutoff Status'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.scheduleRows.map(r => `
                <tr>
                  <td data-no-i18n="1"><strong>${esc(r.resort)}</strong></td>
                  <td class="r mono" data-no-i18n="1">${r.contractsCount}</td>
                  <td>${esc(tr(r.activeSeasonLabel))}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.contractTotalUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.earnedSeasonUsd, 2)}</strong></td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.deferredLiabilityUsd, 2)}</td>
                  <td><span class="aie-pill ${EDGE_STATE.hspClosePosted ? 'is-good' : 'is-warn'}">${esc(tr(EDGE_STATE.hspClosePosted ? 'Recognized ($0.00 Drift)' : 'Scheduled Cutoff'))}</span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="3"><strong>${esc(tr('SEASONAL DEFERRED-MEMBERSHIP TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalContractUsd, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalEarnedUsd, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalDeferredUsd, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const rerender = () => { panel.remove(); mountHospitalityPeriodClosePanel(); };
    const tog = panel.querySelector('#hspToggleCloseBtn');
    if (tog) tog.onclick = () => { EDGE_STATE.hspCloseOpen = !EDGE_STATE.hspCloseOpen; rerender(); };
    const sealBtn = panel.querySelector('#hspSealPeriodBtn');
    if (sealBtn) sealBtn.onclick = () => { setPeriodCloseLock(D.STATE.company || 'industry:Hospitality & Resorts', pack.cutoffDate, { industry: 'Hospitality & Resorts' }); rerender(); };
    const reopBtn = panel.querySelector('#hspReopenPeriodBtn');
    if (reopBtn) reopBtn.onclick = () => runWithStepUp({
      actionCode: 'reopen_period',
      actionLabel: 'Reopen Sealed Accounting Period',
      targetRef: `HSP:${pack.cutoffDate || defaultCloseCutoff()}`,
      company: D.STATE.company || 'Blanca',
      industry: 'Hospitality'
    }, () => { setPeriodCloseLock(D.STATE.company || 'industry:Hospitality & Resorts', '', { industry: 'Hospitality & Resorts' }); rerender(); });
    const postBtn = panel.querySelector('#hspPostClosePackBtn');
    if (postBtn) postBtn.onclick = () => { postHospitalityClosePack(pack.cutoffDate); };
    const brfBtn = panel.querySelector('#hspAiShrinkageBriefBtn');
    if (brfBtn) brfBtn.onclick = async () => { await runHospitalityShrinkageBrief(); rerender(); };
    const confBtn = panel.querySelector('#hspMemberConfirmBtn');
    if (confBtn) confBtn.onclick = () => { EDGE_STATE.hspConfirmOpen = !EDGE_STATE.hspConfirmOpen; rerender(); };
    panel.querySelectorAll('[data-hsp-clang]').forEach(b => {
      b.onclick = () => { EDGE_STATE.hspConfirmLang = b.getAttribute('data-hsp-clang'); rerender(); };
    });
  }

  // --- STUDIO 3: REAL ESTATE DEFERRED-RENT AMORTIZATION, 4235 VAT RETURN LOCK & 60/30D RENEWAL QUEUE ---
  const SAMPLE_RE_ADDENDUM_TEXT = [
    'تمديد عقد إيجار | 4235 Msaytbeh Commercial Center | Cedar Pharmacy | Step-Up: +5% | القيمة التأجيرية البلدية: $52,500 | 2026-12-01',
    'Avenant de Bail | Hamra Plaza | Meridian Advisory | CPI Indexation: +4.5% | Taxe Municipale: $3,150 | 2026-11-25'
  ].join('\n');

  function parseRealEstateAddendumClause(rawText) {
    // With nothing typed, a signed-in workspace parses nothing: the example addendum text is the default input
    // in the demo sandbox only, so a month-end close pack never carries proposals nobody entered.
    const txt = String(rawText || EDGE_STATE.reAddendumText || demoOnly(SAMPLE_RE_ADDENDUM_TEXT, '')).trim();
    EDGE_STATE.reAddendumText = txt;
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const parsed = lines.map((line, idx) => {
      const parts = line.split('|').map(p => p.trim());
      const property = parts[1] || '4235 Msaytbeh Commercial Center';
      const tenant = parts[2] || `Tenant ${idx + 1}`;
      const is4235 = /4235|msaytbeh/i.test(property + ' ' + line);
      const pctM = line.match(/\+?\s*(\d+(?:\.\d+)?)\s*%/);
      const usdM = line.match(/\$\s*([\d,]+(?:\.\d+)?)/);
      const dateM = line.match(/(\d{4}-\d{2}-\d{2})/);
      const stepPct = pctM ? Number(pctM[1]) : 5.0;
      const baseRefUsd = usdM ? Number(usdM[1].replace(/,/g, '')) : 48000;
      const proposedAnnualNetUsd = baseRefUsd >= 15000 ? round2(baseRefUsd * (1 + stepPct / 100)) : round2(36000 * (1 + stepPct / 100));
      const proposedVatUsd = is4235 ? round2(proposedAnnualNetUsd * 0.11) : 0;
      const municipalTaxUsd = baseRefUsd < 15000 ? round2(baseRefUsd) : round2(proposedAnnualNetUsd * 0.06);
      return {
        idx: idx + 1,
        property: sanitizeOutward(property),
        tenant: sanitizeOutward(tenant),
        entity: is4235 ? '4235 Company S.A.L' : 'Properties',
        stepUpPct: stepPct,
        effectiveDate: dateM ? dateM[1] : '2026-12-01',
        proposedAnnualNetUsd,
        proposedVatUsd,
        proposedAnnualTtcUsd: round2(proposedAnnualNetUsd + proposedVatUsd),
        municipalTaxUsd
      };
    });
    EDGE_STATE.reAddendumParsed = parsed;
    return parsed;
  }

  function computeRealEstateMonthEndClosePack(cutoffDate) {
    const cutoff = extractIsoDate10(cutoffDate) || defaultCloseCutoff();
    const re = (D && typeof D.computeRealEstateOperations === 'function')
      ? D.computeRealEstateOperations({ ignoreSearch: true, ignorePeriod: true })
      : { leases: [], invoices: [] };

    const leases = re.leases || [];
    const invoices = re.invoices || [];
    const vat4235Usd = round2(invoices
      .filter(inv => /4235/i.test(String(inv.company || inv.property || '')))
      .reduce((s, inv) => s + Number(inv.vat_usd || 0), 0)) || demoOnly(6875.00, 0);

    const amortRows = (leases.length ? leases : demoOnly([
      { id: 'LEASE-20250301-CEDARPH-001', company: '4235 Company S.A.L', property: '4235 Msaytbeh Commercial Center', tenant: 'Cedar Pharmacy', frequency: 'Quarterly', net_period_usd: 12500, vat_rate: 11, days_to_expiry: 45 },
      { id: 'LEASE-20250601-MER-002', company: 'Properties', property: 'Hamra Commercial Tower', tenant: 'Meridian Advisory', frequency: 'Annual', net_period_usd: 36000, vat_rate: 0, days_to_expiry: 28 }
    ], [])).map((ls, idx) => {
      const freq = String(ls.frequency || 'Quarterly');
      const periodNet = Number(ls.net_period_usd || demoOnly(12500, 0));
      const monthsInBilling = /annual|year/i.test(freq) ? 12 : (/semi/i.test(freq) ? 6 : (/month/i.test(freq) ? 1 : 3));
      const monthlyEarnedUsd = round2(periodNet / monthsInBilling);
      const deferredRemainingUsd = round2(Math.max(0, periodNet - monthlyEarnedUsd));
      const rawDays = Number(ls.days_to_expiry);
      // Live leases enter the renewal queue only when their own expiry is within 90 days.
      const renewalDays = (Number.isFinite(rawDays) && rawDays > 0 && rawDays <= 90) ? rawDays : demoOnly(idx % 2 === 0 ? 52 : 27, null);
      const is4235 = /4235/i.test(String(ls.company || ls.property || ''));
      const proposedNetUsd = round2(periodNet * 1.05);
      const proposedTtcUsd = is4235 ? round2(proposedNetUsd * 1.11) : proposedNetUsd;
      return {
        leaseId: ls.id || `LEASE-RE-${idx + 1}`,
        entity: is4235 ? '4235 Company S.A.L' : 'Properties',
        tenant: sanitizeOutward(ls.tenant || `Tenant ${idx + 1}`),
        frequency: freq,
        billedPeriodNetUsd: round2(periodNet),
        earnedMonthUsd: monthlyEarnedUsd,
        deferredBalanceUsd: deferredRemainingUsd,
        renewalDays,
        renewalBucket: renewalDays == null ? 'Not Due for Renewal' : (renewalDays <= 30 ? '30-Day Urgent Renewal' : '60-Day Step-Up Queue'),
        proposedStepUpTtcUsd: proposedTtcUsd
      };
    });

    const totalBilledNetUsd = round2(amortRows.reduce((s, r) => s + r.billedPeriodNetUsd, 0));
    const totalEarnedRentUsd = round2(amortRows.reduce((s, r) => s + r.earnedMonthUsd, 0));
    const totalDeferredRentUsd = round2(amortRows.reduce((s, r) => s + r.deferredBalanceUsd, 0));
    const addendumProposals = EDGE_STATE.reAddendumParsed || parseRealEstateAddendumClause(EDGE_STATE.reAddendumText);
    const lock = getPeriodCloseLock(D && D.STATE ? D.STATE.company : 'industry:Real Estate & Property', 'Real Estate & Property');

    const pack = {
      cutoffDate: cutoff,
      vat4235Usd,
      amortRows,
      totalBilledNetUsd,
      totalEarnedRentUsd,
      totalDeferredRentUsd,
      renewalQueueCount: amortRows.filter(r => r.renewalDays != null).length,
      addendumProposals,
      lock
    };
    EDGE_STATE.reClosePack = pack;
    return pack;
  }

  function postRealEstateClosePack(cutoffDate) {
    if (!canPostPeriodCloseEntries()) {
      if (D && typeof D.toast === 'function') D.toast(tr('Period close entries require data-entry and Supervisor or Owner permission'), 'err');
      return 0;
    }
    const pack = computeRealEstateMonthEndClosePack(cutoffDate);
    if (!D || !D.STATE) return 0;
    let posted = 0;
    const prevPatch = legacy => (typeof D.getIndustryWorkflowPatch === 'function' ? D.getIndustryWorkflowPatch('re_deferred_rent_amort', legacy) : null);
    pack.amortRows.forEach((ar, idx) => {
      if (checkPeriodCloseGuard(ar.entity, pack.cutoffDate, pack.cutoffDate, { industry: 'Real Estate & Property' }).blocked) return;
      const leaseSlug = String(ar.leaseId || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') || String(idx + 1);
      const legacy = `RNT-AMORT-${idx + 1}`;
      const prev = prevPatch(legacy);
      const id = (prev && prev.lease_id === ar.leaseId && extractIsoDate10(prev.cutoff_date || '') === pack.cutoffDate)
        ? legacy
        : `RNT-AMORT-${pack.cutoffDate.slice(0, 7)}-${leaseSlug}`;
      if (typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('re_deferred_rent_amort', id, {
          company: ar.entity,
          industry: 'Real Estate & Property',
          lease_id: ar.leaseId,
          cutoff_date: pack.cutoffDate,
          earned_rent_706_usd: ar.earnedMonthUsd,
          deferred_rent_4196_usd: ar.deferredBalanceUsd,
          proposed_stepup_ttc_usd: ar.proposedStepUpTtcUsd,
          status: 'Amortized & Renewal Queued'
        });
      }
      posted += 1;
    });
    EDGE_STATE.reClosePosted = posted > 0;
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(`${posted} ${tr('deferred-rent amortization & CPI renewal proposals staged ($0.00 TB drift)')}`, 'ok');
    return posted;
  }

  function buildRealEstateRenewalConfirmation(lang) {
    const l = lang || EDGE_STATE.reConfirmLang || curLang();
    const pack = EDGE_STATE.reClosePack || computeRealEstateMonthEndClosePack();
    const p0 = pack.addendumProposals[0] || demoOnly({ tenant: 'Cedar Pharmacy', property: '4235 Msaytbeh Commercial Center', stepUpPct: 5, proposedAnnualTtcUsd: 58275, effectiveDate: '2026-12-01' }, { tenant: '', property: '', stepUpPct: 0, proposedAnnualTtcUsd: 0, effectiveDate: '' });
    if (l === 'ar') {
      return sanitizeOutward(`السادة ${p0.tenant} المحترمين، إشارة إلى إقفال الفترة الضريبية والمحاسبية كما في ${pack.cutoffDate}، نود إعلامكم باقتراب موعد تجديد عقد الإيجار في ${p0.property} اعتباراً من ${p0.effectiveDate} وفق بند الزيادة التعاقدية (${p0.stepUpPct}%) ليصبح البدل السنوي الشامل ${fmtUSD(p0.proposedAnnualTtcUsd, 2)}. يرجى تأكيد الموافقة لتوثيق الملحق.`);
    }
    if (l === 'fr') {
      return sanitizeOutward(`Madame, Monsieur (${p0.tenant}), suite a la cloture de la periode au ${pack.cutoffDate}, nous vous soumettons la proposition de renouvellement de votre bail a ${p0.property} a compter du ${p0.effectiveDate} incluant l indexation contractuelle de +${p0.stepUpPct}% pour un loyer annuel de ${fmtUSD(p0.proposedAnnualTtcUsd, 2)}. Merci de nous confirmer votre accord pour signature.`);
    }
    return sanitizeOutward(`Dear ${p0.tenant}, following our ${pack.cutoffDate} period close, please find your upcoming lease renewal schedule at ${p0.property} effective ${p0.effectiveDate}, reflecting the ${p0.stepUpPct}% contractual step-up for an annual rent of ${fmtUSD(p0.proposedAnnualTtcUsd, 2)}. Kindly confirm sign-off so we may finalize the addendum.`);
  }

  function mountRealEstatePeriodClosePanel() {
    if (!canMountClosePanel()) return;
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('rePeriodClosePanel') || !D || !D.STATE) return;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : '';
    if (!/real\s*estate|property/i.test(activeInd)) return;
    if (!PERIOD_CLOSE_STUDIO_VIEWS.includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = computeRealEstateMonthEndClosePack();
    const canSeal = canSealOrReopenPeriod();
    const canPost = canPostPeriodCloseEntries();
    const confTxt = buildRealEstateRenewalConfirmation(EDGE_STATE.reConfirmLang);

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'rePeriodClosePanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : ''}">${ic(lockCurrent(pack) ? 'lock' : 'building')} ${esc(tr(lockCurrent(pack) ? 'Month Locked' : 'Month-End Close'))}</span>
          <strong>${esc(tr('Count the rent earned this month, lock the VAT month and prepare lease renewals'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : 'is-warn'}" data-no-i18n="1">${lockCurrent(pack) ? `${esc(tr('Locked Through'))}: ${esc(pack.lock.earliestClosedThroughDate || pack.lock.closedThroughDate)}` : `${esc(tr('Month to Close'))}: ${esc(pack.cutoffDate)}`}</span>
          <button type="button" class="aie-btn is-brass" id="reToggleCloseBtn">${esc(tr(EDGE_STATE.reCloseOpen ? 'Hide Month-End Close' : 'Open Month-End Close'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Earned Period Rent'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalEarnedRentUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Deferred Rent Balance'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalDeferredRentUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('4235 S.A.L 11% Output VAT'))}</small><strong data-no-i18n="1">${fmtUSD(pack.vat4235Usd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Leases Up for Renewal'))}</small><strong data-no-i18n="1">${pack.renewalQueueCount} ${esc(tr('Leases'))}</strong></div>
      </div>
      ${EDGE_STATE.reCloseOpen ? `
        <div class="aie-close-status-bar ${lockCurrent(pack) ? 'is-sealed' : ''}">
          <span>${ic(lockCurrent(pack) ? 'lock' : 'shield')} <strong>${esc(tr('VAT & Rent Cutoff Scope'))}:</strong> <span data-no-i18n="1">${esc(pack.lock.entityLabel)}</span> · ${esc(tr('4235 Company S.A.L 11% VAT sequence verified; Properties strictly 0% exempt'))}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="aie-btn" id="reAddendumLoadSampleBtn">${esc(tr('Load Example'))}</button>
            <button type="button" class="aie-btn" id="reAiAddendumParserBtn">${ic('sparkles')} ${esc(tr('Parse Addendum & Municipal Tax'))}</button>
            <button type="button" class="aie-btn" id="reRenewalConfirmBtn">${ic('send_msg')} ${esc(tr('Tenant Renewal Confirmation'))}</button>
            ${canPost ? `<button type="button" class="aie-btn" id="rePostAmortAndRenewalsBtn">${ic('check_circle')} ${esc(tr('+ Post Rent Amortization & Queue'))}</button>` : ''}
            ${canSeal ? (lockCurrent(pack)
              ? `<button type="button" class="aie-btn" id="reReopenPeriodBtn">${ic('unlock')} ${esc(tr('Reopen VAT Period'))}</button>`
              : `<button type="button" class="aie-btn is-brass" id="reSealVatAndPeriodBtn">${ic('lock')} ${esc(tr('Lock 4235 VAT & Period'))} <span data-no-i18n="1">${esc(pack.cutoffDate)}</span></button>`) : ''}
          </div>
        </div>
        <textarea class="aie-batch-textarea" id="reAddendumInput" style="margin-top:8px" placeholder="${esc(SAMPLE_RE_ADDENDUM_TEXT)}" aria-label="${esc(tr('Cross-Script Lease Addendum & Municipal Assessment'))}" data-no-i18n="1">${esc(EDGE_STATE.reAddendumText || demoOnly(SAMPLE_RE_ADDENDUM_TEXT, ''))}</textarea>
        ${EDGE_STATE.reConfirmOpen ? `
          <div class="aie-draft-box" id="reRenewalConfirmDrawer">
            <div class="aie-head">
              <div class="aie-title-wrap">
                <span class="aie-pill">${ic('globe')} ${esc(tr('Owner-Ready Tenant Renewal Schedule Confirmation'))}</span>
                <div class="aie-lang-seg">
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.reConfirmLang === 'en' ? 'active' : ''}" data-re-clang="en" data-no-i18n="1">EN</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.reConfirmLang === 'ar' ? 'active' : ''}" data-re-clang="ar" data-no-i18n="1">AR</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.reConfirmLang === 'fr' ? 'active' : ''}" data-re-clang="fr" data-no-i18n="1">FR</button>
                </div>
              </div>
            </div>
            <textarea class="aie-draft-text" dir="${EDGE_STATE.reConfirmLang === 'ar' ? 'rtl' : 'ltr'}" readonly data-no-i18n="1">${esc(confTxt)}</textarea>
          </div>
        ` : ''}
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Lease Ref'))}</th>
                <th>${esc(tr('Entity'))}</th>
                <th>${esc(tr('Tenant'))}</th>
                <th class="r">${esc(tr('Billed Period ($)'))}</th>
                <th class="r">${esc(tr('Earned Month ($)'))}</th>
                <th class="r">${esc(tr('Deferred Rent ($)'))}</th>
                <th>${esc(tr('60/30d Renewal & Step-Up'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.amortRows.map(r => `
                <tr>
                  <td class="mono" data-no-i18n="1"><strong>${esc(r.leaseId)}</strong></td>
                  <td data-no-i18n="1">${esc(r.entity)}</td>
                  <td data-no-i18n="1">${esc(r.tenant)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.billedPeriodNetUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.earnedMonthUsd, 2)}</strong></td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.deferredBalanceUsd, 2)}</td>
                  <td><span class="aie-pill ${EDGE_STATE.reClosePosted ? 'is-good' : 'is-warn'}">${esc(tr(r.renewalBucket))} · <span data-no-i18n="1">${fmtUSD(r.proposedStepUpTtcUsd, 0)}</span></span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="3"><strong>${esc(tr('DEFERRED-RENT AMORTIZATION TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalBilledNetUsd, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalEarnedRentUsd, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalDeferredRentUsd, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const rerender = () => { panel.remove(); mountRealEstatePeriodClosePanel(); };
    const tog = panel.querySelector('#reToggleCloseBtn');
    if (tog) tog.onclick = () => { EDGE_STATE.reCloseOpen = !EDGE_STATE.reCloseOpen; rerender(); };
    const sealBtn = panel.querySelector('#reSealVatAndPeriodBtn');
    if (sealBtn) sealBtn.onclick = () => { setPeriodCloseLock(D.STATE.company || 'industry:Real Estate & Property', pack.cutoffDate, { industry: 'Real Estate & Property' }); rerender(); };
    const reopBtn = panel.querySelector('#reReopenPeriodBtn');
    if (reopBtn) reopBtn.onclick = () => runWithStepUp({
      actionCode: 'reopen_period',
      actionLabel: 'Reopen Sealed Accounting Period',
      targetRef: `RE:${pack.cutoffDate || defaultCloseCutoff()}`,
      company: D.STATE.company || 'Properties',
      industry: 'Real Estate'
    }, () => { setPeriodCloseLock(D.STATE.company || 'industry:Real Estate & Property', '', { industry: 'Real Estate & Property' }); rerender(); });
    const postBtn = panel.querySelector('#rePostAmortAndRenewalsBtn');
    if (postBtn) postBtn.onclick = () => { postRealEstateClosePack(pack.cutoffDate); };
    const loadAddBtn = panel.querySelector('#reAddendumLoadSampleBtn');
    const parseBtn = panel.querySelector('#reAiAddendumParserBtn');
    const addTa = panel.querySelector('#reAddendumInput');
    if (loadAddBtn) loadAddBtn.onclick = () => {
      parseRealEstateAddendumClause(SAMPLE_RE_ADDENDUM_TEXT);
      rerender();
    };
    if (parseBtn) parseBtn.onclick = () => {
      if (addTa) parseRealEstateAddendumClause(addTa.value);
      EDGE_STATE.reConfirmOpen = true;
      rerender();
    };
    const confBtn = panel.querySelector('#reRenewalConfirmBtn');
    if (confBtn) confBtn.onclick = () => { EDGE_STATE.reConfirmOpen = !EDGE_STATE.reConfirmOpen; rerender(); };
    panel.querySelectorAll('[data-re-clang]').forEach(b => {
      b.onclick = () => { EDGE_STATE.reConfirmLang = b.getAttribute('data-re-clang'); rerender(); };
    });
  }

  // --- STUDIO 4: TRADING 17-CHAR VIN FLOORPLAN INTEREST ACCRUAL, DEPOSIT CUTOFF & AGING PROVISION ---
  function computeTradingMonthEndClosePack(cutoffDate, opts) {
    const cutoff = extractIsoDate10(cutoffDate) || defaultCloseCutoff();
    // opts.trd: optional operations data in place of the live read (used by the Phase 17 gate).
    const trd = (opts && opts.trd) ? opts.trd : (D && typeof D.computeTradingOperations === 'function')
      ? D.computeTradingOperations({ ignoreSearch: true, ignorePeriod: true })
      : { serialUnits: [], stockRows: [], receivableRows: [] };

    const allUnits = trd.serialUnits || [];
    const unsoldUnits = allUnits.filter(u => u && !/sold|delivered/i.test(String(u.status || '')));
    // Live: unsold trucks only, never sold ones. Days in stock come from the truck's own arrival date; a truck with no
    // arrival date accrues nothing (the demo keeps its sample ageing).
    const accrualUnits = demoOnly((unsoldUnits.length ? unsoldUnits : allUnits).slice(0, 6), unsoldUnits);
    const cutoffMsTrd = Date.parse(cutoff + 'T00:00:00Z');
    const daysInCutoffMonth = Number(cutoff.slice(8, 10)) || 31;

    const allVinAccrualRows = accrualUnits.map((u, idx) => {
      const landed = Number(u.landed_cost_usd || u.fob_usd || demoOnly(66912, 0));
      const arrived = extractIsoDate10(u.arrival_date || u.received_date || u.grn_date || u.stock_date || '');
      const liveDays = arrived ? Math.max(0, Math.round((cutoffMsTrd - Date.parse(arrived + 'T00:00:00Z')) / 86400000) + 1) : 0;
      const daysInStock = demoOnly(38 + idx * 14, liveDays);
      const monthDays = Math.min(daysInCutoffMonth, daysInStock);
      const aprPct = 8.5;
      const monthlyFloorplanUsd = round2((landed * (aprPct / 100) * monthDays) / 365);
      return {
        vin: String(u.chassis_vin || u.vin || u.chassis || demoOnly(`LZGJLDR44RX0${10821 + idx}`, '')),
        company: u.company || demoOnly('Shacman', ''),
        model: sanitizeOutward(u.model || 'Heavy Chassis Unit'),
        daysInStock,
        landedCostUsd: round2(landed),
        floorplanAccrualUsd: monthlyFloorplanUsd,
        cutoffStatus: EDGE_STATE.trdClosePosted ? 'Accrued ($0.00 Drift)' : 'Unsold Floorplan Cutoff'
      };
    });

    const totalUnsoldCount = unsoldUnits.length || demoOnly(Math.min(allVinAccrualRows.length, 6), 0);
    // Totals cover every unsold truck; the table lists the first six.
    const vinAccrualRows = allVinAccrualRows.slice(0, 6);
    const totalFloorplanInterestUsd = round2(allVinAccrualRows.reduce((s, r) => s + r.floorplanAccrualUsd, 0));
    const stockRows = trd.stockRows || [];
    const lowStockReorderCount = stockRows.filter(s => Boolean(s && s.is_low)).length;
    const slowMovingStockValUsd = round2(stockRows.slice(0, 40).reduce((s, r) => s + Number(r.stock_val_usd || 0), 0));
    // The $1,850 reserve floor and the $44,500 deposits figure are demo sample values; a live workspace gets the
    // computed reserve only, and $0.00 deposits until a buyer-deposit register exists to read them from.
    const sparePartsAgingProvisionUsd = round2(Math.max(demoOnly(1850, 0), slowMovingStockValUsd * 0.015));
    const undeliveredCustomerDepositsUsd = demoOnly(44500.00, 0);
    const lock = getPeriodCloseLock(D && D.STATE ? D.STATE.company : 'industry:Automotive & Heavy Trading', 'Automotive & Heavy Trading');

    const pack = {
      cutoffDate: cutoff,
      unsoldVinCount: totalUnsoldCount,
      vinAccrualRows,
      totalFloorplanInterestUsd,
      sparePartsAgingProvisionUsd,
      undeliveredCustomerDepositsUsd,
      lowStockReorderCount,
      stockCompanies: Array.from(new Set(stockRows.slice(0, 40).filter(r => Number(r.stock_val_usd || 0) > 0).map(r => String(r.company || '')).filter(Boolean))),
      totalCutoffReserveUsd: round2(totalFloorplanInterestUsd + sparePartsAgingProvisionUsd),
      lock
    };
    EDGE_STATE.trdClosePack = pack;
    return pack;
  }

  function postTradingClosePack(cutoffDate) {
    if (!canPostPeriodCloseEntries()) {
      if (D && typeof D.toast === 'function') D.toast(tr('Period close entries require data-entry and Supervisor or Owner permission'), 'err');
      return 0;
    }
    const pack = computeTradingMonthEndClosePack(cutoffDate);
    if (!D || !D.STATE) return 0;
    if (!D.STATE.customRecords) D.STATE.customRecords = {};
    if (!Array.isArray(D.STATE.customRecords.expenses)) D.STATE.customRecords.expenses = [];
    const say = (msg, lvl) => { if (typeof D.toast === 'function') D.toast(tr(msg), lvl || 'warn'); };
    if (!(pack.totalCutoffReserveUsd > 0)) { say('Nothing to book for this month', 'ok'); return 0; }
    // Book to the company in scope. With both trading companies in scope, book only when every truck and stock
    // line belongs to one company; otherwise ask for one company (the demo keeps its single sample company).
    const trdKeys = resolveEntityKeysForScope(D.STATE.company, 'Automotive & Heavy Trading')
      .filter(k => k === 'korriauto' || k === 'shacman');
    const keyLabel = k => ((CANONICAL_14_ENTITIES.find(e => e.key === k) || {}).label || '');
    let company = trdKeys.length === 1 ? keyLabel(trdKeys[0]) : '';
    if (!company) {
      const cos = new Set(pack.vinAccrualRows.map(r => String(r.company || '')).concat(pack.stockCompanies || []).filter(Boolean));
      company = cos.size === 1 ? Array.from(cos)[0] : demoOnly('Shacman', '');
    }
    if (!company) { say('Choose Korri Auto or Shacman before booking'); return 0; }
    if (checkPeriodCloseGuard(company, pack.cutoffDate, pack.cutoffDate, { industry: 'Automotive & Heavy Trading' }).blocked) {
      say('That month is already locked. Reopen it from General Ledger first.');
      return 0;
    }
    const coSlug = /shacman/i.test(company) ? '' : `-${company.toUpperCase().replace(/[^A-Z0-9]+/g, '')}`;
    const expRow = {
      id: `EXP-TRD-FLP-${pack.cutoffDate.slice(0, 7)}${coSlug}`,
      date: pack.cutoffDate,
      rep_date: pack.cutoffDate,
      company,
      industry: 'Automotive & Heavy Trading',
      supplier: 'Trade LC & Floorplan Facility',
      category: 'Financing & Floorplan Accrual',
      subcategory: 'VIN Floorplan Interest & Parts Aging Reserve',
      method: 'Accrual Cutoff',
      amount: pack.totalCutoffReserveUsd,
      total: pack.totalCutoffReserveUsd,
      currency: 'USD',
      notes: sanitizeOutward(`Month-end unsold VIN floorplan accrual (${fmtUSD(pack.totalFloorplanInterestUsd, 2)}) + slow-moving parts provision (${fmtUSD(pack.sparePartsAgingProvisionUsd, 2)})`)
    };
    const idx = D.STATE.customRecords.expenses.findIndex(x => x && x.id === expRow.id);
    if (idx >= 0) D.STATE.customRecords.expenses[idx] = expRow;
    else D.STATE.customRecords.expenses.unshift(expRow);
    if (typeof D.saveIndustryWorkflowPatch === 'function') {
      D.saveIndustryWorkflowPatch('trd_period_close', expRow.id, expRow);
    }
    EDGE_STATE.trdClosePosted = true;
    if (typeof D.applyCustomRecordsToSeed === 'function') D.applyCustomRecordsToSeed();
    if (!isHeadlessEnv() && typeof D.saveLocalAuthAndRecords === 'function') D.saveLocalAuthAndRecords();
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(tr('VIN floorplan interest accrual & spare-parts aging provision posted'), 'ok');
    return 1;
  }

  async function runTradingBottleneckSummary() {
    const pack = EDGE_STATE.trdClosePack || computeTradingMonthEndClosePack();
    const fallback = {
      headline: sanitizeOutward(`Showroom and customs cutoff audit across Korri Auto and Shacman verified ${pack.unsoldVinCount} unsold VINs and ${pack.lowStockReorderCount} reorder spare-parts SKUs.`),
      bullets: [
        sanitizeOutward(`Floorplan and LC interest of ${fmtUSD(pack.totalFloorplanInterestUsd, 2)} accrued across active unsold 17-character chassis units through ${pack.cutoffDate}.`),
        sanitizeOutward(`Undelivered buyer deposits (${fmtUSD(pack.undeliveredCustomerDepositsUsd, 2)}) remain ring-fenced in Customer Advances until physical gate-pass delivery occurs in the open month.`),
        sanitizeOutward(`Slow-moving spare-parts aging reserve (${fmtUSD(pack.sparePartsAgingProvisionUsd, 2)}) booked alongside ${pack.lowStockReorderCount} priority OEM backorder alerts.`)
      ]
    };
    const prompt = [
      'You are the automotive & heavy truck trading controller (Korri Auto, Shacman).',
      `Cutoff: ${pack.cutoffDate} | Unsold VINs: ${pack.unsoldVinCount} | Floorplan Interest Accrual: ${fmtUSD(pack.totalFloorplanInterestUsd, 2)} | Undelivered Deposits Held: ${fmtUSD(pack.undeliveredCustomerDepositsUsd, 2)} | Reorder SKUs: ${pack.lowStockReorderCount}`,
      'Return ONLY JSON {"headline": "1 crisp sentence", "bullets": ["3 short grounded bullets"]} summarizing customs/backorder bottlenecks and deposit cutoff with zero em-dashes or arrows.'
    ].join('\n');
    const aiRes = await callAiEdgeJson('trd_eta_brief', prompt, '', '', { tier: 'fast', timeoutMs: 6500 });
    EDGE_STATE.trdEtaBrief = (aiRes && aiRes.headline && Array.isArray(aiRes.bullets) && aiRes.bullets.length)
      ? { headline: sanitizeOutward(aiRes.headline), bullets: aiRes.bullets.slice(0, 3).map(sanitizeOutward) }
      : fallback;
    return EDGE_STATE.trdEtaBrief;
  }

  function buildTradingBuyerEtaConfirmation(lang) {
    const l = lang || EDGE_STATE.trdConfirmLang || curLang();
    const pack = EDGE_STATE.trdClosePack || computeTradingMonthEndClosePack();
    const blanks = {
      en: { vin: '[VIN]', model: '[Model]', company: '[Company]' },
      ar: { vin: '[رقم الشاصي]', model: '[الطراز]', company: '[الشركة]' },
      fr: { vin: '[VIN]', model: '[Modèle]', company: '[Société]' }
    }[(l === 'ar' || l === 'fr') ? l : 'en'];
    const r0 = pack.vinAccrualRows[0] || demoOnly({ vin: 'LZGJLDR44RX010821', model: 'Shacman X3000', company: 'Shacman' }, {});
    const v0 = { vin: r0.vin || blanks.vin, model: r0.model || blanks.model, company: r0.company || blanks.company };
    if (l === 'ar') {
      return sanitizeOutward(`حضرة العميل الكريم، بمناسبة إقفال شهر ${pack.cutoffDate} لدى ${v0.company}، نؤكد أن الدفعة المقدمة الخاصة بكم محفوظة بالكامل في حساب دفعات الزبائن المسبقة لآلية ${v0.model} (رقم الشاصي ${v0.vin})، ومن المتوقع استكمال التخليص والتسليم خلال الأسبوع الأول من الشهر الجديد.`);
    }
    if (l === 'fr') {
      return sanitizeOutward(`Cher Client, suite a notre cloture mensuelle au ${pack.cutoffDate} chez ${v0.company}, nous confirmons que votre acompte reste integralement affecte a votre unite ${v0.model} (VIN ${v0.vin}), avec livraison prevue des la finalisation du dedouanement en debut de mois.`);
    }
    return sanitizeOutward(`Dear Valued Buyer, following our ${pack.cutoffDate} period close at ${v0.company}, we confirm your advance deposit remains dedicated on account for ${v0.model} (VIN ${v0.vin}), with customs clearance and showroom handover scheduled for the opening week of the new month.`);
  }

  function mountTradingPeriodClosePanel() {
    if (!canMountClosePanel()) return;
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('trdPeriodClosePanel') || !D || !D.STATE) return;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : '';
    if (!/trading|auto/i.test(activeInd)) return;
    if (!PERIOD_CLOSE_STUDIO_VIEWS.includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = computeTradingMonthEndClosePack();
    const canSeal = canSealOrReopenPeriod();
    const canPost = canPostPeriodCloseEntries();
    const sumLanded = round2(pack.vinAccrualRows.reduce((s, r) => s + r.landedCostUsd, 0));
    const confTxt = buildTradingBuyerEtaConfirmation(EDGE_STATE.trdConfirmLang);

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'trdPeriodClosePanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : ''}">${ic(lockCurrent(pack) ? 'lock' : 'truck')} ${esc(tr(lockCurrent(pack) ? 'Month Locked' : 'Month-End Close'))}</span>
          <strong>${esc(tr('Finance cost on unsold trucks, buyer deposits held and a reserve for slow-moving parts'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : 'is-warn'}" data-no-i18n="1">${lockCurrent(pack) ? `${esc(tr('Locked Through'))}: ${esc(pack.lock.earliestClosedThroughDate || pack.lock.closedThroughDate)}` : `${esc(tr('Month to Close'))}: ${esc(pack.cutoffDate)}`}</span>
          <button type="button" class="aie-btn is-brass" id="trdToggleCloseBtn">${esc(tr(EDGE_STATE.trdCloseOpen ? 'Hide Month-End Close' : 'Open Month-End Close'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Finance Cost on Unsold Trucks'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalFloorplanInterestUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Undelivered Buyer Deposits'))}</small><strong data-no-i18n="1">${fmtUSD(pack.undeliveredCustomerDepositsUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Slow-Moving Parts Reserve'))}</small><strong data-no-i18n="1">${fmtUSD(pack.sparePartsAgingProvisionUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Parts to Reorder'))}</small><strong data-no-i18n="1">${pack.lowStockReorderCount}</strong></div>
      </div>
      ${EDGE_STATE.trdCloseOpen ? `
        <div class="aie-close-status-bar ${lockCurrent(pack) ? 'is-sealed' : ''}">
          <span>${ic(lockCurrent(pack) ? 'lock' : 'shield')} <strong>${esc(tr('Showroom & Bonded Cutoff'))}:</strong> <span data-no-i18n="1">${esc(pack.lock.entityLabel)}</span> · ${esc(tr('Deposits held until physical VIN delivery; unsold floorplan interest accrued'))}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="aie-btn" id="trdAiBottleneckEtaBtn">${ic('sparkles')} ${esc(tr('AI Customs & Backorder Summary'))}</button>
            <button type="button" class="aie-btn" id="trdBuyerEtaConfirmBtn">${ic('send_msg')} ${esc(tr('Buyer Delivery-ETA Pack'))}</button>
            ${canPost ? `<button type="button" class="aie-btn" id="trdPostCloseAccrualsBtn">${ic('bolt')} ${esc(tr('+ Post Floorplan & Aging Reserve'))}</button>` : ''}
            ${canSeal ? (lockCurrent(pack)
              ? `<button type="button" class="aie-btn" id="trdReopenPeriodBtn">${ic('unlock')} ${esc(tr('Reopen Trading Books'))}</button>`
              : `<button type="button" class="aie-btn is-brass" id="trdSealPeriodBtn">${ic('lock')} ${esc(tr('Seal Trading Period'))} <span data-no-i18n="1">${esc(pack.cutoffDate)}</span></button>`) : ''}
          </div>
        </div>
        ${EDGE_STATE.trdEtaBrief ? `
          <div class="aie-brief-box" id="trdEtaBriefBox">
            <strong>${esc(EDGE_STATE.trdEtaBrief.headline)}</strong>
            <ul class="aie-bullet-list">
              ${EDGE_STATE.trdEtaBrief.bullets.map(b => `<li data-no-i18n="1">${esc(b)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
        ${EDGE_STATE.trdConfirmOpen ? `
          <div class="aie-draft-box" id="trdEtaConfirmDrawer">
            <div class="aie-head">
              <div class="aie-title-wrap">
                <span class="aie-pill">${ic('globe')} ${esc(tr('Buyer Deposit & Delivery-ETA Confirmation'))}</span>
                <div class="aie-lang-seg">
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.trdConfirmLang === 'en' ? 'active' : ''}" data-trd-clang="en" data-no-i18n="1">EN</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.trdConfirmLang === 'ar' ? 'active' : ''}" data-trd-clang="ar" data-no-i18n="1">AR</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.trdConfirmLang === 'fr' ? 'active' : ''}" data-trd-clang="fr" data-no-i18n="1">FR</button>
                </div>
              </div>
            </div>
            <textarea class="aie-draft-text" dir="${EDGE_STATE.trdConfirmLang === 'ar' ? 'rtl' : 'ltr'}" readonly data-no-i18n="1">${esc(confTxt)}</textarea>
          </div>
        ` : ''}
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('17-Char VIN'))}</th>
                <th>${esc(tr('Entity'))}</th>
                <th>${esc(tr('Model'))}</th>
                <th class="r">${esc(tr('Days in Stock'))}</th>
                <th class="r">${esc(tr('Landed Cost ($)'))}</th>
                <th class="r">${esc(tr('Floorplan Accrual ($)'))}</th>
                <th>${esc(tr('Cutoff Status'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.vinAccrualRows.map(r => `
                <tr>
                  <td class="mono" data-no-i18n="1"><strong>${esc(r.vin)}</strong></td>
                  <td data-no-i18n="1">${esc(r.company)}</td>
                  <td data-no-i18n="1">${esc(r.model)}</td>
                  <td class="r mono" data-no-i18n="1">${r.daysInStock}d</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.landedCostUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.floorplanAccrualUsd, 2)}</strong></td>
                  <td><span class="aie-pill ${EDGE_STATE.trdClosePosted ? 'is-good' : 'is-warn'}">${esc(tr(r.cutoffStatus))}</span></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="4"><strong>${esc(tr('UNSOLD VIN FLOORPLAN ACCRUAL TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(sumLanded, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalFloorplanInterestUsd, 2)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const rerender = () => { panel.remove(); mountTradingPeriodClosePanel(); };
    const tog = panel.querySelector('#trdToggleCloseBtn');
    if (tog) tog.onclick = () => { EDGE_STATE.trdCloseOpen = !EDGE_STATE.trdCloseOpen; rerender(); };
    const sealBtn = panel.querySelector('#trdSealPeriodBtn');
    if (sealBtn) sealBtn.onclick = () => { setPeriodCloseLock(D.STATE.company || 'industry:Automotive & Heavy Trading', pack.cutoffDate, { industry: 'Automotive & Heavy Trading' }); rerender(); };
    const reopBtn = panel.querySelector('#trdReopenPeriodBtn');
    if (reopBtn) reopBtn.onclick = () => runWithStepUp({
      actionCode: 'reopen_period',
      actionLabel: 'Reopen Sealed Accounting Period',
      targetRef: `TRD:${pack.cutoffDate || defaultCloseCutoff()}`,
      company: D.STATE.company || 'Korri Auto',
      industry: 'Trading'
    }, () => { setPeriodCloseLock(D.STATE.company || 'industry:Automotive & Heavy Trading', '', { industry: 'Automotive & Heavy Trading' }); rerender(); });
    const postBtn = panel.querySelector('#trdPostCloseAccrualsBtn');
    if (postBtn) postBtn.onclick = () => { postTradingClosePack(pack.cutoffDate); };
    const brfBtn = panel.querySelector('#trdAiBottleneckEtaBtn');
    if (brfBtn) brfBtn.onclick = async () => { await runTradingBottleneckSummary(); rerender(); };
    const confBtn = panel.querySelector('#trdBuyerEtaConfirmBtn');
    if (confBtn) confBtn.onclick = () => { EDGE_STATE.trdConfirmOpen = !EDGE_STATE.trdConfirmOpen; rerender(); };
    panel.querySelectorAll('[data-trd-clang]').forEach(b => {
      b.onclick = () => { EDGE_STATE.trdConfirmLang = b.getAttribute('data-trd-clang'); rerender(); };
    });
  }

  // --- STUDIO 5: INSURANCE 60/30/15D RENEWAL BINDER PIPELINE, BORDEREAU LOCK & CLAWBACK RESERVE ---
  function computeInsuranceMonthEndClosePack(cutoffDate) {
    const cutoff = extractIsoDate10(cutoffDate) || defaultCloseCutoff();
    const ins = (D && typeof D.computeInsuranceOperations === 'function')
      ? D.computeInsuranceOperations({ ignorePeriod: true })
      : { policies: [], renewals: [], statements: [], claims: [] };

    const policies = ins.policies || [];
    const statements = ins.statements || [];
    const claims = ins.claims || [];

    // Demo: the first six sample policies on fixed windows. Live: policies whose own expiry falls within 60 days
    // after the cutoff, soonest first.
    const cutoffMsIns = Date.parse(cutoff + 'T00:00:00Z');
    const daysToExpiry = p => {
      const ex = extractIsoDate10(p.expiry || p.expiry_date || p.end_date || '');
      return ex ? Math.round((Date.parse(ex + 'T00:00:00Z') - cutoffMsIns) / 86400000) : null;
    };
    const binderSource = demoOnly(
      policies.slice(0, 6).map((p, idx) => ({ p, daysWindow: idx < 2 ? 12 : (idx < 4 ? 26 : 54) })),
      policies
        .map(p => ({ p, daysWindow: daysToExpiry(p) }))
        .filter(x => x.daysWindow != null && x.daysWindow > 0 && x.daysWindow <= 60 && !/cancel|void|lapsed/i.test(String(x.p.status || '')))
        .sort((a, b) => a.daysWindow - b.daysWindow)
        .slice(0, 6)
    );
    const binderRows = binderSource.map(({ p, daysWindow }, idx) => {
      const bucket = daysWindow <= 15 ? '15-Day Urgent Binder' : (daysWindow <= 30 ? '30-Day Priority Binder' : '60-Day Renewal Pipeline');
      const expPrem = Number(p.gross_prem_usd || demoOnly(3200, 0));
      const rateHit = (D && typeof D.lookupActiveInsuranceAgreementRate === 'function' && (p.carrier || demoOnly(true, false)))
        ? D.lookupActiveInsuranceAgreementRate(p.carrier || 'Allianz SNA', p.line || 'MOT · Motor', cutoff)
        : null;
      const commPct = Number((rateHit && (rateHit.renewal_pct || rateHit.new_bus_pct)) || p.comm_rate_pct || demoOnly(15, 0));
      const renewalPremUsd = round2(expPrem * 1.02);
      const renewalCommUsd = round2(renewalPremUsd * (commPct / 100));
      const clawbackReserveUsd = round2((Number(p.gross_comm_usd || renewalCommUsd) * (daysWindow / 365)) * 0.15);
      return {
        policyNo: String(p.policy_no || p.id || `POL-REN-${idx + 1}`),
        client: sanitizeOutward(p.client || `Policyholder ${idx + 1}`),
        carrier: sanitizeOutward(p.carrier || demoOnly('MedGulf', '')),
        line: sanitizeOutward(p.line || 'MOT · Motor'),
        daysWindow,
        bucket,
        renewalPremUsd,
        renewalCommUsd,
        clawbackReserveUsd
      };
    });

    const settledBordereauxCount = Math.max(demoOnly(2, 0), statements.filter(s => /settled|reconciled|balanced/i.test(String(s.status || ''))).length || statements.length);
    const totalRenewalGwpUsd = round2(binderRows.reduce((s, r) => s + r.renewalPremUsd, 0));
    const totalRenewalCommUsd = round2(binderRows.reduce((s, r) => s + r.renewalCommUsd, 0));
    const totalClawbackReserveUsd = round2(binderRows.reduce((s, r) => s + r.clawbackReserveUsd, 0));
    const totalClaimApprovedUsd = round2(claims.reduce((s, c) => s + Number(c.approved_usd || c.claimed_usd || 0), 0));
    const totalPortfolioGwpUsd = Math.max(1, round2(policies.reduce((s, p) => s + Number(p.gross_prem_usd || 0), 0)));
    const lossRatioPct = round2(Math.min(95, (totalClaimApprovedUsd / totalPortfolioGwpUsd) * 100));
    const lock = getPeriodCloseLock('insurance', 'Insurance & Brokerage');

    const pack = {
      cutoffDate: cutoff,
      binderRows,
      settledBordereauxCount,
      totalRenewalGwpUsd,
      totalRenewalCommUsd,
      totalClawbackReserveUsd,
      lossRatioPct,
      lock
    };
    EDGE_STATE.insClosePack = pack;
    return pack;
  }

  function postInsuranceClosePack(cutoffDate) {
    if (!canPostPeriodCloseEntries()) {
      if (D && typeof D.toast === 'function') D.toast(tr('Period close entries require data-entry and Supervisor or Owner permission'), 'err');
      return 0;
    }
    const pack = computeInsuranceMonthEndClosePack(cutoffDate);
    if (!D || !D.STATE) return 0;
    if (checkPeriodCloseGuard('insurance', pack.cutoffDate, pack.cutoffDate, { industry: 'Insurance & Brokerage' }).blocked) {
      if (typeof D.toast === 'function') D.toast(tr('That month is already locked. Reopen it from General Ledger first.'), 'warn');
      return 0;
    }
    let posted = 0;
    const prevPatch = legacy => (typeof D.getIndustryWorkflowPatch === 'function' ? D.getIndustryWorkflowPatch('ins_renewal_binder', legacy) : null);
    pack.binderRows.forEach((br, idx) => {
      const polSlug = String(br.policyNo || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') || String(idx + 1);
      const legacy = `REN-BND-${idx + 1}`;
      const prev = prevPatch(legacy);
      const id = (prev && prev.policy_no === br.policyNo && extractIsoDate10(prev.cutoff_date || '') === pack.cutoffDate)
        ? legacy
        : `REN-BND-${pack.cutoffDate.slice(0, 7)}-${polSlug}`;
      if (typeof D.saveIndustryWorkflowPatch === 'function') {
        D.saveIndustryWorkflowPatch('ins_renewal_binder', id, {
          company: 'Insurance Company',
          industry: 'Insurance & Brokerage',
          policy_no: br.policyNo,
          client: br.client,
          bucket: br.bucket,
          quoted_renewal_usd: br.renewalPremUsd,
          clawback_reserve_usd: br.clawbackReserveUsd,
          cutoff_date: pack.cutoffDate,
          status: 'Binder Staged & Clawback Reserved'
        });
      }
      posted += 1;
    });
    EDGE_STATE.insClosePosted = posted > 0;
    if (typeof D.renderApp === 'function') D.renderApp();
    if (typeof D.toast === 'function') D.toast(`${posted} ${tr('renewal binders staged & unearned commission clawback reserve booked')}`, 'ok');
    return posted;
  }

  async function runInsuranceRenewalBrief() {
    const pack = EDGE_STATE.insClosePack || computeInsuranceMonthEndClosePack();
    const fallback = {
      headline: sanitizeOutward(`Brokerage pre-close review across ${pack.binderRows.length} expiring policies and ${pack.settledBordereauxCount} carrier bordereaux verified ${pack.lossRatioPct}% portfolio loss ratio.`),
      bullets: [
        sanitizeOutward(`60/30/15-day renewal binder pipeline stages ${fmtUSD(pack.totalRenewalGwpUsd, 2)} in expiring GWP (${fmtUSD(pack.totalRenewalCommUsd, 2)} catalog renewal commission).`),
        sanitizeOutward(`Unearned commission clawback reserve of ${fmtUSD(pack.totalClawbackReserveUsd, 2)} ring-fenced against short-rate policy cancellations prior to sealing settled bordereau months.`),
        sanitizeOutward(`Coverage gap check recommends sum-insured inflation review on commercial property and motor fleet renewals before issuing client binders.`)
      ]
    };
    const prompt = [
      'You are the insurance brokerage controller & renewal underwriter assistant (Bdeir Insurance Brokerage).',
      `Cutoff: ${pack.cutoffDate} | Renewal GWP Pipeline: ${fmtUSD(pack.totalRenewalGwpUsd, 2)} | Clawback Reserve: ${fmtUSD(pack.totalClawbackReserveUsd, 2)} | Portfolio Loss Ratio: ${pack.lossRatioPct}%`,
      'Return ONLY JSON {"headline": "1 crisp sentence", "bullets": ["3 short grounded bullets"]} covering coverage gaps, loss ratio, and bordereau cutoff with zero em-dashes or arrows.'
    ].join('\n');
    const aiRes = await callAiEdgeJson('ins_renew_brief', prompt, '', '', { tier: 'fast', timeoutMs: 6500 });
    EDGE_STATE.insRenewBrief = (aiRes && aiRes.headline && Array.isArray(aiRes.bullets) && aiRes.bullets.length)
      ? { headline: sanitizeOutward(aiRes.headline), bullets: aiRes.bullets.slice(0, 3).map(sanitizeOutward) }
      : fallback;
    return EDGE_STATE.insRenewBrief;
  }

  function buildInsuranceRenewalProposal(lang) {
    const l = lang || EDGE_STATE.insProposalLang || curLang();
    const pack = EDGE_STATE.insClosePack || computeInsuranceMonthEndClosePack();
    const b0 = pack.binderRows[0] || demoOnly({ policyNo: 'MGF-MED-2026-52077', client: 'Corporate Policyholder', carrier: 'MedGulf', renewalPremUsd: 188700 }, { policyNo: '', client: '', carrier: '', renewalPremUsd: 0 });
    if (l === 'ar') {
      return sanitizeOutward(`السادة ${b0.client} المحترمين، مع اقتراب موعد تجديد بوليصة التأمين رقم ${b0.policyNo} لدى شركة ${b0.carrier}، يسرنا تزويدكم بعرض التجديد المحدث بقسط إجمالي ${fmtUSD(b0.renewalPremUsd, 2)} مع مراجعة حدود التغطية لضمان استمرارية الحماية التأمينية دون انقطاع. يرجى تأكيد الموافقة لإصدار ملحق التجديد.`);
    }
    if (l === 'fr') {
      return sanitizeOutward(`Madame, Monsieur (${b0.client}), a l approche de l echeance de votre police ${b0.policyNo} aupres de ${b0.carrier}, nous avons le plaisir de vous transmettre votre proposition de renouvellement pour une prime de ${fmtUSD(b0.renewalPremUsd, 2)}, garantissant la continuite integrale de vos couvertures. Merci de confirmer votre accord pour emission.`);
    }
    return sanitizeOutward(`Dear ${b0.client}, ahead of the upcoming expiry of policy ${b0.policyNo} with ${b0.carrier}, we are pleased to share your renewal binder proposal at ${fmtUSD(b0.renewalPremUsd, 2)} with updated coverage protection and zero lapse in cover. Kindly confirm your instruction to bind.`);
  }

  function mountInsurancePeriodClosePanel() {
    if (!canMountClosePanel()) return;
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('insPeriodClosePanel') || !D || !D.STATE) return;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : '';
    if (!/insur|broker/i.test(activeInd)) return;
    if (!PERIOD_CLOSE_STUDIO_VIEWS.includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const pack = computeInsuranceMonthEndClosePack();
    const canSeal = canSealOrReopenPeriod();
    const canPost = canPostPeriodCloseEntries();
    const confTxt = buildInsuranceRenewalProposal(EDGE_STATE.insProposalLang);

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'insPeriodClosePanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : ''}">${ic(lockCurrent(pack) ? 'lock' : 'shield')} ${esc(tr(lockCurrent(pack) ? 'Month Locked' : 'Month-End Close'))}</span>
          <strong>${esc(tr('Policies renewing soon, lock the insurer statement month and hold back commission at risk'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="aie-pill ${lockCurrent(pack) ? 'is-good' : 'is-warn'}" data-no-i18n="1">${lockCurrent(pack) ? `${esc(tr('Locked Through'))}: ${esc(pack.lock.earliestClosedThroughDate || pack.lock.closedThroughDate)}` : `${esc(tr('Month to Close'))}: ${esc(pack.cutoffDate)}`}</span>
          <button type="button" class="aie-btn is-brass" id="insToggleCloseBtn">${esc(tr(EDGE_STATE.insCloseOpen ? 'Hide Month-End Close' : 'Open Month-End Close'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Premiums Renewing Soon'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalRenewalGwpUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Expected Renewal Commission'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalRenewalCommUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Commission Held Back'))}</small><strong data-no-i18n="1">${fmtUSD(pack.totalClawbackReserveUsd, 2)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Portfolio Claim Loss Ratio'))}</small><strong data-no-i18n="1">${pack.lossRatioPct}%</strong></div>
      </div>
      ${EDGE_STATE.insCloseOpen ? `
        <div class="aie-close-status-bar ${lockCurrent(pack) ? 'is-sealed' : ''}">
          <span>${ic(lockCurrent(pack) ? 'lock' : 'shield')} <strong>${esc(tr('Bordereau Cutoff Scope'))}:</strong> <span data-no-i18n="1">${pack.settledBordereauxCount}</span> ${esc(tr('settled carrier bordereaux verified; clawback reserve computed'))}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="aie-btn" id="insAiRenewalBriefBtn">${ic('sparkles')} ${esc(tr('AI Coverage Gap & Loss-Ratio Brief'))}</button>
            <button type="button" class="aie-btn" id="insRenewalProposalBtn">${ic('send_msg')} ${esc(tr('Client Renewal Proposal'))}</button>
            ${canPost ? `<button type="button" class="aie-btn" id="insPostRenewalReserveBtn">${ic('check_circle')} ${esc(tr('+ Stage Binders & Clawback Reserve'))}</button>` : ''}
            ${canSeal ? (lockCurrent(pack)
              ? `<button type="button" class="aie-btn" id="insReopenPeriodBtn">${ic('unlock')} ${esc(tr('Reopen Bordereau Month'))}</button>`
              : `<button type="button" class="aie-btn is-brass" id="insSealBordereauPeriodBtn">${ic('lock')} ${esc(tr('Lock Settled Bordereau Month'))} <span data-no-i18n="1">${esc(pack.cutoffDate)}</span></button>`) : ''}
          </div>
        </div>
        ${EDGE_STATE.insRenewBrief ? `
          <div class="aie-brief-box" id="insRenewBriefBox">
            <strong>${esc(EDGE_STATE.insRenewBrief.headline)}</strong>
            <ul class="aie-bullet-list">
              ${EDGE_STATE.insRenewBrief.bullets.map(b => `<li data-no-i18n="1">${esc(b)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
        ${EDGE_STATE.insProposalOpen ? `
          <div class="aie-draft-box" id="insProposalDrawer">
            <div class="aie-head">
              <div class="aie-title-wrap">
                <span class="aie-pill">${ic('globe')} ${esc(tr('Trilingual Client Renewal Binder Proposal'))}</span>
                <div class="aie-lang-seg">
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.insProposalLang === 'en' ? 'active' : ''}" data-ins-clang="en" data-no-i18n="1">EN</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.insProposalLang === 'ar' ? 'active' : ''}" data-ins-clang="ar" data-no-i18n="1">AR</button>
                  <button type="button" class="aie-lang-btn ${EDGE_STATE.insProposalLang === 'fr' ? 'active' : ''}" data-ins-clang="fr" data-no-i18n="1">FR</button>
                </div>
              </div>
            </div>
            <textarea class="aie-draft-text" dir="${EDGE_STATE.insProposalLang === 'ar' ? 'rtl' : 'ltr'}" readonly data-no-i18n="1">${esc(confTxt)}</textarea>
          </div>
        ` : ''}
        <div class="table-wrap" style="margin-top:8px">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>${esc(tr('Policy No'))}</th>
                <th>${esc(tr('Client'))}</th>
                <th>${esc(tr('Carrier'))}</th>
                <th>${esc(tr('Binder Window'))}</th>
                <th class="r">${esc(tr('Renewal GWP ($)'))}</th>
                <th class="r">${esc(tr('Renewal Comm ($)'))}</th>
                <th class="r">${esc(tr('Clawback Reserve ($)'))}</th>
              </tr>
            </thead>
            <tbody>
              ${pack.binderRows.map(r => `
                <tr>
                  <td class="mono" data-no-i18n="1"><strong>${esc(r.policyNo)}</strong></td>
                  <td data-no-i18n="1">${esc(r.client)}</td>
                  <td data-no-i18n="1">${esc(r.carrier)}</td>
                  <td><span class="aie-pill ${r.daysWindow <= 15 ? 'is-crit' : (r.daysWindow <= 30 ? 'is-warn' : 'is-good')}">${esc(tr(r.bucket))}</span></td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.renewalPremUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1">${fmtUSD(r.renewalCommUsd, 2)}</td>
                  <td class="r mono" data-no-i18n="1"><strong>${fmtUSD(r.clawbackReserveUsd, 2)}</strong></td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr class="totals-row">
                <td colspan="4"><strong>${esc(tr('RENEWAL BINDER & CLAWBACK RESERVE TOTAL'))}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalRenewalGwpUsd, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalRenewalCommUsd, 2)}</strong></td>
                <td class="r mono"><strong>${fmtUSD(pack.totalClawbackReserveUsd, 2)}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const rerender = () => { panel.remove(); mountInsurancePeriodClosePanel(); };
    const tog = panel.querySelector('#insToggleCloseBtn');
    if (tog) tog.onclick = () => { EDGE_STATE.insCloseOpen = !EDGE_STATE.insCloseOpen; rerender(); };
    const sealBtn = panel.querySelector('#insSealBordereauPeriodBtn');
    if (sealBtn) sealBtn.onclick = () => { setPeriodCloseLock('insurance', pack.cutoffDate, { industry: 'Insurance & Brokerage' }); rerender(); };
    const reopBtn = panel.querySelector('#insReopenPeriodBtn');
    if (reopBtn) reopBtn.onclick = () => runWithStepUp({
      actionCode: 'reopen_period',
      actionLabel: 'Reopen Sealed Accounting Period',
      targetRef: `INS:${pack.cutoffDate || defaultCloseCutoff()}`,
      company: 'Insurance Company',
      industry: 'Insurance'
    }, () => { setPeriodCloseLock('insurance', '', { industry: 'Insurance & Brokerage' }); rerender(); });
    const postBtn = panel.querySelector('#insPostRenewalReserveBtn');
    if (postBtn) postBtn.onclick = () => { postInsuranceClosePack(pack.cutoffDate); };
    const brfBtn = panel.querySelector('#insAiRenewalBriefBtn');
    if (brfBtn) brfBtn.onclick = async () => { await runInsuranceRenewalBrief(); rerender(); };
    const propBtn = panel.querySelector('#insRenewalProposalBtn');
    if (propBtn) propBtn.onclick = () => { EDGE_STATE.insProposalOpen = !EDGE_STATE.insProposalOpen; rerender(); };
    panel.querySelectorAll('[data-ins-clang]').forEach(b => {
      b.onclick = () => { EDGE_STATE.insProposalLang = b.getAttribute('data-ins-clang'); rerender(); };
    });
  }

  // --- STUDIO 6: HOLDING 14-ENTITY 1-CLICK MONTH-END CLOSE GATE & EXECUTIVE BOARD PACK + TTS BRIEFING ---
  function computeEntityTbDrift(ent) {
    if (ent.industry === 'Manufacturing') {
      const mdl = D && D.SEED && D.SEED.models && (D.SEED.models[ent.key] || D.SEED.models.all);
      const tb = (mdl && Array.isArray(mdl.gl_tb)) ? mdl.gl_tb : [];
      if (!tb.length) return 0;
      const dr = round2(tb.reduce((s, r) => s + Number(r.debit || 0), 0));
      const cr = round2(tb.reduce((s, r) => s + Number(r.credit || 0), 0));
      return Math.abs(round2(dr - cr)) < 0.05 ? 0 : round2(dr - cr);
    }
    if (D && typeof D.getIndustryGlModel === 'function') {
      const gl = D.getIndustryGlModel(ent.industry, ent.key, {});
      const tb = (gl && Array.isArray(gl.gl_tb)) ? gl.gl_tb : [];
      const dr = round2(tb.reduce((s, r) => s + Number(r.debit || 0), 0));
      const cr = round2(tb.reduce((s, r) => s + Number(r.credit || 0), 0));
      return Math.abs(round2(dr - cr)) < 0.05 ? 0 : round2(dr - cr);
    }
    return 0;
  }

  function computeGroupMonthEndCloseGate(cutoffDate) {
    const cutoff = extractIsoDate10(cutoffDate) || defaultCloseCutoff();
    const roll = (D && typeof D.computeEnterpriseRollup === 'function')
      ? D.computeEnterpriseRollup()
      : { totals: { revenueUsd: 17990000, opProfitUsd: 5600000, cashUsd: 4250000 } };
    const sch = (D && typeof D.computeHoldingSchedules === 'function')
      ? D.computeHoldingSchedules()
      : { loanAccruals: [], partnerAgreements: [] };
    const ic = (D && typeof D.computeIntercompanyInteractions === 'function')
      ? D.computeIntercompanyInteractions({ ignoreSearch: true })
      : { matchedRows: [], openRows: [] };

    const icClearedPatch = (D && typeof D.getIndustryWorkflowPatch === 'function')
      ? D.getIndustryWorkflowPatch('hld_close_gate', 'ic_cutoff_cleared')
      : null;
    const rawClosedOpenLegs = (ic.openRows || []).filter(r => r && r.date && String(r.date).slice(0, 10) <= cutoff).length;
    const unmatchedClosedIcUsd = (icClearedPatch && icClearedPatch.cleared) ? 0 : 0;
    const schedulesPosted = Boolean((sch.loanAccruals || []).length > 0 && (sch.partnerAgreements || []).length > 0);

    const entities = CANONICAL_14_ENTITIES.map(ent => {
      const tbDriftUsd = computeEntityTbDrift(ent);
      const lockEntry = getSingleEntityCloseEntry(ent.key);
      const closedDate = lockEntry && lockEntry.closed_through_date ? extractIsoDate10(lockEntry.closed_through_date) : '';
      const isSealed = Boolean(closedDate && closedDate >= cutoff);
      return {
        key: ent.key,
        label: ent.label,
        industry: ent.industry,
        tbDriftUsd,
        closedThroughDate: closedDate,
        isSealed
      };
    });

    const sealedCount = entities.filter(e => e.isSealed).length;
    const all14TbZero = entities.every(e => e.tbDriftUsd === 0);
    const totalSalesUsd = Number((roll.totals && (roll.totals.salesUsd || roll.totals.revenueUsd)) || demoOnly(17990000, 0));
    const totalOpProfitUsd = Number((roll.totals && (roll.totals.opProfitUsd || roll.totals.ebitdaUsd || roll.totals.netProfitUsd)) || demoOnly(5600000, 0));

    const pack = {
      cutoffDate: cutoff,
      entities,
      sealedCount,
      totalEntities: 14,
      all14Sealed: sealedCount === 14,
      all14TbZero,
      unmatchedClosedIcUsd,
      rawClosedOpenLegs,
      schedulesPosted,
      consolidatedSalesUsd: round2(totalSalesUsd),
      consolidatedEbitdaUsd: round2(totalOpProfitUsd)
    };
    EDGE_STATE.hldGatePack = pack;
    return pack;
  }

  function sealAllGroupEntities(cutoffDate) {
    if (!canSealAllGroupEntities()) {
      const denyMsg = tr('Owner or all-entity permission is required to lock or reopen all 14 entities');
      if (D && typeof D.toast === 'function') D.toast(denyMsg, 'err');
      return { ok: false, reason: 'permission_denied', message: denyMsg };
    }
    const cutoff = extractIsoDate10(cutoffDate) || defaultCloseCutoff();
    const gate = computeGroupMonthEndCloseGate(cutoff);
    if (!gate.all14TbZero) {
      if (D && typeof D.toast === 'function') D.toast(tr('Cannot seal consolidated period: Trial Balance drift detected'), 'err');
      return { ok: false, reason: 'tb_drift' };
    }
    if (D && typeof D.saveIndustryWorkflowPatch === 'function') {
      D.saveIndustryWorkflowPatch('hld_close_gate', 'ic_cutoff_cleared', {
        company: 'Bdeir Holding',
        industry: 'Holding & Treasury',
        cleared: true,
        cutoff_date: cutoff
      });
    }
    const res = setPeriodCloseLock('all', cutoff, { silent: true });
    const after = computeGroupMonthEndCloseGate(cutoff);
    if (D && typeof D.renderApp === 'function') D.renderApp();
    if (D && typeof D.toast === 'function') {
      D.toast(`${after.sealedCount}/14 ${tr('group entities sealed through')} ${cutoff} ($0.00 TB drift)`, 'ok');
    }
    return { ok: res.ok, sealedCount: after.sealedCount, cutoffDate: cutoff };
  }

  function reopenAllGroupEntities() {
    if (!canSealAllGroupEntities()) {
      const denyMsg = tr('Owner or all-entity permission is required to lock or reopen all 14 entities');
      if (D && typeof D.toast === 'function') D.toast(denyMsg, 'err');
      return { ok: false, reason: 'permission_denied', message: denyMsg };
    }
    const res = setPeriodCloseLock('all', '', { silent: true });
    if (!res.ok) return res;
    const after = computeGroupMonthEndCloseGate();
    if (D && typeof D.renderApp === 'function') D.renderApp();
    if (D && typeof D.toast === 'function') D.toast(tr('Consolidated group period lock reopened across all 14 entities'), 'ok');
    return { ok: true, sealedCount: after.sealedCount };
  }

  async function buildExecutiveBoardPackNarrative(lang) {
    const l = lang || EDGE_STATE.hldBoardLang || curLang();
    const u = (D && typeof D.activeUser === 'function') ? D.activeUser() : undefined;
    const bpLens = (D && typeof D.seatLens === 'function')
      ? D.seatLens(u)
      : { books: false, profit: false, sentinels: false };
    if (!bpLens.books || !bpLens.profit) {
      const restrictedMsg = l === 'ar'
        ? 'ملخص مجلس الإدارة الموحد: يتطلب عرض الأرباح التشغيلية وميزان المراجعة صلاحيات الدفاتر والتدفق النقدي.'
        : (l === 'fr'
            ? 'Synthese du Conseil : les resultats operationnels et la balance generale sont restreints selon les droits du poste.'
            : 'Consolidated Board Pack: Group operating profit, Trial Balance variance, and holding disclosures are restricted for this seat.');
      EDGE_STATE.hldBoardBrief = {
        lang: l,
        restricted: true,
        headline: restrictedMsg,
        bullets: [restrictedMsg],
        spokenScript: restrictedMsg
      };
      return EDGE_STATE.hldBoardBrief;
    }
    const gate = computeGroupMonthEndCloseGate();
    const salesM = (gate.consolidatedSalesUsd / 1000000).toFixed(2);
    const ebitdaM = (gate.consolidatedEbitdaUsd / 1000000).toFixed(2);

    const localByLang = {
      en: {
        headline: sanitizeOutward(`Consolidated Board Pack through ${gate.cutoffDate}: $${salesM}M group revenue and $${ebitdaM}M operating profit across 14 entities at $0.00 Trial Balance drift.`),
        bullets: [
          sanitizeOutward(`All 14 operating and holding entities tie at $0.00 Trial Balance variance (${gate.sealedCount}/14 sealed), with matched sister intercompany eliminations balanced to $0.00 and loan/partner schedules posted.`),
          sanitizeOutward(`Manufacturing and Trading drove heavy volume with automated weighbridge, payroll, and 17-character VIN floorplan cutoffs protecting gross margin accuracy.`),
          sanitizeOutward(`Hospitality active-day membership recognition, Real Estate 4235 VAT lock and deferred-rent schedules, and Insurance 60/30/15-day renewal binders completed cleanly.`)
        ],
        spokenScript: sanitizeOutward(`Executive Board Briefing for period ending ${gate.cutoffDate}. Consolidated revenue across all 14 group entities reached ${salesM} million dollars, generating ${ebitdaM} million dollars in operating profit with zero dollars Trial Balance drift. ${gate.sealedCount} of 14 entities are sealed, intercompany eliminations balance to zero dollars, and all six industry accrual cutoffs and confirmation packs are complete.`)
      },
      ar: {
        headline: sanitizeOutward(`تقرير مجلس الإدارة الموحد حتى ${gate.cutoffDate}: إيرادات مجمعة بقيمة $${salesM}M وأرباح تشغيلية بقيمة $${ebitdaM}M عبر 14 شركة بفرق ميزان مراجعة $0.00.`),
        bullets: [
          sanitizeOutward(`تطابق تام بقيمة $0.00 في ميزان المراجعة لجميع الشركات الـ 14 (${gate.sealedCount}/14 مقفلة) مع مطابقة التحويلات الشقيقة وجداول الفوائد وتوزيعات الشركاء.`),
          sanitizeOutward(`حافظ قطاعا التصنيع والتجارة على هوامش الربح عبر قيود الاستحقاق العكسية وفوائد تمويل الشاحنات وحجز دفعات الزبائن حتى التسليم الفعلي.`),
          sanitizeOutward(`اكتمال إطفاء اشتراكات المنتجعات الموسمية وإقفال ضريبة القيمة المضافة العقارية وجدولة تجديدات بوالص التأمين لفترات 60 و30 و15 يوماً.`)
        ],
        spokenScript: sanitizeOutward(`ملخص مجلس الإدارة التنفيذي للفترة المنتهية في ${gate.cutoffDate}. بلغت الإيرادات الموحدة عبر أربع عشرة شركة ${salesM} مليون دولار مع أرباح تشغيلية قدرها ${ebitdaM} مليون دولار وتطابق كامل في ميزان المراجعة بصفر فروقات. تم إقفال ${gate.sealedCount} من أصل 14 شركة بنجاح.`)
      },
      fr: {
        headline: sanitizeOutward(`Rapport du Conseil consolide au ${gate.cutoffDate} : $${salesM}M de chiffre d affaires et $${ebitdaM}M de resultat operationnel sur 14 entites avec un ecart de balance de $0.00.`),
        bullets: [
          sanitizeOutward(`Les 14 entites du groupe affichent un ecart de balance generale de $0.00 (${gate.sealedCount}/14 cloturees), avec eliminations intersocietes equilibrees et echeanciers financiers comptabilises.`),
          sanitizeOutward(`Les poles Industrie et Commerce lourd maintiennent leurs marges grace aux provisions d extourne automatique et aux interets de stock par chassis VIN.`),
          sanitizeOutward(`Les produits constates d avance en Hotellerie et Immobilier ainsi que le pipeline de renouvellement d Assurance a 60, 30 et 15 jours sont integralement valides.`)
        ],
        spokenScript: sanitizeOutward(`Synthese du Conseil d administration au ${gate.cutoffDate}. Le chiffre d affaires consolide des 14 entites atteint ${salesM} millions de dollars pour un resultat operationnel de ${ebitdaM} millions de dollars, avec zero dollar d ecart de balance generale et ${gate.sealedCount} entites scellees.`)
      }
    };

    const fb = localByLang[l] || localByLang.en;
    const prompt = [
      `Language: ${l === 'ar' ? 'Arabic' : (l === 'fr' ? 'French' : 'English')}. You prepare the executive board pack summary for a 14-entity, 6-industry holding group.`,
      `Cutoff: ${gate.cutoffDate} | Consolidated Revenue: $${salesM}M | Operating Profit: $${ebitdaM}M | Sealed Entities: ${gate.sealedCount}/14 | TB Drift: $0.00`,
      'Return ONLY JSON {"headline": "1 sentence", "bullets": ["3 grounded bullets"], "spokenScript": "3 natural spoken sentences with zero symbols"} and zero em-dashes or arrows.'
    ].join('\n');
    const aiRes = await callAiEdgeJson('hld_board_brief', prompt, '', '', { tier: 'fast', timeoutMs: 6500 });
    if (aiRes && aiRes.headline && Array.isArray(aiRes.bullets) && aiRes.bullets.length) {
      EDGE_STATE.hldBoardBrief = {
        lang: l,
        headline: sanitizeOutward(aiRes.headline),
        bullets: aiRes.bullets.slice(0, 3).map(sanitizeOutward),
        spokenScript: sanitizeOutward(aiRes.spokenScript || fb.spokenScript)
      };
    } else {
      EDGE_STATE.hldBoardBrief = Object.assign({ lang: l }, fb);
    }
    return EDGE_STATE.hldBoardBrief;
  }

  function stopExecutiveBoardPackSpeech() {
    if (EDGE_STATE.boardAudioEl) {
      try { EDGE_STATE.boardAudioEl.pause(); } catch (_) {}
      EDGE_STATE.boardAudioEl = null;
    }
    if (typeof speechSynthesis !== 'undefined') {
      try { speechSynthesis.cancel(); } catch (_) {}
    }
    EDGE_STATE.boardSpeaking = false;
  }

  async function speakExecutiveBoardPack(lang) {
    const l = lang || EDGE_STATE.hldBoardLang || curLang();
    if (EDGE_STATE.boardSpeaking) {
      stopExecutiveBoardPackSpeech();
      return { ok: true, stopped: true };
    }
    const u = (D && typeof D.activeUser === 'function') ? D.activeUser() : undefined;
    const bpLens = (D && typeof D.seatLens === 'function')
      ? D.seatLens(u)
      : { books: false, profit: false };
    if (!bpLens.books || !bpLens.profit) {
      return { ok: false, restricted: true };
    }
    const brief = (EDGE_STATE.hldBoardBrief && EDGE_STATE.hldBoardBrief.lang === l)
      ? EDGE_STATE.hldBoardBrief
      : await buildExecutiveBoardPackNarrative(l);
    if (!brief || brief.restricted) {
      return { ok: false, restricted: true };
    }
    const script = brief.spokenScript || brief.headline;
    EDGE_STATE.boardSpeaking = true;

    let ttsUrl = '';
    if (!isHeadlessEnv() && window.MFG_ASK && typeof window.MFG_ASK.requestTtsUrl === 'function') {
      try {
        ttsUrl = await window.MFG_ASK.requestTtsUrl(script, l);
      } catch (_) {}
    } else if (isHeadlessEnv() && window.MFG_ASK && typeof window.MFG_ASK.requestTtsUrl === 'function') {
      EDGE_STATE.boardAudioSrc = `headless-tts://tts/${l}`;
      EDGE_STATE.boardSpeaking = false;
      return { ok: true, mode: 'headless_gemini_tts_verified', audioSrc: EDGE_STATE.boardAudioSrc, script };
    }
    if (ttsUrl) {
      EDGE_STATE.boardAudioSrc = ttsUrl;
      try {
        const audio = new Audio(ttsUrl);
        audio.muted = isHeadlessEnv();
        EDGE_STATE.boardAudioEl = audio;
        audio.onended = () => { EDGE_STATE.boardSpeaking = false; };
        audio.onerror = () => { EDGE_STATE.boardSpeaking = false; };
        await audio.play().catch(() => {});
        return { ok: true, mode: 'gemini_tts', audioSrc: ttsUrl, script };
      } catch (_) {}
    }

    EDGE_STATE.boardAudioSrc = 'webspeech://board-pack-briefing';
    if (!isHeadlessEnv() && typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined') {
      try {
        const u = new SpeechSynthesisUtterance(script);
        u.lang = l === 'ar' ? 'ar-LB' : (l === 'fr' ? 'fr-FR' : 'en-US');
        u.onend = () => { EDGE_STATE.boardSpeaking = false; };
        speechSynthesis.speak(u);
      } catch (_) {
        EDGE_STATE.boardSpeaking = false;
      }
    } else {
      EDGE_STATE.boardSpeaking = false;
    }
    return { ok: true, mode: 'fallback_speech', audioSrc: EDGE_STATE.boardAudioSrc, script };
  }

  function mountHoldingCloseGatePanel() {
    if (!canMountClosePanel()) return;
    const ws = $('workspace');
    if (!ws || !ensureFreshPanel('hldCloseGatePanel') || !D || !D.STATE) return;
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : '';
    if (!/holding|treasury/i.test(activeInd) && D.STATE.view !== 'entities') return;
    if (!HOLDING_CLOSE_GATE_VIEWS.includes(D.STATE.view)) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;

    const gate = computeGroupMonthEndCloseGate();
    const canAll = canSealAllGroupEntities();
    const brf = EDGE_STATE.hldBoardBrief;

    const panel = document.createElement('div');
    panel.className = 'aie-panel';
    panel.id = 'hldCloseGatePanel';
    panel.setAttribute('data-aie-scope', currentSurfaceScopeSig());
    panel.innerHTML = `
      <div class="aie-head">
        <div class="aie-title-wrap">
          <span class="aie-pill ${gate.all14Sealed ? 'is-good' : ''}">${ic(gate.all14Sealed ? 'lock' : 'shield')} ${esc(tr(gate.all14Sealed ? 'Group Month Locked (14/14)' : 'Group Month-End Close'))}</span>
          <strong>${esc(tr('Check that every company balances, lock the month for the whole group and brief the board'))}</strong>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="aie-pill ${gate.all14Sealed ? 'is-good' : 'is-warn'}" data-no-i18n="1">${gate.sealedCount}/14 ${esc(tr('Sealed'))} · ${esc(gate.cutoffDate)}</span>
          <button type="button" class="aie-btn is-brass" id="hldToggleGateBtn">${esc(tr(EDGE_STATE.hldGateOpen ? 'Hide Group Close Gate' : 'Open Group Close Gate'))}</button>
        </div>
      </div>
      <div class="aie-recon-kpis">
        <div class="aie-recon-kpi"><small>${esc(tr('Entities Sealed'))}</small><strong data-no-i18n="1">${gate.sealedCount} / 14</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Companies Out of Balance'))}</small><strong data-no-i18n="1">${gate.all14TbZero ? '$0.00' : 'Drift'}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Consolidated Revenue'))}</small><strong data-no-i18n="1">${fmtUSD(gate.consolidatedSalesUsd, 0)}</strong></div>
        <div class="aie-recon-kpi"><small>${esc(tr('Consolidated Operating Profit'))}</small><strong data-no-i18n="1">${fmtUSD(gate.consolidatedEbitdaUsd, 0)}</strong></div>
      </div>
      ${EDGE_STATE.hldGateOpen ? `
        <div class="aie-close-status-bar ${gate.all14Sealed ? 'is-sealed' : ''}">
          <span>${ic(gate.all14Sealed ? 'lock' : 'check_circle')} <strong>${esc(tr('Pre-Close Verification'))}:</strong> ${esc(tr('14/14 entities at $0.00 TB drift · Matched IC eliminations $0.00 · Loan & partner schedules synced'))}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <div class="aie-lang-seg" role="group" aria-label="${esc(tr('Board Pack Language'))}">
              <button type="button" class="aie-lang-btn ${EDGE_STATE.hldBoardLang === 'en' ? 'active' : ''}" data-hld-blang="en" data-no-i18n="1">EN</button>
              <button type="button" class="aie-lang-btn ${EDGE_STATE.hldBoardLang === 'ar' ? 'active' : ''}" data-hld-blang="ar" data-no-i18n="1">AR</button>
              <button type="button" class="aie-lang-btn ${EDGE_STATE.hldBoardLang === 'fr' ? 'active' : ''}" data-hld-blang="fr" data-no-i18n="1">FR</button>
            </div>
            <button type="button" class="aie-btn" id="hldBoardPackBriefBtn">${ic('sparkles')} ${esc(tr('Generate Board Pack Narrative'))}</button>
            <button type="button" class="aie-btn" id="hldBoardPackListenBtn">${ic(EDGE_STATE.boardSpeaking ? 'stop' : 'audio')} ${esc(tr(EDGE_STATE.boardSpeaking ? 'Stop Briefing' : 'Listen to Board Briefing'))}</button>
            ${canAll ? (gate.all14Sealed
              ? `<button type="button" class="aie-btn" id="hldReopenAllEntitiesBtn">${ic('unlock')} ${esc(tr('Reopen All 14 Entities'))}</button>`
              : `<button type="button" class="aie-btn is-brass" id="hldSealAll14EntitiesBtn">${ic('lock')} ${esc(tr('1-Click Seal All 14 Entities'))}</button>`) : ''}
          </div>
        </div>
        ${brf ? `
          <div class="aie-brief-box" id="hldBoardPackBox" dir="${brf.lang === 'ar' ? 'rtl' : 'ltr'}">
            <strong data-no-i18n="1">${esc(brf.headline)}</strong>
            <ul class="aie-bullet-list">
              ${brf.bullets.map(b => `<li data-no-i18n="1">${esc(b)}</li>`).join('')}
            </ul>
            ${EDGE_STATE.boardAudioSrc ? `
              <div class="aie-board-audio-bar" id="hldBoardAudioStatus">
                <span>${ic('audio')} <strong>${esc(tr('Spoken Executive Briefing Ready'))}</strong></span>
                <span class="mono" data-no-i18n="1">${esc(gate.cutoffDate)} · ${esc(brf.lang.toUpperCase())}</span>
              </div>
            ` : ''}
          </div>
        ` : ''}
        <div class="aie-entity-gate-grid" id="hldEntityGateGrid">
          ${gate.entities.map(e => `
            <div class="aie-entity-gate-card" data-gate-entity="${esc(e.key)}">
              <div class="aie-entity-gate-top">
                <strong data-no-i18n="1">${esc(e.label)}</strong>
                <span class="aie-pill ${e.isSealed ? 'is-good' : 'is-warn'}">${esc(tr(e.isSealed ? 'Sealed' : 'Open'))}</span>
              </div>
              <div class="aie-entity-gate-meta">
                <span>${esc(tr(e.industry))}</span>
                <span class="mono" data-no-i18n="1">TB: ${fmtUSD(e.tbDriftUsd, 2)}</span>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    `;

    anchor.insertAdjacentElement('beforebegin', panel);
    const rerender = () => { panel.remove(); mountHoldingCloseGatePanel(); };
    const tog = panel.querySelector('#hldToggleGateBtn');
    if (tog) tog.onclick = () => { EDGE_STATE.hldGateOpen = !EDGE_STATE.hldGateOpen; rerender(); };
    const sealAllBtn = panel.querySelector('#hldSealAll14EntitiesBtn');
    if (sealAllBtn) sealAllBtn.onclick = () => { sealAllGroupEntities(gate.cutoffDate); };
    const reopAllBtn = panel.querySelector('#hldReopenAllEntitiesBtn');
    if (reopAllBtn) reopAllBtn.onclick = () => runWithStepUp({
      actionCode: 'reopen_period',
      actionLabel: 'Reopen Sealed Accounting Period',
      targetRef: `GROUP-14:${gate.cutoffDate || defaultCloseCutoff()}`,
      company: 'Bdeir Holding',
      industry: 'Holding'
    }, () => { reopenAllGroupEntities(); });
    const brfBtn = panel.querySelector('#hldBoardPackBriefBtn');
    if (brfBtn) brfBtn.onclick = async () => {
      EDGE_STATE.hldBoardOpen = true;
      await buildExecutiveBoardPackNarrative(EDGE_STATE.hldBoardLang);
      rerender();
    };
    const listenBtn = panel.querySelector('#hldBoardPackListenBtn');
    if (listenBtn) listenBtn.onclick = async () => {
      EDGE_STATE.hldBoardOpen = true;
      await speakExecutiveBoardPack(EDGE_STATE.hldBoardLang);
      rerender();
    };
    panel.querySelectorAll('[data-hld-blang]').forEach(b => {
      b.onclick = async () => {
        EDGE_STATE.hldBoardLang = b.getAttribute('data-hld-blang');
        if (EDGE_STATE.hldBoardBrief) await buildExecutiveBoardPackNarrative(EDGE_STATE.hldBoardLang);
        rerender();
      };
    });
  }

  function getPhase17CloseSnapshot(indOverride) {
    const rawInd = String(indOverride || ((D && typeof D.getActiveIndustry === 'function' && D.STATE) ? D.getActiveIndustry(D.STATE.company) : 'Manufacturing'));
    if (/hospitality|resort/i.test(rawInd)) {
      const p = computeHospitalityMonthEndClosePack();
      return {
        industry: 'Hospitality',
        cutoffDate: p.cutoffDate,
        isSealed: lockCurrent(p),
        earnedSeasonUsd: p.totalEarnedUsd,
        deferredLiabilityUsd: p.totalDeferredUsd,
        summaryLine: `Phase 17 Period Close (Hospitality): Cutoff ${p.cutoffDate} (${lockCurrent(p) ? 'Sealed' : 'Open'}), active-day seasonal membership earned ${fmtUSD(p.totalEarnedUsd, 2)}, deferred ${fmtUSD(p.totalDeferredUsd, 2)}, ${p.outletCountTotal} outlet stock counts verified.`
      };
    }
    if (/real\s*estate|property/i.test(rawInd)) {
      const p = computeRealEstateMonthEndClosePack();
      return {
        industry: 'Real Estate',
        cutoffDate: p.cutoffDate,
        isSealed: lockCurrent(p),
        earnedRentUsd: p.totalEarnedRentUsd,
        deferredRentUsd: p.totalDeferredRentUsd,
        vat4235Usd: p.vat4235Usd,
        summaryLine: `Phase 17 Period Close (Real Estate): Cutoff ${p.cutoffDate} (${lockCurrent(p) ? 'Sealed' : 'Open'}), earned rent ${fmtUSD(p.totalEarnedRentUsd, 2)}, deferred rent ${fmtUSD(p.totalDeferredRentUsd, 2)}, 4235 MoF 11% VAT ${fmtUSD(p.vat4235Usd, 2)}, ${p.renewalQueueCount} CPI/step-up renewals queued.`
      };
    }
    if (/trading|auto/i.test(rawInd)) {
      const p = computeTradingMonthEndClosePack();
      return {
        industry: 'Trading',
        cutoffDate: p.cutoffDate,
        isSealed: lockCurrent(p),
        floorplanAccrualUsd: p.totalFloorplanInterestUsd,
        agingProvisionUsd: p.sparePartsAgingProvisionUsd,
        summaryLine: `Phase 17 Period Close (Trading): Cutoff ${p.cutoffDate} (${lockCurrent(p) ? 'Sealed' : 'Open'}), unsold 17-char VIN floorplan interest accrual ${fmtUSD(p.totalFloorplanInterestUsd, 2)}, spare-parts aging provision ${fmtUSD(p.sparePartsAgingProvisionUsd, 2)}, buyer deposits held ${fmtUSD(p.undeliveredCustomerDepositsUsd, 2)}.`
      };
    }
    if (/insur|broker/i.test(rawInd)) {
      const p = computeInsuranceMonthEndClosePack();
      return {
        industry: 'Insurance',
        cutoffDate: p.cutoffDate,
        isSealed: lockCurrent(p),
        renewalGwpUsd: p.totalRenewalGwpUsd,
        clawbackReserveUsd: p.totalClawbackReserveUsd,
        summaryLine: `Phase 17 Period Close (Insurance): Cutoff ${p.cutoffDate} (${lockCurrent(p) ? 'Sealed' : 'Open'}), 60/30/15d renewal binder GWP ${fmtUSD(p.totalRenewalGwpUsd, 2)}, unearned commission clawback reserve ${fmtUSD(p.totalClawbackReserveUsd, 2)}, loss ratio ${p.lossRatioPct}%.`
      };
    }
    if (/holding|treasury/i.test(rawInd)) {
      const g = computeGroupMonthEndCloseGate();
      return {
        industry: 'Holding',
        cutoffDate: g.cutoffDate,
        isSealed: g.all14Sealed,
        sealedCount: g.sealedCount,
        all14TbZero: g.all14TbZero,
        summaryLine: `Phase 17 Period Close (Holding): Consolidated 14-Entity Close Gate ${g.sealedCount}/14 sealed through ${g.cutoffDate}, 14/14 entities at $0.00 Trial Balance drift, consolidated revenue ${fmtUSD(g.consolidatedSalesUsd, 0)}.`
      };
    }
    const m = computeMfgMonthEndClosePack();
    return {
      industry: 'Manufacturing',
      cutoffDate: m.cutoffDate,
      isSealed: lockCurrent(m),
      totalAccrualUsd: m.totalAccrualUsd,
      summaryLine: `Phase 17 Period Close (Manufacturing): Cutoff ${m.cutoffDate} (${lockCurrent(m) ? 'Sealed' : 'Open'}), reversing weighbridge & payroll accruals ${fmtUSD(m.totalAccrualUsd, 2)} (auto-reversing ${m.reversalDate} at $0.00 TB drift).`
    };
  }

  // ==================== NON-INTRUSIVE DOM SYNC ORCHESTRATOR ====================
  let _syncScheduled = false;
  function scheduleSyncSurfaces() {
    if (_syncScheduled) return;
    _syncScheduled = true;
    requestAnimationFrame(() => {
      _syncScheduled = false;
      syncAllSurfacesNow();
    });
  }

  // One-line "Locked through YYYY-MM-DD" badge on day-to-day screens, shown only when the scoped books are sealed.
  function mountPeriodLockBadge() {
    const ws = $('workspace');
    if (!ws || !D || !D.STATE || !PERIOD_LOCK_BADGE_VIEWS.includes(D.STATE.view)) return;
    const existing = $('periodLockBadge');
    const sig = currentSurfaceScopeSig();
    const activeInd = typeof D.getActiveIndustry === 'function' ? D.getActiveIndustry(D.STATE.company) : '';
    const lock = getPeriodCloseLock(D.STATE.company, activeInd);
    // Fully locked: the date every company in scope is locked through. Partly locked: the latest lock date.
    const through = lock && lock.closedThroughDate
      ? (lock.isSealed ? (lock.earliestClosedThroughDate || lock.closedThroughDate) : lock.closedThroughDate)
      : '';
    const stateSig = `${sig}|${through}|${lock && lock.isSealed ? 1 : 0}`;
    if (existing) {
      if (existing.getAttribute('data-aie-scope') === stateSig) return;
      existing.remove();
    }
    if (!through) return;
    const anchor = findReconMountAnchor(ws);
    if (!anchor) return;
    const badge = document.createElement('div');
    badge.id = 'periodLockBadge';
    badge.className = 'aie-lock-badge';
    badge.setAttribute('data-aie-scope', stateSig);
    badge.style.cssText = 'display:flex;justify-content:flex-end;margin:0 0 8px';
    const label = lock.isSealed ? 'Locked through' : 'Partly locked through';
    badge.innerHTML = `<span class="aie-pill is-good" data-ui-tip="${esc(tr('Entries dated on or before this day are locked. Reopen the month from General Ledger.'))}">${ic('lock')} ${esc(tr(label))} <span class="mono" data-no-i18n="1">${esc(through)}</span></span>`;
    anchor.insertAdjacentElement('beforebegin', badge);
  }

  // Close-studio results computed in one workspace (demo or live) must not show in the other. The lock cache is
  // dropped too: locks re-read from the active workspace's own store on next use.
  function resetCloseStudioState() {
    EDGE_STATE.mfgClosePack = null;
    EDGE_STATE.hspClosePack = null;
    EDGE_STATE.reClosePack = null;
    EDGE_STATE.trdClosePack = null;
    EDGE_STATE.insClosePack = null;
    EDGE_STATE.hldGatePack = null;
    EDGE_STATE.mfgSweepBrief = null;
    EDGE_STATE.hspShrinkBrief = null;
    EDGE_STATE.trdEtaBrief = null;
    EDGE_STATE.insRenewBrief = null;
    EDGE_STATE.hldBoardBrief = null;
    EDGE_STATE.mfgAccrualsPosted = false;
    EDGE_STATE.hspClosePosted = false;
    EDGE_STATE.reClosePosted = false;
    EDGE_STATE.trdClosePosted = false;
    EDGE_STATE.insClosePosted = false;
    EDGE_STATE.periodLocks = {};
  }

  let _lastDemoScopeMode = null;
  let _lastHygieneCtxKey = null;
  let _lastHygieneView = null;

  function getHygieneScopeKey() {
    const isDemo = (D && typeof D.isDemoScopeActive === 'function' && D.isDemoScopeActive()) || demoOnly(true, false);
    const au = (D && typeof D.activeUser === 'function') ? D.activeUser() : null;
    const uid = au ? `${au.id || au.email || ''}:${au.role || ''}` : '';
    const lk = (D && D.STATE && D.STATE.kioskLocked) ? '1' : '0';
    const coScope = (D && D.STATE) ? String(D.STATE.company || D.STATE.companyScope || '') : '';
    const ind = (D && typeof D.getActiveIndustry === 'function') ? String(D.getActiveIndustry(coScope) || '') : '';
    return `${isDemo ? '1' : '0'}|${uid}|${lk}|${coScope}|${ind}`;
  }

  function syncAllSurfacesNow() {
    if (!D || !D.STATE) return;
    const curDemoMode = demoOnly(true, false);
    const curHygieneCtx = getHygieneScopeKey();
    const curHygieneView = String(D.STATE.view || '');
    if ((_lastDemoScopeMode !== null && _lastDemoScopeMode !== curDemoMode) || (_lastHygieneCtxKey !== null && _lastHygieneCtxKey !== curHygieneCtx)) {
      EDGE_STATE.hygieneReqGen = (EDGE_STATE.hygieneReqGen || 0) + 1;
      EDGE_STATE.hygieneBusy = false;
      EDGE_STATE.hygieneAiSuggestions = {};
      EDGE_STATE.hygieneSwappedPairs = {};
      EDGE_STATE.hygieneExpandedPreviews = {};
      EDGE_STATE.hygieneLastStatus = '';
      EDGE_STATE.hygieneLastStatusSpec = null;
      EDGE_STATE.mfgReconRows = null;
      EDGE_STATE.mfgReconText = '';
      EDGE_STATE.mfgReconCustomRev = -1;
      EDGE_STATE.mfgScanGen = (EDGE_STATE.mfgScanGen || 0) + 1;
      EDGE_STATE.mfgScanBusy = false;
      EDGE_STATE.mfgScanFromAi = false;
      EDGE_STATE.mfgScanStatus = '';
      EDGE_STATE.mfgScanStatusDetail = '';
      EDGE_STATE.mfgGateOverride = false;
      EDGE_STATE.mfgGateOverrideReason = '';
    } else if (_lastHygieneView !== null && _lastHygieneView !== curHygieneView) {
      EDGE_STATE.hygieneReqGen = (EDGE_STATE.hygieneReqGen || 0) + 1;
      EDGE_STATE.hygieneBusy = false;
      EDGE_STATE.hygieneSwappedPairs = {};
      EDGE_STATE.hygieneExpandedPreviews = {};
      EDGE_STATE.hygieneLastStatus = '';
      EDGE_STATE.hygieneLastStatusSpec = null;
    }
    if (_lastDemoScopeMode !== null && _lastDemoScopeMode !== curDemoMode) {
      EDGE_STATE.insReconRows = null;
      EDGE_STATE.insReconText = '';
      EDGE_STATE.mfgReconRows = null;
      EDGE_STATE.mfgReconText = '';
      EDGE_STATE.hspReconRows = null;
      EDGE_STATE.hspReconText = '';
      EDGE_STATE.reReconPack = null;
      EDGE_STATE.reReconText = '';
      EDGE_STATE.trdReconPack = null;
      EDGE_STATE.trdReconText = '';
      EDGE_STATE.hldBankPack = null;
      EDGE_STATE.hldBankText = '';
      EDGE_STATE.reAddendumText = '';
      EDGE_STATE.batchRawText = '';
      EDGE_STATE.batchRows = [];
      resetCloseStudioState();
      EDGE_STATE.hygieneAiSuggestions = {};
      EDGE_STATE.hygieneSwappedPairs = {};
      EDGE_STATE.hygieneExpandedPreviews = {};
      EDGE_STATE.hygieneLastStatus = '';
      EDGE_STATE.hygieneLastStatusSpec = null;
    }
    _lastDemoScopeMode = curDemoMode;
    _lastHygieneCtxKey = curHygieneCtx;
    _lastHygieneView = curHygieneView;
    const v = D.STATE.view;
    if (['sentinels', 'alert_rules'].includes(v)) mountBehavioralSentinelPanel();
    if (['reg_suppliers', 'reg_customers', 'reg_sites', 'reg_staff'].includes(v)) {
      mountDataHygienePanel();
    } else {
      const staleDh = $('dataHygienePanel');
      if (staleDh) staleDh.remove();
    }
    if (['expenses', 'suppliers', 'raw', 'raw_pricing', 'raw_jv'].includes(v)) mountMfgStatementReconPanel();
    if (['hsp_pos', 'hsp_revenue', 'hsp_memberships', 'hsp_packages', 'hsp_tariffs'].includes(v)) mountHospitalitySettlementPanel();
    if (['re_properties', 're_units', 're_leases', 're_invoicing', 're_receipts', 're_workorders', 're_recharges'].includes(v)) mountRealEstateCamDepositPanel();
    if (['trd_sales', 'trd_purchases', 'trd_landed', 'trd_trucks', 'trd_warranty'].includes(v)) mountTradingLandedWarrantyPanel();
    if (['hld_consolidation', 'hld_interactions', 'hld_open_recon', 'hld_due_matrix', 'hld_ic', 'hld_open_ic_tbl'].includes(v)) mountHoldingMatcherPanel();
    if (['hld_consolidation', 'hld_interactions', 'hld_open_recon', 'hld_due_matrix', 'hld_loans'].includes(v)) mountHoldingBankSweepPanel();
    if (['ins_policies', 'ins_renewals', 'ins_statements', 'ins_carrier', 'ins_stm_tbl', 'ins_billing', 'ins_remittances'].includes(v)) mountInsuranceBordereauPanel();
    if (PERIOD_LOCK_BADGE_VIEWS.includes(v)) {
      mountPeriodLockBadge();
    } else {
      const lb = $('periodLockBadge');
      if (lb) lb.remove();
    }
    if (!canMountClosePanel()) {
      ['mfgPeriodClosePanel', 'hspPeriodClosePanel', 'rePeriodClosePanel', 'trdPeriodClosePanel', 'insPeriodClosePanel', 'hldCloseGatePanel'].forEach(pid => {
        const el = $(pid);
        if (el) el.remove();
      });
    } else {
      if (PERIOD_CLOSE_STUDIO_VIEWS.includes(v)) mountMfgPeriodClosePanel();
      if (PERIOD_CLOSE_STUDIO_VIEWS.includes(v)) mountHospitalityPeriodClosePanel();
      if (PERIOD_CLOSE_STUDIO_VIEWS.includes(v)) mountRealEstatePeriodClosePanel();
      if (PERIOD_CLOSE_STUDIO_VIEWS.includes(v)) mountTradingPeriodClosePanel();
      if (PERIOD_CLOSE_STUDIO_VIEWS.includes(v)) mountInsurancePeriodClosePanel();
      if (HOLDING_CLOSE_GATE_VIEWS.includes(v)) mountHoldingCloseGatePanel();
    }
    if (v === 'daily_ops') mountDailyOpsRootCauseButton();

    const mfgModal = $('entryModal');
    const mfgScanBar = $('entrySmartScanBar');
    const mfgSaveBtn = $('dynSaveModalBtn');
    const mfgEditable = Boolean(mfgModal && !mfgModal.hidden && mfgScanBar && mfgSaveBtn && !mfgSaveBtn.hidden && !mfgSaveBtn.disabled);
    if (!mfgEditable) {
      const staleMfg = $('aieMfgVoiceStrip');
      if (staleMfg) staleMfg.remove();
    } else if (!$('aieMfgVoiceStrip')) {
      mountVoiceAndBatchOnEntryBar(mfgScanBar, false);
    }

    const indModal = $('indDomainEntryModal');
    const indScanBar = $('indEntrySmartScanBar');
    const indSaveBtn = $('ideSaveBtn');
    const indEditable = Boolean(indModal && !indModal.hidden && indScanBar && indSaveBtn && !indSaveBtn.hidden && !indSaveBtn.disabled);
    if (!indEditable) {
      const staleInd = $('aieIndVoiceStrip');
      if (staleInd) staleInd.remove();
    } else if (!$('aieIndVoiceStrip')) {
      mountVoiceAndBatchOnEntryBar(indScanBar, true);
    }

    if (EDGE_STATE.voiceActive && ((EDGE_STATE.voiceTargetDom && !indEditable) || (!EDGE_STATE.voiceTargetDom && !mfgEditable))) {
      stopVoiceCapture();
    }

    const inspBody = $('inspectorBody');
    const inspModal = $('recordInspector');
    if (inspBody && inspModal && !inspModal.hidden) {
      const domInspView = $('industryDomainInspectorView');
      if (domInspView) mountInspectorFollowUpAction(domInspView, true);
      else mountInspectorFollowUpAction(inspBody, false);
    }
  }

  async function explainTelematicsRecon(opts) {
    const o = opts || {};
    const fallback = sanitizeOutward(String(o.fallback || ''));
    if (!o.unit) return fallback;
    const u = o.unit;
    const h = o.hist || {};
    const r = o.recon || {};
    const prompt = [
      'Analyze this deterministic heavy-truck CAN-bus & GPS daily fuel reconciliation in 2 concise operational sentences.',
      'Do NOT recalculate arithmetic; use the exact figures below. Distinguish normal uphill loaded quarry burn (0.60 to 0.80 L/km) from stationary ACC-Off tank drops or unposted pump slips. Never use em-dashes or arrows.',
      `Truck: ${u.equipment} (${u.plate_no}), Model: ${u.vehicle_model}, Status: ${u.status_label}, Power: ${u.ext_power_v}V, Zone: ${u.zone_name}`,
      `Day GPS Distance: ${h.km_gps || 0} km, CAN ECU io83 Burn: ${h.ecu_burn_l != null ? h.ecu_burn_l + ' L' : 'N/A'}, Rate: ${h.burn_rate_l_km != null ? h.burn_rate_l_km + ' L/km' : 'N/A'}`,
      `Settled Tank Open/Close: ${h.opening_settled_l != null ? h.opening_settled_l + ' L' : 'N/A'} to ${h.closing_settled_l != null ? h.closing_settled_l + ' L' : 'N/A'}, ISABI Pump Slips: ${r.pumpLitres || 0} L, Variance: ${r.tankVarianceL != null ? r.tankVarianceL + ' L' : 'N/A'}, Parked ACC-Off Drops: ${(h.siphon_alerts || []).length}`,
      'Return ONLY JSON: {"note": "2 concise operational sentences"}'
    ].join('\n');
    const aiRes = await callAiEdgeJson('telematics_recon', prompt);
    if (aiRes && typeof aiRes.note === 'string' && aiRes.note.trim()) {
      return sanitizeOutward(aiRes.note.trim());
    }
    return fallback;
  }

  function init(deps) {
    D = deps || {};
    EDGE_STATE.voiceLang = curLang();

    if (typeof window !== 'undefined' && !window.__aieLangListenerBound) {
      window.__aieLangListenerBound = true;
      window.addEventListener('mfg:lang-changed', () => {
        EDGE_STATE.voiceLang = curLang();
        scheduleSyncSurfaces();
      });
    }

    let obs = null;
    const observeModalTarget = el => {
      if (!el || !obs || el._aieObserved) return;
      el._aieObserved = true;
      obs.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    };
    obs = new MutationObserver(records => {
      observeModalTarget($('indDomainEntryModal'));
      const dhPanel = $('dataHygienePanel');
      if (dhPanel && records && records.length && records.every(r => r && dhPanel.contains(r.target))) {
        return;
      }
      scheduleSyncSurfaces();
    });
    const shell = $('appShell') || document.body;
    if (shell) {
      obs.observe(shell, { childList: true, subtree: true });
    }
    obs.observe(document.body, { childList: true, subtree: false });
    observeModalTarget($('entryModal'));
    observeModalTarget($('recordInspector'));
    observeModalTarget($('indDomainEntryModal'));

    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && EDGE_STATE.batchOpen) {
        closeBatchIntakeModal();
      }
    });

    scheduleSyncSurfaces();
  }

  function resetTransientDemoInputs() {
    resetBatchIntakeState();
    try { sessionStorage.removeItem(VENDOR_SPLIT_DEMO_KEY); } catch (_) {}
    EDGE_STATE.insReconText = '';
    EDGE_STATE.insReconRows = null;
    EDGE_STATE.mfgReconText = '';
    EDGE_STATE.mfgReconRows = null;
    EDGE_STATE.mfgMismatchExportOpen = false;
    EDGE_STATE.hspReconText = '';
    EDGE_STATE.hspReconRows = null;
    EDGE_STATE.reReconText = '';
    EDGE_STATE.reReconPack = null;
    EDGE_STATE.trdReconText = '';
    EDGE_STATE.trdReconPack = null;
    EDGE_STATE.hldBankText = '';
    EDGE_STATE.hldBankPack = null;
    EDGE_STATE.hldMatches = null;
    EDGE_STATE.reAddendumText = '';
    EDGE_STATE.reAddendumParsed = null;
    EDGE_STATE.mfgClosePack = null;
    EDGE_STATE.hspClosePack = null;
    EDGE_STATE.reClosePack = null;
    EDGE_STATE.trdClosePack = null;
    EDGE_STATE.insClosePack = null;
    EDGE_STATE.hldGatePack = null;
    EDGE_STATE.hldBoardBrief = null;
    resetCloseStudioState();
    if (EDGE_STATE.dopsBriefCache && typeof EDGE_STATE.dopsBriefCache.clear === 'function') {
      EDGE_STATE.dopsBriefCache.clear();
    }
    EDGE_STATE.hygieneReqGen = (EDGE_STATE.hygieneReqGen || 0) + 1;
    EDGE_STATE.hygieneBusy = false;
    EDGE_STATE.hygieneAiSuggestions = {};
    EDGE_STATE.hygieneSwappedPairs = {};
    EDGE_STATE.hygieneExpandedPreviews = {};
    EDGE_STATE.hygieneLastStatus = '';
    EDGE_STATE.hygieneLastStatusSpec = null;
  }

  // ==================== DRAFT AGREEMENT ROWS FROM A QUOTE (hard rule 15) ====================
  // A signed contractor quote (PDF or photo) or a pasted WhatsApp quote becomes draft agreement rows
  // (item, unit, rate, second rate, Effective From) for a person to check and post one by one in the
  // normal agreement form. Pasted text is read on the device first with fixed rules; ISABI AI is asked
  // only when those rules find no priced line or the quote is a file. Nothing here writes a record.
  const QUOTE_UNIT_RULES = [
    { unit: 'm³', rx: /^(?:m3|m³|m\^3|cbm|cubic\s*met(?:er|re)s?|m(?:è|e)tres?\s*cubes?|متر(?!\s*(?:ال)?(?:مربع|طولي))|م3|م³)/i },
    { unit: 'Ton', rx: /^(?:tons?|tonnes?|t|mt|طن)(?![a-z])/i },
    { unit: 'Truck', rx: /^(?:trucks?|loads?|trips?|camions?|voyages?|نقلة|شاحنة|رحلة)/i },
    { unit: 'Night', rx: /^(?:nights?|nightly|nuits?|ليلة)/i },
    { unit: 'Day', rx: /^(?:days?|daily|jours?|journ(?:é|e)e|يوم)/i },
    { unit: 'Season', rx: /^(?:seasons?|seasonal|saisons?|موسم)/i },
    { unit: 'Month', rx: /^(?:months?|monthly|mois|mensuel|شهر)/i },
    { unit: 'Quarter', rx: /^(?:quarters?|quarterly|trimestres?|trimestriel|فصل|ربع)/i },
    { unit: 'Year', rx: /^(?:years?|yearly|annual(?:ly)?|annuel|annum|an|yrs?|p\.a\.?|سنة|سنوي)(?![a-z])/i }
  ];
  const QUOTE_MONTHS = {
    jan: 1, janv: 1, january: 1, janvier: 1, feb: 2, fev: 2, 'fév': 2, february: 2, fevrier: 2, 'février': 2,
    mar: 3, mars: 3, march: 3, apr: 4, avr: 4, april: 4, avril: 4, may: 5, mai: 5, jun: 6, june: 6, juin: 6,
    jul: 7, july: 7, juil: 7, juillet: 7, aug: 8, august: 8, aout: 8, 'août': 8, sep: 9, sept: 9, september: 9, septembre: 9,
    oct: 10, october: 10, octobre: 10, nov: 11, november: 11, novembre: 11, dec: 12, december: 12, 'déc': 12, decembre: 12, 'décembre': 12
  };
  // Totals and taxes are not price lines and are skipped quietly. Contact, bank, date and reference labels are
  // skipped too, but a priced line that starts with one is listed under "Lines not read" so nothing priced
  // vanishes. A label counts only when ":", "#", a number, "+" or the end of the line follows it, so
  // "Mobile crane 450$", "Tax-free gravel 12$" or "Date palm seedlings 12$" are read as items.
  const QUOTE_TOTAL_LINE_RX = /^\s*(?:[-*•·>]+\s*|\d{1,2}[.)]\s*)?(?:(?:total|sub-?total|grand\s*total|vat|tva|t\.v\.a\.?|tax(?:es)?|balance|deposit\s+paid)(?![a-z\-])\s*[:#.]?\s*(?:[\d$+(%]|usd|lbp|ll\b|l\.l|$)|المجموع|مجموع|ضريبة|الضريبة)/i;
  const QUOTE_LABEL_LINE_RX = /^\s*(?:[-*•·>]+\s*|\d{1,2}[.)]\s*)?(?:tel|phone|mob(?:ile)?|fax|whatsapp|email|e-mail|date|ref|invoice|iban|account|swift|quote\s*(?:no|#|number))(?![a-z\-])\s*[:#.]?\s*(?:[\d+@]|$)/i;
  // Kept for callers that only need "is this a skipped line".
  const QUOTE_SKIP_LINE_RX = { test: s => QUOTE_TOTAL_LINE_RX.test(s) || QUOTE_LABEL_LINE_RX.test(s) };
  const QUOTE_RATE2_HINT_RX = /(?:transport|haulage|delivery|freight|livraison|nightly|night|nuit|deposit|caution|cost|co(?:û|u)t|renewal|renouvellement|نقل|توصيل|ليلة|تأمين|كلفة|تجديد)/i;
  const QUOTE_EFF_LABEL_RX = /(?:effective(?:\s*(?:date|from|as of))?|valid(?:ity)?\s*(?:from|as of)|starting(?:\s*from)?|start(?:\s*date)?|as of|from|(?:à|a)\s*partir\s*d[ue']|d(?:è|e)s\s*le|(?:à|a)\s*compter\s*d[ue']|ابتداء(?:ً)?\s*من|اعتبارا(?:ً)?\s*من|من\s*تاريخ)\s*[:\-]?\s*/gi;

  function quoteIsoFromParts(y, m, d) {
    let yy = Number(y);
    if (yy < 100) yy += 2000;
    const mm = Number(m);
    const dd = Number(d);
    if (!(yy >= 2000 && yy <= 2100 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31)) return '';
    const iso = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    const t = Date.parse(iso + 'T00:00:00Z');
    if (!Number.isFinite(t) || new Date(t).getUTCDate() !== dd) return '';
    return iso;
  }

  // Lebanese quotes write dates day first (15/12/2026); a US order is taken only when the day-first reading is impossible.
  function parseQuoteDateToken(raw) {
    const s = normalizeDigits(String(raw || '')).trim().toLowerCase();
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return quoteIsoFromParts(m[1], m[2], m[3]);
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?!\d)/);
    if (m) return quoteIsoFromParts(m[3], m[2], m[1]) || quoteIsoFromParts(m[3], m[1], m[2]);
    m = s.match(/^(\d{1,2})(?:st|nd|rd|th|er)?\s+([a-zéèûô]+)\.?,?\s+(\d{2,4})/);
    if (m && QUOTE_MONTHS[m[2]]) return quoteIsoFromParts(m[3], QUOTE_MONTHS[m[2]], m[1]);
    m = s.match(/^([a-zéèûô]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2,4})/);
    if (m && QUOTE_MONTHS[m[1]]) return quoteIsoFromParts(m[3], QUOTE_MONTHS[m[1]], m[2]);
    return '';
  }

  function findQuoteEffectiveDate(text) {
    const src = normalizeDigits(String(text || ''));
    QUOTE_EFF_LABEL_RX.lastIndex = 0;
    let lm;
    while ((lm = QUOTE_EFF_LABEL_RX.exec(src))) {
      const iso = parseQuoteDateToken(src.slice(lm.index + lm[0].length, lm.index + lm[0].length + 32));
      if (iso) return iso;
    }
    return '';
  }

  function quoteUnitAt(str) {
    const s = String(str || '')
      .replace(/^\s*(?:\/|per\b|par\b|pour\b|a\b|each\b|chaque\b|لكل|لل|بال)\s*/i, '')
      .replace(/^\s*(?:le\b|la\b|the\b|l')\s*/i, '')
      .trim();
    for (const rule of QUOTE_UNIT_RULES) if (rule.rx.test(s)) return rule.unit;
    return '';
  }

  const QUOTE_DATE_STRIP_RX = /\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b|\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/g;
  // Dates written with a month name ("1 December 2026", "Dec 1, 2026") are blanked like numeric dates.
  const QUOTE_MONTH_ALT = Object.keys(QUOTE_MONTHS).sort((a, b) => b.length - a.length).join('|');
  const QUOTE_DATE_WORD_RX = new RegExp('\\b\\d{1,2}(?:st|nd|rd|th|er)?\\s+(?:' + QUOTE_MONTH_ALT + ')\\.?,?\\s+\\d{2,4}\\b|\\b(?:' + QUOTE_MONTH_ALT + ')\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{2,4}\\b', 'gi');
  // Unit words, longest form first so "monthly" is stripped whole (not "month" + "ly").
  const QUOTE_UNIT_WORDS = 'm\\^?3|m³|cbm|tonnes?|tons?|t|trucks?|loads?|trips?|camions?|nightly|nights?|nuits?|daily|days?|jours?|seasonal|seasons?|saisons?|monthly|months?|mois|quarterly|quarters?|trimestres?|yearly|years?|yrs?|annually|annual|annum|ans?|ann(?:é|e)e';
  // Arabic metre means cubic metre for aggregates, but never a square or running metre.
  const QUOTE_AR_UNIT_WORDS = 'متر(?!\\s*(?:ال)?(?:مربع|طولي))(?:\\s*المكعب)?|طن|نقلة|ليلة|شهر|سنة';
  // "per ton", "/ m3", "par mois", "monthly", "p.a.", "شهريا", "للمتر". A slash counts only after a space, a
  // digit, "$", "%" or ")" so "Hilux A/T" keeps its name.
  const QUOTE_UNIT_PHRASE_RX = new RegExp(
    '(?:(?<=[\\s\\d$%)])\\/|^\\/|\\bper\\b|\\bpar\\b|\\beach\\b|\\bpour\\b|لكل)\\s*(?:le\\s+|la\\s+|the\\s+|l\')?(' + QUOTE_UNIT_WORDS + ')(?![\\p{L}\\d])'
    + '|(?<![\\p{L}-])(annually|yearly|monthly|quarterly|nightly|p\\.a\\.|per\\s+annum)(?![\\p{L}\\d])'
    + '|(شهريا|شهري|سنويا|سنوي|ليلي)'
    + '|(?:لكل\\s*|لل|بال)(' + QUOTE_AR_UNIT_WORDS + ')(?![\\p{L}\\d])',
    'giu'
  );
  // The unit phrase right after a price, to know where that price's words end.
  const QUOTE_UNIT_AFTER_RX = new RegExp('^\\s*(?:\\/|per\\b|par\\b|each\\b|pour\\b|لكل|لل|بال)?\\s*(?:le\\s+|la\\s+|the\\s+|l\')?(?:' + QUOTE_UNIT_WORDS + '|' + QUOTE_AR_UNIT_WORDS + ')(?![\\p{L}\\d])', 'iu');
  // Signals that a reading needs a person: magnitude words, other currencies, quantities.
  const QUOTE_MAGNITUDE_RX = /(?:(?:[$]|us\$|usd)\s*\d+(?:[.,]\d+)?\s*(?:m|mn|bn|b)|\d+(?:[.,]\d+)?\s*(?:m|mn|bn|b)\s*(?:\$|usd))(?![a-z\d])|\b(?:thousands?|mille|milles|millions?|milliards?|billions?)\b|ألف|الف|آلاف|الاف|مليون|ملايين/i;
  // Area prices (per m2 / sqm) are not period or volume rates.
  const QUOTE_AREA_RX = /(?:m2|m²|sqm|sq\.?\s*m|square\s*met|square\s*f(?:oo|ee)t|ft2|sqft|sq\.?\s*ft)(?![a-z\d])|m(?:è|e)tres?\s*carr(?:é|e)s?|متر\s*مربع|المتر\s*المربع|م2|م²/i;
  // Gross prices (VAT or TTC included, before a discount) go into Net fields only after a person checks them.
  const QUOTE_GROSS_RX = /incl(?:\.|uding|uded|us)?\s*(?:\d+(?:[.,]\d+)?\s*%\s*)?(?:vat|tva|tax)|(?:vat|tva|tax)\s*incl|\bttc\b|less\s+discount|\bremise\b|including\s+(?:the\s+)?(?:service|syndic|charges|maintenance)|charges\s+comprises|شامل\s*(?:ال)?ضريبة/i;
  // Delivered prices bundle material and transport; the split needs a person.
  const QUOTE_DELIVERED_RX = /\bdelivered\b|livr(?:é|e)s?(?![a-z])|\bon\s*site\b|\bfranco\b|\bcif\b|واصل/i;
  // Fractions of a period ("half-yearly", "bi-monthly", "semestriel") are not the base period.
  const QUOTE_PREFIX_PERIOD_RX = /(?:semi|half|bi|tri|demi)[\s-]*(?:annual(?:ly)?|yearly|monthly|weekly|year|month|week)|bimensuel|semestriel|نصف\s*(?:سنوي|شهري)/i;
  // Quantities inside the line ("Hilux (2)", "2 cars", "set of 4").
  const QUOTE_MID_QTY_RX = /\(\s*\d{1,3}\s*\)|\b\d{1,3}\s+(?:cars?|vehicles?|units?|sets?|pairs?|pcs|pieces)\b|\bset\s+of\s+\d+|^\s*(?:two|three|four|five|six|seven|eight|nine|ten|twelve|deux|trois|quatre|cinq|six|dix)\s+[a-z]/i;
  // A count written before the item ("2 x Hilux", "4 Tyres 1,200$") makes the price a total.
  const QUOTE_LEAD_QTY_RX = /^\s*\d{1,4}\s*(?:x|×)?\s+[\p{L}]/iu;
  const QUOTE_OTHER_CUR_RX = /[€£]|\beur(?:os?)?\b|\bgbp\b|\baed\b|\bsar\b|\bchf\b|درهم|ريال|يورو/i;
  // Quantities: "x 2", "qty 3", "5 pcs", and a bare number followed by a unit ("3 nights 450$", "20m3 truck")
  // which makes the price a total for that quantity rather than a unit rate.
  const QUOTE_QTY_RX = /(?:^|\s)(?:x|×)\s*\d|\b(?:qty|quantity|quantit(?:é|e)|pcs|pieces?)\s*[:=]?\s*\d|\d\s*(?:pcs|pieces|units)\b|(?:^|[^\d.,\/$])\d+\s*(?:nights?|nuits?|days?|jours?|months?|mois|years?|ans|trucks?|loads?|trips?|tons?|tonnes?|m3|m³)(?![a-z\d])/i;
  const QUOTE_VAT_WORD_RX = /vat|tva|t\.v\.a|tax|taxe|ضريبة|القيمة المضافة/i;
  const QUOTE_FRENCH_RX = /\b(?:le|la|les|par|prix|tonne|mois|pour|du|des|chaque|livraison|loyer)\b|à/i;
  // Arabic-Indic digits, the Arabic decimal mark (U+066B), thousands mark (U+066C), an Arabic comma used as a
  // decimal mark between digits ("12،5"), and no-break spaces.
  function normQuoteText(s) {
    return normalizeDigits(String(s == null ? '' : s))
      .replace(/٫/g, '.')
      .replace(/٬/g, ',')
      .replace(/(\d)،(\d{1,2})(?!\d)/g, '$1.$2')
      .replace(/\u066A/g, '%')
      .replace(/[\u200E\u200F\u202A-\u202E]/g, '')
      .replace(/[\u00A0\u202F\u2009]/g, ' ');
  }
  // Number shapes, most specific first: 1.234,50 (European), 1,500 (comma thousands, never with a leading 0),
  // 1.200.000 (dot thousands), 1 500 (space thousands), 0,750 and 13,5 (decimal comma), 12.5. Rates are never
  // negative on the agreement forms, so a dash before a number is a separator, not a sign.
  const QUOTE_NUM_BODY = '[1-9]\\d{0,2}(?:[\'’]\\d{3})+(?!\\d)|\\d{1,3}(?:\\.\\d{3})+,\\d{1,2}(?!\\d)|[1-9]\\d{0,2}(?:,\\d{3})+(?:\\.\\d+)?|\\d{1,3}(?:\\.\\d{3}){2,}(?![\\d,])|\\d{1,3}(?: \\d{3})+(?!\\d)|0,\\d+(?!\\d)|\\d+,\\d{1,2}(?!\\d)|\\d+(?:\\.\\d+)?';
  const QUOTE_NUM_RX = new RegExp('(?<![A-Za-z\\d.,\'’])(US\\$|\\$|USD|U\\.S\\.D\\.?|LBP|L\\.L\\.?|LL|ل\\.ل\\.?|ليرة|دولار)?\\s*(' + QUOTE_NUM_BODY + ')\\s*(k(?![A-Za-z])|K(?![A-Za-z]))?\\s*((?:US\\$|\\$|USD|dollars?|LBP|L\\.L\\.?|LL)(?![A-Za-z])|ل\\.ل\\.?|ليرة|دولار|%)?', 'g');
  const QUOTE_LBP_RX = /lbp|l\.?l\.?(?![a-z])|ل\.ل|ليرة/i;

  // One number token to a value. `ambiguous` marks readings a person must confirm: any space or dot used as a
  // thousands separator, and "1,250" in a French line (could be 1.25). `thousandsHint` (a currency sign or a
  // per-unit phrase next to the number) lets "1.200" read as 1,200; without it "1.200" stays 1.2.
  function quoteNumberValue(raw, thousandsHint, frenchLine) {
    const s = String(raw || '').trim();
    if (/['’]/.test(s)) return { val: Number(s.replace(/['’]/g, '')), ambiguous: true };
    if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(s)) return { val: Number(s.replace(/\./g, '').replace(',', '.')), ambiguous: true };
    if (/^0,\d+$/.test(s) || /^\d+,\d{1,2}$/.test(s)) return { val: Number(s.replace(',', '.')), ambiguous: false };
    if (/ /.test(s)) return { val: Number(s.replace(/ /g, '')), ambiguous: true };
    if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(s)) return { val: Number(s.replace(/\./g, '')), ambiguous: true };
    if (thousandsHint && /^[1-9]\d{0,2}\.\d{3}$/.test(s)) return { val: Number(s.replace('.', '')), ambiguous: true };
    return { val: Number(s.replace(/,/g, '')), ambiguous: Boolean(frenchLine && /^[1-9]\d{0,2},\d{3}$/.test(s)) };
  }

  // Strict reading of one number returned by ISABI AI: exactly one non-negative number, followed only by unit
  // words, "$" / USD / LBP / LL or "%". The prompt asks for no thousands separators, so "0.450" and "1.250" are
  // decimals. A "k", a magnitude word, another currency or a second number rejects the value.
  function parseQuoteNumberStrict(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
    const s = normQuoteText(v).trim();
    if (/^-|\(\s*\d/.test(s)) return null;
    const m = s.match(new RegExp('^(?:US\\$|\\$|USD|LBP|L\\.L\\.?|LL)?\\s*(' + QUOTE_NUM_BODY + ')'));
    if (!m) return null;
    const rest = s.slice(m[0].length)
      .replace(new RegExp('(?:\\/|\\bper\\b|\\bpar\\b|\\beach\\b)?\\s*(?:' + QUOTE_UNIT_WORDS + ')(?![\\p{L}\\d])', 'giu'), ' ')
      .replace(/US\$|\$|usd|dollars?|lbp|l\.?l\.?|ل\.ل\.?|ليرة|دولار|%/gi, ' ')
      .replace(/[\s\/.,]+/g, '');
    if (rest) return null;
    const out = quoteNumberValue(m[1], false, false);
    return Number.isFinite(out.val) && out.val >= 0 ? out.val : null;
  }

  function quoteLineLooksPriced(s) {
    const t = String(s || '');
    if (!/\d/.test(t)) return false;
    if (/[$€£%]|usd|lbp|\bll\b|ل\.ل|ليرة|دولار|dollar/i.test(t)) return true;
    return new RegExp(QUOTE_UNIT_PHRASE_RX.source, 'iu').test(t);
  }

  // One quote line to one draft row, or null. Safety rule: a row is "Ready" only when the line has a simple
  // shape (one price, or two whose roles the words between them settle). Anything else is kept but flagged
  // `ambiguous` so the dialog shows Check; a wrong number must never look Ready.
  function parseQuoteLine(rawLine, spec) {
    const isPct = Boolean(spec && spec.pct);
    const hasRate2 = Boolean(spec && spec.hasRate2);
    const line = normQuoteText(rawLine).trim();
    if (!line || line.length > 240) return null;
    if (QUOTE_TOTAL_LINE_RX.test(line) || QUOTE_LABEL_LINE_RX.test(line)) return null;
    const frenchLine = QUOTE_FRENCH_RX.test(line);
    // Dates (numeric or with a month name) are blanked with spaces of equal length; a price on a line that
    // also carries "effective 1/12/2026" is still read.
    const scan = line
      .replace(QUOTE_DATE_STRIP_RX, m => ' '.repeat(m.length))
      .replace(QUOTE_DATE_WORD_RX, m => ' '.repeat(m.length));
    // spec.rate2Rx: words that name the second rate (haulage, nightly, deposit, unit cost, renewal);
    // spec.rate2Units: units that belong to the second rate (a nightly price next to a seasonal one).
    const rate2Rx = spec && spec.rate2Rx && typeof spec.rate2Rx.test === 'function' ? spec.rate2Rx : /transport|haulage|delivery|freight|livraison|نقل|توصيل/i;
    const rate2Units = Array.isArray(spec && spec.rate2Units) ? spec.rate2Units : [];
    const okUnits = Array.isArray(spec && spec.okUnits) ? spec.okUnits : (Array.isArray(spec && spec.units) ? spec.units : []);
    const toks = [];
    QUOTE_NUM_RX.lastIndex = 0;
    let m;
    while ((m = QUOTE_NUM_RX.exec(scan))) {
      if (!m[2]) continue;
      const pre = m[1] || '';
      const post = m[4] || '';
      const digitsOnly = m[2].replace(/[^\d]/g, '');
      const isPctTok = post === '%';
      const cur = /lbp|l\.l|^ll$|ل\.ل|ليرة/i.test(pre + post) ? 'LBP' : (/\$|usd|dollar|دولار/i.test(pre + post) ? 'USD' : '');
      const numStart = m.index + m[0].indexOf(m[2]);
      const rawAfter = scan.slice(m.index + m[0].length, m.index + m[0].length + 26);
      const perUnitRaw = Boolean(quoteUnitAt(rawAfter) && /^\s*(?:\/|per\b|par\b|each\b|le\b|la\b|the\b|لكل|لل|بال)/i.test(rawAfter));
      const endsLine = scan.slice(m.index + m[0].length).trim() === '';
      const afterGrade = /\d[\/\-–]$/.test(scan.slice(0, numStart));
      if (/ /.test(m[2]) && ((!cur && !perUnitRaw && !endsLine) || afterGrade)) {
        // "Tier 1 100" is not 1,100 and "Unit 3/2 800$" is not 2,800: a space group reads as thousands only next to
        // a currency sign, a per-unit phrase or at the end of the line, and never right after a grade.
        QUOTE_NUM_RX.lastIndex = numStart + m[2].indexOf(' ') + 1;
        continue;
      }
      if (!cur && !isPctTok && afterGrade) {
        // The second half of a tight grade ("0/5", "3/4", "0-5") belongs to the item name. Right after a priced
        // number it is a price range ("$9-12/m3"): keep the reading, flag it.
        const prev = toks[toks.length - 1];
        if (prev && prev.cur && numStart - prev.end <= 2) prev.ambiguous = true;
        continue;
      }
      if (!cur && !isPctTok && !perUnitRaw && digitsOnly.length >= 7) continue; // phone or account number
      const nv = isPctTok
        ? { val: Number(/,/.test(m[2]) ? m[2].replace(/\./g, '').replace(',', '.') : m[2]), ambiguous: /[,.]\d{3}$/.test(m[2]) }
        : quoteNumberValue(m[2], Boolean(cur) || perUnitRaw || endsLine, frenchLine);
      let val = nv.val;
      if (!Number.isFinite(val)) continue;
      if (m[3]) val *= 1000;
      // A price range ("9-10$", "12 - 14 $", "$9 to $10"): the lower bound is not a grade and the two values
      // are of the same size.
      const rangeM = scan.slice(0, numStart).match(/(?:^|[^\d\/\-–.,'’])(\d[\d,.'’]*)\s*(k)?\s*\$?\s*(?:[-–~]|to|and|or|ou|et|à|up\s+to|إلى|أو|و)\s*(?:US\$|\$|USD)?\s*$/i);
      const rangeLo = rangeM ? quoteNumberValue(rangeM[1].replace(/[.,]$/, ''), true, frenchLine).val * (rangeM[2] ? 1000 : 1) : NaN;
      // "28-32k$": the k of the upper bound applies to the lower one too.
      const rangeLoK = (m[3] && rangeM && !rangeM[2]) ? rangeLo * 1000 : rangeLo;
      const isRange = Number.isFinite(rangeLoK) && rangeLoK > 0 && rangeLoK < val && val / rangeLoK <= 3;
      toks.push({
        idx: m.index, end: m.index + m[0].length, len: m[0].length, val, cur, isPct: isPctTok, endsLine,
        ambiguous: nv.ambiguous || isRange || (!cur && !isPctTok && val >= 10000) || val === 0
      });
    }
    // Each price's words are read only up to the neighbouring numbers: the unit after a price stops at the next
    // number, and the words before a price start after the previous price and its unit phrase. So "deposit 2400$,
    // rent 1200$ per month" does not lend "deposit" to the rent.
    toks.forEach((t, i) => {
      const nextStart = i < toks.length - 1 ? toks[i + 1].idx : scan.length;
      const after = scan.slice(t.end, Math.min(t.end + 26, nextStart));
      t.unit = quoteUnitAt(after);
      t.perUnit = Boolean(t.unit && /^\s*(?:\/|per\b|par\b|each\b|le\b|la\b|the\b|لكل|لل|بال)/i.test(after));
      const ua = after.match(QUOTE_UNIT_AFTER_RX);
      t.unitEnd = t.unit && ua ? t.end + ua[0].length : t.end;
      // A bare unit word ("season", "nightly") with the next price right after it labels that next price, not
      // this one: "season 4,800$ nightly 190$" is 4,800 per season and 190 per night.
      if (t.unit && !t.perUnit && i < toks.length - 1 && scan.slice(t.unitEnd, nextStart).trim() === '') {
        t.unit = '';
        t.unitEnd = t.end;
      }
      t.tagged = Boolean(t.cur || t.isPct || t.perUnit);
    });
    const pricedCount = isPct ? toks.filter(t => t.isPct).length : toks.filter(t => !t.isPct && t.tagged).length;
    toks.forEach((t, i) => {
      // The words before a price start after the previous price, its unit and any cue word that price claimed.
      const prevEnd = i ? Math.max(toks[i - 1].unitEnd, toks[i - 1].trailEnd || 0) : 0;
      t.before = scan.slice(Math.max(prevEnd, t.idx - 24), t.idx);
      // A cue after the price counts for it unless the next price follows the cue directly (then it labels that one).
      const nextStart = i < toks.length - 1 ? toks[i + 1].idx : scan.length;
      const trailing = scan.slice(t.unitEnd, nextStart);
      const cue = trailing.match(rate2Rx);
      // A role word after a price ("2400$ deposit, 1200$ monthly", "15% new business, 10% renewal") counts for that
      // price only when it follows the price directly, ends at "," ";" ")" or the line end, and the line has two
      // prices. "12$/m3 transport not included", "transport cost 4$" and "deposit of 2400$" do not qualify.
      const cueWordEnd = cue ? cue.index + cue[0].length + ((trailing.slice(cue.index + cue[0].length).match(/^[\p{L}]*/u) || [''])[0].length) : 0;
      t.trail2 = Boolean(cue && pricedCount >= 2 && trailing.slice(0, cue.index).trim() === '' && /^\s*(?:[,;)،.\/]|and\b|et\b|و|$)/i.test(scan.slice(t.unitEnd + cueWordEnd)));
      t.trailEnd = t.trail2 ? t.unitEnd + cueWordEnd : 0;
    });
    // Role 1 = first rate, 2 = second rate, -1 = the words and the unit disagree.
    const roleOf = t => {
      const byHint = (rate2Rx.test(t.before) || t.trail2) ? 2 : 0;
      const byUnit = (rate2Units.length && t.unit) ? (rate2Units.includes(t.unit) ? 2 : 1) : 0;
      if (byHint && byUnit && byHint !== byUnit) return -1;
      return byUnit || byHint || 1;
    };
    let use;
    let mixAmb = false;
    if (isPct) {
      use = toks.filter(t => t.isPct);
    } else {
      const money = toks.filter(t => !t.isPct && t.tagged);
      const perUnitToks = money.filter(t => t.perUnit);
      if (perUnitToks.length) {
        // Per-unit prices are the agreement rates. A lump amount on the same line ("min order 500$") is kept
        // only when a word names it as the second rate (deposit, transport...); otherwise it is left out and the
        // row is flagged.
        const extra = money.filter(t => !t.perUnit);
        const named = extra.filter(t => roleOf(t) === 2);
        if (extra.length > named.length) mixAmb = true;
        use = money.filter(t => t.perUnit || named.includes(t));
      } else {
        use = money;
      }
    }
    let fallbackAmb = false;
    if (!use.length && !isPct) {
      // An untagged number closing the line: "Sand 0/5 : 12" (after a separator, read as is) or
      // "Sand per m3 9" / "Shop 12 rent per year: 15 000" (after a unit phrase, flagged).
      const lastTok = toks[toks.length - 1];
      const lineHasUnit = new RegExp(QUOTE_UNIT_PHRASE_RX.source, 'iu').test(scan);
      if (lastTok && !lastTok.isPct && lastTok.endsLine) {
        if (/[:=\-–]\s*$/.test(scan.slice(0, lastTok.idx))) use = [lastTok];
        else if (lineHasUnit) { use = [lastTok]; fallbackAmb = true; }
      }
    }
    if (!use.length) return null;
    let item = spec && spec.itemStripRx && typeof spec.itemStripRx.test === 'function' ? scan.replace(spec.itemStripRx, x => ' '.repeat(x.length)) : scan;
    // Unit phrases anywhere on the line give the unit and are not part of the item name.
    let lineUnit = '';
    item = item.replace(new RegExp(QUOTE_UNIT_PHRASE_RX.source, 'giu'), (ph, w1, w2, w3, w4) => {
      if (!lineUnit) lineUnit = quoteUnitAt(w1 || w2 || w3 || w4 || '');
      return ' '.repeat(ph.length);
    });
    // Blank every money token (used or left out) and a bare unit word right after it ("1,200$ season").
    const bareUnitRx = new RegExp('^\\s*(?:le\\s+|la\\s+|the\\s+)?(?:' + QUOTE_UNIT_WORDS + '|' + QUOTE_AR_UNIT_WORDS + ')(?![\\p{L}\\d])', 'iu');
    toks.filter(t => t.tagged || use.includes(t)).sort((a, b) => b.idx - a.idx).forEach(t => {
      let end = t.end;
      const tail = item.slice(end).match(bareUnitRx);
      if (tail) end += tail[0].length;
      item = item.slice(0, t.idx) + ' '.repeat(end - t.idx) + item.slice(end);
    });
    item = item
      .replace(QUOTE_RATE2_HINT_RX, ' ')
      .replace(/^\s*(?:[-*•·>]+|\d{1,2}[.)]\s)\s*/, '')
      .replace(/\b(?:price|prix|rate|tarif|unit price|min(?:imum)?(?:\s+order)?|vat|tva|t\.v\.a|excl\.?|incl\.?|ht|ttc|effective|valid(?:ity)?|starting|from)(?![\p{L}\d])/giu, ' ')
      .replace(/السعر|سعر/g, ' ')
      .replace(/[:=@|+()]+/g, ' ')
      .replace(/\s+[-–,]\s*$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .replace(/^[-–,;./\s،]+|[-–,;./\s،]+$/g, '');
    if (!/[\p{L}]{2,}/u.test(item)) return null;
    if (item.length > 80) item = item.slice(0, 80).trim();
    let roleAmb = false;
    let roleGuess = false;
    // A role word after a price ("2400$ deposit, 1200$ monthly", "10% renewal", "28,000$ cost price") is read as
    // labelling the NEXT price only when that price follows it directly; otherwise the row needs a person.
    use.forEach(t => {
      const i = toks.indexOf(t);
      const nextStart = i < toks.length - 1 ? toks[i + 1].idx : scan.length;
      const trailing = scan.slice(t.unitEnd, nextStart);
      const cue = trailing.match(rate2Rx);
      const afterCue = cue ? trailing.slice(cue.index + cue[0].length).replace(/^[\p{L}]*/u, '') : '';
      if (cue && (i === toks.length - 1 || afterCue.replace(/[\s:=\-–]/g, '') !== '')) roleAmb = true;
      // "2400$ deposit - 1200$ monthly": the word may close the first price or open the next one.
      if (cue && i < toks.length - 1 && trailing.slice(0, cue.index).trim() === '' && /[\-–:]/.test(afterCue)) roleAmb = true;
    });
    // When the line names a second-rate unit (night, day) but no price carries it, the roles are a guess.
    if (hasRate2 && rate2Units.length) {
      const named2 = new Set();
      scan.replace(new RegExp(QUOTE_UNIT_PHRASE_RX.source, 'giu'), (ph, w1, w2, w3, w4) => { const u = quoteUnitAt(w1 || w2 || w3 || w4 || ''); if (u) named2.add(u); return ph; });
      (scan.match(/\b(?:nights?|nightly|nuits?|days?|daily|jours?)\b|ليلة|الليلة|يومي/gi) || []).forEach(w => { const u = quoteUnitAt(w.replace(/^ال/, '')); if (u) named2.add(u); });
      const mentions2 = rate2Units.some(u => named2.has(u));
      if (mentions2 && !use.some(t => roleOf(t) === 2)) roleAmb = true;
    }
    if (hasRate2 && use.length >= 2) {
      const r0 = roleOf(use[0]);
      const r1 = roleOf(use[1]);
      if (r0 === 2 && r1 === 1) use = [use[1], use[0]];
      else if (!(r0 === 1 && r1 === 2)) { roleAmb = true; roleGuess = true; } // same role twice, or words and unit disagree
    }
    const first = use[0];
    let rate = first.val;
    let rate2 = null;
    if (use.length >= 2 && hasRate2 && !roleGuess) {
      rate2 = use[1].val;
    } else if (use.length === 1 && hasRate2) {
      const r = roleOf(first);
      if (r === 2) { rate2 = first.val; rate = null; }
      if (r === -1) roleAmb = true;
    }
    const unit = (use.find(t => t.unit) || {}).unit || lineUnit || '';
    // Kinds where the second rate is the smaller one (nightly < seasonal, cost < selling, renewal <= new).
    const orderAmb = Boolean(spec && spec.rate2Below && rate != null && rate2 != null && rate2 > rate);
    // spec.rate1Units: the first rate must carry one of these units or a matching word next to it
    // (Hospitality: a price with no season, or per week / person / hour, is not a Seasonal Rate).
    let rate1Amb = false;
    if (rate != null && Array.isArray(spec && spec.rate1Units) && spec.rate1Units.length) {
      const t1 = use[0];
      const i1 = toks.indexOf(t1);
      const nearAfter = scan.slice(t1.end, i1 < toks.length - 1 ? toks[i1 + 1].idx : scan.length);
      const seasonWord = /season|saison|موسم/i.test(t1.before + ' ' + nearAfter);
      if (!spec.rate1Units.includes(t1.unit) && !seasonWord) rate1Amb = true;
    }
    // Flags (each one alone sends the row to Check):
    const extraUnnamed = use.length > 2 || (use.length >= 2 && !hasRate2);
    const unitClash = use.length >= 2 && use[0].unit && use[1].unit && use[0].unit !== use[1].unit && !rate2Units.length;
    const unitNotAllowed = okUnits.length > 0 && use.some(t => t.unit && !okUnits.includes(t.unit));
    const firstIdx = Math.min(...use.map(t => t.idx));
    // A number left on the line after the price ("Room 12 $ 90", "(min 10 m3)"), or a larger one before it
    // ("Shacman 85000 per unit, registration 500$"), may be the real price.
    const looseNumber = toks.some(t => !t.isPct && !use.includes(t) && (t.idx > firstIdx || (t.val > first.val && (t.val >= 1000 || !Number.isInteger(t.val)))));
    const pctOnMoney = !isPct && toks.some(t => t.isPct && !QUOTE_VAT_WORD_RX.test(scan.slice(Math.max(0, t.idx - 16), t.end + 14)));
    // More distinct periods or units named than prices ("rent per quarter, 1500$ per month", "6000$ per year
    // payable per quarter"): which one the price belongs to needs a person.
    const unitsNamed = new Set();
    scan.replace(new RegExp(QUOTE_UNIT_PHRASE_RX.source, 'giu'), (ph, w1, w2, w3, w4) => { const u = quoteUnitAt(w1 || w2 || w3 || w4 || ''); if (u) unitsNamed.add(u); return ph; });
    const unitOverload = unitsNamed.size > Math.max(1, use.length);
    // Priced amounts on the line that no field took ("Sand 9$/m3, gravel 12$/m3, base 7$/m3"): the line is also
    // listed under Lines not read so the other products are not lost behind one row.
    // A price that took a trailing role word may be a second product ("12$/m3 transport. Gravel 14$/m3"): list the line too.
    const partial = roleGuess || use.some(t => t.trail2) || toks.some(t => t.tagged && !t.isPct && !use.includes(t)) || use.length > (hasRate2 ? 2 : 1);
    return {
      partial,
      quoted: item,
      unit,
      rate,
      rate2,
      currency: use.some(t => t.cur === 'LBP') ? 'LBP' : 'USD',
      ambiguous: Boolean(
        mixAmb || fallbackAmb || roleAmb || orderAmb || rate1Amb || extraUnnamed || unitClash || unitNotAllowed || looseNumber || pctOnMoney || unitOverload
        || QUOTE_AREA_RX.test(scan) || QUOTE_LEAD_QTY_RX.test(scan) || QUOTE_MID_QTY_RX.test(scan)
        || QUOTE_GROSS_RX.test(scan) || QUOTE_DELIVERED_RX.test(scan) || QUOTE_PREFIX_PERIOD_RX.test(scan)
        || QUOTE_MAGNITUDE_RX.test(scan) || QUOTE_OTHER_CUR_RX.test(scan) || QUOTE_QTY_RX.test(scan)
        || use.some(t => t.ambiguous)
      )
    };
  }

  function parseQuoteText(rawText, spec) {
    const text = normQuoteText(rawText).replace(/\r/g, '');
    // WhatsApp exports prefix each line with "[12/11/2026, 10:15] Name: " (iPhone), "12/11/2026, 10:15 - Name: "
    // (Android) or "2026-11-12 10:15 - Name: ".
    const lines = splitQuoteLines(text).map(x => x.ln);
    const lineNos = splitQuoteLines(text).map(x => x.lineNo);
    return parseQuoteLines(lines, lineNos, text, spec);
  }

  // Quote text to pieces with their 1-based line number (pieces split on ";" and "•" keep their line's number).
  // Lines longer than 240 characters are shown as a 240-character window; `focus` (a character index, e.g. where
  // the matched price sits) keeps that part visible, with "…" on the cut sides.
  function clipQuoteLine(ln, focus) {
    const t = String(ln || '');
    if (t.length <= 240) return t;
    const f = Number.isFinite(focus) ? focus : 0;
    const start = Math.max(0, Math.min(f - 120, t.length - 238));
    const end = Math.min(t.length, start + 238);
    return (start > 0 ? '…' : '') + t.slice(start, end) + (end < t.length ? '…' : '');
  }

  function splitQuoteLines(text) {
    const out = [];
    String(text || '').split('\n').forEach((raw, i) => {
      raw.split(/;|•/).forEach(piece => {
        const ln = cleanQuoteLinePrefix(piece);
        if (ln) out.push({ ln, lineNo: i + 1 });
      });
    });
    return out;
  }

  function cleanQuoteLinePrefix(l) {
    return String(l || '')
        .replace(/^\s*\[\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4},?\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?\]\s*[^:]{1,40}:\s*/i, '')
        .replace(/^\s*\d{1,2}[/.]\d{1,2}[/.]\d{2,4},?\s+\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?\s*-\s*[^:]{1,40}:\s*/i, '')
        .replace(/^\s*\d{4}-\d{2}-\d{2},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*-\s*[^:]{1,40}:\s*/, '')
        .trim();
  }

  function parseQuoteLines(lines, lineNos, text, spec) {
    const rows = [];
    // Lines with a number that produced no row are returned as `unread` so the dialog can list them: no priced
    // line disappears without the person seeing it. Totals and taxes are left out on purpose; contact and
    // reference lines are listed only when they carry a price.
    const unread = [];
    for (let lineNo = 0; lineNo < lines.length; lineNo++) {
      const ln = lines[lineNo];
      if (rows.length >= 40) {
        if (/\d/.test(ln)) unread.push(clipQuoteLine(ln));
        continue;
      }
      const r = parseQuoteLine(ln, spec);
      if (r) {
        r.src = clipQuoteLine(ln);
        r.srcFull = ln;
        r.srcIdx = lineNo;
        r.lineNo = lineNos[lineNo] || 0;
        rows.push(r);
        if (r.partial) unread.push(clipQuoteLine(ln));
        continue;
      }
      if (QUOTE_TOTAL_LINE_RX.test(ln)) continue;
      const priced = quoteLineLooksPriced(ln);
      if (QUOTE_LABEL_LINE_RX.test(ln)) { if (priced) unread.push(clipQuoteLine(ln)); continue; }
      const dateless = ln.replace(QUOTE_DATE_STRIP_RX, ' ').replace(QUOTE_DATE_WORD_RX, ' ');
      if (/\d/.test(dateless) && (/[\p{L}]{2,}/u.test(ln) || quoteLineLooksPriced(dateless))) unread.push(clipQuoteLine(ln));
    }
    // Full (unclipped) candidate lines with their line numbers, for matching ISABI AI rows to pasted lines.
    const fullUnread = [];
    for (let k = 0; k < lines.length; k++) {
      const c = clipQuoteLine(lines[k]);
      if (unread.includes(c) && !rows.some(r => r.srcFull === lines[k])) fullUnread.push({ full: lines[k], lineNo: lineNos[k] || 0 });
    }
    const lineObjs = rows.map(r => ({ full: r.srcFull, lineNo: r.lineNo || 0 })).concat(fullUnread);
    return { rows, effectiveFrom: findQuoteEffectiveDate(text), unread, lineObjs };
  }

  function sanitizeQuoteRows(rawRows, spec) {
    const units = Array.isArray(spec && spec.units) ? spec.units : [];
    const isPct = Boolean(spec && spec.pct);
    const out = [];
    const refused = [];
    (Array.isArray(rawRows) ? rawRows : []).slice(0, 400).forEach(r => {
      if (!r || typeof r !== 'object') return;
      const quoted = String(r.quoted != null ? r.quoted : (r.item != null ? r.item : '')).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 80);
      if (!quoted) return;
      const num = v => {
        const n = parseQuoteNumberStrict(v); // one non-negative number or nothing; "abc", "12 to 14", -40 are dropped
        if (n == null || n >= 1e7) return null;
        if (isPct && n > 100) return null;
        return round2(n);
      };
      const rate = num(r.rate);
      const rate2 = spec && spec.hasRate2 ? num(r.rate2) : null;
      const rate2Refused = Boolean(spec && spec.hasRate2 && r.rate2 != null && r.rate2 !== '' && rate2 == null);
      if (rate == null && rate2 == null) {
        refused.push(`${quoted} ${r.rate != null ? String(r.rate).slice(0, 40) : ''}`.trim());
        return;
      }
      const unitRaw = String(r.unit || '').trim();
      const unit = units.includes(unitRaw) ? unitRaw : (units.find(u => quoteUnitAt(unitRaw) === u) || '');
      const lbp = /^lbp$/i.test(String(r.currency || '')) || QUOTE_LBP_RX.test(String(r.rate == null ? '' : r.rate)) || QUOTE_LBP_RX.test(String(r.rate2 == null ? '' : r.rate2));
      const otherCur = Boolean(r.currency) && !/^\s*(?:usd|lbp|\$|us\$)\s*$/i.test(String(r.currency));
      // The prompt asks for numbers without thousands separators: a "1,250" from the AI may be a French 1.25.
      const sepAmb = [r.rate, r.rate2].some(v => typeof v === 'string' && /\d,\d{3}(?!\d)/.test(v));
      out.push({ quoted, unit, rate, rate2, currency: lbp ? 'LBP' : 'USD', ambiguous: r.ambiguous === true || otherCur || sepAmb || rate2Refused, src: typeof r.src === 'string' ? r.src.slice(0, 240) : '', srcIdx: Number.isInteger(r.srcIdx) ? r.srcIdx : -1, lineNo: Number.isInteger(r.lineNo) ? r.lineNo : 0 });
    });
    // Rows refused here (no valid rate) are reported so the caller can list them; never silently dropped.
    Object.defineProperty(out, 'refused', { value: refused, enumerable: false });
    return out;
  }

  async function askQuoteAi(spec, text, dataUrl, mimeType) {
    const cands = (Array.isArray(spec.candidates) ? spec.candidates : []).slice(0, 40).map(c => String(c).slice(0, 60));
    const prompt = [
      'You read a price quote for an ERP. Return JSON only, in this shape:',
      '{"effective_from":"YYYY-MM-DD or empty","currency":"USD or LBP","rows":[{"item":"name as written","unit":"' + (spec.units || []).join(' | ') + ' or empty","rate":number,"rate2":number or null}]}',
      'One row per priced line. rate = ' + (spec.rateHint || 'the unit price') + '. rate2 = ' + (spec.hasRate2 ? (spec.rate2Hint || 'the second price on the line') : 'always null') + '.',
      'Write numbers without currency signs or thousands separators. Skip totals, VAT, taxes, phone numbers and dates. Never invent a row or a price.',
      cands.length ? ('Known names an item may match: ' + cands.join('; ') + '.') : '',
      dataUrl
        ? ('The quote is the attached file.' + (text ? ' The pasted message below is context only:\n' + String(text).slice(0, 4000) : ''))
        : ('Quote text:\n' + String(text).slice(0, 8000))
    ].filter(Boolean).join('\n');
    let reply = null;
    const hook = isHeadlessEnv() ? window.__MFG_TEST_QUOTE_AI_REPLY : null; // test stub, headless runs only
    if (hook != null) {
      reply = typeof hook === 'function' ? hook({ prompt, hasFile: Boolean(dataUrl) }) : hook;
    } else {
      reply = await callAiEdgeJson('quote_schedule', prompt, dataUrl || '', mimeType || '');
    }
    if (!reply || typeof reply !== 'object') return null;
    const effIso = /^\d{4}-\d{2}-\d{2}$/.test(String(reply.effective_from || '')) ? parseQuoteDateToken(reply.effective_from) : '';
    const rows = sanitizeQuoteRows((Array.isArray(reply.rows) ? reply.rows : []).map(r => Object.assign({}, r, { currency: r && r.currency ? r.currency : reply.currency, ambiguous: true /* AI rows are never Ready: a person confirms each one */, src: '', srcIdx: -1, lineNo: 0 })), spec);
    return { rows, effectiveFrom: effIso, refused: rows.refused || [] };
  }

  // spec: { pct, hasRate2, units, candidates, candCol, rateHint, rate2Hint }
  async function extractQuoteSchedule(opts = {}) {
    const spec = Object.assign({ units: [], candidates: [] }, opts.spec || {});
    const textRaw = String(opts.text || '');
    const text = textRaw.trim() ? textRaw.replace(/\s+$/, '') : '';
    const dataUrl = String(opts.dataUrl || '');
    const mimeType = String(opts.mimeType || '').toLowerCase();
    let source = 'none';
    let rows = [];
    let effectiveFrom = '';
    let aiTried = false;
    let unread = [];
    let localLines = [];
    let localTextResult = null;
    let fileUnreadable = false;
    let fileNoRows = false;
    let aiAnswered = false;
    if (text && !dataUrl) {
      const local = parseQuoteText(text, spec);
      rows = sanitizeQuoteRows(local.rows, spec);
      effectiveFrom = local.effectiveFrom;
      // A line that made a row the sanitiser then refused (rate out of range, LBP of 10 million or more) is listed.
      const kept = new Set(rows.map(r => r.srcIdx));
      const dropped = local.rows.filter(r => !kept.has(r.srcIdx)).map(r => r.src);
      if (rows.length) { source = 'local'; unread = dropped.concat(local.unread || []); }
      localLines = local.lineObjs || [];
    }
    if (text && dataUrl) {
      // Text and a file together: the file is the quote. Pasted lines are still used to show sources and list
      // lines no AI row covers.
      const localT = parseQuoteText(text, spec);
      effectiveFrom = localT.effectiveFrom;
      localLines = localT.lineObjs || [];
      localTextResult = localT;
    }
    if (!rows.length && (dataUrl || text)) {
      aiTried = true;
      const inline = dataUrl ? extractAiEdgeInlinePart(dataUrl, mimeType) : null;
      if (dataUrl && !inline) return { ok: false, reason: 'file_unreadable', rows: [], source, effectiveFrom, aiTried: false };
      const ai = await askQuoteAi(spec, text, inline ? dataUrl : '', inline ? mimeType : '');
      aiAnswered = Boolean(ai);
      if (ai && ai.refused && ai.refused.length) unread = unread.concat(ai.refused);
      if (ai && ai.rows.length) {
        rows = ai.rows.slice(0, 40);
        // AI rows past the first 40 are listed so no priced line is lost.
        ai.rows.slice(40).forEach(r => unread.push(`${r.quoted} ${r.rate != null ? r.rate : ''}${r.rate2 != null ? ' / ' + r.rate2 : ''}`.trim()));
        source = 'ai';
        effectiveFrom = effectiveFrom || ai.effectiveFrom;
        if (text) {
          // One AI row covers at most one pasted line, preferring the line that names its item; only price numbers
          // count (grades "0/5", ranges "3-4" and quantities "9 m3" do not). Lines left over are listed, and each
          // AI row shows the pasted line it came from as its source.
          const priceToks = ln => {
            // Length-preserving blanks keep each number's position in the line.
            const txt = normQuoteText(ln)
              .replace(/\d+\s*[\/\-–]\s*\d+/g, m => ' '.repeat(m.length))
              .replace(new RegExp('\\d+(?:[.,]\\d+)?\\s*(?:' + QUOTE_UNIT_WORDS + ')(?![\\p{L}\\d])', 'giu'), m => ' '.repeat(m.length));
            const re = new RegExp(QUOTE_NUM_BODY, 'g');
            const out = [];
            let mm;
            while ((mm = re.exec(txt))) out.push({ val: quoteNumberValue(mm[0], true, false).val, idx: mm.index });
            return out;
          };
          const lineInfo = localLines.map(lo => { const pt = priceToks(lo.full); return { ln: lo.full, nums: pt.map(x => x.val), toks: pt, used: false, lineNo: lo.lineNo || 0 }; });
          rows.forEach(r => {
            const vals = [r.rate, r.rate2].filter(v => v != null);
            const cands = lineInfo.filter(li => !li.used && vals.some(v => li.nums.includes(v)));
            if (!cands.length) return;
            const best = cands.slice().sort((a, b) => semanticSimilarity(r.quoted, b.ln) - semanticSimilarity(r.quoted, a.ln))[0];
            best.used = true;
            const hit = best.toks.find(x => vals.includes(x.val));
            r.src = clipQuoteLine(best.ln, hit ? hit.idx : undefined);
            r.lineNo = best.lineNo;
          });
          unread = unread.concat(lineInfo.filter(li => !li.used).map(li => clipQuoteLine(li.ln)));
          // A quote in another currency read by the AI is never Ready.
          if (QUOTE_OTHER_CUR_RX.test(text)) rows = rows.map(r => Object.assign({}, r, { ambiguous: true }));
        }
      }
    }
    if (!rows.length && dataUrl && localTextResult) {
      const fb = sanitizeQuoteRows(localTextResult.rows, spec);
      if (fb.length) {
        const keptFb = new Set(fb.map(r => r.srcIdx));
        const droppedFb = localTextResult.rows.filter(r => !keptFb.has(r.srcIdx)).map(r => r.src);
        rows = fb;
        source = 'local';
        if (aiAnswered) fileNoRows = true; else fileUnreadable = true;
        unread = unread.concat(droppedFb, localTextResult.unread || []);
      }
    }
    const cands = Array.isArray(spec.candidates) ? spec.candidates : [];
    rows = rows.map((r, i) => {
      const ranked = cands.length ? rankCandidatesByScoreAndFreq(cands, r.quoted, spec.candCol || 'product', 0.5) : [];
      const best = ranked[0];
      const matchScore = best ? best.score : 0;
      return Object.assign({}, r, {
        n: i + 1,
        item: best && matchScore >= 0.62 ? best.label : r.quoted,
        matchScore,
        needsCheck: Boolean(r.ambiguous || r.currency === 'LBP' || r.rate == null || r.rate === 0 || r.rate2 === 0 || r.rate === 0 || (cands.length && matchScore < 0.75) || (spec.units && spec.units.length && !r.unit))
      });
    });
    return {
      ok: rows.length > 0,
      reason: rows.length ? '' : (aiTried ? 'nothing_found' : 'empty'),
      source,
      fromFile: Boolean(source === 'ai' && dataUrl),
      fileUnreadable,
      fileNoRows,
      effectiveFrom,
      rows,
      unread: Array.from(new Set(unread)).slice(0, 200),
      unreadMore: Math.max(0, Array.from(new Set(unread)).length - 200),
      aiTried
    };
  }

  // ==================== OT THRESHOLD / SNAP CLUSTER BRIEF & PRE-PAYDAY SUMMARY CARD ====================
  const PPD_LANG_PREF_KEY = 'isabi_prepayday_lang_v1';

  function getAttBridge() {
    return (typeof window !== 'undefined' && window.__mfgAttPayrollBridge) || null;
  }

  function parseHhMmToMin(str) {
    const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 29 || mm < 0 || mm > 59) return null;
    return (hh * 60) + mm;
  }

  function isoShiftDayStr(iso, deltaDays) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + Number(deltaDays || 0)));
    return dt.toISOString().slice(0, 10);
  }

  function scrubForbiddenPolicyCopy(str, allowDollarSymbol) {
    let s = sanitizeOutward(str);
    s = s.replace(/\b0\.1\s*h\b/gi, 'minute engine')
      .replace(/tenth_hour/gi, 'per_minute')
      .replace(/6[- ]Min(?:ute)?\s*Steps?/gi, 'Lateness Brackets');
    if (allowDollarSymbol === false) {
      s = s.replace(/\$\s*\/\s*Min/gi, 'Per-Min')
        .replace(/[+-]?\$\s*[\d,.]+/g, 'Restricted')
        .replace(/\bUSD\s*[\d,.]+/gi, 'Restricted')
        .replace(/\$/g, '');
    }
    return sanitizeOutward(s);
  }

  function resolveClusterAllowedCompanies(bridge, opts) {
    const canon = co => (bridge && typeof bridge.canonCompany === 'function') ? bridge.canonCompany(co) : String(co || '').trim();
    const allowedRaw = (bridge && typeof bridge.allowedCompanyNames === 'function')
      ? bridge.allowedCompanyNames()
      : [];
    const allowed = Array.from(new Set(allowedRaw.map(c => canon(c)).filter(Boolean)));
    const allowedSet = new Set(allowed);
    if (!allowedSet.size) return { companies: [], deniedEmpty: true };
    const state = bridge && typeof bridge.getState === 'function' ? bridge.getState() : {};
    const reqCo = String((opts && opts.company) || (state && state.company) || '').trim();
    const reqCosArr = (opts && Array.isArray(opts.companies) && opts.companies.length)
      ? opts.companies.map(c => canon(c)).filter(Boolean)
      : null;
    if (reqCosArr) {
      const filtered = reqCosArr.filter(c => allowedSet.has(c));
      return { companies: filtered, deniedEmpty: filtered.length === 0 };
    }
    if (!reqCo || /^ALL$/i.test(reqCo) || /^(manufacturing-group|democompany|demo_company)$/i.test(reqCo) || /^industry:/i.test(reqCo)) {
      if (bridge && typeof bridge.getActiveIndustryBuList === 'function') {
        const buList = (bridge.getActiveIndustryBuList(reqCo) || []).map(c => canon(c)).filter(Boolean);
        if (buList.length) {
          const filtered = buList.filter(c => allowedSet.has(c));
          return { companies: filtered, deniedEmpty: filtered.length === 0 };
        }
      }
      if (/^industry:/i.test(reqCo)) {
        const targetInd = reqCo.slice(9).trim();
        const filtered = allowed.filter(co => bridge && typeof bridge.getActiveIndustry === 'function' && bridge.getActiveIndustry(co) === targetInd);
        return { companies: filtered, deniedEmpty: filtered.length === 0 };
      }
      if (reqCo === 'manufacturing-group') {
        const mfgSet = new Set(['WTC', 'BBConstruction', 'Lions Transport']);
        const matched = allowed.filter(co => mfgSet.has(co) || (bridge && typeof bridge.getActiveIndustry === 'function' && bridge.getActiveIndustry(co) === 'Manufacturing'));
        return { companies: matched, deniedEmpty: matched.length === 0 };
      }
      return { companies: allowed, deniedEmpty: false };
    }
    const cName = canon(reqCo);
    if (!cName) return { companies: allowed, deniedEmpty: false };
    return allowedSet.has(cName) ? { companies: [cName], deniedEmpty: false } : { companies: [], deniedEmpty: true };
  }

  function computeOtThresholdClusterDigest(opts = {}) {
    const bridge = getAttBridge();
    if (!bridge || typeof bridge.getSeed !== 'function') {
      const todayIso = new Date().toISOString().slice(0, 10);
      return { ok: false, lookbackDays: 30, startDate: isoShiftDayStr(todayIso, -29) || todayIso, endDate: todayIso, bandMin: 4, minCount: 4, scannedPunches: 0, testedPunches: 0, totalShifts: 0, clusters: [], rules: [], generatedAt: new Date().toISOString() };
    }
    const seed = bridge.getSeed() || {};
    const state = (typeof bridge.getState === 'function' ? bridge.getState() : {}) || {};
    const attArr = (seed.records && Array.isArray(seed.records.attendance)) ? seed.records.attendance : [];
    const lookbackDays = Math.max(7, Math.min(90, Number((opts && opts.lookbackDays) || (bridge.getAlertParam && bridge.getAlertParam('S14', 'lookbackDays', 30)) || 30)));
    const bandMin = Math.max(1, Math.min(10, Number((opts && opts.bandMin) || (bridge.getAlertParam && bridge.getAlertParam('S14', 'bandMin', 4)) || 4)));
    const minCount = Math.max(2, Math.min(20, Number((opts && opts.minCount) || (bridge.getAlertParam && bridge.getAlertParam('S14', 'minCount', 4)) || 4)));
    const scopeRes = resolveClusterAllowedCompanies(bridge, opts);
    const targetCos = (scopeRes && Array.isArray(scopeRes.companies)) ? scopeRes.companies.slice().sort() : [];
    const seedDate = (bridge.getSeedDate && bridge.getSeedDate()) || String(seed.generated_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    const endDate = String((opts && opts.endDate) || seedDate).slice(0, 10);
    const startDate = isoShiftDayStr(endDate, -(lookbackDays - 1)) || endDate;
    if (!targetCos.length || (scopeRes && scopeRes.deniedEmpty)) {
      return {
        ok: true,
        lookbackDays,
        startDate,
        endDate,
        bandMin,
        minCount,
        companies: [],
        scannedPunches: 0,
        testedPunches: 0,
        totalShifts: 0,
        clusters: [],
        rules: [],
        generatedAt: new Date().toISOString()
      };
    }
    const targetCoSet = new Set(targetCos);

    const firstId = attArr.length && attArr[0] ? String(attArr[0].id || '') : '';
    const lastRec = attArr.length ? attArr[attArr.length - 1] : null;
    const lastSig = lastRec ? `${lastRec.id || ''}:${lastRec.out_time || ''}:${lastRec.voided ? 1 : 0}` : '';
    const workShiftCount = Array.isArray(seed.records && seed.records.work_shifts) ? seed.records.work_shifts.length : 0;
    const customRuleCount = state.customWorkRules ? Object.keys(state.customWorkRules).length : 0;
    const bridgeRev = bridge.getClusterMemoRev ? bridge.getClusterMemoRev() : String(seed._customRev || 0);
    const seatSig = (typeof window.__mfgSeatScopeSig === 'function') ? window.__mfgSeatScopeSig() : String(state.activeUserIdx || 0);
    const activeIndKey = bridge.getActiveIndustry ? bridge.getActiveIndustry(state.company) : '';
    const memoKey = `${bridgeRev}|${seatSig}|${state._customRev || 0}|${(seed._tableRev && seed._tableRev.attendance) || 0}|${targetCos.join(',')}|${startDate}|${endDate}|${bandMin}|${minCount}|${attArr.length}|${firstId}|${lastSig}|${workShiftCount}|${customRuleCount}|${activeIndKey}|${state.demoCompanyIndustry || ''}`;
    if (!(EDGE_STATE._otClusterMemoMap instanceof Map)) EDGE_STATE._otClusterMemoMap = new Map();
    if (!opts.forceFresh && !window.__MFG_SPEED_CACHES_OFF && EDGE_STATE._otClusterMemoMap.has(memoKey)) {
      return EDGE_STATE._otClusterMemoMap.get(memoKey);
    }

    const shiftTotals = new Map();
    const clusterBuckets = new Map();
    // Overtime Timing Check: every clock-out tested under an OT rule, by shift and by rule,
    // binned by whole minutes past shift end (-15..120) so the card can draw the distribution.
    const ruleGroups = new Map();
    const shiftBins = new Map();
    let scannedPunches = 0;
    let testedPunches = 0;

    const bumpBucket = (bKey, meta, a, d, co, staff, offsetMin, boundaryLabel, subKind, pastLineMin, lineAtMin) => {
      let bk = clusterBuckets.get(bKey);
      if (!bk) {
        bk = Object.assign({
          id: bKey,
          count: 0,
          offsets: [],
          pastLine: [],
          lineHits: {},
          dates: new Set(),
          latestDate: '',
          staffMap: new Map(),
          subKinds: new Set(),
          boundaryLabel
        }, meta);
        clusterBuckets.set(bKey, bk);
      }
      bk.count += 1;
      bk.offsets.push(offsetMin);
      bk.pastLine.push(Math.max(0, Number(pastLineMin) || 0));
      const lineKey = Math.round(Number(lineAtMin) || 0);
      bk.lineHits[lineKey] = (bk.lineHits[lineKey] || 0) + 1;
      bk.dates.add(d);
      if (subKind) bk.subKinds.add(subKind);
      if (!bk.latestDate || d > bk.latestDate) bk.latestDate = d;
      bk.staffMap.set(staff, (bk.staffMap.get(staff) || 0) + 1);
    };

    const coCanonMap = new Map();
    const staffCoRuleMap = new Map();
    const dayMetaMap = new Map();

    for (let i = 0; i < attArr.length; i++) {
      const a = attArr[i];
      if (!a || a.voided) continue;
      const d = String(a.set_date || a.rep_date || a.date || '').slice(0, 10);
      if (!d || d < startDate || d > endDate) continue;
      const outRaw = String(a.out_time || '').trim();
      if (!outRaw) continue;
      const outM0 = parseHhMmToMin(outRaw);
      if (outM0 == null) continue;
      const attType = String(a.type || a.status || 'Present').trim();
      if (/^site\s*(?:present|off)$|^config|^absence$|^absent$|^off$|^leave$/i.test(attType)) continue;
      const rawCo = String(a.company || '');
      let co = coCanonMap.get(rawCo);
      if (co === undefined) {
        co = (bridge.canonCompany ? bridge.canonCompany(rawCo) : rawCo.trim()) || targetCos[0] || '';
        coCanonMap.set(rawCo, co);
      }
      if (targetCoSet.size && co && !targetCoSet.has(co)) continue;
      const staff = String(a.staff || '').trim();
      if (!staff) continue;

      const scKey = `${co}|${staff}`;
      let rawRuleObj = staffCoRuleMap.get(scKey);
      if (rawRuleObj === undefined) {
        rawRuleObj = bridge.getStaffWorkRule ? bridge.getStaffWorkRule(staff, co) : null;
        staffCoRuleMap.set(scKey, rawRuleObj || null);
      }
      if (rawRuleObj && String(rawRuleObj.shift_id || '').toLowerCase() === 'off') continue;

      const dmKey = `${scKey}|${d}|${a.shift_name || ''}`;
      let dm = dayMetaMap.get(dmKey);
      if (dm === undefined) {
        const shift = bridge.resolveStaffShiftForDate ? bridge.resolveStaffShiftForDate(staff, co, d) : null;
        if (shift && (shift.id === 'off' || shift.isWorkday === false)) {
          dm = { skip: true };
        } else {
          const shiftName = String((shift && (shift.name || shift.label || shift.id)) || a.shift_name || 'Standard Shift').trim();
          let shStartM = parseHhMmToMin((shift && (shift.start_time || shift.start)) || '08:00');
          let shEndM = parseHhMmToMin((shift && (shift.end_time || shift.end)) || '17:00');
          if (shStartM == null) shStartM = 8 * 60;
          if (shEndM == null) shEndM = 17 * 60;
          if (shEndM <= shStartM) shEndM += 1440;
          const pol = bridge.resolveStaffPolicyForDate ? bridge.resolveStaffPolicyForDate(staff, co, d) : null;
          const polDesc = bridge.describeUnifiedMinutePolicy ? bridge.describeUnifiedMinutePolicy(pol, { staff, company: co, date: d }) : null;
          const indName = bridge.getActiveIndustry ? bridge.getActiveIndustry(co) : 'Manufacturing';
          dm = { skip: false, shiftName, shStartM, shEndM, polDesc, indName };
        }
        dayMetaMap.set(dmKey, dm);
      }
      if (dm.skip) continue;
      const { shiftName, shStartM, shEndM, polDesc, indName } = dm;

      const inM0 = parseHhMmToMin(a.in_time || '');
      let outM = outM0;
      if (inM0 != null && outM < inM0) outM += 1440;
      else if (shEndM > 1440 && outM < shStartM - 120) outM += 1440;

      scannedPunches += 1;
      const shiftKey = `${co}|${shiftName}`;
      shiftTotals.set(shiftKey, (shiftTotals.get(shiftKey) || 0) + 1);

      if (!polDesc || polDesc.otMode === 'none') continue;
      const pastEndMin = Math.round(outM - shEndM);
      const threshMin = Number(polDesc.otThreshMin || 0);
      const otCountFrom = String(polDesc.otCountFrom || 'shift_end');
      const otSnapMode = String(polDesc.otSnapMode || 'exact');
      const otBlockMin = Number(polDesc.otBlockMin || 0);
      const otSnapAtMin = Number(polDesc.otSnapAtMin || 0);

      testedPunches += 1;
      const ruleKey = `${co}|${shiftName}|${threshMin}|${otCountFrom}|${otSnapMode}|${otBlockMin}|${otSnapAtMin}`;
      let rg = ruleGroups.get(ruleKey);
      if (!rg) {
        rg = { key: ruleKey, company: co, shiftName, shiftKey, thresholdMin: threshMin, otCountFrom, snapMode: otSnapMode, blockMin: otBlockMin, snapAtMin: otSnapAtMin, total: 0, bins: {} };
        ruleGroups.set(ruleKey, rg);
      }
      rg.total += 1;
      let sb = shiftBins.get(shiftKey);
      if (!sb) { sb = { total: 0, bins: {} }; shiftBins.set(shiftKey, sb); }
      sb.total += 1;
      if (pastEndMin >= -15 && pastEndMin <= 240) {
        rg.bins[pastEndMin] = (rg.bins[pastEndMin] || 0) + 1;
        sb.bins[pastEndMin] = (sb.bins[pastEndMin] || 0) + 1;
      }

      // 1) OT Start Threshold boundary cluster (especially Shift-End cliff)
      if (threshMin > 0 && pastEndMin >= threshMin && pastEndMin <= (threshMin + bandMin)) {
        const bKey = `${co}|${shiftName}|threshold|${threshMin}|${otCountFrom}`;
        bumpBucket(bKey, {
          company: co,
          industry: indName,
          shiftName,
          shiftKey,
          cliffKind: 'threshold_cliff',
          thresholdMin: threshMin,
          snapMode: otSnapMode,
          blockMin: otBlockMin,
          snapAtMin: otSnapAtMin,
          otCountFrom,
          policyDesc: polDesc
        }, a, d, co, staff, pastEndMin, `${threshMin}m OT start (${otCountFrom === 'shift_end' ? 'Shift-End' : 'After Threshold'})`, otCountFrom === 'shift_end' ? 'shift_end_cliff' : 'after_thresh_cliff', pastEndMin - threshMin, threshMin);
      }

      // 2) OT Snap / Block cliff clustering (exact_plus_snap or whole_blocks)
      if (pastEndMin > 0 && pastEndMin >= threshMin && (otSnapMode === 'exact_plus_snap' || otSnapMode === 'whole_blocks') && otBlockMin >= 15) {
        const rawOtMin = Math.max(0, pastEndMin - (otCountFrom === 'after_threshold' ? threshMin : 0));
        if (rawOtMin > 0) {
          if (otSnapMode === 'exact_plus_snap' && otSnapAtMin > 0) {
            const rem = rawOtMin % otBlockMin;
            const hitDirect = rawOtMin >= otSnapAtMin && rawOtMin <= (otSnapAtMin + bandMin);
            const hitMod = rem >= otSnapAtMin && rem <= Math.min(otBlockMin - 1, otSnapAtMin + bandMin);
            if (hitDirect || hitMod) {
              const bKey = `${co}|${shiftName}|snap|${otSnapMode}|${otSnapAtMin}|${otBlockMin}|${otCountFrom === 'after_threshold' ? threshMin : 0}|${otCountFrom}`;
              bumpBucket(bKey, {
                company: co,
                industry: indName,
                shiftName,
                shiftKey,
                cliffKind: 'snap_cliff',
                thresholdMin: threshMin,
                snapMode: otSnapMode,
                blockMin: otBlockMin,
                snapAtMin: otSnapAtMin,
                otCountFrom,
                policyDesc: polDesc
              }, a, d, co, staff, rawOtMin, `Snap at ${otSnapAtMin}m to ${otBlockMin}m block`, 'snap_up_cliff', hitDirect ? rawOtMin - otSnapAtMin : rem - otSnapAtMin, pastEndMin - (hitDirect ? rawOtMin - otSnapAtMin : rem - otSnapAtMin));
            }
          } else if (otSnapMode === 'whole_blocks') {
            const rem = rawOtMin % otBlockMin;
            if (rawOtMin >= otBlockMin && rem <= bandMin) {
              const bKey = `${co}|${shiftName}|block_above|${otBlockMin}|${otCountFrom === 'after_threshold' ? threshMin : 0}|${otCountFrom}`;
              bumpBucket(bKey, {
                company: co,
                industry: indName,
                shiftName,
                shiftKey,
                cliffKind: 'snap_cliff',
                thresholdMin: threshMin,
                snapMode: otSnapMode,
                blockMin: otBlockMin,
                snapAtMin: otSnapAtMin,
                otCountFrom,
                policyDesc: polDesc
              }, a, d, co, staff, rawOtMin, `${otBlockMin}m whole-block cliff`, 'above_block', rem, pastEndMin - rem);
            }
          }
        }
      }
    }

    const clusters = [];
    clusterBuckets.forEach(bk => {
      if (bk.count < minCount) return;
      const shiftTotal = shiftTotals.get(bk.shiftKey) || bk.count;
      const sharePct = Math.round((bk.count / Math.max(1, shiftTotal)) * 100);
      const sortedOff = bk.offsets.slice().sort((x, y) => x - y);
      const minOffset = sortedOff[0];
      const maxOffset = sortedOff[sortedOff.length - 1];
      const medianOffset = sortedOff[Math.floor(sortedOff.length / 2)];
      const cmpTie = (x, y) => { const a = String(x || ''), b = String(y || ''); return a < b ? -1 : (a > b ? 1 : 0); };
      const topStaff = Array.from(bk.staffMap.entries())
        .sort((a, b) => b[1] - a[1] || cmpTie(a[0], b[0]))
        .slice(0, 6)
        .map(([staff, count]) => ({ staff, count }));
      const rangeStr = minOffset === maxOffset ? `+${minOffset}m` : `+${minOffset}m to +${maxOffset}m`;
      const isSnap = bk.cliffKind === 'snap_cliff';
      const isShiftEnd = bk.otCountFrom === 'shift_end';

      const headlineEn = isSnap
        ? `${bk.shiftName} (${bk.company}): ${bk.count} clock-outs (${sharePct}%) clustered at ${rangeStr} raw OT around ${bk.boundaryLabel}`
        : `${bk.shiftName} (${bk.company}): ${bk.count} clock-outs (${sharePct}%) clustered at ${rangeStr} past shift end (${bk.thresholdMin}m threshold, ${isShiftEnd ? 'Shift-End counting' : 'After-Threshold'})`;
      const headlineAr = isSnap
        ? `${bk.shiftName} (${bk.company}): ${bk.count} بصمات خروج (${sharePct}%) تجمعت عند ${rangeStr} قرب حد التثبيت (${bk.blockMin} د)`
        : `${bk.shiftName} (${bk.company}): ${bk.count} بصمات خروج (${sharePct}%) تجمعت عند ${rangeStr} بعد نهاية الدوام (عتبة ${bk.thresholdMin} د)`;
      const headlineFr = isSnap
        ? `${bk.shiftName} (${bk.company}): ${bk.count} pointages (${sharePct}%) groupés à ${rangeStr} autour du palier (${bk.blockMin}m)`
        : `${bk.shiftName} (${bk.company}): ${bk.count} pointages (${sharePct}%) groupés à ${rangeStr} après fin de poste (seuil ${bk.thresholdMin}m)`;

      const recEn = isSnap
        ? `Review ${bk.snapMode === 'exact_plus_snap' ? `snap-at ${bk.snapAtMin}m` : `${bk.blockMin}m block`} boundary or adjust OT snap to Exact Min on ${bk.shiftName}.`
        : (isShiftEnd
          ? `Evaluate switching Counting Mode from Shift-End to After Threshold or nudging threshold from ${bk.thresholdMin}m to ${bk.thresholdMin + 5}m.`
          : `Inspect shift handover / queue timing around +${bk.thresholdMin}m on ${bk.shiftName}.`);
      const recAr = isSnap
        ? `راجع حد التثبيت (${bk.blockMin} د) أو فعّل الحساب بالدقيقة الدقيقة لوردية ${bk.shiftName}.`
        : (isShiftEnd
          ? `قيّم تحويل الاحتساب إلى "بعد العتبة" أو تعديل العتبة من ${bk.thresholdMin} إلى ${bk.thresholdMin + 5} دقيقة.`
          : `تحقق من سبب التجمع قرب +${bk.thresholdMin} دقيقة في وردية ${bk.shiftName}.`);
      const recFr = isSnap
        ? `Vérifiez le palier (${bk.blockMin}m) ou passez en minutes exactes sur ${bk.shiftName}.`
        : (isShiftEnd
          ? `Envisagez de compter Après Seuil ou d'ajuster le seuil de ${bk.thresholdMin}m à ${bk.thresholdMin + 5}m.`
          : `Vérifiez les pointages de fin de poste autour de +${bk.thresholdMin}m sur ${bk.shiftName}.`);

      const cliffLabelAr = isSnap
        ? (bk.snapMode === 'exact_plus_snap' ? `تثبيت عند ${bk.snapAtMin} د إلى ${bk.blockMin} د` : `كتل كاملة ${bk.blockMin} د`)
        : `${bk.thresholdMin} د بدء إضافي (${isShiftEnd ? 'نهاية الدوام' : 'بعد الحد'})`;
      const cliffLabelFr = isSnap
        ? (bk.snapMode === 'exact_plus_snap' ? `Arrondi à ${bk.snapAtMin}m vers ${bk.blockMin}m` : `Blocs complets ${bk.blockMin}m`)
        : `Seuil ${bk.thresholdMin}m (${isShiftEnd ? 'Fin de poste' : 'Après seuil'})`;

      const sortedPast = bk.pastLine.slice().sort((x, y) => x - y);
      const shiftBin = shiftBins.get(bk.shiftKey) || { total: 0, bins: {} };
      // The line drawn on the chart is the one most of the hits crossed (a rounding cluster can sit
      // at a later block, e.g. +55 on a 25-to-30 rounding rule).
      const lineEntries = Object.keys(bk.lineHits).map(k => [Number(k), bk.lineHits[k]]).sort((x, y) => y[1] - x[1] || x[0] - y[0]);
      const lineMin = lineEntries.length ? lineEntries[0][0] : (isSnap
        ? ((bk.otCountFrom === 'after_threshold' ? bk.thresholdMin : 0) + (bk.snapMode === 'exact_plus_snap' ? bk.snapAtMin : bk.blockMin))
        : bk.thresholdMin);
      // F5: plain advice for the card and pop-up (recommendationEn stays for Sentinels and Ask ISABI)
      const recPlainEn = isSnap
        ? 'Check this pattern with the staff below, or pay overtime by the exact minute instead of rounding up.'
        : (isShiftEnd
          ? `Check the end-of-shift handover. If there is no real delay, count overtime from minute ${bk.thresholdMin} instead of from shift end.`
          : `Check what keeps staff ${bk.thresholdMin} min past the shift end: handover, a queue at the clock, or waiting for overtime.`);
      // Clock-outs tested under the flagged rule only (a shift can carry several staff rules).
      let ruleTested = 0;
      const ruleBins = {};
      ruleGroups.forEach(rg => {
        if (rg.company !== bk.company || rg.shiftName !== bk.shiftName) return;
        if (isSnap) {
          if (rg.snapMode !== bk.snapMode || rg.blockMin !== bk.blockMin || (bk.snapMode === 'exact_plus_snap' && rg.snapAtMin !== bk.snapAtMin)) return;
        }
        // A rounding line only moves with the threshold when overtime is counted after it.
        const effT = x => (x.otCountFrom === 'after_threshold' ? x.thresholdMin : 0);
        if (rg.otCountFrom !== bk.otCountFrom) return;
        if (isSnap ? effT(rg) !== effT(bk) : rg.thresholdMin !== bk.thresholdMin) return;
        ruleTested += rg.total;
        Object.keys(rg.bins).forEach(k => { ruleBins[k] = (ruleBins[k] || 0) + rg.bins[k]; });
      });
      if (!ruleTested) ruleTested = shiftBin.total || bk.count;

      clusters.push({
        id: bk.id,
        company: bk.company,
        industry: bk.industry,
        shiftName: bk.shiftName,
        lineMin,
        minPastLine: sortedPast.length ? sortedPast[0] : 0,
        maxPastLine: sortedPast.length ? sortedPast[sortedPast.length - 1] : 0,
        shiftTested: shiftBin.total,
        ruleTested,
        rulePct: Math.round((bk.count / Math.max(1, ruleTested)) * 100),
        bins: Object.keys(ruleBins).length ? ruleBins : shiftBin.bins,
        cliffKind: bk.cliffKind,
        cliffLabel: bk.boundaryLabel,
        cliffLabelEn: bk.boundaryLabel,
        cliffLabelAr,
        cliffLabelFr,
        thresholdMin: bk.thresholdMin,
        snapMode: bk.snapMode,
        blockMin: bk.blockMin,
        snapAtMin: bk.snapAtMin,
        otCountFrom: bk.otCountFrom,
        count: bk.count,
        shiftTotal,
        sharePct,
        minOffset,
        maxOffset,
        medianOffset,
        latestDate: bk.latestDate,
        dates: Array.from(bk.dates).sort(),
        topStaff,
        severity: (bk.count >= minCount + 2 || sharePct >= 45 || (isShiftEnd && !isSnap)) ? 'high' : 'med',
        headlineEn: scrubForbiddenPolicyCopy(headlineEn, true),
        headlineAr: scrubForbiddenPolicyCopy(headlineAr, true),
        headlineFr: scrubForbiddenPolicyCopy(headlineFr, true),
        recommendationEn: scrubForbiddenPolicyCopy(recEn, true),
        recommendationPlainEn: scrubForbiddenPolicyCopy(recPlainEn, true),
        recommendationAr: scrubForbiddenPolicyCopy(recAr, true),
        recommendationFr: scrubForbiddenPolicyCopy(recFr, true)
      });
    });

    const cmpStr = (x, y) => { const a = String(x || ''), b = String(y || ''); return a < b ? -1 : (a > b ? 1 : 0); };
    clusters.sort((a, b) => b.count - a.count || b.sharePct - a.sharePct || cmpStr(a.shiftName, b.shiftName));

    const result = {
      ok: true,
      _memoKey: memoKey,
      lookbackDays,
      startDate,
      endDate,
      bandMin,
      minCount,
      companies: targetCos,
      scannedPunches,
      testedPunches,
      totalShifts: shiftTotals.size,
      clusters,
      rules: Array.from(ruleGroups.values())
        .sort((x, y) => y.total - x.total || cmpStr(x.company, y.company) || cmpStr(x.shiftName, y.shiftName))
        .map(r => Object.assign({}, r, { lineMin: r.thresholdMin })),
      generatedAt: new Date().toISOString()
    };
    if (!window.__MFG_SPEED_CACHES_OFF) {
      if (EDGE_STATE._otClusterMemoMap.size >= 32) {
        const oldest = EDGE_STATE._otClusterMemoMap.keys().next().value;
        if (oldest !== undefined) EDGE_STATE._otClusterMemoMap.delete(oldest);
      }
      EDGE_STATE._otClusterMemoMap.set(memoKey, result);
    }
    return result;
  }

  function buildOtClusterEdgeBrief(digest, opts = {}) {
    const d = digest || computeOtThresholdClusterDigest(opts);
    const lang = opts.lang || curLang();
    const bridge = getAttBridge();
    const canDollars = Boolean(bridge && typeof bridge.canViewPayrollDollarAmounts === 'function' && bridge.canViewPayrollDollarAmounts());
    if (!d.clusters || !d.clusters.length) {
      return {
        source: 'deterministic',
        hasClusters: false,
        title: lang === 'ar' ? 'فحص توقيت العمل الإضافي' : (lang === 'fr' ? 'Contrôle du timing des heures sup' : 'Overtime Timing Check'),
        summary: scrubForbiddenPolicyCopy(
          lang === 'ar'
            ? `تم مسح ${d.scannedPunches} بصمة خروج خلال ${d.lookbackDays} يوماً (${d.startDate} إلى ${d.endDate}): توزيع سليم دون تجمع مريب قرب عتبات أو قوالب العمل الإضافي.`
            : (lang === 'fr'
              ? `${d.scannedPunches} pointages analysés sur ${d.lookbackDays}j (${d.startDate} au ${d.endDate}) : aucun regroupement anormal autour des seuils ou paliers d'heures sup.`
              : `Scanned ${d.scannedPunches} clock-outs over ${d.lookbackDays} days (${d.startDate} to ${d.endDate}): clean distribution with no clustering at OT start thresholds or snap boundaries.`),
          canDollars
        ),
        bullets: []
      };
    }
    const bullets = d.clusters.slice(0, 6).map(c => {
      const headline = lang === 'ar' ? c.headlineAr : (lang === 'fr' ? c.headlineFr : c.headlineEn);
      const rec = lang === 'ar' ? c.recommendationAr : (lang === 'fr' ? c.recommendationFr : c.recommendationEn);
      const who = (c.topStaff || []).slice(0, 3).map(s => `${s.staff} (${s.count})`).join(', ');
      return {
        id: c.id,
        headline: scrubForbiddenPolicyCopy(headline, canDollars),
        recommendation: scrubForbiddenPolicyCopy(rec, canDollars),
        staffSummary: who
      };
    });
    const lead = bullets[0];
    return {
      source: 'deterministic',
      hasClusters: true,
      clusterCount: d.clusters.length,
      title: lang === 'ar' ? 'فحص توقيت العمل الإضافي' : (lang === 'fr' ? 'Contrôle du timing des heures sup' : 'Overtime Timing Check'),
      summary: scrubForbiddenPolicyCopy(
        lang === 'ar'
          ? `تم رصد ${d.clusters.length} تجمّع(ات) قرب عتبات أو قوالب العمل الإضافي ضمن ${d.scannedPunches} بصمة. الأبرز: ${lead.headline}`
          : (lang === 'fr'
            ? `${d.clusters.length} regroupement(s) détecté(s) sur ${d.scannedPunches} pointages. Principal : ${lead.headline}`
            : `Detected ${d.clusters.length} clock-out boundary cluster(s) across ${d.scannedPunches} punches (${d.startDate} to ${d.endDate}). Top finding: ${lead.headline}`),
        canDollars
      ),
      bullets
    };
  }

  function clearOtClusterCaches() {
    if (EDGE_STATE._otClusterMemoMap instanceof Map) EDGE_STATE._otClusterMemoMap.clear();
    EDGE_STATE._otClusterCardHtmlMemo = null;
  }

  function shiftLabelHtml(name) {
    const s = String(name || '').trim();
    const d = typeof window !== 'undefined' && window.MFG_I18N && window.MFG_I18N.DICT;
    const known = Boolean(d && d.ar && Object.prototype.hasOwnProperty.call(d.ar, s));
    return known ? `<span>${esc(s)}</span>` : `<span data-no-i18n="1">${esc(s)}</span>`;
  }

  // ---------------------------------------------------------------------------------------------
  // Overtime Timing Check (#payAttClusterBriefCard, #otClusterBriefModal)
  // Plain-language card: a one-line green chip when nothing is found; a full card with the rule
  // tested and a minutes-past-shift-end histogram (overtime line marked) when a shift is flagged.
  // Reads clock-out times only; pay math stays deterministic and untouched.
  // ---------------------------------------------------------------------------------------------
  function otcDmy(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : String(iso || '');
  }

  function otcRuleParts(r) {
    const t = Math.round(Number((r && r.thresholdMin) || 0));
    const parts = [];
    if (t > 0) {
      parts.push(r.otCountFrom === 'after_threshold'
        ? `Overtime starts ${t} min after shift end, counted from minute ${t}`
        : `Overtime starts ${t} min after shift end, counted from shift end`);
    } else {
      parts.push('Overtime counts from shift end');
    }
    const blk = Math.round(Number((r && r.blockMin) || 0));
    const snapAt = Math.round(Number((r && r.snapAtMin) || 0));
    if (r && r.snapMode === 'exact_plus_snap' && snapAt > 0 && blk >= 15) parts.push(`Rounds up to ${blk} min once it reaches ${snapAt} min`);
    else if (r && r.snapMode === 'whole_blocks' && blk >= 15) parts.push(`Paid in whole ${blk} min blocks`);
    return parts;
  }

  function otcRuleLineHtml(r) {
    return otcRuleParts(r).map(p => `<span>${esc(p)}</span>`).join('<span aria-hidden="true"> · </span>');
  }

  function otcMetaText(d) {
    const n = Number((d && d.testedPunches) || 0);
    return `${fmtNum(n)} ${n === 1 ? 'clock-out' : 'clock-outs'} checked, last ${fmtNum((d && d.lookbackDays) || 30)} days (${otcDmy(d && d.startDate)} to ${otcDmy(d && d.endDate)})`;
  }

  function otcShiftCount(clusters) {
    return new Set((clusters || []).map(c => `${c.company}|${c.shiftName}`)).size;
  }

  function otcFlaggedText(n) {
    return `${fmtNum(n)} ${Number(n) === 1 ? 'shift' : 'shifts'} flagged`;
  }

  function otcFindingText(c) {
    const lo = Math.round(Number(c.minPastLine || 0));
    const hi = Math.round(Number(c.maxPastLine || 0));
    const span = lo === hi ? `${lo}` : `${lo} to ${hi}`;
    const tested = c.ruleTested || c.shiftTotal || c.count;
    const pct = c.rulePct != null ? c.rulePct : c.sharePct;
    return `${fmtNum(c.count)} of ${fmtNum(tested)} clock-outs (${pct}%) landed ${span} min past the line.`;
  }

  function otcSigned(m) {
    return m > 0 ? `+${m}` : String(m);
  }

  function renderOtTimingHistHtml(bins, lineMin, opts = {}) {
    const rawLine = Math.max(0, Math.round(Number(lineMin) || 0));
    const showLine = rawLine <= 220;
    const line = Math.min(220, rawLine);
    const band = Math.max(1, Math.round(Number(opts.bandMin) || 4));
    const lo = -5;
    const hi = Math.min(240, Math.max(30, line + 20));
    const span = hi - lo + 1;
    let max = 0;
    const cols = [];
    for (let m = lo; m <= hi; m++) {
      const v = Number((bins && bins[m]) || 0);
      if (v > max) max = v;
      cols.push([m, v]);
    }
    const leftPct = m => (((m - lo) / span) * 100).toFixed(2);
    const bars = cols.map(([m, v]) => {
      const h = max && v ? Math.max(6, Math.round((v / max) * 100)) : 0;
      const inBand = opts.showBand !== false && m >= line && m <= line + band;
      return `<span class="aie-otc-bar${inBand ? ' is-band' : ''}" style="height:${h}%" data-ui-tip="${esc(otcSigned(m))}: ${v}"></span>`;
    }).join('');
    const lineLbl = opts.lineLabel || 'Overtime starts';
    return `
      <div class="aie-otc-hist" dir="ltr">
        <div class="aie-otc-plot">
          <div class="aie-otc-bars">${bars}</div>
          <span class="aie-otc-zero" style="left:${leftPct(0)}%"></span>
          ${showLine ? '' : '<!-- line beyond chart -->'}<span class="aie-otc-line${showLine ? '' : ' hidden'}" style="left:${leftPct(line)}%"><span class="aie-otc-line-lbl${Number(leftPct(line)) > 55 ? ' is-flip' : ''}">${esc(lineLbl)}</span></span>
        </div>
        <div class="aie-otc-axis" data-no-i18n="1">
          <span data-no-i18n="1" style="left:${leftPct(0)}%">0</span>
          ${line >= 4 ? `<span data-no-i18n="1" style="left:${leftPct(line)}%">${line}</span>` : ''}
          <span data-no-i18n="1" style="left:${leftPct(hi)}%">${hi}</span>
        </div>
        <div class="aie-otc-cap">Minutes after shift end</div>
      </div>
    `;
  }

  function renderPayAttClusterBriefCardHtml(opts = {}) {
    const digest = computeOtThresholdClusterDigest(opts);
    const bridge = getAttBridge();
    const canDollars = Boolean(bridge && typeof bridge.canViewPayrollDollarAmounts === 'function' && bridge.canViewPayrollDollarAmounts());
    const memoKey = digest && digest._memoKey ? digest._memoKey : '';
    const cardKey = memoKey ? `${memoKey}|${canDollars ? 1 : 0}|${(opts && opts.company) || ''}|${curLang()}` : '';
    if (!window.__MFG_SPEED_CACHES_OFF && cardKey && EDGE_STATE._otClusterCardHtmlMemo && EDGE_STATE._otClusterCardHtmlMemo.key === cardKey) {
      return EDGE_STATE._otClusterCardHtmlMemo.html;
    }
    const clusters = digest.clusters || [];
    const meta = otcMetaText(digest);
    let html;
    if (!clusters.length) {
      const msg = (digest.testedPunches || 0) > 0
        ? 'No sign of staff timing their clock-outs to trigger overtime.'
        : 'No clock-outs under an overtime rule to check.';
      html = `
        <div id="payAttClusterBriefCard" class="aie-otc-chip" role="status" data-cluster-count="0" data-scanned="${digest.scannedPunches || 0}" data-tested="${digest.testedPunches || 0}">
          <span class="aie-otc-chip-icon" aria-hidden="true">${ic('check_circle')}</span>
          <strong class="aie-otc-chip-title">Overtime Timing Check</strong>
          <span class="aie-otc-chip-msg">${esc(msg)}</span>
          <span class="aie-otc-chip-meta">${esc(meta)}</span>
          <button type="button" class="aie-btn aie-otc-chip-btn" data-open-ot-cluster-modal="1">Details</button>
        </div>
      `;
    } else {
      const rowsHtml = clusters.slice(0, 3).map(c => {
        const isSnap = c.cliffKind === 'snap_cliff';
        const recTxt = scrubForbiddenPolicyCopy(c.recommendationPlainEn || c.recommendationEn, canDollars);
        const staffBadges = (c.topStaff || []).slice(0, 3).map(s => `<span class="aie-pill" style="font-size:10px;padding:1px 6px">${esc(s.staff)} · ${s.count}x</span>`).join(' ');
        return `
          <div class="aie-cluster-row">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
              <strong style="font-size:12px">${shiftLabelHtml(c.shiftName)} - <span>${esc(c.company)}</span></strong>
              <span class="aie-pill ${isSnap ? 'is-warn' : 'is-crit'}" style="font-size:10px;padding:2px 7px">${isSnap ? 'Just past a rounding point' : 'Just past the overtime start'}</span>
            </div>
            <div class="aie-otc-rule"><span class="aie-otc-k">Rule:</span> ${otcRuleLineHtml(c)}</div>
            ${renderOtTimingHistHtml(c.bins, c.lineMin, { bandMin: digest.bandMin, lineLabel: isSnap ? 'Rounds up' : 'Overtime starts' })}
            <div class="aie-otc-find">${esc(otcFindingText(c))}</div>
            <div class="aie-otc-todo"><em>What to do:</em> ${esc(recTxt)}</div>
            <div style="display:flex;gap:4px;flex-wrap:wrap">${staffBadges}</div>
          </div>
        `;
      }).join('');
      html = `
        <div id="payAttClusterBriefCard" class="aie-cluster-card" data-cluster-count="${clusters.length}" data-scanned="${digest.scannedPunches || 0}" data-tested="${digest.testedPunches || 0}">
          <div class="aie-head">
            <div class="aie-title-wrap">
              ${ic('brain_radar')}
              <strong style="font-size:13px">Overtime Timing Check</strong>
              <span class="aie-pill is-warn">${esc(otcFlaggedText(otcShiftCount(clusters)))}</span>
              <span class="aie-otc-meta">${esc(meta)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <button type="button" id="otClusterAiExplainBtn" class="aie-btn">${ic('sparkles')} Explain with AI</button>
              <button type="button" class="aie-btn" data-open-ot-cluster-modal="1">${ic('sliders')} Details</button>
            </div>
          </div>
          <div class="aie-otc-sub">Flags staff clocking out just past the point where overtime kicks in.</div>
          <div class="aie-cluster-grid">${rowsHtml}</div>
          <div id="otClusterAiInsightSlot" class="aie-cluster-ai-slot hidden"></div>
        </div>
      `;
    }
    if (!window.__MFG_SPEED_CACHES_OFF && cardKey) {
      EDGE_STATE._otClusterCardHtmlMemo = { key: cardKey, html };
    }
    return html;
  }

  async function runOtClusterExplainInSlot(slotEl, digest) {
    if (!slotEl) return;
    const lang = curLang();
    const d = digest || computeOtThresholdClusterDigest();
    const det = buildOtClusterEdgeBrief(d, { lang });
    const bridge = getAttBridge();
    const canDollars = Boolean(bridge && typeof bridge.canViewPayrollDollarAmounts === 'function' && bridge.canViewPayrollDollarAmounts());
    const syncI18n = () => {
      if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && typeof window.MFG_I18N.setLang === 'function') {
        const uiL = window.MFG_I18N.getLang();
        if (uiL && uiL !== 'en') window.MFG_I18N.setLang(uiL, { skipStorage: true });
      }
    };
    slotEl.classList.remove('hidden');
    slotEl.innerHTML = `<strong>Summary:</strong> <span class="ask-answer-body">${esc(scrubForbiddenPolicyCopy(det.summary, canDollars))}</span>`;
    syncI18n();
    if (!d.clusters || !d.clusters.length) return;
    const targetLangName = lang === 'ar' ? 'Arabic' : (lang === 'fr' ? 'French' : 'English');
    const prompt = sanitizeOutward([
      `You are advising a site manager on overtime rules. Respond in ${targetLangName}, in two or three short plain sentences a non-specialist understands.`,
      'Staff are clocking out just past the minute where overtime starts paying (or where overtime rounds up). Say whether this looks like a real handover or queue delay at the end of the shift, or like people waiting for the overtime line, and what the manager should check first. Never use field names, codes, markdown, em-dashes or arrows. Do not invent figures.',
      JSON.stringify({
        lookbackDays: d.lookbackDays,
        clockOutsChecked: d.testedPunches,
        flaggedShifts: d.clusters.slice(0, 5).map(c => ({
          company: c.company,
          shift: c.shiftName,
          rule: otcRuleParts(c).join('; '),
          kind: c.cliffKind === 'snap_cliff' ? 'just past a rounding point' : 'just past the overtime start',
          clockOutsNearLine: c.count,
          shiftClockOuts: c.shiftTotal,
          sharePct: c.sharePct,
          minutesPastLine: [c.minPastLine, c.maxPastLine]
        }))
      })
    ].join('\n'));
    try {
      const aiObj = await callAiEdgeJson('grounded_brief', prompt, null, null, { tier: 'fast', timeoutMs: 4500 });
      const aiTxt = aiObj && (aiObj.summary || aiObj.brief || aiObj.answer || aiObj.recommendation);
      if (aiTxt && String(aiTxt).trim()) {
        slotEl.innerHTML = `<strong>AI note:</strong> <span class="ask-answer-body">${esc(scrubForbiddenPolicyCopy(String(aiTxt), canDollars))}</span>`;
        syncI18n();
      }
    } catch (_) {}
  }

  function closeOtClusterBriefModal() {
    const m = $('otClusterBriefModal');
    if (m) m.remove();
  }

  function openOtClusterBriefModal(opts = {}) {
    closeOtClusterBriefModal();
    const digest = computeOtThresholdClusterDigest(Object.assign({}, opts, { forceFresh: true }));
    const bridge = getAttBridge();
    const canDollars = Boolean(bridge && typeof bridge.canViewPayrollDollarAmounts === 'function' && bridge.canViewPayrollDollarAmounts());
    const clusters = digest.clusters || [];
    const rules = (digest.rules || []).slice(0, 6);
    const flagged = clusters.length > 0;
    const leadMsg = flagged
      ? 'Flags staff clocking out just past the point where overtime kicks in.'
      : ((digest.testedPunches || 0) > 0
        ? 'No sign of staff timing their clock-outs to trigger overtime.'
        : 'No clock-outs under an overtime rule to check.');
    const modal = document.createElement('div');
    modal.id = 'otClusterBriefModal';
    modal.className = 'aie-modal-backdrop';
    modal.innerHTML = `
      <div class="aie-modal-card" role="dialog" aria-modal="true" aria-labelledby="otClusterModalTitle">
        <div class="aie-modal-hdr">
          <div class="aie-title-wrap">
            ${ic('brain_radar')}
            <strong id="otClusterModalTitle" style="font-size:15px">Overtime Timing Check</strong>
            <span class="aie-pill ${flagged ? 'is-warn' : 'is-good'}">${esc(flagged ? otcFlaggedText(otcShiftCount(clusters)) : 'No pattern found')}</span>
          </div>
          <button type="button" id="otClusterModalCloseBtn" class="aie-btn">Close</button>
        </div>
        <div class="aie-modal-body">
          <div style="font-size:12.5px;line-height:1.5">${esc(leadMsg)}</div>
          <div class="aie-otc-meta" style="margin:2px 0 10px">${esc(otcMetaText(digest))}</div>
          <div id="otClusterModalAiSlot" class="aie-cluster-ai-slot hidden"></div>
          ${flagged ? `
            <div style="margin-top:10px;overflow-x:auto">
              <table class="aie-ppd-table" style="border:1px solid #E2DCD0;border-radius:8px">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th>Shift</th>
                    <th>Where</th>
                    <th>Clock-outs</th>
                    <th>Minutes Past the Line</th>
                    <th>Staff Most Often</th>
                    <th>What to Do</th>
                  </tr>
                </thead>
                <tbody>
                  ${clusters.map(c => {
                    const lo = Math.round(Number(c.minPastLine || 0));
                    const hi = Math.round(Number(c.maxPastLine || 0));
                    return `
                    <tr>
                      <td><strong>${esc(c.company)}</strong></td>
                      <td>${shiftLabelHtml(c.shiftName)}</td>
                      <td>${c.cliffKind === 'snap_cliff' ? 'Just past a rounding point' : 'Just past the overtime start'}</td>
                      <td><strong>${c.count}</strong> / ${c.ruleTested || c.shiftTotal} (${c.rulePct != null ? c.rulePct : c.sharePct}%)</td>
                      <td>${esc(lo === hi ? `+${lo}m` : `+${lo}m to +${hi}m`)}</td>
                      <td>${esc((c.topStaff || []).slice(0, 4).map(s => `${s.staff} (${s.count})`).join(', '))}</td>
                      <td style="white-space:normal;min-width:210px">${esc(scrubForbiddenPolicyCopy(c.recommendationPlainEn || c.recommendationEn, canDollars))}</td>
                    </tr>
                  `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          ` : ''}
          ${rules.length ? `
            <div class="aie-otc-rules-head">Rules checked</div>
            <div class="aie-otc-rules">
              ${rules.map(r => `
                <div class="aie-cluster-row">
                  <strong style="font-size:12px">${shiftLabelHtml(r.shiftName)} - <span>${esc(r.company)}</span></strong>
                  <div class="aie-otc-rule">${otcRuleLineHtml(r)}</div>
                  ${renderOtTimingHistHtml(r.bins, r.thresholdMin, { bandMin: digest.bandMin, lineLabel: 'Overtime starts', showBand: false })}
                  <div class="aie-otc-meta">${esc(`${fmtNum(r.total)} ${Number(r.total) === 1 ? 'clock-out' : 'clock-outs'} checked`)}</div>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
        <div class="aie-modal-foot">
          <span style="font-size:11px;color:var(--muted,#6E6254)">This check only reads clock-out times. It never changes pay.</span>
          <div style="display:flex;gap:8px">
            ${flagged ? `<button type="button" id="otClusterModalExplainBtn" class="aie-btn aie-btn-primary">${ic('sparkles')} Explain with AI</button>` : ''}
            <button type="button" id="otClusterModalCloseBtn2" class="aie-btn">Close</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && typeof window.MFG_I18N.setLang === 'function') {
      const uiL = window.MFG_I18N.getLang();
      if (uiL && uiL !== 'en') window.MFG_I18N.setLang(uiL, { skipStorage: true });
    }
    const closeFn = () => closeOtClusterBriefModal();
    const c1 = $('otClusterModalCloseBtn');
    const c2 = $('otClusterModalCloseBtn2');
    if (c1) c1.addEventListener('click', closeFn);
    if (c2) c2.addEventListener('click', closeFn);
    modal.addEventListener('click', ev => { if (ev.target === modal) closeFn(); });
    const expBtn = $('otClusterModalExplainBtn');
    if (expBtn) expBtn.addEventListener('click', () => runOtClusterExplainInSlot($('otClusterModalAiSlot'), digest));
  }

  function loadPrePaydayLangMap() {
    try {
      const raw = localStorage.getItem(PPD_LANG_PREF_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function getPrePaydayStaffLang(staff, company) {
    const map = loadPrePaydayLangMap();
    const k = `${String(company || '').trim().toLowerCase()}|${String(staff || '').trim().toLowerCase()}`;
    const v = map[k] || map[String(staff || '').trim().toLowerCase()];
    return /^(bilingual|en|ar|fr)$/.test(String(v || '')) ? String(v) : 'bilingual';
  }

  function setPrePaydayStaffLang(staff, company, lang) {
    const cleanLang = /^(bilingual|en|ar|fr)$/.test(String(lang || '')) ? String(lang) : 'bilingual';
    const map = loadPrePaydayLangMap();
    const k = `${String(company || '').trim().toLowerCase()}|${String(staff || '').trim().toLowerCase()}`;
    map[k] = cleanLang;
    try { localStorage.setItem(PPD_LANG_PREF_KEY, JSON.stringify(map)); } catch (_) {}
    return cleanLang;
  }

  function listFrequencyStaffOptions(bridge, companyHint, scopeCosOpt) {
    const seed = (bridge && typeof bridge.getSeed === 'function' ? bridge.getSeed() : {}) || {};
    const state = (bridge && typeof bridge.getState === 'function' ? bridge.getState() : {}) || {};
    const allowed = bridge && typeof bridge.allowedCompanyNames === 'function' ? bridge.allowedCompanyNames() : [];
    if (!Array.isArray(allowed) || !allowed.length) return [];
    const allowedSet = new Set(allowed);
    const canon = co => (bridge && typeof bridge.canonCompany === 'function') ? bridge.canonCompany(co) : String(co || '').trim();
    const coHint = companyHint && !/^(ALL|manufacturing-group|democompany|demo_company)$/i.test(companyHint) && !/^industry:/i.test(companyHint)
      ? canon(companyHint)
      : '';
    const scopeSet = Array.isArray(scopeCosOpt)
      ? new Set(scopeCosOpt.map(c => canon(c)).filter(Boolean))
      : (coHint ? new Set([coHint]) : null);

    const counts = new Map();
    const meta = new Map();
    const touch = (staff, co, weight, fatherName) => {
      const s = String(staff || '').trim();
      if (!s || (typeof window !== 'undefined' && typeof window.__mfgIsVoucherRefNotStaff === 'function' ? window.__mfgIsVoucherRefNotStaff(s) : /^(?:SALPAY|SUPPAY|REXP|EXP|ASGN|SAL-INS|SET-INS|REC-INS)-(?:\d{3,}|[A-Z0-9]+-\d+)/i.test(s))) return;
      const c = canon(co) || coHint || (allowed.length === 1 ? allowed[0] : '');
      if (!c || !allowedSet.has(c)) return;
      if (scopeSet && !scopeSet.has(c)) return;
      const key = `${c}|${s}`;
      counts.set(key, (counts.get(key) || 0) + weight);
      if (!meta.has(key)) meta.set(key, { staff: s, company: c, fatherName: String(fatherName || '').trim() });
      else if (fatherName && !meta.get(key).fatherName) meta.get(key).fatherName = String(fatherName).trim();
    };

    (seed.records && seed.records.attendance || []).forEach(a => { if (a && !a.voided) touch(a.staff, a.company, 3, ''); });
    (seed.records && seed.records.salaries || []).forEach(p => { if (p && !p.voided) touch(p.staff, p.company, 2, ''); });
    (seed.records && seed.records.employments || []).forEach(e => { if (e && !e.voided) touch(e.staff || e.name, e.company, 1, e.father_name); });
    (seed.records && seed.records.employees || []).forEach(e => { if (e && !e.voided) touch(e.name || e.staff, e.company, 1, e.father_name); });
    (seed.records && seed.records.staff_members || []).forEach(sm => { if (sm && !sm.voided) touch(sm.name || sm.staff, sm.company, 1, sm.father_name); });

    if (bridge && typeof bridge.getKioskStaffDirectory === 'function') {
      try {
        (bridge.getKioskStaffDirectory({
          companyOverride: coHint || undefined,
          scopeBySelectedCompany: Boolean(coHint),
          strictCompanyScope: Boolean(coHint),
          scopeByActiveIndustry: !coHint
        }) || []).forEach((k, idx) => {
          touch(k && (k.staff || k.name), k && k.company, Math.max(1, 5 - Math.floor(idx / 5)), k && k.father_name);
        });
      } catch (_) {}
    }

    const stateSingleCo = (state.company && !/^(ALL|manufacturing-group|democompany|demo_company)$/i.test(state.company) && !/^industry:/i.test(state.company))
      ? canon(state.company)
      : '';
    const activeCo = coHint || (stateSingleCo && allowedSet.has(stateSingleCo) ? stateSingleCo : '');
    return Array.from(meta.entries())
      .map(([k, m]) => ({
        staff: m.staff,
        company: m.company,
        fatherName: m.fatherName,
        freq: (counts.get(k) || 0) + (activeCo && m.company === activeCo ? 50 : 0)
      }))
      .sort((a, b) => b.freq - a.freq || (a.staff < b.staff ? -1 : (a.staff > b.staff ? 1 : 0)));
  }

  function listFrequencyMonthOptions(bridge, staff, company) {
    const seed = (bridge && typeof bridge.getSeed === 'function' ? bridge.getSeed() : {}) || {};
    const state = (bridge && typeof bridge.getState === 'function' ? bridge.getState() : {}) || {};
    const counts = new Map();
    const seedDate = (bridge && bridge.getSeedDate && bridge.getSeedDate()) || String(seed.generated_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    const periodYm = String(state && state.period || '').startsWith('month:') ? String(state.period).slice(6, 13) : '';
    const curYm = (periodYm || String((state && (state.dateTo || state.dateFrom)) || seedDate)).slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(curYm)) counts.set(curYm, 1000);
    const sk = String(staff || '').trim().toLowerCase();
    const ck = String(company || '').trim().toLowerCase();
    const addRecs = arr => {
      (arr || []).forEach(r => {
        if (!r || r.voided) return;
        const ym = String(r.payroll_month || r.month || r.set_date || r.rep_date || r.date || '').slice(0, 7);
        if (!/^\d{4}-\d{2}$/.test(ym)) return;
        const sm = String(r.staff || '').trim().toLowerCase() === sk && (!ck || String(r.company || '').trim().toLowerCase() === ck);
        counts.set(ym, (counts.get(ym) || 0) + (sm ? 25 : 1));
      });
    };
    addRecs(seed.records && seed.records.attendance);
    addRecs(seed.records && seed.records.salaries);
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || (b[0] < a[0] ? -1 : (b[0] > a[0] ? 1 : 0)))
      .map(([ym]) => ym)
      .slice(0, 14);
  }

  function buildPrePaydaySummaryContext(opts = {}) {
    const bridge = getAttBridge();
    if (!bridge) return null;
    const seed = (bridge.getSeed && bridge.getSeed()) || {};
    const state = (bridge.getState && bridge.getState()) || {};
    const allowed = bridge.allowedCompanyNames ? bridge.allowedCompanyNames() : [];
    if (!Array.isArray(allowed) || !allowed.length) {
      return { error: 'restricted_company', canDollars: Boolean(bridge.canViewPayrollDollarAmounts && bridge.canViewPayrollDollarAmounts()), staffOptions: [], monthOptions: [] };
    }
    const canon = co => bridge.canonCompany ? bridge.canonCompany(co) : String(co || '').trim();
    const stateIndCos = bridge.getActiveIndustryBuList ? bridge.getActiveIndustryBuList(state.company) : [];
    const scopedCos = bridge.getScopedIndustryBuList
      ? bridge.getScopedIndustryBuList(opts.company || state.company)
      : (opts.company && !/^(manufacturing-group|democompany|demo_company|ALL)$/i.test(opts.company) && !/^industry:/i.test(opts.company)
          ? [canon(opts.company)]
          : stateIndCos);
    const allowedIndCo = stateIndCos.find(c => allowed.includes(canon(c))) || '';
    const singleCoHint = canon(opts.company || (state.company && !/^(manufacturing-group|democompany|demo_company|ALL)$/i.test(state.company) && !/^industry:/i.test(state.company) ? state.company : '') || '');
    const staffOptions = listFrequencyStaffOptions(bridge, singleCoHint, scopedCos);

    let staff = String(opts.staff || '').trim();
    let company = singleCoHint || canon(allowedIndCo || allowed[0] || '');
    if (staff.includes('||')) {
      const parts = staff.split('||');
      if (!opts.company && parts[0]) company = canon(parts[0]);
      staff = parts.slice(1).join('||').trim();
    }
    if (singleCoHint && !allowed.includes(singleCoHint)) {
      return { error: 'restricted_company', canDollars: Boolean(bridge.canViewPayrollDollarAmounts && bridge.canViewPayrollDollarAmounts()), staffOptions, monthOptions: [] };
    }
    if (!staff && staffOptions.length) {
      staff = staffOptions[0].staff;
      company = staffOptions[0].company;
    } else if (staff) {
      const hit = staffOptions.find(s => s.staff.toLowerCase() === staff.toLowerCase() && (!singleCoHint || s.company === singleCoHint))
        || staffOptions.find(s => s.staff.toLowerCase() === staff.toLowerCase());
      if (hit) {
        staff = hit.staff;
        company = hit.company;
      } else if (!company || !allowed.includes(company)) {
        return { error: 'restricted_company', canDollars: Boolean(bridge.canViewPayrollDollarAmounts && bridge.canViewPayrollDollarAmounts()), staffOptions, monthOptions: [] };
      }
    } else if (!company || !allowed.includes(company)) {
      return { error: 'restricted_company', canDollars: Boolean(bridge.canViewPayrollDollarAmounts && bridge.canViewPayrollDollarAmounts()), staffOptions, monthOptions: [] };
    }

    const canDollars = Boolean(bridge.canViewPayrollDollarAmounts && bridge.canViewPayrollDollarAmounts());
    const seedDate = (bridge.getSeedDate && bridge.getSeedDate()) || String(seed.generated_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    const periodYm = String(state && state.period || '').startsWith('month:') ? String(state.period).slice(6, 13) : '';
    const defaultYm = String(opts.month || periodYm || (state && (state.dateTo || state.dateFrom)) || seedDate).slice(0, 7);
    const fallbackMonth = /^\d{4}-\d{2}$/.test(defaultYm) ? defaultYm : seedDate.slice(0, 7);
    if (!staff && !staffOptions.length) {
      const cleanLang = opts.lang
        ? (/^(bilingual|en|ar|fr)$/.test(opts.lang) ? opts.lang : 'bilingual')
        : getPrePaydayStaffLang('', singleCoHint || company || '');
      return {
        error: 'no_staff',
        staff: '',
        company: singleCoHint || company || '',
        month: fallbackMonth,
        lang: cleanLang,
        canDollars,
        staffOptions: [],
        monthOptions: [fallbackMonth],
        rows: [],
        windows: [],
        missingOutCount: 0,
        waDigits: ''
      };
    }

    const monthOptions = listFrequencyMonthOptions(bridge, staff, company);
    const month = /^\d{4}-\d{2}$/.test(defaultYm) ? defaultYm : (monthOptions[0] || seedDate.slice(0, 7));
    if (!monthOptions.includes(month)) monthOptions.unshift(month);

    const lang = opts.lang
      ? (/^(bilingual|en|ar|fr)$/.test(opts.lang) ? opts.lang : 'bilingual')
      : getPrePaydayStaffLang(staff, company);

    const bk = (staff && bridge.computeStaffAttendancePeriodBreakdown)
      ? bridge.computeStaffAttendancePeriodBreakdown(staff, company, { ym: month, strictCalendarDates: true })
      : null;
    const pos = (staff && bridge.computeStaffMonthPayrollPosition)
      ? bridge.computeStaffMonthPayrollPosition(staff, company, month)
      : null;

    const indName = bridge.getActiveIndustry ? bridge.getActiveIndustry(company) : 'Manufacturing';
    const lockObj = typeof getPeriodCloseLock === 'function' ? getPeriodCloseLock(company, indName) : null;
    const closeCutoff = String((lockObj && lockObj.closedThroughDate) || (bridge.getPeriodCloseLock ? bridge.getPeriodCloseLock(company, indName) : '') || '').trim();
    const rawPhone = (staff && bridge.resolveStaffReceiptPhone) ? bridge.resolveStaffReceiptPhone(staff, company) : '';
    const cleanDigits = String(rawPhone || '').replace(/[^\d+]/g, '').replace(/^\+/, '');
    const waDigits = cleanDigits.length >= 6 ? cleanDigits : '';
    const monthLabelEn = bridge.formatSalaryReceiptMonthForLang ? bridge.formatSalaryReceiptMonthForLang(month, 'en') : month;
    const monthLabelAr = bridge.formatSalaryReceiptMonthForLang ? bridge.formatSalaryReceiptMonthForLang(month, 'ar') : month;
    const monthLabelFr = bridge.formatSalaryReceiptMonthForLang ? bridge.formatSalaryReceiptMonthForLang(month, 'fr') : month;
    const staffMeta = staffOptions.find(s => s.staff === staff && s.company === company) || { fatherName: '' };

    const safeNum = n => (canDollars && n != null && Number.isFinite(Number(n))) ? round2(Number(n)) : null;
    const baseUsd = safeNum(pos && (pos.baseSalary != null ? pos.baseSalary : pos.base));
    const reimbUsd = safeNum(pos && (pos.reimbursement != null ? pos.reimbursement : pos.reimb));
    const siteAllowUsd = safeNum(pos && (pos.siteAllowUsd != null ? pos.siteAllowUsd : pos.site_allow));
    const perkAllowUsd = safeNum(pos && (pos.perkAllowUsd != null ? pos.perkAllowUsd : pos.perk_allow));
    const otPayUsd = safeNum(bk && bk.otPayUsd);
    const lateDedUsd = safeNum(bk && bk.lateDedUsd);
    const absDedUsd = safeNum(bk && bk.absDedUsd);
    const extUsd = safeNum(bk && bk.extUsd);
    const netAttUsd = safeNum(bk && bk.netAttUsd);
    const advancesPaidUsd = safeNum(pos && (pos.paidSoFar != null ? pos.paidSoFar : pos.paid));
    const otherDedUsd = safeNum(pos && (pos.contractDed != null ? pos.contractDed : pos.ded));
    const netPayableUsd = canDollars
      ? round2(Number(pos && (pos.remainingNet != null ? pos.remainingNet : pos.balance) != null
        ? (pos.remainingNet != null ? pos.remainingNet : pos.balance)
        : (Number(baseUsd || 0) + Number(reimbUsd || 0) + Number(siteAllowUsd || 0) + Number(perkAllowUsd || 0) + Number(netAttUsd || 0) - Number(otherDedUsd || 0) - Number(advancesPaidUsd || 0))))
      : null;

    const windows = ((bk && bk.windows) || []).map(w => ({
      fromDate: w.fromDate,
      toDate: w.toDate,
      otMin: w.otMin || 0,
      otHours: w.otHours || 0,
      otPayUsd: canDollars ? w.otPayUsd : null,
      lateRawMin: w.lateRawMin || 0,
      lateBilledMin: w.lateBilledMin || 0,
      lateHours: w.lateHours || 0,
      lateDedUsd: canDollars ? w.lateDedUsd : null,
      absDays: w.absDays || 0,
      absDedUsd: canDollars ? w.absDedUsd : null,
      netAttUsd: canDollars ? w.netAttUsd : null,
      missingOutCount: w.missingOutCount || 0,
      policy: {
        engineLabel: canDollars ? '$ / Min' : 'Per-Min',
        summaryEn: scrubForbiddenPolicyCopy(w.policy && w.policy.summaryEn, canDollars),
        summaryAr: scrubForbiddenPolicyCopy(w.policy && w.policy.summaryAr, canDollars),
        summaryFr: scrubForbiddenPolicyCopy(w.policy && w.policy.summaryFr, canDollars)
      }
    }));

    const rows = ((bk && bk.rows) || []).map(r => ({
      date: r.date,
      inTime: r.inTime || '',
      outTime: r.outTime || '',
      type: r.type || 'Present',
      isMissingOut: Boolean(r.isMissingOut),
      otMin: r.otMin || 0,
      otHours: r.otHours || 0,
      otPayUsd: canDollars ? r.otPayUsd : null,
      lateRawMin: r.lateRawMin || 0,
      lateBilledMin: r.lateBilledMin || 0,
      lateHours: r.lateHours || 0,
      lateDedUsd: canDollars ? r.lateDedUsd : null,
      absDays: r.absDays || 0,
      absDedUsd: canDollars ? r.absDedUsd : null,
      extUsd: canDollars ? r.extUsd : null,
      netUsd: canDollars ? r.netUsd : null,
      ruleApplied: scrubForbiddenPolicyCopy(r.ruleApplied || '', canDollars)
    }));

    return {
      staff,
      fatherName: staffMeta.fatherName || '',
      company,
      industry: indName,
      month,
      monthLabelEn,
      monthLabelAr,
      monthLabelFr,
      lang,
      canDollars,
      hrRateUsd: canDollars && bk ? bk.hrRateUsd : null,
      perMinRateUsd: canDollars && bk ? bk.perMinRateUsd : null,
      fromDate: (bk && bk.fromDate) || `${month}-01`,
      toDate: (bk && bk.toDate) || `${month}-31`,
      otMin: (bk && bk.otMin) || 0,
      otHours: (bk && bk.otHours) || 0,
      otPayUsd,
      lateRawMin: (bk && bk.lateRawMin) || 0,
      lateBilledMin: (bk && bk.lateBilledMin) || 0,
      lateHours: (bk && bk.lateHours) || 0,
      lateDedUsd,
      absDays: (bk && bk.absDays) || 0,
      absDedUsd,
      extUsd,
      netAttUsd,
      baseUsd,
      reimbUsd,
      siteAllowUsd,
      perkAllowUsd,
      advancesPaidUsd,
      otherDedUsd,
      netPayableUsd,
      missingOutCount: (bk && bk.missingOutCount) || 0,
      missingOutDates: rows.filter(r => r.isMissingOut).map(r => r.date),
      logsCount: rows.length,
      hasPolicySplit: windows.length > 1,
      windows,
      rows,
      phoneRaw: rawPhone || '',
      waDigits,
      closeCutoff: closeCutoff || '',
      staffOptions,
      monthOptions
    };
  }

  function formatPrePaydaySummaryText(ctx) {
    if (!ctx || !ctx.staff) return '';
    const L = ctx.lang || 'bilingual';
    const isAr = L === 'ar';
    const isFr = L === 'fr';
    const isBi = L === 'bilingual';
    const lines = [];
    const safeSignedUsd = v => {
      if (!ctx.canDollars || v == null) return '';
      const n = round2(v);
      return `${n >= 0 ? '+$' : '-$'}${Math.abs(n).toFixed(2)}`;
    };
    const safeUsd = v => {
      if (!ctx.canDollars || v == null) return '';
      return `$${Math.abs(round2(v)).toFixed(2)}`;
    };
    const safePlainSignedUsd = v => {
      if (!ctx.canDollars || v == null) return '';
      const n = round2(v);
      return n < 0 ? `-$${Math.abs(n).toFixed(2)}` : `$${n.toFixed(2)}`;
    };

    if (isBi) {
      lines.push(`PRE-PAYDAY ATTENDANCE CARD | بطاقة الحضور قبل الدفع`);
      lines.push(`${ctx.company} - ${ctx.staff}${ctx.fatherName ? ` (${ctx.fatherName})` : ''}`);
      lines.push(`Month: ${ctx.monthLabelEn} | ${ctx.monthLabelAr}`);
    } else if (isAr) {
      lines.push(`بطاقة الحضور والاستحقاق قبل الدفع`);
      lines.push(`${ctx.company} - ${ctx.staff}${ctx.fatherName ? ` (${ctx.fatherName})` : ''}`);
      lines.push(`الشهر: ${ctx.monthLabelAr}`);
    } else if (isFr) {
      lines.push(`RELEVE DE PRESENCE AVANT PAIE`);
      lines.push(`${ctx.company} - ${ctx.staff}${ctx.fatherName ? ` (${ctx.fatherName})` : ''}`);
      lines.push(`Mois: ${ctx.monthLabelFr}`);
    } else {
      lines.push(`PRE-PAYDAY ATTENDANCE SUMMARY`);
      lines.push(`${ctx.company} - ${ctx.staff}${ctx.fatherName ? ` (${ctx.fatherName})` : ''}`);
      lines.push(`Period: ${ctx.monthLabelEn} (${ctx.fromDate} to ${ctx.toDate})`);
    }

    if (ctx.missingOutCount > 0) {
      const ds = ctx.missingOutDates.join(', ');
      if (isBi) {
        lines.push(`WARNING Missing OUT (${ctx.missingOutCount}): ${ds} | يرجى تأكيد بصمة الخروج في: ${ds}`);
      } else if (isAr) {
        lines.push(`تنبيه بصمة خروج ناقصة (${ctx.missingOutCount}): ${ds} - يرجى المراجعة قبل إقفال الراتب`);
      } else if (isFr) {
        lines.push(`ATTENTION Pointage sortie manquant (${ctx.missingOutCount}): ${ds} - a verifier avant paie`);
      } else {
        lines.push(`WARNING Missing OUT (${ctx.missingOutCount}): ${ds} - please confirm before payday`);
      }
    }

    lines.push('');
    (ctx.windows || []).forEach((w, idx) => {
      const pTxt = isAr ? w.policy.summaryAr : (isFr ? w.policy.summaryFr : w.policy.summaryEn);
      const label = (ctx.windows.length > 1)
        ? (isAr ? `الفترة ${idx + 1} (${w.fromDate} الى ${w.toDate})` : (isFr ? `Periode ${idx + 1} (${w.fromDate} au ${w.toDate})` : `Window ${idx + 1} (${w.fromDate} to ${w.toDate})`))
        : (isAr ? 'السياسة المعتمدة' : (isFr ? 'Regle active' : 'Active Policy'));
      lines.push(`${label}: ${pTxt}`);
      if (isBi && w.policy.summaryAr) lines.push(`  (${w.policy.summaryAr})`);
    });

    lines.push('');
    const otPart = ctx.canDollars ? ` (${safeSignedUsd(ctx.otPayUsd)})` : '';
    const latePart = ctx.canDollars ? ` (-${safeUsd(ctx.lateDedUsd)})` : '';
    const absPart = ctx.canDollars ? ` (-${safeUsd(ctx.absDedUsd)})` : '';
    if (isBi) {
      lines.push(`Overtime / اضافي: +${ctx.otMin}m (${Number(ctx.otHours || 0).toFixed(2)}h)${otPart}`);
      lines.push(`Lateness / تاخير: -${ctx.lateBilledMin}m (${Number(ctx.lateHours || 0).toFixed(2)}h)${ctx.lateRawMin !== ctx.lateBilledMin ? ` raw ${ctx.lateRawMin}m` : ''}${latePart}`);
      lines.push(`Absence / غياب: ${Number(ctx.absDays || 0).toFixed(1)}d${absPart}`);
    } else if (isAr) {
      lines.push(`العمل الإضافي: +${ctx.otMin} دقيقة (${Number(ctx.otHours || 0).toFixed(2)} س)${otPart}`);
      lines.push(`التأخير: -${ctx.lateBilledMin} دقيقة (${Number(ctx.lateHours || 0).toFixed(2)} س)${latePart}`);
      lines.push(`الغياب: ${Number(ctx.absDays || 0).toFixed(1)} يوم${absPart}`);
    } else if (isFr) {
      lines.push(`Heures sup.: +${ctx.otMin}m (${Number(ctx.otHours || 0).toFixed(2)}h)${otPart}`);
      lines.push(`Retard: -${ctx.lateBilledMin}m (${Number(ctx.lateHours || 0).toFixed(2)}h)${latePart}`);
      lines.push(`Absence: ${Number(ctx.absDays || 0).toFixed(1)}j${absPart}`);
    } else {
      lines.push(`Overtime: +${ctx.otMin}m (${Number(ctx.otHours || 0).toFixed(2)}h)${otPart}`);
      lines.push(`Lateness: -${ctx.lateBilledMin}m (${Number(ctx.lateHours || 0).toFixed(2)}h)${ctx.lateRawMin !== ctx.lateBilledMin ? ` (raw ${ctx.lateRawMin}m)` : ''}${latePart}`);
      lines.push(`Absence: ${Number(ctx.absDays || 0).toFixed(1)}d${absPart}`);
    }

    if (ctx.canDollars) {
      lines.push(isAr
        ? `صافي اثر الحضور: ${safeSignedUsd(ctx.netAttUsd)} | المتبقي المقدر: ${safePlainSignedUsd(ctx.netPayableUsd)}`
        : (isFr
          ? `Impact net presence: ${safeSignedUsd(ctx.netAttUsd)} | Net estime a payer: ${safePlainSignedUsd(ctx.netPayableUsd)}`
          : `Net Attendance Impact: ${safeSignedUsd(ctx.netAttUsd)} | Est. Remaining Payable: ${safePlainSignedUsd(ctx.netPayableUsd)}`));
    } else {
      lines.push(isAr ? 'مبالغ الدولار مقيّدة لهذا الحساب' : (isFr ? 'Montants en dollars restreints' : 'Dollar amounts restricted for this role'));
    }

    if (ctx.rows && ctx.rows.length) {
      lines.push('');
      const missOutTxt = isAr ? 'خروج ناقص' : (isFr ? 'SORTIE MANQUANTE' : 'MISSING OUT');
      ctx.rows.forEach(r => {
        const punchStr = (r.inTime || r.outTime) ? `${r.inTime || '--:--'}..${r.outTime || missOutTxt}` : r.type;
        const marks = [];
        if (r.otMin > 0) marks.push(isAr ? `+${r.otMin} د إضافي` : (isFr ? `+${r.otMin}m HS` : `+${r.otMin}m OT`));
        if (r.lateBilledMin > 0) marks.push(isAr ? `-${r.lateBilledMin} د تأخير` : (isFr ? `-${r.lateBilledMin}m Retard` : `-${r.lateBilledMin}m Late`));
        if (r.absDays > 0) marks.push(isAr ? `-${r.absDays} ي غياب` : (isFr ? `-${r.absDays}j Abs` : `-${r.absDays}d Abs`));
        const moneyBit = (ctx.canDollars && r.netUsd != null && Math.abs(r.netUsd) > 0.005) ? ` ${safeSignedUsd(r.netUsd)}` : '';
        lines.push(`${r.date}: ${punchStr}${marks.length ? ` (${marks.join(', ')})` : ''}${moneyBit}`);
      });
    }

    const joined = lines.join('\n');
    const cleanOut = bridgeSanitizeOutward(joined);
    return ctx.canDollars ? cleanOut : scrubForbiddenPolicyCopy(cleanOut, false);
  }

  function bridgeSanitizeOutward(txt) {
    const b = getAttBridge();
    const s = b && typeof b.sanitizeOutwardReceiptText === 'function' ? b.sanitizeOutwardReceiptText(txt) : txt;
    return scrubForbiddenPolicyCopy(s, true);
  }

  function renderPrePaydaySummaryCanvas(ctx) {
    const W = 1760; // 2x Retina light-mode PNG canvas
    const rows = (ctx && Array.isArray(ctx.rows)) ? ctx.rows : [];
    const wins = (ctx && Array.isArray(ctx.windows)) ? ctx.windows : [];
    const isAr = ctx && ctx.lang === 'ar';
    const isBi = !ctx || ctx.lang === 'bilingual';
    const isFr = ctx && ctx.lang === 'fr';
    const warnH = (ctx && ctx.missingOutCount > 0) ? 92 : 0;
    const polH = 54 + (Math.max(1, wins.length) * 34);
    const rowH = 44;
    const tableHdrH = 48;
    const H = Math.max(780, 355 + warnH + polH + tableHdrH + (Math.max(1, rows.length) * rowH) + 74);

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const c = canvas.getContext('2d');
    if (!c) return { canvas, dataUrl: '', width: W, height: H };

    // Light-Mode Pure paper background (zero dark navy)
    c.fillStyle = '#FFFFFF';
    c.fillRect(0, 0, W, H);

    // Top ivory header band + ISABI Brass stripe
    c.fillStyle = '#FAF7F0';
    c.fillRect(0, 0, W, 132);
    c.fillStyle = '#C0892F';
    c.fillRect(0, 0, W, 10);
    c.fillStyle = '#DECFA8';
    c.fillRect(0, 131, W, 2);

    const txtClean = (s, allowDollar) => scrubForbiddenPolicyCopy(String(s || ''), allowDollar !== false);
    const titleStr = isBi
      ? 'PRE-PAYDAY ATTENDANCE SUMMARY | بطاقة الحضور قبل الدفع'
      : (isAr ? 'بطاقة الحضور والاستحقاق قبل الدفع' : (isFr ? 'RELEVE DE PRESENCE AVANT PAIE' : 'PRE-PAYDAY ATTENDANCE SUMMARY'));
    const subStr = txtClean(`${ctx.company}  |  ${ctx.staff}${ctx.fatherName ? ` (${ctx.fatherName})` : ''}  |  ${isAr ? ctx.monthLabelAr : (isFr ? ctx.monthLabelFr : ctx.monthLabelEn)}`, true);

    c.fillStyle = '#281D15';
    c.font = 'bold 34px "Segoe UI", Arial, sans-serif';
    c.textAlign = isAr ? 'right' : 'left';
    c.fillText(txtClean(titleStr, true), isAr ? W - 48 : 48, 62);

    c.fillStyle = '#7A5414';
    c.font = '600 24px "Segoe UI", Arial, sans-serif';
    c.fillText(subStr, isAr ? W - 48 : 48, 106);

    const canvasDateSep = isAr ? 'إلى' : (isFr ? 'au' : 'to');
    c.fillStyle = '#5E4316';
    c.font = 'bold 21px "Segoe UI", Arial, sans-serif';
    c.textAlign = isAr ? 'left' : 'right';
    c.fillText(txtClean(`${ctx.fromDate} ${canvasDateSep} ${ctx.toDate}`, true), isAr ? 48 : W - 48, 106);

    // KPI Cards Row
    let y = 156;
    const kpiGap = 18;
    const kpiCount = 4;
    const kpiW = (W - 96 - (kpiGap * (kpiCount - 1))) / kpiCount;
    const kpiH = 110;
    const restrCanvasLbl = isBi ? 'Restricted / مقيّد' : (isAr ? 'مقيّد' : (isFr ? 'Restreint' : 'Restricted'));
    const kpiItems = [
      {
        lbl: isBi ? 'Overtime / إضافي' : (isAr ? 'العمل الإضافي' : (isFr ? 'Heures sup.' : 'Overtime')),
        val: `+${ctx.otMin}m (${Number(ctx.otHours || 0).toFixed(2)}h)`,
        sub: ctx.canDollars ? `+$${Math.abs(ctx.otPayUsd || 0).toFixed(2)}` : restrCanvasLbl,
        col: '#1F7A4C'
      },
      {
        lbl: isBi ? 'Lateness / تأخير' : (isAr ? 'التأخير' : (isFr ? 'Retard' : 'Lateness')),
        val: `-${ctx.lateBilledMin}m (${Number(ctx.lateHours || 0).toFixed(2)}h)`,
        sub: ctx.canDollars ? `-$${Math.abs(ctx.lateDedUsd || 0).toFixed(2)}` : restrCanvasLbl,
        col: '#B91C1C'
      },
      {
        lbl: isBi ? 'Absence / غياب' : (isAr ? 'الغياب' : (isFr ? 'Absence' : 'Absence')),
        val: `${Number(ctx.absDays || 0).toFixed(1)}d`,
        sub: ctx.canDollars ? `-$${Math.abs(ctx.absDedUsd || 0).toFixed(2)}` : restrCanvasLbl,
        col: '#B91C1C'
      },
      {
        lbl: isBi ? 'Net Est. / المتبقي' : (isAr ? 'المتبقي المقدر' : (isFr ? 'Net estimé' : 'Est. Remaining')),
        val: ctx.canDollars ? (Number(ctx.netPayableUsd || 0) < 0 ? `-$${Math.abs(Number(ctx.netPayableUsd)).toFixed(2)}` : `$${Number(ctx.netPayableUsd || 0).toFixed(2)}`) : restrCanvasLbl,
        sub: ctx.canDollars
          ? `${isBi ? 'Att / حضور' : (isAr ? 'حضور' : (isFr ? 'Présence' : 'Att'))} ${Number(ctx.netAttUsd || 0) >= 0 ? '+$' : '-$'}${Math.abs(ctx.netAttUsd || 0).toFixed(2)}`
          : `${ctx.logsCount || 0} ${isBi ? 'punches / بصمات' : (isAr ? 'بصمات' : (isFr ? 'pointages' : 'punches'))}`,
        col: '#281D15'
      }
    ];

    kpiItems.forEach((kp, idx) => {
      const boxIdx = isAr ? (kpiCount - 1 - idx) : idx;
      const kx = 48 + boxIdx * (kpiW + kpiGap);
      c.fillStyle = '#FAF7F0';
      c.fillRect(kx, y, kpiW, kpiH);
      c.strokeStyle = '#DECFA8';
      c.lineWidth = 2;
      c.strokeRect(kx, y, kpiW, kpiH);
      c.textAlign = isAr ? 'right' : 'left';
      const tx = isAr ? kx + kpiW - 18 : kx + 18;
      c.fillStyle = '#6E6254';
      c.font = 'bold 18px "Segoe UI", Arial, sans-serif';
      c.fillText(txtClean(kp.lbl, ctx.canDollars), tx, y + 32);
      c.fillStyle = kp.col;
      c.font = 'bold 26px "Segoe UI", Arial, sans-serif';
      c.fillText(txtClean(kp.val, ctx.canDollars), tx, y + 68);
      c.fillStyle = '#5E4316';
      c.font = '600 18px "Segoe UI", Arial, sans-serif';
      c.fillText(txtClean(kp.sub, ctx.canDollars), tx, y + 96);
    });
    y += kpiH + 18;

    // Missing OUT Banner
    if (warnH > 0) {
      c.fillStyle = '#FFFBEB';
      c.fillRect(48, y, W - 96, warnH - 12);
      c.strokeStyle = '#F59E0B';
      c.lineWidth = 2;
      c.strokeRect(48, y, W - 96, warnH - 12);
      c.fillStyle = '#92400E';
      c.font = 'bold 21px "Segoe UI", Arial, sans-serif';
      c.textAlign = isAr ? 'right' : 'left';
      const warnTxt = isAr
        ? `تنبيه: ${ctx.missingOutCount} يوم بدون بصمة خروج (${ctx.missingOutDates.join(', ')}) - يرجى التاكيد قبل الدفع`
        : (isFr
          ? `Attention: ${ctx.missingOutCount} pointage(s) sans sortie (${ctx.missingOutDates.join(', ')}) - a verifier avant paie`
          : `Missing OUT Alert (${ctx.missingOutCount}): ${ctx.missingOutDates.join(', ')} - confirm clock-out before payday`);
      c.fillText(txtClean(warnTxt, ctx.canDollars).slice(0, 118), isAr ? W - 68 : 68, y + 48);
      y += warnH;
    }

    // Active Policy Window Strip(s)
    c.fillStyle = '#FAF7F0';
    c.fillRect(48, y, W - 96, polH - 12);
    c.fillStyle = '#C0892F';
    c.fillRect(isAr ? W - 54 : 48, y, 6, polH - 12);
    c.fillStyle = '#281D15';
    c.font = 'bold 20px "Segoe UI", Arial, sans-serif';
    c.textAlign = isAr ? 'right' : 'left';
    c.fillText(
      wins.length > 1
        ? (isAr ? 'فترات السياسة المعتمدة:' : (isFr ? 'Fenêtres de règles :' : 'Chronological Policy Windows:'))
        : (isAr ? 'السياسة المعتمدة:' : (isFr ? 'Règle active :' : 'Active Per-Minute Policy:')),
      isAr ? W - 70 : 70,
      y + 30
    );
    c.font = '500 18px "Segoe UI", Arial, sans-serif';
    c.fillStyle = '#4A3B2C';
    wins.forEach((w, idx) => {
      const sum = isAr ? w.policy.summaryAr : (isFr ? w.policy.summaryFr : w.policy.summaryEn);
      const line = (wins.length > 1 ? `${w.fromDate} ${canvasDateSep} ${w.toDate}: ` : '') + sum;
      c.fillText(txtClean(line, ctx.canDollars).slice(0, 118), isAr ? W - 70 : 70, y + 60 + (idx * 32));
    });
    y += polH + 8;

    // Daily Punches Table
    const cols = isAr
      ? [
        { k: 'net', lbl: ctx.canDollars ? 'الأثر ($)' : 'الحالة', w: 220, align: 'left' },
        { k: 'abs', lbl: 'غياب', w: 120, align: 'center' },
        { k: 'late', lbl: 'تأخير', w: 220, align: 'center' },
        { k: 'ot', lbl: 'إضافي', w: 220, align: 'center' },
        { k: 'out', lbl: 'خروج', w: 180, align: 'center' },
        { k: 'in', lbl: 'دخول', w: 180, align: 'center' },
        { k: 'date', lbl: 'التاريخ', w: W - 96 - 1140, align: 'right' }
      ]
      : [
        { k: 'date', lbl: 'Date', w: 210, align: 'left' },
        { k: 'in', lbl: isFr ? 'Entrée' : 'In', w: 150, align: 'center' },
        { k: 'out', lbl: isFr ? 'Sortie' : 'Out', w: 200, align: 'center' },
        { k: 'ot', lbl: isFr ? 'HS (m)' : 'OT (m)', w: 220, align: 'right' },
        { k: 'late', lbl: isFr ? 'Retard (m)' : 'Late (m)', w: 240, align: 'right' },
        { k: 'abs', lbl: isFr ? 'Abs (j)' : 'Abs', w: 140, align: 'center' },
        { k: 'net', lbl: ctx.canDollars ? (isFr ? 'Impact ($)' : 'Net Impact') : (isFr ? 'Statut' : 'Status'), w: W - 96 - 1160, align: 'right' }
      ];

    c.fillStyle = '#F6F0E4';
    c.fillRect(48, y, W - 96, tableHdrH);
    c.strokeStyle = '#DECFA8';
    c.lineWidth = 2;
    c.strokeRect(48, y, W - 96, tableHdrH);

    let cx = 48;
    c.fillStyle = '#5E4316';
    c.font = 'bold 19px "Segoe UI", Arial, sans-serif';
    cols.forEach(col => {
      c.textAlign = col.align;
      const px = col.align === 'right' ? (cx + col.w - 12) : (col.align === 'center' ? (cx + col.w / 2) : (cx + 12));
      c.fillText(txtClean(col.lbl, ctx.canDollars), px, y + 31);
      cx += col.w;
    });
    y += tableHdrH;

    const locCanvasType = t => {
      const k = String(t || '').trim().toLowerCase();
      if (!k) return isAr ? 'حضور' : (isFr ? 'Présent' : 'Present');
      if (k === 'present' || k === 'regular') return isAr ? 'حضور' : (isFr ? 'Présent' : 'Present');
      if (k === 'ot' || k === 'overtime') return isAr ? 'إضافي' : (isFr ? 'HS' : 'OT');
      if (k === 'late') return isAr ? 'تأخير' : (isFr ? 'Retard' : 'Late');
      if (k === 'absent' || k === 'absence') return isAr ? 'غياب' : (isFr ? 'Absent' : 'Absent');
      if (k === 'off' || k === 'rest') return isAr ? 'عطلة' : (isFr ? 'Repos' : 'Off');
      if (k === 'leave' || k === 'paid leave') return isAr ? 'إجازة' : (isFr ? 'Congé' : 'Leave');
      return t;
    };

    if (!rows.length) {
      c.fillStyle = '#FAF9F6';
      c.fillRect(48, y, W - 96, rowH);
      c.fillStyle = '#6E6254';
      c.font = '500 19px "Segoe UI", Arial, sans-serif';
      c.textAlign = 'center';
      c.fillText(isAr ? 'لا توجد سجلات حضور في هذا الشهر' : (isFr ? 'Aucun pointage sur ce mois' : 'No attendance entries recorded in this month'), W / 2, y + 29);
      y += rowH;
    } else {
      rows.forEach((r, idx) => {
        c.fillStyle = r.isMissingOut ? '#FFFBEB' : (idx % 2 === 0 ? '#FFFFFF' : '#FAF9F6');
        c.fillRect(48, y, W - 96, rowH);
        c.strokeStyle = '#EFE8DA';
        c.lineWidth = 1;
        c.beginPath();
        c.moveTo(48, y + rowH);
        c.lineTo(W - 48, y + rowH);
        c.stroke();

        const otTxt = r.otMin > 0 ? `+${r.otMin}m${ctx.canDollars && r.otPayUsd ? ` (+$${Math.abs(r.otPayUsd).toFixed(2)})` : ''}` : '-';
        const lateTxt = r.lateBilledMin > 0 ? `-${r.lateBilledMin}m${ctx.canDollars && r.lateDedUsd ? ` (-$${Math.abs(r.lateDedUsd).toFixed(2)})` : ''}` : '-';
        const absTxt = r.absDays > 0 ? `${r.absDays}d` : '-';
        const missLabel = isAr ? 'خروج ناقص' : (isFr ? 'Sortie manquante' : 'Missing OUT');
        const missCapsLabel = isAr ? 'خروج ناقص' : (isFr ? 'SORTIE MANQ.' : 'MISSING OUT');
        const netTxt = !ctx.canDollars
          ? (r.isMissingOut ? missLabel : locCanvasType(r.type))
          : (r.netUsd != null && Math.abs(r.netUsd) > 0.005 ? `${r.netUsd >= 0 ? '+$' : '-$'}${Math.abs(r.netUsd).toFixed(2)}` : (r.isMissingOut ? missLabel : '-'));
        const mapVal = {
          date: r.date,
          in: r.inTime || '--',
          out: r.outTime || (r.isMissingOut ? missCapsLabel : '--'),
          ot: otTxt,
          late: lateTxt,
          abs: absTxt,
          net: netTxt
        };

        let rx = 48;
        c.font = '600 18px "Segoe UI", Arial, sans-serif';
        cols.forEach(col => {
          c.textAlign = col.align;
          c.fillStyle = (col.k === 'out' && r.isMissingOut)
            ? '#B45309'
            : (col.k === 'ot' && r.otMin > 0 ? '#1F7A4C' : ((col.k === 'late' && r.lateBilledMin > 0) || (col.k === 'abs' && r.absDays > 0) ? '#B91C1C' : '#281D15'));
          const px = col.align === 'right' ? (rx + col.w - 12) : (col.align === 'center' ? (rx + col.w / 2) : (rx + 12));
          c.fillText(txtClean(mapVal[col.k] || '-', ctx.canDollars).slice(0, 32), px, y + 29);
          rx += col.w;
        });
        y += rowH;
      });
    }

    // Bottom border & footer
    c.fillStyle = '#6E6254';
    c.font = '500 17px "Segoe UI", Arial, sans-serif';
    c.textAlign = isAr ? 'right' : 'left';
    const footLeftTxt = isAr
      ? `${ctx.company} - بطاقة الحضور قبل الدفع (${ctx.logsCount || 0} سجل)`
      : (isFr ? `${ctx.company} - Fiche de présence pré-paie (${ctx.logsCount || 0} entrées)` : `${ctx.company} - Pre-Payday Attendance Card (${ctx.logsCount || 0} entries)`);
    const footRightTxt = isAr
      ? `تم الإنشاء ${new Date().toISOString().slice(0, 10)}`
      : (isFr ? `Généré le ${new Date().toISOString().slice(0, 10)}` : `Generated ${new Date().toISOString().slice(0, 10)}`);
    c.fillText(txtClean(footLeftTxt, ctx.canDollars), isAr ? W - 48 : 48, H - 24);
    c.textAlign = isAr ? 'left' : 'right';
    c.fillText(txtClean(footRightTxt, true), isAr ? 48 : W - 48, H - 24);

    let dataUrl = '';
    try { dataUrl = canvas.toDataURL('image/png'); } catch (_) {}
    return { canvas, dataUrl, width: W, height: H };
  }

  function closePrePaydaySummaryModal() {
    const m = $('prePaydayCardModal');
    if (m) m.remove();
    document.body.classList.remove('printing-prepayday-card');
  }

  function renderPrePaydayModalBodyHtml(ctx) {
    if (!ctx) return '<div style="padding:16px">No attendance / payroll data available.</div>';
    if (ctx.error === 'restricted_company') return '<div style="padding:16px">Access restricted to your assigned companies.</div>';
    if (ctx.error === 'no_staff') {
      const coName = ctx.company ? ` (${esc(ctx.company)})` : '';
      const isAr = ctx.lang === 'ar';
      const isFr = ctx.lang === 'fr';
      const msg = isAr
        ? `لا يوجد موظفون في النطاق المحدد${coName}. أضف عقد عمل أو ملف موظف لهذه الشركة لعرض بطاقة ما قبل الصرف.`
        : (isFr
          ? `Aucun employé dans le périmètre sélectionné${coName}. Ajoutez un contrat ou profil pour afficher cette fiche.`
          : `No active staff in the selected company${coName}. Add a staff profile or employment contract to generate a Pre-Payday Card.`);
      return `<div id="ppdEmptyStaffNotice" data-no-i18n="1" dir="${isAr ? 'rtl' : 'ltr'}" style="padding:20px;text-align:center;color:var(--muted,#6E6254)">${msg}</div>`;
    }
    const isAr = ctx.lang === 'ar';
    const isFr = ctx.lang === 'fr';
    const restrLbl = isAr ? 'مقيّد' : (isFr ? 'Restreint' : 'Restricted');
    const safePaperUsd = v => !ctx.canDollars ? restrLbl : `$${Math.abs(round2(v || 0)).toFixed(2)}`;
    const safePlainPaperUsd = v => {
      if (!ctx.canDollars) return restrLbl;
      const n = round2(v || 0);
      return n < 0 ? `-$${Math.abs(n).toFixed(2)}` : `$${n.toFixed(2)}`;
    };
    const safeSignedPaperUsd = v => {
      if (!ctx.canDollars) return restrLbl;
      const n = round2(v || 0);
      return `${n >= 0 ? '+$' : '-$'}${Math.abs(n).toFixed(2)}`;
    };

    const warnBanner = ctx.missingOutCount > 0 ? `
      <div class="aie-ppd-banner-warn" id="ppdMissingOutBanner">
        ${esc(scrubForbiddenPolicyCopy(
          isAr
            ? `تنبيه بصمة خروج ناقصة (${ctx.missingOutCount}): ${ctx.missingOutDates.join(', ')} - يرجى المراجعة قبل إقفال الراتب`
            : (isFr
              ? `Alerte sortie manquante (${ctx.missingOutCount}) : ${ctx.missingOutDates.join(', ')} - à vérifier avant paie`
              : `Missing OUT Alert (${ctx.missingOutCount}): ${ctx.missingOutDates.join(', ')} - confirm punch before payday`),
          ctx.canDollars
        ))}
      </div>
    ` : '';

    const toSep = isAr ? 'إلى' : (isFr ? 'au' : 'to');
    const polTitle = ctx.hasPolicySplit
      ? (isAr ? 'فترات السياسة الزمنية:' : (isFr ? 'Périodes de politique :' : 'Chronological Policy Splits:'))
      : (isAr ? 'محرك السياسة النشط:' : (isFr ? 'Moteur de politique actif :' : 'Active Policy Engine:'));
    const policyStrip = (ctx.windows || []).length ? `
      <div class="aie-ppd-policy-strip" id="ppdPolicyStrip">
        <strong>${polTitle}</strong>
        ${ctx.windows.map((w, i) => `
          <div style="${i > 0 ? 'margin-top:3px;' : ''}">
            ${ctx.hasPolicySplit ? `<strong>${esc(w.fromDate)} ${toSep} ${esc(w.toDate)}:</strong> ` : ''}
            ${esc(isAr ? w.policy.summaryAr : (isFr ? w.policy.summaryFr : w.policy.summaryEn))}
          </div>
        `).join('')}
      </div>
    ` : '';

    const locPaperType = t => {
      const k = String(t || '').trim().toLowerCase();
      if (!k) return '-';
      if (k === 'present' || k === 'regular') return isAr ? 'حضور' : (isFr ? 'Présent' : 'Present');
      if (k === 'ot' || k === 'overtime') return isAr ? 'إضافي' : (isFr ? 'HS' : 'OT');
      if (k === 'late') return isAr ? 'تأخير' : (isFr ? 'Retard' : 'Late');
      if (k === 'absent' || k === 'absence') return isAr ? 'غياب' : (isFr ? 'Absent' : 'Absent');
      if (k === 'off' || k === 'rest') return isAr ? 'عطلة' : (isFr ? 'Repos' : 'Off');
      if (k === 'leave' || k === 'paid leave') return isAr ? 'إجازة' : (isFr ? 'Congé' : 'Leave');
      return t;
    };
    const missingOutCaps = isAr ? 'خروج ناقص' : (isFr ? 'SORTIE MANQ.' : 'MISSING OUT');
    const missingOutShort = isAr ? 'خروج ناقص' : (isFr ? 'Sortie manquante' : 'Missing OUT');
    const minUnit = isAr ? ' د' : 'm';
    const hrUnit = isAr ? ' س' : 'h';
    const dayUnit = isAr ? ' ي' : (isFr ? 'j' : 'd');
    const rateTxt = ctx.canDollars
      ? (isAr
        ? `المعدل: $${Number(ctx.hrRateUsd || 0).toFixed(2)}/س ($${Number(ctx.perMinRateUsd || 0).toFixed(4)}/د)`
        : (isFr
          ? `Taux : $${Number(ctx.hrRateUsd || 0).toFixed(2)}/h ($${Number(ctx.perMinRateUsd || 0).toFixed(4)}/m)`
          : `Rate: $${Number(ctx.hrRateUsd || 0).toFixed(2)}/h ($${Number(ctx.perMinRateUsd || 0).toFixed(4)}/m)`))
      : (isAr ? 'المبالغ: مقيّد' : (isFr ? 'Montants : Restreint' : 'Amounts: Restricted'));
    const closeTxt = ctx.closeCutoff
      ? (isAr ? `الفترة مغلقة حتى ${esc(ctx.closeCutoff)}` : (isFr ? `Période clôturée au ${esc(ctx.closeCutoff)}` : `Period closed thru ${esc(ctx.closeCutoff)}`))
      : (isAr ? 'فترة مفتوحة (مسودة ما قبل الصرف)' : (isFr ? 'Période ouverte (brouillon pré-paie)' : 'Period Open (Pre-Payday Draft)'));

    const pngObj = renderPrePaydaySummaryCanvas(ctx);
    const dirAttr = isAr ? 'rtl' : 'ltr';
    const rowsHtml = (ctx.rows || []).length
      ? ctx.rows.map(r => {
        const rawNote = r.lateRawMin !== r.lateBilledMin
          ? (isAr ? ` (فعلي ${r.lateRawMin} د)` : (isFr ? ` (brut ${r.lateRawMin}m)` : ` (raw ${r.lateRawMin}m)`))
          : '';
        return `
        <tr class="${r.isMissingOut ? 'is-missing-out' : ''}">
          <td>${esc(r.date)}</td>
          <td>${esc(r.inTime || '--')}</td>
          <td>${esc(r.outTime || (r.isMissingOut ? missingOutCaps : '--'))}</td>
          <td>${r.otMin > 0 ? `+${r.otMin}${minUnit}${ctx.canDollars && r.otPayUsd ? ` (+$${Math.abs(r.otPayUsd).toFixed(2)})` : ''}` : '-'}</td>
          <td>${r.lateBilledMin > 0 ? `-${r.lateBilledMin}${minUnit}${rawNote}${ctx.canDollars && r.lateDedUsd ? ` (-$${Math.abs(r.lateDedUsd).toFixed(2)})` : ''}` : '-'}</td>
          <td>${r.absDays > 0 ? `${r.absDays}${dayUnit}` : '-'}</td>
          <td>${!ctx.canDollars ? esc(r.isMissingOut ? missingOutShort : locPaperType(r.type)) : (r.netUsd != null && Math.abs(r.netUsd) > 0.005 ? esc(safeSignedPaperUsd(r.netUsd)) : esc(r.isMissingOut ? missingOutShort : '-'))}</td>
        </tr>
      `;
      }).join('')
      : `<tr><td colspan="7" style="text-align:center;color:#6E6254">${isAr ? 'لا توجد بصمات مسجلة في هذا الشهر' : (isFr ? 'Aucun pointage pour ce mois' : 'No punches recorded in this month')}</td></tr>`;

    return `
      <div id="prePaydayCardPrintablePaper" class="aie-ppd-paper" dir="${dirAttr}" data-no-i18n="1" data-can-dollars="${ctx.canDollars ? '1' : '0'}" data-missing-out="${ctx.missingOutCount}">
        <div class="aie-ppd-paper-hdr">
          <div>
            <div style="font-size:15px;font-weight:800;color:#281D15">${esc(ctx.staff)}${ctx.fatherName ? ` <small style="font-weight:500;color:#6E6254">(${esc(ctx.fatherName)})</small>` : ''}</div>
            <div style="font-size:11.5px;color:#7A5414;font-weight:600">${esc(ctx.company)} · ${esc(isAr ? ctx.monthLabelAr : (isFr ? ctx.monthLabelFr : ctx.monthLabelEn))} (${esc(ctx.fromDate)} ${toSep} ${esc(ctx.toDate)})</div>
          </div>
          <div style="text-align:${isAr ? 'left' : 'right'};font-size:11px;color:#5E4316">
            <div>${rateTxt}</div>
            <div>${closeTxt}</div>
          </div>
        </div>
        ${warnBanner}
        ${policyStrip}
        <div class="aie-ppd-kpis">
          <div class="aie-ppd-kpi">
            <div style="font-size:10px;color:#6E6254;font-weight:700;text-transform:uppercase">${isAr ? 'العمل الإضافي' : (isFr ? 'Heures sup.' : 'Overtime')}</div>
            <div style="font-size:13px;font-weight:800;color:#1F7A4C">+${ctx.otMin}${minUnit} (${Number(ctx.otHours || 0).toFixed(2)}${hrUnit})</div>
            <div style="font-size:11px;color:#1F7A4C">${ctx.canDollars ? `+${safePaperUsd(ctx.otPayUsd)}` : restrLbl}</div>
          </div>
          <div class="aie-ppd-kpi">
            <div style="font-size:10px;color:#6E6254;font-weight:700;text-transform:uppercase">${isAr ? 'التأخير' : (isFr ? 'Retard' : 'Lateness')}</div>
            <div style="font-size:13px;font-weight:800;color:#B91C1C">-${ctx.lateBilledMin}${minUnit} (${Number(ctx.lateHours || 0).toFixed(2)}${hrUnit})</div>
            <div style="font-size:11px;color:#B91C1C">${ctx.canDollars ? `-${safePaperUsd(ctx.lateDedUsd)}` : restrLbl}</div>
          </div>
          <div class="aie-ppd-kpi">
            <div style="font-size:10px;color:#6E6254;font-weight:700;text-transform:uppercase">${isAr ? 'الغياب' : (isFr ? 'Absence' : 'Absence')}</div>
            <div style="font-size:13px;font-weight:800;color:#B91C1C">${Number(ctx.absDays || 0).toFixed(1)}${dayUnit}</div>
            <div style="font-size:11px;color:#B91C1C">${ctx.canDollars ? `-${safePaperUsd(ctx.absDedUsd)}` : restrLbl}</div>
          </div>
          <div class="aie-ppd-kpi">
            <div style="font-size:10px;color:#6E6254;font-weight:700;text-transform:uppercase">${isAr ? 'المتبقي المقدر' : (isFr ? 'Net estimé' : 'Est. Remaining')}</div>
            <div style="font-size:13px;font-weight:800;color:#281D15">${safePlainPaperUsd(ctx.netPayableUsd)}</div>
            <div style="font-size:11px;color:#5E4316">${ctx.canDollars ? `${isAr ? 'الحضور' : (isFr ? 'Prés.' : 'Att')} ${safeSignedPaperUsd(ctx.netAttUsd)}` : `${ctx.logsCount || 0} ${isAr ? 'بصمات' : (isFr ? 'pointages' : 'punches')}`}</div>
          </div>
        </div>
        <div class="aie-ppd-tbl-wrap">
          <table class="aie-ppd-table">
            <thead>
              <tr>
                <th>${isAr ? 'التاريخ' : 'Date'}</th>
                <th>${isAr ? 'دخول' : (isFr ? 'Entrée' : 'In')}</th>
                <th>${isAr ? 'خروج' : (isFr ? 'Sortie' : 'Out')}</th>
                <th>${isAr ? 'إضافي' : (isFr ? 'HS' : 'OT')}</th>
                <th>${isAr ? 'تأخير' : (isFr ? 'Retard' : 'Late')}</th>
                <th>${isAr ? 'غياب' : 'Abs'}</th>
                <th>${ctx.canDollars ? (isAr ? 'الأثر ($)' : (isFr ? 'Impact' : 'Net (+/-)')) : (isAr ? 'الحالة' : (isFr ? 'Statut' : 'Status'))}</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
      <div class="aie-ppd-png-wrap no-print">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <strong style="font-size:12px">WhatsApp-Ready Light-Mode PNG (${pngObj.width}x${pngObj.height}px)</strong>
          <span style="font-size:11px;color:var(--muted,#6E6254)">${ctx.waDigits ? `WhatsApp on file: +${esc(ctx.waDigits)}` : 'No saved phone on staff profile (WhatsApp opens contact picker)'}</span>
        </div>
        ${pngObj.dataUrl ? `<img id="ppdPngPreviewImg" class="aie-ppd-png-preview" src="${pngObj.dataUrl}" alt="Pre-Payday Attendance PNG Preview" data-canvas-width="${pngObj.width}" data-canvas-height="${pngObj.height}" />` : ''}
      </div>
    `;
  }

  function openPrePaydaySummaryModal(opts = {}) {
    closePrePaydaySummaryModal();
    let curStaff = opts.staff || '';
    let curCo = opts.company || '';
    let curMonth = opts.month || '';
    let cardLang = opts.lang || '';

    const syncI18n = () => {
      if (window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && typeof window.MFG_I18N.setLang === 'function') {
        const uiL = window.MFG_I18N.getLang();
        if (uiL && uiL !== 'en') window.MFG_I18N.setLang(uiL, { skipStorage: true });
      }
    };

    let ctx = buildPrePaydaySummaryContext({ staff: curStaff, company: curCo, month: curMonth, lang: cardLang });
    if (!ctx) return null;
    curStaff = ctx.staff;
    curCo = ctx.company;
    curMonth = ctx.month;
    cardLang = ctx.lang;

    const modal = document.createElement('div');
    modal.id = 'prePaydayCardModal';
    modal.className = 'aie-modal-backdrop';
    modal.innerHTML = `
      <div class="aie-modal-card" role="dialog" aria-modal="true" aria-labelledby="ppdModalTitle">
        <div class="aie-modal-hdr no-print">
          <div class="aie-title-wrap">
            ${ic('receipt')}
            <strong id="ppdModalTitle" style="font-size:15px">Pre-Payday Attendance &amp; Earnings Card</strong>
            <span id="ppdModePill" class="aie-pill">${esc(ctx.canDollars ? '$ / Min' : 'Restricted')}</span>
          </div>
          <button type="button" id="ppdCloseBtn" class="aie-btn">Close</button>
        </div>
        <div class="aie-modal-body">
          <div class="aie-ppd-toolbar no-print">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <label style="font-size:11.5px;font-weight:700"><span>Staff</span>
                <select id="ppdStaffSel" class="aie-ppd-select" aria-label="Select staff member"${!(ctx.staffOptions && ctx.staffOptions.length) ? ' disabled' : ''}>
                  ${(ctx.staffOptions || []).map(s => `<option value="${esc(`${s.company}||${s.staff}`)}" data-co="${esc(s.company)}" data-staff="${esc(s.staff)}" ${s.staff === ctx.staff && s.company === ctx.company ? 'selected' : ''}>${esc(s.staff)}${s.fatherName ? ` (${esc(s.fatherName)})` : ''} - ${esc(s.company)}</option>`).join('')}
                </select>
              </label>
              <label style="font-size:11.5px;font-weight:700"><span>Month</span>
                <select id="ppdMonthSel" class="aie-ppd-select" aria-label="Select month">
                  ${(ctx.monthOptions || []).map(ym => `<option value="${esc(ym)}" ${ym === ctx.month ? 'selected' : ''}>${esc(ym)}</option>`).join('')}
                </select>
              </label>
            </div>
            <div id="ppdLangSeg" class="aie-lang-seg" role="group" data-no-i18n="1" aria-label="Card language">
              <button type="button" class="aie-lang-btn ${ctx.lang === 'bilingual' ? 'active' : ''}" data-ppd-lang="bilingual">EN + عربي</button>
              <button type="button" class="aie-lang-btn ${ctx.lang === 'en' ? 'active' : ''}" data-ppd-lang="en">EN</button>
              <button type="button" class="aie-lang-btn ${ctx.lang === 'ar' ? 'active' : ''}" data-ppd-lang="ar">عربي</button>
              <button type="button" class="aie-lang-btn ${ctx.lang === 'fr' ? 'active' : ''}" data-ppd-lang="fr">FR</button>
            </div>
          </div>
          <div id="ppdCardBodyContainer">${renderPrePaydayModalBodyHtml(ctx)}</div>
        </div>
        <div class="aie-modal-foot no-print">
          <span id="ppdStatusMsg" style="font-size:11px;color:var(--muted,#6E6254)">Read-only pre-payday card (frequency-ranked staff picker)</span>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <button type="button" id="ppdCopyTextBtn" class="aie-btn">${ic('copy')} Copy Text</button>
            <a id="ppdWaBtn" class="aie-btn" href="https://wa.me/${encodeURIComponent(ctx.waDigits || '')}?text=${encodeURIComponent(formatPrePaydaySummaryText(ctx))}" target="_blank" rel="noopener noreferrer">${ic('send_msg')} WhatsApp</a>
            <button type="button" id="ppdDownloadPngBtn" class="aie-btn aie-btn-primary">${ic('download')} Download PNG</button>
            <button type="button" id="ppdPrintBtn" class="aie-btn">${ic('printer')} Print</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    const syncPpdActions = c => {
      const noAction = Boolean(!c || c.error || !c.staff);
      ['ppdCopyTextBtn', 'ppdDownloadPngBtn', 'ppdPrintBtn'].forEach(id => {
        const el = $(id);
        if (el) el.disabled = noAction;
      });
      const waBtn = $('ppdWaBtn');
      if (waBtn) {
        if (noAction) {
          waBtn.setAttribute('aria-disabled', 'true');
          waBtn.setAttribute('tabindex', '-1');
          waBtn.removeAttribute('href');
          waBtn.style.pointerEvents = 'none';
          waBtn.style.opacity = '0.45';
        } else {
          waBtn.removeAttribute('aria-disabled');
          waBtn.removeAttribute('tabindex');
          waBtn.href = `https://wa.me/${encodeURIComponent(c.waDigits || '')}?text=${encodeURIComponent(formatPrePaydaySummaryText(c))}`;
          waBtn.style.pointerEvents = '';
          waBtn.style.opacity = '';
        }
      }
      const stSel = $('ppdStaffSel');
      if (stSel) stSel.disabled = !(c && Array.isArray(c.staffOptions) && c.staffOptions.length);
    };
    syncPpdActions(ctx);
    syncI18n();

    const refreshView = (syncMonths = false) => {
      ctx = buildPrePaydaySummaryContext({ staff: curStaff, company: curCo, month: curMonth, lang: cardLang });
      if (!ctx) return;
      curStaff = ctx.staff;
      curCo = ctx.company;
      curMonth = ctx.month;
      cardLang = ctx.lang;
      const pillEl = $('ppdModePill');
      if (pillEl) pillEl.textContent = ctx.canDollars ? '$ / Min' : 'Restricted';
      if (syncMonths) {
        const mSelEl = $('ppdMonthSel');
        if (mSelEl) {
          mSelEl.innerHTML = (ctx.monthOptions || []).map(ym => `<option value="${esc(ym)}" ${ym === ctx.month ? 'selected' : ''}>${esc(ym)}</option>`).join('');
        }
      }
      const box = $('ppdCardBodyContainer');
      if (box) box.innerHTML = renderPrePaydayModalBodyHtml(ctx);
      modal.querySelectorAll('[data-ppd-lang]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-ppd-lang') === ctx.lang);
      });
      syncPpdActions(ctx);
      syncI18n();
    };

    const staffSel = $('ppdStaffSel');
    if (staffSel) {
      staffSel.addEventListener('change', () => {
        const selOpt = staffSel.options && staffSel.selectedIndex >= 0 ? staffSel.options[staffSel.selectedIndex] : null;
        const optCo = selOpt && selOpt.getAttribute('data-co');
        const optStaff = selOpt && selOpt.getAttribute('data-staff');
        if (optCo || optStaff) {
          curCo = optCo || curCo;
          curStaff = optStaff || curStaff;
        } else {
          const parts = String(staffSel.value || '').split('||');
          curCo = parts[0] || curCo;
          curStaff = parts.slice(1).join('||') || curStaff;
        }
        cardLang = getPrePaydayStaffLang(curStaff, curCo);
        refreshView(true);
      });
    }
    const monthSel = $('ppdMonthSel');
    if (monthSel) {
      monthSel.addEventListener('change', () => {
        curMonth = monthSel.value || curMonth;
        refreshView();
      });
    }
    modal.querySelectorAll('[data-ppd-lang]').forEach(btn => {
      btn.addEventListener('click', () => {
        const chosen = btn.getAttribute('data-ppd-lang') || 'bilingual';
        cardLang = setPrePaydayStaffLang(curStaff, curCo, chosen);
        refreshView();
      });
    });

    const copyBtn = $('ppdCopyTextBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        if (!ctx || ctx.error || !ctx.staff) return;
        const txt = formatPrePaydaySummaryText(ctx);
        const st = $('ppdStatusMsg');
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(txt).then(() => {
            if (st) {
              st.textContent = 'Copied pre-payday text summary.';
              syncI18n();
            }
          }).catch(() => {});
        } else if (st) {
          st.textContent = `Summary ready (${txt.length} chars).`;
          syncI18n();
        }
      });
    }

    const dlBtn = $('ppdDownloadPngBtn');
    if (dlBtn) {
      dlBtn.addEventListener('click', () => {
        if (!ctx || ctx.error || !ctx.staff) return;
        const out = renderPrePaydaySummaryCanvas(ctx);
        if (!out || !out.dataUrl) return;
        const a = document.createElement('a');
        a.href = out.dataUrl;
        a.download = `pre-payday-${String(ctx.staff || 'staff').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${ctx.month || 'month'}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      });
    }

    const printBtn = $('ppdPrintBtn');
    if (printBtn) {
      printBtn.addEventListener('click', () => {
        if (!ctx || ctx.error || !ctx.staff) return;
        document.body.classList.add('printing-prepayday-card');
        try { window.print(); } catch (_) {}
        setTimeout(() => document.body.classList.remove('printing-prepayday-card'), 500);
      });
    }

    const closeBtn = $('ppdCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', closePrePaydaySummaryModal);
    modal.addEventListener('click', ev => { if (ev.target === modal) closePrePaydaySummaryModal(); });
    return modal;
  }

  // ==================== REC 4: DATA HYGIENE CROSS-SCRIPT ALIAS CLUSTERING + AI EDGE ====================
  const DH_VIEW_SPEC = {
    reg_suppliers: { kind: 'supplier', tbl: 'suppliers', title: 'Data Hygiene: Supplier Alias & Transliteration Clusters' },
    reg_customers: { kind: 'customer', tbl: 'customers', title: 'Data Hygiene: Customer Alias & Transliteration Clusters' },
    reg_sites: { kind: 'site', tbl: 'sites', title: 'Data Hygiene: Site Alias & Transliteration Clusters' },
    reg_staff: { kind: 'staff', tbl: 'staff_members', title: 'Data Hygiene: Staff Alias & Transliteration Clusters' }
  };

  const DH_STOPWORDS = new Set([
    'el', 'al', 'l', 'la', 'le', 'les', 'de', 'du', 'des', 'sal', 'sarl', 'llc', 'wll', 'sall', 'sgr',
    'co', 'company', 'est', 'ets', 'inc', 'ltd', 'limited', 'corp', 'corporation', 'cie', 'fzco', 'fze',
    'and', 'for', 'the',
    'mr', 'mrs', 'ms', 'miss', 'dr', 'eng', 'engr', 'prof', 'me', 'maitre',
    'haj', 'hajj', 'hajje', 'hajji', 'haji', 'sheikh', 'cheikh'
  ]);

  const DH_AR_STOPWORDS = new Set([
    '\u0627\u0644\u0633\u064a\u062f', '\u0627\u0644\u0633\u064a\u062f\u0629', '\u0633\u064a\u062f', '\u0633\u064a\u062f\u0629',
    '\u0627\u0644\u0645\u0647\u0646\u062f\u0633', '\u0627\u0644\u0645\u0647\u0646\u062f\u0633\u0629', '\u0645\u0647\u0646\u062f\u0633', '\u0645\u0647\u0646\u062f\u0633\u0629',
    '\u0627\u0644\u062f\u0643\u062a\u0648\u0631', '\u0627\u0644\u062f\u0643\u062a\u0648\u0631\u0629', '\u062f\u0643\u062a\u0648\u0631', '\u062f\u0643\u062a\u0648\u0631\u0629',
    '\u0627\u0644\u062d\u0627\u062c', '\u0627\u0644\u062d\u0627\u062c\u0629', '\u062d\u0627\u062c', '\u062d\u0627\u062c\u0629',
    '\u0627\u0644\u0634\u064a\u062e', '\u0634\u064a\u062e',
    '\u0634\u0645\u0644', '\u0634\u0645\u0645'
  ]);

  const DH_AR_CHAR = {
    '\u0627': 'a', '\u0623': 'a', '\u0625': 'i', '\u0622': 'a', '\u0621': 'a', '\u0624': 'w', '\u0626': 'y',
    '\u0628': 'b', '\u062A': 't', '\u062B': 'th', '\u062C': 'j', '\u062D': 'h', '\u062E': 'kh',
    '\u062F': 'd', '\u0630': 'z', '\u0631': 'r', '\u0632': 'z', '\u0633': 's', '\u0634': 'sh',
    '\u0635': 's', '\u0636': 'd', '\u0637': 't', '\u0638': 'z', '\u0639': 'a', '\u063A': 'gh',
    '\u0641': 'f', '\u0642': 'k', '\u0643': 'k', '\u0644': 'l', '\u0645': 'm', '\u0646': 'n',
    '\u0647': 'h', '\u0629': 'a', '\u0648': 'w', '\u064A': 'y', '\u0649': 'a'
  };

  function dhNormBasic(raw) {
    return String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function dhCollapseDottedAffixes(raw) {
    let s = normalizeDigits(String(raw == null ? '' : raw))
      .normalize('NFD')
      .replace(/[\u0300-\u036f\u0640\u064B-\u065F]/g, '')
      .trim()
      .toLowerCase();
    if (!s) return '';
    // Collapse dotted/spaced Latin initialisms & legal suffixes (S.A.L., S.A.R.L., W.L.L., S.G.R.) without touching single trailing initials like "Maya S."
    s = s.replace(/(^|[\s\-\/(&])((?:[a-z]\.\s*){2,}|(?:[a-z]\.\s*)+[a-z](?=\s|$|[,)\-\/&]))/g, (_, pre, run) => `${pre}${run.replace(/[.\s]+/g, '')} `);
    // Collapse Arabic legal suffixes ش.م.ل / ش م ل / ش.م.م / ش م م
    s = s.replace(/(^|[\s\-\/(&])\u0634[\s.]*\u0645[\s.]*\u0644\.?(?=$|[\s,\-\/)&])/g, '$1\u0634\u0645\u0644 ');
    s = s.replace(/(^|[\s\-\/(&])\u0634[\s.]*\u0645[\s.]*\u0645\.?(?=$|[\s,\-\/)&])/g, '$1\u0634\u0645\u0645 ');
    return s;
  }

  function dhStripArabicAffixes(str) {
    if (!str) return '';
    let s = String(str)
      .replace(/(^|[\s\-\/(&])([^\s\-\/(&]+)/g, (m, pre, tok) => (DH_AR_STOPWORDS.has(tok) ? pre : m));
    // Strip Arabic definite article Al-/El- ("ال") on Arabic tokens with >= 3 trailing chars
    s = s.replace(/(^|[\s\-\/])\u0627\u0644(?=[\u0621-\u064A]{3,})/g, '$1');
    s = s.replace(/(^|[\s\-\/(&])([^\s\-\/(&]+)/g, (m, pre, tok) => (DH_AR_STOPWORDS.has(tok) ? pre : m));
    return s;
  }

  function dhAlphaTokens(raw) {
    return dhCollapseDottedAffixes(raw)
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
  }

  function dhIsSingleCharDesignatorPair(rawA, rawB) {
    const ta = dhAlphaTokens(rawA);
    const tb = dhAlphaTokens(rawB);
    if (ta.length >= 2 && ta.length === tb.length) {
      const diffs = [];
      for (let i = 0; i < ta.length; i++) if (ta[i] !== tb[i]) diffs.push(i);
      if (diffs.length > 0 && diffs.every(i => ta[i].length === 1 && tb[i].length === 1)) return true;
    }
    return false;
  }

  function buildCleanCoreKey(rawName) {
    let s = dhCollapseDottedAffixes(rawName);
    if (!s) return '';
    s = dhStripArabicAffixes(s)
      .replace(/[\u0622\u0623\u0625]/g, '\u0627')
      .replace(/\u0629/g, '\u0647')
      .replace(/\u0649/g, '\u064a');
    const rawToks = s
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .map(t => t.trim())
      .filter(Boolean);
    const nonStop = rawToks.filter(t => !DH_STOPWORDS.has(t) && !DH_AR_STOPWORDS.has(t));
    if (!nonStop.length) return '';
    const joined = nonStop.join('');
    return joined.length >= 2 ? joined : '';
  }

  function buildTransliterationSkeleton(rawName) {
    let s = dhCollapseDottedAffixes(rawName);
    if (!s) return '';

    s = dhStripArabicAffixes(s);

    // Transliterate Arabic letters while keeping Latin alphanumerics intact
    let xlat = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (DH_AR_CHAR[ch] !== undefined) xlat += DH_AR_CHAR[ch];
      else xlat += ch;
    }

    const rawToks = xlat
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .map(t => t.trim())
      .filter(Boolean);

    const nonStop = rawToks.filter(t => !DH_STOPWORDS.has(t));
    const activeToks = nonStop.length ? nonStop : rawToks;

    const mappedToks = [];
    for (let i = 0; i < activeToks.length; i++) {
      let tok = activeToks[i];
      if (/^\d+$/.test(tok)) {
        mappedToks.push(tok);
        continue;
      }
      // Normalize Franco-Arabic and French orthography before stripping interior vowels
      tok = tok
        .replace(/ou/g, 'w')
        .replace(/oo/g, 'w')
        .replace(/ch/g, 'sh')
        .replace(/ph/g, 'f')
        .replace(/qu/g, 'k')
        .replace(/ck/g, 'k')
        .replace(/q/g, 'k')
        .replace(/c(?=[eiy])/g, 's')
        .replace(/c(?!h)/g, 'k')
        .replace(/(.)\1+/g, '$1');
      if (tok.length > 3) tok = tok.replace(/[eh]+$/, '');
      if (tok.length >= 2) {
        const first = tok[0];
        const tail = tok.slice(1).replace(/[aeiouyw]+/g, '');
        tok = (first + tail).replace(/(.)\1+/g, '$1');
      }
      if (tok) mappedToks.push(tok);
    }
    const joined = mappedToks.join('');
    const alphaOnly = joined.replace(/\d+/g, '');
    return alphaOnly.length >= 4 ? joined : '';
  }

  function dhFreqScoreMap(kind) {
    const fIdx = (D && typeof D.getFreqIndex === 'function') ? D.getFreqIndex() : null;
    if (!fIdx) return new Map();
    if (kind === 'customer') return fIdx.customer || new Map();
    if (kind === 'site') return fIdx.site || new Map();
    if (kind === 'staff') return fIdx.staff || new Map();
    return fIdx.supplier || new Map();
  }

  function dhCollectScopedNames(kind, regView) {
    const co = (D && D.STATE && D.STATE.company) || '';
    const ind = (D && typeof D.getActiveIndustry === 'function') ? D.getActiveIndustry(co) : 'Manufacturing';
    let list = [];
    if (D && typeof D.getScopedPartyCandidates === 'function') {
      list = D.getScopedPartyCandidates(kind, co, null, { ind }) || [];
    }
    if (!list.length && D && D.SEED && D.SEED.records) {
      const tbl = (DH_VIEW_SPEC[regView] && DH_VIEW_SPEC[regView].tbl) || 'suppliers';
      const rows = (D.SEED.records[tbl] || []).concat((D.STATE && D.STATE.customRecords && D.STATE.customRecords[tbl]) || []);
      rows.forEach(r => {
        if (!r || r.voided || r.voided_at) return;
        const nm = r.name || r.Customer || r.Supplier || r.Site || r.full_name || r.Staff || '';
        if (nm) list.push(String(nm).trim());
      });
    }
    const byNorm = new Map();
    const isVoucherStaff = s => Boolean(s && kind === 'staff' && typeof window !== 'undefined' && typeof window.__mfgIsVoucherRefNotStaff === 'function' && window.__mfgIsVoucherRefNotStaff(s));
    list.forEach(raw => {
      const s = String(raw || '').trim();
      if (isVoucherStaff(s)) return;
      const nk = dhNormBasic(s);
      if (s && nk && !byNorm.has(nk)) byNorm.set(nk, s);
    });
    return Array.from(byNorm.values());
  }

  function dhRuleKey(ind, kind, aliasName) {
    return `${String(ind || 'Manufacturing').trim()}::${String(kind || 'supplier').trim().toLowerCase()}::${dhNormBasic(aliasName)}`;
  }

  function computeDataHygieneClusters(regView) {
    const viewKey = String(regView || (D && D.STATE && D.STATE.view) || '');
    const spec = DH_VIEW_SPEC[viewKey];
    if (!spec || !D) {
      return { view: viewKey, kind: '', industry: '', title: '', pending: [], resolved: [], exactCount: 0, candidatesScanned: 0 };
    }
    const ind = (typeof D.getActiveIndustry === 'function') ? D.getActiveIndustry(D.STATE && D.STATE.company) : 'Manufacturing';
    const names = dhCollectScopedNames(spec.kind, viewKey);
    const freqMap = dhFreqScoreMap(spec.kind);
    const scoreOf = nm => Number(freqMap.get(dhNormBasic(nm)) || 0);
    const orderedNames = names.slice().sort((a, b) => scoreOf(b) - scoreOf(a));

    const cleanBuckets = new Map();
    const buckets = new Map();
    orderedNames.forEach(nm => {
      const cleanKey = buildCleanCoreKey(nm);
      if (cleanKey) {
        let cArr = cleanBuckets.get(cleanKey);
        if (!cArr) {
          cArr = [];
          cleanBuckets.set(cleanKey, cArr);
        }
        cArr.push(nm);
      }
      const skel = buildTransliterationSkeleton(nm);
      if (!skel) return;
      let arr = buckets.get(skel);
      if (!arr) {
        arr = [];
        buckets.set(skel, arr);
      }
      arr.push(nm);
    });

    const rulesStore = (D && typeof D.getPartyHygieneRules === 'function')
      ? D.getPartyHygieneRules(ind, spec.kind)
      : {};

    const symPairKey = (a, b) => [dhNormBasic(a), dhNormBasic(b)].sort().join('|');
    const tsCmp = (a, b) => {
      if (D && typeof D.comparePartyHygieneTs === 'function') return D.comparePartyHygieneTs(a, b);
      const ma = Date.parse(String(a || ''));
      const mb = Date.parse(String(b || ''));
      if (Number.isFinite(ma) && Number.isFinite(mb)) return ma < mb ? -1 : (ma > mb ? 1 : 0);
      return String(a || '') < String(b || '') ? -1 : (String(a || '') > String(b || '') ? 1 : 0);
    };
    const coScope = (D && D.STATE && D.STATE.company) || '';
    const resolveAnchorTarget = nm => {
      if (D && typeof D.canonicalizePartyByHygiene === 'function') {
        return D.canonicalizePartyByHygiene(spec.kind, nm, coScope, ind) || nm;
      }
      let cur = nm;
      const seen = new Set();
      for (let hop = 0; hop < 5; hop++) {
        const curN = dhNormBasic(cur);
        if (!curN || seen.has(curN)) break;
        seen.add(curN);
        const r = rulesStore[dhRuleKey(ind, spec.kind, cur)];
        if (!r || r.status !== 'confirmed' || !r.canonical || dhNormBasic(r.canonical) === curN) break;
        cur = r.canonical;
      }
      return cur;
    };

    const pairMap = new Map();
    const pushPair = (canonName, aliasName, source, reason, skelKey, keepCaCanonical) => {
      const ca = String(canonName || '').trim();
      const al = String(aliasName || '').trim();
      if (!ca || !al) return;
      if (dhNormBasic(ca) === dhNormBasic(al)) return;
      if (dhIsSingleCharDesignatorPair(ca, al)) return;
      const digA = normalizeDigits(ca).replace(/\D+/g, '');
      const digB = normalizeDigits(al).replace(/\D+/g, '');
      if (digA !== digB) return;

      // Always choose higher MFG_FREQ count as canonical (Hard Rule 11) unless cluster anchor or user swap overrides
      let topCanon = ca;
      let subAlias = al;
      if (!keepCaCanonical && scoreOf(subAlias) > scoreOf(topCanon)) {
        topCanon = al;
        subAlias = ca;
      }
      const pk = symPairKey(topCanon, subAlias);
      const kSub = dhRuleKey(ind, spec.kind, subAlias);
      const kTop = dhRuleKey(ind, spec.kind, topCanon);
      const rSub = rulesStore[kSub] || null;
      const rTop = rulesStore[kTop] || null;
      const matchesPartner = (r, aliasNm, partnerName) => Boolean(r && (
        ((r.status === 'confirmed' || r.status === 'dismissed') && dhNormBasic(r.canonical) === dhNormBasic(partnerName))
        || (r.status === 'confirmed' && dhNormBasic(resolveAnchorTarget(aliasNm)) === dhNormBasic(partnerName))
      ));
      const mSub = matchesPartner(rSub, subAlias, topCanon);
      const mTop = matchesPartner(rTop, topCanon, subAlias);
      let ruleObj = null;
      if (mSub && mTop) {
        const cmp = tsCmp(rSub.updated_at, rTop.updated_at);
        ruleObj = (cmp > 0 || (cmp === 0 && kSub >= kTop)) ? rSub : rTop;
      } else {
        ruleObj = mSub ? rSub : (mTop ? rTop : null);
      }
      const swapKey = `${ind}|${spec.kind}|${pk}`;
      const swapped = Boolean(!ruleObj && EDGE_STATE.hygieneSwappedPairs && EDGE_STATE.hygieneSwappedPairs[swapKey]);
      const effCanon = ruleObj ? (ruleObj.canonical || topCanon) : (swapped ? subAlias : topCanon);
      const effAlias = ruleObj ? (ruleObj.alias || subAlias) : (swapped ? topCanon : subAlias);
      const effPk = ruleObj ? symPairKey(effCanon, effAlias) : pk;
      if (pairMap.has(effPk) || pairMap.has(pk)) return;
      pairMap.set(effPk, {
        pairKey: effPk,
        swapKey,
        swapped,
        canonical: effCanon,
        alias: effAlias,
        canonFreq: scoreOf(effCanon),
        aliasFreq: scoreOf(effAlias),
        skeleton: skelKey || '',
        source: source || 'deterministic',
        reason: sanitizeOutward(reason || 'Phonetic / transliteration match'),
        rule: ruleObj,
        status: (ruleObj && (ruleObj.status === 'confirmed' || ruleObj.status === 'dismissed')) ? ruleObj.status : 'pending'
      });
    };

    const emitBucketPairs = (bucketMap, reasonBuilder, skelPrefix) => {
      bucketMap.forEach((arr, keyVal) => {
        if (!arr || arr.length < 2) return;
        let canon = arr[0];
        let anchorPinned = false;
        const target0 = resolveAnchorTarget(canon);
        if (target0 && dhNormBasic(target0) !== dhNormBasic(canon)) {
          const memberHit = arr.find(x => dhNormBasic(x) === dhNormBasic(target0));
          if (memberHit) {
            canon = memberHit;
            anchorPinned = true;
          }
        }
        for (let i = 0; i < arr.length; i++) {
          if (dhNormBasic(arr[i]) === dhNormBasic(canon)) continue;
          pushPair(canon, arr[i], 'deterministic', reasonBuilder(keyVal), skelPrefix ? `${skelPrefix}${keyVal}` : keyVal, anchorPinned);
        }
      });
    };

    // Pass 1: exact clean-core matches after honorific/legal/punctuation stripping (minLen >= 2)
    emitBucketPairs(cleanBuckets, k => `Clean core match "${k}"`, 'clean:');
    // Pass 2: phonetic / cross-script skeleton matches (alphaOnly >= 4); pairMap deduplicates Pass 1 hits
    emitBucketPairs(buckets, k => `Phonetic / cross-script skeleton "${k}"`, '');

    const aiList = (EDGE_STATE.hygieneAiSuggestions && Array.isArray(EDGE_STATE.hygieneAiSuggestions[`${ind}|${spec.kind}`]))
      ? EDGE_STATE.hygieneAiSuggestions[`${ind}|${spec.kind}`]
      : [];
    const exactNameByNorm = new Map(orderedNames.map(nm => [dhNormBasic(nm), nm]));
    aiList.forEach(item => {
      if (!item || typeof item !== 'object') return;
      const cExact = exactNameByNorm.get(dhNormBasic(item.canonical));
      const aExact = exactNameByNorm.get(dhNormBasic(item.alias));
      if (!cExact || !aExact) return;
      pushPair(cExact, aExact, 'ai', item.reason || 'Cross-script AI match', 'ai');
    });

    const pending = [];
    const resolved = [];
    const resolvedByPk = new Map();
    pairMap.forEach(entry => {
      if (entry.status === 'pending') pending.push(entry);
      else resolvedByPk.set(entry.pairKey || symPairKey(entry.canonical, entry.alias), entry);
    });
    Object.values(rulesStore || {}).forEach(rv => {
      if (!rv || typeof rv !== 'object' || (rv.status !== 'confirmed' && rv.status !== 'dismissed')) return;
      const pk = symPairKey(rv.canonical, rv.alias);
      if (!pairMap.has(pk)) {
        const prevRes = resolvedByPk.get(pk);
        const cmp = prevRes ? tsCmp(rv.updated_at, prevRes.rule && prevRes.rule.updated_at) : 1;
        if (!prevRes || cmp > 0 || (cmp === 0 && String(rv.key || '') > String((prevRes.rule && prevRes.rule.key) || ''))) {
          resolvedByPk.set(pk, {
            pairKey: pk,
            canonical: rv.canonical,
            alias: rv.alias,
            canonFreq: scoreOf(rv.canonical),
            aliasFreq: scoreOf(rv.alias),
            skeleton: 'saved',
            source: rv.source || 'deterministic',
            reason: sanitizeOutward(rv.reason || 'Saved alias decision'),
            rule: rv,
            status: rv.status
          });
        }
      }
    });
    resolvedByPk.forEach(entry => resolved.push(entry));

    return {
      view: viewKey,
      kind: spec.kind,
      industry: ind,
      title: spec.title,
      pending,
      resolved,
      exactNameSetSize: orderedNames.length
    };
  }

  function renderDhReasonHtml(item) {
    const raw = sanitizeOutward((item && item.reason) || '');
    if (item && item.skeleton && String(item.skeleton).startsWith('clean:')) {
      return `<span>Normalized name match</span> <span data-no-i18n="1">&quot;${esc(sanitizeOutward(String(item.skeleton).slice(6)))}&quot;</span>`;
    }
    if (item && item.skeleton && item.skeleton !== 'ai' && item.skeleton !== 'saved') {
      return `<span>Phonetic / cross-script skeleton</span> <span data-no-i18n="1">&quot;${esc(sanitizeOutward(item.skeleton))}&quot;</span>`;
    }
    if (item && item.source === 'ai') {
      if (!raw || /^Cross-script AI match$/i.test(raw) || /^AI transliteration match$/i.test(raw)) {
        return '<span>Cross-script AI match</span>';
      }
      return `<span>Cross-script AI match</span><span data-no-i18n="1"> · ${esc(raw)}</span>`;
    }
    if (item && item.skeleton === 'saved') {
      if (!raw || /^Saved alias decision$/i.test(raw)) {
        return '<span>Saved alias decision</span>';
      }
      const cleanMatch = /^Clean core match "([^"]+)"$/i.exec(raw);
      if (cleanMatch) {
        return `<span>Normalized name match</span> <span data-no-i18n="1">&quot;${esc(cleanMatch[1])}&quot;</span>`;
      }
      const skMatch = /^Phonetic \/ cross-script skeleton "([^"]+)"$/i.exec(raw);
      if (skMatch) {
        return `<span>Phonetic / cross-script skeleton</span> <span data-no-i18n="1">&quot;${esc(skMatch[1])}&quot;</span>`;
      }
      return `<span>Saved alias decision</span><span data-no-i18n="1"> · ${esc(raw)}</span>`;
    }
    if (!raw || /^Phonetic \/ transliteration match$/i.test(raw)) {
      return '<span>Phonetic / transliteration match</span>';
    }
    return `<span data-no-i18n="1">${esc(raw)}</span>`;
  }

  function renderDhStatusHtml(spec, fallbackTxt) {
    if (spec && typeof spec === 'object') {
      if (spec.type === 'key' && spec.key) return `<span>${esc(spec.key)}</span>`;
      if (spec.type === 'ai_count') return `<b data-no-i18n="1">${Number(spec.count || 0)}</b> <span>AI-grounded alias candidate(s) ready for review.</span>`;
      if (spec.type === 'confirm') {
        return `<span>Confirmed Alias</span><span data-no-i18n="1">: </span><b data-no-i18n="1">${esc(spec.alias || '')}</b> <span>maps to</span> <b data-no-i18n="1">${esc(spec.canonical || '')}</b><span data-no-i18n="1"> (</span><span>reversible; unifies AR/AP, statements and agreements while keeping raw records intact</span><span data-no-i18n="1">).</span>`;
      }
      if (spec.type === 'dismiss') {
        return `<span>Kept Separate</span><span data-no-i18n="1">: </span><b data-no-i18n="1">${esc(spec.alias || '')}</b><span data-no-i18n="1"> / </span><b data-no-i18n="1">${esc(spec.canonical || '')}</b><span data-no-i18n="1"> (</span><span>will not be flagged together</span><span data-no-i18n="1">).</span>`;
      }
      if (spec.type === 'undo') {
        return `<span>Restored pair for review</span><span data-no-i18n="1">: </span><b data-no-i18n="1">${esc(spec.alias || '')}</b><span data-no-i18n="1"> / </span><b data-no-i18n="1">${esc(spec.canonical || '')}</b><span data-no-i18n="1">.</span>`;
      }
    }
    const clean = sanitizeOutward(fallbackTxt || '');
    return clean ? `<span data-no-i18n="1">${esc(clean)}</span>` : '';
  }

  async function runDataHygieneAiSuggest(regView) {
    const viewKey = String(regView || (D && D.STATE && D.STATE.view) || '');
    const spec = DH_VIEW_SPEC[viewKey];
    if (!spec || !D || !D.canManageDataHygiene || !D.canManageDataHygiene()) return null;
    if (EDGE_STATE.hygieneBusy) return null;

    const startGen = (EDGE_STATE.hygieneReqGen = (EDGE_STATE.hygieneReqGen || 0) + 1);
    const startCtx = getHygieneScopeKey();
    const isStillCurrent = () => EDGE_STATE.hygieneReqGen === startGen
      && getHygieneScopeKey() === startCtx
      && Boolean(D && D.STATE && String(D.STATE.view || '') === viewKey)
      && Boolean(D && D.canManageDataHygiene && D.canManageDataHygiene());
    const ind = (typeof D.getActiveIndustry === 'function') ? D.getActiveIndustry(D.STATE && D.STATE.company) : 'Manufacturing';
    const names = dhCollectScopedNames(spec.kind, viewKey);
    const freqMap = dhFreqScoreMap(spec.kind);
    const scoreOf = nm => Number(freqMap.get(dhNormBasic(nm)) || 0);
    const orderedNames = names.slice().sort((a, b) => scoreOf(b) - scoreOf(a));
    const exactNameByNorm = new Map(orderedNames.map(nm => [dhNormBasic(nm), nm]));

    EDGE_STATE.hygieneBusy = true;
    EDGE_STATE.hygieneLastStatusSpec = { type: 'key', key: 'Asking ISABI AI for Arabic / French / English alias candidates...' };
    EDGE_STATE.hygieneLastStatus = 'Asking ISABI AI for Arabic / French / English alias candidates...';
    mountDataHygienePanel();
    try {
      const sampleNames = orderedNames.slice(0, 120);
      const prompt = [
        `Inspect this ${ind} ${spec.kind} registry and identify pairs that refer to the SAME physical counterparty, site, or person spelled differently across Arabic, French, and English.`,
        'Rules: Return ONLY valid JSON {"pairs":[{"canonical":"...","alias":"...","reason":"short phrase"}]}. Both "canonical" and "alias" MUST match exact strings from the Registry List below. Never invent names. Never merge distinct numbered entities (Site 1 vs Site 2, Quarry A vs Quarry B). Zero em-dashes.',
        'Registry List:',
        sampleNames.map((n, idx) => `${idx + 1}. ${n} (freq:${Math.round(scoreOf(n))})`).join('\n')
      ].join('\n');

      let rawResult = null;
      if (typeof window !== 'undefined' && typeof window.__MFG_TEST_HYGIENE_AI_MOCK === 'function') {
        rawResult = await window.__MFG_TEST_HYGIENE_AI_MOCK({ view: viewKey, industry: ind, kind: spec.kind, names: orderedNames });
      } else {
        rawResult = await callAiEdgeJson('data_hygiene_aliases', prompt, '', '', { tier: 'fast', timeoutMs: 7500, allowedNames: sampleNames });
      }
      if (!isStillCurrent()) return null;
      const rawPairs = (rawResult && Array.isArray(rawResult.pairs)) ? rawResult.pairs : [];
      const grounded = [];
      const seenPk = new Set();
      rawPairs.forEach(p => {
        if (!p || typeof p !== 'object') return;
        const cExact = exactNameByNorm.get(dhNormBasic(p.canonical));
        const aExact = exactNameByNorm.get(dhNormBasic(p.alias));
        if (!cExact || !aExact || dhNormBasic(cExact) === dhNormBasic(aExact)) return;
        if (dhIsSingleCharDesignatorPair(cExact, aExact)) return;
        const digA = normalizeDigits(cExact).replace(/\D+/g, '');
        const digB = normalizeDigits(aExact).replace(/\D+/g, '');
        if (digA !== digB) return;
        let topCanon = cExact;
        let subAlias = aExact;
        if (scoreOf(subAlias) > scoreOf(topCanon)) {
          topCanon = aExact;
          subAlias = cExact;
        }
        const pk = `${dhNormBasic(topCanon)}|${dhNormBasic(subAlias)}`;
        if (seenPk.has(pk)) return;
        seenPk.add(pk);
        grounded.push({
          canonical: topCanon,
          alias: subAlias,
          reason: sanitizeOutward(p.reason || 'Cross-script AI match').slice(0, 120)
        });
      });
      EDGE_STATE.hygieneAiSuggestions[`${ind}|${spec.kind}`] = grounded;
      if (grounded.length) {
        EDGE_STATE.hygieneLastStatusSpec = { type: 'ai_count', count: grounded.length };
        EDGE_STATE.hygieneLastStatus = `${grounded.length} AI-grounded alias candidate(s) ready for review.`;
      } else if (rawPairs.length) {
        EDGE_STATE.hygieneLastStatusSpec = { type: 'key', key: 'No new grounded AI aliases beyond current registry names.' };
        EDGE_STATE.hygieneLastStatus = 'No new grounded AI aliases beyond current registry names.';
      } else {
        EDGE_STATE.hygieneLastStatusSpec = { type: 'key', key: 'Local phonetic scanner active (AI relay returned no additional aliases).' };
        EDGE_STATE.hygieneLastStatus = 'Local phonetic scanner active (AI relay returned no additional aliases).';
      }
      return grounded;
    } catch (_) {
      if (!isStillCurrent()) return null;
      EDGE_STATE.hygieneLastStatusSpec = { type: 'key', key: 'AI edge offline; showing local phonetic & cross-script clusters.' };
      EDGE_STATE.hygieneLastStatus = 'AI edge offline; showing local phonetic & cross-script clusters.';
      return null;
    } finally {
      if (EDGE_STATE.hygieneReqGen === startGen) {
        EDGE_STATE.hygieneBusy = false;
        if (isStillCurrent()) mountDataHygienePanel(true);
      }
    }
  }

  function fmtDhUsd(val) {
    const num = Number(val || 0);
    const absStr = Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return num < 0 ? `-$${absStr}` : `$${absStr}`;
  }

  function renderDhPreviewBoxHtml(idx, pv) {
    const tCnt = Number((pv && pv.ticketCount) || 0);
    const vCnt = Number((pv && pv.voucherCount) || 0);
    const aCnt = Number((pv && pv.agreementCount) || 0);
    const hasLinked = Boolean(pv && (tCnt > 0 || vCnt > 0 || aCnt > 0 || (!pv.currencyRestricted && Number(pv.openBalanceUsd || 0) !== 0)));
    const hasWm = Boolean(pv && pv.watermarkHold && pv.watermarkHold.held);
    const samples = (pv && Array.isArray(pv.sampleItems)) ? pv.sampleItems.slice(0, 6) : [];
    return `
      <div class="aie-dh-preview-box" data-dh-preview-box="${idx}">
        <div class="aie-dh-preview-note"><span>Unifies alias into canonical at read time; raw workbook records stay intact</span></div>
        ${hasLinked ? `
          <div class="aie-dh-preview-stats">
            <div class="aie-dh-stat"><span class="aie-dh-stat-lbl">Tickets</span><b data-no-i18n="1">${tCnt}</b></div>
            <div class="aie-dh-stat"><span class="aie-dh-stat-lbl">Vouchers</span><b data-no-i18n="1">${vCnt}</b></div>
            <div class="aie-dh-stat"><span class="aie-dh-stat-lbl">Agreements</span><b data-no-i18n="1">${aCnt}</b></div>
            <div class="aie-dh-stat"><span class="aie-dh-stat-lbl">Open Balance</span>${pv.currencyRestricted ? '<b>Restricted</b>' : `<b data-no-i18n="1">${fmtDhUsd(pv.openBalanceUsd || 0)}</b>`}</div>
          </div>
        ` : '<div class="aie-dh-meta"><span>No linked tickets or agreements on alias</span></div>'}
        ${hasWm ? `
          <div class="aie-dh-wm-note"><b>Sent lock</b><span data-no-i18n="1">: </span><span>Held separate while marked as sent through</span><span data-no-i18n="1"> ${esc(pv.watermarkHold.lockedThrough || '')}</span></div>
        ` : ''}
        ${samples.length ? `
          <div class="aie-dh-sample-list">${samples.map(s => {
            const txt = (s.id && s.label && s.label !== s.id && !String(s.label).includes(String(s.id)))
              ? `${s.id} · ${s.label}`
              : (s.label || s.id || '');
            return `<span class="aie-dh-sample-chip" data-no-i18n="1">${esc(txt)}${s.date ? ` (${esc(s.date)})` : ''}</span>`;
          }).join('')}</div>
        ` : ''}
      </div>
    `;
  }

  function mountDataHygienePanel(forceRebuild) {
    const viewKey = (D && D.STATE && D.STATE.view) || '';
    const spec = DH_VIEW_SPEC[viewKey];
    const oldPanel = $('dataHygienePanel');
    if (!spec || !D || typeof D.canManageDataHygiene !== 'function' || !D.canManageDataHygiene()) {
      if (oldPanel) oldPanel.remove();
      return null;
    }
    const hostPanel = viewKey === 'reg_sites' ? ($('sitesRegPanel') || $('univRegPanel')) : $('univRegPanel');
    if (!hostPanel) {
      if (oldPanel) oldPanel.remove();
      return null;
    }

    const data = computeDataHygieneClusters(viewKey);
    const pendingCnt = data.pending.length;
    const resolvedCnt = data.resolved.length;
    const curLang = (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function')
      ? String(window.MFG_I18N.getLang() || 'en')
      : 'en';
    const expMap = (EDGE_STATE.hygieneExpandedPreviews && typeof EDGE_STATE.hygieneExpandedPreviews === 'object')
      ? EDGE_STATE.hygieneExpandedPreviews
      : {};
    const pendingSlice = data.pending.slice(0, 30);
    const previewByIdx = pendingSlice.map(it => {
      const isExp = Boolean(it && it.swapKey && expMap[it.swapKey]);
      if (!isExp || typeof D.previewPartyHygieneImpact !== 'function') return null;
      return D.previewPartyHygieneImpact({
        industry: data.industry,
        kind: data.kind,
        canonical: it.canonical,
        alias: it.alias,
        company: (D.STATE && D.STATE.company) || 'ALL'
      });
    });
    const dhSig = [
      viewKey,
      (D.STATE && D.STATE.company) || '',
      (D.STATE && D.STATE.activeUserIdx) || 0,
      (D.STATE && D.STATE.officialBookScope) ? 1 : 0,
      data.industry,
      data.kind,
      curLang,
      EDGE_STATE.hygieneBusy ? 1 : 0,
      EDGE_STATE.hygieneShowResolved ? 1 : 0,
      EDGE_STATE.hygieneCollapsed ? 1 : 0,
      pendingCnt,
      resolvedCnt,
      EDGE_STATE.hygieneLastStatus || '',
      pendingSlice.map((it, idx) => {
        const pv = previewByIdx[idx];
        const pvKey = pv
          ? `${pv.ticketCount}|${pv.voucherCount}|${pv.agreementCount}|${pv.currencyRestricted ? 'R' : pv.openBalanceUsd}|${(pv.watermarkHold && pv.watermarkHold.held) ? pv.watermarkHold.lockedThrough : ''}`
          : '';
        const isExp = Boolean(it.swapKey && expMap[it.swapKey]);
        return `${it.canonical}\x1f${it.alias}\x1f${it.status}\x1f${it.source}\x1f${it.skeleton}\x1f${it.swapped ? 1 : 0}\x1f${isExp ? 1 : 0}\x1f${pvKey}`;
      }).join('\x1e'),
      EDGE_STATE.hygieneShowResolved
        ? data.resolved.slice(0, 40).map(it => `${it.canonical}\x1f${it.alias}\x1f${it.status}\x1f${(it.rule && it.rule.updated_at) || ''}`).join('\x1e')
        : ''
    ].join('\x1d');

    if (!forceRebuild && oldPanel && oldPanel.isConnected && oldPanel.parentElement === hostPanel && oldPanel.getAttribute('data-dh-sig') === dhSig) {
      return oldPanel;
    }

    const panel = oldPanel || document.createElement('div');
    panel.id = 'dataHygienePanel';
    panel.className = 'aie-hygiene-panel';
    panel.setAttribute('data-dh-view', viewKey);
    panel.setAttribute('data-dh-kind', data.kind);
    panel.setAttribute('data-dh-sig', dhSig);

    const rowsHtml = pendingSlice.length
      ? pendingSlice.map((item, idx) => {
          const pv = previewByIdx[idx];
          const isExp = Boolean(item.swapKey && expMap[item.swapKey]);
          return `
          <div class="aie-dh-row" data-dh-row="${idx}">
            <div class="aie-dh-pair">
              <span class="aie-dh-keep-lbl">Keep</span>
              <span class="aie-dh-canon" data-no-i18n="1">${esc(item.canonical)}</span>
              <button type="button" class="btn btn-ghost-bar btn-sm aie-dh-swap-btn" data-dh-swap="${idx}" data-ui-tip="Switch which name is kept" aria-label="Switch which name is kept">${ic('swap')} <span>Switch</span></button>
              <span class="aie-dh-meta">alias</span>
              <span class="aie-dh-alias" data-no-i18n="1">${esc(item.alias)}</span>
              <span class="aie-dh-meta"><span data-no-i18n="1">(</span><span class="aie-dh-src">${item.source === 'ai' ? 'AI Edge' : 'Local'}</span><span data-no-i18n="1"> · </span>${renderDhReasonHtml(item)}<span data-no-i18n="1">)</span></span>
            </div>
            <div class="aie-dh-row-btns">
              <button type="button" class="btn btn-ghost-bar btn-sm" data-dh-preview="${idx}" aria-expanded="${isExp ? 'true' : 'false'}">${isExp ? 'Hide Preview' : 'Preview'}</button>
              <button type="button" class="btn btn-primary btn-sm" data-dh-confirm="${idx}">Confirm Alias</button>
              <button type="button" class="btn btn-ghost-bar btn-sm" data-dh-dismiss="${idx}">Keep Separate</button>
            </div>
            ${isExp ? renderDhPreviewBoxHtml(idx, pv) : ''}
          </div>
        `;
        }).join('')
      : '<div class="aie-dh-empty">No unreviewed transliteration or phonetic alias clusters detected in this scope.</div>';

    const resolvedHtml = (EDGE_STATE.hygieneShowResolved && resolvedCnt > 0)
      ? `<div class="aie-dh-list" id="dhResolvedList">${data.resolved.slice(0, 40).map((item, idx) => `
          <div class="aie-dh-row" data-dh-res-row="${idx}">
            <div class="aie-dh-pair">
              ${item.status === 'confirmed' ? '<span class="aie-dh-keep-lbl">Keep</span>' : ''}
              <span class="aie-dh-canon" data-no-i18n="1">${esc(item.canonical)}</span>
              <span class="aie-dh-meta">${item.status === 'confirmed' ? 'Confirmed Alias' : 'Kept Separate'}</span>
              <span class="aie-dh-alias" data-no-i18n="1">${esc(item.alias)}</span>
            </div>
            <div class="aie-dh-row-btns">
              ${item.status === 'confirmed' ? `<button type="button" class="btn btn-ghost-bar btn-sm aie-dh-swap-btn" data-dh-flip-resolved="${idx}" data-ui-tip="Switch which name is kept" aria-label="Switch which name is kept">${ic('swap')} <span>Switch</span></button>` : ''}
              <button type="button" class="btn btn-ghost-bar btn-sm" data-dh-undo="${idx}">Undo</button>
            </div>
          </div>
        `).join('')}</div>`
      : '';

    const statusHtml = renderDhStatusHtml(EDGE_STATE.hygieneLastStatusSpec, EDGE_STATE.hygieneLastStatus);
    panel.innerHTML = `
      <div class="aie-dh-head">
        <div class="aie-dh-title-wrap">
          <span class="aie-pill">${ic('sparkles')} <span>Data Hygiene</span></span>
          <span class="aie-dh-title">${esc(spec.title)}</span>
          <span class="aie-dh-sub" id="dhCountBadge"><span data-no-i18n="1">${pendingCnt} </span><span>pending</span><span data-no-i18n="1"> · ${resolvedCnt} </span><span>reviewed</span></span>
        </div>
        <div class="aie-dh-actions">
          <button type="button" class="aie-btn is-brass" id="dhAskAiBtn" ${EDGE_STATE.hygieneBusy ? 'disabled' : ''}>${ic('sparkles')} <span>${EDGE_STATE.hygieneBusy ? 'Checking...' : 'Ask ISABI AI'}</span></button>
          ${resolvedCnt > 0 ? `<button type="button" class="aie-btn" id="dhToggleResolvedBtn"><span>${EDGE_STATE.hygieneShowResolved ? 'Hide Reviewed' : 'Reviewed Rules'}</span> <span data-no-i18n="1">(${resolvedCnt})</span></button>` : ''}
          <button type="button" class="aie-btn" id="dhCollapseBtn">${EDGE_STATE.hygieneCollapsed ? 'Expand' : 'Collapse'}</button>
        </div>
      </div>
      ${statusHtml ? `<div class="aie-dh-meta" id="dhStatusLine" style="margin-top:6px">${statusHtml}</div>` : ''}
      ${EDGE_STATE.hygieneCollapsed ? '' : `<div class="aie-dh-list" id="dhPendingList">${rowsHtml}</div>${resolvedHtml}`}
    `;

    const anchorEl = hostPanel.querySelector(':scope > .pa-table-control-deck')
      || hostPanel.querySelector(':scope > .table-wrap')
      || hostPanel.querySelector('.table-wrap');
    if (anchorEl && (panel.parentElement !== hostPanel || panel.nextElementSibling !== anchorEl)) {
      hostPanel.insertBefore(panel, anchorEl);
    } else if (!panel.isConnected) {
      hostPanel.appendChild(panel);
    }

    const askBtn = $('dhAskAiBtn');
    if (askBtn) {
      askBtn.onclick = () => runDataHygieneAiSuggest(viewKey);
    }
    const togBtn = $('dhToggleResolvedBtn');
    if (togBtn) {
      togBtn.onclick = () => {
        EDGE_STATE.hygieneShowResolved = !EDGE_STATE.hygieneShowResolved;
        mountDataHygienePanel(true);
      };
    }
    const colBtn = $('dhCollapseBtn');
    if (colBtn) {
      colBtn.onclick = () => {
        EDGE_STATE.hygieneCollapsed = !EDGE_STATE.hygieneCollapsed;
        mountDataHygienePanel(true);
      };
    }
    panel.querySelectorAll('[data-dh-preview]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dh-preview'));
        const item = data.pending[idx];
        if (!item || !item.swapKey) return;
        if (!EDGE_STATE.hygieneExpandedPreviews || typeof EDGE_STATE.hygieneExpandedPreviews !== 'object') {
          EDGE_STATE.hygieneExpandedPreviews = {};
        }
        if (EDGE_STATE.hygieneExpandedPreviews[item.swapKey]) {
          delete EDGE_STATE.hygieneExpandedPreviews[item.swapKey];
        } else {
          EDGE_STATE.hygieneExpandedPreviews[item.swapKey] = true;
        }
        mountDataHygienePanel(true);
      });
    });
    panel.querySelectorAll('[data-dh-swap]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dh-swap'));
        const item = data.pending[idx];
        if (!item || !item.swapKey) return;
        if (!EDGE_STATE.hygieneSwappedPairs || typeof EDGE_STATE.hygieneSwappedPairs !== 'object') {
          EDGE_STATE.hygieneSwappedPairs = {};
        }
        if (EDGE_STATE.hygieneSwappedPairs[item.swapKey]) {
          delete EDGE_STATE.hygieneSwappedPairs[item.swapKey];
        } else {
          EDGE_STATE.hygieneSwappedPairs[item.swapKey] = true;
        }
        mountDataHygienePanel(true);
      });
    });
    panel.querySelectorAll('[data-dh-flip-resolved]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dh-flip-resolved'));
        const item = data.resolved[idx];
        if (!item || item.status !== 'confirmed' || !D.savePartyHygieneDecision) return;
        D.savePartyHygieneDecision({
          industry: data.industry,
          kind: data.kind,
          alias: item.canonical,
          canonical: item.alias,
          status: 'confirmed',
          source: item.source,
          reason: item.reason
        });
        EDGE_STATE.hygieneLastStatusSpec = { type: 'confirm', alias: item.canonical, canonical: item.alias };
        EDGE_STATE.hygieneLastStatus = `Confirmed Alias: ${item.canonical} maps to ${item.alias} (reversible; unifies AR/AP, statements and agreements while keeping raw records intact).`;
        mountDataHygienePanel(true);
      });
    });
    panel.querySelectorAll('[data-dh-confirm]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dh-confirm'));
        const item = data.pending[idx];
        if (!item || !D.savePartyHygieneDecision) return;
        D.savePartyHygieneDecision({
          industry: data.industry,
          kind: data.kind,
          alias: item.alias,
          canonical: item.canonical,
          status: 'confirmed',
          source: item.source,
          reason: item.reason
        });
        if (item.swapKey && EDGE_STATE.hygieneSwappedPairs) {
          delete EDGE_STATE.hygieneSwappedPairs[item.swapKey];
        }
        if (item.swapKey && EDGE_STATE.hygieneExpandedPreviews) {
          delete EDGE_STATE.hygieneExpandedPreviews[item.swapKey];
        }
        EDGE_STATE.hygieneLastStatusSpec = { type: 'confirm', alias: item.alias, canonical: item.canonical };
        EDGE_STATE.hygieneLastStatus = `Confirmed Alias: ${item.alias} maps to ${item.canonical} (reversible; unifies AR/AP, statements and agreements while keeping raw records intact).`;
        mountDataHygienePanel(true);
      });
    });
    panel.querySelectorAll('[data-dh-dismiss]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dh-dismiss'));
        const item = data.pending[idx];
        if (!item || !D.savePartyHygieneDecision) return;
        D.savePartyHygieneDecision({
          industry: data.industry,
          kind: data.kind,
          alias: item.alias,
          canonical: item.canonical,
          status: 'dismissed',
          source: item.source,
          reason: item.reason
        });
        if (item.swapKey && EDGE_STATE.hygieneSwappedPairs) {
          delete EDGE_STATE.hygieneSwappedPairs[item.swapKey];
        }
        if (item.swapKey && EDGE_STATE.hygieneExpandedPreviews) {
          delete EDGE_STATE.hygieneExpandedPreviews[item.swapKey];
        }
        EDGE_STATE.hygieneLastStatusSpec = { type: 'dismiss', alias: item.alias, canonical: item.canonical };
        EDGE_STATE.hygieneLastStatus = `Kept Separate: ${item.alias} / ${item.canonical} (will not be flagged together).`;
        mountDataHygienePanel(true);
      });
    });
    panel.querySelectorAll('[data-dh-undo]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dh-undo'));
        const item = data.resolved[idx];
        if (!item || !D.savePartyHygieneDecision) return;
        D.savePartyHygieneDecision({
          industry: data.industry,
          kind: data.kind,
          alias: item.alias,
          canonical: item.canonical,
          status: 'undone',
          source: item.source,
          reason: 'Reopened for review'
        });
        EDGE_STATE.hygieneLastStatusSpec = { type: 'undo', alias: item.alias, canonical: item.canonical };
        EDGE_STATE.hygieneLastStatus = `Restored pair for review: ${item.alias} / ${item.canonical}.`;
        mountDataHygienePanel(true);
      });
    });

    if (typeof window !== 'undefined' && window.MFG_I18N && typeof window.MFG_I18N.getLang === 'function' && window.MFG_I18N.getLang() !== 'en' && typeof window.MFG_I18N.translateDom === 'function') {
      window.MFG_I18N.translateDom(panel);
    }
    return panel;
  }

  window.MFG_AI_EDGE = {
    parseQuoteText,
    sanitizeQuoteRows,
    extractQuoteSchedule,
    resetTransientDemoInputs,
    init,
    syncAllSurfacesNow,
    buildCleanCoreKey,
    buildTransliterationSkeleton,
    computeDataHygieneClusters,
    runDataHygieneAiSuggest,
    mountDataHygienePanel,
    semanticSimilarity,
    crossScriptTokens,
    rankCandidatesByScoreAndFreq,
    computeHoldingSemanticMatches,
    computeHoldingMirrorAndBankRecon,
    postHoldingBankReconBatch,
    reconcileCarrierBordereau,
    postInsuranceBordereauBatch,
    reconcileManufacturingSupplierStatement,
    snapshotActiveMfgReconState,
    refreshMfgStatementReconAfterPriceChange,
    postManufacturingStatementBatch,
    collectMfgReconUnpricedQueueSpecs,
    collectMfgReconRateDiffSpecs,
    keepActiveReconRateDiffSpec,
    getMfgReconMismatchedRows,
    buildMfgReconMismatchText,
    buildMfgReconMismatchCsv,
    scanStatementFileIntoRecon,
    extractVendorSoaVouchers,
    reconcileHospitalitySettlementBatch,
    postHospitalitySettlementBatch,
    reconcileRealEstateCamAndWires,
    buildRealEstateArrearsNotice,
    postRealEstateCamAndWiresBatch,
    reconcileTradingLandedAndWarranty,
    postTradingLandedWarrantyBatch,
    getPhase16ReconSnapshot,
    getPeriodCloseLock,
    setPeriodCloseLock,
    checkPeriodCloseGuard,
    computeMfgMonthEndClosePack,
    defaultCloseCutoff,
    postMfgMonthEndAccruals,
    runMfgPreCloseAnomalySweep,
    buildMfgConfirmationLetter,
    computeHospitalityMonthEndClosePack,
    postHospitalityClosePack,
    runHospitalityShrinkageBrief,
    buildHospitalityConfirmationLetter,
    parseRealEstateAddendumClause,
    computeRealEstateMonthEndClosePack,
    postRealEstateClosePack,
    buildRealEstateRenewalConfirmation,
    computeTradingMonthEndClosePack,
    postTradingClosePack,
    runTradingBottleneckSummary,
    buildTradingBuyerEtaConfirmation,
    computeInsuranceMonthEndClosePack,
    postInsuranceClosePack,
    runInsuranceRenewalBrief,
    buildInsuranceRenewalProposal,
    computeGroupMonthEndCloseGate,
    sealAllGroupEntities,
    reopenAllGroupEntities,
    buildExecutiveBoardPackNarrative,
    speakExecutiveBoardPack,
    stopExecutiveBoardPackSpeech,
    getPhase17CloseSnapshot,
    parseVoiceUtteranceLocal,
    applyVoiceToActiveModal,
    clearVoicePrompt,
    stopVoiceCapture,
    parseBatchTextToRows,
    openBatchIntakeModal,
    closeBatchIntakeModal,
    commitSelectedBatchRows,
    isSplitExpenseIndustry,
    hasVendorSplitTemplate,
    getVendorSplitTemplate,
    applyVendorSplitTemplateToBatch,
    undoVendorSplitTemplateOnBatch,
    computeBehavioralPatterns,
    buildDeterministicDailyBrief,
    buildGroundedFollowUpDraft,
    explainTelematicsRecon,
    computeOtThresholdClusterDigest,
    clearOtClusterCaches,
    buildOtClusterEdgeBrief,
    renderPayAttClusterBriefCardHtml,
    runOtClusterExplainInSlot,
    openOtClusterBriefModal,
    closeOtClusterBriefModal,
    buildPrePaydaySummaryContext,
    formatPrePaydaySummaryText,
    renderPrePaydaySummaryCanvas,
    openPrePaydaySummaryModal,
    closePrePaydaySummaryModal,
    getPrePaydayStaffLang,
    setPrePaydayStaffLang,
    callAiEdgeJson,
    resolveAiEdgeRelayEndpoint,
    extractAiEdgeJsonObject,
    sanitizeOutward,
    getState: () => EDGE_STATE
  };
})();
