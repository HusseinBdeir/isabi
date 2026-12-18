/**
 * ISABI Systems — Cloudflare D1 Relational SQLite + R2 Object Vault Engine
 * Full ACID multi-entity ledger, server-side RLS, optimistic CAS sync,
 * cross-network Phone QR Scan relay, and R2/D1 binary attachment vault.
 */

import {
  buildSessionCookie,
  canAccessCompany,
  canAccessGeoIndustrySession,
  canAccessSentinelScope,
  canEnrolStaffBiometricsSession,
  canEnterSite,
  canManageUsersSeat,
  canReadStaffBiometricCompany,
  canonEntityKey,
  canonGeoIndustryKey,
  canReviewSentinelsSession,
  canWriteGeoConfigSession,
  canWriteStaffBiometricCompany,
  canWriteWorkSchedulesSession,
  checkD1RateLimit,
  checkSlidingRateLimit,
  clearSessionCookie,
  extractRequestSession,
  getSessionWritePerms,
  hashClientIp,
  hasVerifiedHeaderSession,
  hashSeatPin,
  isBrowserTrustRequired,
  isHashedPin,
  isOwnerOrFullGroupSession,
  isWeakPin,
  jsonResponse,
  mintDriverGateToken,
  parseAllowedCompanies,
  signEdgeSession,
  verifyActiveEdgeSession,
  verifyBrowserTrustCookie,
  verifyDriverGateToken,
  verifySeatPin,
  isSeatPreviewSessionRow,
  SEAT_PREVIEW_TTL_SEC,
  getSessionSeatLens
} from './security.js';
import { collectLegacyCandidates, scheduleLegacyIdHits, takeMfgLegacySignals } from './legacy_ids.js';
import { DEPLOYED_SHELL_VER } from './deployed_shell.js';
import { isWebPushConfigured, sendOverrideRequestPush } from './approval_push.js';
import { attachUserPasskeysMeta, clearStepUpReceipt, verifyPasskeyOverrideAssertion, writeStepUpReceipt } from './webauthn.js';
import { issueDeviceProof, isTotpEligibleSeat, ensureTotpSchema, attachUserTotpMeta, clearPendingTotpSetup, verifyTotpOverrideCode } from './totp.js';
import {
  browserHasActiveEmployeeGrant,
  cancelOtherBrowserRequests,
  closeBrowserRecovery,
  describeEmployeeSessionGrant,
  employeeDeviceRequiredResponse,
  employeeGateBlockResponse,
  findEmployeeGrant,
  forgetEmployeeSession,
  grantSessionTtlSec,
  recordEmployeeGrantSession,
  resolveEmployeeGate,
  signInUnavailableResponse
} from './employee_device.js';
import { validateBase64MediaDataUrl } from './gemini.js';
import { recordStoreSave } from './save_log.js';
import { invalidateMapsUsageMemCache, MAPS_QUOTA_RULE_IDS } from './google_maps.js';
import {
  ROW_SYNC_AUDIT_AFTER,
  ROW_SYNC_AUDIT_TARGET,
  ROW_SYNC_MAX_DELTA_ROWS,
  ROW_SYNC_SCOPED_SCAN_ROWS,
  ROW_SYNC_SHAPE_VER,
  anchorOfText,
  rowAuditReportCounts,
  beginRowIndexPatch,
  buildRowDelta,
  dropRepeatedRowIds,
  elideTrailsInDoc,
  ensureRowSyncSchema,
  ensureRowIndexCurrent,
  finishRowIndexPatch,
  noteRowAuditResult,
  readRowMeta,
  rehydrateTrails,
  rowMetaOf,
  rowMetaStmt,
  rowSumsOf,
  rowSyncElides,
  rowSyncServing,
  sessionScopeSig,
  topEtagsOf,
  withoutTrail
} from './row_sync.js';
import {
  ROW_STORE_CHECK_TARGET,
  cutoverToRows,
  forgetRowStoreMemo,
  isRowsHead,
  linesOfDoc,
  noteRowsFellBack,
  readRowStoreState,
  readRowsForRestore,
  readRowsMasterDoc,
  resetRowStoreCounters,
  rowsGlanceOf,
  rowsGlanceStmts,
  setRowStoreMode,
  shadowAfterSave,
  writeRowsMasterDoc
} from './row_store.js';

export const ALLOWED_TABLES = new Set([
  'sales_tickets', 'raw_purchases', 'fuel_intakes', 'fuel_malfunctions',
  'expenses', 'expense_items', 'recurring_expenses',
  'customer_receipts', 'supplier_payments', 'salary_payments', 'salaries',
  'price_rules', 'vat_invoices', 'credit_terms',
  'customers', 'suppliers', 'products', 'items',
  'sites', 'regions', 'uoms', 'product_types',
  'equipment', 'company_equipment', 'equipment_defects', 'equipment_repairs',
  'repair_items', 'equipment_oil_logs', 'part_movements', 'warehouse_movements',
  'drivers', 'company_drivers', 'staff_members', 'staff_roles',
  'expense_categories', 'expense_subcategories',
  'employments', 'attendance', 'work_shifts', 'staff_assignments',
  'freelance_entries', 'logistics_allowances', 'overtime_rates',
  'external_movements', 'loans', 'loan_settlements', 'conversions',
  'jv_partnerships', 'jv_distributions', 'daily_totals', 'documents',
  'fx_rates', 'vat_rates', 'currencies', 'gl_accounts'
]);

export const USER_WRITABLE_TABLES = new Set(
  Array.from(ALLOWED_TABLES).filter(t => t !== 'users')
);

export const UNIVERSAL_UNIQUE_TABLES = new Set([
  'customers', 'suppliers', 'products', 'items', 'product_types', 'uoms',
  'sites', 'regions', 'equipment', 'drivers', 'staff_roles',
  'expense_categories', 'expense_subcategories', 'currencies', 'gl_accounts'
]);
const IND_PARTITIONED_UNIV_TABLES = new Set(['sites', 'regions', 'customers', 'suppliers']);
export const GLOBAL_RATE_TABLES = new Set(['fx_rates', 'vat_rates']);

// Map customRecords short keys to canonical SQL table names
const CR_KEY_TO_TABLE = {
  receipts: 'customer_receipts',
  settlements: 'supplier_payments',
  salaries: 'salary_payments'
};

// Till close rows that the gate till endpoint totals from the tills' own sales (kiosk_verify.js, bucket
// hsp_pos, ids POS-<SITE>-<yyyymmdd>-<6 hex>) are owned by the server. A copy held by a Command Center
// client is never written back over them, whatever its rev: the next till batch would only re-total a
// row the client had changed, and a stale copy could roll the totals back.
// The same holds for the venue revenue rows the endpoint posts from till sales once a resort's posting
// date is set (bucket hsp_revenue, ids HSP-REV-POS-<SITE>-<yyyymmdd>-<6 hex>).
export function isServerOwnedCustomRow(bucket, rowId) {
  // Upper-cased first: the Command Center voids by upper-cased id, so a lowercase twin would hide the till row.
  const id = String(rowId || '').trim().toUpperCase();
  if (bucket === 'hsp_pos') return /^POS-[A-Z0-9_-]{1,64}-\d{8}-[0-9A-F]{6}$/.test(id);
  if (bucket === 'hsp_revenue') return /^HSP-REV-POS-[A-Z0-9_-]{1,64}-\d{8}-[0-9A-F]{6}$/.test(id);
  if (bucket === 'hsp_vat') return /^HSP-VAT-POS-[A-Z0-9_-]{1,64}-\d{8}-[0-9A-F]{6}$/.test(id);
  if (bucket === 'hsp_folio_charges') return /^HSP-FOLIO-POS-[A-Z0-9_-]{1,64}-[A-Z0-9_-]{1,64}$/.test(id);
  // Phase 5: outlet stock depletion re-totalled from the till, and blind counts taken on a till.
  if (bucket === 'hsp_inv_depletion') return /^HSP-DEPL-POS-[A-Z0-9_-]{1,64}-\d{8}-[0-9A-F]{6}$/.test(id);
  if (bucket === 'hsp_inv_counts') return /^HSP-CNT-POS-[A-Z0-9_-]{1,64}-[A-Z0-9]{6,40}$/.test(id);
  return false;
}

// Row edits and workflow patches are keyed "<prefix>::<bucket>::<row id>" (or by the row id alone). One that
// targets a server-owned till close row is not stored either, so it cannot restate the till's totals.
// Case is ignored: the Command Center upper-cases row ids when it applies a void, so a lowercase key or a
// primaryId naming a till row must be refused just the same.
const SERVER_OWNED_ROW_ID_RE_EDGE = /^(?:(?:HSP-REV-|HSP-VAT-|HSP-DEPL-)?POS-[A-Z0-9_-]{1,64}-\d{8}-[0-9A-F]{6}|HSP-FOLIO-POS-[A-Z0-9_-]{1,64}-[A-Z0-9_-]{1,64}|HSP-CNT-POS-[A-Z0-9_-]{1,64}-[A-Z0-9]{6,40})$/i;
export function isServerOwnedRowEditKey(editKey, editVal) {
  if (/(^|::)(?:(?:HSP-REV-|HSP-VAT-|HSP-DEPL-)?POS-[A-Z0-9_-]{1,64}-\d{8}-[0-9A-F]{6}|HSP-FOLIO-POS-[A-Z0-9_-]{1,64}-[A-Z0-9_-]{1,64}|HSP-CNT-POS-[A-Z0-9_-]{1,64}-[A-Z0-9]{6,40})$/i.test(String(editKey || ''))) return true;
  if (editVal && typeof editVal === 'object' && editVal.primaryId != null && typeof editVal.primaryId !== 'string') return true;
  const pid = editVal && typeof editVal === 'object' ? String(editVal.primaryId || '').trim() : '';
  return Boolean(pid && SERVER_OWNED_ROW_ID_RE_EDGE.test(pid));
}

// Sent statement marks and the Owner's Rate Changes marks: who may change them (owner 2026-11-21).
// Same rule as the app (setStatementWatermark / clearStatementWatermark / canViewRateChanges) and as
// _guarded_workflow_mark_error in isabi-app/server.py. Checked only when a write changes the mark.
const STMT_SENT_MARK_RE = /^WF::statement_watermark::/i;
const RATE_CHANGE_OWNER_MARK_RE = /^WF::rate_change_(?:review|settings)::/i;
const NIGHT_CASH_HANDOVER_MARK_PREFIX_RE = /^WF::night_cash_handover::/i;
const NIGHT_CASH_HANDOVER_MARK_RE = /^WF::night_cash_handover::([a-z0-9_-]+)::([^:]+)::(\d{4}-\d{2}-\d{2})$/i;

export function isGuardedWorkflowMarkKey(editKey) {
  const k = String(editKey || '');
  return STMT_SENT_MARK_RE.test(k) || RATE_CHANGE_OWNER_MARK_RE.test(k) || NIGHT_CASH_HANDOVER_MARK_PREFIX_RE.test(k);
}

// The app reads `cleared` and `voided` as JavaScript truthy values (statementLockIndex): so does this check
function stmtMarkActiveThrough(obj) {
  if (!obj || typeof obj !== 'object' || obj.voided || obj.cleared) return '';
  const d = String(obj.confirmed_through || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
}

// What a mark locks: the party, its type, the industry and the company (the app files a mark under these fields,
// not under its key). Compared exactly as the app's norm() reads them (trim, lower case, inner spacing kept), so a
// re-mark that only re-types the company's case matches and any other difference counts as another party.
function stmtMarkIdentity(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const n = v => String(v == null ? '' : v).trim().toLowerCase();
  const co = n(o.company);
  const allCo = !co || co === 'all' || co === 'group' || co === 'all companies' || co === 'consolidated' || co === 'manufacturing-group' || /group$/.test(co);
  return [n(o.party_name), n(o.party_type) === 'supplier' ? 'supplier' : 'customer', n(o.industry) || 'manufacturing', allCo ? 'all' : co].join('|');
}

function stmtMarkAliases(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const raw = Array.isArray(o.merged_aliases) ? o.merged_aliases : [];
  return new Set(raw.map(x => String(x == null ? '' : x).trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean));
}

function stmtMarkAliasesDropped(prevObj, nextObj) {
  const prevA = stmtMarkAliases(prevObj);
  if (!prevA.size) return false;
  const nextA = stmtMarkAliases(nextObj);
  for (const a of prevA) {
    if (!nextA.has(a)) return true;
  }
  return false;
}

function stmtMarkAliasThroughLowered(prevObj, nextObj, prevThrough, nextThrough) {
  const prevA = stmtMarkAliases(prevObj);
  if (!prevA.size) return false;
  const normMap = (rawM, fb) => {
    const out = {};
    if (rawM && typeof rawM === 'object' && !Array.isArray(rawM)) {
      for (const [k, v] of Object.entries(rawM)) {
        const nk = String(k == null ? '' : k).trim().toLowerCase().replace(/\s+/g, ' ');
        const dv = String(v == null ? '' : v).slice(0, 10);
        if (nk && /^\d{4}-\d{2}-\d{2}$/.test(dv)) {
          out[nk] = fb && dv > fb ? fb : dv;
        }
      }
    }
    return out;
  };
  const pm = normMap(prevObj && prevObj.merged_alias_through, prevThrough);
  const nm = normMap(nextObj && nextObj.merged_alias_through, nextThrough);
  for (const a of prevA) {
    const pDt = pm[a] || prevThrough;
    const nDt = nm[a] || nextThrough;
    if (pDt && (!nDt || nDt < pDt)) return true;
  }
  return false;
}

// '' when the seat may make this change to the mark, else the refusal text. nextObj null = removed.
function nightCashMarkActive(obj) {
  return Boolean(obj && typeof obj === 'object' && !obj.voided && !obj.cleared && Boolean(obj.verified));
}
function _isConcreteSingleCompanyToken(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return false;
  if (s === 'all' || s === 'group' || s === 'all companies' || s === 'consolidated' || s === 'manufacturing-group' || s.endsWith('group')) return false;
  return true;
}
function nightCashMarkValid(editKey, obj) {
  const m = NIGHT_CASH_HANDOVER_MARK_RE.exec(String(editKey || ''));
  if (!m) return false;
  if (!obj || typeof obj !== 'object') return false;
  const keyCo = canonicalizeCompanyName(String(m[2] || '').trim());
  const rawCo = String(obj.company || obj.fromCo || obj.resort || obj.entity || '').trim();
  const objCo = canonicalizeCompanyName(rawCo);
  if (!_isConcreteSingleCompanyToken(keyCo) || !_isConcreteSingleCompanyToken(rawCo)) return false;
  if (objCo.toLowerCase() !== keyCo.toLowerCase()) return false;
  const dt = String(obj.date_iso || obj.date || '').slice(0, 10);
  return dt === m[3];
}
function nightCashMarkIdentity(editKey, obj) {
  const o = (obj && typeof obj === 'object') ? obj : {};
  const m = NIGHT_CASH_HANDOVER_MARK_RE.exec(String(editKey || ''));
  const ind = String(o.industry || (m ? m[1] : 'manufacturing')).trim().toLowerCase() || 'manufacturing';
  const co = canonicalizeCompanyName(String(o.company || (m ? m[2] : '')).trim()).toLowerCase();
  const dt = String(o.date_iso || o.date || (m ? m[3] : '')).slice(0, 10);
  return `${ind}|${co}|${dt}`;
}

export function guardedWorkflowMarkError(editKey, prevObj, nextObj, perms) {
  const k = String(editKey || '');
  const p = perms || {};
  if (RATE_CHANGE_OWNER_MARK_RE.test(k)) {
    return p.roleKey === 'Full Access (Owner)' ? '' : 'Only the Owner can review rate changes or change the alert amount.';
  }
  if (STMT_SENT_MARK_RE.test(k)) {
    if (!p.modifyData && !p.voidData) return 'Only a finance or supervisor seat can mark a statement as sent.';
    if (p.voidData) return '';
    const was = stmtMarkActiveThrough(prevObj);
    if (!was) return '';
    const now = nextObj ? stmtMarkActiveThrough(nextObj) : '';
    // Removing it, moving it earlier, or filing it under another party or company all free the records it locks
    if (!now || now < was || stmtMarkIdentity(prevObj) !== stmtMarkIdentity(nextObj)) {
      return 'Only a supervisor can remove a sent mark or move it to an earlier date.';
    }
    if (stmtMarkAliasesDropped(prevObj, nextObj) || stmtMarkAliasThroughLowered(prevObj, nextObj, was, now)) {
      return 'Only a supervisor can remove an included alias from a sent mark.';
    }
  }
  if (NIGHT_CASH_HANDOVER_MARK_PREFIX_RE.test(k)) {
    const canReadFin = p.readFin !== undefined
      ? Boolean(p.readFin)
      : (p.rights && p.rights.read_fin !== undefined
        ? Boolean(p.rights.read_fin)
        : (p.roleKey === 'Full Access (Owner)' || p.roleKey === 'Supervisor + Entry' || p.roleKey === 'Supervisor'));
    if ((!p.modifyData && !p.voidData) || !canReadFin) {
      return 'Only a supervisor or finance seat can mark night cash as handed over.';
    }
    if (nextObj !== null && !nightCashMarkValid(k, nextObj)) {
      return 'Night cash handover mark requires a single company and valid date.';
    }
    const wasActive = nightCashMarkActive(prevObj);
    if (!wasActive) return '';
    if (p.voidData) return '';
    const nowActive = nextObj ? nightCashMarkActive(nextObj) : false;
    const prevUsd = Number((prevObj && (prevObj.cash_usd != null ? prevObj.cash_usd : prevObj.amount_usd)) || 0) || 0;
    const nextUsd = Number((nextObj && (nextObj.cash_usd != null ? nextObj.cash_usd : nextObj.amount_usd)) || 0) || 0;
    const prevLbp = Number((prevObj && (prevObj.cash_lbp != null ? prevObj.cash_lbp : prevObj.amount_lbp)) || 0) || 0;
    const nextLbp = Number((nextObj && (nextObj.cash_lbp != null ? nextObj.cash_lbp : nextObj.amount_lbp)) || 0) || 0;
    if (
      !nowActive
      || nightCashMarkIdentity(k, prevObj) !== nightCashMarkIdentity(k, nextObj)
      || nextUsd < prevUsd - 0.005
      || nextLbp < prevLbp - 1
    ) {
      return 'Only a supervisor can undo or alter a verified night cash handover mark.';
    }
  }
  return '';
}

// /sync: a change to one of these marks the seat may not make keeps the stored mark (a new one is dropped). The
// stored mark is the D1 row and the copy in the sync document (`d1Map`, edit key -> row object): the change must pass
// against both (POST /industry_domain_store writes only the table), and the later of the two is put back.
export function enforceGuardedWorkflowMarksOnSync(incomingDoc, prevDoc, perms, d1Map = null) {
  if (!incomingDoc || typeof incomingDoc !== 'object') return incomingDoc;
  const prevIre = (prevDoc && prevDoc.industryRowEdits && typeof prevDoc.industryRowEdits === 'object') ? prevDoc.industryRowEdits : {};
  // A save that leaves the row edits out would store the document without them, and the table copy would then drop
  // every mark: for any seat but the Owner, a missing store means unchanged
  if ((!incomingDoc.industryRowEdits || typeof incomingDoc.industryRowEdits !== 'object')) {
    if ((perms || {}).roleKey === 'Full Access (Owner)') return incomingDoc;
    if (Object.keys(prevIre).length) incomingDoc.industryRowEdits = Object.assign({}, prevIre);
    else return incomingDoc;
  }
  const inc = incomingDoc.industryRowEdits;
  const dm = d1Map instanceof Map ? d1Map : new Map();
  const keys = new Set([...Object.keys(prevIre), ...Object.keys(inc), ...dm.keys()]);
  for (const ek of keys) {
    if (!isGuardedWorkflowMarkKey(ek)) continue;
    const kv = prevIre[ek] && typeof prevIre[ek] === 'object' ? prevIre[ek] : null;
    const db = dm.get(ek) || null;
    const iv = inc[ek] && typeof inc[ek] === 'object' ? inc[ek] : null;
    const bases = [db, kv].filter(Boolean);
    if (!bases.length && !iv) continue;
    if (iv && bases.length && bases.every(b => stableRowSig(b) === stableRowSig(iv))) continue;
    const refused = bases.length
      ? bases.some(b => guardedWorkflowMarkError(ek, b, iv, perms))
      : Boolean(guardedWorkflowMarkError(ek, null, iv, perms));
    if (!refused) continue;
    const keep = bases.length ? pickSyncBase(db, kv) : null;
    if (keep) inc[ek] = keep;
    else delete inc[ek];
  }
  return incomingDoc;
}

// The same, reading the D1 rows of every guarded key first
export async function enforceGuardedWorkflowMarksOnSyncDb(db, incomingDoc, prevDoc, perms) {
  const d1Map = new Map();
  if (db && incomingDoc && typeof incomingDoc === 'object') {
    try {
      const res = await db.prepare("SELECT edit_key, voided, payload_json FROM industry_row_edits WHERE edit_key LIKE 'WF::statement_watermark::%' OR edit_key LIKE 'WF::rate_change_%' OR edit_key LIKE 'WF::night_cash_handover::%'").all();
      for (const r of (res && res.results) || []) {
        const ek = String(r.edit_key || '');
        if (!isGuardedWorkflowMarkKey(ek)) continue;
        const obj = safeJsonParse(r.payload_json, {});
        if (Number(r.voided || 0)) obj.voided = true;
        d1Map.set(ek, obj);
      }
    } catch (_) {}
  }
  return enforceGuardedWorkflowMarksOnSync(incomingDoc, prevDoc, perms, d1Map);
}

function createPurgeOverrideAccumulator() {
  const list = [];
  const bareSeen = new Set();
  const timedBest = new Map();
  const parse = (rawItem) => {
    const s = String(rawItem || '').trim();
    if (!s || !LEGACY_PURGED_ENTRY_RE.test(s)) return null;
    const atIdx = s.indexOf('@');
    if (atIdx < 0) return { s, base: s, ms: 0, bare: true };
    const ms = _purgeStampMs(s.slice(atIdx + 1));
    if (!ms) return null;
    return { s, base: s.slice(0, atIdx), ms, bare: false };
  };
  return {
    parse,
    wouldSkip(parsed) {
      if (!parsed) return true;
      if (parsed.bare) return bareSeen.has(parsed.s);
      const prevEntry = timedBest.get(parsed.base);
      return Boolean(prevEntry && parsed.ms <= prevEntry.ms);
    },
    pushParsed(parsed) {
      if (!parsed) return false;
      if (parsed.bare) {
        if (bareSeen.has(parsed.s)) return false;
        bareSeen.add(parsed.s);
        list.push(parsed.s);
        return true;
      }
      const prevEntry = timedBest.get(parsed.base);
      if (!prevEntry) {
        timedBest.set(parsed.base, { idx: list.length, ms: parsed.ms });
        list.push(parsed.s);
        return true;
      }
      if (parsed.ms > prevEntry.ms) {
        list[prevEntry.idx] = null;
        prevEntry.idx = list.length;
        prevEntry.ms = parsed.ms;
        list.push(parsed.s);
        return true;
      }
      return false;
    },
    finalize(limit = 2000) {
      const active = list.filter(Boolean);
      return active.length > limit ? active.slice(-limit) : active;
    }
  };
}

// The store's minShellVer is a floor: every push stamps the pusher's own shell version, so an older device would
// otherwise lower it again and the devices reading after it would never be nudged to update. Keep the higher value,
// capped at the shell this deploy serves (DEPLOYED_SHELL_VER): any seat can push, so without the cap one bad value
// (say 9999.0) would stick for good; with it, a stored value above the deployed shell comes back down on the next
// push and is never served (capMinShellVerForRead).
const SHELL_VER_RE = /^\d{1,4}(?:\.\d{1,6}){0,3}$/;
export const MIN_SYNC_SHELL_VER = '19.6.582';
export function compareShellVer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}
export function effectiveMinSyncShellVer(ceiling = DEPLOYED_SHELL_VER) {
  const cap = SHELL_VER_RE.test(String(ceiling || '')) ? String(ceiling) : '';
  if (cap && compareShellVer(MIN_SYNC_SHELL_VER, cap) > 0) return cap;
  return MIN_SYNC_SHELL_VER;
}
export function effectiveMinSyncShellVerForDoc(doc = null, ceiling = DEPLOYED_SHELL_VER) {
  let floorVer = MIN_SYNC_SHELL_VER;
  const docVer = (doc && typeof doc === 'object' && SHELL_VER_RE.test(String(doc.minSyncShellVer || '').trim()))
    ? String(doc.minSyncShellVer).trim()
    : '';
  if (docVer && compareShellVer(docVer, floorVer) > 0) floorVer = docVer;
  const cap = SHELL_VER_RE.test(String(ceiling || '')) ? String(ceiling) : '';
  if (cap && compareShellVer(floorVer, cap) > 0) return cap;
  return floorVer;
}
export function checkRequestShellVer(request, ceiling = DEPLOYED_SHELL_VER) {
  const rawVer = String((request && request.headers && request.headers.get('X-ISABI-Shell')) || '').trim();
  const minSyncVer = effectiveMinSyncShellVer(ceiling);
  if (!SHELL_VER_RE.test(rawVer) || compareShellVer(rawVer, minSyncVer) < 0) {
    return {
      ok: false,
      response: jsonResponse({
        ok: false,
        code: 'shell_outdated',
        minSyncShellVer: minSyncVer,
        receivedShellVer: rawVer,
        error: 'Please update to the latest ISABI app version before syncing changes.'
      }, 426)
    };
  }
  return { ok: true, shellVer: rawVer, minSyncShellVer: minSyncVer };
}
export function holdMinShellVer(doc, prevDoc = null, ceiling = DEPLOYED_SHELL_VER) {
  if (!doc || typeof doc !== 'object') return doc;
  const inc = SHELL_VER_RE.test(String(doc.minShellVer || '')) ? String(doc.minShellVer) : '';
  const prev = prevDoc && SHELL_VER_RE.test(String(prevDoc.minShellVer || '')) ? String(prevDoc.minShellVer) : '';
  let keep = !inc ? prev : (!prev ? inc : (compareShellVer(inc, prev) >= 0 ? inc : prev));
  const cap = SHELL_VER_RE.test(String(ceiling || '')) ? String(ceiling) : '';
  if (keep && cap && compareShellVer(keep, cap) > 0) keep = cap;
  if (keep) doc.minShellVer = keep;
  else delete doc.minShellVer;
  return doc;
}
export function holdMinSyncShellVer(doc, prevDoc = null, session = null, ceiling = DEPLOYED_SHELL_VER) {
  if (!doc || typeof doc !== 'object') return doc;
  const canRaise = Boolean(session && session.build_ticket);
  const rawInc = String(doc.minSyncShellVer || '').trim();
  const inc = (canRaise && SHELL_VER_RE.test(rawInc)) ? rawInc : '';
  const rawPrev = (prevDoc && prevDoc.minSyncShellVer) ? String(prevDoc.minSyncShellVer).trim() : '';
  const prev = SHELL_VER_RE.test(rawPrev) ? rawPrev : '';
  let keep = !inc ? prev : (!prev ? inc : (compareShellVer(inc, prev) >= 0 ? inc : prev));
  const cap = SHELL_VER_RE.test(String(ceiling || '')) ? String(ceiling) : '';
  if (keep && cap && compareShellVer(keep, cap) > 0) keep = cap;
  if (keep) doc.minSyncShellVer = keep;
  else delete doc.minSyncShellVer;
  return doc;
}
// A served copy of the store never carries a minShellVer / minSyncShellVer above the deployed shell (nothing is written).
export function capMinShellVerForRead(doc, ceiling = DEPLOYED_SHELL_VER) {
  if (doc && typeof doc === 'object') {
    if (doc.minShellVer) holdMinShellVer(doc, null, ceiling);
    if (doc.minSyncShellVer) holdMinSyncShellVer(doc, null, { build_ticket: true }, ceiling);
  }
  return doc;
}

const LEGACY_PURGED_ENTRY_RE = /^[a-z_]+:(?:(?:(?:st|rp|fi|ex|exi|oil|rc|sp|sa|at|em|ls|cv|dt)\d+|wbmalf-wtc-\d+|wbrecur-(?:wtc|bbc)-\d+|dv-(?:hld|ins)-(?:exp|sal|set|rec)-\d+)(?:-i\d+)?(?:@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)?|(?:(?:st|rp|fi|ex|exi|oil|rc|sp|sa|at|em|ls|cv|dt)_[0-9a-f]{10,16}|wbmalf-[a-z0-9-]+|wbrecur-[a-z0-9-]+|dv-(?:hld|ins|trd-(?:ka|sh))-(?:exp|sal|set|rec|rcp|ln|ls|ext|cv)-[0-9a-f]{8,16})(?:-i\d+)?@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)$/;

function _purgeStampMs(s) {
  const v = String(s || '').trim();
  if (!v) return 0;
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? v.replace(' ', 'T') + 'Z' : v);
  return Number.isFinite(ms) ? ms : 0;
}

function _recPurgeMs(r) {
  if (!r || typeof r !== 'object') return 0;
  return Math.max(
    _purgeStampMs(r.modified_at),
    _purgeStampMs(r.updated_at),
    _purgeStampMs(r.price_entered_at),
    _purgeStampMs(r.salary_entered_at),
    _purgeStampMs(r.restored_at),
    _purgeStampMs(r.voided_at),
    _purgeStampMs(r.entered_at),
    _purgeStampMs(r._updatedAt),
    _purgeStampMs(r._createdAt)
  );
}

// Removes every client copy of a server-owned row from a store document before it is stored or mirrored,
// so one client's copy never reaches the other clients through the shared store.
export function stripServerOwnedCustomRows(doc, prevDoc = null, session = null) {
  if (!doc || typeof doc !== 'object') return doc;
  const icr = doc.industryCustomRows;
  if (icr && typeof icr === 'object') {
    for (const bucket of ['hsp_pos', 'hsp_revenue', 'hsp_vat', 'hsp_folio_charges', 'hsp_inv_depletion', 'hsp_inv_counts']) {
      if (Array.isArray(icr[bucket])) {
        icr[bucket] = icr[bucket].filter(r => !(r && isServerOwnedCustomRow(bucket, String(r.id || r.code || '').trim())));
      }
    }
  }
  const ire = doc.industryRowEdits;
  if (ire && typeof ire === 'object') {
    for (const ek of Object.keys(ire)) {
      if (isServerOwnedRowEditKey(ek, ire[ek])) delete ire[ek];
    }
  }
  const isBuildTicket = Boolean(session && session.build_ticket);
  const prevKeptCopyKeys = new Set();
  if (!isBuildTicket && prevDoc && prevDoc.customRecords && typeof prevDoc.customRecords === 'object') {
    for (const pk of Object.keys(prevDoc.customRecords)) {
      const pList = prevDoc.customRecords[pk];
      if (!Array.isArray(pList)) continue;
      for (const pr of pList) {
        if (pr && pr.voided && pr.voided_by === KEPT_APP_VOID_BY_EDGE && String(pr.kept_for || '').trim() && pr.id != null) {
          const prid = String(pr.id).trim();
          if (prid) prevKeptCopyKeys.add(`${pk}:${prid}`);
        }
      }
    }
  }
  const purgeAcc = createPurgeOverrideAccumulator();
  if (Array.isArray(prevDoc && prevDoc._purgedOverrideIds)) {
    for (const item of prevDoc._purgedOverrideIds) purgeAcc.pushParsed(purgeAcc.parse(item));
  }
  if (Array.isArray(doc._purgedOverrideIds)) {
    for (const item of doc._purgedOverrideIds) {
      const parsed = purgeAcc.parse(item);
      if (!parsed) continue;
      if (!isBuildTicket && prevKeptCopyKeys.has(parsed.base)) continue;
      purgeAcc.pushParsed(parsed);
    }
  }
  const activePurged = purgeAcc.finalize(2000);
  if (activePurged.length) {
    doc._purgedOverrideIds = activePurged;
    const bareSet = new Set();
    const timedMap = new Map();
    for (const entry of doc._purgedOverrideIds) {
      const atIdx = entry.indexOf('@');
      if (atIdx < 0) bareSet.add(entry);
      else {
        const base = entry.slice(0, atIdx);
        const ms = _purgeStampMs(entry.slice(atIdx + 1));
        if (ms && (!timedMap.has(base) || ms > timedMap.get(base))) timedMap.set(base, ms);
      }
    }
    const cr = doc.customRecords;
    if (cr && typeof cr === 'object') {
      for (const k of Object.keys(cr)) {
        if (Array.isArray(cr[k])) {
          cr[k] = cr[k].filter(r => {
            if (!r || r._reopenedExplicitly) return true;
            const key = `${k}:${String(r.id == null ? '' : r.id).trim()}`;
            if (bareSet.has(key)) return false;
            if (timedMap.has(key)) return _recPurgeMs(r) > timedMap.get(key);
            return true;
          });
        }
      }
    }
  } else if (Object.prototype.hasOwnProperty.call(doc, '_purgedOverrideIds')) {
    delete doc._purgedOverrideIds;
  }
  return doc;
}

// Canonical entity display/storage names across all 6 ISABI industries (14 BHFIRMS entities)
const CANON_COMPANY_MAP = {
  wtc: 'WTC',
  'wtc (world trading & construction)': 'WTC',
  bbconstruction: 'BBConstruction',
  'bb construction': 'BBConstruction',
  bbc: 'BBConstruction',
  lionstransport: 'Lions Transport',
  'lions transport': 'Lions Transport',
  lions: 'Lions Transport',
  bdeirholding: 'Bdeir Holding',
  'bdeir holding': 'Bdeir Holding',
  'bdeir holding · consolidated jv': 'Bdeir Holding',
  blanca: 'Blanca',
  launa: 'La Una',
  'la una': 'La Una',
  palms: 'Palms',
  voile: 'Voile',
  platinum: 'Platinum',
  korriauto: 'Korri Auto',
  'korri auto': 'Korri Auto',
  shacman: 'Shacman',
  properties: 'Properties',
  '4235company': '4235 Company S.A.L',
  '4235 company': '4235 Company S.A.L',
  '4235 company s.a.l': '4235 Company S.A.L',
  '4235': '4235 Company S.A.L',
  insurance: 'Insurance Company',
  'insurance company': 'Insurance Company',
  'bdeir insurance brokerage': 'Insurance Company'
};

const POS_SEED_ID_RE = /^(?:(?:st|rp|fi|ex|exi|oil|rc|sp|sa|at|em|ls|cv|dt)(?:\d+|_[0-9a-f]{10,16})|wbmalf-[a-z0-9-]+|wbrecur-[a-z0-9-]+|dv-(?:hld|ins|trd-(?:ka|sh))-(?:exp|sal|set|rec|rcp|ln|ls|ext|cv)-(?:\d+|[0-9a-f]{8,16}))(?:-i\d+)?$/;
const LEGACY_POS_SEED_ID_RE = /^(?:(?:st|rp|fi|ex|exi|oil|rc|sp|sa|at|em|ls|cv|dt)\d+|wbmalf-wtc-\d+|wbrecur-(?:wtc|bbc)-\d+|dv-(?:hld|ins)-(?:exp|sal|set|rec)-\d+)(?:-i\d+)?$/;

export function canonicalizeCompanyName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const k = s.toLowerCase().replace(/\s+/g, ' ');
  if (CANON_COMPANY_MAP[k]) return CANON_COMPANY_MAP[k];
  if (k.includes('·')) {
    const head = k.split('·')[0].trim();
    if (CANON_COMPANY_MAP[head]) return CANON_COMPANY_MAP[head];
  }
  return s;
}

const CANON_INDUSTRY_SCOPE_MAP = {
  'industry:manufacturing': 'industry:Manufacturing',
  'industry:holding & treasury': 'industry:Holding & Treasury',
  'industry:hospitality & resorts': 'industry:Hospitality & Resorts',
  'industry:automotive & heavy trading': 'industry:Automotive & Heavy Trading',
  'industry:real estate & property': 'industry:Real Estate & Property',
  'industry:insurance & brokerage': 'industry:Insurance & Brokerage'
};

function normalizeSentinelScopeCompany(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const k = s.toLowerCase().replace(/\s+/g, ' ');
  if (k === 'manufacturing-group') return 'manufacturing-group';
  if (k.startsWith('industry:')) return CANON_INDUSTRY_SCOPE_MAP[k] || s;
  return canonicalizeCompanyName(s);
}

function isKnownCanonicalCompany(raw) {
  const k = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return Boolean(k && Object.prototype.hasOwnProperty.call(CANON_COMPANY_MAP, k));
}

function stableRowSig(val) {
  if (val === null || val === undefined) return 'null';
  const t = typeof val;
  if (t === 'number') return Number.isFinite(val) ? String(val) : 'null';
  if (t === 'boolean') return val ? 'true' : 'false';
  if (t === 'string') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableRowSig).join(',') + ']';
  if (t === 'object') {
    const keys = Object.keys(val).filter(k => val[k] !== undefined).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableRowSig(val[k])).join(',') + '}';
  }
  return JSON.stringify(String(val));
}

function safeJsonParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch (_) {
    return fallback;
  }
}

export function isDemoHeader(request) {
  return request.headers.get('X-ISABI-Demo') === '1';
}

const TABLE_COLS_BY_DB = new WeakMap();

async function getTableColumns(db, table) {
  let perDb = (db && typeof db === 'object') ? TABLE_COLS_BY_DB.get(db) : null;
  if (!perDb && db && typeof db === 'object') {
    perDb = new Map();
    TABLE_COLS_BY_DB.set(db, perDb);
  }
  if (perDb && perDb.has(table)) return perDb.get(table);
  let res = await db.prepare(`PRAGMA table_info(${table})`).all();
  let cols = new Set((res.results || []).map(r => String(r.name)));
  if (table === 'staff_members' && cols.size > 0) {
    const staffExtraCols = [
      'father_name', 'father_name_ar', 'full_name_ar',
      'mother_name', 'mother_name_ar',
      'dob', 'birth_year', 'nationality',
      'nationality_ar', 'id_doc_kind',
      'reference', 'civil_registry_no', 'civil_registry_place', 'marital_status',
      'nssf_no', 'id_expiry_date',
      'work_permit_no', 'work_permit_expiry',
      'residency_no', 'residency_expiry',
      'renewal_status', 'renewal_receipt_no', 'renewal_submitted_date'
    ];
    let addedCol = false;
    for (const colName of staffExtraCols) {
      if (!cols.has(colName)) {
        try {
          await db.prepare(`ALTER TABLE staff_members ADD COLUMN ${colName} TEXT DEFAULT ''`).run();
          addedCol = true;
        } catch (_) {}
      }
    }
    if (addedCol) {
      res = await db.prepare(`PRAGMA table_info(${table})`).all();
      cols = new Set((res.results || []).map(r => String(r.name)));
    }
  }
  if (table === 'document_blobs' && cols.size > 0 && !cols.has('doc_scope')) {
    try {
      await db.prepare("ALTER TABLE document_blobs ADD COLUMN doc_scope TEXT DEFAULT ''").run();
      res = await db.prepare('PRAGMA table_info(document_blobs)').all();
      cols = new Set((res.results || []).map(r => String(r.name)));
    } catch (_) {}
  }
  if (table === 'phone_scan_sessions' && cols.size > 0 && !cols.has('meta_json')) {
    try {
      await db.prepare("ALTER TABLE phone_scan_sessions ADD COLUMN meta_json TEXT DEFAULT '{}'").run();
      res = await db.prepare(`PRAGMA table_info(${table})`).all();
      cols = new Set((res.results || []).map(r => String(r.name)));
    } catch (_) {}
  }
  const realColsByTable = {
    expenses: ['gross_amount', 'discount'],
    expense_items: ['net_unit_cost', 'gross_line_total', 'line_discount'],
    suppliers: ['standing_discount_pct']
  };
  if (realColsByTable[table] && cols.size > 0) {
    let addedRealCol = false;
    for (const rcol of realColsByTable[table]) {
      if (!cols.has(rcol)) {
        try {
          await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${rcol} REAL DEFAULT 0`).run();
          addedRealCol = true;
        } catch (_) {}
      }
    }
    if (addedRealCol) {
      if (table === 'expenses') {
        try { await db.prepare('UPDATE expenses SET gross_amount = amount WHERE (gross_amount IS NULL OR gross_amount = 0) AND (discount IS NULL OR discount = 0) AND amount > 0').run(); } catch (_) {}
      } else if (table === 'expense_items') {
        try { await db.prepare('UPDATE expense_items SET net_unit_cost = unit_cost WHERE (net_unit_cost IS NULL OR net_unit_cost = 0) AND (line_discount IS NULL OR line_discount = 0) AND unit_cost > 0').run(); } catch (_) {}
        try { await db.prepare('UPDATE expense_items SET gross_line_total = line_total WHERE (gross_line_total IS NULL OR gross_line_total = 0) AND (line_discount IS NULL OR line_discount = 0) AND line_total > 0').run(); } catch (_) {}
      }
      res = await db.prepare(`PRAGMA table_info(${table})`).all();
      cols = new Set((res.results || []).map(r => String(r.name)));
    }
  }
  if (perDb && cols.size > 0) perDb.set(table, cols);
  return cols;
}

const SAME_NAME_CANON_CO_FALLBACK = {
  wtc: 'WTC',
  'western trading': 'WTC',
  'western trading co': 'WTC',
  bbco: 'BBConstruction',
  bbconstruction: 'BBConstruction',
  'bdeir building': 'BBConstruction',
  'lions transport': 'Lions Transport',
  lions: 'Lions Transport',
  'la una': 'La Una',
  launa: 'La Una',
  blanca: 'Blanca',
  palms: 'Palms',
  voile: 'Voile',
  platinum: 'Platinum',
  'korri auto': 'Korri Auto',
  korri: 'Korri Auto',
  shacman: 'Shacman',
  properties: 'Properties',
  'bdeir holding': 'Bdeir Holding',
  holding: 'Bdeir Holding',
  'insurance company': 'Insurance Company',
  insurance: 'Insurance Company'
};

function _sameNameKey(v) {
  return String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function _sameNameCanonCo(raw) {
  const s = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!s) return '';
  const low = s.toLowerCase();
  if (typeof CANON_COMPANY_MAP === 'object' && CANON_COMPANY_MAP) {
    if (Object.prototype.hasOwnProperty.call(CANON_COMPANY_MAP, s)) return CANON_COMPANY_MAP[s];
    if (Object.prototype.hasOwnProperty.call(CANON_COMPANY_MAP, low)) return CANON_COMPANY_MAP[low];
  }
  if (Object.prototype.hasOwnProperty.call(SAME_NAME_CANON_CO_FALLBACK, low)) return SAME_NAME_CANON_CO_FALLBACK[low];
  if (low.includes('·')) {
    const head = low.split('·')[0].trim();
    if (typeof CANON_COMPANY_MAP === 'object' && CANON_COMPANY_MAP && Object.prototype.hasOwnProperty.call(CANON_COMPANY_MAP, head)) {
      return CANON_COMPANY_MAP[head];
    }
    if (Object.prototype.hasOwnProperty.call(SAME_NAME_CANON_CO_FALLBACK, head)) return SAME_NAME_CANON_CO_FALLBACK[head];
  }
  return s;
}

const _INACTIVE_STAFF_STATUSES = new Set(['ended', 'closed', 'terminated', 'inactive', 'cancelled']);

function _isEmpActiveOnDate(emp, refDate) {
  if (!emp || typeof emp !== 'object' || emp.voided || Number(emp.voided) === 1 || emp.archived) return false;
  const st = String(emp.status || 'Active').trim().toLowerCase();
  if (_INACTIVE_STAFF_STATUSES.has(st)) return false;
  const ed = String(emp.end_date || '').trim().slice(0, 10);
  if (ed && refDate && ed < refDate) return false;
  return true;
}

async function _loadD1SameNameRows(db, table) {
  const out = new Map();
  if (!db) return out;
  try {
    const cols = await getTableColumns(db, table);
    if (!cols.size) return out;
    const want = ['id', 'name', 'staff', 'company', 'status', 'type', 'start_date', 'end_date', 'voided', 'archived', 'father_name', 'payload_json']
      .filter(c => cols.has(c));
    if (!want.length) return out;
    const whereVoid = cols.has('voided') ? ' WHERE COALESCE(voided, 0) = 0' : '';
    const res = await db.prepare(`SELECT ${want.join(', ')} FROM ${table}${whereVoid} LIMIT 8000`).all();
    for (const r of (res.results || [])) {
      let obj = {};
      if (r.payload_json && typeof r.payload_json === 'string') {
        try {
          const p = JSON.parse(r.payload_json);
          if (p && typeof p === 'object') obj = p;
        } catch (_) {}
      }
      for (const c of want) {
        if (c === 'payload_json') continue;
        if (r[c] !== undefined && r[c] !== null && (obj[c] === undefined || obj[c] === '' || c === 'voided' || c === 'id' || c === 'company')) {
          obj[c] = r[c];
        }
      }
      const rid = String(obj.id || r.id || '').trim();
      if (rid && !obj.voided && Number(obj.voided) !== 1) out.set(rid, obj);
    }
  } catch (_) {}
  return out;
}

async function checkSameNameRecordConflict(db, table, record, opts = {}) {
  if (table !== 'employments' && table !== 'freelance_entries' && table !== 'staff_members') return null;
  if (!record || typeof record !== 'object' || record.voided || Number(record.voided) === 1) return null;

  const recId = String(record.id || '').trim();
  const staffRaw = table === 'staff_members'
    ? String(record.name || record.staff || '').trim()
    : String(record.staff || record.name || '').trim();
  const staffK = _sameNameKey(staffRaw);
  if (!staffK) return null;

  const todayIso = new Date().toISOString().slice(0, 10);
  const refDate = String(record.start_date || record.date || todayIso).trim().slice(0, 10) || todayIso;

  if (table === 'staff_members') {
    if (record.archived || _INACTIVE_STAFF_STATUSES.has(String(record.status || '').trim().toLowerCase())) return null;
  } else {
    if (!_isEmpActiveOnDate(record, todayIso) && !_isEmpActiveOnDate(record, refDate)) return null;
  }

  const rawCo = String(record.company || '').trim();
  const canonCo = table === 'staff_members'
    ? (rawCo ? _sameNameCanonCo(rawCo) : '')
    : _sameNameCanonCo(rawCo || 'WTC');
  const coK = canonCo ? _sameNameKey(canonCo) : '';

  const overlay = opts.overlayByTable || null;
  const rowsFor = async (tbl) => {
    const merged = (opts.preloaded && opts.preloaded[tbl])
      ? new Map(opts.preloaded[tbl])
      : await _loadD1SameNameRows(db, tbl);
    if (overlay && overlay[tbl]) {
      for (const [kId, vRow] of overlay[tbl].entries()) {
        if (vRow === null) merged.delete(kId);
        else merged.set(kId, vRow);
      }
    }
    return merged;
  };

  const curMap = await rowsFor(table);
  const orig = opts.origOverride !== undefined ? opts.origOverride : (recId ? curMap.get(recId) : null);
  if (orig && typeof orig === 'object' && !orig.voided && Number(orig.voided) !== 1) {
    const origStaff = table === 'staff_members'
      ? String(orig.name || orig.staff || '').trim()
      : String(orig.staff || orig.name || '').trim();
    const origCo = String(orig.company || (table === 'staff_members' ? '' : 'WTC')).trim();
    const origCoK = origCo ? _sameNameKey(_sameNameCanonCo(origCo)) : '';
    if (_sameNameKey(origStaff) === staffK && origCoK === coK) {
      if (orig.pending_salary || orig.salary_pending) return null;
      if (table === 'staff_members') {
        const origWasActive = !orig.archived && !_INACTIVE_STAFF_STATUSES.has(String(orig.status || 'Active').trim().toLowerCase());
        if (origWasActive || record.same_person_confirmed === true) return null;
      } else {
        const recordIsActiveNow = _isEmpActiveOnDate(record, todayIso);
        const origWasActive = _isEmpActiveOnDate(orig, todayIso) && _isEmpActiveOnDate(orig, refDate);
        if (!recordIsActiveNow || origWasActive || record.same_person_confirmed === true) return null;
      }
    }
  }

  const empMap = table === 'employments' ? curMap : await rowsFor('employments');
  const empRows = Array.from(empMap.values());
  const flMap = table === 'freelance_entries' ? curMap : await rowsFor('freelance_entries');
  const flRows = Array.from(flMap.values());
  const smMap = table === 'staff_members' ? curMap : await rowsFor('staff_members');
  const smRows = Array.from(smMap.values());

  const conflictPayload = (tblCo, existingName, existingKind) => ({
    ok: false,
    code: 'same_name_conflict',
    table,
    id: recId,
    conflictId: recId,
    staff: staffRaw,
    company: canonCo || tblCo,
    existing: String(existingName || staffRaw).trim(),
    existingKind,
    error: 'Duplicate active staff name blocked by server.'
  });

  if (table === 'staff_members') {
    for (const sm of smRows) {
      if (!sm || typeof sm !== 'object' || sm.voided || Number(sm.voided) === 1 || sm.archived) continue;
      if (String(sm.id || '').trim() === recId) continue;
      if (_INACTIVE_STAFF_STATUSES.has(String(sm.status || 'Active').trim().toLowerCase())) continue;
      if (_sameNameKey(sm.name || sm.staff) !== staffK) continue;
      const smCo = _sameNameCanonCo(sm.company || '');
      if (_sameNameKey(smCo) !== coK) continue;
      return conflictPayload(smCo, sm.name || sm.staff || staffRaw, 'staff');
    }

    const activeSameCoEmps = [];
    for (const e of empRows) {
      if (!e || typeof e !== 'object' || e.voided || Number(e.voided) === 1 || e.archived) continue;
      if (String(e.id || '').trim() === recId) continue;
      if (_sameNameKey(e.staff || e.name) !== staffK) continue;
      const eCo = _sameNameCanonCo(e.company || 'WTC');
      if (_sameNameKey(eCo) !== coK) continue;
      if (_isEmpActiveOnDate(e, todayIso)) activeSameCoEmps.push([e, eCo]);
    }
    for (const fl of flRows) {
      if (!fl || typeof fl !== 'object' || fl.voided || Number(fl.voided) === 1 || fl.archived) continue;
      if (String(fl.id || '').trim() === recId) continue;
      if (_sameNameKey(fl.staff || fl.name) !== staffK) continue;
      const fCo = _sameNameCanonCo(fl.company || 'WTC');
      if (_sameNameKey(fCo) !== coK) continue;
      if (_isEmpActiveOnDate(fl, todayIso)) {
        activeSameCoEmps.push([Object.assign({}, fl, { type: fl.type || 'Freelance' }), fCo]);
      }
    }
    if (activeSameCoEmps.length > 0) {
      const enrolledEmpId = String(record.enrolled_emp_id || '').trim();
      const allSalaryPending = activeSameCoEmps.every(([e]) => Boolean(e.salary_pending || e.pending_salary));
      const allowSamePerson = record.same_person_confirmed === true
        || recId.startsWith('stf_seed_')
        || (Boolean(enrolledEmpId) && activeSameCoEmps.some(([e]) => String(e.id || '').trim() === enrolledEmpId))
        || allSalaryPending;
      if (!allowSamePerson) {
        const [e, eCo] = activeSameCoEmps[0];
        const kind = /freelance/i.test(String(e.type || '')) ? 'freelance' : 'contract';
        return conflictPayload(eCo, e.staff || e.name || staffRaw, kind);
      }
    }
    return null;
  }

  const isFreelance = table === 'freelance_entries' || /freelance/i.test(String(record.type || ''));
  if (record.same_person_confirmed === true) return null;

  let activeHit = null;
  let activeKind = 'contract';
  let hasAnyNonVoidedEmpInCo = false;
  let hasAnyNonVoidedFlInCo = false;

  for (const e of empRows) {
    if (!e || typeof e !== 'object' || e.voided || Number(e.voided) === 1) continue;
    if (String(e.id || '').trim() === recId) continue;
    if (_sameNameKey(e.staff || e.name) !== staffK) continue;
    const eCo = _sameNameCanonCo(e.company || 'WTC');
    if (_sameNameKey(eCo) !== coK) continue;
    hasAnyNonVoidedEmpInCo = true;
    const eIsFl = /freelance/i.test(String(e.type || ''));
    if (eIsFl) hasAnyNonVoidedFlInCo = true;
    if (isFreelance && eIsFl) continue;
    if (!activeHit && _isEmpActiveOnDate(e, refDate)) {
      activeHit = e;
      activeKind = eIsFl ? 'freelance' : 'contract';
    }
  }

  if (!activeHit && !isFreelance) {
    for (const fl of flRows) {
      if (!fl || typeof fl !== 'object' || fl.voided || Number(fl.voided) === 1) continue;
      if (String(fl.id || '').trim() === recId) continue;
      if (_sameNameKey(fl.staff || fl.name) !== staffK) continue;
      const fCo = _sameNameCanonCo(fl.company || 'WTC');
      if (_sameNameKey(fCo) !== coK) continue;
      if (_isEmpActiveOnDate(fl, refDate)) {
        activeHit = fl;
        activeKind = 'freelance';
        break;
      }
    }
  }

  if (isFreelance && !hasAnyNonVoidedFlInCo) {
    for (const fl of flRows) {
      if (!fl || typeof fl !== 'object' || fl.voided || Number(fl.voided) === 1) continue;
      if (String(fl.id || '').trim() === recId) continue;
      if (_sameNameKey(fl.staff || fl.name) !== staffK) continue;
      const fCo = _sameNameCanonCo(fl.company || 'WTC');
      if (_sameNameKey(fCo) === coK) {
        hasAnyNonVoidedFlInCo = true;
        break;
      }
    }
  }

  // A roster-only staff_members profile (no contracts yet) blocks unconfirmed new employment/freelance entries
  // in the same company unless paired via enrolled_emp_id or a returning freelancer.
  if (!activeHit && !hasAnyNonVoidedEmpInCo && !(isFreelance && hasAnyNonVoidedFlInCo)) {
    for (const sm of smRows) {
      if (!sm || typeof sm !== 'object' || sm.voided || Number(sm.voided) === 1 || sm.archived) continue;
      const smId = String(sm.id || '').trim();
      if (smId === recId || smId.startsWith('stf_seed_') || sm.source === 'seed') continue;
      if (_INACTIVE_STAFF_STATUSES.has(String(sm.status || 'Active').trim().toLowerCase())) continue;
      if (String(sm.enrolled_emp_id || '').trim() === recId) continue;
      if (_sameNameKey(sm.name || sm.staff) !== staffK) continue;
      const smCo = _sameNameCanonCo(sm.company || '');
      if (!smCo || _sameNameKey(smCo) !== coK) continue;
      activeHit = sm;
      activeKind = 'staff';
      break;
    }
  }

  if (!activeHit) return null;
  if (isFreelance && activeKind === 'contract' && hasAnyNonVoidedFlInCo) return null;

  return conflictPayload(canonCo, activeHit.staff || activeHit.name || staffRaw, activeKind);
}

async function checkSameNameSyncPatchConflict(db, nextDoc, prevDoc) {
  const nextCr = (nextDoc && typeof nextDoc === 'object' && nextDoc.customRecords && typeof nextDoc.customRecords === 'object') ? nextDoc.customRecords : {};
  const prevCr = (prevDoc && typeof prevDoc === 'object' && prevDoc.customRecords && typeof prevDoc.customRecords === 'object') ? prevDoc.customRecords : {};
  const tables = ['employments', 'freelance_entries', 'staff_members'];
  const hasAny = tables.some(tbl => Array.isArray(nextCr[tbl]) && nextCr[tbl].length > 0);
  if (!hasAny) return null;

  const overlay = {};
  const preByTbl = {};
  for (const tbl of tables) {
    const m = await _loadD1SameNameRows(db, tbl);
    const pArr = Array.isArray(prevCr[tbl]) ? prevCr[tbl] : [];
    for (const pr of pArr) {
      if (pr && typeof pr === 'object' && pr.id) m.set(String(pr.id).trim(), pr);
    }
    preByTbl[tbl] = new Map(m);
    const nArr = Array.isArray(nextCr[tbl]) ? nextCr[tbl] : [];
    for (const nr of nArr) {
      if (nr && typeof nr === 'object' && nr.id) {
        const rid = String(nr.id).trim();
        if (preByTbl[tbl].has(rid)) m.set(rid, nr);
      }
    }
    overlay[tbl] = m;
  }

  for (const tbl of tables) {
    const nArr = Array.isArray(nextCr[tbl]) ? nextCr[tbl] : [];
    const pm = preByTbl[tbl];
    for (const rec of nArr) {
      if (!rec || typeof rec !== 'object' || !rec.id || rec.voided || Number(rec.voided) === 1) continue;
      const rid = String(rec.id).trim();
      const orig = pm.has(rid) ? pm.get(rid) : null;
      const conflict = await checkSameNameRecordConflict(db, tbl, rec, { overlayByTable: overlay, origOverride: orig });
      if (conflict) return conflict;
      overlay[tbl].set(rid, rec);
    }
  }
  return null;
}

const SQL_OMITTED_DEFAULT_PRUNE_KEYS = new Set([
  'tab_sig', 'is_callout', 'att_preset', 'manual_override',
  'late_cutoff', 'early_out_cutoff', 'penalty_summary',
  'approved_ot_min', 'billable_late_min', 'raw_late_min', 'raw_ot_min', 'unapproved_ot_hours',
  'leave_days', 'extra_usd'
]);

function hydrateRowJson(row) {
  if (!row || typeof row !== 'object') return row;
  const base = safeJsonParse(row.payload_json, {});
  const colFields = Object.assign({}, row);
  delete colFields.payload_json;
  if (base && typeof base === 'object' && Object.keys(base).length > 0) {
    for (const atk of ATT_RENDER_TRANSIENT_KEYS) {
      if (!(atk in base)) delete colFields[atk];
    }
    for (const pk of SQL_OMITTED_DEFAULT_PRUNE_KEYS) {
      if (!(pk in base)) {
        const cv = colFields[pk];
        if (cv === null || cv === undefined || cv === '' || cv === 0 || cv === false) delete colFields[pk];
      }
    }
  }
  const merged = Object.assign({}, base, colFields);
  for (const jk of ['attachments', 'adj_windows', 'driver_rows', 'admin_overrides', '_seed_orig', '_subcategories', '_pre_void_orig', '_pre_void_edits']) {
    if (typeof merged[jk] === 'string' && /^[\[{]/.test(merged[jk].trim())) {
      merged[jk] = safeJsonParse(merged[jk], merged[jk]);
    }
  }
  if (base && typeof base === 'object') {
    for (const bk of Object.keys(base)) {
      if (typeof base[bk] === 'boolean' && bk !== 'voided' && bk !== 'vat_registered' && bk !== 'iva' && typeof merged[bk] === 'number') {
        merged[bk] = Boolean(merged[bk]);
      }
    }
  }
  if ('voided' in merged) merged.voided = Boolean(merged.voided);
  if ('_pinCleared' in merged) merged._pinCleared = Boolean(merged._pinCleared);
  if ('_reopenedExplicitly' in merged) merged._reopenedExplicitly = Boolean(merged._reopenedExplicitly);
  return merged;
}

export function isValidFaceVec(v) {
  return Array.isArray(v) && v.length === 128 && v.every(x => typeof x === 'number' && Number.isFinite(x));
}

function faceL2Dist(a, b) {
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function bestRowFaceDist(descriptor, rawSamples) {
  const samples = safeJsonParse(rawSamples, []);
  if (!Array.isArray(samples) || !samples.length) return Infinity;
  let best = Infinity;
  for (const s of samples) {
    if (!isValidFaceVec(s)) continue;
    const d = faceL2Dist(descriptor, s);
    if (d < best) best = d;
  }
  return best;
}

function stripBiometricsForPayload(uObj) {
  if (!uObj || typeof uObj !== 'object') return {};
  const clean = Object.assign({}, uObj);
  delete clean.pin_code;
  delete clean.pin_hash;
  delete clean.face_samples;
  delete clean.face_thumbs;
  delete clean.payload_json;
  delete clean.pin_redacted;
  delete clean.face_redacted;
  delete clean.face_enrolled;
  delete clean.face_sample_count;
  delete clean._verifiedPin;
  return clean;
}

export function hydrateUserRow(r, _redactPin = true, redactBiometrics = false) {
  const d = Object.assign({}, safeJsonParse(r.payload_json, {}), r);
  delete d.payload_json;
  delete d._verifiedPin;
  const hasStoredPin = Boolean(String(r.pin_code || '').trim());
  delete d.pin_code;
  delete d.pin_hash;
  d.pin_redacted = hasStoredPin;
  d.idle_lock_min = normalizeIdleLockMin(d.idle_lock_min);
  const parsedSamples = safeJsonParse(d.face_samples, []);
  const validSamples = Array.isArray(parsedSamples) ? parsedSamples.filter(isValidFaceVec) : [];
  const parsedThumbs = safeJsonParse(d.face_thumbs, []);
  const validThumbs = Array.isArray(parsedThumbs) ? parsedThumbs : [];
  d.face_enrolled = validSamples.length > 0;
  d.face_sample_count = validSamples.length;
  d.face_required = Boolean(d.face_required);
  if (!validSamples.length && d.face_updated_at) d.face_cleared = true;
  else delete d.face_cleared;
  d.custom_perms = safeJsonParse(d.custom_perms, null);
  if (!d.custom_perms || typeof d.custom_perms !== 'object' || Array.isArray(d.custom_perms) || !Object.keys(d.custom_perms).length) {
    d.custom_perms = null;
  }
  // Never expose raw 128-d biometric vectors over HTTP; keep verification strictly server-side
  d.face_redacted = Boolean(d.face_enrolled);
  delete d.face_samples;
  if (redactBiometrics) {
    delete d.face_thumbs;
    d.custom_perms = null;
  } else {
    d.face_thumbs = validThumbs;
  }
  return d;
}

function normalizeIdleLockMin(raw) {
  if (typeof raw === 'boolean' || raw === null || raw === '') return 0;
  const n = Number(raw);
  return (n === 15 || n === 30) ? n : 0;
}

function isStrictOwnerSession(session) {
  if (!session) return false;
  const role = String(session.role || '').toLowerCase();
  const sub = String(session.sub || session.id || session.user_id || '').trim().toLowerCase();
  return role.includes('owner') || (!role && sub === 'u1');
}

function normalizeServerAuthMode(mode, fallback = 'either') {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'either' || m === 'pin_only' || m === 'face_only' || m === 'both') return m;
  return fallback;
}

function sanitizePublicFaceSettings(fs) {
  if (!fs || typeof fs !== 'object') return null;
  const explicit = Boolean(fs.authModeV8Explicit === true);
  const authMode = explicit
    ? normalizeServerAuthMode(fs.authMode, fs.enforce2FA === true ? 'both' : 'either')
    : 'either';
  return {
    authMode,
    enforce2FA: authMode === 'both',
    authModeV8Explicit: explicit,
    liveness: fs.liveness !== false,
    livenessMode: String(fs.livenessMode || 'blink_or_turn'),
    confirmFrames: Math.max(3, Math.min(5, Number(fs.confirmFrames || 3))),
    updated_at: String(fs.updated_at || '')
  };
}

export async function readWorkspaceFaceSettings(db) {
  if (!db) return null;
  try {
    const fastRow = await db.prepare("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'face_settings' LIMIT 1").first();
    if (fastRow && fastRow.payload_json) {
      const parsedFast = safeJsonParse(fastRow.payload_json, null);
      if (parsedFast && typeof parsedFast === 'object') return sanitizePublicFaceSettings(parsedFast);
    }
    const mfgDoc = await readEdgeKvDoc(db, 'mfg_web_store');
    if (mfgDoc && mfgDoc.payload_json) {
      const parsedMfg = safeJsonParse(mfgDoc.payload_json, null);
      if (parsedMfg && parsedMfg.faceSettings && typeof parsedMfg.faceSettings === 'object') {
        return sanitizePublicFaceSettings(parsedMfg.faceSettings);
      }
    }
  } catch (_) {}
  return null;
}

export function resolveServerSeatAuthMode(row, wsFaceSettings, hasEnrolledBio) {
  const wsMode = wsFaceSettings && wsFaceSettings.authMode
    ? normalizeServerAuthMode(wsFaceSettings.authMode, wsFaceSettings.enforce2FA === true ? 'both' : 'either')
    : 'either';
  const seatRaw = String((row && row.auth_mode) || '').trim().toLowerCase();
  const mode = (seatRaw && seatRaw !== 'inherit')
    ? normalizeServerAuthMode(seatRaw, wsMode)
    : wsMode;
  if (!hasEnrolledBio && (mode === 'both' || mode === 'face_only')) {
    return 'either';
  }
  return mode;
}

// Escalating multi-tier D1 sign-in lockout:
// - Per IP (/64) & per IP+email: 5 fails -> 5m, 10 fails -> 30m, 15+ fails -> 24h (resets after 24h quiet or valid login)
const LOCKOUT_WINDOW_MS = 24 * 3600 * 1000;

export async function readLockEntry(db, key) {
  const r = await db.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1 LIMIT 1').bind(key).first();
  if (!r || !r.payload_json) return null;
  const obj = safeJsonParse(r.payload_json, null);
  return obj && typeof obj === 'object' ? obj : null;
}

// Anonymous Face ID probes (no email, no PIN) count on their own per-IP key, so a camera that keeps
// seeing an unknown face can never lock PIN sign-in for everyone behind the same office IP.
export async function checkAuthLockout(db, ipHash, emailRaw, faceProbe = false) {
  if (!db || !ipHash) return { locked: false, retryAfterSec: 0 };
  const nowMs = Date.now();
  const emailClean = String(emailRaw || '').trim().toLowerCase();
  const keys = [`rl:lock_ip:${ipHash}`];
  if (faceProbe) keys.push(`rl:lock_face:${ipHash}`);
  if (emailClean) {
    keys.push(`rl:lock_em_ip:${ipHash}:${emailClean}`);
  }
  try {
    let maxUntil = 0;
    for (const k of keys) {
      const entry = await readLockEntry(db, k);
      if (entry && Number(entry.lockedUntilMs || 0) > nowMs) {
        maxUntil = Math.max(maxUntil, Number(entry.lockedUntilMs));
      }
    }
    if (maxUntil > nowMs) {
      return { locked: true, retryAfterSec: Math.max(1, Math.ceil((maxUntil - nowMs) / 1000)) };
    }
  } catch (_) {}
  return { locked: false, retryAfterSec: 0 };
}

export async function bumpLockCounter(db, key, windowMs, nowMs, nowIso) {
  const initJson = JSON.stringify({ fails: 1, windowStartMs: nowMs, lockedUntilMs: 0 });
  const row = await db.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
     VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(doc_key) DO UPDATE SET
       rev = CASE
         WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1
         ELSE edge_kv_store.rev + 1
       END,
       payload_json = json_object(
         'fails',
         CASE
           WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1
           ELSE edge_kv_store.rev + 1
         END,
         'windowStartMs',
         CASE
           WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN ?4
           ELSE COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), ?4)
         END,
         'lockedUntilMs',
         MAX(
           COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.lockedUntilMs') AS INTEGER), 0),
           CASE
             WHEN (CASE WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1 ELSE edge_kv_store.rev + 1 END) >= 15 THEN (?4 + 86400000)
             WHEN (CASE WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1 ELSE edge_kv_store.rev + 1 END) >= 10 THEN (?4 + 1800000)
             WHEN (CASE WHEN (?4 - COALESCE(CAST(json_extract(edge_kv_store.payload_json, '$.windowStartMs') AS INTEGER), 0)) > ?5 THEN 1 ELSE edge_kv_store.rev + 1 END) >= 5 THEN (?4 + 300000)
             ELSE 0
           END
         )
       ),
       updated_at = ?3
     RETURNING payload_json`
  ).bind(key, initJson, nowIso, nowMs, windowMs).first();
  const parsed = row ? safeJsonParse(row.payload_json, null) : null;
  return parsed && typeof parsed === 'object' ? parsed : { fails: 1, windowStartMs: nowMs, lockedUntilMs: 0 };
}

async function recordFaceProbeFailure(db, ipHash) {
  const memFace = checkSlidingRateLimit(`auth_fail_face:${ipHash}`, 5, 300000);
  if (!db || !ipHash) {
    return { throttled: !memFace.allowed, retryAfterSec: memFace.allowed ? 0 : 300 };
  }
  const nowMs = Date.now();
  try {
    const st = await bumpLockCounter(db, `rl:lock_face:${ipHash}`, LOCKOUT_WINDOW_MS, nowMs, new Date(nowMs).toISOString());
    const until = Number(st.lockedUntilMs || 0);
    return until > nowMs
      ? { throttled: true, retryAfterSec: Math.max(1, Math.ceil((until - nowMs) / 1000)) }
      : { throttled: false, retryAfterSec: 0 };
  } catch (_) {
    return { throttled: !memFace.allowed, retryAfterSec: memFace.allowed ? 0 : 300 };
  }
}

export async function recordAuthFailure(db, ipHash, emailRaw) {
  const emailClean = String(emailRaw || '').trim().toLowerCase();
  const memIp = checkSlidingRateLimit(`auth_fail_ip:${ipHash}`, 5, 300000);
  const memEm = emailClean
    ? checkSlidingRateLimit(`auth_fail_em:${ipHash}:${emailClean}`, 5, 300000)
    : { allowed: true };
  if (!db || !ipHash) {
    const throttled = !memIp.allowed || !memEm.allowed;
    return { throttled, retryAfterSec: throttled ? 300 : 0 };
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  try {
    if (Math.random() < 0.05) {
      const cutoffIso = new Date(nowMs - 48 * 3600 * 1000).toISOString();
      await db.prepare("DELETE FROM edge_kv_store WHERE (doc_key LIKE 'rl:lock_%' OR doc_key LIKE 'rl:auth_%') AND updated_at < ?1").bind(cutoffIso).run();
    }
    const ipState = await bumpLockCounter(db, `rl:lock_ip:${ipHash}`, LOCKOUT_WINDOW_MS, nowMs, nowIso);
    let maxUntil = Number(ipState.lockedUntilMs || 0);
    if (emailClean) {
      const emIpState = await bumpLockCounter(db, `rl:lock_em_ip:${ipHash}:${emailClean}`, LOCKOUT_WINDOW_MS, nowMs, nowIso);
      maxUntil = Math.max(maxUntil, Number(emIpState.lockedUntilMs || 0));
    }
    if (maxUntil > nowMs) {
      return { throttled: true, retryAfterSec: Math.max(1, Math.ceil((maxUntil - nowMs) / 1000)) };
    }
    return { throttled: false, retryAfterSec: 0 };
  } catch (_) {
    const throttled = !memIp.allowed || !memEm.allowed;
    return { throttled, retryAfterSec: throttled ? 300 : 0 };
  }
}

// opts.face: also clear the face-only key (a sign-in that verified a face);
// opts.keepIp: leave the office-wide IP key alone (a face-without-PIN sign-in must not reset PIN-guess throttling);
// opts.keepEmail: leave the seat's own PIN key alone (only a checked PIN may reset it).
export async function clearAuthFailure(db, ipHash, emailRaw, opts = {}) {
  if (!db || !ipHash) return;
  const emailClean = String(emailRaw || '').trim().toLowerCase();
  const keys = [];
  if (!opts.keepIp) keys.push(`rl:lock_ip:${ipHash}`);
  if (opts.face) keys.push(`rl:lock_face:${ipHash}`);
  if (emailClean && !opts.keepEmail) keys.push(`rl:lock_em_ip:${ipHash}:${emailClean}`);
  if (!keys.length) return;
  try {
    const ph = keys.map((_, i) => `?${i + 1}`).join(',');
    await db.prepare(`DELETE FROM edge_kv_store WHERE doc_key IN (${ph})`).bind(...keys).run();
  } catch (_) {}
}

export async function handleStatus(env, session = null) {
  const d1Ready = Boolean(env && env.DB);
  const r2Ready = Boolean(env && env.BUCKET);
  if (!d1Ready || !session || !isOwnerOrFullGroupSession(session)) {
    return jsonResponse({
      ok: true,
      edge: true,
      d1_ready: d1Ready,
      r2_ready: r2Ready
    });
  }
  const coreTables = ['sales_tickets', 'raw_purchases', 'fuel_intakes', 'expenses', 'customer_receipts', 'supplier_payments', 'salary_payments', 'users'];
  const counts = {};
  let totalRows = 0;
  try {
    const stmts = coreTables.map(t => env.DB.prepare(`SELECT '${t}' AS tbl, COUNT(*) AS cnt FROM ${t}`));
    const batchRes = await env.DB.batch(stmts);
    for (const r of batchRes) {
      const row = r.results && r.results[0];
      if (row && row.tbl) {
        counts[row.tbl] = Number(row.cnt || 0);
        totalRows += counts[row.tbl];
      }
    }
  } catch (_) {}
  return jsonResponse({
    ok: true,
    edge: true,
    d1_ready: true,
    r2_ready: r2Ready,
    engine: 'ISABI Edge SQL (Cloudflare D1 + R2)',
    db_size_kb: Math.max(16355, Math.round(totalRows * 0.19)),
    counts
  });
}

async function upgradePlaintextSeatPinIfNeeded(db, row, rawPin) {
  if (!db || !row || !row.id || !rawPin) return;
  try {
    const hashed = await hashSeatPin(rawPin);
    const basePayload = stripBiometricsForPayload(safeJsonParse(row.payload_json, {}));
    await db.prepare('UPDATE users SET pin_code = ?1, payload_json = ?2 WHERE id = ?3')
      .bind(hashed, JSON.stringify(basePayload), row.id)
      .run();
  } catch (_) {}
}

// A seat preview (an Owner pressing Impersonate) is a look at another seat, not that person's own sign-in:
// its session is marked by `auth_sessions.method`, lasts 12 hours instead of two weeks (security.js), and
// `/auth/me` reports it so a freshly opened app asks who is at the device instead of carrying the preview on.
const SESSION_TTL_SEC = 60 * 60 * 24 * 14;

export async function handleAuthLogin(request, env, body, verifiedCallerSession) {
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Edge database unavailable' }, 503);
  if (isDemoHeader(request)) {
    return jsonResponse({ ok: true, demo: true, edge: true });
  }

  const email = String((body && body.email) || '').trim().toLowerCase();
  const pin = String((body && body.pin) || '').trim();
  const method = String((body && body.method) || 'PIN').trim().slice(0, 40);
  const confidence = body && body.confidence != null ? Number(body.confidence) : null;
  const device = String((body && body.device) || 'Web Browser').slice(0, 80);
  const faceDesc = body && body.face_descriptor;
  const isFaceMethod = /^face\s*id/i.test(method);
  const ipHash = await hashClientIp(request);
  const isStepUp = Boolean(body && body.step_up === true);
  const isVerifyOnly = Boolean((body && body.verify_only === true) || isStepUp);
  const deviceStep = body?.device_step;
  // A sign-in that would open a session for the seat itself (not a check, step-up, device proof or preview).
  const isNormalSignIn = !deviceStep && !isVerifyOnly && !isStepUp && method !== 'Owner Impersonation';
  const browserTrustRequiredRes = () => jsonResponse({
    ok: false,
    browser_trust_required: true,
    error: 'First-time Authenticator verification is required on this browser.'
  }, 403);
  // How a browser without general trust may still reach a gated employee's sign-in: '' none,
  // 'explicit' the app asked for the employee device path, 'grant' this browser already holds a grant.
  let empMode = '';
  if (deviceStep) {
    if (!['options', 'verify'].includes(deviceStep) || isVerifyOnly || !['PIN', 'Face ID'].includes(method) ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return jsonResponse({ ok: false, error: 'Enter a valid work email.' }, 400);
    }
    const limit = await checkD1RateLimit(env, 'device-login:' + ipHash, 30, 60);
    if (!limit.allowed) return jsonResponse({ ok: false, error: 'Please wait a minute and try again.' }, 429);
  } else if (isNormalSignIn) {
    if ((await isBrowserTrustRequired(request, env)) && !(await verifyBrowserTrustCookie(request, env))) {
      if (body && body.employee_device === true) {
        empMode = 'explicit';
        const limit = await checkD1RateLimit(env, 'employee-login:' + ipHash, 30, 60);
        if (!limit.allowed) return jsonResponse({ ok: false, error: 'Please wait a minute and try again.' }, 429);
      } else if (await browserHasActiveEmployeeGrant(env, request)) {
        empMode = 'grant';
      } else {
        return browserTrustRequiredRes();
      }
    }
  }
  let callerSess = null;
  if (isVerifyOnly || isStepUp || method === 'Owner Impersonation') {
    callerSess = verifiedCallerSession !== undefined
      ? verifiedCallerSession
      : await verifyActiveEdgeSession(await extractRequestSession(request, env), env);
    if (isVerifyOnly && !callerSess) {
      return jsonResponse({ ok: false, error: 'Active session required for identity verification.' }, 401);
    }
    if (isStepUp) {
      const cEm = String(callerSess.email || '').trim().toLowerCase();
      if (email && cEm && email !== cEm) {
        return jsonResponse({ ok: false, error: 'Step-up verification must match the currently signed-in account.' }, 403);
      }
    }
    if (method === 'Owner Impersonation' && (!callerSess || !isOwnerOrFullGroupSession(callerSess))) {
      const rlImp = await recordAuthFailure(env.DB, ipHash, email || '');
      if (rlImp.throttled) {
        return jsonResponse({
          ok: false,
          rate_limited: true,
          retry_after_sec: rlImp.retryAfterSec,
          error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(rlImp.retryAfterSec / 60))} minute(s).`
        }, 429, { 'Retry-After': String(rlImp.retryAfterSec) });
      }
      return jsonResponse({ ok: false, error: 'Active Owner session required for seat impersonation.' }, 401);
    }
  }
  const isKioskVerifyOnly = Boolean(callerSess && isVerifyOnly && !isStepUp && isFaceMethod);

  // Any Face ID request that is not a step-up (sign-in screen, with or without an email or a PIN):
  // misses count on the face-only key, so faces in front of a camera can never lock PIN sign-in for
  // the office IP. Authenticated kiosk verify_only probes never read or write rl:lock_face (using a
  // soft per-session limit instead) so unknown walk-ups cannot lock out plant login across shared NAT.
  const isFaceNoPin = Boolean(isFaceMethod && !isStepUp && !isKioskVerifyOnly);
  // Face ID with no email and no PIN (anonymous probe): the answer never says which seat matched or why.
  const isFaceProbe = Boolean(isFaceNoPin && !email && !pin && !isVerifyOnly);

  if (!isKioskVerifyOnly) {
    const lockState = await checkAuthLockout(env.DB, ipHash, email, isFaceNoPin);
    if (lockState.locked) {
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: lockState.retryAfterSec,
        error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(lockState.retryAfterSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(lockState.retryAfterSec) });
    }
  }

  let row = null;
  // opts.pinMiss: a wrong PIN ALWAYS counts on the PIN keys (IP + email), whatever the method, so a
  // `Face ID + PIN 2FA` request can never move PIN guessing onto the face key that face sign-ins reset.
  const failAuth = async (errMsg, status = 401, opts = {}) => {
    if (isKioskVerifyOnly && !opts.pinMiss) {
      const sessKey = String((callerSess && (callerSess.sid || callerSess.sub || callerSess.email)) || ipHash);
      const memKiosk = checkSlidingRateLimit(`kiosk_face_verify:${sessKey}`, 40, 60000);
      if (!memKiosk.allowed) {
        return jsonResponse({
          ok: false,
          rate_limited: true,
          retry_after_sec: 15,
          error: 'Too many unrecognized Face ID checks. Please pause a moment.'
        }, 429, { 'Retry-After': '15' });
      }
      return jsonResponse({ ok: false, error: 'Face ID not recognized.' }, 401);
    }
    const res = (isFaceNoPin && !opts.pinMiss)
      ? await recordFaceProbeFailure(env.DB, ipHash)
      : await recordAuthFailure(env.DB, ipHash, email || (row && row.email) || '');
    if (isFaceProbe && !res.throttled) {
      // Never tell an anonymous face probe which seat it matched or why it was refused.
      return jsonResponse({ ok: false, error: 'Face ID not recognized.' }, 401);
    }
    if (res.throttled) {
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: res.retryAfterSec,
        error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(res.retryAfterSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(res.retryAfterSec) });
    }
    return jsonResponse({ ok: false, error: errMsg }, status);
  };

  let allActiveCache = null;
  const loadAllActive = async () => {
    if (!allActiveCache) {
      const res = await env.DB.prepare("SELECT * FROM users WHERE COALESCE(status, 'Active') != 'Suspended'").all();
      allActiveCache = res.results || [];
    }
    return allActiveCache;
  };

  if (email) {
    row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(email).first();
  } else if (isFaceMethod && isValidFaceVec(faceDesc) && (!isVerifyOnly || callerSess)) {
    // Face ID or PIN (owner decision 2026-11-12): Face ID alone may sign in without a typed email,
    // so the seat is identified 1:N against every active enrolled seat with a clear margin.
    const allActive = await loadAllActive();
    let bestCand = null;
    let bestDist = Infinity;
    let secondDist = Infinity;
    for (const cand of allActive) {
      const d = bestRowFaceDist(faceDesc, cand.face_samples);
      if (d < bestDist) {
        secondDist = bestDist;
        bestDist = d;
        bestCand = cand;
      } else if (d < secondDist) {
        secondDist = d;
      }
    }
    const minMargin = isStepUp ? 0.08 : 0.06;
    if (bestCand && bestDist <= 0.50 && (secondDist - bestDist) >= minMargin) {
      row = bestCand;
    } else {
      return failAuth('Face ID not recognized.');
    }
  } else {
    return jsonResponse({ ok: false, error: 'Email and Access PIN are required.' }, 400);
  }
  // Employee device approval: resolve the gate before any factor is checked. On a browser without general
  // trust only a gated seat may continue: any other seat (or none) gets the answer it got before, and its
  // PIN is never tested here (the same rule as device_step for a seat without Authenticator).
  let empGate = null;
  if (isNormalSignIn) {
    empGate = (row && String(row.status || '') !== 'Suspended') ? await resolveEmployeeGate(env, row) : null;
    if (empMode && !empGate) {
      return empMode === 'grant' ? browserTrustRequiredRes() : failAuth('Invalid email or Access PIN.');
    }
  }
  if (!row) {
    return failAuth('Invalid email or Access PIN.');
  }
  if (String(row.status || '') === 'Suspended') {
    return callerSess
      ? jsonResponse({ ok: false, error: 'This user seat is currently suspended.' }, 403)
      : failAuth('Invalid email or Access PIN.');
  }
  // The seat was found by face (no email in the request) and a PIN is about to be checked: the seat's own
  // PIN lock must hold here too, or leaving out the email would skip it.
  if (!email && pin && !String(row.email || '').trim()) {
    // A seat without an email has no PIN key to throttle on: never check its PIN through the face lookup.
    return failAuth('Invalid email or Access PIN.', 401, { pinMiss: true });
  }
  if (!email && pin && row.email) {
    const seatLock = await checkAuthLockout(env.DB, ipHash, row.email, false);
    if (seatLock.locked) {
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: seatLock.retryAfterSec,
        error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(seatLock.retryAfterSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(seatLock.retryAfterSec) });
    }
  }

  if (deviceStep) {
    await ensureTotpSchema(env.DB);
    const enrolled = isTotpEligibleSeat(row) && await env.DB.prepare("SELECT 1 FROM user_totp WHERE user_id = ?1 AND secret_enc != ''").bind(String(row.id)).first();
    if (!enrolled) return failAuth('Invalid email or Access PIN.');
  }
  const wsFaceSettings = await readWorkspaceFaceSettings(env.DB);
  // No default PIN: a seat with no PIN on file cannot pass a PIN check until an Owner sets one.
  const expectedPin = String(row.pin_code || '').trim();
  const hasEnrolledBio = safeJsonParse(row.face_samples, []).some(isValidFaceVec);
  const authMode = resolveServerSeatAuthMode(row, wsFaceSettings, hasEnrolledBio);
  if (deviceStep === 'options') {
    return jsonResponse({ ok: true, mode: hasEnrolledBio ? authMode : 'pin_only' });
  }
  // Face ID or PIN, never both (owner decision 2026-11-12): under `either` a verified Face ID alone
  // signs in, and a PIN alone signs in. Only a seat or workspace set to `both` still asks for the two.
  const needsTwoFactor = (authMode === 'both' && hasEnrolledBio) || /2fa/i.test(method);
  if (isStepUp && callerSess) {
    const rowIdMatch = String(row.id || '') === String(callerSess.sub || '');
    const rowEmMatch = String(row.email || '').trim().toLowerCase() === String(callerSess.email || '').trim().toLowerCase();
    if (!rowIdMatch && !rowEmMatch) {
      return jsonResponse({ ok: false, error: 'Step-up verification must match the currently signed-in account.' }, 403);
    }
  }
  const allowOwnerImpersonation = Boolean(!isStepUp && callerSess && method === 'Owner Impersonation' && isOwnerOrFullGroupSession(callerSess));

  let verifiedFaceDist = null;
  let pinUpgradeNeeded = false;
  // Only a sign-in whose PIN was actually checked resets the office-wide IP lock (a dummy PIN sent with
  // an `either` face is never checked, so it must not reset anything).
  let pinVerified = false;

  if (!allowOwnerImpersonation) {
    if (isFaceMethod) {
      if (authMode === 'pin_only' && !(isVerifyOnly && !isStepUp && body && body.allow_pin_only_verify === true && callerSess)) {
        return failAuth('This seat requires PIN sign-in.');
      }
      if (!isValidFaceVec(faceDesc)) {
        return failAuth('Verified 128-d Face ID descriptor is required.');
      }
      const targetDist = bestRowFaceDist(faceDesc, row.face_samples);
      if (!(targetDist <= 0.50)) {
        return failAuth('Face ID biometric verification failed.');
      }
      const allActive = await loadAllActive();
      for (const cand of allActive) {
        if (String(cand.id) === String(row.id)) continue;
        const otherDist = bestRowFaceDist(faceDesc, cand.face_samples);
        if (isStepUp && otherDist < targetDist + 0.08) {
          return jsonResponse({ ok: false, error: 'Step-up verification must match the currently signed-in account.' }, 403);
        }
        if (otherDist + 1e-6 < targetDist) {
          return failAuth('Face ID matched a different enrolled seat.');
        }
      }
      verifiedFaceDist = Number(targetDist.toFixed(4));
      if (needsTwoFactor && (!isVerifyOnly || isStepUp)) {
        if (!pin) {
          // The face itself was verified above, so this is not a failed attempt: nothing is counted
          // (a `both` seat signing in face-first must never build up a lock). The PIN step that follows
          // is counted as usual.
          const pinReqOut = {
            ok: false,
            two_factor_pin_required: true,
            error: 'Two-factor Access PIN is required.'
          };
          // An anonymous face probe never learns which seat it matched.
          if (!isFaceProbe || callerSess) pinReqOut.email = row.email;
          if (callerSess) {
            pinReqOut.full_name = row.full_name;
            pinReqOut.user = hydrateUserRow(row, true, true);
          }
          return jsonResponse(pinReqOut, isStepUp ? 403 : 401);
        }
        const pinCheck = await verifySeatPin(pin, expectedPin);
        if (!pinCheck.ok) {
          if (isStepUp) {
            // A wrong step-up PIN is counted too (it used to be free to retry).
            const rl = await recordAuthFailure(env.DB, ipHash, row.email || '');
            if (rl.throttled) {
              return jsonResponse({
                ok: false,
                rate_limited: true,
                retry_after_sec: rl.retryAfterSec,
                error: `Too many failed sign-in attempts. Please wait ${Math.max(1, Math.ceil(rl.retryAfterSec / 60))} minute(s).`
              }, 429, { 'Retry-After': String(rl.retryAfterSec) });
            }
            return jsonResponse({ ok: false, error: 'Two-factor Access PIN is required.' }, 403);
          }
          return failAuth('Two-factor Access PIN is required.', 401, { pinMiss: true });
        }
        pinUpgradeNeeded = pinCheck.needsUpgrade;
        pinVerified = true;
      }
    } else {
      if (authMode === 'face_only' && hasEnrolledBio) {
        return failAuth('This seat requires Face ID sign-in.');
      }
      const pinCheck = await verifySeatPin(pin, expectedPin);
      if (!pinCheck.ok) {
        return failAuth('Invalid email or Access PIN.');
      }
      pinUpgradeNeeded = pinCheck.needsUpgrade;
      pinVerified = true;
      const mustVerifyFace = (needsTwoFactor && hasEnrolledBio) || /face\s*id/i.test(method) || (body && body.face_descriptor !== undefined);
      if (needsTwoFactor && !hasEnrolledBio && /face\s*id/i.test(method)) {
        return failAuth('Face ID is not enrolled for this seat.');
      }
      if (mustVerifyFace) {
        if (!isValidFaceVec(faceDesc)) {
          if (needsTwoFactor && hasEnrolledBio && !/face\s*id/i.test(method)) {
            return jsonResponse({
              ok: false,
              two_factor_face_required: true,
              email: row.email,
              error: 'Two-factor Face ID biometric verification is required.'
            }, isStepUp ? 403 : 401);
          }
          return failAuth('Verified 128-d Face ID descriptor is required.');
        }
        const targetDist = bestRowFaceDist(faceDesc, row.face_samples);
        if (!(targetDist <= 0.50)) {
          return failAuth('Face ID biometric verification failed.');
        }
        const allActive = await loadAllActive();
        for (const cand of allActive) {
          if (String(cand.id) === String(row.id)) continue;
          const otherDist = bestRowFaceDist(faceDesc, cand.face_samples);
          if (isStepUp && otherDist < targetDist + 0.08) {
            return jsonResponse({ ok: false, error: 'Step-up verification must match the currently signed-in account.' }, 403);
          }
          if (otherDist + 1e-6 < targetDist) {
            return failAuth('Face ID matched a different enrolled seat.');
          }
        }
        verifiedFaceDist = Number(targetDist.toFixed(4));
      }
    }
  }

  if (pinUpgradeNeeded && pin) {
    await upgradePlaintextSeatPinIfNeeded(env.DB, row, pin);
  }

  if (deviceStep === 'verify') {
    return jsonResponse({ ok: true, device_proof: await issueDeviceProof(env.DB, row, authMode) });
  }
  if (isVerifyOnly) {
    if (!isKioskVerifyOnly) {
      await clearAuthFailure(env.DB, ipHash, row.email, { face: verifiedFaceDist !== null, keepIp: !pinVerified && verifiedFaceDist !== null, keepEmail: !pinVerified && verifiedFaceDist !== null });
    }
    if (isStepUp && callerSess && callerSess.sid) {
      await writeStepUpReceipt(env.DB, callerSess.sid, row.id, method || 'Step-Up');
    }
    const redactDist = isStepUp || Boolean(body && body.redact_dist === true) || !(callerSess && canManageUsersSeat(callerSess));
    const verifyUser = hydrateUserRow(row, true, true);
    await attachUserPasskeysMeta(env.DB, [verifyUser], callerSess || { sub: row.id, role: row.role, companies: row.companies });
    await attachUserTotpMeta(env.DB, [verifyUser], callerSess || { sub: row.id, role: row.role, companies: row.companies });
    const verifyOut = {
      ok: true,
      edge: true,
      verify_only: true,
      verified_only: true,
      step_up: isStepUp,
      user: verifyUser
    };
    if (!redactDist) verifyOut.face_dist = verifiedFaceDist;
    return jsonResponse(verifyOut);
  }

  // A gated employee opens a session only through their own grant for this browser and company. Without one
  // the verified factors become a short ticket to request the Owner's approval (employee_device.js).
  // A gate that fails closed (policy unreadable, more than one gated company) answers only after the factors
  // passed, so it never tells an unverified caller anything about the seat.
  let empGrant = null;
  if (isNormalSignIn && empGate) {
    if (empGate.block) return employeeGateBlockResponse(empGate);
    empGrant = await findEmployeeGrant(env, request, row, empGate);
    if (!empGrant) {
      const credentialMethod = verifiedFaceDist !== null ? (pinVerified ? 'Face ID + PIN' : 'Face ID') : 'PIN';
      await clearAuthFailure(env.DB, ipHash, row.email, { face: verifiedFaceDist !== null, keepIp: !pinVerified, keepEmail: !pinVerified });
      return employeeDeviceRequiredResponse(env, request, row, empGate, credentialMethod);
    }
  }

  // A session is about to be issued to this browser: earlier employee completions here stop being recoverable.
  if (!(await closeBrowserRecovery(env, request))) return signInUnavailableResponse();

  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const sessId = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const sessTtlSec = allowOwnerImpersonation
    ? SEAT_PREVIEW_TTL_SEC
    : (empGrant ? grantSessionTtlSec(empGrant) : SESSION_TTL_SEC);

  let token = '';
  try {
    token = await signEdgeSession({
      sid: sessId,
      sub: row.id,
      email: row.email,
      name: row.full_name,
      role: row.role,
      companies: row.companies,
      pbi: row.pbi_access || 'full',
      stmts: row.statements_access || 'full',
      ws_write: canWriteWorkSchedulesSession({
        sub: row.id,
        id: row.id,
        role: row.role,
        companies: row.companies,
        custom_perms: typeof row.custom_perms === 'string'
          ? safeJsonParse(row.custom_perms, row.custom_perms)
          : row.custom_perms
      }),
      ...(empGrant ? { edg: String(empGrant.id) } : {})
    }, env, sessTtlSec);
  } catch (_) {
    return jsonResponse({ ok: false, error: 'Edge authentication secret is not configured.' }, 503);
  }

  const authBatch = [
    env.DB.prepare('UPDATE users SET last_login_at = ?1 WHERE id = ?2').bind(nowIso, row.id),
    env.DB.prepare(
      `INSERT OR REPLACE INTO auth_sessions (id, user_id, email, full_name, role, companies, device, logged_in_at, method, confidence, ip_hash)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
    ).bind(sessId, row.id, row.email, row.full_name, row.role, row.companies, device, nowIso, method, confidence, ipHash)
  ];
  // Defense-in-depth: revoke any caller cookie/token session superseded by a fresh sign-in.
  if (
    method !== 'Owner Impersonation' &&
    verifiedCallerSession &&
    verifiedCallerSession.sid &&
    String(verifiedCallerSession.sid) !== sessId
  ) {
    authBatch.push(
      env.DB.prepare('DELETE FROM auth_sessions WHERE id = ?1').bind(String(verifiedCallerSession.sid))
    );
  }
  await Promise.all([
    env.DB.batch(authBatch),
    clearAuthFailure(env.DB, ipHash, row.email, { face: verifiedFaceDist !== null, keepIp: !pinVerified && !allowOwnerImpersonation, keepEmail: !pinVerified && !allowOwnerImpersonation })
  ]);
  if (empGrant) await recordEmployeeGrantSession(env, empGrant, sessId);
  if (isNormalSignIn) await cancelOtherBrowserRequests(env, request, row.id);

  const isHttps = new URL(request.url).protocol === 'https:';
  const userOut = hydrateUserRow(Object.assign({}, row, { last_login_at: nowIso }), true, false);
  await attachUserPasskeysMeta(env.DB, [userOut], { sub: row.id, role: row.role, companies: row.companies });
  await attachUserTotpMeta(env.DB, [userOut], { sub: row.id, role: row.role, companies: row.companies });
  // Real browsers send `Sec-Fetch-Site` and rely exclusively on the HttpOnly session cookie (zero JS-accessible JWT in localStorage).
  // Non-browser CLI / verification clients omit `Sec-Fetch-Site` and receive `token` for header-based API calls.
  const isBrowserFetch = Boolean(request.headers.get('Sec-Fetch-Site'));
  const loginPayload = { ok: true, edge: true, user: userOut, session_id: sessId, face_dist: verifiedFaceDist };
  if (empGrant) loginPayload.employee_device = { granted: true, label: String(empGrant.label || ''), nickname: String(empGrant.nickname || '') };
  if (!isBrowserFetch) loginPayload.token = token;

  return jsonResponse(
    loginPayload,
    200,
    { 'Set-Cookie': buildSessionCookie(token, sessTtlSec, isHttps) }
  );
}

export async function handleAuthLogout(request, env, session) {
  if (env && env.DB && session && session.sid) {
    try {
      await env.DB.prepare('DELETE FROM auth_sessions WHERE id = ?1').bind(String(session.sid)).run();
    } catch (_) {}
    await clearStepUpReceipt(env.DB, session.sid);
    if (session.edg) await forgetEmployeeSession(env, session.sid);
  }
  if (env && env.DB && session && session.sub) {
    await clearPendingTotpSetup(env.DB, session.sub);
  }
  const isHttps = new URL(request.url).protocol === 'https:';
  return jsonResponse(
    { ok: true, loggedOut: true },
    200,
    { 'Set-Cookie': clearSessionCookie(isHttps) }
  );
}

const OVERRIDE_UNLOCK_KEYS = [
  'unlock_unit_price',
  'unlock_trans_price',
  'unlock_qty_cap',
  'unlock_uom',
  'unlock_method',
  'unlock_fleet_cascade',
  'unlock_site_owner',
  'unlock_vat_serial',
  'unlock_formula_totals'
];

const OVERRIDE_FIELD_TO_UNLOCK_KEY = {
  f_date: 'unlock_formula_totals',
  f_unitprice: 'unlock_unit_price',
  f_price: 'unlock_unit_price',
  f_transunitprice: 'unlock_trans_price',
  f_qty: 'unlock_qty_cap',
  f_uom: 'unlock_uom',
  f_malf_uom: 'unlock_uom',
  f_method: 'unlock_method',
  f_truckowner: 'unlock_fleet_cascade',
  f_truck: 'unlock_fleet_cascade',
  f_driver: 'unlock_fleet_cascade',
  f_metertype: 'unlock_fleet_cascade',
  f_subcategory: 'unlock_fleet_cascade',
  f_siteowner: 'unlock_site_owner',
  f_vatinvoice: 'unlock_vat_serial',
  f_amount: 'unlock_formula_totals',
  f_mat_total: 'unlock_formula_totals',
  f_trans_total: 'unlock_formula_totals',
  f_total_usd: 'unlock_formula_totals',
  f_fxrate: 'unlock_formula_totals'
};

const DUMMY_OVERRIDE_PBKDF2 = 'pbkdf2$sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

let _overrideAuditSchemaReady = false;
export async function ensureOverrideAuditSchema(db) {
  if (!db || _overrideAuditSchemaReady) return;
  try {
    await db.batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS override_audit (
           id TEXT PRIMARY KEY,
           created_at TEXT NOT NULL DEFAULT '',
           caller_user_id TEXT DEFAULT '',
           caller_email TEXT DEFAULT '',
           caller_role TEXT DEFAULT '',
           supervisor_user_id TEXT DEFAULT '',
           supervisor_email TEXT DEFAULT '',
           supervisor_name TEXT DEFAULT '',
           supervisor_role TEXT DEFAULT '',
           company TEXT DEFAULT '',
           form_key TEXT DEFAULT '',
           field_id TEXT DEFAULT '',
           field_label TEXT DEFAULT '',
           unlock_all INTEGER DEFAULT 0,
           record_id TEXT DEFAULT '',
           ip_hash TEXT DEFAULT ''
         )`
      ),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_override_audit_co_created ON override_audit (company, created_at DESC)')
    ]);
    _overrideAuditSchemaReady = true;
  } catch (_) {}
}

function isSupervisorOrOwnerRole(roleRaw, uidRaw = '') {
  const uid = String(uidRaw || '').trim();
  if (uid === 'u1' || uid === 'u2') return true;
  return /owner|admin|full\s*access|supervisor/i.test(String(roleRaw || ''));
}

const TRD_RES_DOM_BKTS_EDGE = new Set(['trd_reservations']);
const TRD_RES_EDIT_KEY_RE_EDGE = /::RES-TRD-|trd_reservations|Stock Reservation/i;
const CATALOG_MEDIA_DOM_BKTS_EDGE = new Set(['catalog_media']);
const CATALOG_MEDIA_EDIT_KEY_RE_EDGE = /::CMED-|catalog_media/i;
const CATALOG_MEDIA_THUMB_RE_EDGE = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;
const CATALOG_MEDIA_MAX_THUMB_CHARS_EDGE = 48000;

// POS Phase 5: a blind count is closed only by an Owner or Supervisor (Post Variance writes a count_adjust,
// Dismiss a count_dismiss), and opening stock is set by them too. Any other seat that sends such a stock
// movement, new or changed, is refused (domain store) or keeps the stored row (sync).
const HSP_INV_PRIVILEGED_KINDS_EDGE = new Set(['count_adjust', 'count_dismiss', 'opening']);
// Opening stock belongs to the Owner and Supervisor + Entry alone (owner 2026-12-12). A plain Supervisor closes
// counts, so that seat passes the count guards below, but an opening movement stays guarded for it: the guards
// run in their opening-only form (openingOnly = the seat is a plain Supervisor), which reads this one kind.
const HSP_INV_OPENING_KINDS_EDGE = new Set(['opening']);
function canSetHspInvOpeningSession(session) {
  if (!session) return false;
  if (session.build_ticket) return true;
  const perms = getSessionWritePerms(session);
  return perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry';
}
const HSP_INV_OPENING_REFUSED_EDGE = 'Owner or Supervisor + Entry permission required to set, change or void opening stock.';
const HSP_INV_GUARD_REFUSED_EDGE = 'Owner or Supervisor permission required to post a count, dismiss a count or set opening stock.';
// The Command Center drops a stock movement or a count that carries any of these three, not only `voided`, so a
// seat that may edit text must not hide a guarded row by setting a void date or a schedule void instead.
// A sync map (customRecords, industryCustomRows, industryRowEdits) is an object keyed by table, bucket or edit key.
// Anything else in its place (null, text, a number, a list) is read as missing, so the stored copy stands: a list
// would pass a bare typeof test, take the stored tables as properties and be saved as an empty list.
function isSyncMapEdge(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}
// The key is missing, or holds something that is not a map: the stored map stands; with none stored the key is dropped.
function restoreSyncMapEdge(incomingDoc, prev, key) {
  if (isSyncMapEdge(prev[key])) incomingDoc[key] = prev[key];
  else delete incomingDoc[key];
}
function hspInvVoidedEdge(o) {
  return Boolean(o && (o.voided || o.voided_at || o._scheduleVoided));
}
function isHspInvPrivilegedMutationEdge(bucket, incoming, prior, kinds = HSP_INV_PRIVILEGED_KINDS_EDGE) {
  if (String(bucket || '').trim().toLowerCase() !== 'hsp_inv_moves') return false;
  const inKind = String((incoming && incoming.kind) || '').trim();
  const prKind = String((prior && prior.kind) || '').trim();
  if (!kinds.has(inKind) && !kinds.has(prKind)) return false;
  if (!prior) return true;
  const sig = o => JSON.stringify([o.kind || '', o.company || '', o.date || '', o.count_id || '', o.from_store || '', o.to_store || '', o.lines || [], hspInvVoidedEdge(o)]);
  return sig(incoming || {}) !== sig(prior);
}

// A blind count that has been posted or dismissed (a live count_adjust / count_dismiss names it) is closed:
// only an Owner or Supervisor may change, void or purge it, so the posted adjustment never drifts from its count.
const HSP_INV_COUNT_CLOSE_KINDS_EDGE = new Set(['count_adjust', 'count_dismiss']);
const HSP_INV_GUARD_BKTS_EDGE = ['hsp_inv_moves', 'hsp_inv_counts'];

// Looks rows up in the stored document first, then in D1.
function makeHspInvGuardLookupEdge(db, prevDoc) {
  const icr = (prevDoc && prevDoc.industryCustomRows && typeof prevDoc.industryCustomRows === 'object') ? prevDoc.industryCustomRows : {};
  const moves = Array.isArray(icr.hsp_inv_moves) ? icr.hsp_inv_moves : [];
  const docCounts = Array.isArray(icr.hsp_inv_counts) ? icr.hsp_inv_counts : [];
  const moveById = new Map();
  const closed = new Set();
  for (const m of moves) {
    if (!m || typeof m !== 'object') continue;
    const id = String(m.id || m.code || '').trim().toUpperCase();
    if (id) moveById.set(id, m);
    if (!m.voided && HSP_INV_COUNT_CLOSE_KINDS_EDGE.has(String(m.kind || '').trim()) && m.count_id) closed.add(String(m.count_id).trim().toUpperCase());
  }
  return {
    async move(id) {
      const key = String(id || '').trim();
      if (!key) return null;
      if (moveById.has(key.toUpperCase())) return moveById.get(key.toUpperCase());
      if (!db) return null;
      try {
        const r = await db.prepare("SELECT payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_moves' AND UPPER(row_id) = ?1 ORDER BY (row_id = ?2) DESC LIMIT 1").bind(key.toUpperCase(), key).first();
        return r ? safeJsonParse(r.payload_json, null) : null;
      } catch (_) { return null; }
    },
    async countClosed(id) {
      const key = String(id || '').trim();
      if (!key) return false;
      if (closed.has(key.toUpperCase())) return true;
      if (!db) return false;
      try {
        const r = await db.prepare("SELECT row_id FROM industry_custom_rows WHERE bucket = 'hsp_inv_moves' AND COALESCE(voided, 0) = 0 AND UPPER(json_extract(payload_json, '$.count_id')) = ?1 AND json_extract(payload_json, '$.kind') IN ('count_adjust', 'count_dismiss') LIMIT 1").bind(key.toUpperCase()).first();
        return Boolean(r);
      } catch (_) { return false; }
    },
    // A live blind count under exactly this id (the stored D1 row first, else the stored document), or null.
    async count(id) {
      if (typeof id !== 'string' || !id) return null;
      if (db) {
        try {
          const r = await db.prepare("SELECT voided, payload_json FROM industry_custom_rows WHERE bucket = 'hsp_inv_counts' AND row_id = ?1").bind(id).first();
          if (r) {
            const obj = safeJsonParse(r.payload_json, null);
            return (Number(r.voided || 0) || !obj || typeof obj !== 'object' || Array.isArray(obj) || obj.voided) ? null : obj;
          }
        } catch (_) { return null; }
      }
      const c = docCounts.find(x => x && typeof x === 'object' && x.id === id);
      return (c && !c.voided) ? c : null;
    }
  };
}

// Phase 5 idea #2: a plain Supervisor approves but cannot create records, so this narrow exception lets that
// seat create only the row Post Variance or Dismiss writes for a count still waiting to post: a new, live
// count_adjust / count_dismiss on the button's ref (MOV-<TAG>-ADJ|DIS-<count date>-<8 to 12 hex>) naming a live
// count, of the same resort, date and store, that nothing has closed yet (nor an earlier row of the same request).
// An adjustment touches only SKUs that count holds (one line each, {sku, qty}, qty a non-zero number); a
// dismissal carries no lines. Opening stock and every other movement still need a seat that can create records.
const HSP_INV_CLOSE_NEW_REF_RE_EDGE = /^MOV-[A-Z]{3}-(ADJ|DIS)-(\d{8})-[0-9A-F]{8,12}$/;
function hspInvSkuKeyEdge(v) {
  return String(v === null || v === undefined ? '' : v).trim().toUpperCase().replace(/\s+/g, '-').slice(0, 40);
}
async function isHspInvCountCloseCreateEdge(bucket, row, look, closedThisRequest) {
  // The bucket exactly as the stock engine and countClosed read it (rows are stored under the name as sent).
  if (bucket !== 'hsp_inv_moves' || !look) return false;
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  const m = typeof row.id === 'string' ? HSP_INV_CLOSE_NEW_REF_RE_EDGE.exec(row.id) : null;
  if (!m) return false;
  if (!((m[1] === 'ADJ' && row.kind === 'count_adjust') || (m[1] === 'DIS' && row.kind === 'count_dismiss'))) return false;
  if (row.voided || row.voided_at || row.voidedAt || row._scheduleVoided || row._deleted) return false;
  const countId = row.count_id;
  if (typeof countId !== 'string' || !countId || countId.trim() !== countId) return false;
  const ct = await look.count(countId);
  if (!ct) return false;
  if (await look.countClosed(countId)) return false;
  if (closedThisRequest && closedThisRequest.has(countId.toUpperCase())) return false;
  const ctDate = String(ct.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ctDate) || row.date !== ctDate || m[2] !== ctDate.replace(/-/g, '')) return false;
  const coOf = v => String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  if (!coOf(ct.company) || coOf(row.company) !== coOf(ct.company)) return false;
  const store = String(ct.store || 'Main Store').trim() || 'Main Store';
  if (row.from_store !== store || row.to_store !== store) return false;
  if (row.lines !== undefined && !Array.isArray(row.lines)) return false;
  const lines = Array.isArray(row.lines) ? row.lines : [];
  if (row.kind === 'count_dismiss') {
    if (lines.length) return false;
  } else {
    const counted = new Set((Array.isArray(ct.lines) ? ct.lines : []).map(l => ((l && typeof l === 'object') ? hspInvSkuKeyEdge(l.sku) : '')).filter(Boolean));
    if (!lines.length || lines.length > counted.size) return false;
    const seen = new Set();
    for (const l of lines) {
      if (!l || typeof l !== 'object' || Array.isArray(l) || Object.keys(l).some(k => k !== 'sku' && k !== 'qty')) return false;
      const k = typeof l.sku === 'string' ? hspInvSkuKeyEdge(l.sku) : '';
      if (!k || !counted.has(k) || seen.has(k)) return false;
      seen.add(k);
      if (typeof l.qty !== 'number' || !Number.isFinite(l.qty) || l.qty === 0 || Math.abs(l.qty) > 1e6) return false;
    }
  }
  if (closedThisRequest) closedThisRequest.add(countId.toUpperCase());
  return true;
}

// Custom rows: a privileged stock movement (above) or a changed / voided closed count.
// The refs Post Variance and Dismiss write (MOV-<TAG>-ADJ-* / -DIS-*): no other seat may write or void one,
// even before it exists, so a void cannot be planted on the next ref.
const HSP_INV_CLOSE_REF_RE_EDGE = /^MOV-[A-Z]{3}-(?:ADJ|DIS)-/i;
async function isHspInvGuardedRowMutationEdge(bucket, incoming, prior, look, openingOnly = false) {
  const kinds = openingOnly ? HSP_INV_OPENING_KINDS_EDGE : HSP_INV_PRIVILEGED_KINDS_EDGE;
  if (isHspInvPrivilegedMutationEdge(bucket, incoming, prior, kinds)) return true;
  const bLow = String(bucket || '').trim().toLowerCase();
  if (openingOnly) {
    // A plain Supervisor: only what could change, void or shadow an opening movement is refused.
    if (bLow !== 'hsp_inv_moves') return false;
    if (prior && kinds.has(String(prior.kind || '').trim()) && incoming && typeof incoming === 'object') {
      if (typeof incoming.id !== 'string' || !incoming.id.trim()) return true;
      if (String(prior.id || prior.code || '').trim().toUpperCase() !== incoming.id.trim().toUpperCase()) return true;
      // The reason on a void of opening stock is part of that void: not this seat's to rewrite.
      if (hspInvVoidedEdge(prior) && hspInvVoidedEdge(incoming) && hasVoidReasonChange(prior, incoming)) return true;
    }
    const newId = String((incoming && (incoming.id || incoming.code)) || '').trim();
    if (!prior && newId && look) {
      const twin = await look.move(newId);
      if (twin && String(twin.id || '').trim() !== newId && kinds.has(String(twin.kind || '').trim())) return true;
    }
    return false;
  }
  if (HSP_INV_GUARD_BKTS_EDGE.includes(bLow) && incoming && typeof incoming === 'object') {
    // The stock engine reads a movement's or count's id from `id` only: a row written by another seat must
    // carry a non-empty text id equal to the stored one, or it could drop the row from the books unseen.
    if (typeof incoming.id !== 'string' || !incoming.id.trim()) return true;
    if (prior && String(prior.id || prior.code || '').trim().toUpperCase() !== incoming.id.trim().toUpperCase()) return true;
  }
  const rowId = String((incoming && (incoming.id || incoming.code)) || (prior && (prior.id || prior.code)) || '').trim();
  if (bLow === 'hsp_inv_moves') {
    // A stored one is covered by the privileged check above (unchanged resends pass); a new one is refused.
    if (HSP_INV_CLOSE_REF_RE_EDGE.test(rowId.toUpperCase())) return !prior;
    // A new row whose id differs only in case from a privileged movement would void or shadow it.
    if (!prior && rowId && look) {
      const twin = await look.move(rowId);
      if (twin && String(twin.id || '').trim() !== rowId && HSP_INV_PRIVILEGED_KINDS_EDGE.has(String(twin.kind || '').trim())) return true;
    }
    return false;
  }
  if (bLow !== 'hsp_inv_counts') return false;
  if (!prior) return Boolean(rowId && look && await look.countClosed(rowId));
  const sig = o => JSON.stringify([o.company || '', o.date || '', o.store || '', o.count_point || '', o.lines || [], hspInvVoidedEdge(o)]);
  if (sig(incoming || {}) === sig(prior)) return false;
  return Boolean(look && await look.countClosed(prior.id || prior.code));
}
function hspInvUniqUpperIds(list) {
  const out = [];
  for (const v of list) { const s = String(v || '').trim().toUpperCase(); if (s && !out.includes(s)) out.push(s); }
  return out;
}

// Row edits reach a stock movement or count as WF::<bucket>::<id> (patch or void) or as a void keyed
// <industry>::<bucket or title>::<id> whose snapshot names the bucket (the Command Center applies both).
// Case is ignored and both the key's id and primaryId are checked: the Command Center reads either one.
// The Command Center may apply one edit to the key's bucket and to the snapshot's bucket, so an edit that
// reaches either guarded bucket by any route is checked, and each of its ids against both buckets.
function hspInvRowEditTargetEdge(ek, ev) {
  const key = String(ek || '');
  const o = (ev && typeof ev === 'object') ? ev : {};
  const parts = key.split('::');
  if (parts.length < 3) return null;
  const snapRaw = (o.void_snapshot && o.void_snapshot.domainTblKey) || o.domainTblKey || '';
  const ids = hspInvUniqUpperIds([parts.slice(2).join('::'), typeof o.primaryId === 'string' ? o.primaryId : '']);
  // A list or object bucket name reads as that bucket in the Command Center: refused.
  if (typeof snapRaw !== 'string') return { ids, badPrimaryId: true };
  const snap = snapRaw.trim().toLowerCase();
  const p1 = String(parts[1] || '').trim().toLowerCase();
  if (!HSP_INV_GUARD_BKTS_EDGE.includes(snap) && !HSP_INV_GUARD_BKTS_EDGE.includes(p1)) return null;
  return { ids, badPrimaryId: o.primaryId != null && typeof o.primaryId !== 'string' };
}
function hspInvEditSigEdge(o) {
  if (!o || typeof o !== 'object') return '';
  const c = {};
  Object.keys(o).sort().forEach(k => { if (!/^(updated_at|updatedAt|rev|_revBumped|_syncedAt)$/.test(k)) c[k] = o[k]; });
  return JSON.stringify(c);
}
async function isHspInvGuardedEditEdge(ek, iv, pv, look, openingOnly = false) {
  const tg = hspInvRowEditTargetEdge(ek, iv) || hspInvRowEditTargetEdge(ek, pv);
  if (!tg || !look) return false;
  if (iv && pv && hspInvEditSigEdge(iv) === hspInvEditSigEdge(pv)) return false;
  if (tg.badPrimaryId) return true;
  const kinds = openingOnly ? HSP_INV_OPENING_KINDS_EDGE : HSP_INV_PRIVILEGED_KINDS_EDGE;
  for (const id of tg.ids) {
    if (!openingOnly && HSP_INV_CLOSE_REF_RE_EDGE.test(id)) return true;
    const row = await look.move(id);
    if (row && kinds.has(String(row.kind || '').trim())) return true;
    if (!openingOnly && await look.countClosed(id)) return true;
  }
  return false;
}

function canManageTrdReservationsSession(session) {
  if (!session) return false;
  if (session.build_ticket) return true;
  const perms = getSessionWritePerms(session);
  return perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry' || perms.roleKey === 'Supervisor';
}

function canManageCatalogMediaSession(session) {
  if (!session) return false;
  if (session.build_ticket) return true;
  if (String(session.status || 'Active').trim().toLowerCase() === 'suspended' || Boolean(session.locked)) return false;
  const perms = getSessionWritePerms(session);
  if (perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry' || perms.roleKey === 'Supervisor') return true;
  if (perms.roleKey === 'Custom') {
    return Boolean(perms.modifyData && perms.enterMaster);
  }
  return false;
}

const TRD_VIN_BACKFILL_KEYS_EDGE = ['chassis_vin', 'vin', 'chassis', 'engine_no', 'bl_ref', '_vin_backfilled_at'];
const TRD_SHIP_STAGE_KEYS_EDGE = ['eta_date', '_unbilled_on_water'];
const TRD_PACKING_EDIT_RE_EDGE = /^WF::(?:trd_trucks|trd_purchases|trd_imports)::/i;

function canManageTrdPackingScanSession(session) {
  if (!session) return false;
  if (session.build_ticket) return true;
  if (String(session.status || 'Active').trim().toLowerCase() === 'suspended' || Boolean(session.locked)) return false;
  const perms = getSessionWritePerms(session);
  if (perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry') return true;
  if (perms.roleKey === 'Custom') {
    return Boolean(perms.modifyData && (perms.enterMaster || perms.enterDispatch));
  }
  return false;
}

function isTrdPackingRecordEdge(obj, rowId = '') {
  if (String(rowId || '').trim().toUpperCase().startsWith('IMP-SCAN-')) return true;
  if (!obj || typeof obj !== 'object') return false;
  return Boolean(
    obj._packing_scan
    || String(obj._packing_scan_at || '').trim()
    || String(obj._vin_backfilled_at || '').trim()
    || obj._unbilled_on_water
    || String(obj.status || '').trim().toLowerCase() === 'on water'
  );
}

function isTrdPackingScanMutationEdge(bucketOrEk, incObj, prevObj = null) {
  if (!incObj || typeof incObj !== 'object') return false;
  const rid = String(incObj.id || incObj.code || '').trim().toUpperCase();
  const keyStr = String(bucketOrEk || '').trim();
  const tblLow = String(incObj.domainTblKey || keyStr).trim().toLowerCase();
  const isWf = /^WF::/i.test(keyStr);
  const isTrk = tblLow === 'trd_trucks' || /^WF::trd_trucks::/i.test(keyStr);
  const isPur = tblLow === 'trd_purchases' || tblLow === 'trd_imports' || /^WF::(?:trd_purchases|trd_imports)::/i.test(keyStr);
  const prev = (prevObj && typeof prevObj === 'object') ? prevObj : null;
  if (prev === null) {
    if (incObj._packing_scan || String(incObj._packing_scan_at || '').trim() || rid.startsWith('IMP-SCAN-')) return true;
    if (isTrk) {
      if (isWf) return TRD_VIN_BACKFILL_KEYS_EDGE.some(k => Boolean(String(incObj[k] || '').trim()));
      return Boolean(
        String(incObj.bl_ref || '').trim()
        || String(incObj._vin_backfilled_at || '').trim()
        || /in\s*transit|on\s*water/i.test(String(incObj.warehouse || ''))
      );
    }
    if (isPur) {
      const stLow = String(incObj.status || '').trim().toLowerCase();
      const isPreArrival = stLow === '' || stLow === 'on water' || stLow === 'ordered';
      return Boolean(
        stLow === 'on water'
        || incObj._unbilled_on_water
        || (isPreArrival && Boolean(String(incObj.eta_date || '').trim()))
      );
    }
    return false;
  }
  const scanAt = String(incObj._packing_scan_at || '').trim();
  if (scanAt && scanAt !== String(prev._packing_scan_at || '').trim()) return true;
  if (isTrk) {
    for (const k of TRD_VIN_BACKFILL_KEYS_EDGE) {
      if (!Object.prototype.hasOwnProperty.call(incObj, k)) continue;
      if (String(incObj[k] || '').trim() !== String(prev[k] || '').trim()) return true;
    }
  }
  if (isPur) {
    const stLow = String(incObj.status || '').trim().toLowerCase();
    if (stLow === 'on water' && String(prev.status || '').trim().toLowerCase() !== 'on water') {
      return true;
    }
    if (Object.prototype.hasOwnProperty.call(incObj, 'eta_date') && (stLow === '' || stLow === 'on water' || stLow === 'ordered')) {
      const nextEta = String(incObj.eta_date || '').trim();
      if (nextEta && nextEta !== String(prev.eta_date || '').trim()) return true;
    }
    if (Boolean(incObj._unbilled_on_water) && !Boolean(prev._unbilled_on_water)) return true;
  }
  return false;
}

const TRD_SALE_MARK_ALLOWED_KEYS_EDGE = new Set([
  'status', 'buyer', 'sold_invoice_id', 'company', 'domainTblKey',
  'rev', 'updated_at', 'updatedAt', '_revBumped'
]);

function canMarkTrdTruckSoldEdge(ek, incObj, prevObj, perms) {
  if (!incObj || typeof incObj !== 'object' || !perms || typeof perms !== 'object') return false;
  const rk = perms.roleKey;
  if (!(
    rk === 'Full Access (Owner)'
    || rk === 'Supervisor + Entry'
    || rk === 'Entry'
    || rk === 'Sales'
    || (rk === 'Custom' && perms.enterDispatch)
  )) {
    return false;
  }
  if (!/^WF::trd_trucks::/i.test(String(ek || ''))) return false;
  if (String(incObj.domainTblKey || 'trd_trucks').trim().toLowerCase() !== 'trd_trucks') return false;
  if (String(incObj.status || '').trim() !== 'Sold & Delivered' || Boolean(incObj.voided)) return false;
  if (isTrdPackingScanMutationEdge(ek, incObj, prevObj)) return false;
  if (prevObj === null || prevObj === undefined) {
    if (Boolean(incObj._packing_scan) || String(incObj._packing_scan_at || '').trim()) return false;
    return Object.keys(incObj).every(k => TRD_SALE_MARK_ALLOWED_KEYS_EDGE.has(k));
  }
  if (typeof prevObj !== 'object' || Boolean(prevObj.voided)) return false;
  const allKeys = new Set([...Object.keys(incObj), ...Object.keys(prevObj)]);
  for (const k of allKeys) {
    if (!TRD_SALE_MARK_ALLOWED_KEYS_EDGE.has(k) && JSON.stringify(incObj[k]) !== JSON.stringify(prevObj[k])) {
      return false;
    }
  }
  return true;
}

function validateCatalogMediaRowEdge(row, opts = {}) {
  if (!row || typeof row !== 'object') return { ok: false, status: 400, error: 'Invalid catalog media payload.' };
  const requireTarget = !(opts && opts.requireTarget === false);
  const thumb = String(row.thumb_url || '');
  if (thumb) {
    if (thumb.length > CATALOG_MEDIA_MAX_THUMB_CHARS_EDGE) {
      return { ok: false, status: 413, error: 'Catalog media thumbnail exceeds 48,000 char limit.' };
    }
    if (!CATALOG_MEDIA_THUMB_RE_EDGE.test(thumb)) {
      return { ok: false, status: 400, error: 'Catalog media thumbnail must be a base64 WebP, JPEG, or PNG data URL.' };
    }
  }
  if (row.voided) return { ok: true, status: 200, error: '' };
  if (!requireTarget) {
    if (Object.prototype.hasOwnProperty.call(row, 'scope_kind')) {
      const sk = String(row.scope_kind || '').trim().toLowerCase();
      if (!['model', 'vin', 'sku', 'record'].includes(sk)) {
        return { ok: false, status: 400, error: 'Catalog media scope_kind must be model, vin, sku, or record.' };
      }
    }
    if (Object.prototype.hasOwnProperty.call(row, 'target_key')) {
      const tk = String(row.target_key || '').trim();
      if (!tk || tk.length > 180) {
        return { ok: false, status: 400, error: 'Catalog media target_key is required (max 180 chars).' };
      }
    }
    return { ok: true, status: 200, error: '' };
  }
  const scopeKind = String(row.scope_kind || '').trim().toLowerCase();
  if (!['model', 'vin', 'sku', 'record'].includes(scopeKind)) {
    return { ok: false, status: 400, error: 'Catalog media scope_kind must be model, vin, sku, or record.' };
  }
  const targetKey = String(row.target_key || '').trim();
  if (!targetKey || targetKey.length > 180) {
    return { ok: false, status: 400, error: 'Catalog media target_key is required (max 180 chars).' };
  }
  return { ok: true, status: 200, error: '' };
}

function redactTrdReservationRowForBooksLens(row, canBooks) {
  if (canBooks || !row || typeof row !== 'object') return row;
  const dep = Number(row.deposit_linked_usd || 0) || 0;
  const hasDep = Boolean(row.has_deposit || dep > 0.005);
  return Object.assign({}, row, { deposit_linked_usd: 0, has_deposit: hasDep });
}

const PARTNER_DOM_BKTS_EDGE = new Set(['trd_partners', 'trd_partner_soa', 'hld_partners', 'hld_partners_dir']);
const PARTNER_EDIT_KEY_RE_EDGE = /::(?:PRT-TRD-|SOA-TRD-)|trd_partners|trd_partner_soa|hld_partners|Shareholders Cap Table|Partner SOA/i;
const BOOKS_DOM_BKTS_EDGE = new Set(['trd_promises']);
const BOOKS_EDIT_KEY_RE_EDGE = /::PRM-TRD-|trd_promises|Collection Promise/i;
const TRD_IMPORT_LANDED_BKTS_EDGE = new Set(['trd_purchases', 'trd_imports', 'trd_landed']);
const TRD_IMPORT_LANDED_EDIT_RE_EDGE = /^WF::(?:trd_purchases|trd_imports|trd_landed)::|::(?:IMP-|LC-)/i;
const TRD_VAT_ONLY_KEYS_EDGE = ['import_vat_usd', 'import_vat_lbp', 'taxable_base_usd'];
const TRD_LANDED_EXP_KEYS_EDGE = [
  'bayan_no', 'freight_usd', 'customs_usd', 'clearance_usd', 'insurance_usd',
  'landed_add_usd', 'total_landed_add', 'total_landed_usd', 'fob_usd',
  'allocated_usd', 'unallocated_usd', 'allocations'
];

function canManageTrdLandedAllocSession(session) {
  if (!session) return false;
  if (session.build_ticket) return true;
  if (String(session.status || 'Active').trim().toLowerCase() === 'suspended' || Boolean(session.locked)) return false;
  const lens = getSessionSeatLens(session);
  if (!lens || !lens.expenses) return false;
  const perms = getSessionWritePerms(session);
  if (perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry') return true;
  if (perms.roleKey === 'Custom') {
    return Boolean(perms.modifyData && (perms.enterAccounting || perms.enterMaster));
  }
  return false;
}

function isTrdLandedAllocMutationEdge(bucketOrEk, incObj, prevObj = null) {
  if (!incObj || typeof incObj !== 'object') return false;
  const keyStr = String(bucketOrEk || '').trim();
  const tblLow = String(incObj.domainTblKey || keyStr).trim().toLowerCase();
  const isLc = tblLow === 'trd_landed' || /^WF::trd_landed::/i.test(keyStr);
  if (!isLc) return false;
  const prev = (prevObj && typeof prevObj === 'object') ? prevObj : null;
  const allocAt = String(incObj._landed_alloc_at || '').trim();
  if (prev === null) {
    if (Boolean(incObj._landed_alloc) || Boolean(allocAt)) return true;
    return Array.isArray(incObj.allocations) && incObj.allocations.length > 0;
  }
  if (Boolean(incObj._landed_alloc) && !Boolean(prev._landed_alloc)) return true;
  if (allocAt && allocAt !== String(prev._landed_alloc_at || '').trim()) return true;
  for (const k of ['allocations', 'alloc_basis', 'apply_cost_uplift']) {
    if (Object.prototype.hasOwnProperty.call(incObj, k) && JSON.stringify(incObj[k]) !== JSON.stringify(prev[k])) {
      return true;
    }
  }
  return false;
}

const TRD_SHOWROOM_PRICE_BKTS_EDGE = new Set(['trd_trucks', 'trd_stock', 'trd_parts']);
const TRD_SHOWROOM_PRICE_EDIT_RE_EDGE = /^(?:WF::)?(?:trd_trucks|trd_stock|trd_parts)::/i;
const TRD_SHOWROOM_PRICE_ALLOWED_KEYS_EDGE = new Set([
  'list_price_usd', 'retail_usd', '_lc_price_edit', '_lc_price_edit_at',
  'company', 'domainTblKey', 'id', 'rev', 'updated_at', 'updatedAt', '_revBumped'
]);

function canEditTrdShowroomPriceSession(session) {
  if (!session) return false;
  if (session.build_ticket) return true;
  if (String(session.status || 'Active').trim().toLowerCase() === 'suspended' || Boolean(session.locked)) return false;
  const perms = getSessionWritePerms(session);
  return perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry' || perms.roleKey === 'Supervisor';
}

function isTrdShowroomPriceProtectedRecordEdge(obj, bucketOrEk = '') {
  if (!obj || typeof obj !== 'object') return false;
  const keyStr = String(bucketOrEk || '').trim();
  const tblLow = String(obj.domainTblKey || keyStr).trim().toLowerCase();
  if (!TRD_SHOWROOM_PRICE_BKTS_EDGE.has(tblLow) && !TRD_SHOWROOM_PRICE_EDIT_RE_EDGE.test(keyStr)) return false;
  return Boolean(obj._lc_price_edit || String(obj._lc_price_edit_at || '').trim());
}

function isTrdShowroomPriceMutationEdge(bucketOrEk, incObj, prevObj = null) {
  if (!incObj || typeof incObj !== 'object') return false;
  const keyStr = String(bucketOrEk || '').trim();
  const tblLow = String(incObj.domainTblKey || keyStr).trim().toLowerCase();
  const isEditKey = TRD_SHOWROOM_PRICE_EDIT_RE_EDGE.test(keyStr);
  if (!TRD_SHOWROOM_PRICE_BKTS_EDGE.has(tblLow) && !isEditKey) return false;
  const prev = (prevObj && typeof prevObj === 'object') ? prevObj : null;
  const priceAt = String(incObj._lc_price_edit_at || '').trim();
  const hasListVal = Object.prototype.hasOwnProperty.call(incObj, 'list_price_usd') && incObj.list_price_usd !== null && incObj.list_price_usd !== undefined && incObj.list_price_usd !== '';
  const hasRetailVal = Object.prototype.hasOwnProperty.call(incObj, 'retail_usd') && incObj.retail_usd !== null && incObj.retail_usd !== undefined && incObj.retail_usd !== '';
  if (prev === null) {
    if (Boolean(incObj._lc_price_edit) || Boolean(priceAt)) return true;
    if (isEditKey) return Boolean(hasListVal || hasRetailVal);
    return false;
  }
  if (Boolean(incObj._lc_price_edit) && !Boolean(prev._lc_price_edit)) return true;
  if (priceAt && priceAt !== String(prev._lc_price_edit_at || '').trim()) return true;
  for (const k of ['list_price_usd', 'retail_usd']) {
    if (Object.prototype.hasOwnProperty.call(incObj, k)) {
      const rawN = incObj[k];
      const rawP = prev[k];
      const nv = (rawN !== null && rawN !== undefined && rawN !== '') ? Number(rawN) : 0;
      const pv = (rawP !== null && rawP !== undefined && rawP !== '') ? Number(rawP) : 0;
      if (!Number.isFinite(nv)) return true;
      if (Math.abs(nv - (Number.isFinite(pv) ? pv : 0)) > 0.005) return true;
      if (isEditKey && !Object.prototype.hasOwnProperty.call(prev, k) && rawN !== null && rawN !== undefined && rawN !== '') return true;
    }
  }
  return false;
}

function isPureTrdShowroomPriceEditEdge(bucketOrEk, incObj, prevObj = null) {
  if (!incObj || typeof incObj !== 'object') return false;
  const keyStr = String(bucketOrEk || '').trim();
  const tblLow = String(incObj.domainTblKey || keyStr).trim().toLowerCase();
  if (!TRD_SHOWROOM_PRICE_BKTS_EDGE.has(tblLow) && !TRD_SHOWROOM_PRICE_EDIT_RE_EDGE.test(keyStr)) return false;
  if (Boolean(incObj.voided)) return false;
  if (hasAnyGpsField(incObj) || hasExplicitGpsKeyInPayload(incObj)) return false;
  for (const k of ['list_price_usd', 'retail_usd']) {
    if (Object.prototype.hasOwnProperty.call(incObj, k)) {
      const rawV = incObj[k];
      if (rawV === null || rawV === undefined || rawV === '' || typeof rawV === 'boolean') return false;
      const v = Number(rawV);
      if (!Number.isFinite(v) || v <= 0.005) return false;
    }
  }
  const prev = (prevObj && typeof prevObj === 'object') ? prevObj : null;
  if (prev === null) {
    const keys = Object.keys(incObj);
    if (!keys.length || !keys.every(k => TRD_SHOWROOM_PRICE_ALLOWED_KEYS_EDGE.has(k))) return false;
    return Boolean(incObj._lc_price_edit || Object.prototype.hasOwnProperty.call(incObj, 'list_price_usd') || Object.prototype.hasOwnProperty.call(incObj, 'retail_usd'));
  }
  if (Boolean(prev.voided)) return false;
  const allKeys = new Set([...Object.keys(incObj), ...Object.keys(prev)]);
  const changed = [];
  for (const k of allKeys) {
    if (JSON.stringify(incObj[k]) !== JSON.stringify(prev[k])) changed.push(k);
  }
  if (!changed.length || !changed.every(k => TRD_SHOWROOM_PRICE_ALLOWED_KEYS_EDGE.has(k))) return false;
  return changed.some(k => k === 'list_price_usd' || k === 'retail_usd' || k === '_lc_price_edit' || k === '_lc_price_edit_at');
}

function redactTrdImportLandedForLensEdge(row, canExpenses, canTax) {
  if ((canExpenses && canTax) || !row || typeof row !== 'object') return row;
  const out = Object.assign({}, row);
  for (const k of TRD_VAT_ONLY_KEYS_EDGE) delete out[k];
  if (!canExpenses) {
    for (const k of TRD_LANDED_EXP_KEYS_EDGE) delete out[k];
  }
  return out;
}

function preserveTrdImportVatForNoTaxEdge(nextRow, prevRow, canExpenses, canTax) {
  if ((canExpenses && canTax) || !nextRow || typeof nextRow !== 'object') return nextRow;
  const keys = canExpenses ? TRD_VAT_ONLY_KEYS_EDGE : [...TRD_VAT_ONLY_KEYS_EDGE, ...TRD_LANDED_EXP_KEYS_EDGE];
  for (const k of keys) {
    if (prevRow && typeof prevRow === 'object' && Object.prototype.hasOwnProperty.call(prevRow, k)) {
      nextRow[k] = prevRow[k];
    } else {
      delete nextRow[k];
    }
  }
  return nextRow;
}

function preserveTrdResDepositForNoBooks(nextRow, prevRow, canBooks) {
  if (canBooks || !nextRow || typeof nextRow !== 'object') return nextRow;
  if (prevRow && typeof prevRow === 'object') {
    const prevDep = Number(prevRow.deposit_linked_usd || 0) || 0;
    const prevHasDep = Boolean(prevRow.has_deposit || prevDep > 0.005);
    if (prevRow.deposit_linked_usd !== undefined) nextRow.deposit_linked_usd = prevDep;
    else delete nextRow.deposit_linked_usd;
    nextRow.has_deposit = prevHasDep;
  } else {
    nextRow.deposit_linked_usd = 0;
    nextRow.has_deposit = false;
  }
  return nextRow;
}

export function canUserRowAuthorizeOverride(row, fieldId, unlockAll) {
  if (!row) return false;
  if (isSupervisorOrOwnerRole(row.role, row.id)) return true;
  const roleStr = String(row.role || '').trim();
  const cp = safeJsonParse(row.custom_perms, null);
  if (cp && typeof cp === 'object' && cp.unlocks && typeof cp.unlocks === 'object' && (/^custom/i.test(roleStr) || cp.unlocksCustomized === true)) {
    if (unlockAll) {
      return OVERRIDE_UNLOCK_KEYS.every(k => cp.unlocks[k] === true);
    }
    const uk = OVERRIDE_FIELD_TO_UNLOCK_KEY[String(fieldId || '').trim()];
    return Boolean(uk && cp.unlocks[uk] === true);
  }
  return false;
}

export function shareAnyAllowedCompany(sessA, sessB) {
  if (!sessA || !sessB) return false;
  if (isOwnerOrFullGroupSession(sessA) || isOwnerOrFullGroupSession(sessB)) {
    const aList = parseAllowedCompanies(sessA.companies);
    const bList = parseAllowedCompanies(sessB.companies);
    if ((aList.includes('*') || isOwnerOrFullGroupSession(sessA)) && (bList.length > 0 || isOwnerOrFullGroupSession(sessB))) return true;
    if ((bList.includes('*') || isOwnerOrFullGroupSession(sessB)) && (aList.length > 0 || isOwnerOrFullGroupSession(sessA))) return true;
  }
  const aCos = parseAllowedCompanies(sessA.companies).map(c => CANON_COMPANY_MAP[c.replace(/\s+/g, ' ')] || c);
  const bCos = new Set(parseAllowedCompanies(sessB.companies).map(c => CANON_COMPANY_MAP[c.replace(/\s+/g, ' ')] || c));
  return aCos.some(c => bCos.has(c));
}

export async function handleVerifyOverride(request, env, session, body, url) {
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Supervisor override API is disabled for demo sandbox headers.' }, 403);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Edge database unavailable.' }, 503);

  if (request.method === 'GET') {
    if (!isOwnerOrFullGroupSession(session) && !isSupervisorOrOwnerRole(session.role, session.sub)) {
      return jsonResponse({ ok: false, error: 'Supervisor or Owner privileges are required to view override audit logs.' }, 403);
    }
    await ensureOverrideAuditSchema(env.DB);
    const lim = Math.min(200, Math.max(1, parseInt((url && url.searchParams && url.searchParams.get('limit')) || '50', 10) || 50));
    const res = await env.DB.prepare('SELECT * FROM override_audit ORDER BY created_at DESC LIMIT ?1').bind(lim).all();
    const isFullOwner = isOwnerOrFullGroupSession(session);
    const audits = (res.results || []).filter(r => {
      if (isFullOwner) return true;
      const co = String(r.company || '').trim();
      if (co) return canAccessSentinelScope(session, co);
      return String(r.supervisor_user_id || '') === String(session.sub || '') || String(r.caller_user_id || '') === String(session.sub || '');
    }).map(r => Object.assign({}, r, { unlock_all: Boolean(r.unlock_all) }));
    return jsonResponse({ ok: true, audits });
  }

  if (body && body.passkey_assertion) {
    return verifyPasskeyOverrideAssertion(request, env, session, body, url);
  }
  if (body && body.totp_code !== undefined && String(body.totp_code || '').trim() !== '') {
    return verifyTotpOverrideCode(request, env, session, body);
  }

  const email = String((body && body.email) || '').trim().toLowerCase();
  const pin = String((body && body.pin) || '').trim();
  const company = String((body && body.company) || '').trim().slice(0, 80);
  const formKey = String((body && body.form_key) || '').trim().slice(0, 60);
  const fieldId = String((body && body.field_id) || '').trim().slice(0, 80);
  const fieldLabel = String((body && body.field_label) || '').trim().slice(0, 120);
  const unlockAll = Boolean(body && body.unlock_all === true);
  const recordId = String((body && body.record_id) || '').trim().slice(0, 80);

  const ipHash = await hashClientIp(request);
  const callerKey = String(session.sub || session.email || 'anon').trim().toLowerCase();
  const callerLockKey = `rl:lock_ov_caller:${callerKey}`;
  const pairLockKey = email ? `rl:lock_ov_pair:${ipHash}:${email}` : '';
  const ovLockKeys = pairLockKey ? [callerLockKey, pairLockKey] : [callerLockKey];

  const nowCheckMs = Date.now();
  let maxOvLockedUntil = 0;
  for (const lk of ovLockKeys) {
    const entry = await readLockEntry(env.DB, lk);
    if (entry && Number(entry.lockedUntilMs || 0) > nowCheckMs) {
      maxOvLockedUntil = Math.max(maxOvLockedUntil, Number(entry.lockedUntilMs));
    }
  }
  if (maxOvLockedUntil > nowCheckMs) {
    const retrySec = Math.max(1, Math.ceil((maxOvLockedUntil - nowCheckMs) / 1000));
    return jsonResponse({
      ok: false,
      rate_limited: true,
      retry_after_sec: retrySec,
      error: `Too many failed override attempts. Please wait ${Math.max(1, Math.ceil(retrySec / 60))} minute(s).`
    }, 429, { 'Retry-After': String(retrySec) });
  }

  if (!email || !pin) {
    return jsonResponse({ ok: false, error: 'Supervisor email and Access PIN are required.' }, 400);
  }

  const failOverride = async (errMsg, status = 401) => {
    const memCaller = checkSlidingRateLimit(`ov_fail_caller:${callerKey}`, 5, 300000);
    const memPair = email ? checkSlidingRateLimit(`ov_fail_pair:${ipHash}:${email}`, 5, 300000) : { allowed: true };
    let throttled = !memCaller.allowed || !memPair.allowed;
    let retrySec = throttled ? 300 : 0;
    try {
      const fMs = Date.now();
      const fIso = new Date(fMs).toISOString();
      for (const lk of ovLockKeys) {
        const lState = await bumpLockCounter(env.DB, lk, LOCKOUT_WINDOW_MS, fMs, fIso);
        if (Number(lState.lockedUntilMs || 0) > fMs) {
          throttled = true;
          retrySec = Math.max(retrySec, Math.ceil((Number(lState.lockedUntilMs) - fMs) / 1000));
        }
      }
    } catch (_) {}
    if (throttled) {
      const waitSec = Math.max(1, retrySec);
      return jsonResponse({
        ok: false,
        rate_limited: true,
        retry_after_sec: waitSec,
        error: `Too many failed override attempts. Please wait ${Math.max(1, Math.ceil(waitSec / 60))} minute(s).`
      }, 429, { 'Retry-After': String(waitSec) });
    }
    return jsonResponse({ ok: false, error: errMsg }, status);
  };

  const row = await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(email).first();
  if (!row || String(row.status || '') === 'Suspended') {
    await verifySeatPin(pin, DUMMY_OVERRIDE_PBKDF2);
    return failOverride('Invalid Supervisor email or Access PIN.', 401);
  }

  // Always perform constant-time PBKDF2 work first, then check role & company RLS BEFORE PIN validity
  // so unauthorized/cross-BU targets never leak a 401-vs-403 PIN oracle.
  const expectedPin = String(row.pin_code || '').trim();
  const pinCheck = expectedPin
    ? await verifySeatPin(pin, expectedPin)
    : (await verifySeatPin(pin, DUMMY_OVERRIDE_PBKDF2), { ok: false, needsUpgrade: false });

  if (!canUserRowAuthorizeOverride(row, fieldId, unlockAll)) {
    return failOverride('Supervisor or Owner privileges are required to authorize field overrides.', 403);
  }

  const supSessionLike = {
    sub: row.id,
    email: row.email,
    role: row.role,
    companies: row.companies,
    pbi: row.pbi_access || 'partial'
  };
  const normCo = company.toLowerCase().replace(/\s+/g, ' ');
  if (normCo && normCo !== 'all' && normCo !== 'all bus' && normCo !== 'shared') {
    if (!canAccessSentinelScope(session, company)) {
      return failOverride('Caller session is not authorized for this company scope.', 403);
    }
    if (!canAccessSentinelScope(supSessionLike, company)) {
      return failOverride('Authorizing Supervisor does not have access to this company.', 403);
    }
  } else if (normCo === 'all' || normCo === 'all bus') {
    if (!isOwnerOrFullGroupSession(session) || !isOwnerOrFullGroupSession(supSessionLike)) {
      return failOverride('Group-wide override requires full-group Owner authorization.', 403);
    }
  } else if (!shareAnyAllowedCompany(session, supSessionLike)) {
    return failOverride('Authorizing Supervisor does not share an assigned company with this session.', 403);
  }

  if (!pinCheck.ok) {
    return failOverride('Invalid Supervisor email or Access PIN.', 401);
  }
  if (pinCheck.needsUpgrade) {
    await upgradePlaintextSeatPinIfNeeded(env.DB, row, pin);
  }

  await ensureOverrideAuditSchema(env.DB);
  const randBytes = crypto.getRandomValues(new Uint8Array(4));
  const randHex = Array.from(randBytes).map(b => b.toString(16).padStart(2, '0')).join('');
  const auditId = `ova-${Date.now()}-${randHex}`;
  const createdAt = new Date().toISOString();

  await Promise.all([
    env.DB.prepare(
      `INSERT INTO override_audit (
         id, created_at, caller_user_id, caller_email, caller_role,
         supervisor_user_id, supervisor_email, supervisor_name, supervisor_role,
         company, form_key, field_id, field_label, unlock_all, record_id, ip_hash
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`
    ).bind(
      auditId,
      createdAt,
      String(session.sub || ''),
      String(session.email || ''),
      String(session.role || ''),
      String(row.id || ''),
      String(row.email || ''),
      String(row.full_name || ''),
      String(row.role || ''),
      company,
      formKey,
      fieldId || (unlockAll ? '__all' : ''),
      fieldLabel,
      unlockAll ? 1 : 0,
      recordId,
      ipHash
    ).run(),
    ...ovLockKeys.map(lk => env.DB.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(lk).run().catch(() => {}))
  ]);

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    created_at: createdAt,
    company,
    field_id: fieldId || (unlockAll ? '__all' : ''),
    unlock_all: unlockAll,
    authorized_by: {
      id: row.id,
      full_name: row.full_name || '',
      email: row.email || '',
      role: row.role || ''
    }
  });
}

// ---------------------------------------------------------------------------
// Remote override approval (Phase 5): an Entry seat asks, any eligible approver signed in elsewhere
// approves or denies with one tap. An approval writes the same override_audit row as the PIN path
// (supervisor = approver), so the audit trail is identical.
// ---------------------------------------------------------------------------
const OVR_REQ_TTL_MS = 10 * 60 * 1000;
const OVR_REQ_MAX_PENDING = 3;
const OVR_REQ_MAX_PER_HOUR = 20;

let _overrideRequestsSchemaReady = false;
async function ensureOverrideRequestsSchema(db) {
  if (!db || _overrideRequestsSchemaReady) return;
  try {
    await db.batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS override_requests (
           id TEXT PRIMARY KEY,
           created_at TEXT NOT NULL DEFAULT '',
           expires_at TEXT NOT NULL DEFAULT '',
           status TEXT NOT NULL DEFAULT 'pending',
           caller_user_id TEXT DEFAULT '',
           caller_email TEXT DEFAULT '',
           caller_name TEXT DEFAULT '',
           caller_role TEXT DEFAULT '',
           company TEXT DEFAULT '',
           form_key TEXT DEFAULT '',
           field_id TEXT DEFAULT '',
           field_label TEXT DEFAULT '',
           unlock_all INTEGER DEFAULT 0,
           record_id TEXT DEFAULT '',
           reason TEXT DEFAULT '',
           decided_by_user_id TEXT DEFAULT '',
           decided_by_email TEXT DEFAULT '',
           decided_by_name TEXT DEFAULT '',
           decided_by_role TEXT DEFAULT '',
           decided_at TEXT DEFAULT '',
           decision_note TEXT DEFAULT '',
           audit_id TEXT DEFAULT '',
           ip_hash TEXT DEFAULT ''
         )`
      ),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_override_requests_status_exp ON override_requests (status, expires_at)'),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_override_requests_caller_created ON override_requests (caller_user_id, created_at)')
    ]);
    _overrideRequestsSchemaReady = true;
  } catch (_) {}
}

function randHex8() {
  const b = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
}

function sessionLikeFromUserRow(row) {
  if (!row) return null;
  return { sub: row.id, email: row.email, role: row.role, companies: row.companies, pbi: row.pbi_access || 'partial' };
}

function isActiveUserRow(row) {
  return Boolean(row) && String(row.status || 'Active') !== 'Suspended';
}

async function loadUserRowById(db, id) {
  const uid = String(id || '').trim();
  if (!uid) return null;
  return (await db.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(uid).first()) || null;
}

// Same caller/approver company rules as handleVerifyOverride, evaluated on fresh users rows.
function overrideScopeAllows(callerSess, approverSess, company) {
  const normCo = String(company || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (normCo && normCo !== 'all' && normCo !== 'all bus' && normCo !== 'shared') {
    return canAccessSentinelScope(callerSess, company) && canAccessSentinelScope(approverSess, company);
  }
  if (normCo === 'all' || normCo === 'all bus') {
    return isOwnerOrFullGroupSession(callerSess) && isOwnerOrFullGroupSession(approverSess);
  }
  return shareAnyAllowedCompany(callerSess, approverSess);
}

function isEligibleOverrideApprover(approverRow, reqRow, callerRow) {
  if (!isActiveUserRow(approverRow) || !reqRow) return false;
  if (String(approverRow.id || '') === String(reqRow.caller_user_id || '')) return false;
  const apEmail = String(approverRow.email || '').trim().toLowerCase();
  if (apEmail && apEmail === String(reqRow.caller_email || '').trim().toLowerCase()) return false;
  if (!canUserRowAuthorizeOverride(approverRow, reqRow.field_id, Boolean(Number(reqRow.unlock_all)))) return false;
  if (!isActiveUserRow(callerRow)) return false;
  return overrideScopeAllows(sessionLikeFromUserRow(callerRow), sessionLikeFromUserRow(approverRow), reqRow.company);
}

function effectiveOverrideStatus(row, nowIso) {
  const st = String(row.status || '');
  if (st === 'pending' && String(row.expires_at || '') <= nowIso) return 'expired';
  return st;
}

function publicOverrideRequest(row, nowIso = new Date().toISOString()) {
  const decidedId = String(row.decided_by_user_id || '');
  return {
    id: row.id,
    created_at: row.created_at,
    expires_at: row.expires_at,
    status: effectiveOverrideStatus(row, nowIso),
    company: row.company || '',
    form_key: row.form_key || '',
    field_id: row.field_id || '',
    field_label: row.field_label || '',
    unlock_all: Boolean(Number(row.unlock_all)),
    record_id: row.record_id || '',
    reason: row.reason || '',
    caller: {
      user_id: row.caller_user_id || '',
      email: row.caller_email || '',
      full_name: row.caller_name || '',
      role: row.caller_role || ''
    },
    decided_by: decidedId ? {
      user_id: decidedId,
      email: row.decided_by_email || '',
      full_name: row.decided_by_name || '',
      role: row.decided_by_role || ''
    } : null,
    decided_at: row.decided_at || null,
    decision_note: row.decision_note || '',
    audit_id: row.audit_id || null
  };
}

// Web Push (functions/_lib/approval_push.js): tell eligible approvers about a new request, and close the
// notification once it is decided, cancelled or expired. Runs after the response (context.waitUntil), is a
// no-op until VAPID is configured (env vars or shared D1 keypair), and uses the same eligibility rule as the inbox above.
function dispatchOverridePush(context, env, reqRow, kind) {
  if (!reqRow || !isWebPushConfigured(env)) return null;
  const db = env.DB;
  const job = sendOverrideRequestPush(env, reqRow, kind, {
    isEligible: (approverRow, callerRow, r) => isEligibleOverrideApprover(approverRow, r, callerRow),
    loadUserRowById: (id) => loadUserRowById(db, id)
  }).catch(() => null);
  if (context && typeof context.waitUntil === 'function') {
    try { context.waitUntil(job); } catch (_) {}
  }
  return job;
}

async function sweepExpiredOverrideRequests(db, nowIso, context = null, env = null) {
  try {
    if (env && isWebPushConfigured(env)) {
      // Expire row by row so each approver's open notification can be closed (bounded per call).
      const res = await db.prepare(
        "SELECT * FROM override_requests WHERE status = 'pending' AND expires_at <= ?1 ORDER BY expires_at LIMIT 25"
      ).bind(nowIso).all();
      for (const row of (res.results || [])) {
        const r = await db.prepare("UPDATE override_requests SET status = 'expired' WHERE id = ?1 AND status = 'pending'").bind(row.id).run();
        if (r && r.meta && Number(r.meta.changes || 0) === 1) dispatchOverridePush(context, env, Object.assign({}, row, { status: 'expired' }), 'closed');
      }
    }
    await db.prepare("UPDATE override_requests SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?1").bind(nowIso).run();
  } catch (_) {}
}

export async function handleOverrideRequests(request, env, session, body, url, context = null) {
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Override approval API is disabled for demo sandbox headers.' }, 403);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Edge database unavailable.' }, 503);
  const db = env.DB;
  await ensureOverrideRequestsSchema(db);
  const me = String(session.sub || '').trim();
  if (!me) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const notFound = () => jsonResponse({ ok: false, error: 'Request not found.' }, 404);

  const callerCache = new Map();
  const callerRowFor = async (uid) => {
    const k = String(uid || '');
    if (!callerCache.has(k)) callerCache.set(k, await loadUserRowById(db, k));
    return callerCache.get(k);
  };

  if (request.method === 'GET') {
    const qp = (url && url.searchParams) || new URLSearchParams();
    const id = String(qp.get('id') || '').trim();
    if (id) {
      const row = await db.prepare('SELECT * FROM override_requests WHERE id = ?1 LIMIT 1').bind(id.slice(0, 80)).first();
      if (!row) return notFound();
      if (String(row.caller_user_id || '') !== me) {
        const ap = await loadUserRowById(db, me);
        if (!isEligibleOverrideApprover(ap, row, await callerRowFor(row.caller_user_id))) return notFound();
      }
      // The requester's wait poll is usually the first to see a request run out: close approvers' notifications.
      if (String(row.status || '') === 'pending' && effectiveOverrideStatus(row, nowIso) === 'expired' && isWebPushConfigured(env)) {
        await sweepExpiredOverrideRequests(db, nowIso, context, env);
      }
      return jsonResponse({ ok: true, request: publicOverrideRequest(row, nowIso) });
    }
    if (String(qp.get('status') || '').trim() === 'pending') {
      await sweepExpiredOverrideRequests(db, nowIso, context, env);
      const ap = await loadUserRowById(db, me);
      if (!isActiveUserRow(ap)) return jsonResponse({ ok: true, requests: [] });
      const res = await db.prepare(
        "SELECT * FROM override_requests WHERE status = 'pending' AND expires_at > ?1 ORDER BY created_at DESC LIMIT 300"
      ).bind(nowIso).all();
      const out = [];
      for (const row of (res.results || [])) {
        if (out.length >= 50) break;
        if (isEligibleOverrideApprover(ap, row, await callerRowFor(row.caller_user_id))) out.push(publicOverrideRequest(row, nowIso));
      }
      return jsonResponse({ ok: true, requests: out });
    }
    if (String(qp.get('mine') || '').trim() === '1') {
      await sweepExpiredOverrideRequests(db, nowIso, context, env);
      const since = new Date(nowMs - 86400000).toISOString();
      const res = await db.prepare(
        'SELECT * FROM override_requests WHERE caller_user_id = ?1 AND created_at > ?2 ORDER BY created_at DESC LIMIT 20'
      ).bind(me, since).all();
      return jsonResponse({ ok: true, requests: (res.results || []).map(r => publicOverrideRequest(r, nowIso)) });
    }
    return jsonResponse({ ok: false, error: 'Pass id, status=pending or mine=1.' }, 400);
  }

  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  const op = String((body && body.op) || '').trim();

  if (op === 'create') {
    const company = String((body && body.company) || '').trim().slice(0, 80);
    const formKey = String((body && body.form_key) || '').trim().slice(0, 60);
    const fieldId = String((body && body.field_id) || '').trim().slice(0, 80);
    const fieldLabel = String((body && body.field_label) || '').trim().slice(0, 120);
    const unlockAll = Boolean(body && body.unlock_all === true);
    const recordId = String((body && body.record_id) || '').trim().slice(0, 80);
    const reason = String((body && body.reason) || '').trim().slice(0, 200);
    if (!fieldId && !unlockAll) return jsonResponse({ ok: false, error: 'A field_id or unlock_all is required.' }, 400);

    const callerRow = await loadUserRowById(db, me);
    if (!isActiveUserRow(callerRow)) return jsonResponse({ ok: false, error: 'Your seat is not active.' }, 403);
    const callerSess = sessionLikeFromUserRow(callerRow);
    const normCo = company.toLowerCase().replace(/\s+/g, ' ');
    if (normCo && normCo !== 'all' && normCo !== 'all bus' && normCo !== 'shared') {
      if (!canAccessSentinelScope(callerSess, company)) {
        return jsonResponse({ ok: false, error: 'Caller session is not authorized for this company scope.' }, 403);
      }
    } else if ((normCo === 'all' || normCo === 'all bus') && !isOwnerOrFullGroupSession(callerSess)) {
      return jsonResponse({ ok: false, error: 'Group-wide override requires full-group Owner authorization.' }, 403);
    }

    const id = `ovr-${nowMs}-${randHex8()}`;
    const expiresAt = new Date(nowMs + OVR_REQ_TTL_MS).toISOString();
    const hourAgo = new Date(nowMs - 3600000).toISOString();
    const ipHash = await hashClientIp(request);
    const row = {
      id, created_at: nowIso, expires_at: expiresAt, status: 'pending',
      caller_user_id: me,
      caller_email: String(callerRow.email || session.email || ''),
      caller_name: String(callerRow.full_name || session.name || ''),
      caller_role: String(callerRow.role || session.role || ''),
      company, form_key: formKey, field_id: fieldId, field_label: fieldLabel,
      unlock_all: unlockAll ? 1 : 0, record_id: recordId, reason
    };
    // Both limits are enforced inside the INSERT itself so two concurrent creates cannot both slip past them.
    const ins = await db.prepare(
      `INSERT INTO override_requests (
         id, created_at, expires_at, status, caller_user_id, caller_email, caller_name, caller_role,
         company, form_key, field_id, field_label, unlock_all, record_id, reason, ip_hash
       ) SELECT ?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15
       WHERE (SELECT COUNT(*) FROM override_requests WHERE caller_user_id = ?4 AND status = 'pending' AND expires_at > ?2) < ?16
         AND (SELECT COUNT(*) FROM override_requests WHERE caller_user_id = ?4 AND created_at > ?17) < ?18`
    ).bind(
      id, nowIso, expiresAt, me, row.caller_email, row.caller_name, row.caller_role,
      company, formKey, fieldId, fieldLabel, row.unlock_all, recordId, reason, ipHash,
      OVR_REQ_MAX_PENDING, hourAgo, OVR_REQ_MAX_PER_HOUR
    ).run();
    if (!ins || !ins.meta || Number(ins.meta.changes || 0) < 1) {
      const pend = await db.prepare(
        "SELECT COUNT(*) AS n FROM override_requests WHERE caller_user_id = ?1 AND status = 'pending' AND expires_at > ?2"
      ).bind(me, nowIso).first();
      if (Number((pend && pend.n) || 0) >= OVR_REQ_MAX_PENDING) {
        return jsonResponse({ ok: false, rate_limited: true, error: `You already have ${OVR_REQ_MAX_PENDING} requests waiting. Wait for an answer or cancel one first.` }, 429);
      }
      return jsonResponse({ ok: false, rate_limited: true, error: `You can send at most ${OVR_REQ_MAX_PER_HOUR} approval requests per hour.` }, 429);
    }
    dispatchOverridePush(context, env, row, 'new');
    return jsonResponse({ ok: true, request: publicOverrideRequest(row, nowIso) });
  }

  if (op === 'decide' || op === 'cancel') {
    const id = String((body && body.id) || '').trim().slice(0, 80);
    if (!id) return jsonResponse({ ok: false, error: 'Request id is required.' }, 400);
    const row = await db.prepare('SELECT * FROM override_requests WHERE id = ?1 LIMIT 1').bind(id).first();
    if (!row) return notFound();
    const isCaller = String(row.caller_user_id || '') === me;
    const conflict = () => jsonResponse({ ok: false, error: 'This request was already decided or has expired.' }, 409);

    if (op === 'cancel') {
      if (!isCaller) {
        const ap = await loadUserRowById(db, me);
        if (!isEligibleOverrideApprover(ap, row, await callerRowFor(row.caller_user_id))) return notFound();
        return jsonResponse({ ok: false, error: 'Only the seat that sent this request can cancel it.' }, 403);
      }
      const r = await db.prepare(
        "UPDATE override_requests SET status = 'cancelled', decided_at = ?2 WHERE id = ?1 AND caller_user_id = ?3 AND status = 'pending' AND expires_at > ?2"
      ).bind(id, nowIso, me).run();
      if (!r || !r.meta || Number(r.meta.changes || 0) < 1) return conflict();
      const fresh = await db.prepare('SELECT * FROM override_requests WHERE id = ?1 LIMIT 1').bind(id).first();
      dispatchOverridePush(context, env, fresh || Object.assign({}, row, { status: 'cancelled' }), 'closed');
      return jsonResponse({ ok: true, request: publicOverrideRequest(fresh || row, nowIso) });
    }

    // Visibility first, then input validation, so a seat that cannot see the request learns nothing about it.
    if (isCaller) {
      return jsonResponse({ ok: false, error: 'You cannot decide your own request. Another approver must answer it.' }, 403);
    }
    const ap = await loadUserRowById(db, me);
    if (!isEligibleOverrideApprover(ap, row, await callerRowFor(row.caller_user_id))) return notFound();
    const decision = String((body && body.decision) || '').trim().toLowerCase();
    if (decision !== 'approve' && decision !== 'deny') {
      return jsonResponse({ ok: false, error: "decision must be 'approve' or 'deny'." }, 400);
    }
    const note = String((body && body.note) || '').trim().slice(0, 200);

    const apId = String(ap.id || '');
    const apEmail = String(ap.email || '');
    const apName = String(ap.full_name || '');
    const apRole = String(ap.role || '');

    if (decision === 'deny') {
      const r = await db.prepare(
        `UPDATE override_requests SET status = 'denied', decided_by_user_id = ?2, decided_by_email = ?3, decided_by_name = ?4,
           decided_by_role = ?5, decided_at = ?6, decision_note = ?7
         WHERE id = ?1 AND status = 'pending' AND expires_at > ?6`
      ).bind(id, apId, apEmail, apName, apRole, nowIso, note).run();
      if (!r || !r.meta || Number(r.meta.changes || 0) < 1) return conflict();
    } else {
      await ensureOverrideAuditSchema(db);
      const auditId = `ova-${nowMs}-${randHex8()}`;
      // One D1 batch = one transaction: the status flip and the audit row land together or not at all,
      // and the audit INSERT only fires when this call's UPDATE won the race (audit_id matches).
      await db.batch([
        db.prepare(
          `UPDATE override_requests SET status = 'approved', decided_by_user_id = ?2, decided_by_email = ?3, decided_by_name = ?4,
             decided_by_role = ?5, decided_at = ?6, decision_note = ?7, audit_id = ?8
           WHERE id = ?1 AND status = 'pending' AND expires_at > ?6`
        ).bind(id, apId, apEmail, apName, apRole, nowIso, note, auditId),
        db.prepare(
          `INSERT INTO override_audit (
             id, created_at, caller_user_id, caller_email, caller_role,
             supervisor_user_id, supervisor_email, supervisor_name, supervisor_role,
             company, form_key, field_id, field_label, unlock_all, record_id, ip_hash
           ) SELECT ?1, ?2, caller_user_id, caller_email, caller_role, ?3, ?4, ?5, ?6,
             company, form_key, CASE WHEN field_id = '' AND unlock_all = 1 THEN '__all' ELSE field_id END,
             field_label, unlock_all, record_id, ip_hash
           FROM override_requests WHERE id = ?7 AND status = 'approved' AND audit_id = ?1`
        ).bind(auditId, nowIso, apId, apEmail, apName, apRole, id)
      ]);
      const after = await db.prepare('SELECT * FROM override_requests WHERE id = ?1 LIMIT 1').bind(id).first();
      if (!after || String(after.audit_id || '') !== auditId) return conflict();
      dispatchOverridePush(context, env, after, 'closed');
      return jsonResponse({ ok: true, request: publicOverrideRequest(after, nowIso) });
    }
    const fresh = await db.prepare('SELECT * FROM override_requests WHERE id = ?1 LIMIT 1').bind(id).first();
    dispatchOverridePush(context, env, fresh || Object.assign({}, row, { status: 'denied' }), 'closed');
    return jsonResponse({ ok: true, request: publicOverrideRequest(fresh || row, nowIso) });
  }

  return jsonResponse({ ok: false, error: 'Unknown op.' }, 400);
}

// ---------------------------------------------------------------------------
// Per-seat saved table views (Phase 5). Strictly scoped to session.sub.
// ---------------------------------------------------------------------------
const SAVED_VIEW_KEY_RE = /^[A-Za-z0-9_.:\-]{1,80}$/;
const SAVED_VIEW_MAX_PAYLOAD_BYTES = 16 * 1024;
const SAVED_VIEW_MAX_PER_TABLE = 30;
const SAVED_VIEW_MAX_PER_SEAT = 200;

let _savedViewsSchemaReady = false;
async function ensureSavedViewsSchema(db) {
  if (!db || _savedViewsSchemaReady) return;
  try {
    await db.batch([
      db.prepare(
        `CREATE TABLE IF NOT EXISTS saved_views (
           id TEXT PRIMARY KEY,
           user_id TEXT NOT NULL DEFAULT '',
           table_key TEXT NOT NULL DEFAULT '',
           name TEXT NOT NULL DEFAULT '',
           payload_json TEXT NOT NULL DEFAULT '{}',
           use_count INTEGER DEFAULT 0,
           last_used_at TEXT DEFAULT '',
           created_at TEXT DEFAULT '',
           updated_at TEXT DEFAULT ''
         )`
      ),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_saved_views_user_table ON saved_views (user_id, table_key)')
    ]);
    _savedViewsSchemaReady = true;
  } catch (_) {}
}

function publicSavedView(row) {
  return {
    id: row.id,
    table_key: row.table_key,
    name: row.name,
    payload: safeJsonParse(row.payload_json, {}),
    use_count: Number(row.use_count || 0),
    last_used_at: row.last_used_at || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null
  };
}

export async function handleSavedViews(request, env, session, body) {
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Saved views are disabled for demo sandbox headers.' }, 403);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Edge database unavailable.' }, 503);
  const db = env.DB;
  await ensureSavedViewsSchema(db);
  const me = String(session.sub || '').trim();
  if (!me) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  const notFound = () => jsonResponse({ ok: false, error: 'Saved view not found.' }, 404);
  const loadOwn = async (id) => (await db.prepare('SELECT * FROM saved_views WHERE id = ?1 AND user_id = ?2 LIMIT 1').bind(id, me).first()) || null;

  if (request.method === 'GET') {
    // Frequency-first: most-used views lead.
    const res = await db.prepare(
      'SELECT * FROM saved_views WHERE user_id = ?1 ORDER BY use_count DESC, last_used_at DESC, created_at DESC LIMIT 500'
    ).bind(me).all();
    return jsonResponse({ ok: true, views: (res.results || []).map(publicSavedView) });
  }
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);

  const op = String((body && body.op) || '').trim();
  const nowIso = new Date().toISOString();

  if (op === 'save') {
    const id = String((body && body.id) || '').trim();
    const tableKey = String((body && body.table_key) || '').trim();
    const name = String((body && body.name) || '').trim();
    const payload = body ? body.payload : undefined;
    if (!SAVED_VIEW_KEY_RE.test(tableKey)) return jsonResponse({ ok: false, error: 'table_key must be 1 to 80 letters, digits or _ . : -' }, 400);
    if (!name || name.length > 60) return jsonResponse({ ok: false, error: 'View name must be 1 to 60 characters.' }, 400);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse({ ok: false, error: 'payload must be a JSON object.' }, 400);
    }
    const payloadJson = JSON.stringify(payload);
    if (new TextEncoder().encode(payloadJson).length > SAVED_VIEW_MAX_PAYLOAD_BYTES) {
      return jsonResponse({ ok: false, error: 'View settings are too large (16 KB maximum).' }, 400);
    }
    let existing = null;
    if (id) {
      existing = await loadOwn(id.slice(0, 80));
      if (!existing) return notFound();
    }
    const perTableErr = () => jsonResponse({ ok: false, error: `You can keep at most ${SAVED_VIEW_MAX_PER_TABLE} saved views per table. Delete one first.` }, 400);
    const perSeatErr = () => jsonResponse({ ok: false, error: `You can keep at most ${SAVED_VIEW_MAX_PER_SEAT} saved views in total. Delete one first.` }, 400);
    const countTable = async () => Number(((await db.prepare('SELECT COUNT(*) AS n FROM saved_views WHERE user_id = ?1 AND table_key = ?2').bind(me, tableKey).first()) || {}).n || 0);
    if (!existing) {
      // Both caps are enforced inside the INSERT so concurrent saves cannot overshoot them.
      const newId = `sv-${Date.now()}-${randHex8()}`;
      const ins = await db.prepare(
        `INSERT INTO saved_views (id, user_id, table_key, name, payload_json, use_count, last_used_at, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, 0, '', ?6, ?6
         WHERE (SELECT COUNT(*) FROM saved_views WHERE user_id = ?2 AND table_key = ?3) < ?7
           AND (SELECT COUNT(*) FROM saved_views WHERE user_id = ?2) < ?8`
      ).bind(newId, me, tableKey, name, payloadJson, nowIso, SAVED_VIEW_MAX_PER_TABLE, SAVED_VIEW_MAX_PER_SEAT).run();
      if (!ins || !ins.meta || Number(ins.meta.changes || 0) < 1) {
        return (await countTable()) >= SAVED_VIEW_MAX_PER_TABLE ? perTableErr() : perSeatErr();
      }
      return jsonResponse({ ok: true, view: publicSavedView(await loadOwn(newId)) });
    }
    if (existing.table_key !== tableKey) {
      const upd = await db.prepare(
        `UPDATE saved_views SET table_key = ?3, name = ?4, payload_json = ?5, updated_at = ?6 WHERE id = ?1 AND user_id = ?2
           AND (SELECT COUNT(*) FROM saved_views WHERE user_id = ?2 AND table_key = ?3) < ?7`
      ).bind(existing.id, me, tableKey, name, payloadJson, nowIso, SAVED_VIEW_MAX_PER_TABLE).run();
      if (!upd || !upd.meta || Number(upd.meta.changes || 0) < 1) return perTableErr();
    } else {
      await db.prepare(
        'UPDATE saved_views SET name = ?3, payload_json = ?4, updated_at = ?5 WHERE id = ?1 AND user_id = ?2'
      ).bind(existing.id, me, name, payloadJson, nowIso).run();
    }
    return jsonResponse({ ok: true, view: publicSavedView(await loadOwn(existing.id)) });
  }

  if (op === 'delete' || op === 'used') {
    const id = String((body && body.id) || '').trim().slice(0, 80);
    if (!id) return jsonResponse({ ok: false, error: 'View id is required.' }, 400);
    if (op === 'delete') {
      const r = await db.prepare('DELETE FROM saved_views WHERE id = ?1 AND user_id = ?2').bind(id, me).run();
      if (!r || !r.meta || Number(r.meta.changes || 0) < 1) return notFound();
      return jsonResponse({ ok: true });
    }
    const r = await db.prepare(
      'UPDATE saved_views SET use_count = COALESCE(use_count, 0) + 1, last_used_at = ?3 WHERE id = ?1 AND user_id = ?2'
    ).bind(id, me, nowIso).run();
    if (!r || !r.meta || Number(r.meta.changes || 0) < 1) return notFound();
    return jsonResponse({ ok: true, view: publicSavedView(await loadOwn(id)) });
  }

  return jsonResponse({ ok: false, error: 'Unknown op.' }, 400);
}

const _SEED_HASH10_RE = /^[0-9a-f]{10}$/;

export async function handleSeedGet(request, env, session, kindRaw) {
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox uses synthetic demo seeds.' }, 403);
  const kind = String(kindRaw || '').trim().toLowerCase();
  // rhead / rpart: the records seed by year (build/seed_parts_r2.py). `rhead?d=` is asked for by the hash of the
  // whole records seed, `rpart?d=` by the hash of the year file itself. Each is that one object or a 404: there is
  // no "latest" to fall back to, so a device never reads a year of another seed.
  const isYearFile = kind === 'rhead' || kind === 'rpart';
  if (kind !== 'core' && kind !== 'records' && kind !== 'industries' && !isYearFile) {
    return jsonResponse({ ok: false, error: 'Invalid seed kind.' }, 400);
  }
  if (!env || !env.BUCKET) {
    return jsonResponse({ ok: false, error: 'Private seed vault unavailable.' }, 503);
  }
  let rawD = null;
  try {
    rawD = new URL(request.url, 'https://isabisystems.com').searchParams.get('d');
  } catch (_) {
    rawD = null;
  }
  let wantHash = '';
  if (rawD !== null && String(rawD).trim() !== '') {
    const cleaned = String(rawD).trim().toLowerCase();
    if (!_SEED_HASH10_RE.test(cleaned)) {
      return jsonResponse({ ok: false, error: 'Invalid seed hash parameter.' }, 400);
    }
    wantHash = cleaned;
  }
  let obj = null;
  if (isYearFile) {
    if (!wantHash) return jsonResponse({ ok: false, error: 'Invalid seed hash parameter.' }, 400);
    obj = await env.BUCKET.get(`seeds/parts/${kind === 'rhead' ? 'head' : 'part'}.${wantHash}.json`);
  } else {
    if (wantHash) {
      obj = await env.BUCKET.get(`seeds/seed_${kind}.${wantHash}.json`);
    }
    if (!obj) {
      obj = await env.BUCKET.get(`seeds/seed_${kind}.json`);
    }
  }
  if (!obj) {
    return jsonResponse({ ok: false, error: 'Seed snapshot not found in vault.' }, 404);
  }
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export async function handleUsersGet(request, env, session) {
  if (!session || isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (!env || !env.DB) return jsonResponse({ ok: true, users: [], sessions: [] });
  const [[uRes, sRes], wsFaceSettings] = await Promise.all([
    env.DB.batch([
      env.DB.prepare('SELECT * FROM users ORDER BY id'),
      env.DB.prepare('SELECT * FROM auth_sessions ORDER BY logged_in_at DESC LIMIT 35')
    ]),
    readWorkspaceFaceSettings(env.DB)
  ]);
  const isOwner = Boolean(isOwnerOrFullGroupSession(session));
  const canManage = Boolean(canManageUsersSeat(session));
  const sessEmail = String(session.email || '').trim().toLowerCase();
  const sessSub = String(session.sub || '').trim();
  const users = (uRes.results || []).map(r => {
    if (isOwner) return hydrateUserRow(r, true, false);
    const rEmail = String(r.email || '').trim().toLowerCase();
    const isSelf = Boolean((sessSub && String(r.id || '') === sessSub) || (sessEmail && rEmail === sessEmail));
    if (isSelf) return hydrateUserRow(r, true, false);
    if (canManage) {
      const rCos = parseAllowedCompanies(r.companies);
      const rOwner = String(r.role || '').toLowerCase().includes('owner') || r.id === 'u1' || r.id === 'u2';
      if (!rOwner && rCos.length && !rCos.includes('*') && rCos.every(c => canAccessCompany(session, c))) {
        return hydrateUserRow(r, true, false);
      }
    }
    return null;
  }).filter(Boolean);
  let sessions = [];
  const rawSess = sRes.results || [];
  if (isOwner) {
    sessions = rawSess;
  } else if (canManage) {
    sessions = rawSess.filter(s => {
      const sEm = String((s && s.email) || '').trim().toLowerCase();
      if (sessEmail && sEm === sessEmail) return true;
      const sCos = parseAllowedCompanies(s && s.companies);
      return sCos.length > 0 && !sCos.includes('*') && sCos.some(c => canAccessCompany(session, c));
    });
  } else {
    sessions = rawSess.filter(s => sessEmail && String((s && s.email) || '').trim().toLowerCase() === sessEmail);
  }
  await attachUserPasskeysMeta(env.DB, users, session);
  await attachUserTotpMeta(env.DB, users, session);
  return jsonResponse({ ok: true, edge: true, users, sessions, faceSettings: wsFaceSettings });
}

export async function handleUsersPost(request, env, session, body) {
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Database unavailable' }, 503);
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);

  const u = (body && body.user) || {};
  if (!u.email || !u.full_name) {
    return jsonResponse({ ok: false, error: 'Name and email are required.' }, 400);
  }

  const emailClean = String(u.email).trim().toLowerCase();
  let uid = String(u.id || `u-${Date.now()}`);
  const existing = await env.DB.prepare(
    'SELECT * FROM users WHERE id = ?1 OR lower(email) = ?2 LIMIT 1'
  ).bind(uid, emailClean).first();
  if (existing) uid = existing.id;

  const isOwnerSession = isOwnerOrFullGroupSession(session);
  const canManage = canManageUsersSeat(session);

  if (!u.pin_redacted) {
    const rawSubmittedPin = String(u.pin_code || '').trim();
    if (rawSubmittedPin && !isHashedPin(rawSubmittedPin) && isWeakPin(rawSubmittedPin)) {
      return jsonResponse({
        ok: false,
        weak_pin: true,
        error: 'Choose a stronger Access PIN (4 to 12 digits, avoiding repeated digits like 1111 or sequences like 1234).'
      }, 400);
    }
  }

  if (!canManage) {
    const sessEmail = String(session.email || '').trim().toLowerCase();
    const submittedId = String(u.id || '').trim();
    if (
      !existing ||
      sessEmail !== emailClean ||
      sessEmail !== String(existing.email || '').trim().toLowerCase() ||
      (submittedId && submittedId !== String(existing.id || ''))
    ) {
      return jsonResponse({ ok: false, error: 'Insufficient permissions to modify team seats.' }, 403);
    }
    const selfHasFreshBio = Array.isArray(u.face_samples) && ((u.face_samples.length > 0 && !u.face_redacted) || u.face_cleared === true);
    const fsJson = selfHasFreshBio ? JSON.stringify(u.face_samples) : (existing.face_samples || '[]');
    const ftJson = (selfHasFreshBio && Array.isArray(u.face_thumbs)) ? JSON.stringify(u.face_thumbs) : (existing.face_thumbs || '[]');
    const fUpd = selfHasFreshBio
      ? String(u.face_updated_at || new Date().toISOString())
      : String(existing.face_updated_at || '');
    const lastLogin = String(u.last_login_at || existing.last_login_at || '');
    const exPjSelf = safeJsonParse(existing.payload_json, {});
    const lockedPayload = stripBiometricsForPayload(Object.assign({}, exPjSelf, {
      id: existing.id,
      full_name: existing.full_name,
      email: existing.email,
      role: existing.role,
      companies: existing.companies,
      pbi_access: existing.pbi_access,
      statements_access: existing.statements_access,
      status: existing.status,
      last_login_at: lastLogin,
      face_required: Boolean(existing.face_required),
      face_updated_at: fUpd,
      seat_updated_at: existing.seat_updated_at,
      auth_mode: existing.auth_mode || '',
      idle_lock_min: normalizeIdleLockMin(exPjSelf.idle_lock_min)
    }));
    await env.DB.prepare(
      `UPDATE users SET last_login_at = ?1, face_samples = ?2, face_thumbs = ?3, face_updated_at = ?4, payload_json = ?5 WHERE id = ?6`
    ).bind(lastLogin, fsJson, ftJson, fUpd, JSON.stringify(lockedPayload), existing.id).run();
    return jsonResponse({ ok: true, id: existing.id, lockedPrivileges: true });
  }

  if (!isOwnerSession) {
    // Single-BU Supervisor: cannot modify Owner/cross-BU seats, cannot grant Owner, and can only assign subset of own BUs
    if (existing) {
      const exRole = String(existing.role || '').toLowerCase();
      if (existing.id === 'u1' || existing.id === 'u2' || exRole.includes('owner')) {
        return jsonResponse({ ok: false, error: 'Supervisors cannot modify Owner seats.' }, 403);
      }
      const exCos = parseAllowedCompanies(existing.companies);
      if (!exCos.length || exCos.includes('*') || exCos.some(c => !canAccessCompany(session, c))) {
        return jsonResponse({ ok: false, error: 'Supervisors cannot modify cross-entity seats.' }, 403);
      }
    }
    const nextRole = String(u.role || (existing && existing.role) || 'Entry');
    if (nextRole.toLowerCase().includes('owner')) {
      return jsonResponse({ ok: false, error: 'Supervisors cannot assign Owner role.' }, 403);
    }
    const nextCosStr = String(u.companies || (existing && existing.companies) || '');
    const nextCos = parseAllowedCompanies(nextCosStr);
    if (!nextCos.length || nextCos.includes('*') || nextCos.some(c => !canAccessCompany(session, c))) {
      return jsonResponse({ ok: false, error: 'Supervisors can only assign entities within their own scope.' }, 403);
    }
  }

  const hasFreshBio = Array.isArray(u.face_samples) && ((u.face_samples.length > 0 && !u.face_redacted) || u.face_cleared === true);
  const fsJson = hasFreshBio
    ? JSON.stringify(u.face_samples)
    : (existing ? (existing.face_samples || '[]') : '[]');
  const ftJson = (Array.isArray(u.face_thumbs) && ((u.face_thumbs.length > 0 && !u.face_redacted) || u.face_cleared === true))
    ? JSON.stringify(u.face_thumbs)
    : (existing ? (existing.face_thumbs || '[]') : '[]');
  const fReq = 'face_required' in u
    ? (u.face_required ? 1 : 0)
    : (existing ? Number(existing.face_required || 0) : 0);
  const fUpd = hasFreshBio
    ? String(u.face_updated_at || new Date().toISOString())
    : (existing ? String(existing.face_updated_at || '') : '');
  const cpJson = (u.custom_perms && typeof u.custom_perms === 'object')
    ? JSON.stringify(u.custom_perms)
    : (typeof u.custom_perms === 'string' && u.custom_perms.trim() ? u.custom_perms.trim() : (existing && existing.custom_perms ? existing.custom_perms : '{}'));
  const authModeVal = String('auth_mode' in u ? (u.auth_mode || '') : (existing ? (existing.auth_mode || '') : ''));
  const seatUpd = String(u.seat_updated_at || new Date().toISOString());
  const postSessEmail = String(session.email || '').trim().toLowerCase();
  const isSelfSeat = Boolean(existing && postSessEmail && postSessEmail === String(existing.email || '').trim().toLowerCase());
  const preserveExistingPin = Boolean(
    existing && (
      u.pin_redacted ||
      !String(u.pin_code || '').trim() ||
      (!isOwnerSession && !isSelfSeat)
    )
  );
  let pinVal = '';
  if (preserveExistingPin) {
    pinVal = String(existing.pin_code || '');
  } else {
    const rawNewPin = String(u.pin_code || '').trim();
    if (rawNewPin) {
      if (isHashedPin(rawNewPin)) {
        pinVal = rawNewPin;
      } else {
        if (isWeakPin(rawNewPin)) {
          return jsonResponse({
            ok: false,
            weak_pin: true,
            error: 'Choose a stronger Access PIN (4 to 12 digits, avoiding repeated digits like 1111 or sequences like 1234).'
          }, 400);
        }
        pinVal = await hashSeatPin(rawNewPin);
      }
    } else {
      pinVal = String((existing && existing.pin_code) || '');
    }
  }
  const effRole = String(u.role || (existing && existing.role) || 'Entry');
  const effCos = u.companies !== undefined ? String(u.companies) : String((existing && existing.companies) || 'WTC');
  const effPbi = String(u.pbi_access || (existing && existing.pbi_access) || 'partial');
  const effStmts = String(u.statements_access || (existing && existing.statements_access) || 'partial');
  const effStatus = String(u.status || (existing && existing.status) || 'Active');
  const effLastLogin = String(u.last_login_at || (existing && existing.last_login_at) || '');
  const exPjMgr = existing ? safeJsonParse(existing.payload_json, {}) : {};
  const effIdleLockMin = isStrictOwnerSession(session)
    ? ('idle_lock_min' in u ? normalizeIdleLockMin(u.idle_lock_min) : normalizeIdleLockMin(exPjMgr.idle_lock_min))
    : normalizeIdleLockMin(exPjMgr.idle_lock_min);

  const cleanPayload = stripBiometricsForPayload(Object.assign({}, exPjMgr, u, {
    id: uid,
    full_name: String(u.full_name),
    email: emailClean,
    role: effRole,
    companies: effCos,
    pbi_access: effPbi,
    statements_access: effStmts,
    status: effStatus,
    last_login_at: effLastLogin,
    face_required: Boolean(fReq),
    face_updated_at: fUpd,
    seat_updated_at: seatUpd,
    auth_mode: authModeVal,
    idle_lock_min: effIdleLockMin
  }));

  await env.DB.prepare(
    `INSERT OR REPLACE INTO users (
       id, full_name, email, pin_code, role, companies, pbi_access, statements_access,
       status, last_login_at, face_samples, face_thumbs, face_required, face_updated_at,
       seat_updated_at, custom_perms, auth_mode, payload_json
     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`
  ).bind(
    uid,
    String(u.full_name),
    emailClean,
    pinVal,
    effRole,
    effCos,
    effPbi,
    effStmts,
    effStatus,
    effLastLogin,
    fsJson,
    ftJson,
    fReq,
    fUpd,
    seatUpd,
    cpJson,
    authModeVal,
    JSON.stringify(cleanPayload)
  ).run();

  if (String(effStatus || '').trim().toLowerCase() === 'suspended' || String(authModeVal || '').trim().toLowerCase() === 'pin_only' || Boolean(cleanPayload && (cleanPayload.locked || cleanPayload.kioskLocked))) {
    await clearPendingTotpSetup(env.DB, uid);
  }

  return jsonResponse({ ok: true, id: uid });
}

export async function prepareUpsertTableRecordStmt(db, table, record) {
  const canonTable = CR_KEY_TO_TABLE[table] || table;
  if (!USER_WRITABLE_TABLES.has(canonTable) || !record || typeof record !== 'object' || !record.id) {
    return { ok: false, status: 400, error: 'Invalid table or record (id required)' };
  }
  const cols = await getTableColumns(db, canonTable);
  if (!cols.size) {
    return { ok: false, status: 400, error: `Schema missing for ${canonTable}` };
  }

  if (cols.has('company') && record.company) {
    record = Object.assign({}, record, { company: canonicalizeCompanyName(record.company) });
  }

  let recId = String(record.id).trim();
  const exRow = await db.prepare(`SELECT id FROM ${canonTable} WHERE id = ?1 LIMIT 1`).bind(recId).first();
  if (UNIVERSAL_UNIQUE_TABLES.has(canonTable) && !record.voided && cols.has('name')) {
    const mainVal = String(record.name || record.item_name || record.driver || record.equipment || '').trim();
    if (canonTable === 'items' && !String(record.name || '').trim() && record.item_name) {
      record = Object.assign({}, record, { name: String(record.item_name).trim() });
    }
    if (mainVal) {
      let dupRow = null;
      if (canonTable === 'expense_subcategories' && cols.has('category')) {
        const catVal = String(record.category || '').trim();
        dupRow = await db.prepare(
          `SELECT id, name FROM ${canonTable} WHERE id != ?1 AND lower(trim(name)) = lower(trim(?2)) AND lower(trim(COALESCE(category,''))) = lower(trim(?3)) AND COALESCE(voided, 0) = 0 LIMIT 1`
        ).bind(recId, mainVal, catVal).first();
      } else if (IND_PARTITIONED_UNIV_TABLES.has(canonTable)) {
        const recIndK = recordUnivIndustryKey(record);
        const candRes = await db.prepare(
          `SELECT * FROM ${canonTable} WHERE id != ?1 AND lower(trim(name)) = lower(trim(?2)) AND COALESCE(voided, 0) = 0`
        ).bind(recId, mainVal).all();
        for (const cand of (candRes.results || [])) {
          const candHyd = hydrateRowJson(cand) || cand;
          if (recordUnivIndustryKey(candHyd) === recIndK) {
            dupRow = { id: String(candHyd.id || cand.id), name: candHyd.name || cand.name || mainVal };
            break;
          }
        }
      } else {
        dupRow = await db.prepare(
          `SELECT id, name FROM ${canonTable} WHERE id != ?1 AND lower(trim(name)) = lower(trim(?2)) AND COALESCE(voided, 0) = 0 LIMIT 1`
        ).bind(recId, mainVal).first();
      }
      if (dupRow) {
        if (!exRow && record.modified_by) {
          record = Object.assign({}, record, { id: dupRow.id });
          recId = String(dupRow.id);
        } else {
          return {
            ok: false,
            status: 409,
            error: `Duplicate ${canonTable} main column '${mainVal}' already exists (id=${dupRow.id}).`
          };
        }
      }
    }
  }

  if (cols.has('name') && (record.name === undefined || record.name === null) && Boolean(record.voided)) {
    record = Object.assign({}, record, { name: '' });
  }

  const colNames = [];
  const bindVals = [];
  for (const [k, rawV] of Object.entries(record)) {
    if (!cols.has(k) || k === 'payload_json') continue;
    let v = rawV;
    if (typeof v === 'boolean') v = v ? 1 : 0;
    else if (v !== null && typeof v === 'object') v = JSON.stringify(v);
    colNames.push(k);
    bindVals.push(v === undefined ? null : v);
  }
  if (cols.has('payload_json')) {
    colNames.push('payload_json');
    bindVals.push(JSON.stringify(record));
  }
  const placeholders = colNames.map((_, idx) => `?${idx + 1}`).join(',');
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO ${canonTable} (${colNames.join(',')}) VALUES (${placeholders})`
  ).bind(...bindVals);
  return { ok: true, table: canonTable, id: recId, stmt };
}

export async function upsertTableRecord(db, table, record) {
  const prep = await prepareUpsertTableRecordStmt(db, table, record);
  if (!prep.ok) return prep;
  try {
    await prep.stmt.run();
  } catch (err) {
    return { ok: false, status: 400, error: String((err && err.message) || err) };
  }
  return { ok: true, table: prep.table, id: prep.id };
}

function generateRollbackToken() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return 'rbt_' + crypto.randomUUID().replace(/-/g, '');
    }
  } catch (_) {}
  return 'rbt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 14);
}

function getSessionActorKey(session) {
  return String((session && (session.email || session.id || session.user_id)) || '').trim().toLowerCase();
}

async function storeRollbackToken(db, entry) {
  if (!db || !entry || typeof entry !== 'object') return '';
  const token = generateRollbackToken();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const gcCutoffIso = new Date(nowMs - 5 * 60 * 1000).toISOString();
  const payload = Object.assign({}, entry, { expMs: nowMs + 60000 });
  try {
    await db.prepare("DELETE FROM edge_kv_store WHERE doc_key LIKE 'rb_tok_%' AND updated_at < ?1").bind(gcCutoffIso).run();
  } catch (_) {}
  await db.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
     VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
  ).bind(`rb_tok_${token}`, JSON.stringify(payload), nowIso).run();
  return token;
}

async function takeRollbackToken(db, expectedKind, token, session) {
  const tok = String(token || '').trim();
  if (!/^rbt_[a-z0-9_-]{16,80}$/i.test(tok)) {
    return { ok: false, status: 400, error: 'Invalid rollback token.' };
  }
  const gcCutoffIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  try {
    await db.prepare("DELETE FROM edge_kv_store WHERE doc_key LIKE 'rb_tok_%' AND updated_at < ?1").bind(gcCutoffIso).run();
  } catch (_) {}
  const docKey = `rb_tok_${tok}`;
  const row = await db.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).first();
  if (!row || !row.payload_json) {
    return { ok: false, status: 404, error: 'Rollback token not found or already used.' };
  }
  const entry = safeJsonParse(row.payload_json, null);
  if (!entry || typeof entry !== 'object' || entry.kind !== expectedKind) {
    return { ok: false, status: 404, error: 'Rollback token is invalid for this endpoint.' };
  }
  const actorKey = getSessionActorKey(session);
  if (!actorKey || String(entry.actor || '') !== actorKey) {
    return { ok: false, status: 403, error: 'Rollback token belongs to another session.' };
  }
  await db.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).run();
  if (Date.now() > Number(entry.expMs || 0)) {
    return { ok: false, status: 409, error: 'Rollback token expired.' };
  }
  return { ok: true, entry };
}

export async function handleRecordsGet(request, env, session, url) {
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (!env || !env.DB) return jsonResponse({ ok: true, rows: [] });
  const rawTbl = url.searchParams.get('table') || 'sales_tickets';
  const table = CR_KEY_TO_TABLE[rawTbl] || rawTbl;
  const company = (url.searchParams.get('company') || '').trim();
  const companyNorm = company.toLowerCase();
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '150', 10) || 150, 1), 2000);

  if (table === 'users') {
    return jsonResponse({ ok: false, error: 'Direct query of users via /records is forbidden.' }, 403);
  }
  if (table === 'staff_members' && !canSessionAccessHrIds(session, 'read')) {
    return jsonResponse({ ok: false, error: 'Role permission: unauthorized staff directory / ID access.' }, 403);
  }
  if (!ALLOWED_TABLES.has(table)) {
    return jsonResponse({ ok: false, error: 'Invalid table' }, 400);
  }
  const cols = await getTableColumns(env.DB, table);
  if (!cols.size) return jsonResponse({ ok: true, table, rows: [] });

  const orderClause = cols.has('date')
    ? 'ORDER BY date DESC, rowid DESC'
    : (cols.has('start_date') ? 'ORDER BY start_date DESC, rowid DESC' : 'ORDER BY rowid DESC');

  const restrictRls = !isOwnerOrFullGroupSession(session);
  const isUnivGeoTable = table === 'sites' || table === 'regions';
  const isUnivIndTable = isUnivGeoTable || table === 'customers' || table === 'suppliers';
  if (restrictRls) {
    if (company && companyNorm !== 'all' && companyNorm !== 'manufacturing-group' && !canAccessCompany(session, company)) {
      return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity scope.' }, 403);
    }
    if (companyNorm === 'manufacturing-group') {
      const mfgCosCheck = ['WTC', 'BBConstruction', 'Lions Transport'].filter(c => canAccessCompany(session, c));
      if (!mfgCosCheck.length) {
        return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity scope.' }, 403);
      }
    }
  }

  let sql = `SELECT * FROM ${table}`;
  const binds = [];
  const whereParts = [];
  let allowUnknownCaseFallback = false;

  if (cols.has('company') && !GLOBAL_RATE_TABLES.has(table)) {
    if (company && companyNorm !== 'all' && companyNorm !== 'manufacturing-group') {
      if (!canAccessCompany(session, company)) {
        return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity scope.' }, 403);
      }
      const canonCo = canonicalizeCompanyName(company);
      binds.push(canonCo);
      // Direct equality (`company = ?1`) lets SQLite use `idx_*_co_date` with zero temp B-tree
      whereParts.push(`company = ?${binds.length}`);
      allowUnknownCaseFallback = !isKnownCanonicalCompany(company);
    } else if (companyNorm === 'manufacturing-group') {
      const mfgCos = ['WTC', 'BBConstruction', 'Lions Transport'].filter(c => canAccessCompany(session, c));
      if (!mfgCos.length) {
        return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity scope.' }, 403);
      }
      if (mfgCos.length === 1) {
        binds.push(mfgCos[0]);
        whereParts.push(`company = ?${binds.length}`);
      } else {
        const ph = mfgCos.map((_, i) => `?${binds.length + i + 1}`).join(',');
        binds.push(...mfgCos);
        whereParts.push(`company IN (${ph})`);
      }
    } else if (restrictRls) {
      const rawAllowed = parseAllowedCompanies(session.companies).filter(c => c !== '*');
      if (!rawAllowed.length) {
        return jsonResponse({ ok: false, error: 'Row-level security: no permitted entities assigned.' }, 403);
      }
      const canonAllowed = Array.from(new Set(rawAllowed.map(c => canonicalizeCompanyName(c)).filter(Boolean)));
      if (!UNIVERSAL_UNIQUE_TABLES.has(table) && canonAllowed.length === 1) {
        binds.push(canonAllowed[0]);
        whereParts.push(`company = ?${binds.length}`);
      } else {
        const listForIn = UNIVERSAL_UNIQUE_TABLES.has(table) ? ['', ...canonAllowed] : canonAllowed;
        const ph = listForIn.map((_, i) => `?${binds.length + i + 1}`).join(',');
        binds.push(...listForIn);
        whereParts.push(`company IN (${ph})`);
      }
    }
  } else if (restrictRls && isUnivIndTable) {
    const rawAllowed = parseAllowedCompanies(session.companies).filter(c => c !== '*');
    if (!rawAllowed.length) {
      return jsonResponse({ ok: false, error: 'Row-level security: no permitted entities assigned.' }, 403);
    }
  }

  const deferLimitAfterHydration = Boolean(restrictRls && isUnivIndTable);
  if (whereParts.length) sql += ` WHERE ${whereParts.join(' AND ')}`;
  if (deferLimitAfterHydration) {
    sql += ` ${orderClause}`;
  } else {
    binds.push(limit);
    sql += ` ${orderClause} LIMIT ?${binds.length}`;
  }

  let res = await env.DB.prepare(sql).bind(...binds).all();
  if (allowUnknownCaseFallback && (!res.results || res.results.length === 0)) {
    const fbSql = deferLimitAfterHydration
      ? `SELECT * FROM ${table} WHERE lower(company) = ?1 ${orderClause}`
      : `SELECT * FROM ${table} WHERE lower(company) = ?1 ${orderClause} LIMIT ?2`;
    res = deferLimitAfterHydration
      ? await env.DB.prepare(fbSql).bind(companyNorm).all()
      : await env.DB.prepare(fbSql).bind(companyNorm, limit).all();
  }
  let outRows = (res.results || []).map(r => hydrateRowJson(r));
  if (restrictRls && isUnivIndTable) {
    outRows = outRows.filter(r => canAccessUniversalGeoRow(session, table, r)).slice(0, limit);
  }
  return jsonResponse({ ok: true, edge: true, table, rows: outRows });
}

function parseStrictGpsCoord(val, maxAbs = 180) {
  if (val === undefined || val === null) return { empty: true, ok: true, value: null };
  if (typeof val === 'boolean' || typeof val === 'object') return { empty: false, ok: false, value: null };
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return { empty: true, ok: true, value: null };
    const n = Number(trimmed);
    if (!Number.isFinite(n) || Math.abs(n) > maxAbs) return { empty: false, ok: false, value: null };
    return { empty: false, ok: true, value: Math.round(n * 1e6) / 1e6 };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || Math.abs(val) > maxAbs) return { empty: false, ok: false, value: null };
    return { empty: false, ok: true, value: Math.round(val * 1e6) / 1e6 };
  }
  return { empty: false, ok: false, value: null };
}

function normGpsCoord(val, maxAbs = 180) {
  const p = parseStrictGpsCoord(val, maxAbs);
  return (p.ok && !p.empty) ? p.value : null;
}

function isValidLatLngPair(latVal, lngVal) {
  const la = parseStrictGpsCoord(latVal, 90);
  const ln = parseStrictGpsCoord(lngVal, 180);
  if (!la.ok || la.empty || !ln.ok || ln.empty) return false;
  return !(Math.abs(la.value) < 1e-4 && Math.abs(ln.value) < 1e-4);
}

const GPS_LAT_KEYS = ['latitude', 'geo_lat', 'lat', 'gps_lat', 'gpsLat'];
const GPS_LNG_KEYS = ['longitude', 'geo_lng', 'lng', 'lon', 'gps_lng', 'gpsLng'];
const GPS_CLEAR_KEYS = ['_pinCleared', 'pin_cleared', 'pinCleared'];
const ALL_GPS_KEYS = [...GPS_LAT_KEYS, ...GPS_LNG_KEYS, ...GPS_CLEAR_KEYS];
const REGION_ZONE_KEYS = ['center_lat', 'center_lng', 'radius_km', 'distance_km', 'shape_type', 'zone_type', 'zone_geojson'];

function validateRecordGpsCoords(obj) {
  if (!obj || typeof obj !== 'object') return true;
  for (const k of [...GPS_LAT_KEYS, 'center_lat']) {
    if (k in obj && !parseStrictGpsCoord(obj[k], 90).ok) return false;
  }
  for (const k of [...GPS_LNG_KEYS, 'center_lng']) {
    if (k in obj && !parseStrictGpsCoord(obj[k], 180).ok) return false;
  }
  const lngAlt = ('lng' in obj) ? 'lng' : 'lon';
  const pairs = [
    ['latitude', 'longitude'], ['geo_lat', 'geo_lng'],
    ['gps_lat', 'gps_lng'], ['gpsLat', 'gpsLng'],
    ['lat', lngAlt], ['center_lat', 'center_lng']
  ];
  for (const [lk, rk] of pairs) {
    if ((lk in obj) || (rk in obj)) {
      const la = parseStrictGpsCoord(obj[lk], 90);
      const ln = parseStrictGpsCoord(obj[rk], 180);
      const hasLa = !la.empty;
      const hasLn = !ln.empty;
      if (hasLa !== hasLn) return false;
      if (hasLa && hasLn && Math.abs(la.value) < 1e-4 && Math.abs(ln.value) < 1e-4) return false;
    }
  }
  const shapeType = String(obj.shape_type || obj.zone_type || '').trim().toLowerCase();
  const hasRadiusVal = ('radius_km' in obj) && obj.radius_km !== undefined && obj.radius_km !== null && String(obj.radius_km).trim() !== '';
  if (hasRadiusVal) {
    if (typeof obj.radius_km === 'boolean' || typeof obj.radius_km === 'object') return false;
    const rKm = Number(String(obj.radius_km).trim());
    if (!Number.isFinite(rKm) || rKm < 0 || rKm > 500) return false;
    if (shapeType === 'circle' && rKm <= 0) return false;
  } else if (shapeType === 'circle' && (('center_lat' in obj && !parseStrictGpsCoord(obj.center_lat, 90).empty) || ('lat' in obj && !parseStrictGpsCoord(obj.lat, 90).empty))) {
    return false;
  }
  return true;
}

function normalizedGpsPair(obj, latKey = 'latitude', lngKey = 'longitude') {
  if (!obj || typeof obj !== 'object') return [null, null];
  const la = normGpsCoord(obj[latKey], 90);
  const ln = normGpsCoord(obj[lngKey], 180);
  if (la !== null && ln !== null && Math.abs(la) < 1e-4 && Math.abs(ln) < 1e-4) {
    return [null, null];
  }
  return [la, ln];
}

function hasAnyGpsField(obj) {
  if (!obj || typeof obj !== 'object') return false;
  const [la1, ln1] = normalizedGpsPair(obj, 'latitude', 'longitude');
  if (la1 !== null || ln1 !== null) return true;
  const [la2, ln2] = normalizedGpsPair(obj, 'geo_lat', 'geo_lng');
  if (la2 !== null || ln2 !== null) return true;
  const [la3, ln3] = normalizedGpsPair(obj, 'lat', 'lng');
  if (la3 !== null || ln3 !== null) return true;
  const [la4, ln4] = normalizedGpsPair(obj, 'lat', 'lon');
  if (la4 !== null || ln4 !== null) return true;
  const [la5, ln5] = normalizedGpsPair(obj, 'gps_lat', 'gps_lng');
  if (la5 !== null || ln5 !== null) return true;
  const [la6, ln6] = normalizedGpsPair(obj, 'gpsLat', 'gpsLng');
  if (la6 !== null || ln6 !== null) return true;
  for (const ck of GPS_CLEAR_KEYS) {
    if (Boolean(obj[ck])) return true;
  }
  return false;
}

function hasExplicitGpsKeyInPayload(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return ALL_GPS_KEYS.some(k => (k in obj) && obj[k] !== undefined);
}

const VOID_META_KEYS = [
  'voided', 'voided_by', 'voidedBy', 'voided_by_email', 'voidedByEmail',
  'voided_at', 'voidedAt', 'void_reason', 'voidReason', 'void_snapshot',
  'voided_with_voucher', 'voided_with_parent', 'void_note_updated_by', 'void_note_updated_at',
  'twin_of', 'twin_difference'
];

const VOID_META_AND_GPS_SKIP_KEYS = new Set([
  ...VOID_META_KEYS,
  '_reopenedExplicitly',
  'restored_at', 'restoredAt', 'restored_by', 'restoredBy', 'restored_by_email', 'restoredByEmail',
  'modified_at', 'modifiedAt', 'modified_by', 'modifiedBy', 'updated_at', 'updatedAt',
  'rev', '_rev', '_revBumped', '_customRev', 'sync_source', 'payload_json',
  '_seed_orig', '_pre_void_orig', '_pre_void_edits', '_seedCatAuto', 'geo_zone', '_geoOrig', '_geoOrigInit', 'zone_shape',
  ...ALL_GPS_KEYS,
  ...REGION_ZONE_KEYS,
  'distance_km'
]);

const PIN_FILL_SKIP_KEYS = new Set([
  'printed', 'printed_at', 'last_printed_at', 'print_count',
  'modified_at', 'modifiedAt', 'modified_by', 'modifiedBy', 'updated_at', 'updatedAt',
  'entered_by', 'enteredBy', 'entered_at', 'enteredAt', 'source',
  'rev', '_rev', '_revBumped', '_customRev', 'sync_source', 'payload_json',
  '_seed_orig', '_pre_void_orig', '_pre_void_edits', '_seedCatAuto', 'geo_zone', '_geoOrig', '_geoOrigInit', 'zone_shape',
  ...ALL_GPS_KEYS
]);

function normFieldForVoidCmp(val) {
  if (val === undefined || val === null || val === '') return '';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '';
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (Array.isArray(val)) return val.length === 0 ? '' : JSON.stringify(val);
  if (typeof val === 'object') {
    if (Object.keys(val).length === 0) return '';
    try { return JSON.stringify(val); } catch (_) { return String(val); }
  }
  const s = String(val).trim();
  if (s === '[]' || s === '{}') return '';
  return s;
}

function asStrictBoolOrNull(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number' && (val === 0 || val === 1)) return val === 1;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    if (s === '1' || s === 'true') return true;
    if (s === '0' || s === 'false') return false;
  }
  return null;
}

function isZeroOrEmptyVoidDefault(val) {
  if (val === undefined || val === null || val === false || val === '' || val === '[]' || val === '{}') return true;
  if (typeof val === 'number') return Number.isFinite(val) && Math.abs(val) < 1e-9;
  if (Array.isArray(val)) return val.length === 0;
  if (typeof val === 'object') return Object.keys(val).length === 0;
  return false;
}

function fieldsEquivForVoidCmp(a, b) {
  if (isZeroOrEmptyVoidDefault(a) && isZeroOrEmptyVoidDefault(b)) return true;
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    const ba = asStrictBoolOrNull(a);
    const bb = asStrictBoolOrNull(b);
    return ba !== null && bb !== null && ba === bb;
  }
  return normFieldForVoidCmp(a) === normFieldForVoidCmp(b);
}

// ownBucket (domain rows only): the bucket the row is being saved under. The Command Center tags its copy of
// every domain row it loads with `_customBucket: <that bucket>`, so a stored row written without the tag (the
// till, a top-up, the raw API) came back from every seat as "changed", and a seat that cannot edit rows had its
// whole save refused over it. The row's own bucket name is bookkeeping, not an edit; any other value still counts.
function hasNonVoidFieldChange(baseObj, nextObj, ownBucket) {
  if (!nextObj || typeof nextObj !== 'object') return false;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  for (const [k, v] of Object.entries(nextObj)) {
    if (VOID_META_AND_GPS_SKIP_KEYS.has(k)) continue;
    if (k === '_customBucket' && typeof ownBucket === 'string' && ownBucket && v === ownBucket) continue;
    if (!(k in base) && isZeroOrEmptyVoidDefault(v)) continue;
    if (!fieldsEquivForVoidCmp(base[k], v)) return true;
  }
  return false;
}

function hasDisallowedPinFillFieldChange(baseObj, nextObj) {
  if (!nextObj || typeof nextObj !== 'object') return false;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  for (const [k, v] of Object.entries(nextObj)) {
    if (PIN_FILL_SKIP_KEYS.has(k)) continue;
    if (k === 'site_category' && Boolean(nextObj._seedCatAuto) && /^(customer|supplier)$/i.test(String(v || '').trim())) continue;
    if (k === 'voided') {
      if (Boolean(base.voided) !== Boolean(v)) return true;
      continue;
    }
    if (!(k in base) || base[k] === undefined || base[k] === null || base[k] === '') {
      const boolV = v === true || v === 1 || (typeof v === 'string' && /^(?:1|true|yes)$/i.test(v.trim()));
      if ((k === 'includes_transport' || k === 'is_jv' || k === 'jv') && !boolV) continue;
      if (k === 'haulage_mode') {
        const defHm = base.includes_transport ? 'supplier_delivered' : 'separate';
        if (v === undefined || v === null || String(v).trim() === '' || String(v).trim() === defHm) continue;
      }
      if (k === 'region' && String(v || '').trim() !== '') continue;
    }
    if (!(k in base) && (v === undefined || v === null || v === '')) continue;
    if (!fieldsEquivForVoidCmp(base[k], v)) return true;
  }
  return false;
}

function extractSiteLatLng(obj) {
  if (!obj || typeof obj !== 'object') return [null, null];
  let la = null;
  for (const k of ['latitude', 'lat', 'gps_lat', 'gpsLat']) {
    la = normGpsCoord(obj[k], 90);
    if (la !== null) break;
  }
  let ln = null;
  for (const k of ['longitude', 'lng', 'lon', 'gps_lng', 'gpsLng']) {
    ln = normGpsCoord(obj[k], 180);
    if (ln !== null) break;
  }
  if (la !== null && ln !== null && Math.abs(la) < 1e-4 && Math.abs(ln) < 1e-4) {
    return [null, null];
  }
  return [la, ln];
}

const SITE_ALIAS_LAT_KEYS = ['lat', 'gps_lat', 'gpsLat'];
const SITE_ALIAS_LNG_KEYS = ['lng', 'lon', 'gps_lng', 'gpsLng'];

function stripSiteAliasCoordKeys(targetObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  for (const ak of SITE_ALIAS_LAT_KEYS) delete targetObj[ak];
  for (const ak of SITE_ALIAS_LNG_KEYS) delete targetObj[ak];
  return targetObj;
}

function normalizeIncomingSiteCoordAliases(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const hasAlias = SITE_ALIAS_LAT_KEYS.some(k => (k in obj) && obj[k] !== undefined)
    || SITE_ALIAS_LNG_KEYS.some(k => (k in obj) && obj[k] !== undefined);
  if (!hasAlias) return obj;
  const out = Object.assign({}, obj);
  const hasCanonLat = ('latitude' in out) && out.latitude !== undefined && out.latitude !== null && String(out.latitude).trim() !== '';
  const hasCanonLng = ('longitude' in out) && out.longitude !== undefined && out.longitude !== null && String(out.longitude).trim() !== '';
  if (!hasCanonLat || !hasCanonLng) {
    let aLa = null;
    for (const lk of SITE_ALIAS_LAT_KEYS) {
      aLa = normGpsCoord(out[lk], 90);
      if (aLa !== null) break;
    }
    let aLn = null;
    for (const rk of SITE_ALIAS_LNG_KEYS) {
      aLn = normGpsCoord(out[rk], 180);
      if (aLn !== null) break;
    }
    if (aLa !== null && aLn !== null && !(Math.abs(aLa) < 1e-4 && Math.abs(aLn) < 1e-4)) {
      out.latitude = aLa;
      out.longitude = aLn;
    } else {
      const anyExplicitAliasNull = SITE_ALIAS_LAT_KEYS.some(k => (k in out) && (out[k] === null || out[k] === ''))
        && SITE_ALIAS_LNG_KEYS.some(k => (k in out) && (out[k] === null || out[k] === ''));
      if (anyExplicitAliasNull && !('latitude' in out) && !('longitude' in out)) {
        out.latitude = null;
        out.longitude = null;
      }
    }
  }
  return stripSiteAliasCoordKeys(out);
}

function applyCanonSiteLatLngAliases(targetObj, srcObj = null) {
  if (!targetObj || typeof targetObj !== 'object') return false;
  const [la, ln] = extractSiteLatLng(srcObj || targetObj);
  if (la === null || ln === null) return false;
  targetObj.latitude = la;
  targetObj.longitude = ln;
  stripSiteAliasCoordKeys(targetObj);
  return true;
}

function isInitialMissingSitePinFill(canonTable, baseObj, nextObj, perms) {
  if (canonTable !== 'sites') return false;
  if (!canEnterSite(perms)) return false;
  if (!baseObj || typeof baseObj !== 'object' || !nextObj || typeof nextObj !== 'object') return false;
  if (Boolean(baseObj.voided) || Boolean(nextObj.voided)) return false;
  if (baseObj._pinCleared || nextObj._pinCleared || baseObj.pin_cleared || nextObj.pin_cleared || baseObj.pinCleared || nextObj.pinCleared) return false;
  const [bLa, bLn] = extractSiteLatLng(baseObj);
  const [nLa, nLn] = extractSiteLatLng(nextObj);
  const baseHasPin = bLa !== null && bLn !== null;
  const nextHasPin = nLa !== null && nLn !== null;
  if (baseHasPin || !nextHasPin) return false;
  if (isValidLatLngPair(baseObj.geo_lat, baseObj.geo_lng)) return false;
  if (normGpsCoord(nextObj.geo_lat, 90) !== null || normGpsCoord(nextObj.geo_lng, 180) !== null) return false;
  return !hasDisallowedPinFillFieldChange(baseObj, nextObj);
}

function isInitialUnpinnedSitePinAddition(canonTable, baseObj, nextObj, perms) {
  if (canonTable !== 'sites') return false;
  if (!canEnterSite(perms) || !(perms && perms.modifyText)) return false;
  if (!baseObj || typeof baseObj !== 'object' || !nextObj || typeof nextObj !== 'object') return false;
  if (Boolean(baseObj.voided) || Boolean(nextObj.voided)) return false;
  if (baseObj._pinCleared || nextObj._pinCleared || baseObj.pin_cleared || nextObj.pin_cleared || baseObj.pinCleared || nextObj.pinCleared) return false;
  const [bLa, bLn] = extractSiteLatLng(baseObj);
  const [nLa, nLn] = extractSiteLatLng(nextObj);
  const baseHasPin = bLa !== null && bLn !== null;
  const nextHasPin = nLa !== null && nLn !== null;
  if (baseHasPin || !nextHasPin) return false;
  if (isValidLatLngPair(baseObj.geo_lat, baseObj.geo_lng)) return false;
  if (normGpsCoord(nextObj.geo_lat, 90) !== null || normGpsCoord(nextObj.geo_lng, 180) !== null) return false;
  return true;
}

function applyInitialMissingSitePinFill(baseObj, incObj, actorEmail = '') {
  const out = Object.assign({}, (baseObj && typeof baseObj === 'object') ? baseObj : {});
  const inc = (incObj && typeof incObj === 'object') ? incObj : {};
  applyCanonSiteLatLngAliases(out, inc);
  out._pinCleared = false;
  delete out.pin_cleared;
  delete out.pinCleared;
  if (!String(out.region || '').trim() && String(inc.region || '').trim()) {
    out.region = String(inc.region).trim();
  }
  const modBy = String(actorEmail || inc.modified_by || out.modified_by || '').trim();
  if (modBy) out.modified_by = modBy;
  const modAt = String(inc.modified_at || new Date().toISOString()).trim();
  if (modAt) out.modified_at = modAt;
  return out;
}

function hasGpsFieldMutation(baseObj, nextObj) {
  const a = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  const b = (nextObj && typeof nextObj === 'object') ? nextObj : {};
  const [eALat, eALng] = extractSiteLatLng(a);
  const [eBLat, eBLng] = extractSiteLatLng(b);
  if (eALat !== eBLat || eALng !== eBLng) return true;
  for (const [lk, rk] of [['latitude', 'longitude'], ['geo_lat', 'geo_lng'], ['lat', 'lng'], ['lat', 'lon'], ['gps_lat', 'gps_lng'], ['gpsLat', 'gpsLng']]) {
    const [aL, aN] = normalizedGpsPair(a, lk, rk);
    const [bL, bN] = normalizedGpsPair(b, lk, rk);
    if (aL !== bL || aN !== bN) return true;
  }
  for (const ck of GPS_CLEAR_KEYS) {
    if (Boolean(a[ck]) !== Boolean(b[ck])) return true;
  }
  return false;
}

function restoreGpsFieldsFromBase(targetObj, baseObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  for (const k of ALL_GPS_KEYS) {
    if (k in base && base[k] !== undefined) targetObj[k] = base[k];
    else delete targetObj[k];
  }
  return targetObj;
}

function stripGpsFields(targetObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  for (const k of ALL_GPS_KEYS) {
    delete targetObj[k];
  }
  return targetObj;
}

function normRegionRadiusKm(val) {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'boolean' || typeof val === 'object') return null;
  const n = Number(String(val).trim());
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 1000) / 1000;
}

function canonicalizeZoneJsonValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return Number.isFinite(val) ? Math.round(val * 1e6) / 1e6 : null;
  if (Array.isArray(val)) return val.map(canonicalizeZoneJsonValue);
  if (typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      if (val[k] !== undefined) out[k] = canonicalizeZoneJsonValue(val[k]);
    }
    return out;
  }
  return val;
}

function canonZoneGeoJsonSig(val) {
  if (val === undefined || val === null || val === '') return '';
  let parsed = val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return '';
    try {
      parsed = JSON.parse(trimmed);
    } catch (_) {
      return trimmed;
    }
  }
  if (!parsed) return '';
  if (Array.isArray(parsed) && parsed.length === 0) return '';
  if (typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length === 0) return '';
  try {
    return JSON.stringify(canonicalizeZoneJsonValue(parsed));
  } catch (_) {
    return String(val);
  }
}

function hasExplicitRegionZoneKeyInPayload(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return REGION_ZONE_KEYS.some(k => (k in obj) && obj[k] !== undefined);
}

function hasAnyRegionZoneShape(obj) {
  if (!obj || typeof obj !== 'object') return false;
  const [cLat, cLng] = normalizedGpsPair(obj, 'center_lat', 'center_lng');
  if (cLat !== null || cLng !== null) return true;
  const [lat, lng] = normalizedGpsPair(obj, 'lat', 'lng');
  if (lat !== null || lng !== null) return true;
  if (canonZoneGeoJsonSig(obj.zone_geojson)) return true;
  const r = normRegionRadiusKm(obj.radius_km);
  if (r !== null && r > 0) return true;
  const st = String(obj.shape_type || obj.zone_type || '').trim().toLowerCase();
  if (st && st !== 'none' && st !== 'shapeless' && st !== 'unmapped' && st !== 'null') return true;
  return false;
}

function hasRegionZoneMutation(baseObj, nextObj, opts = {}) {
  const a = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  const b = (nextObj && typeof nextObj === 'object') ? nextObj : {};
  const [aLat, aLng] = normalizedGpsPair(a, 'center_lat', 'center_lng');
  const [bLat, bLng] = normalizedGpsPair(b, 'center_lat', 'center_lng');
  if (aLat !== bLat || aLng !== bLng) return true;
  const [aL2, aG2] = normalizedGpsPair(a, 'lat', 'lng');
  const [bL2, bG2] = normalizedGpsPair(b, 'lat', 'lng');
  if (aL2 !== bL2 || aG2 !== bG2) return true;
  if ((normRegionRadiusKm(a.radius_km) || null) !== (normRegionRadiusKm(b.radius_km) || null)) return true;
  const ignoreAbsentDist = Boolean(opts && opts.ignoreAbsentDistanceKm);
  const hasNextDist = ('distance_km' in b) && b.distance_km !== undefined && b.distance_km !== null;
  if ((!ignoreAbsentDist || hasNextDist) && normRegionRadiusKm(a.distance_km) !== normRegionRadiusKm(b.distance_km)) return true;
  const aShape = String(a.shape_type || '').trim().toLowerCase();
  const bShape = String(b.shape_type || '').trim().toLowerCase();
  if (aShape !== bShape) return true;
  const aZoneType = String(a.zone_type || '').trim().toLowerCase();
  const bZoneType = String(b.zone_type || '').trim().toLowerCase();
  if (aZoneType !== bZoneType) return true;
  if (canonZoneGeoJsonSig(a.zone_geojson) !== canonZoneGeoJsonSig(b.zone_geojson)) return true;
  return false;
}

function restoreRegionZoneFieldsFromBase(targetObj, baseObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  for (const k of REGION_ZONE_KEYS) {
    if (k in base && base[k] !== undefined) targetObj[k] = base[k];
    else delete targetObj[k];
  }
  return targetObj;
}

function stripRegionZoneFields(targetObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  for (const k of REGION_ZONE_KEYS) {
    delete targetObj[k];
  }
  return targetObj;
}

function normSiteRoadSurface(val) {
  const s = String(val || '').trim().toLowerCase();
  return (s === 'paved' || s === 'unpaved') ? s : '';
}

function hasSiteSurfaceMutation(canonTable, baseObj, nextObj) {
  if (canonTable !== 'sites') return false;
  const a = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  const b = (nextObj && typeof nextObj === 'object') ? nextObj : {};
  if (!Object.prototype.hasOwnProperty.call(b, 'road_surface')) return false;
  return normSiteRoadSurface(a.road_surface) !== normSiteRoadSurface(b.road_surface);
}

function restoreSiteSurfaceFromBase(targetObj, baseObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  if (Object.prototype.hasOwnProperty.call(base, 'road_surface') && base.road_surface !== undefined) {
    targetObj.road_surface = base.road_surface;
  } else {
    delete targetObj.road_surface;
  }
  return targetObj;
}

function restoreVoidFieldsFromBase(targetObj, baseObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : {};
  for (const k of VOID_META_KEYS) {
    if (k in base && base[k] !== undefined) targetObj[k] = base[k];
    else delete targetObj[k];
  }
  return targetObj;
}

function stripVoidFields(targetObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  targetObj.voided = false;
  for (const k of VOID_META_KEYS) {
    if (k !== 'voided') delete targetObj[k];
  }
  return targetObj;
}

function hasVoidReasonChange(baseObj, nextObj) {
  const bRaw = baseObj ? (baseObj.void_reason !== undefined ? baseObj.void_reason : baseObj.voidReason) : '';
  const nRaw = nextObj ? (nextObj.void_reason !== undefined ? nextObj.void_reason : nextObj.voidReason) : '';
  const b = String(bRaw === undefined || bRaw === null ? '' : bRaw).trim();
  const n = String(nRaw === undefined || nRaw === null ? '' : nRaw).trim();
  return b !== n;
}

function applyExplicitVoidReason(targetObj, incomingObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  const inc = (incomingObj && typeof incomingObj === 'object') ? incomingObj : {};
  const raw = inc.void_reason !== undefined ? inc.void_reason : (inc.voidReason !== undefined ? inc.voidReason : '');
  const clean = String(raw === undefined || raw === null ? '' : raw).trim().slice(0, 500);
  if (clean) targetObj.void_reason = clean;
  else delete targetObj.void_reason;
  delete targetObj.voidReason;
  return targetObj;
}

function isSyncTwinVoidBy(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return /^(system-topup|sharepoint top-up)/i.test(String(obj.voided_by || obj.voidedBy || '').trim());
}

// The other five industries' dated schedules. A save from a later Start Date with another value keeps the row and adds
// a new schedule under the id "<keptId>-YYYYMMDD" (app.js planSiblingChronoSplit), so two devices that have not synced
// reach the same id on their own. Kept 1:1 with _SCHEDULE_SPLIT_BUCKETS in isabi-app/server.py.
const SCHEDULE_SPLIT_BUCKETS = new Set(['hsp_tariffs', 're_leases', 'trd_targets', 'ins_agreements', 'hld_partners', 'hld_loans']);
const VOIDED_ID_CONFLICT_CODE = 'voided_id_conflict';
const VOIDED_ID_CONFLICT_ERROR = 'This schedule was saved and undone on another device. Refresh the page and save again.';

// The stamp format both the app (Date.toISOString) and the two servers write: fixed width, so it compares as text
const ISO_MS_Z_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const ASCII_ALNUM_RE = /[A-Za-z0-9]/;

// A live schedule that a save kept apart, posted under an id whose stored row is another one's voided row. Only called
// where the stored row is voided, the incoming one is live and its rev is not higher (a restore from the Void Log
// raises the rev and never gets here). All of these must hold, or the row is left to the merge as before:
// - the bucket is one of the six dated schedules;
// - the incoming row was made by such a save (`_continues_id`, set by planSiblingChronoSplit): its id was worked out
//   by the device, and the app gives the next save another id. A row keyed under an id typed in the form, or a device
//   copy of a workbook row, is the same record on every device and is not judged here;
// - the two rows were made separately: `_createdAt` is stamped once when a row is first made on a device and is
//   carried by every later copy of it, its void included. A device sending its own older copy of the voided row
//   carries the same stamp and is not a reuse;
// - the incoming row was made after the stored one was voided (`voided_at`, stamped by the server when the void
//   arrived). A live copy made before that is an older copy the device still holds and sends with every save,
//   whatever its stamp (two devices can each have made the row before one of them undid it).
// A field that is missing, not text or not in the stamp format means the row is not judged. Text is compared as it
// is (no trimming), so this and server.py decide alike.
function isVoidedScheduleIdReuse(bucket, exObj, inc) {
  if (!SCHEDULE_SPLIT_BUCKETS.has(String(bucket || ''))) return false;
  if (!exObj || typeof exObj !== 'object' || Array.isArray(exObj) || !inc || typeof inc !== 'object' || Array.isArray(inc)) return false;
  const cont = inc._continues_id;
  if (typeof cont !== 'string' || !ASCII_ALNUM_RE.test(cont)) return false;
  const exMade = exObj._createdAt;
  const incMade = inc._createdAt;
  const voidedAt = exObj.voided_at;
  for (const stamp of [exMade, incMade, voidedAt]) {
    if (typeof stamp !== 'string' || !ISO_MS_Z_RE.test(stamp)) return false;
  }
  return exMade !== incMade && incMade > voidedAt;
}

function sanitizeIncomingTwinKeys(targetObj, baseObj, session, perms) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  const trusted = Boolean((session && session.build_ticket) || (perms && perms.roleKey === 'Full Access (Owner)'));
  if (trusted) return targetObj;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : null;
  for (const k of ['twin_of', 'twin_difference']) {
    if (base && k in base && base[k] !== undefined) targetObj[k] = base[k];
    else delete targetObj[k];
  }
  return targetObj;
}

// The marks of a kept pair (kept_over_workbook on the entry, kept_for on the Excel copy) are written by the top-up
// only (a build ticket); the app never writes them (owner 2026-11-28). A save from any seat,
// the Owner's included, gets the stored value back: a seat cannot make a pair the void rule would then trust
// (keptCopyEntryForEdge), and a device holding an entry from before the top-up no longer takes its mark off (57
// entries lost theirs that way on 2026-11-28). `baseObj` = the stored document's row, else the server's D1 row.
const KEPT_PAIR_KEYS_EDGE = ['kept_over_workbook', 'kept_for'];
export function sanitizeIncomingKeptKeys(targetObj, baseObj, session) {
  if (!targetObj || typeof targetObj !== 'object' || (session && session.build_ticket)) return targetObj;
  const base = (baseObj && typeof baseObj === 'object') ? baseObj : null;
  for (const k of KEPT_PAIR_KEYS_EDGE) {
    if (base && k in base && base[k] !== undefined && base[k] !== null && base[k] !== '') targetObj[k] = base[k];
    else delete targetObj[k];
  }
  return targetObj;
}

const PRE_VOID_NON_BUSINESS_KEYS = new Set([
  ...VOID_META_AND_GPS_SKIP_KEYS,
  'id', 'entered_by', 'enteredBy', 'entered_by_email', 'enteredByEmail', 'entered_at', 'enteredAt',
  'created_at', 'createdAt', '_createdAt', 'client_updated_at', 'source', 'same_person_confirmed',
  'attachments', 'adj_windows', 'driver_rows', 'admin_overrides', 'removedDocIds', 'backfill_status',
  'settled_amount', 'has_paired_return', 'data_url', 'headers', 'cells',
  'shift_str', 'shift_basis_lbl', 'display_type', 'eff_date', 'tx_date', 'weekday',
  'is_sunday', 'is_overnight', '_render_is_callout',
  'ot_pay_usd', 'late_ded_usd', 'abs_ded_usd', 'earned_usd', 'lost_usd', 'payroll_impact_usd',
  'late_cutoff', 'early_out_cutoff', 'penalty_summary'
]);

const ATT_RENDER_TRANSIENT_KEYS = [
  'display_type', 'shift_basis_lbl', 'shift_str', 'eff_date', 'tx_date',
  'weekday', 'is_sunday', 'is_overnight', '_render_is_callout',
  'ot_pay_usd', 'late_ded_usd', 'abs_ded_usd', 'earned_usd', 'lost_usd', 'payroll_impact_usd'
];

const ATT_SYNC_ABSENT_PRUNE_KEYS = [
  'tab_sig', 'is_callout', 'att_preset', 'manual_override',
  'late_cutoff', 'early_out_cutoff', 'penalty_summary',
  'approved_ot_min', 'billable_late_min', 'raw_late_min', 'raw_ot_min', 'unapproved_ot_hours'
];

function preVoidValEqual(a, b) {
  if (a === b) return true;
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    const ba = asStrictBoolOrNull(a);
    const bb = asStrictBoolOrNull(b);
    return ba !== null && bb !== null ? ba === bb : Boolean(a) === Boolean(b);
  }
  const sa = String(a == null ? '' : a).trim();
  const sb = String(b == null ? '' : b).trim();
  if (sa === sb) return true;
  if (sa && sb) {
    const na = Number(sa), nb = Number(sb);
    if (Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) < 1e-6) return true;
  }
  return false;
}

function sanitizePreVoidOrig(obj, extraAllowedKeys = null) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const extraSet = extraAllowedKeys instanceof Set ? extraAllowedKeys : (Array.isArray(extraAllowedKeys) ? new Set(extraAllowedKeys) : null);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (Object.keys(out).length >= 48) break;
    if (!k || k.startsWith('_') || (PRE_VOID_NON_BUSINESS_KEYS.has(k) && !(extraSet && extraSet.has(k)))) continue;
    if (v !== null && typeof v === 'object') continue;
    out[String(k)] = v == null ? '' : v;
  }
  return out;
}

function extractCellFieldsForDiff(obj) {
  const out = {};
  if (!obj || !Array.isArray(obj.cells)) return out;
  const hdrs = Array.isArray(obj.headers) ? obj.headers : [];
  const usedKeys = new Set();
  for (let idx = 0; idx < obj.cells.length; idx++) {
    const hdrLbl = String((hdrs[idx] && hdrs[idx]) || `Column ${idx + 1}`).trim();
    const baseKey = hdrLbl.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${idx}`;
    const fKey = usedKeys.has(baseKey) ? `${baseKey}_${idx}` : baseKey;
    usedKeys.add(fKey);
    out[fKey] = { label: hdrLbl.slice(0, 80), val: obj.cells[idx] == null ? '' : obj.cells[idx] };
  }
  return out;
}

function verifyInitialSeedEdit(targetObj, actorName, nowIso) {
  if (!targetObj || typeof targetObj !== 'object' || Boolean(targetObj.voided)) return false;
  if (!Array.isArray(targetObj._pre_void_edits) || targetObj._pre_void_edits.length !== 1) return false;
  const cellMap = extractCellFieldsForDiff(targetObj);
  const cellKeySet = new Set(Object.keys(cellMap));
  const orig = sanitizePreVoidOrig(targetObj._pre_void_orig, cellKeySet);
  if (!orig || !Object.keys(orig).length) return false;
  const edits = clonePreVoidEdits(targetObj._pre_void_edits);
  if (edits.length !== 1) return false;
  const ch = edits[0].changes;
  const chKeys = Object.keys(ch);
  if (!chKeys.length || chKeys.length > 24) return false;
  for (const ck of chKeys) {
    if (!Object.prototype.hasOwnProperty.call(orig, ck)) return false;
    const cv = ch[ck];
    if (!preVoidValEqual(cv.from, orig[ck])) return false;
    let curVal;
    if (Object.prototype.hasOwnProperty.call(cellMap, ck)) {
      curVal = cellMap[ck].val;
    } else if (!ck.startsWith('_') && !PRE_VOID_NON_BUSINESS_KEYS.has(ck) && Object.prototype.hasOwnProperty.call(targetObj, ck) && (targetObj[ck] === null || typeof targetObj[ck] !== 'object')) {
      curVal = targetObj[ck];
    } else {
      return false;
    }
    if (!preVoidValEqual(cv.to, curVal) || preVoidValEqual(cv.from, cv.to)) return false;
  }
  targetObj._pre_void_orig = orig;
  targetObj._pre_void_edits = [{ at: nowIso, by: actorName || 'User', changes: ch }];
  return true;
}

function clonePreVoidEdits(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !item.changes || typeof item.changes !== 'object' || Array.isArray(item.changes)) continue;
    const cleanChanges = {};
    for (const [ck, cv] of Object.entries(item.changes)) {
      if (Object.keys(cleanChanges).length >= 24) break;
      if (!ck || !cv || typeof cv !== 'object' || Array.isArray(cv)) continue;
      const entry = { from: cv.from == null ? '' : cv.from, to: cv.to == null ? '' : cv.to };
      if (cv.label) entry.label = String(cv.label).slice(0, 80);
      cleanChanges[String(ck).slice(0, 80)] = entry;
    }
    if (!Object.keys(cleanChanges).length) continue;
    out.push({
      at: String(item.at || '').slice(0, 64),
      by: String(item.by || '').slice(0, 120),
      changes: cleanChanges
    });
  }
  return out.slice(-15);
}

function preserveAndRecordPreVoidEdits(targetObj, prevObj, session, nowIso, wasVoid = false, nowVoid = false, opts = {}) {
  if (!targetObj || typeof targetObj !== 'object') return;
  if (session && session.build_ticket) return;
  const actorName = session
    ? String(session.full_name || session.name || session.email || '').trim().slice(0, 120)
    : '';
  if (!prevObj || typeof prevObj !== 'object') {
    if (opts && opts.allowInitialSeedEdit && verifyInitialSeedEdit(targetObj, actorName, nowIso)) return;
    delete targetObj._pre_void_orig;
    delete targetObj._pre_void_edits;
    return;
  }
  const prevOrig = sanitizePreVoidOrig(prevObj._pre_void_orig);
  const prevEdits = clonePreVoidEdits(prevObj._pre_void_edits);
  const isZeroOrEmptyDefault = v => (
    v === undefined || v === null || v === '' || v === false || v === 0 ||
    (typeof v === 'number' && Math.abs(v) < 1e-9)
  );
  const changes = {};
  const keys = new Set([...Object.keys(prevObj), ...Object.keys(targetObj)]);
  for (const k of keys) {
    if (Object.keys(changes).length >= 24) break;
    if (!k || k.startsWith('_') || PRE_VOID_NON_BUSINESS_KEYS.has(k)) continue;
    const av = prevObj[k];
    const bv = targetObj[k];
    if ((av !== null && typeof av === 'object') || (bv !== null && typeof bv === 'object')) continue;
    const aHas = Object.prototype.hasOwnProperty.call(prevObj, k) && av !== undefined && av !== null;
    const bHas = Object.prototype.hasOwnProperty.call(targetObj, k) && bv !== undefined && bv !== null;
    if (!aHas && isZeroOrEmptyDefault(bv)) continue;
    if (!bHas && isZeroOrEmptyDefault(av)) continue;
    if (!preVoidValEqual(av, bv)) {
      changes[k] = { from: av == null ? '' : av, to: bv == null ? '' : bv };
    }
  }
  if (Array.isArray(prevObj.cells) || Array.isArray(targetObj.cells)) {
    const pCellMap = extractCellFieldsForDiff({ cells: prevObj.cells, headers: Array.isArray(targetObj.headers) ? targetObj.headers : prevObj.headers });
    const nCellMap = extractCellFieldsForDiff(targetObj);
    const cellKeys = new Set([...Object.keys(pCellMap), ...Object.keys(nCellMap)]);
    for (const fKey of cellKeys) {
      if (Object.keys(changes).length >= 24) break;
      const pc = pCellMap[fKey];
      const nc = nCellMap[fKey];
      const pv = pc ? pc.val : '';
      const nv = nc ? nc.val : '';
      const hdrLbl = (nc && nc.label) || (pc && pc.label) || fKey;
      if (!preVoidValEqual(pv, nv)) {
        changes[fKey] = { label: hdrLbl, from: pv, to: nv };
      }
    }
  }
  if (Object.keys(changes).length > 0 && !(wasVoid && nowVoid)) {
    if (prevOrig && Object.keys(prevOrig).length) {
      targetObj._pre_void_orig = prevOrig;
    } else {
      const initSnap = sanitizePreVoidOrig(prevObj) || {};
      const pCellMap = extractCellFieldsForDiff({ cells: prevObj.cells, headers: Array.isArray(targetObj.headers) ? targetObj.headers : prevObj.headers });
      for (const [fKey, entry] of Object.entries(pCellMap)) {
        if (Object.keys(initSnap).length >= 48) break;
        initSnap[fKey] = entry.val;
      }
      targetObj._pre_void_orig = initSnap;
    }
    prevEdits.push({
      at: nowIso,
      by: actorName || 'User',
      changes
    });
    targetObj._pre_void_edits = prevEdits.slice(-15);
  } else {
    if (prevOrig && Object.keys(prevOrig).length) targetObj._pre_void_orig = prevOrig;
    else delete targetObj._pre_void_orig;
    if (prevEdits.length) targetObj._pre_void_edits = prevEdits;
    else delete targetObj._pre_void_edits;
  }
}

function enforceServerVoidActorFields(targetObj, prevObj, session, nowIso, opts = {}) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  const wasVoid = Boolean(prevObj && prevObj.voided);
  const nowVoid = Boolean(targetObj.voided);
  preserveAndRecordPreVoidEdits(targetObj, prevObj, session, nowIso, wasVoid, nowVoid, opts);
  if (!nowVoid) {
    if (wasVoid) {
      if (prevObj && (!session || !session.build_ticket) && isSyncTwinVoidBy(prevObj)) {
        targetObj.voided = true;
        for (const vk of VOID_META_KEYS) {
          if (vk !== 'voided' && vk in prevObj && prevObj[vk] !== undefined) targetObj[vk] = prevObj[vk];
        }
        delete targetObj.restored_at;
        delete targetObj.restoredAt;
        delete targetObj.restored_by;
        delete targetObj.restoredBy;
        delete targetObj._reopenedExplicitly;
        return targetObj;
      }
      const wasWbMatch = Boolean(
        prevObj && (
          prevObj.twin_of
          || prevObj.twin_difference
          || /^(workbook match|workbook reconciliation)/i.test(String(prevObj.voided_by || '').trim())
        )
      );
      stripVoidFields(targetObj);
      if (wasWbMatch) {
        targetObj._reopenedExplicitly = true;
        targetObj.rev = Math.max(Number((prevObj && prevObj.rev) || 1), Number(targetObj.rev || 1)) + 1;
      } else if (prevObj && (!session || !session.build_ticket)) {
        if (prevObj._reopenedExplicitly !== undefined) targetObj._reopenedExplicitly = prevObj._reopenedExplicitly;
        else delete targetObj._reopenedExplicitly;
      }
      if (session && !session.build_ticket) {
        const actorName = String(session.name || session.full_name || session.email || '').trim();
        if (actorName) targetObj.restored_by = actorName;
        if (!String(targetObj.restored_at || '').trim()) targetObj.restored_at = nowIso;
      }
    } else if (targetObj.void_reason !== undefined) {
      delete targetObj.void_reason;
      delete targetObj.voidReason;
    }
    return targetObj;
  }
  if (targetObj.void_reason !== undefined && targetObj.void_reason !== null) {
    targetObj.void_reason = String(targetObj.void_reason).trim().slice(0, 500);
    if (!targetObj.void_reason) delete targetObj.void_reason;
  } else if (targetObj.voidReason !== undefined && targetObj.voidReason !== null) {
    const vr = String(targetObj.voidReason).trim().slice(0, 500);
    if (vr) targetObj.void_reason = vr;
    delete targetObj.voidReason;
  }
  if (!session || session.build_ticket) return targetObj;
  const actorName = String(session.name || session.full_name || session.email || 'Supervisor').trim();
  const actorEmail = String(session.email || '').trim().toLowerCase();
  if (!wasVoid) {
    const isDoorTabletWithdrawal = Boolean(
      opts.allowDoorTablet
      && prevObj && prevObj.origin === 'door_tablet'
      && String(targetObj.voided_by || '').trim() === 'Door Tablet'
    );
    if (isDoorTabletWithdrawal) {
      targetObj.voided_by = 'Door Tablet';
      delete targetObj.voided_by_email;
      if (!String(targetObj.voided_at || '').trim()) targetObj.voided_at = nowIso;
    } else {
      targetObj.voided_by = actorName;
      if (actorEmail) targetObj.voided_by_email = actorEmail;
      targetObj.voided_at = nowIso;
    }
    delete targetObj.voidedBy;
    delete targetObj.voidedByEmail;
    delete targetObj.voidedAt;
    delete targetObj.restored_at;
    delete targetObj.restored_by;
    delete targetObj._reopenedExplicitly;
  } else {
    if (prevObj.voided_by) targetObj.voided_by = prevObj.voided_by;
    if (prevObj.voided_by_email) targetObj.voided_by_email = prevObj.voided_by_email;
    if (prevObj.voided_at) targetObj.voided_at = prevObj.voided_at;
    delete targetObj.voidedBy;
    delete targetObj.voidedByEmail;
    delete targetObj.voidedAt;
    if (hasVoidReasonChange(prevObj, targetObj)) {
      targetObj.void_note_updated_by = actorName;
      targetObj.void_note_updated_at = nowIso;
    }
  }
  return targetObj;
}

const MASTER_DIRECTORY_VOID_TABLES_EDGE = new Set([
  'sites', 'regions', 'customers', 'suppliers', 'staff_members', 'company_equipment', 'equipment',
  'staff_roles', 'staff_assignments', 'work_shifts', 'documents', 'accounts', 'companies', 'partners',
  'settings', 'employments', 're_properties', 're_units', 're_ownership', 're_valuations', 'trd_trucks',
  'trd_stock', 'trd_suppliers', 'ins_catalogue', 'ins_carriers', 'ins_brokers', 'ins_agents',
  'hsp_stock', 'hsp_outlets', 'hsp_rooms', 'hsp_menu', 'hsp_modifiers', 'hsp_floor', 'hsp_floor_cfg', 'hsp_inv_items', 'hld_entities', 'hld_partners_dir'
]);
const MASTER_DIRECTORY_TITLE_RX_EDGE = /^(sites|properties|units|ownership|valuations|trucks|catalogue|directories|rooms)$/i;

function beirutTodayIsoEdge() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(new Date());
  } catch (_) {
    return new Date().toISOString().slice(0, 10);
  }
}

function parseVoidMoneyNumEdge(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const cleaned = String(val || '').replace(/,/g, '').trim();
  if (!cleaned) return 0;
  const m = cleaned.match(/[-+]?\d+(?:\.\d+)?/);
  if (!m) return 0;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : 0;
}

const VOID_USD_EXTRACT_KEYS_EDGE = [
  'total_usd', 'total_ttc_usd', 'net_usd', 'amount_usd', 'usd_amount', 'ttc_usd',
  'ttc_period_usd', 'annual_ttc_usd', 'ttc', 'gross_prem_usd', 'gwp_usd', 'premium_usd',
  'net_payable_4017_usd', 'settled_to_carrier_usd', 'gross_comm_usd', 'net_comm_usd',
  'quoted_renewal_usd', 'claimed_usd', 'approved_usd', 'paid_by_insurer_usd',
  'contract_usd', 'season_contract_usd', 'seasonal_rate_usd', 'nightly_rate_usd',
  'gross_pool_usd', 'open_payable_usd', 'pos_billed_ttc', 'scheduled_usd',
  'actual_usd', 'open_usd', 'landed_cost_usd', 'total_landed_add', 'fob_usd',
  'gross_ar_usd', 'unallocated_usd', 'principal_usd', 'total_due_usd',
  'balance_usd', 'paid_usd', 'advance_usd', 'cash_usd', 'cost_usd',
  'gross_usd', 'net_pay_usd', 'base_salary_usd', 'usd', 'total_ttc', 'total', 'amount'
];

function extractVoidRowUsdEdge(row) {
  if (!row || typeof row !== 'object') return 0;
  const snap = (row.void_snapshot && typeof row.void_snapshot === 'object') ? row.void_snapshot : null;
  const srcs = snap ? [row, snap] : [row];
  for (const src of srcs) {
    const srcCur = String(src.currency || src.cur || row.currency || row.cur || '').trim().toUpperCase();
    const fxRaw = Number(src.rate || src.fx_rate || row.rate || row.fx_rate || 89500);
    const fx = fxRaw > 0 ? fxRaw : 89500;
    for (const k of VOID_USD_EXTRACT_KEYS_EDGE) {
      const rawVal = src[k];
      const v = parseVoidMoneyNumEdge(rawVal);
      if (v !== 0) {
        const isExplicitUsd = /_usd$|^usd$/i.test(k);
        const isLbpVal = /lbp|l\.l/i.test(String(rawVal || '')) || (!isExplicitUsd && srcCur === 'LBP');
        return isLbpVal ? Math.abs(v / fx) : Math.abs(v);
      }
    }
  }
  const lbpKeys = ['amount_lbp', 'lbp_amount', 'total_lbp'];
  for (const src of srcs) {
    for (const k of lbpKeys) {
      const lbp = parseVoidMoneyNumEdge(src[k]);
      if (lbp !== 0) {
        const fx = Number(src.rate || src.fx_rate || row.rate || row.fx_rate || 89500);
        return Math.abs(lbp / (fx > 0 ? fx : 89500));
      }
    }
  }
  return 0;
}

function normalizeVoidDateIsoEdge(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return '';
}

async function loadVoidReasonRuleCfgEdge(db) {
  const defCfg = { enabled: true, min_usd: 500, backdated_days: 1 };
  if (!db) return defCfg;
  let ov = null;
  try {
    const sqlAr = await loadCanonicalAlertRulesFromDb(db);
    if (sqlAr && sqlAr.overrides && sqlAr.overrides.G_VOID_REASON && typeof sqlAr.overrides.G_VOID_REASON === 'object') {
      ov = sqlAr.overrides.G_VOID_REASON;
    }
  } catch (_) {}
  if (!ov) {
    try {
      const kv = await readEdgeKvDoc(db, 'mfg_web_store');
      const doc = kv && kv.payload_json ? safeJsonParse(kv.payload_json, null) : null;
      const cand = doc && doc.alertRules && doc.alertRules.overrides && doc.alertRules.overrides.G_VOID_REASON;
      if (cand && typeof cand === 'object') ov = cand;
    } catch (_) {}
  }
  if (!ov) return defCfg;
  const p = (ov.params && typeof ov.params === 'object') ? ov.params : {};
  const minUsd = Number.isFinite(Number(p.min_usd)) ? Number(p.min_usd) : 500;
  const backdatedDays = Number.isFinite(Number(p.backdated_days)) ? Number(p.backdated_days) : 1;
  return {
    enabled: ov.enabled !== false,
    min_usd: Math.max(0, minUsd),
    backdated_days: Math.max(0, backdatedDays)
  };
}

function checkMandatoryVoidReasonEdge(tableOrBucket, rowObj, session, ruleCfg, existingObj = null) {
  if (session && session.build_ticket) return null;
  const cfg = ruleCfg || { enabled: true, min_usd: 500, backdated_days: 1 };
  if (!cfg.enabled) return null;
  const row = rowObj || {};
  const tblLow = String(tableOrBucket || row.domainTblKey || (row.void_snapshot && row.void_snapshot.domainTblKey) || '').trim().toLowerCase();
  const titleStr = String(row.tableTitle || (row.void_snapshot && row.void_snapshot.tableTitle) || '').trim();
  const isMaster = Boolean(
    (tblLow && MASTER_DIRECTORY_VOID_TABLES_EDGE.has(tblLow))
    || (titleStr && MASTER_DIRECTORY_TITLE_RX_EDGE.test(titleStr) && (!tblLow || MASTER_DIRECTORY_VOID_TABLES_EDGE.has(tblLow) || /^wf::/i.test(tblLow) || tblLow.includes('::')))
  );
  if (isMaster) return null;
  // Exempt ONLY from verified existing DB row state, never from untrusted incoming client fields.
  const exR = (existingObj && typeof existingObj === 'object') ? existingObj : null;
  const exByRaw = String((exR && (exR.voided_by || exR.voidedBy)) || '').trim();
  if (
    exR && (
      exR.twin_of
      || exR.twin_difference
      || /^(system-topup|sharepoint top-up|workbook match|workbook reconciliation)/i.test(exByRaw)
    )
  ) {
    return null;
  }
  const snap = (row.void_snapshot && typeof row.void_snapshot === 'object') ? row.void_snapshot : {};
  const absUsd = extractVoidRowUsdEdge(row);
  const rowDate = normalizeVoidDateIsoEdge(
    row.date || row.rep_date || row.start_date || row.effective_from || row.period_start
    || row.close_date || row.invoice_date || row.remittance_date || row.loss_date || row.due_date
    || row.issue_date || row.lease_start || row.policy_start || row.booking_date || row.check_in
    || row.arrival_date || row.txn_date || row.val_date || row.day || snap.date || ''
  );
  const todayIso = beirutTodayIsoEdge();
  let daysOld = 0;
  if (rowDate && /^\d{4}-\d{2}-\d{2}$/.test(todayIso)) {
    daysOld = Math.round((Date.parse(todayIso + 'T00:00:00Z') - Date.parse(rowDate + 'T00:00:00Z')) / 86400000);
  }
  const byAll = cfg.backdated_days === 0;
  const byAmount = absUsd >= cfg.min_usd && (cfg.min_usd > 0 || absUsd >= 0);
  const byAge = cfg.backdated_days > 0 && Boolean(rowDate) && daysOld >= cfg.backdated_days;
  if (!byAll && !byAmount && !byAge) return null;
  const reason = String(row.void_reason || row.voidReason || '').trim();
  if (reason.length >= 3) return null;
  const msg = byAll
    ? 'Void reason required (min 3 chars) under active G_VOID_REASON rule.'
    : (byAmount
      ? `Void reason required (min 3 chars): amount $${absUsd.toFixed(0)} >= $${cfg.min_usd}.`
      : `Void reason required (min 3 chars): entry dated ${rowDate} is ${daysOld}d before today.`);
  return { ok: false, code: 'void_reason_required', error: msg };
}

const SALES_ALLOWED_TABLES = new Set([
  'sites', 'sales_tickets', 'customer_receipts', 'customers', 'products', 'items',
  'price_rules', 'vat_invoices', 'credit_terms', 'regions', 'equipment',
  'drivers', 'documents'
]);

const CUSTOM_DISPATCH_TABLES = new Set(['sales_tickets', 'raw_purchases', 'fuel_intakes', 'fuel_malfunctions']);
const CUSTOM_FLEET_MAINT_TABLES = new Set(['equipment_defects', 'part_movements', 'equipment_repairs', 'repair_items', 'equipment_oil_logs']);
const CUSTOM_ACCT_TABLES = new Set(['customer_receipts', 'expenses', 'expense_items', 'recurring_expenses', 'warehouse_movements', 'supplier_payments', 'documents']);
const CUSTOM_MASTER_TABLES = new Set([
  'price_rules', 'vat_invoices', 'credit_terms', 'customers', 'suppliers', 'products', 'product_types', 'uoms',
  'sites', 'regions', 'staff_members', 'staff_roles', 'staff_assignments', 'work_shifts', 'salary_payments',
  'salaries', 'employments', 'freelance_entries', 'logistics_allowances', 'overtime_rates', 'attendance',
  'fx_rates', 'vat_rates', 'currencies', 'gl_accounts'
]);
const CUSTOM_TREASURY_TABLES = new Set(['external_movements', 'loans', 'loan_settlements', 'conversions']);
const CUSTOM_JV_TABLES = new Set(['jv_partnerships', 'jv_distributions']);

const WORD_EDITABLE_ID_KEY_RE = /^(id|name|code|ticket_no|origin_ticket_no|invoice_no|invoice|external_invoice|vat_invoice|voucher|reference|phone|contact|mof_no|financial_no|plate_no|serial_no)$/i;
const WORD_LOCK_META_SKIP_RE = /^(rev|attachment_count|_indCustomRev|version|seq|order|sort_order)$/i;
const WORD_LOCK_NUMERIC_KEY_RE = /^(mat_basis|trans_basis|floor_price|fuel_base_price|fuel_step|fuel_surcharge|fuel_surcharge_unit|fuel_steps|fuel_price_ref|qty|external_qty|capacity|truck_size|ton_factor|min_stock|qty1|qty2|hours|extra_hours|worked_hours|regular_hours|overtime_hours|late_hours|leave_days|tally|days_count|working_days|working_hours|vacation_days|overtime_multiplier|unit_price|trans_unit_price|price|trans_price|indiff_price|trans_indiff_price|unit_cost|net_unit_cost|trans_unit_cost|cost|trans_cost|amount|gross_amount|usd_amount|lbp_amount|usd_delta|lbp_delta|gross_usd|discount_usd|deposit_gl4196_usd|allocated_inv_usd|unallocated_adv_usd|paid_usd|total_usd|gross_prem_usd|policy_fee_usd|net_usd|ttc_usd|vat_usd|contract_usd|fob_usd|freight_usd|customs_usd|clearance_usd|insurance_usd|landed_add_usd|total_landed_add|allocated_usd|unallocated_usd|import_vat_usd|import_vat_lbp|taxable_base_usd|actual_usd|budget_usd|open_ar_usd|usd|lbp|diff|total|total_ttc|total1|total2|vat|net_amount|vat_amount|discount|line_discount|gross_line_total|tip|list_price|default_cost|adj1|trans_adj1|adj2|trans_adj2|salary_usd|daily_rate|base_salary|reimbursement|deduction|extra_usd|rate_usd|daily_usd|principal|interest_rate|exchange_rate|fx_rate|rate|vat_percent|vat_fx_rate|percentage|standing_discount_pct|jv_share|difference|warehouse_parts_usd|outside_parts_usd|external_labor_usd|total_cost_usd|line_total|total_cost|new_part_cost|repair_cost|sale_proceeds|cost_usd|credit_days|credit_limit|litres|liters|odometer|meter_reading|hours_reading|odometer_km|interval_hours|interval_km|interval_days|latitude|longitude|radius_km|distance_km|est_km|est_round_trip_km|center_lat|center_lng|zone_type|zone_geojson|decimals|price_pending|salary_pending|official|official_only)$/i;

const BOOK_SCOPE_LOCKED_KEYS = ['official', 'official_only'];
const BOOK_SCOPE_META_KEYS = new Set(['id', 'rev', 'table', '_rev', '_updated_at', 'entered_by', 'entered_at', 'modified_by', 'modified_at', '_seed_orig', 'source']);

function canTouchBookScope(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.demoVisitor || session.locked || String(session.status || '') === 'Suspended') return false;
  const perms = getSessionWritePerms(session);
  if (!perms || !perms.modifyData) return false;
  const lens = getSessionSeatLens(session);
  return Boolean(lens && lens.tax);
}

function preserveBookScopeForUntaxedSeat(row, orig, session) {
  if (!row || typeof row !== 'object') return row;
  if (canTouchBookScope(session)) {
    for (const bk of BOOK_SCOPE_LOCKED_KEYS) {
      if (Object.prototype.hasOwnProperty.call(row, bk) && row[bk] === null) {
        delete row[bk];
      }
    }
    return row;
  }
  if (orig && typeof orig === 'object') {
    for (const bk of BOOK_SCOPE_LOCKED_KEYS) {
      if (Object.prototype.hasOwnProperty.call(orig, bk) && orig[bk] !== undefined && orig[bk] !== null) {
        row[bk] = orig[bk];
      } else {
        delete row[bk];
      }
    }
  } else {
    for (const bk of BOOK_SCOPE_LOCKED_KEYS) {
      delete row[bk];
    }
  }
  return row;
}

function bookScopeSameVal(a, b) {
  if (a === b) return true;
  const na = (a === undefined || a === null) ? '' : a;
  const nb = (b === undefined || b === null) ? '' : b;
  if (na === nb) return true;
  if (typeof a === 'boolean' || typeof b === 'boolean') return Boolean(a) === Boolean(b);
  if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

function hasBookScopeMutationOnly(record, orig) {
  if (!record || typeof record !== 'object') return false;
  const touched = BOOK_SCOPE_LOCKED_KEYS.filter(k => Object.prototype.hasOwnProperty.call(record, k));
  if (!touched.length) return false;
  if (orig && typeof orig === 'object') {
    if (!touched.some(k => Boolean(record[k]) !== Boolean(orig[k]) || (record[k] === null && Object.prototype.hasOwnProperty.call(orig, k) && orig[k] != null))) return false;
    for (const [k, v] of Object.entries(record)) {
      if (BOOK_SCOPE_META_KEYS.has(k) || BOOK_SCOPE_LOCKED_KEYS.includes(k)) continue;
      if (!bookScopeSameVal(orig[k], v)) return false;
    }
    return true;
  }
  for (const k of Object.keys(record)) {
    if (!BOOK_SCOPE_META_KEYS.has(k) && !BOOK_SCOPE_LOCKED_KEYS.includes(k)) return false;
  }
  return touched.some(k => record[k] !== undefined && record[k] !== null);
}

function hasExplicitOfficialOnlyWrite(record, orig = null) {
  if (!record || typeof record !== 'object') return false;
  for (const bk of BOOK_SCOPE_LOCKED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(record, bk)) continue;
    if (orig && typeof orig === 'object') {
      const incNull = record[bk] === null || record[bk] === undefined;
      const hadOrig = Object.prototype.hasOwnProperty.call(orig, bk) && orig[bk] !== undefined && orig[bk] !== null;
      if (incNull) {
        if (hadOrig || !Object.prototype.hasOwnProperty.call(orig, bk)) return true;
        continue;
      }
      if (!hadOrig) return true;
      if (Boolean(record[bk]) !== Boolean(orig[bk])) return true;
    } else {
      return true;
    }
  }
  return false;
}

function hasBookScopeDeltaForDomain(orig, nextObj) {
  if (!orig || typeof orig !== 'object' || !nextObj || typeof nextObj !== 'object') return false;
  for (const bk of BOOK_SCOPE_LOCKED_KEYS) {
    const hadOrig = Object.prototype.hasOwnProperty.call(orig, bk) && orig[bk] !== undefined && orig[bk] !== null;
    if (!Object.prototype.hasOwnProperty.call(nextObj, bk)) {
      if (hadOrig) return true;
      continue;
    }
    const nv = nextObj[bk];
    if (nv === null || nv === undefined) {
      if (hadOrig) return true;
      continue;
    }
    if (!hadOrig || Boolean(orig[bk]) !== Boolean(nv)) return true;
  }
  return false;
}

// Sales and Raw Material ticket rates come only from the price agreement or list price (owner 2026-11-29). A save may
// hand a typed rate back to the agreement but never freeze one the stored row did not already freeze: no new
// f_unitprice / f_transunitprice in admin_overrides (a list sent as JSON text included), no newly set
// price_entered_manually on a stored raw ticket that is not Price Pending, and no new price_rule 'Manual' on a sale
// that is not Unregistered. base null = a new row. Mirrors _keep_ticket_rate_overrides_as_stored in isabi-app server.py.
const TICKET_RATE_OV_TABLES = new Set(['sales_tickets', 'raw_purchases']);
const TICKET_RATE_OV_KEYS = new Set(['f_unitprice', 'f_transunitprice']);
function ticketOvList(v) {
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (_) { return null; }
  }
  return Array.isArray(v) ? v : null;
}
function keepTicketRateOverridesAsStored(canonTable, base, row) {
  if (!TICKET_RATE_OV_TABLES.has(canonTable) || !row || typeof row !== 'object') return row;
  // statement Debit / Credit adjustment rows the app writes are priced by the statement, not by an agreement
  // (on a new row, or when the stored row is one: a flag added to an existing ticket does not count)
  if ((!base && row._is_statement_adj) || (base && base._is_statement_adj)) return row;
  const b = (base && typeof base === 'object') ? base : {};
  if (Object.prototype.hasOwnProperty.call(row, 'admin_overrides')) {
    const ov = ticketOvList(row.admin_overrides) || [];
    const had = new Set((ticketOvList(b.admin_overrides) || []).filter(k => TICKET_RATE_OV_KEYS.has(k)));
    const next = ov.filter(k => !TICKET_RATE_OV_KEYS.has(k) || had.has(k));
    // an empty list, never a missing key (a merge would keep the stored one)
    if (next.length !== ov.length || !Array.isArray(row.admin_overrides)) row.admin_overrides = next;
  }
  if (canonTable === 'raw_purchases' && base && row.price_entered_manually && !b.price_entered_manually && !b.price_pending) {
    row.price_entered_manually = false;
  }
  if (canonTable === 'sales_tickets' && String(row.price_rule || '') === 'Manual' && String(b.price_rule || '') !== 'Manual'
    && String(row.sale_type || b.sale_type || '') !== 'Unregistered') {
    row.price_rule = base ? String(b.price_rule || '') : 'List Price';
  }
  return row;
}

function enforceStrictNumericLockFromOrig(orig, updated) {
  if (!orig || !updated || typeof orig !== 'object' || typeof updated !== 'object') return updated;
  for (const k of Object.keys(orig)) {
    if (WORD_EDITABLE_ID_KEY_RE.test(k) || WORD_LOCK_META_SKIP_RE.test(k)) continue;
    if (typeof orig[k] === 'number' || WORD_LOCK_NUMERIC_KEY_RE.test(k) || k.endsWith('_indiff')) {
      updated[k] = orig[k];
    }
  }
  for (const k of Object.keys(updated)) {
    if (WORD_EDITABLE_ID_KEY_RE.test(k) || WORD_LOCK_META_SKIP_RE.test(k)) continue;
    if (!(k in orig) && (typeof updated[k] === 'number' || WORD_LOCK_NUMERIC_KEY_RE.test(k) || k.endsWith('_indiff'))) {
      delete updated[k];
    }
  }
  // Which ticket rates are Admin-overridden stays as it was (the rate basis mat_basis / trans_basis rides on them)
  const RATE_OV = ['f_unitprice', 'f_transunitprice'];
  const oOv = Array.isArray(orig.admin_overrides) ? orig.admin_overrides : [];
  const uOv = Array.isArray(updated.admin_overrides) ? updated.admin_overrides : [];
  const oRate = oOv.filter(k => RATE_OV.includes(k));
  const uRate = uOv.filter(k => RATE_OV.includes(k));
  if (oRate.slice().sort().join('|') !== uRate.slice().sort().join('|')) {
    const nxt = uOv.filter(k => !RATE_OV.includes(k)).concat(oRate);
    if (nxt.length) updated.admin_overrides = nxt;
    else delete updated.admin_overrides;
  }
  return updated;
}

function isDomainCellNumericLocked(hdrLbl, baseVal) {
  const lbl = String(hdrLbl || '').trim();
  const baseKey = lbl.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (WORD_EDITABLE_ID_KEY_RE.test(baseKey)) return false;
  if (WORD_LOCK_NUMERIC_KEY_RE.test(baseKey)) return true;
  if (/(\$|%|usd|lbp|qty|amount|total|price|cost|rate|disc|vat|net|gross|fee|prem|paid|balance|alloc|deposit|days|hours|km|share)/i.test(lbl)) return true;
  if (typeof baseVal === 'number') return true;
  if (/^\s*[-+]?\$?\s*\d[\d,]*(\.\d+)?\s*%?\s*$/.test(String(baseVal ?? ''))) return true;
  return false;
}

function enforceStrictNumericLockOnDomainEdit(baseObj, targetObj) {
  if (!targetObj || typeof targetObj !== 'object') return targetObj;
  if (baseObj && typeof baseObj === 'object') {
    enforceStrictNumericLockFromOrig(baseObj, targetObj);
    if (Array.isArray(baseObj.cells) && Array.isArray(targetObj.cells)) {
      if (baseObj.cells.length > 0 && targetObj.cells.length > baseObj.cells.length) {
        targetObj.cells = targetObj.cells.slice(0, baseObj.cells.length);
      }
      const lim = Math.min(baseObj.cells.length, targetObj.cells.length);
      for (let idx = 0; idx < lim; idx++) {
        const hdrLbl = (Array.isArray(targetObj.headers) && targetObj.headers[idx]) || (Array.isArray(baseObj.headers) && baseObj.headers[idx]) || '';
        if (isDomainCellNumericLocked(hdrLbl, baseObj.cells[idx])) {
          targetObj.cells[idx] = baseObj.cells[idx];
        }
      }
    } else if (Array.isArray(targetObj.cells) && !Array.isArray(baseObj.cells)) {
      delete targetObj.cells;
    }
    return targetObj;
  }
  for (const k of Object.keys(targetObj)) {
    if (WORD_EDITABLE_ID_KEY_RE.test(k) || WORD_LOCK_META_SKIP_RE.test(k)) continue;
    if (typeof targetObj[k] === 'number' || WORD_LOCK_NUMERIC_KEY_RE.test(k) || k.endsWith('_indiff')) {
      delete targetObj[k];
    }
  }
  delete targetObj.cells;
  return targetObj;
}

function canCompletePendingForWordsOnly(perms, canonTable, orig) {
  if (!orig || !perms || !canCreateTableRecord(perms, canonTable)) return false;
  if ((canonTable === 'expenses' || canonTable === 'raw_purchases') && Boolean(orig.price_pending)) return true;
  if (canonTable === 'employments' && Boolean(orig.salary_pending)) return true;
  return false;
}

function canCreateTableRecord(perms, canonTable) {
  if (!perms) return false;
  if (canonTable === 'sites' || canonTable === 'regions') {
    return Boolean(perms.canWriteGeoConfig || canEnterSite(perms));
  }
  if (perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry') return true;
  if (perms.roleKey === 'Supervisor' || perms.roleKey === 'Viewer') return false;
  if (perms.roleKey === 'Sales') return SALES_ALLOWED_TABLES.has(canonTable);
  if (perms.roleKey === 'Custom') {
    const anyEnter = Boolean(perms.enterDispatch || perms.enterAccounting || perms.enterMaster || perms.enterPayrollJv);
    if (!anyEnter) return false;
    if (CUSTOM_DISPATCH_TABLES.has(canonTable)) return Boolean(perms.enterDispatch);
    if (CUSTOM_FLEET_MAINT_TABLES.has(canonTable)) return Boolean(perms.enterDispatch || perms.enterMaster || perms.enterAccounting);
    if (CUSTOM_ACCT_TABLES.has(canonTable)) return Boolean(perms.enterAccounting || perms.enterMaster || perms.enterDispatch);
    if (CUSTOM_MASTER_TABLES.has(canonTable)) return Boolean(perms.enterMaster || perms.enterPayrollJv);
    if (CUSTOM_TREASURY_TABLES.has(canonTable)) return Boolean(perms.enterPayrollJv || perms.enterAccounting);
    if (CUSTOM_JV_TABLES.has(canonTable)) return Boolean(perms.enterPayrollJv);
    return anyEnter;
  }
  if (perms.roleKey === 'Entry' && (canonTable === 'gl_accounts' || CUSTOM_JV_TABLES.has(canonTable))) return false;
  return Boolean(perms.modifyText && (perms.enterDispatch || perms.enterAccounting || perms.enterMaster));
}

const FIN_LOCKED_TEXT_TABLES = new Set([
  'gl_accounts', ...CUSTOM_JV_TABLES, ...CUSTOM_TREASURY_TABLES
]);

function canEditExistingTableRecord(perms, canonTable) {
  if (!perms) return false;
  if (canCreateTableRecord(perms, canonTable)) return true;
  if (perms.roleKey === 'Custom') {
    const anyEnter = Boolean(perms.enterDispatch || perms.enterAccounting || perms.enterMaster || perms.enterPayrollJv);
    if (!anyEnter && perms.modifyText && !perms.modifyData) {
      return !FIN_LOCKED_TEXT_TABLES.has(canonTable);
    }
  }
  return false;
}

export async function handleRecordsPost(request, env, session, body) {
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Database unavailable' }, 503);
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);

  const rawTable = body && body.table;
  const canonTable = CR_KEY_TO_TABLE[rawTable] || rawTable;
  if (canonTable === 'users') {
    return jsonResponse({ ok: false, error: 'Users table cannot be modified via /api/records.' }, 403);
  }
  const perms = getSessionWritePerms(session);
  if (!perms.canEnterAny && !perms.modifyData && !perms.modifyText && !perms.voidData) {
    return jsonResponse({ ok: false, error: 'Role permission: read-only seat cannot modify records.' }, 403);
  }

  if (body && body.op === 'rollback') {
    const shChk = checkRequestShellVer(request);
    if (!shChk.ok) return shChk.response;
    const tokRes = await takeRollbackToken(env.DB, 'records', body.rollbackToken, session);
    if (!tokRes.ok) return jsonResponse({ ok: false, error: tokRes.error }, tokRes.status || 400);
    const entry = tokRes.entry;
    const tbl = String(entry.table || '');
    const rid = String(entry.id || '');
    if (!USER_WRITABLE_TABLES.has(tbl) || !rid) {
      return jsonResponse({ ok: false, error: 'Invalid rollback target table.' }, 400);
    }
    if (body.table) {
      const reqTbl = CR_KEY_TO_TABLE[body.table] || body.table;
      if (reqTbl !== tbl) return jsonResponse({ ok: false, error: 'Rollback table mismatch.' }, 400);
    }
    if (body.id && String(body.id).trim() !== rid) {
      return jsonResponse({ ok: false, error: 'Rollback record id mismatch.' }, 400);
    }
    const curRow = await env.DB.prepare(`SELECT * FROM ${tbl} WHERE id = ?1`).bind(rid).first();
    if (!curRow) {
      if (!entry.existed) return jsonResponse({ ok: true, rolledBack: true, alreadyAbsent: true, table: tbl, id: rid });
      return jsonResponse({ ok: false, error: 'Rollback conflict: record no longer exists.' }, 409);
    }
    const curSig = stableRowSig(hydrateRowJson(curRow));
    if (curSig !== entry.writtenSig) {
      return jsonResponse({ ok: false, error: 'Rollback conflict: record was modified after commit.' }, 409);
    }
    const geoAuditIds = Array.isArray(entry.geoAuditIds) ? entry.geoAuditIds.filter(Boolean) : [];
    const deleteGeoAuditIds = async () => {
      if (!geoAuditIds.length) return;
      const gaStmts = geoAuditIds.map(gid => env.DB.prepare('DELETE FROM geo_audit_log WHERE id = ?1').bind(String(gid)));
      await execBatchedStmts(env.DB, gaStmts);
    };
    if (!entry.existed) {
      await env.DB.prepare(`DELETE FROM ${tbl} WHERE id = ?1`).bind(rid).run();
      await deleteGeoAuditIds();
      return jsonResponse({ ok: true, rolledBack: true, table: tbl, id: rid });
    }
    const rbUp = await upsertTableRecord(env.DB, tbl, entry.prevRow);
    if (!rbUp.ok) return jsonResponse({ ok: false, error: rbUp.error }, rbUp.status || 409);
    await deleteGeoAuditIds();
    return jsonResponse({ ok: true, rolledBack: true, table: tbl, id: rid });
  }

  let record = body && body.record;
  if (!isOwnerOrFullGroupSession(session) && GLOBAL_RATE_TABLES.has(canonTable)) {
    return jsonResponse({ ok: false, error: 'Global FX & VAT rate schedules require full-group or Owner access.' }, 403);
  }
  if (!USER_WRITABLE_TABLES.has(canonTable) || !record || typeof record !== 'object' || !record.id) {
    if (
      USER_WRITABLE_TABLES.has(canonTable) && (
        (canonTable === 'staff_members' && !canSessionAccessHrIds(session, 'read')) || (
          perms.roleKey !== 'Owner' &&
          !canCreateTableRecord(perms, canonTable) &&
          !canEditExistingTableRecord(perms, canonTable) &&
          !(perms.voidData && perms.roleKey === 'Supervisor')
        )
      )
    ) {
      return jsonResponse({ ok: false, error: 'Role permission: seat cannot modify records in this table.' }, 403);
    }
    const shChk = checkRequestShellVer(request);
    if (!shChk.ok) return shChk.response;
    return jsonResponse({ ok: false, error: 'Invalid table or record (id required)' }, 400);
  }
  const gpsValid = validateRecordGpsCoords(record);
  if (gpsValid && canonTable === 'sites') {
    record = normalizeIncomingSiteCoordAliases(record);
  }

  const cols = await getTableColumns(env.DB, canonTable);
  let deferred400 = !gpsValid
    ? { ok: false, error: 'Invalid GPS coordinates.' }
    : (!cols.size ? { ok: false, error: `Unknown schema for table: ${canonTable}` } : null);
  let dupConflict409 = null;
  let exRow = cols.size
    ? await env.DB.prepare(`SELECT * FROM ${canonTable} WHERE id = ?1`).bind(String(record.id).trim()).first()
    : null;
  if (cols.size && UNIVERSAL_UNIQUE_TABLES.has(canonTable) && !record.voided && cols.has('name')) {
    const mainVal = String(record.name || record.item_name || record.driver || record.equipment || '').trim();
    if (canonTable === 'items' && mainVal && !String(record.name || '').trim()) {
      record = Object.assign({}, record, { name: mainVal });
    }
    if (mainVal) {
      let dupRow = null;
      let dupHydratedFull = null;
      if (canonTable === 'expense_subcategories' && cols.has('category')) {
        const catVal = String(record.category || '').trim();
        dupRow = await env.DB.prepare(
          `SELECT id FROM ${canonTable} WHERE id != ?1 AND lower(trim(name)) = lower(trim(?2)) AND lower(trim(COALESCE(category,''))) = lower(trim(?3)) AND COALESCE(voided, 0) = 0 LIMIT 1`
        ).bind(String(record.id).trim(), mainVal, catVal).first();
      } else if (IND_PARTITIONED_UNIV_TABLES.has(canonTable)) {
        const recIndK = recordUnivIndustryKey(record);
        const candRes = await env.DB.prepare(
          `SELECT * FROM ${canonTable} WHERE id != ?1 AND lower(trim(name)) = lower(trim(?2)) AND COALESCE(voided, 0) = 0`
        ).bind(String(record.id).trim(), mainVal).all();
        for (const cand of (candRes.results || [])) {
          const candHyd = hydrateRowJson(cand) || cand;
          if (recordUnivIndustryKey(candHyd) === recIndK) {
            dupRow = { id: String(candHyd.id || cand.id) };
            dupHydratedFull = cand;
            break;
          }
        }
      } else {
        dupRow = await env.DB.prepare(
          `SELECT id FROM ${canonTable} WHERE id != ?1 AND lower(trim(name)) = lower(trim(?2)) AND COALESCE(voided, 0) = 0 LIMIT 1`
        ).bind(String(record.id).trim(), mainVal).first();
      }
      if (dupRow) {
        if (exRow || !record.modified_by) {
          dupConflict409 = {
            ok: false,
            error: `Duplicate ${canonTable} main column '${mainVal}' already exists (id=${dupRow.id}).`
          };
        } else {
          const dupFull = dupHydratedFull || await env.DB.prepare(`SELECT * FROM ${canonTable} WHERE id = ?1`).bind(String(dupRow.id)).first();
          if (dupFull) {
            exRow = dupFull;
            record = Object.assign({}, record, { id: String(dupRow.id) });
          }
        }
      }
    }
  }

  const exHydratedRls = exRow ? hydrateRowJson(exRow) : null;
  const rejectRecGeo403 = async (errMsg, targetType = canonTable === 'regions' ? 'region' : 'site') => {
    const coords = extractEffectivePinCoords(record);
    await recordGeoAuditEvent(env.DB, request, session, {
      action: 'blocked_403',
      outcome: 'blocked_403',
      source: 'records',
      industry: String(record._industry || record.industry || (exHydratedRls && (exHydratedRls._industry || exHydratedRls.industry)) || 'manufacturing'),
      company: String(record.company || (exHydratedRls && exHydratedRls.company) || '').trim(),
      target_type: targetType,
      target_id: String(record.id || (exHydratedRls && exHydratedRls.id) || ''),
      target_label: String(record.name || (exHydratedRls && exHydratedRls.name) || canonTable),
      next_lat: coords ? coords.lat : null,
      next_lng: coords ? coords.lng : null,
      detail: { table: canonTable, error: errMsg }
    });
    return jsonResponse({ ok: false, error: errMsg }, 403);
  };

  if (!isOwnerOrFullGroupSession(session)) {
    if (GLOBAL_RATE_TABLES.has(canonTable)) {
      return jsonResponse({ ok: false, error: 'Global FX & VAT rate schedules require full-group or Owner access.' }, 403);
    }
    const isBuScopedTable = cols.has('company') && !UNIVERSAL_UNIQUE_TABLES.has(canonTable);
    const recCo = String(record.company || '').trim();
    const exCo = exHydratedRls ? String(exHydratedRls.company || exHydratedRls.resort || exHydratedRls.entity || '').trim() : '';
    const touchesGeo = canonTable === 'sites' || canonTable === 'regions' || hasAnyGpsField(record) || hasAnyRegionZoneShape(record);
    if (recCo && !canAccessCompany(session, recCo)) {
      if (touchesGeo) return await rejectRecGeo403('Row-level security: unauthorized entity write.');
      return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity write.' }, 403);
    }
    if (isBuScopedTable && !recCo && !exCo) {
      if (touchesGeo) return await rejectRecGeo403('Row-level security: company is required for entity-scoped writes.');
      return jsonResponse({ ok: false, error: 'Row-level security: company is required for entity-scoped writes.' }, 403);
    }
    if (exHydratedRls) {
      if ((isBuScopedTable && !exCo) || (exCo && !canAccessCompany(session, exCo))) {
        if (touchesGeo) return await rejectRecGeo403('Row-level security: cannot overwrite another entity record.');
        return jsonResponse({ ok: false, error: 'Row-level security: cannot overwrite another entity record.' }, 403);
      }
    }
  } else if (record.company && !canAccessCompany(session, record.company)) {
    return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity write.' }, 403);
  }

  if (canonTable === 'sites' || canonTable === 'regions') {
    const recInd = String(record._industry || record.industry || record.ind || '').trim();
    const exInd = String((exHydratedRls && (exHydratedRls._industry || exHydratedRls.industry || exHydratedRls.ind)) || '').trim();
    const effInd = exInd || recInd || 'Manufacturing';
    if (!canAccessGeoIndustrySession(session, effInd)) {
      return await rejectRecGeo403('Row-level security: unauthorized industry geo write.');
    }
    if (recInd && exInd && canonGeoIndustryKey(recInd) !== canonGeoIndustryKey(exInd) && !canAccessGeoIndustrySession(session, recInd)) {
      return await rejectRecGeo403('Row-level security: unauthorized industry geo write.');
    }
  } else if (canonTable === 'customers' || canonTable === 'suppliers') {
    const effInd = exHydratedRls ? recordUnivIndustryKey(exHydratedRls) : recordUnivIndustryKey(record);
    const recInd = String(record._industry || record.industry || record.ind || '').trim();
    const exInd = String((exHydratedRls && (exHydratedRls._industry || exHydratedRls.industry || exHydratedRls.ind)) || '').trim();
    if (!isOwnerOrFullGroupSession(session)) {
      if (!canAccessGeoIndustrySession(session, effInd)) {
        return jsonResponse({ ok: false, error: 'Row-level security: unauthorized industry counterparty write.' }, 403);
      }
      if (recInd && exInd && canonGeoIndustryKey(recInd) !== canonGeoIndustryKey(exInd) && !canAccessGeoIndustrySession(session, recInd)) {
        return jsonResponse({ ok: false, error: 'Row-level security: unauthorized industry counterparty write.' }, 403);
      }
    }
  }

  if (canonTable === 'staff_members' && !canSessionAccessHrIds(session, 'read')) {
    return jsonResponse({ ok: false, error: 'Role permission: seat cannot modify records in this table.' }, 403);
  }

  let recordToWrite = record;
  if (!exRow) {
    if (!canCreateTableRecord(perms, canonTable)) {
      if (canonTable === 'sites' || canonTable === 'regions') return await rejectRecGeo403('Role permission: seat cannot create records in this table.');
      return jsonResponse({ ok: false, error: 'Role permission: seat cannot create records in this table.' }, 403);
    }
    if ((hasExplicitOfficialOnlyWrite(record) || hasBookScopeMutationOnly(record, null)) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
      return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
    }
    if (!perms.voidData && Boolean(record.voided)) {
      return jsonResponse({ ok: false, error: 'Role permission: seat cannot create voided records.' }, 403);
    }
    if (!perms.canWriteGeoConfig && canonTable !== 'sites' && (hasAnyGpsField(record) || hasExplicitGpsKeyInPayload(record))) {
      return await rejectRecGeo403('Supervisor + Entry or Geo-authorized seat required to pin GPS coordinates on non-site records.', 'site');
    }
    if (!perms.canWriteGeoConfig && canonTable !== 'regions' && hasAnyRegionZoneShape(record)) {
      return await rejectRecGeo403('Supervisor + Entry or Geo-authorized seat required to define region zones on non-region records.', 'region');
    }
    recordToWrite = Object.assign({}, record);
    const createActorEmail = String((session && session.email) || '').trim();
    if (!String(recordToWrite.entered_by || '').trim() && createActorEmail) {
      recordToWrite.entered_by = createActorEmail;
    }
    if (!String(recordToWrite.entered_at || '').trim()) {
      recordToWrite.entered_at = new Date().toISOString();
    }
    sanitizeIncomingTwinKeys(recordToWrite, null, session, perms);
    preserveBookScopeForUntaxedSeat(recordToWrite, null, session);
    keepTicketRateOverridesAsStored(canonTable, null, recordToWrite);
    sanitizeIncomingKeptKeys(recordToWrite, null, session);
    if (Boolean(recordToWrite.voided) && !deferred400) {
      const vrCfg = await loadVoidReasonRuleCfgEdge(env.DB);
      const vrErr = checkMandatoryVoidReasonEdge(canonTable, recordToWrite, session, vrCfg, null);
      if (vrErr) deferred400 = vrErr;
    }
    enforceServerVoidActorFields(recordToWrite, null, session, new Date().toISOString());
  } else {
    const exHydrated = exHydratedRls || hydrateRowJson(exRow);
    if ((hasExplicitOfficialOnlyWrite(record, exHydrated) || hasBookScopeMutationOnly(record, exHydrated)) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
      return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
    }
    const wasVoid = Boolean(exHydrated.voided);
    const nowVoid = Boolean(record.voided);
    const voidNoteChanged = wasVoid && nowVoid && hasVoidReasonChange(exHydrated, record);
    if (!perms.voidData && (wasVoid !== nowVoid || voidNoteChanged)) {
      return jsonResponse({ ok: false, error: 'Role permission: seat cannot void or unvoid records.' }, 403);
    }
    if (
      wasVoid
      && !nowVoid
      && (!session || !session.build_ticket)
      && /^(system-topup|sharepoint top-up)/i.test(String(exHydrated.voided_by || '').trim())
    ) {
      return jsonResponse({ ok: false, error: 'Synced workbook rows cannot be restored directly.' }, 403);
    }
    const isSparsePureVoid = Boolean(
      (wasVoid !== nowVoid || voidNoteChanged)
      && !hasExplicitGpsKeyInPayload(record)
      && !hasExplicitRegionZoneKeyInPayload(record)
      && !hasSiteSurfaceMutation(canonTable, exHydrated, record)
      && !hasNonVoidFieldChange(exHydrated, record)
    );
    recordToWrite = Object.assign({}, exHydrated, record);
    if (voidNoteChanged) {
      applyExplicitVoidReason(recordToWrite, record);
    }
    if (isSparsePureVoid) {
      if (!nowVoid) {
        stripVoidFields(recordToWrite);
      }
      restoreGpsFieldsFromBase(recordToWrite, exHydrated);
      restoreRegionZoneFieldsFromBase(recordToWrite, exHydrated);
      restoreSiteSurfaceFromBase(recordToWrite, exHydrated);
    }
    const gpsChanged = hasGpsFieldMutation(exHydrated, recordToWrite);
    const regionZoneChanged = hasRegionZoneMutation(exHydrated, recordToWrite);
    const surfaceChanged = hasSiteSurfaceMutation(canonTable, exHydrated, recordToWrite);
    const missingPinFill = isInitialMissingSitePinFill(canonTable, exHydrated, recordToWrite, perms);
    const allowUnpinnedPinAdd = !missingPinFill && isInitialUnpinnedSitePinAddition(canonTable, exHydrated, recordToWrite, perms);
    const canEditTbl = canEditExistingTableRecord(perms, canonTable);
    const allowVoidTbl = perms.roleKey === 'Supervisor' || canCreateTableRecord(perms, canonTable);
    const allowVoidOnly = Boolean(
      perms.voidData && allowVoidTbl && (wasVoid !== nowVoid || voidNoteChanged)
      && !gpsChanged && !regionZoneChanged && !surfaceChanged
      && !hasNonVoidFieldChange(exHydrated, recordToWrite)
    );
    if (missingPinFill) {
      recordToWrite = applyInitialMissingSitePinFill(exHydrated, recordToWrite, session && session.email);
    } else if (allowUnpinnedPinAdd) {
      if (!perms.canWriteGeoConfig && regionZoneChanged) {
        return await rejectRecGeo403('Supervisor + Entry or Geo-authorized seat required to modify region zone shapes.', 'region');
      }
      if (!perms.canWriteGeoConfig && surfaceChanged) {
        return await rejectRecGeo403('Supervisor + Entry or Geo-authorized seat required to modify haul road surface.', 'site');
      }
      applyCanonSiteLatLngAliases(recordToWrite);
      if (perms.modifyText && !perms.modifyData) {
        const pinLat = recordToWrite.latitude;
        const pinLng = recordToWrite.longitude;
        enforceStrictNumericLockFromOrig(exHydrated, recordToWrite);
        if (pinLat !== undefined) recordToWrite.latitude = pinLat;
        if (pinLng !== undefined) recordToWrite.longitude = pinLng;
        applyCanonSiteLatLngAliases(recordToWrite);
      }
      recordToWrite._pinCleared = false;
      delete recordToWrite.pin_cleared;
      delete recordToWrite.pinCleared;
    } else {
      if (!perms.canWriteGeoConfig && gpsChanged) {
        return await rejectRecGeo403('Supervisor + Entry or Geo-authorized seat required to modify location coordinates.', 'site');
      }
      if (!perms.canWriteGeoConfig && regionZoneChanged) {
        return await rejectRecGeo403('Supervisor + Entry or Geo-authorized seat required to modify region zone shapes.', 'region');
      }
      if (!perms.canWriteGeoConfig && surfaceChanged) {
        return await rejectRecGeo403('Supervisor + Entry or Geo-authorized seat required to modify haul road surface.', 'site');
      }
      if ((!canEditTbl || (!perms.modifyText && !perms.modifyData)) && !allowVoidOnly) {
        const denyMsg = !canEditTbl
          ? 'Role permission: seat cannot modify records in this table.'
          : 'Role permission: read-only seat cannot modify existing records.';
        if (canonTable === 'sites' || canonTable === 'regions') {
          return await rejectRecGeo403(denyMsg);
        }
        return jsonResponse({ ok: false, error: denyMsg }, 403);
      }
      if (allowVoidOnly && (!canEditTbl || (!perms.modifyText && !perms.modifyData))) {
        if (voidNoteChanged) {
          recordToWrite = Object.assign({}, exHydrated);
          applyExplicitVoidReason(recordToWrite, record);
        }
      } else if (perms.modifyText && !perms.modifyData && !allowVoidOnly && !canCompletePendingForWordsOnly(perms, canonTable, exHydrated)) {
        enforceStrictNumericLockFromOrig(exHydrated, recordToWrite);
      }
    }
    if (!isSparsePureVoid && !(perms.modifyText && !perms.modifyData) && (canonTable === 'customer_receipts' || canonTable === 'supplier_payments' || canonTable === 'receipts' || canonTable === 'settlements') && Object.prototype.hasOwnProperty.call(record, 'amount')) {
      for (const lk of ['usd_amount', 'lbp_amount', 'diff']) {
        if (!Object.prototype.hasOwnProperty.call(record, lk)) delete recordToWrite[lk];
      }
    }
    if (
      canonTable === 'attendance'
      && !nowVoid
      && !isSparsePureVoid
      && !allowVoidOnly
      && !(perms.modifyText && !perms.modifyData)
      && ('staff' in record || 'date' in record || 'type' in record || 'status' in record)
    ) {
      for (const ak of ATT_SYNC_ABSENT_PRUNE_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(record, ak)) delete recordToWrite[ak];
      }
    }
    sanitizeIncomingTwinKeys(recordToWrite, exHydrated, session, perms);
    preserveBookScopeForUntaxedSeat(recordToWrite, exHydrated, session);
    keepTicketRateOverridesAsStored(canonTable, exHydrated, recordToWrite);
    sanitizeIncomingKeptKeys(recordToWrite, exHydrated, session);
    if (!wasVoid && nowVoid && !deferred400) {
      const vrCfg = await loadVoidReasonRuleCfgEdge(env.DB);
      const vrErr = checkMandatoryVoidReasonEdge(canonTable, recordToWrite, session, vrCfg, exHydrated);
      if (vrErr) deferred400 = vrErr;
    }
    enforceServerVoidActorFields(recordToWrite, exHydrated, session, new Date().toISOString(), { allowDoorTablet: canonTable === 'attendance' });
  }

  const shChk = checkRequestShellVer(request);
  if (!shChk.ok) return shChk.response;
  if (deferred400) return jsonResponse(deferred400, 400);
  if (dupConflict409) return jsonResponse(dupConflict409, 409);

  if (exRow && (canonTable === 'attendance' || canonTable === 'work_shifts')) {
    const exHydCheck = exHydratedRls || hydrateRowJson(exRow);
    const normRecTs = v => {
      const s = String(v || '').trim();
      return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
    };
    const maxRecTs = obj => {
      let best = '';
      for (const tk of ['modified_at', 'updated_at', 'updatedAt', 'price_entered_at', 'salary_entered_at', 'restored_at']) {
        const cand = String((obj && obj[tk]) || '').trim();
        if (cand && (!best || tsCmp(normRecTs(cand), normRecTs(best)) > 0)) best = cand;
      }
      return best;
    };
    if (exHydCheck && !exHydCheck.voided && !record.voided) {
      const lastRecEdTs = obj => {
        const eds = obj && Array.isArray(obj._pre_void_edits) ? obj._pre_void_edits : null;
        return (eds && eds.length) ? String((eds[eds.length - 1] && eds[eds.length - 1].at) || '') : '';
      };
      const exTs = maxRecTs(exHydCheck);
      const incTs = maxRecTs(record);
      const exEdCnt = Array.isArray(exHydCheck._pre_void_edits) ? exHydCheck._pre_void_edits.length : 0;
      const exEditTs = lastRecEdTs(exHydCheck);
      const incEditTs = lastRecEdTs(record);
      const staleByModTs = Boolean(exTs && (!incTs || tsCmp(normRecTs(incTs), normRecTs(exTs)) < 0));
      const staleByEqualModEd = Boolean(
        exTs && incTs && tsCmp(normRecTs(incTs), normRecTs(exTs)) === 0
        && exEdCnt > 0 && exEditTs
        && (!incEditTs || tsCmp(normRecTs(incEditTs), normRecTs(exEditTs)) < 0)
      );
      if (staleByModTs || staleByEqualModEd) {
        return jsonResponse({ ok: true, edge: true, table: canonTable, id: String(recordToWrite.id || record.id || ''), staleIgnored: true });
      }
    } else if (exHydCheck && exHydCheck.voided && !record.voided && !record._reopenedExplicitly) {
      const exVoidRefTs = String(exHydCheck.voided_at || exHydCheck.voidedAt || maxRecTs(exHydCheck) || '').trim();
      const incRestTs = String(record.restored_at || record.restoredAt || '').trim();
      const incTs = maxRecTs(record);
      if (
        exVoidRefTs
        && (!incRestTs || tsCmp(normRecTs(incRestTs), normRecTs(exVoidRefTs)) < 0)
        && (!incTs || tsCmp(normRecTs(incTs), normRecTs(exVoidRefTs)) < 0)
      ) {
        return jsonResponse({ ok: true, edge: true, table: canonTable, id: String(recordToWrite.id || record.id || ''), staleIgnored: true });
      }
    }
  }

  const prevRowForRb = exHydratedRls ? hydrateRowJson(exRow) : null;
  if (prevRowForRb && canonTable === 'sites') {
    if (!('latitude' in prevRowForRb)) prevRowForRb.latitude = null;
    if (!('longitude' in prevRowForRb)) prevRowForRb.longitude = null;
  } else if (prevRowForRb && canonTable === 'regions') {
    for (const rk of ['center_lat', 'center_lng', 'radius_km', 'zone_geojson', 'distance_km', 'shape_type', 'zone_type']) {
      if (!(rk in prevRowForRb)) prevRowForRb[rk] = null;
    }
  }
  if (canonTable === 'sites' && (!exRow || perms.canWriteGeoConfig)) {
    stripSiteAliasCoordKeys(recordToWrite);
  }
  if (canonTable === 'attendance') {
    for (const atk of ATT_RENDER_TRANSIENT_KEYS) {
      delete recordToWrite[atk];
    }
  }
  if (canonTable === 'employments' || canonTable === 'freelance_entries' || canonTable === 'staff_members') {
    const sameNameConflict = await checkSameNameRecordConflict(env.DB, canonTable, recordToWrite);
    if (sameNameConflict) return jsonResponse(sameNameConflict, 409);
  }
  const mofConflict = await checkMofRecordConflict(env.DB, canonTable, recordToWrite, {
    incomingPatch: record,
    origOverride: exHydratedRls
  });
  if (mofConflict) return jsonResponse(mofConflict, 409);
  const res = await upsertTableRecord(env.DB, canonTable, recordToWrite);
  if (!res.ok) return jsonResponse({ ok: false, error: res.error }, res.status || 400);
  const geoAuditIds = [];
  try {
    const geoAuditEv = detectRecordGeoAuditEvent(canonTable, exHydratedRls, recordToWrite, 'records');
    if (geoAuditEv) {
      const gaid = await recordGeoAuditEvent(env.DB, request, session, geoAuditEv);
      if (typeof gaid === 'string' && gaid) geoAuditIds.push(gaid);
    }
  } catch (_) {}
  let rollbackToken = '';
  try {
    const afterRow = await env.DB.prepare(`SELECT * FROM ${canonTable} WHERE id = ?1`).bind(String(res.id)).first();
    const writtenSig = afterRow ? stableRowSig(hydrateRowJson(afterRow)) : '';
    const actorKey = getSessionActorKey(session);
    if (writtenSig && actorKey) {
      rollbackToken = await storeRollbackToken(env.DB, {
        kind: 'records',
        actor: actorKey,
        table: canonTable,
        id: String(res.id),
        existed: Boolean(exRow),
        prevRow: prevRowForRb,
        writtenSig,
        geoAuditIds
      });
    }
  } catch (_) {}
  return jsonResponse({
    ok: true,
    edge: true,
    table: res.table,
    id: res.id,
    ...(rollbackToken ? { rollbackToken } : {}),
    ...(recordToWrite.voided ? {
      voided_by: recordToWrite.voided_by || '',
      voided_by_email: recordToWrite.voided_by_email || '',
      voided_at: recordToWrite.voided_at || ''
    } : {})
  });
}

export async function handleSentinelReviews(request, env, session, body) {
  if (!env || !env.DB) return jsonResponse({ ok: true, reviews: {} });
  if (!session) {
    if (isDemoHeader(request) && request.method === 'GET') return jsonResponse({ ok: true, demo: true, reviews: {} });
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  const restrictRls = !isOwnerOrFullGroupSession(session);
  if (request.method === 'GET') {
    const res = await env.DB.prepare('SELECT * FROM sentinel_reviews').all();
    const reviews = {};
    for (const r of (res.results || [])) {
      if (!r || !r.id) continue;
      if (restrictRls && (!r.company || !canAccessSentinelScope(session, r.company))) continue;
      reviews[r.id] = Object.assign({}, r, { active: Boolean(r.active) });
    }
    return jsonResponse({ ok: true, reviews });
  }
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!canReviewSentinelsSession(session)) {
    return jsonResponse({ ok: false, error: 'Only Owner or Supervisor seats may sign off sentinel rules.' }, 403);
  }
  const incomingMap = {};
  if (body && body.review && body.review.id) {
    incomingMap[String(body.review.id)] = body.review;
  } else if (body && body.reviews && typeof body.reviews === 'object') {
    for (const [rk, rv] of Object.entries(body.reviews)) {
      if (rv && typeof rv === 'object') incomingMap[String(rv.id || rk)] = rv;
    }
  }
  let saved = 0;
  for (const [rid, rv] of Object.entries(incomingMap)) {
    const rvCo = normalizeSentinelScopeCompany(rv.company || '');
    const idScope = String(rid).includes('|') ? normalizeSentinelScopeCompany(String(rid).split('|')[0]) : '';
    if (restrictRls && (!rvCo || !idScope || idScope !== rvCo || !canAccessSentinelScope(session, rvCo))) continue;
    const inTs = String(rv.updated_at || rv.checked_at || '');
    const ex = await env.DB.prepare('SELECT updated_at, company FROM sentinel_reviews WHERE id = ?1').bind(rid).first();
    if (ex && restrictRls && ex.company && !canAccessSentinelScope(session, ex.company)) continue;
    if (ex && String(ex.updated_at || '') > inTs) continue;
    await env.DB.prepare(
      `INSERT OR REPLACE INTO sentinel_reviews
       (id, rule_id, company, baseline_metric, baseline_secondary, baseline_badge, active, checked_by, checked_by_email, checked_at, updated_at, note)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)`
    ).bind(
      rid,
      String(rv.rule_id || ''),
      rvCo,
      Number(rv.baseline_metric || 0),
      Number(rv.baseline_secondary || 0),
      String(rv.baseline_badge || ''),
      rv.active === false ? 0 : 1,
      String(rv.checked_by || ''),
      String(rv.checked_by_email || ''),
      String(rv.checked_at || ''),
      inTs,
      String(rv.note || '')
    ).run();
    saved++;
  }
  return jsonResponse({ ok: true, saved });
}

function scopeAlertRulesForSession(arObj, session) {
  const base = (arObj && typeof arObj === 'object') ? arObj : { overrides: {}, custom: [] };
  const overrides = (base.overrides && typeof base.overrides === 'object') ? Object.assign({}, base.overrides) : {};
  const customArr = Array.isArray(base.custom) ? base.custom : [];
  if (session && isOwnerOrFullGroupSession(session)) {
    return { overrides, custom: customArr.filter(c => c && !c.deleted) };
  }
  const scopedCustom = customArr.filter(c => {
    if (!c || typeof c !== 'object' || c.deleted) return false;
    const co = String(c.company || '').trim();
    if (!co || /^all(\s+(bus|companies))?$/i.test(co)) return true;
    return Boolean(session && canAccessCompany(session, co));
  });
  return { overrides, custom: scopedCustom };
}

function scopeWorkSchedulesForSession(wsObj, session) {
  if (!wsObj || typeof wsObj !== 'object') return wsObj;
  if (session && isOwnerOrFullGroupSession(session)) return wsObj;
  const shifts = Array.isArray(wsObj.shiftTypes) ? wsObj.shiftTypes : [];
  const pGroups = Array.isArray(wsObj.policyGroups) ? wsObj.policyGroups : [];
  const coDefs = (wsObj.companyPolicyDefaults && typeof wsObj.companyPolicyDefaults === 'object') ? wsObj.companyPolicyDefaults : {};
  const sRules = (wsObj.staffRules && typeof wsObj.staffRules === 'object') ? wsObj.staffRules : {};
  const scopedDefs = {};
  for (const [ck, cv] of Object.entries(coDefs)) {
    if (session && canAccessCompany(session, ck)) scopedDefs[ck] = cv;
  }
  const scopedRules = {};
  for (const [rk, rv] of Object.entries(sRules)) {
    if (!rv || typeof rv !== 'object') continue;
    const co = String(rv.company || '').trim();
    if (co && session && canAccessCompany(session, co)) scopedRules[rk] = rv;
  }
  const scopedShifts = shifts.filter(s => {
    if (!s || typeof s !== 'object') return false;
    const co = String(s.company || '').trim();
    if (!co || /^all(\s+(bus|companies))?$/i.test(co)) return true;
    return Boolean(session && canAccessCompany(session, co));
  });
  return {
    shiftTypes: scopedShifts,
    policyGroups: pGroups,
    companyPolicyDefaults: scopedDefs,
    staffRules: scopedRules
  };
}

const GEO_IND_COMPANIES = Object.freeze({
  'manufacturing': ['WTC', 'BBConstruction', 'Lions Transport'],
  'holding': ['Bdeir Holding'],
  'holding & treasury': ['Bdeir Holding'],
  'holding & group treasury': ['Bdeir Holding'],
  'hospitality': ['Blanca', 'La Una', 'Palms', 'Voile', 'Platinum'],
  'hospitality & resorts': ['Blanca', 'La Una', 'Palms', 'Voile', 'Platinum'],
  'trading': ['Korri Auto', 'Shacman'],
  'automotive & trading': ['Korri Auto', 'Shacman'],
  'automotive & heavy trading': ['Korri Auto', 'Shacman'],
  'real estate': ['Properties', '4235 Company S.A.L'],
  'realestate': ['Properties', '4235 Company S.A.L'],
  'real estate & property': ['Properties', '4235 Company S.A.L'],
  'insurance': ['Insurance Company'],
  'insurance & brokerage': ['Insurance Company']
});

const GEO_RL_BUCKETS = ['companyHubs', 'regions', 'sites', 'pairKmOverrides', 'verifiedRoutes'];
const GEO_MFG_HUB_COMPANIES = new Set(
  (GEO_IND_COMPANIES.manufacturing || []).map(c => canonicalizeCompanyName(c).toLowerCase())
);

function normGeoKeyToken(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normGeoSiteCat(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'customer' || s === 'delivery' || s === 'sales') return 'customer';
  if (s === 'supplier' || s === 'quarry' || s === 'raw') return 'supplier';
  return '';
}

function describeGeoSiteEntry(key, val) {
  const obj = (val && typeof val === 'object') ? val : {};
  const valCo = String(obj.company || obj.resort || obj.entity || '').trim();
  const infInd = valCo ? inferEntityIndustry(valCo) : '';
  const split = splitGeoBucketKey(key, obj, infInd || 'Manufacturing');
  let cat = '';
  let companyNorm = valCo ? canonicalizeCompanyName(valCo).toLowerCase() : '';
  const tokens = new Set();
  const pushTok = (raw) => {
    const t = normGeoKeyToken(raw);
    if (t) tokens.add(t);
  };
  const extractCat = (s) => {
    let cur = String(s || '').trim();
    const mPre = cur.match(/^(customer|supplier):/i);
    if (mPre) {
      if (!cat) cat = mPre[1].toLowerCase();
      cur = cur.slice(mPre[0].length).trim();
    }
    const mSuf = cur.match(/\|(customer|supplier)$/i);
    if (mSuf) {
      if (!cat) cat = mSuf[1].toLowerCase();
      cur = cur.slice(0, cur.length - mSuf[0].length).trim();
    }
    return cur;
  };
  const noCat = extractCat(split.bodyStr);
  pushTok(noCat);
  const cIdx = noCat.indexOf(':');
  if (cIdx > 0) {
    const head = noCat.slice(0, cIdx).trim();
    const tail = extractCat(noCat.slice(cIdx + 1));
    if (tail && isKnownCanonicalCompany(head)) {
      if (!companyNorm) companyNorm = canonicalizeCompanyName(head).toLowerCase();
      pushTok(tail);
    }
  }
  if (!cat && obj.site_category && !obj._seedCatAuto) {
    cat = normGeoSiteCat(obj.site_category);
  }
  if (obj.name) pushTok(obj.name);
  if (obj.id) pushTok(obj.id);
  return { indKey: split.indKey, cat, companyNorm, tokens };
}

function findMatchingPrevSiteEntries(prevSites, incKey, incVal, dbHits = []) {
  if (!prevSites || typeof prevSites !== 'object') return [];
  const entries = Object.entries(prevSites);
  if (!entries.length) return [];
  const incDesc = describeGeoSiteEntry(incKey, incVal);
  const dbCats = new Set((dbHits || []).map(h => h && h.siteCategory).filter(Boolean));
  const hasIncCatTwin = Boolean(incDesc.cat && dbCats.has(incDesc.cat));
  const matches = [];
  for (const [pk, pv] of entries) {
    if (pv == null) continue;
    if (pk === incKey) {
      matches.push([pk, pv]);
      continue;
    }
    const pDesc = describeGeoSiteEntry(pk, pv);
    if (pDesc.indKey !== incDesc.indKey) continue;
    let tokMatch = false;
    for (const t of pDesc.tokens) {
      if (incDesc.tokens.has(t)) { tokMatch = true; break; }
    }
    if (!tokMatch) continue;
    if (pDesc.companyNorm && incDesc.companyNorm && pDesc.companyNorm !== incDesc.companyNorm) continue;
    if (pDesc.cat && incDesc.cat && pDesc.cat !== incDesc.cat && hasIncCatTwin) continue;
    matches.push([pk, pv]);
  }
  return matches;
}

function describeGeoRegionEntry(key, val) {
  const obj = (val && typeof val === 'object') ? val : {};
  const valCo = String(obj.company || obj.resort || obj.entity || '').trim();
  const infInd = valCo ? inferEntityIndustry(valCo) : '';
  const split = splitGeoBucketKey(key, obj, infInd || 'Manufacturing');
  const body = String(split.bodyStr || '').trim();
  const tokens = new Set();
  for (const cand of [body, obj.name, obj.id]) {
    const t = normGeoKeyToken(cand);
    if (t) tokens.add(t);
  }
  const cIdx = body.indexOf(':');
  if (cIdx > 0) {
    const head = body.slice(0, cIdx).trim();
    const tail = body.slice(cIdx + 1).trim();
    if (tail && isKnownCanonicalCompany(head)) {
      const t = normGeoKeyToken(tail);
      if (t) tokens.add(t);
    }
  }
  return { indKey: split.indKey, tokens };
}

function findMatchingPrevRegionEntries(prevRegions, incKey, incVal) {
  if (!prevRegions || typeof prevRegions !== 'object') return [];
  const entries = Object.entries(prevRegions);
  if (!entries.length) return [];
  const incDesc = describeGeoRegionEntry(incKey, incVal);
  const matches = [];
  for (const [pk, pv] of entries) {
    if (pv == null) continue;
    if (pk === incKey) {
      matches.push([pk, pv]);
      continue;
    }
    const pDesc = describeGeoRegionEntry(pk, pv);
    if (pDesc.indKey !== incDesc.indKey) continue;
    let tokMatch = false;
    for (const t of pDesc.tokens) {
      if (incDesc.tokens.has(t)) { tokMatch = true; break; }
    }
    if (tokMatch) matches.push([pk, pv]);
  }
  return matches;
}

function stripGeoSiteCategorySuffix(bodyStr) {
  return String(bodyStr || '').trim()
    .replace(/^(?:customer|supplier):/i, '')
    .replace(/\|(?:customer|supplier)$/i, '')
    .trim();
}

function splitGeoBucketKey(key, val, fallbackInd = 'Manufacturing') {
  const kStr = String(key || '').trim();
  const parts = kStr.split('::');
  const valInd = (val && typeof val === 'object' && (val._industry || val.industry || val.ind))
    ? String(val._industry || val.industry || val.ind).trim()
    : '';
  const rawInd = parts.length > 1 ? parts[0] : (valInd || fallbackInd || 'Manufacturing');
  const indKey = canonGeoIndustryKey(rawInd).toLowerCase();
  const bodyStr = parts.length > 1 ? parts.slice(1).join('::') : kStr;
  return { kStr, parts, hasIndPrefix: parts.length > 1, valInd, indKey, bodyStr };
}

const ENTITY_TO_GEO_IND = {
  wtc: 'Manufacturing',
  bbconstruction: 'Manufacturing',
  'lions transport': 'Manufacturing',
  'bdeir holding': 'Holding & Treasury',
  blanca: 'Hospitality & Resorts',
  'la una': 'Hospitality & Resorts',
  palms: 'Hospitality & Resorts',
  voile: 'Hospitality & Resorts',
  platinum: 'Hospitality & Resorts',
  'korri auto': 'Automotive & Heavy Trading',
  shacman: 'Automotive & Heavy Trading',
  properties: 'Real Estate & Property',
  '4235 company s.a.l': 'Real Estate & Property',
  'insurance company': 'Insurance & Brokerage'
};

function inferEntityIndustry(coRaw) {
  const ck = canonEntityKey(coRaw);
  return ENTITY_TO_GEO_IND[ck] || '';
}

function recordUnivIndustryKey(row) {
  if (!row || typeof row !== 'object') return canonGeoIndustryKey('Manufacturing').toLowerCase() || 'manufacturing';
  let indRaw = String(row._industry || row.industry || row.ind || '').trim();
  if (!indRaw) {
    const co = String(row.company || row.resort || row.entity || '').trim();
    const normCo = co.toLowerCase().replace(/\s+/g, ' ');
    if (normCo && normCo !== 'all' && normCo !== 'all bus' && normCo !== 'all companies' && normCo !== 'shared') {
      indRaw = inferEntityIndustry(co);
    }
  }
  return canonGeoIndustryKey(indRaw || 'Manufacturing').toLowerCase() || 'manufacturing';
}

function normMofTaxIdEdge(rawM) {
  let s = String(rawM == null ? '' : rawM).trim().toUpperCase();
  if (!s) return '';
  s = s.replace(/^(?:VAT|MOF|TVA|TAX)\s*(?:REG(?:ISTRATION)?\s*)?(?:NO\.?|#|NUMBER)?\s*[:\-]?\s*/i, '').trim();
  s = s.replace(/[\u2013\u2014\s]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s || s === '-' || s === '0' || /^(?:N\/?A|NONE|PENDING|TBD|UNKNOWN)$/i.test(s)) return '';
  return s;
}

function reconcileMofFieldsEdge(target, incoming = null) {
  if (!target || typeof target !== 'object') return;
  if (incoming && typeof incoming === 'object'
    && (Object.prototype.hasOwnProperty.call(incoming, 'mof_no') || Object.prototype.hasOwnProperty.call(incoming, 'financial_no'))) {
    const hasM = Object.prototype.hasOwnProperty.call(incoming, 'mof_no');
    const hasF = Object.prototype.hasOwnProperty.call(incoming, 'financial_no');
    const rawM = incoming.mof_no == null ? '' : String(incoming.mof_no).trim();
    const rawF = incoming.financial_no == null ? '' : String(incoming.financial_no).trim();
    const eff = (hasM && hasF) ? (rawM || rawF) : (hasM ? rawM : rawF);
    target.mof_no = eff;
    target.financial_no = eff;
  } else if (Object.prototype.hasOwnProperty.call(target, 'mof_no') || Object.prototype.hasOwnProperty.call(target, 'financial_no')) {
    const rawM = target.mof_no == null ? '' : String(target.mof_no).trim();
    const rawF = target.financial_no == null ? '' : String(target.financial_no).trim();
    const eff = (isMofFlagTrueEdge(target._mofCleared) && !rawM) ? '' : (rawM || rawF);
    target.mof_no = eff;
    target.financial_no = eff;
  }
}

function isMofFlagTrueEdge(val) {
  return Boolean(val === true || val === 1 || val === '1' || String(val || '').toLowerCase() === 'true');
}

async function checkMofRecordConflict(db, canonTable, recordToWrite, opts = {}) {
  if ((canonTable !== 'customers' && canonTable !== 'suppliers') || !recordToWrite || typeof recordToWrite !== 'object') {
    return null;
  }
  reconcileMofFieldsEdge(recordToWrite, opts.incomingPatch || null);
  if (isMofFlagTrueEdge(recordToWrite.voided)) return null;
  const candMof = normMofTaxIdEdge(recordToWrite.mof_no || recordToWrite.financial_no);
  const sharedMofOk = isMofFlagTrueEdge(recordToWrite.shared_mof_ok);
  if (!candMof || sharedMofOk) return null;
  const orig = opts.origOverride || null;
  const prevMof = orig ? normMofTaxIdEdge(orig.mof_no || orig.financial_no) : '';
  const prevVoided = Boolean(orig && isMofFlagTrueEdge(orig.voided));
  const prevSharedOk = Boolean(orig && isMofFlagTrueEdge(orig.shared_mof_ok));
  if (orig && candMof === prevMof && !prevVoided && !prevSharedOk) return null;

  const recId = String(recordToWrite.id || '').trim();
  const recIndMof = recordUnivIndustryKey(recordToWrite);
  let candidates = null;
  if (opts.overlayMap instanceof Map) {
    candidates = Array.from(opts.overlayMap.values());
  } else {
    const mofRes = await db.prepare(
      `SELECT * FROM ${canonTable} WHERE id != ?1 AND COALESCE(voided, 0) = 0`
    ).bind(recId).all();
    candidates = (mofRes.results || []).map(mr => hydrateRowJson(mr) || mr);
  }
  for (const mHyd of candidates) {
    if (!mHyd || typeof mHyd !== 'object') continue;
    const mid = String(mHyd.id || '').trim();
    if (recId && mid === recId) continue;
    if (isMofFlagTrueEdge(mHyd.voided)) continue;
    if (recordUnivIndustryKey(mHyd) !== recIndMof) continue;
    if (normMofTaxIdEdge(mHyd.mof_no || mHyd.financial_no) === candMof) {
      const holderLbl = String(mHyd.official_name || mHyd.name || mid || '').trim();
      return {
        ok: false,
        code: 'duplicate_mof_no',
        table: canonTable,
        id: recId,
        error: `MoF Tax Number '${candMof}' is already registered to '${holderLbl}' in this vertical.`
      };
    }
  }
  return null;
}

async function checkMofSyncPatchConflict(db, nextDoc, prevDoc) {
  const nextCr = (nextDoc && typeof nextDoc === 'object' && nextDoc.customRecords && typeof nextDoc.customRecords === 'object') ? nextDoc.customRecords : {};
  const prevCr = (prevDoc && typeof prevDoc === 'object' && prevDoc.customRecords && typeof prevDoc.customRecords === 'object') ? prevDoc.customRecords : {};
  for (const tbl of ['customers', 'suppliers']) {
    const nArr = Array.isArray(nextCr[tbl]) ? nextCr[tbl] : [];
    if (!nArr.length) continue;
    const pArr = Array.isArray(prevCr[tbl]) ? prevCr[tbl] : [];
    const preMap = new Map();
    const dbRes = await db.prepare(`SELECT * FROM ${tbl}`).all().catch(() => ({ results: [] }));
    for (const r of (dbRes.results || [])) {
      const hyd = hydrateRowJson(r) || r;
      const rid = String((hyd && hyd.id) || '').trim();
      if (rid) preMap.set(rid, hyd);
    }
    for (const pr of pArr) {
      if (pr && typeof pr === 'object' && pr.id) preMap.set(String(pr.id).trim(), pr);
    }
    let needsScan = false;
    for (const rec of nArr) {
      if (!rec || typeof rec !== 'object' || !rec.id || isMofFlagTrueEdge(rec.voided)) continue;
      reconcileMofFieldsEdge(rec);
      const rid = String(rec.id).trim();
      const orig = preMap.get(rid) || null;
      const candMof = normMofTaxIdEdge(rec.mof_no || rec.financial_no);
      if (!candMof || isMofFlagTrueEdge(rec.shared_mof_ok)) continue;
      const prevMof = orig ? normMofTaxIdEdge(orig.mof_no || orig.financial_no) : '';
      if (!orig || candMof !== prevMof || isMofFlagTrueEdge(orig.voided) || isMofFlagTrueEdge(orig.shared_mof_ok)) {
        needsScan = true;
        break;
      }
    }
    if (!needsScan) continue;
    const overlay = new Map(preMap);
    for (const nr of nArr) {
      if (nr && typeof nr === 'object' && nr.id) {
        const nrid = String(nr.id).trim();
        if (preMap.has(nrid)) {
          reconcileMofFieldsEdge(nr);
          overlay.set(nrid, nr);
        }
      }
    }
    for (const rec of nArr) {
      if (!rec || typeof rec !== 'object' || !rec.id || isMofFlagTrueEdge(rec.voided)) continue;
      const rid = String(rec.id).trim();
      const conflict = await checkMofRecordConflict(db, tbl, rec, {
        origOverride: preMap.get(rid) || null,
        overlayMap: overlay
      });
      if (conflict) return conflict;
      overlay.set(rid, rec);
    }
  }
  return null;
}

function inferDomainIndustry(obj, keyHint = '') {
  if (obj && typeof obj === 'object') {
    const rawInd = String(obj._industry || obj.industry || obj.ind || '').trim();
    if (rawInd) {
      const ci = canonGeoIndustryKey(rawInd);
      if (ci) return ci;
    }
    const rawCo = String(obj.company || obj.fromCo || obj.resort || obj.entity || '').trim();
    const normCo = rawCo.toLowerCase().replace(/\s+/g, ' ');
    if (rawCo && !['all', 'all bus', 'all companies', 'shared'].includes(normCo)) {
      const byCo = inferEntityIndustry(rawCo);
      if (byCo) return byCo;
    }
  }
  const hint = String(keyHint || '').trim();
  if (hint.includes('::')) {
    const parts = hint.split('::');
    const head = parts[0].trim();
    const effHead = (head.toLowerCase() === 'wf' && parts.length > 1) ? String(parts[1] || '').trim() : head;
    if (effHead) {
      const hl = effHead.toLowerCase();
      if (hl.startsWith('hsp') || hl === 'resort' || hl === 'resorts') return 'Hospitality & Resorts';
      if (hl.startsWith('hld') || hl === 'holding') return 'Holding & Treasury';
      if (hl.startsWith('trd') || hl === 'trading') return 'Automotive & Heavy Trading';
      if (hl.startsWith('res') || hl.startsWith('re_') || hl === 'realestate' || hl === 'real_estate' || hl === 'prop' || hl === 'properties') return 'Real Estate & Property';
      if (hl.startsWith('ins') || hl === 'insurance') return 'Insurance & Brokerage';
      if (hl.startsWith('mfg') || hl === 'manufacturing') return 'Manufacturing';
      const byHead = canonGeoIndustryKey(effHead);
      if (byHead) return byHead;
    }
  }
  if (hint) {
    const hl = hint.toLowerCase();
    if (/resort|hospitality|blanca|la.?una|palms|voile|platinum|\bhsp\b/.test(hl)) return 'Hospitality & Resorts';
    if (/holding|treasury|\bhld\b/.test(hl)) return 'Holding & Treasury';
    if (/trading|auto|korri|shacman|\btrd\b/.test(hl)) return 'Automotive & Heavy Trading';
    if (/real.?estate|property|properties|4235|\bres\b/.test(hl)) return 'Real Estate & Property';
    if (/insur|broker|\bins\b/.test(hl)) return 'Insurance & Brokerage';
  }
  return '';
}

function canAccessUniversalGeoRow(session, canonTable, row) {
  if (!session) return false;
  if (isOwnerOrFullGroupSession(session)) return true;
  if (!row || typeof row !== 'object') return false;
  const co = String(row.company || row.resort || row.entity || '').trim();
  const normCo = co.toLowerCase().replace(/\s+/g, ' ');
  const isSharedCo = !normCo || normCo === 'all' || normCo === 'all bus' || normCo === 'all companies' || normCo === 'shared';
  if (!isSharedCo && !canAccessCompany(session, co)) return false;
  if (canonTable === 'sites' || canonTable === 'regions' || canonTable === 'customers' || canonTable === 'suppliers') {
    let indRaw = String(row._industry || row.industry || row.ind || '').trim();
    if (!indRaw && !isSharedCo) indRaw = inferEntityIndustry(co);
    if (!canAccessGeoIndustrySession(session, indRaw || 'Manufacturing')) return false;
  }
  return true;
}

function isRecentGeoTimestamp(isoStr, maxAgeMs = 10 * 60 * 1000) {
  const s = String(isoStr || '').trim();
  if (!s) return false;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && Math.abs(Date.now() - ms) <= maxAgeMs;
}

async function loadGeoEntityLookup(db) {
  const out = {
    sitesByIndAndName: new Map(),
    sitesByIndAndId: new Map(),
    sitesByName: new Map(),
    sitesById: new Map(),
    regionsByIndAndName: new Map(),
    regionsByIndAndId: new Map(),
    regionsByName: new Map(),
    regionsById: new Map()
  };
  if (!db) return out;
  const pushMap = (map, key, val) => {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) { arr = []; map.set(key, arr); }
    arr.push(val);
  };
  try {
    const sRes = await db.prepare('SELECT * FROM sites').all();
    for (const r of (sRes.results || [])) {
      const h = hydrateRowJson(r);
      if (!h || h.voided) continue;
      const rawCo = String(h.company || '').trim();
      const co = rawCo ? canonicalizeCompanyName(rawCo) : '';
      const indKey = canonGeoIndustryKey(h._industry || h.industry || h.ind || 'Manufacturing').toLowerCase();
      const [lat, lng] = extractSiteLatLng(h);
      const id = String(h.id || '').trim();
      const name = String(h.name || '').trim();
      let rawSc = String(h.site_category || '').trim().toLowerCase();
      if (!rawSc) {
        if (h.customer && !h.supplier) rawSc = 'customer';
        else if (h.supplier && !h.customer) rawSc = 'supplier';
      }
      const rec = {
        id,
        name,
        company: co,
        region: String(h.region || '').trim(),
        siteCategory: normGeoSiteCat(rawSc),
        raw: h,
        indKey,
        lat,
        lng,
        hasValidPin: lat !== null && lng !== null,
        pinCleared: Boolean(h._pinCleared || h.pin_cleared || h.pinCleared),
        enteredBy: String(h.entered_by || h.enteredBy || '').trim().toLowerCase(),
        enteredAt: String(h.entered_at || h.enteredAt || h.created_at || '').trim(),
        modifiedBy: String(h.modified_by || h.modifiedBy || '').trim().toLowerCase(),
        modifiedAt: String(h.modified_at || h.modifiedAt || '').trim()
      };
      const nk = normGeoKeyToken(name);
      const ik = id.toLowerCase();
      pushMap(out.sitesByIndAndName, `${indKey}::${nk}`, rec);
      pushMap(out.sitesByIndAndId, `${indKey}::${ik}`, rec);
      pushMap(out.sitesByName, nk, rec);
      pushMap(out.sitesById, ik, rec);
    }
  } catch (_) {}
  try {
    const rRes = await db.prepare('SELECT * FROM regions').all();
    for (const r of (rRes.results || [])) {
      const h = hydrateRowJson(r);
      if (!h || h.voided) continue;
      const indKey = canonGeoIndustryKey(h._industry || h.industry || h.ind || 'Manufacturing').toLowerCase();
      const id = String(h.id || '').trim();
      const name = String(h.name || '').trim();
      const rec = {
        id,
        name,
        indKey,
        raw: h,
        hasShape: hasAnyRegionZoneShape(h),
        enteredBy: String(h.entered_by || h.enteredBy || '').trim().toLowerCase(),
        enteredAt: String(h.entered_at || h.enteredAt || h.created_at || '').trim(),
        modifiedBy: String(h.modified_by || h.modifiedBy || '').trim().toLowerCase(),
        modifiedAt: String(h.modified_at || h.modifiedAt || '').trim()
      };
      const nk = normGeoKeyToken(name);
      const ik = id.toLowerCase();
      pushMap(out.regionsByIndAndName, `${indKey}::${nk}`, rec);
      pushMap(out.regionsByIndAndId, `${indKey}::${ik}`, rec);
      pushMap(out.regionsByName, nk, rec);
      pushMap(out.regionsById, ik, rec);
    }
  } catch (_) {}
  return out;
}

function lookupGeoSitesForBucketKey(geoLookup, indKey, rawBody, hasIndPrefix, extraTokens = null) {
  if (!geoLookup) return [];
  const stripped = stripGeoSiteCategorySuffix(rawBody);
  const candidates = [];
  if (stripped) candidates.push({ token: stripped, companyFilter: '' });
  const colonIdx = stripped.indexOf(':');
  if (colonIdx > 0) {
    const head = stripped.slice(0, colonIdx).trim();
    const tail = stripGeoSiteCategorySuffix(stripped.slice(colonIdx + 1));
    if (tail && isKnownCanonicalCompany(head)) {
      candidates.push({ token: tail, companyFilter: canonicalizeCompanyName(head).toLowerCase() });
    }
  }
  for (const et of (extraTokens || [])) {
    const ets = stripGeoSiteCategorySuffix(et);
    if (ets) candidates.push({ token: ets, companyFilter: '' });
  }
  if (!candidates.length) return [];
  const hits = [];
  const seen = new Set();
  const addList = (arr, companyFilter) => {
    for (const item of (arr || [])) {
      if (companyFilter && item.company && item.company.toLowerCase() !== companyFilter) continue;
      const uid = item.id || `${item.indKey}::${item.name}::${item.company}`;
      if (!seen.has(uid)) { seen.add(uid); hits.push(item); }
    }
  };
  for (const cand of candidates) {
    const nk = normGeoKeyToken(cand.token);
    const ik = cand.token.toLowerCase();
    if (!nk) continue;
    addList(geoLookup.sitesByIndAndId.get(`${indKey}::${ik}`), cand.companyFilter);
    addList(geoLookup.sitesByIndAndName.get(`${indKey}::${nk}`), cand.companyFilter);
  }
  if (!hits.length && !hasIndPrefix) {
    for (const cand of candidates) {
      const nk = normGeoKeyToken(cand.token);
      const ik = cand.token.toLowerCase();
      if (!nk) continue;
      addList(geoLookup.sitesById.get(ik), cand.companyFilter);
      addList(geoLookup.sitesByName.get(nk), cand.companyFilter);
    }
  }
  return hits;
}

function lookupGeoRegionsForBucketKey(geoLookup, indKey, rawBody, hasIndPrefix, extraTokens = null) {
  if (!geoLookup) return [];
  const toks = [rawBody, ...((extraTokens && Array.isArray(extraTokens)) ? extraTokens : [])];
  const hits = [];
  const seen = new Set();
  const addList = (arr) => {
    for (const item of (arr || [])) {
      const uid = item.id || `${item.indKey}::${item.name}`;
      if (!seen.has(uid)) { seen.add(uid); hits.push(item); }
    }
  };
  for (const rawTok of toks) {
    const nk = normGeoKeyToken(rawTok);
    const ik = String(rawTok || '').trim().toLowerCase();
    if (!nk) continue;
    addList(geoLookup.regionsByIndAndId.get(`${indKey}::${ik}`));
    addList(geoLookup.regionsByIndAndName.get(`${indKey}::${nk}`));
    if (!hits.length && !hasIndPrefix) {
      addList(geoLookup.regionsById.get(ik));
      addList(geoLookup.regionsByName.get(nk));
    }
  }
  return hits;
}

function canAccessGeoBucketEntry(session, bucket, key, val, geoLookup = null) {
  if (!session) return false;
  if (isOwnerOrFullGroupSession(session)) return true;
  if (bucket === 'companyHubs') {
    const hubCo = canonicalizeCompanyName(key);
    if (!GEO_MFG_HUB_COMPANIES.has(hubCo.toLowerCase())) return false;
    const vCo = (val && typeof val === 'object' && val.company) ? String(val.company).trim() : '';
    return canAccessCompany(session, hubCo) && (!vCo || canAccessCompany(session, vCo));
  }
  if (val && typeof val === 'object') {
    const vCo = String(val.company || val.resort || val.entity || '').trim();
    if (vCo && !canAccessCompany(session, vCo)) return false;
  }
  const split = splitGeoBucketKey(key, val, 'Manufacturing');
  let indKey = split.indKey;
  if (!split.hasIndPrefix && !split.valInd && geoLookup) {
    if (bucket === 'regions') {
      const regHits = lookupGeoRegionsForBucketKey(geoLookup, indKey, split.bodyStr, false);
      if (regHits.length === 1 && regHits[0].indKey) indKey = regHits[0].indKey;
      else if (regHits.length > 1) {
        if (!regHits.some(r => canAccessGeoIndustrySession(session, r.indKey))) return false;
      }
    } else if (bucket === 'sites') {
      const siteHits = lookupGeoSitesForBucketKey(geoLookup, indKey, split.bodyStr, false);
      if (siteHits.length === 1 && siteHits[0].indKey) indKey = siteHits[0].indKey;
      else if (siteHits.length > 1) {
        if (!siteHits.some(s => canAccessGeoIndustrySession(session, s.indKey))) return false;
      }
    }
  }
  const cos = GEO_IND_COMPANIES[indKey];
  if (!cos || !cos.length) return false;
  if (!canAccessGeoIndustrySession(session, indKey)) return false;
  const cosSet = new Set(cos.map(c => canonicalizeCompanyName(c).toLowerCase()));
  if (bucket === 'sites' && geoLookup) {
    const siteHits = lookupGeoSitesForBucketKey(geoLookup, indKey, split.bodyStr, split.hasIndPrefix);
    if (siteHits.length && !siteHits.some(s => !s.company || canAccessCompany(session, s.company))) {
      return false;
    }
  }
  for (const seg of split.bodyStr.split(/\|\|?/)) {
    const s = String(seg || '').trim();
    const bm = s.match(/^bu:(.+)$/i);
    if (bm && !canAccessCompany(session, bm[1].trim())) return false;
    const sm = s.match(/^site:(.+)$/i);
    if (sm) {
      const siteRef = sm[1].trim();
      const srColon = siteRef.indexOf(':');
      if (srColon > 0) {
        const srHead = siteRef.slice(0, srColon).trim();
        if (srHead && isKnownCanonicalCompany(srHead) && !canAccessCompany(session, canonicalizeCompanyName(srHead))) {
          return false;
        }
      }
      if (geoLookup) {
        const sHits = lookupGeoSitesForBucketKey(geoLookup, indKey, siteRef, split.hasIndPrefix);
        if (sHits.length) {
          if (!sHits.some(h => !h.company || canAccessCompany(session, h.company))) return false;
        } else if (isKnownCanonicalCompany(siteRef) && !canAccessCompany(session, siteRef)) {
          return false;
        }
      } else if (isKnownCanonicalCompany(siteRef) && !canAccessCompany(session, siteRef)) {
        return false;
      }
    }
  }
  if (bucket === 'sites' && split.bodyStr.includes(':')) {
    const firstTok = split.bodyStr.slice(0, split.bodyStr.indexOf(':')).trim();
    if (firstTok && isKnownCanonicalCompany(firstTok)) {
      const cName = canonicalizeCompanyName(firstTok);
      if (cosSet.has(cName.toLowerCase()) && !canAccessCompany(session, cName)) return false;
    }
  }
  return true;
}

export function scopeGeoConfigForSession(geoObj, session, geoLookup = null) {
  if (!geoObj || typeof geoObj !== 'object') return geoObj;
  if (session && isOwnerOrFullGroupSession(session)) return geoObj;
  const out = Object.assign({}, geoObj);
  for (const bucket of GEO_RL_BUCKETS) {
    if (geoObj[bucket] && typeof geoObj[bucket] === 'object') {
      const scoped = {};
      for (const [k, v] of Object.entries(geoObj[bucket])) {
        if (canAccessGeoBucketEntry(session, bucket, k, v, geoLookup)) scoped[k] = v;
      }
      out[bucket] = scoped;
    }
  }
  if (geoObj._pairKmTs && typeof geoObj._pairKmTs === 'object') {
    const keptPairs = (out.pairKmOverrides && typeof out.pairKmOverrides === 'object') ? out.pairKmOverrides : {};
    const scopedPairTs = {};
    for (const [pk, pv] of Object.entries(geoObj._pairKmTs)) {
      if ((pk in keptPairs) || canAccessGeoBucketEntry(session, 'pairKmOverrides', pk, null, geoLookup)) {
        scopedPairTs[pk] = pv;
      }
    }
    out._pairKmTs = scopedPairTs;
  }
  if (geoObj._deletedKeys && typeof geoObj._deletedKeys === 'object') {
    const scopedDel = {};
    for (const [dk, dTs] of Object.entries(geoObj._deletedKeys)) {
      const sDk = String(dk || '');
      const idx = sDk.indexOf(':');
      if (idx > 0) {
        const b = sDk.slice(0, idx);
        const entryKey = sDk.slice(idx + 1);
        const bMap = (geoObj[b] && typeof geoObj[b] === 'object') ? geoObj[b] : {};
        const prevVal = Object.prototype.hasOwnProperty.call(bMap, entryKey) ? bMap[entryKey] : null;
        if (GEO_RL_BUCKETS.includes(b) && !canAccessGeoBucketEntry(session, b, entryKey, prevVal, geoLookup)) continue;
      }
      scopedDel[dk] = dTs;
    }
    out._deletedKeys = scopedDel;
  }
  return out;
}

export async function resolveGeoWriteAccess(db, session) {
  if (!session) {
    return { canWriteGeo: false, canEnterSitePin: false, effectiveSession: null, perms: getSessionWritePerms(null) };
  }
  let effectiveSession = session;
  const uid = String(session.sub || session.id || '').trim();
  const em = String(session.email || '').trim().toLowerCase();
  if (db) {
    let row = null;
    if (uid) {
      row = await db.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(uid).first();
    }
    if (!row && em) {
      row = await db.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(em).first();
    }
    if (row) {
      if (row.status && String(row.status).toLowerCase() === 'suspended') {
        return { canWriteGeo: false, canEnterSitePin: false, effectiveSession: session, perms: getSessionWritePerms(null) };
      }
      effectiveSession = {
        sub: row.id || uid,
        id: row.id || uid,
        email: row.email || em,
        role: row.role || '',
        companies: row.companies,
        custom_perms: typeof row.custom_perms === 'string'
          ? safeJsonParse(row.custom_perms, row.custom_perms)
          : row.custom_perms
      };
    }
  }
  const perms = getSessionWritePerms(effectiveSession);
  return {
    canWriteGeo: Boolean(perms.canWriteGeoConfig),
    canEnterSitePin: Boolean(perms.canEnterSite),
    effectiveSession,
    perms
  };
}

export async function resolveCanWriteWorkSchedules(db, session, baseUsersOpt = null) {
  if (!session) return false;
  const uid = String(session.sub || session.id || '').trim();
  const em = String(session.email || '').trim().toLowerCase();
  const normalizeUserForWsCheck = (u) => ({
    sub: u.id || u.sub || '',
    id: u.id || u.sub || '',
    email: u.email || '',
    role: u.role || '',
    companies: u.companies,
    custom_perms: typeof u.custom_perms === 'string'
      ? safeJsonParse(u.custom_perms, u.custom_perms)
      : u.custom_perms
  });
  if (Array.isArray(baseUsersOpt) && baseUsersOpt.length) {
    const matched = baseUsersOpt.find(u =>
      u && typeof u === 'object' && (
        (uid && String(u.id || u.sub || '').trim() === uid) ||
        (em && String(u.email || '').trim().toLowerCase() === em)
      )
    );
    if (matched) {
      if (matched.status && String(matched.status).toLowerCase() === 'suspended') return false;
      return canWriteWorkSchedulesSession(normalizeUserForWsCheck(matched));
    }
  }
  if (db) {
    let row = null;
    if (uid) {
      row = await db.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(uid).first();
    }
    if (!row && em) {
      row = await db.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(em).first();
    }
    if (row) {
      if (row.status && String(row.status).toLowerCase() === 'suspended') return false;
      return canWriteWorkSchedulesSession(normalizeUserForWsCheck(row));
    }
  }
  return canWriteWorkSchedulesSession(session);
}

export function tsCmp(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  const ma = sa ? Date.parse(sa) : NaN;
  const mb = sb ? Date.parse(sb) : NaN;
  if (Number.isFinite(ma) && Number.isFinite(mb)) return ma < mb ? -1 : (ma > mb ? 1 : 0);
  return sa < sb ? -1 : (sa > sb ? 1 : 0);
}

// Staff rules are kept per company and person since Command Center v19.6.343: key `<company>|<name>`, both trimmed
// and lower-cased. A rule whose own company disagrees with its key prefix is never stored (it would shadow or freeze
// another company's rule for that person). Bare-name keys (older rules) are unaffected.
export function staffRuleKeyCompanyMismatch(rk, rule) {
  const key = String(rk || '').trim();
  const bar = key.indexOf('|');
  if (bar < 0 || !rule || typeof rule !== 'object') return false;
  const keyCo = canonEntityKey(key.slice(0, bar));
  const valCo = canonEntityKey(rule.company);
  if (!keyCo || !valCo) return true;
  return keyCo !== valCo;
}

export function mergeCompanyPolicyDefaultEntry(curRaw, incRaw) {
  const curObj = (curRaw && typeof curRaw === 'object') ? curRaw : (curRaw ? { group_id: String(curRaw), updated_at: '' } : null);
  const incObj = (incRaw && typeof incRaw === 'object') ? incRaw : (incRaw ? { group_id: String(incRaw), updated_at: '' } : null);
  if (!curObj) return incObj;
  if (!incObj) return curObj;
  const curTs = String(curObj.updated_at || '');
  const nxtTs = String(incObj.updated_at || '');
  const curMs = Date.parse(curTs);
  // An incoming entry with no clock (a device sending only its perk postings) never beats a stored one.
  const incWinsOverall = !curTs || (Boolean(nxtTs) && tsCmp(nxtTs, curTs) >= 0);
  const merged = incWinsOverall ? Object.assign({}, curObj, incObj) : Object.assign({}, incObj, curObj);
  let bumpedMs = 0;

  // Sub-clock 1: holidays (holidays.updated_at)
  const curHolTs = String((curObj.holidays && curObj.holidays.updated_at) || '');
  const incHolTs = String((incObj.holidays && incObj.holidays.updated_at) || '');
  if (incWinsOverall) {
    if (curObj.holidays && (!incObj.holidays || (curHolTs && (!incHolTs || tsCmp(curHolTs, incHolTs) > 0)))) {
      merged.holidays = curObj.holidays;
      const incMs = Date.parse(nxtTs);
      bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(incMs) ? incMs + 1000 : 0);
    }
  } else if (incObj.holidays && (!curObj.holidays || (incHolTs && (!curHolTs || tsCmp(incHolTs, curHolTs) > 0)))) {
    merged.holidays = incObj.holidays;
    bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(curMs) ? curMs + 1000 : 0);
  }

  // Sub-clock 2: company effective-dated policy timeline (policy_timeline_updated_at)
  const curTl = Array.isArray(curObj.policy_timeline) ? curObj.policy_timeline : null;
  const incTl = Array.isArray(incObj.policy_timeline) ? incObj.policy_timeline : null;
  const curTlTs = String(curObj.policy_timeline_updated_at || '');
  const incTlTs = String(incObj.policy_timeline_updated_at || '');
  if (incWinsOverall) {
    if (curTl && (!incTl || (curTlTs && (!incTlTs || tsCmp(curTlTs, incTlTs) > 0)))) {
      merged.policy_timeline = curTl;
      merged.policy_timeline_updated_at = curTlTs;
      const incMs = Date.parse(nxtTs);
      bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(incMs) ? incMs + 1000 : 0);
    }
  } else if (incTl && (!curTl || (incTlTs && (!curTlTs || tsCmp(incTlTs, curTlTs) > 0)))) {
    merged.policy_timeline = incTl;
    merged.policy_timeline_updated_at = incTlTs;
    bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(curMs) ? curMs + 1000 : 0);
  }

  // Sub-clock 3: who uses the attendance machine (att_capture.updated_at). A device that saves another field
  // of the entry from an older copy never puts back an older choice of people.
  // (server.py _merge_company_policy_default_entry does the same.)
  const curCap = (curObj.att_capture && typeof curObj.att_capture === 'object' && !Array.isArray(curObj.att_capture)) ? curObj.att_capture : null;
  const incCap = (incObj.att_capture && typeof incObj.att_capture === 'object' && !Array.isArray(incObj.att_capture)) ? incObj.att_capture : null;
  const curCapTs = String((curCap && curCap.updated_at) || '');
  const incCapTs = String((incCap && incCap.updated_at) || '');
  if (incWinsOverall) {
    if (curCap && (!incCap || (curCapTs && (!incCapTs || tsCmp(curCapTs, incCapTs) > 0)))) {
      merged.att_capture = curCap;
      const incMs = Date.parse(nxtTs);
      bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(incMs) ? incMs + 1000 : 0);
    }
  } else if (incCap && (!curCap || (incCapTs && (!curCapTs || tsCmp(incCapTs, curCapTs) > 0)))) {
    merged.att_capture = incCap;
    bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(curMs) ? curMs + 1000 : 0);
  }

  // Sub-clock 4: which shift defines Daytime Hours (daytime_shift = { shift_id, updated_at }).
  // An older whole-entry save never reverts a newer Daytime Hours selection.
  const validDaytime = v => (v && typeof v === 'object' && !Array.isArray(v) && typeof v.shift_id === 'string' && v.shift_id.trim())
    ? { shift_id: v.shift_id.trim(), updated_at: String(v.updated_at || '') }
    : null;
  const curDay = validDaytime(curObj.daytime_shift);
  const incDay = validDaytime(incObj.daytime_shift);
  const curDayTs = String((curDay && curDay.updated_at) || '');
  const incDayTs = String((incDay && incDay.updated_at) || '');
  if (incWinsOverall) {
    if (curDay && (!incDay || (curDayTs && (!incDayTs || tsCmp(curDayTs, incDayTs) > 0)))) {
      merged.daytime_shift = curDay;
      const incMs = Date.parse(nxtTs);
      bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(incMs) ? incMs + 1000 : 0);
    } else if (incDay) {
      merged.daytime_shift = incDay;
    } else {
      delete merged.daytime_shift;
    }
  } else if (incDay && (!curDay || (incDayTs && (!curDayTs || tsCmp(incDayTs, curDayTs) > 0)))) {
    merged.daytime_shift = incDay;
    bumpedMs = Math.max(bumpedMs, Date.now(), Number.isFinite(curMs) ? curMs + 1000 : 0);
  } else if (curDay) {
    merged.daytime_shift = curDay;
  } else {
    delete merged.daytime_shift;
  }

  // Posted perk months: their own month-by-month rule, whoever wins the entry.
  const pp = mergePerkPostings(curObj.perk_postings, incObj.perk_postings);
  if (Object.keys(pp).length) merged.perk_postings = pp;

  if (bumpedMs > 0) merged.updated_at = new Date(bumpedMs).toISOString();
  return merged;
}

export function wsSortReorderDecision(curRec, incRec) {
  if (!curRec || !incRec) return null;
  const curTs = String(curRec.updated_at || '');
  const incTs = String(incRec.updated_at || '');
  if (curRec.voided && incRec._sortOnlyReorder) {
    const incContentTs = String(incRec.content_updated_at || '');
    if (incContentTs && (!curTs || tsCmp(incContentTs, curTs) > 0)) return 'accept';
    return 'skip';
  }
  if (!curRec.voided && curRec._sortOnlyReorder && incRec.voided) {
    const curContentTs = String(curRec.content_updated_at || '');
    if (!curContentTs || (incTs && tsCmp(incTs, curContentTs) >= 0)) return 'accept';
    return 'skip';
  }
  return null;
}

// A seat may change perk pay (amounts, posted perk months) only with payroll dollar rights. No session = a
// system merge (stored copies), which is allowed.
export function sessionHasPayrollDollars(session) {
  if (!session) return true;
  try {
    return Boolean(getSessionSeatLens(session).payrollDollars);
  } catch (_) {
    return false;
  }
}

// A seat may change who uses the attendance machine only with void rights (the change takes rows out of
// attendance). No session = a system merge (stored copies), which is allowed.
export function sessionCanVoid(session) {
  if (!session) return true;
  try {
    return Boolean(getSessionWritePerms(session).voidData);
  } catch (_) {
    return false;
  }
}

export function sessionIsOwner(session) {
  if (!session) return true;
  try {
    return Boolean(getSessionSeatLens(session).owner);
  } catch (_) {
    return false;
  }
}

// Perk amounts (perk_rates) on a Policy & Perks Group are pay. An app version older than the field leaves it
// out of the group it saves: keep the stored one. A seat without payroll dollar rights never changes the
// amounts (server.py _keep_group_perk_pay_fields does the same).
export function keepGroupPerkPayFields(cur, inc, session = null) {
  if (!inc || typeof inc !== 'object') return inc;
  const prev = (cur && typeof cur === 'object') ? cur : {};
  let out = inc;
  if (Object.prototype.hasOwnProperty.call(prev, 'perk_rates') && !Object.prototype.hasOwnProperty.call(out, 'perk_rates')) {
    out = Object.assign({}, out, { perk_rates: prev.perk_rates });
  }
  if (session && !sessionHasPayrollDollars(session)) {
    const prevRates = JSON.stringify(prev.perk_rates || []);
    const nextRates = JSON.stringify(out.perk_rates || []);
    if (prevRates !== nextRates) {
      out = Object.assign({}, out);
      if (Array.isArray(prev.perk_rates) && prev.perk_rates.length) out.perk_rates = prev.perk_rates;
      else delete out.perk_rates;
    }
  }
  return out;
}

// Posted perk months a payroll seat sends (server.py _guard_incoming_perk_postings does the same). The server's
// copy decides (devices take it on pull): a month the server holds changes only by an Owner's Post Again (a
// higher rev); a month it does not hold is taken once that month is over (UTC), and from a seat that is not the
// Owner as a first posting (rev 1). Times a device claims are never used to pick between postings.
export function perkPostingWellFormed(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || ('people' in m && (!m.people || typeof m.people !== 'object' || Array.isArray(m.people)))) return false;
  const num = (v, lo = 0, hi = null) => { if (typeof v !== 'number') return false; const f = v; return Number.isFinite(f) && f >= lo && (hi === null || f <= hi); };
  for (const pe of Object.values(m.people || {})) {
    if (!pe || typeof pe !== 'object' || Array.isArray(pe)) return false;
    if (pe.lines != null && !Array.isArray(pe.lines)) return false;
    for (const ln of (pe.lines || [])) {
      if (!ln || typeof ln !== 'object' || Array.isArray(ln)) return false;
      if ((ln.usd_rate != null && !num(ln.usd_rate)) || (ln.lbp_rate != null && !num(ln.lbp_rate)) || (ln.units != null && !num(ln.units))) return false;
      if (ln.day_div != null && !num(ln.day_div, 1, 31)) return false;
      if (Number(ln.lbp_rate || 0) > 0 && !(num(ln.fx) && Number(ln.fx) > 0)) return false;
      if (ln.days != null) {
        if (!Array.isArray(ln.days) || ln.days.length > 31) return false;
        if (ln.days.some(d => d != null && !num(d, 0, 1))) return false;
      }
    }
  }
  return true;
}

export function guardIncomingPerkPostings(storedPp, incPp, isOwner, nowMs = Date.now(), actor = '') {
  if (!incPp || typeof incPp !== 'object') return incPp;
  const stored = (storedPp && typeof storedPp === 'object') ? storedPp : {};
  const nowIso = new Date(nowMs).toISOString();
  const curYm = nowIso.slice(0, 7);
  // The server's clock and the signed-in seat, never what a device claims.
  const stamp = (m, r) => Object.assign({}, m, { rev: r, posted_at: nowIso, posted_by: String(actor || m.posted_by || '') });
  const rev = m => {
    const v = Number(m && m.rev != null ? m.rev : 1);
    return Number.isFinite(v) ? Math.max(1, Math.round(v)) : null;
  };
  const out = Object.assign({}, incPp);
  let changed = false;
  for (const ym of Object.keys(out)) {
    const inc = out[ym];
    const st = stored[ym];
    if (!/^\d{4}-\d{2}$/.test(ym) || !inc || typeof inc !== 'object') {
      if (st !== undefined) out[ym] = st;
      else delete out[ym];
      changed = true;
      continue;
    }
    if (st === undefined) {
      const ir = rev(inc);
      const mo = Number(ym.slice(5, 7));
      if (ym >= curYm || ir === null || mo < 1 || mo > 12 || !perkPostingWellFormed(inc)) delete out[ym];
      else out[ym] = stamp(inc, isOwner ? ir : 1);
      changed = true;
      continue;
    }
    if (JSON.stringify(inc) === JSON.stringify(st)) continue;
    const ir = rev(inc);
    const sr = rev(st) || 1;
    out[ym] = (isOwner && ir !== null && ir > sr && perkPostingWellFormed(inc)) ? stamp(inc, ir) : st;
    changed = true;
  }
  return changed ? out : incPp;
}

// Posted perk months (companyPolicyDefaults[co].perk_postings): month by month, the higher rev wins, then the
// earlier posting (js mergePerkPostingsMaps, server.py _merge_perk_postings).
export function mergePerkPostings(curPp, incPp) {
  const a = (curPp && typeof curPp === 'object') ? curPp : {};
  const b = (incPp && typeof incPp === 'object') ? incPp : {};
  const out = {};
  for (const ym of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!/^\d{4}-\d{2}$/.test(ym)) continue;
    const x = a[ym] && typeof a[ym] === 'object' ? a[ym] : null;
    const y = b[ym] && typeof b[ym] === 'object' ? b[ym] : null;
    let pick;
    if (!x || !y) pick = x || y;
    else {
      const rx = Math.max(1, Math.round(Number(x.rev) || 1));
      const ry = Math.max(1, Math.round(Number(y.rev) || 1));
      if (rx !== ry) pick = rx > ry ? x : y;
      else {
        const px = String(x.posted_at || '');
        const py = String(y.posted_at || '');
        if (px !== py) pick = (px && (!py || px < py)) ? x : y;
        else pick = JSON.stringify(x) <= JSON.stringify(y) ? x : y;
      }
    }
    if (pick) out[ym] = pick;
  }
  return out;
}

// opts.trustedPerkPostings: the incoming copy is the server's own, already guarded (the sync mirror into the
// work_schedules row): its posted perk months merge by the plain rule, so the row keeps the same posting as the
// document the sync read serves.
export function mergeWorkSchedulesDocs(prevWsRaw, nextWsRaw, session, restrictRls, opts = {}) {
  const prevWs = (prevWsRaw && typeof prevWsRaw === 'object') ? prevWsRaw : {};
  const nextWs = (nextWsRaw && typeof nextWsRaw === 'object') ? nextWsRaw : {};

  // 1. policyGroups (Owner-only global policies)
  const prevPg = Array.isArray(prevWs.policyGroups) ? prevWs.policyGroups : [];
  const nextPg = Array.isArray(nextWs.policyGroups) ? nextWs.policyGroups : [];
  let mergedPg = [];
  if (restrictRls) {
    mergedPg = prevPg.slice();
  } else {
    const pgMap = new Map();
    for (const g of prevPg) {
      if (g && g.id) pgMap.set(String(g.id), g);
    }
    for (const g of nextPg) {
      if (!g || !g.id) continue;
      const gid = String(g.id);
      const cur = pgMap.get(gid);
      const srDec = wsSortReorderDecision(cur, g);
      if (srDec === 'skip') continue;
      if (srDec === 'accept') {
        pgMap.set(gid, keepGroupPerkPayFields(cur, g, session));
        continue;
      }
      const curTs = cur ? String(cur.updated_at || '') : '';
      const nxtTs = String(g.updated_at || '');
      if (!cur || !curTs || !nxtTs || tsCmp(nxtTs, curTs) >= 0) {
        pgMap.set(gid, keepGroupPerkPayFields(cur, g, session));
      }
    }
    mergedPg = Array.from(pgMap.values());
  }

  // 2. companyPolicyDefaults
  const prevDefs = (prevWs.companyPolicyDefaults && typeof prevWs.companyPolicyDefaults === 'object') ? prevWs.companyPolicyDefaults : {};
  const nextDefs = (nextWs.companyPolicyDefaults && typeof nextWs.companyPolicyDefaults === 'object') ? nextWs.companyPolicyDefaults : {};
  const mergedDefs = {};
  const defKeyByNorm = new Map();
  for (const [pk, pv] of Object.entries(prevDefs)) {
    if (!pv || typeof pv !== 'object') continue;
    const normK = String(pk || '').trim().toLowerCase();
    if (!normK) continue;
    const existKey = defKeyByNorm.get(normK);
    if (existKey) {
      mergedDefs[existKey] = mergeCompanyPolicyDefaultEntry(mergedDefs[existKey], pv);
    } else {
      const storeKey = String(pk).trim();
      defKeyByNorm.set(normK, storeKey);
      mergedDefs[storeKey] = Object.assign({}, pv);
    }
  }
  for (const [ck, nv] of Object.entries(nextDefs)) {
    if (!nv || typeof nv !== 'object') continue;
    const normK = String(ck || '').trim().toLowerCase();
    if (!normK) continue;
    if (restrictRls) {
      if (!session || !canAccessCompany(session, ck)) continue;
      if (nv.company && canonEntityKey(nv.company) !== canonEntityKey(ck)) continue;
    }
    const targetKey = defKeyByNorm.get(normK) || String(ck).trim();
    defKeyByNorm.set(normK, targetKey);
    let nvIn = nv;
    if (session && !(opts && opts.trustedPerkPostings) && Object.prototype.hasOwnProperty.call(nv, 'perk_postings')) {
      const pvDef = mergedDefs[targetKey];
      const storedPp = (pvDef && typeof pvDef === 'object' && pvDef.perk_postings && typeof pvDef.perk_postings === 'object') ? pvDef.perk_postings : null;
      if (!sessionHasPayrollDollars(session)) {
        // Posted perk months are pay: a seat without payroll dollar rights never posts or re-posts one.
        nvIn = Object.assign({}, nv);
        if (storedPp) nvIn.perk_postings = storedPp;
        else delete nvIn.perk_postings;
      } else if (nv.perk_postings && typeof nv.perk_postings === 'object') {
        // One stamp per request: the sync path guards twice (merged doc, then the work_schedules row) and both
        // copies must carry the same time.
        if (!session.__perkStampMs) { try { session.__perkStampMs = Date.now(); } catch (_) {} }
        const guarded = guardIncomingPerkPostings(storedPp || {}, nv.perk_postings, sessionIsOwner(session), session.__perkStampMs || Date.now(), String((session && (session.name || session.user_id || session.id)) || ''));
        if (guarded !== nv.perk_postings) nvIn = Object.assign({}, nv, { perk_postings: guarded });
      }
    }
    // Who uses the attendance machine takes machine rows out of attendance (voids) on the next device that may
    // void: a seat without void rights never changes it, whatever its app sends (server.py does the same).
    if (session && Object.prototype.hasOwnProperty.call(nvIn, 'att_capture') && !sessionCanVoid(session)) {
      const pvCap = mergedDefs[targetKey];
      nvIn = Object.assign({}, nvIn);
      if (pvCap && typeof pvCap === 'object' && pvCap.att_capture && typeof pvCap.att_capture === 'object') nvIn.att_capture = pvCap.att_capture;
      else delete nvIn.att_capture;
    }
    mergedDefs[targetKey] = mergeCompanyPolicyDefaultEntry(mergedDefs[targetKey], nvIn);
  }

  // 3. shiftTypes
  const prevShifts = Array.isArray(prevWs.shiftTypes) ? prevWs.shiftTypes : [];
  const nextShifts = Array.isArray(nextWs.shiftTypes) ? nextWs.shiftTypes : [];
  const shiftKeyFn = s => `${canonEntityKey((s && s.company) || 'All BUs') || 'all bus'}|${String((s && (s.id || s.shift_code)) || '').trim().toLowerCase()}`;
  const shiftMap = new Map();
  for (const ps of prevShifts) {
    if (ps && (ps.id || ps.shift_code)) shiftMap.set(shiftKeyFn(ps), ps);
  }
  for (const ns of nextShifts) {
    if (!ns || !(ns.id || ns.shift_code)) continue;
    const nsCo = String(ns.company || '').trim();
    if (restrictRls && (!nsCo || /^all(\s+(bus|companies))?$/i.test(nsCo) || !session || !canAccessCompany(session, nsCo))) {
      continue;
    }
    const sk = shiftKeyFn(ns);
    const cur = shiftMap.get(sk);
    const srDec = wsSortReorderDecision(cur, ns);
    if (srDec === 'skip') continue;
    if (srDec === 'accept') {
      shiftMap.set(sk, ns);
      continue;
    }
    const curTs = cur ? String(cur.updated_at || '') : '';
    const nxtTs = String(ns.updated_at || '');
    if (!cur || !curTs || !nxtTs || tsCmp(nxtTs, curTs) >= 0) {
      shiftMap.set(sk, ns);
    }
  }

  // 4. staffRules
  const prevRules = (prevWs.staffRules && typeof prevWs.staffRules === 'object') ? prevWs.staffRules : {};
  const nextRules = (nextWs.staffRules && typeof nextWs.staffRules === 'object') ? nextWs.staffRules : {};
  const mergedRules = Object.assign({}, prevRules);
  for (const [rk, nr] of Object.entries(nextRules)) {
    if (!nr || typeof nr !== 'object') continue;
    if (staffRuleKeyCompanyMismatch(rk, nr)) continue;
    const prevR = mergedRules[rk];
    const prevCo = String((prevR && prevR.company) || '').trim();
    const nextCo = String(nr.company || '').trim();
    const co = nextCo || prevCo;
    if (restrictRls) {
      if (!String(rk || '').includes('|')) continue;
      if (prevR && (!prevCo || !session || !canAccessCompany(session, prevCo))) continue;
      if (!co || !session || !canAccessCompany(session, co)) continue;
    }
    const curTs = prevR ? String(prevR.updated_at || '') : '';
    const nxtTs = String(nr.updated_at || '');
    if (!prevR || !curTs || !nxtTs || tsCmp(nxtTs, curTs) >= 0) {
      // Preserve prevR.company on legacy bare-key updates (company-prefixed keys with blank company are rejected above).
      mergedRules[rk] = co && !nr.company ? Object.assign({}, nr, { company: co }) : nr;
    }
  }

  return {
    shiftTypes: Array.from(shiftMap.values()),
    policyGroups: mergedPg,
    companyPolicyDefaults: mergedDefs,
    staffRules: mergedRules
  };
}

export function checkWorkScheduleMinFloors(wsDoc, targetCo = '') {
  if (!wsDoc || typeof wsDoc !== 'object') return null;
  const builtinPgIds = ['pkg_15_open_15d', 'pkg_15_pass_15d', 'pkg_10_fixed_15d', 'pkg_exec_21d', 'pkg_daily_26d'];
  const pgAliases = {
    standard: 'pkg_15_open_15d',
    pkg_hsp_resort_tips: 'pkg_15_open_15d',
    pkg_trd_showroom_15d: 'pkg_15_pass_15d',
    pkg_re_caretaker: 'pkg_15_open_15d',
    pkg_ins_hld_exec_21d: 'pkg_exec_21d'
  };
  const pgById = new Map();
  for (const g of (Array.isArray(wsDoc.policyGroups) ? wsDoc.policyGroups : [])) {
    if (!g || !g.id) continue;
    const rawGid = String(g.id).trim();
    const gid = pgAliases[rawGid] || rawGid;
    const cur = pgById.get(gid);
    const gts = String(g.updated_at || '');
    const cts = String((cur && cur.updated_at) || '');
    if (!cur) {
      pgById.set(gid, g);
    } else {
      const srDec = wsSortReorderDecision(cur, g);
      if (srDec === 'skip') continue;
      if (srDec === 'accept' || tsCmp(gts, cts) >= 0) pgById.set(gid, g);
    }
  }
  let activeUnivPg = 0;
  const seenPg = new Set();
  for (const pid of builtinPgIds) {
    seenPg.add(pid);
    const rec = pgById.get(pid);
    if (!rec || !rec.voided) activeUnivPg++;
  }
  for (const [gid, rec] of pgById.entries()) {
    if (seenPg.has(gid) || rec.voided) continue;
    const gco = String(rec.company || '').trim();
    if (!gco || /^all(\s+(bus|companies))?$/i.test(gco)) activeUnivPg++;
  }
  if (activeUnivPg < 1) {
    return 'At least one company-wide Policy & Perks group must remain';
  }

  const builtinShIds = ['day_8_4', 'office_mon_fri', 'ext_7_4', 'split_shift', 'night_7_3'];
  const shAliases = {
    exec_mon_fri: 'office_mon_fri',
    split_11_23: 'split_shift',
    showroom_830_5: 'day_8_4',
    concierge_8_5: 'day_8_4'
  };
  const allSh = (Array.isArray(wsDoc.shiftTypes) ? wsDoc.shiftTypes : []).filter(s => s && (s.id || s.shift_code));
  const voidedCoCanons = new Set();
  let hasAllCoVoid = false;
  for (const s of allSh) {
    if (!s.voided) continue;
    const sco = String(s.company || '').trim();
    if (!sco || /^all(\s+(bus|companies))?$/i.test(sco)) {
      hasAllCoVoid = true;
    } else {
      voidedCoCanons.add(canonEntityKey(sco));
    }
  }
  const tRaw = String(targetCo || '').trim();
  if (tRaw && !/^all(\s+(bus|companies))?$/i.test(tRaw)) voidedCoCanons.add(canonEntityKey(tRaw));
  const checkScopes = Array.from(voidedCoCanons);
  if (hasAllCoVoid || checkScopes.length === 0) checkScopes.push('__global__');
  for (const coC of checkScopes) {
    const bestByCode = new Map();
    for (const s of allSh) {
      const sco = String(s.company || '').trim();
      const isAll = !sco || /^all(\s+(bus|companies))?$/i.test(sco);
      const isExact = !isAll && canonEntityKey(sco) === coC;
      if (coC !== '__global__' && !isAll && !isExact) continue;
      if (coC === '__global__' && !isAll) continue;
      const rawCode = String(s.shift_code || s.id || '').trim().toLowerCase();
      const code = shAliases[rawCode] || rawCode;
      if (!code) continue;
      const cur = bestByCode.get(code);
      const sts = String(s.updated_at || '');
      if (!cur) {
        bestByCode.set(code, { rec: s, ts: sts, isExact });
      } else {
        const srDec = wsSortReorderDecision(cur.rec, s);
        if (srDec === 'skip') continue;
        if (srDec === 'accept') {
          bestByCode.set(code, { rec: s, ts: sts, isExact });
        } else if (sts !== cur.ts) {
          if (tsCmp(sts, cur.ts) > 0) bestByCode.set(code, { rec: s, ts: sts, isExact });
        } else if (isExact && !cur.isExact) {
          bestByCode.set(code, { rec: s, ts: sts, isExact });
        } else if (isExact === cur.isExact && s.voided && !cur.rec.voided) {
          bestByCode.set(code, { rec: s, ts: sts, isExact });
        }
      }
    }
    let activeSh = 0;
    const seenSh = new Set();
    for (const bid of builtinShIds) {
      seenSh.add(bid);
      const ent = bestByCode.get(bid);
      if (!ent || !ent.rec.voided) activeSh++;
    }
    for (const [code, ent] of bestByCode.entries()) {
      if (!seenSh.has(code) && !ent.rec.voided) activeSh++;
    }
    if (activeSh < 1) {
      return 'At least one active work shift must remain for each company';
    }
  }
  return null;
}

async function loadCanonicalAlertRulesFromDb(db) {
  const res = await db.prepare('SELECT * FROM alert_rules').all();
  return canonicalAlertRulesOf(res.results || []);
}

function canonicalAlertRulesOf(rows) {
  const res = { results: Array.isArray(rows) ? rows : [] };
  const overrides = {};
  const custom = [];
  const deletedCustomIds = new Set();
  for (const r of (res.results || [])) {
    const obj = safeJsonParse(r.payload_json, null);
    if (!obj || typeof obj !== 'object') continue;
    if (r.kind === 'custom') {
      const cid = String(obj.id || r.id || '');
      if (obj.deleted) {
        if (cid) deletedCustomIds.add(cid);
      } else {
        custom.push(obj);
      }
    } else if (r.id) {
      overrides[r.id] = obj;
    }
  }
  return { overrides, custom, deletedCustomIds, rowCount: (res.results || []).length };
}

async function patchMfgStoreSubDoc(db, mutatorFn, updatedBy = '') {
  try {
    const curRow = await readEdgeKvDoc(db, 'mfg_web_store');
    if (!curRow) return;
    const doc = safeJsonParse(curRow.payload_json, null);
    if (!doc || typeof doc !== 'object') return;
    mutatorFn(doc);
    const nowIso = new Date().toISOString();
    doc.updatedAt = nowIso;
    if (Array.isArray(doc.users)) {
      doc.users = doc.users.map(redactFaceSamplesFromUserObj);
    }
    await writeEdgeKvDoc(db, 'mfg_web_store', JSON.stringify(doc), nowIso, updatedBy || String(doc.updatedBy || 'edge'));
  } catch (_) {}
}

// What the overlay below reads beside the store itself: the alert rules, the work schedules document and the seats'
// lock settings. One list of statements, so a whole read and a "nothing changed" answer (answerMfgUnchanged) read
// exactly the same things, in the same shape.
const MFG_OVERLAY_SQL = [
  'SELECT * FROM alert_rules',
  "SELECT payload_json FROM edge_kv_store WHERE doc_key = 'work_schedules'",
  'SELECT id, email, seat_updated_at, payload_json FROM users'
];

function mfgOverlayStmts(db) {
  return MFG_OVERLAY_SQL.map(sql => db.prepare(sql));
}

// The three statements' rows as the overlay takes them: { arRows, wsRow, uRows }.
function mfgOverlayInputsOf(arRows, wsRows, uRows) {
  return {
    arRows: Array.isArray(arRows) ? arRows : [],
    wsRow: (Array.isArray(wsRows) && wsRows[0]) ? wsRows[0] : null,
    uRows: Array.isArray(uRows) ? uRows : []
  };
}

// Reads the overlay's inputs. One that cannot be read is left out (null) and the overlay skips it, as it always has;
// `whole` then says so, and no "nothing changed" key is issued for an answer built without it.
async function readMfgOverlayInputs(db) {
  const rowsOf = i => Promise.resolve()
    .then(() => db.prepare(MFG_OVERLAY_SQL[i]).all())
    .then(r => ((r && Array.isArray(r.results)) ? r.results : []))
    .catch(() => null);
  const [arRows, wsRows, uRows] = await Promise.all([rowsOf(0), rowsOf(1), rowsOf(2)]);
  const whole = Boolean(arRows && wsRows && uRows);
  return {
    arRows,
    wsRow: (wsRows && wsRows[0]) ? wsRows[0] : null,
    uRows,
    whole
  };
}

// `pre`: inputs already read (readMfgOverlayInputs, or a batch of mfgOverlayStmts through mfgOverlayInputsOf).
async function overlayCanonicalSubStoresOnMfgDoc(db, docObj, pre = null) {
  if (!db || !docObj || typeof docObj !== 'object') return docObj;
  try {
    const inp = pre || await readMfgOverlayInputs(db);
    const sqlAr = inp.arRows ? canonicalAlertRulesOf(inp.arRows) : null;
    const wsRow = inp.wsRow;
    const uRows = (Array.isArray(docObj.users) && inp.uRows) ? { results: inp.uRows } : null;
    if (Array.isArray(docObj.users) && uRows && Array.isArray(uRows.results) && uRows.results.length) {
      const byId = new Map();
      const byEm = new Map();
      for (const ur of uRows.results) {
        if (!ur) continue;
        const pj = safeJsonParse(ur.payload_json, {});
        const rec = {
          idle_lock_min: normalizeIdleLockMin(pj && pj.idle_lock_min),
          seat_updated_at: String(ur.seat_updated_at || '')
        };
        if (ur.id) byId.set(String(ur.id).trim(), rec);
        if (ur.email) byEm.set(String(ur.email).trim().toLowerCase(), rec);
      }
      docObj.users = docObj.users.map(u => {
        if (!u || typeof u !== 'object') return u;
        const em = u.email ? String(u.email).trim().toLowerCase() : '';
        const uid = u.id ? String(u.id).trim() : '';
        const sqlRec = (em && byEm.get(em)) || (uid && byId.get(uid)) || null;
        if (!sqlRec) return Object.assign({}, u, { idle_lock_min: normalizeIdleLockMin(u.idle_lock_min) });
        const docTs = String(u.seat_updated_at || '');
        const sqlTs = sqlRec.seat_updated_at || '';
        const patched = Object.assign({}, u, { idle_lock_min: sqlRec.idle_lock_min });
        if (sqlTs && (!docTs || tsCmp(docTs, sqlTs) <= 0)) patched.seat_updated_at = sqlTs;
        return patched;
      });
    }
    if (sqlAr && sqlAr.rowCount > 0) {
      const baseAr = (docObj.alertRules && typeof docObj.alertRules === 'object') ? docObj.alertRules : { overrides: {}, custom: [] };
      const mergedOv = Object.assign({}, baseAr.overrides || {});
      for (const [oid, ov] of Object.entries(sqlAr.overrides)) {
        const cur = mergedOv[oid];
        const curTs = cur ? String(cur.updated_at || '') : '';
        const sqlTs = String(ov.updated_at || '');
        if (!cur || !curTs || !sqlTs || tsCmp(sqlTs, curTs) >= 0) mergedOv[oid] = ov;
      }
      const custMap = new Map();
      for (const bc of (Array.isArray(baseAr.custom) ? baseAr.custom : [])) {
        if (bc && bc.id && !bc.deleted && !sqlAr.deletedCustomIds.has(String(bc.id))) {
          custMap.set(String(bc.id), bc);
        }
      }
      for (const sc of sqlAr.custom) {
        if (!sc || !sc.id) continue;
        const cid = String(sc.id);
        const cur = custMap.get(cid);
        const curTs = cur ? String(cur.updated_at || '') : '';
        const sqlTs = String(sc.updated_at || '');
        if (!cur || !curTs || !sqlTs || tsCmp(sqlTs, curTs) >= 0) custMap.set(cid, sc);
      }
      docObj.alertRules = { overrides: mergedOv, custom: Array.from(custMap.values()) };
    }
    if (wsRow && wsRow.payload_json) {
      const kvWs = safeJsonParse(wsRow.payload_json, null);
      if (kvWs && typeof kvWs === 'object') {
        docObj.workSchedules = mergeWorkSchedulesDocs(docObj.workSchedules || {}, kvWs, null, false);
      }
    }
  } catch (_) {}
  return docObj;
}

export async function handleAlertRules(request, env, session, body) {
  if (!env || !env.DB) return jsonResponse({ ok: true, overrides: {}, custom: [] });
  if (!session) {
    if (isDemoHeader(request) && request.method === 'GET') return jsonResponse({ ok: true, demo: true, overrides: {}, custom: [] });
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (request.method === 'GET') {
    const sqlAr = await loadCanonicalAlertRulesFromDb(env.DB);
    const scoped = scopeAlertRulesForSession({ overrides: sqlAr.overrides, custom: sqlAr.custom }, session);
    return jsonResponse({ ok: true, overrides: scoped.overrides, custom: scoped.custom });
  }
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!canManageUsersSeat(session)) return jsonResponse({ ok: false, error: 'Supervisor or Owner required to modify alert rules.' }, 403);
  const restrictAlertRls = !isOwnerOrFullGroupSession(session);
  let saved = 0;
  const overridesIn = (body && body.overrides && typeof body.overrides === 'object') ? body.overrides : {};
  const overrideEntries = Object.entries(overridesIn).filter(([, ov]) => ov && typeof ov === 'object');
  if (restrictAlertRls && overrideEntries.length > 0) {
    return jsonResponse({ ok: false, error: 'Row-level security: Owner required to modify global alert thresholds.' }, 403);
  }
  for (const [rid, ov] of overrideEntries) {
    const inTs = String(ov.updated_at || '');
    const ex = await env.DB.prepare('SELECT updated_at FROM alert_rules WHERE id = ?1').bind(String(rid)).first();
    if (ex && String(ex.updated_at || '') > inTs) continue;
    await env.DB.prepare(
      'INSERT OR REPLACE INTO alert_rules (id, kind, payload_json, updated_at) VALUES (?1, ?2, ?3, ?4)'
    ).bind(String(rid), 'override', JSON.stringify(ov), inTs).run();
    saved++;
  }
  const customIn = Array.isArray(body && body.custom) ? body.custom : [];
  for (const cr of customIn) {
    if (!cr || typeof cr !== 'object' || !cr.id) continue;
    const cid = String(cr.id);
    const crCo = String(cr.company || '').trim();
    const ex = await env.DB.prepare('SELECT updated_at, payload_json FROM alert_rules WHERE id = ?1').bind(cid).first();
    const exObj = ex ? safeJsonParse(ex.payload_json, null) : null;
    const effCo = crCo || String((exObj && exObj.company) || '').trim();
    if (restrictAlertRls && (!effCo || !canAccessCompany(session, effCo))) {
      return jsonResponse({ ok: false, error: 'Row-level security: custom alert rule must belong to an authorized entity.' }, 403);
    }
    if (exObj && restrictAlertRls) {
      const exCo = String(exObj.company || '').trim();
      if (!exCo || !canAccessCompany(session, exCo)) {
        return jsonResponse({ ok: false, error: 'Row-level security: cannot modify another entity alert rule.' }, 403);
      }
    }
    const inTs = String(cr.updated_at || '');
    if (ex && String(ex.updated_at || '') > inTs) continue;
    const toSaveRule = effCo && !cr.company ? Object.assign({}, cr, { company: effCo }) : cr;
    await env.DB.prepare(
      'INSERT OR REPLACE INTO alert_rules (id, kind, payload_json, updated_at) VALUES (?1, ?2, ?3, ?4)'
    ).bind(cid, 'custom', JSON.stringify(toSaveRule), inTs).run();
    saved++;
  }
  if (saved > 0) {
    const canonAr = await loadCanonicalAlertRulesFromDb(env.DB);
    await patchMfgStoreSubDoc(env.DB, doc => {
      const baseAr = (doc.alertRules && typeof doc.alertRules === 'object') ? doc.alertRules : { overrides: {}, custom: [] };
      const custMap = new Map();
      for (const bc of (Array.isArray(baseAr.custom) ? baseAr.custom : [])) {
        if (bc && bc.id && !bc.deleted && !canonAr.deletedCustomIds.has(String(bc.id))) custMap.set(String(bc.id), bc);
      }
      for (const sc of canonAr.custom) {
        if (sc && sc.id) custMap.set(String(sc.id), sc);
      }
      doc.alertRules = {
        overrides: Object.assign({}, baseAr.overrides || {}, canonAr.overrides),
        custom: Array.from(custMap.values())
      };
    }, String((session && session.email) || ''));
    invalidateMapsUsageMemCache();
  }
  return jsonResponse({ ok: true, saved });
}

function normBioStaffKey(v) {
  return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeStaffBiometricsMap(rawMap, opts = {}) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
  const keepInvalid = Boolean(opts && opts.keepInvalid);
  for (const [rawSk, val] of Object.entries(rawMap)) {
    const nk = normBioStaffKey(rawSk).slice(0, 160);
    if (!nk) continue;
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      if (keepInvalid && !(nk in out)) out[nk] = val;
      continue;
    }
    const existing = out[nk];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      out[nk] = val;
      continue;
    }
    const candTs = String(val.updated_at || val.face_updated_at || '');
    const existTs = String(existing.updated_at || existing.face_updated_at || '');
    if (compareIsoTsMs(candTs, existTs) >= 0) {
      out[nk] = val;
    }
  }
  return out;
}

function canonicalizeStaffBioCompanyList(raw) {
  const cos = parseAllowedCompanies(raw).filter(c => c && c !== '*');
  const out = [];
  const seen = new Set();
  for (const c of cos) {
    const canon = canonicalizeCompanyName(c);
    if (canon && !seen.has(canon)) {
      seen.add(canon);
      out.push(canon);
    }
  }
  return out.join(', ');
}

async function loadProtectedAdminNormNames(db) {
  const out = new Set();
  if (!db) return out;
  try {
    const res = await db.prepare('SELECT id, full_name, role FROM users').all();
    for (const r of (res.results || [])) {
      if (!r) continue;
      const rStr = String(r.role || '').toLowerCase();
      const isProt = String(r.id || '') === 'u1' || String(r.id || '') === 'u2'
        || /owner|admin|super|manager|director/.test(rStr)
        || canManageUsersSeat({ sub: r.id, role: r.role });
      if (!isProt) continue;
      const nk = normBioStaffKey(r.full_name || '');
      if (nk) out.add(nk);
    }
  } catch (_) {}
  return out;
}

export async function handleStaffBiometrics(request, env, session, body) {
  if (!env || !env.DB) return jsonResponse({ ok: true, staff_biometrics: {} });
  if (!session) {
    if (isDemoHeader(request) && request.method === 'GET') return jsonResponse({ ok: true, demo: true, staff_biometrics: {} });
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  const restrictRls = !isOwnerOrFullGroupSession(session);
  if (request.method === 'GET') {
    const res = await env.DB.prepare('SELECT staff_key, company, payload_json FROM staff_biometrics').all();
    const out = {};
    for (const r of (res.results || [])) {
      const obj = safeJsonParse(r.payload_json, null);
      const nk = normBioStaffKey(r && r.staff_key).slice(0, 160);
      if (!nk || !obj) continue;
      const co = String(r.company || obj.company || '').trim();
      if (restrictRls && (!co || !canReadStaffBiometricCompany(session, co))) continue;
      const prev = out[nk];
      if (!prev || compareIsoTsMs(String(obj.updated_at || obj.face_updated_at || ''), String(prev.updated_at || prev.face_updated_at || '')) >= 0) {
        out[nk] = obj;
      }
    }
    return jsonResponse({ ok: true, staff_biometrics: out });
  }
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!canEnrolStaffBiometricsSession(session)) {
    return jsonResponse({ ok: false, error: 'Entry Operator, Supervisor, or Owner required to enroll biometrics.' }, 403);
  }
  const mapIn = {};
  if (body && body.key && body.entry) {
    const nk = normBioStaffKey(body.key).slice(0, 160);
    if (nk) mapIn[nk] = body.entry;
  } else if (body && body.staff_biometrics && typeof body.staff_biometrics === 'object') {
    for (const [k0, v0] of Object.entries(body.staff_biometrics)) {
      const nk = normBioStaffKey(k0).slice(0, 160);
      if (nk && v0 && typeof v0 === 'object') mapIn[nk] = v0;
    }
  }
  const protectedAdminNames = !isOwnerOrFullGroupSession(session)
    ? await loadProtectedAdminNormNames(env.DB)
    : null;
  let saved = 0;
  let blockedReason = '';
  for (const [sk, entry] of Object.entries(mapIn)) {
    if (!sk || !entry || typeof entry !== 'object') continue;
    if (protectedAdminNames && (protectedAdminNames.has(normBioStaffKey(sk)) || protectedAdminNames.has(normBioStaffKey(entry.name || '')))) {
      blockedReason = 'Entry Operators and single-BU Supervisors cannot modify Owner or protected Admin Face ID.';
      continue;
    }
    const co = canonicalizeStaffBioCompanyList(entry.company || '');
    if (restrictRls && (!co || !canWriteStaffBiometricCompany(session, co))) {
      blockedReason = 'Biometric update denied for companies outside your Business Unit scope.';
      continue;
    }
    const inTs = String(entry.updated_at || entry.face_updated_at || new Date().toISOString());
    const ex = await env.DB.prepare('SELECT updated_at, company FROM staff_biometrics WHERE staff_key = ?1').bind(sk).first();
    if (ex && restrictRls && (!ex.company || !canWriteStaffBiometricCompany(session, ex.company))) {
      blockedReason = 'Existing biometric record belongs to a Business Unit outside your scope.';
      continue;
    }
    if (ex && compareIsoTsMs(inTs, ex.updated_at || '') < 0) continue;
    const storedEntry = Object.assign({}, entry, {
      company: co,
      updated_at: inTs,
      face_updated_at: String(entry.face_updated_at || inTs)
    });
    await env.DB.prepare(
      'INSERT OR REPLACE INTO staff_biometrics (staff_key, company, payload_json, updated_at) VALUES (?1, ?2, ?3, ?4)'
    ).bind(sk, co, JSON.stringify(storedEntry), inTs).run();
    saved++;
  }
  if (saved === 0 && blockedReason && Object.keys(mapIn).length > 0) {
    return jsonResponse({ ok: false, error: blockedReason }, 403);
  }
  return jsonResponse({ ok: true, saved });
}

export async function handleKvDoc(request, env, session, docKey, responseProp, body) {
  if (!env || !env.DB) {
    if (request.method === 'GET') return jsonResponse({ ok: true, [responseProp]: null });
    return jsonResponse({ ok: false, error: 'Database unavailable' }, 503);
  }
  if (isDemoHeader(request) && request.method === 'GET') {
    return jsonResponse({ ok: true, demo: true, [responseProp]: null });
  }
  if (request.method !== 'GET' && isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  }
  if (!session) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).first();
    const parsedVal = row ? safeJsonParse(row.payload_json, null) : null;
    let outVal = parsedVal;
    if (docKey === 'work_schedules' && parsedVal) {
      outVal = scopeWorkSchedulesForSession(parsedVal, session);
    } else if (docKey === 'geo_config' && parsedVal) {
      const getGeoLookup = isOwnerOrFullGroupSession(session) ? null : await loadGeoEntityLookup(env.DB);
      outVal = scopeGeoConfigForSession(parsedVal, session, getGeoLookup);
    }
    return jsonResponse({ ok: true, [responseProp]: outVal });
  }
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  let effectiveSession = session;
  let geoAccess = null;
  let prevGeoDoc = null;
  const incoming = (body && (body[responseProp] || body.config || body.payload)) || body || {};
  const rejectGeo403 = async (errorMsg, target = {}) => {
    await recordGeoAuditEvent(env.DB, request, effectiveSession || session, {
      action: 'blocked_403',
      outcome: 'blocked_403',
      source: 'geo_config',
      industry: target.industry || 'manufacturing',
      company: target.company || firstGeoCompanyHint(incoming),
      target_type: target.target_type || 'geo_config',
      target_id: target.target_id || '',
      target_label: target.target_label || 'Geo Configuration',
      detail: Object.assign({ error: errorMsg }, target.detail || {})
    });
    return jsonResponse({ ok: false, error: errorMsg }, 403);
  };
  const isPlainObj = v => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const incomingObj = isPlainObj(incoming) ? incoming : {};
  if (docKey === 'geo_config') {
    geoAccess = await resolveGeoWriteAccess(env.DB, session);
    if (!geoAccess.canWriteGeo && !geoAccess.canEnterSitePin) {
      return await rejectGeo403('Map write privileges required.', { target_label: 'Map Settings' });
    }
    effectiveSession = geoAccess.effectiveSession || session;
  } else if (!(await resolveCanWriteWorkSchedules(env.DB, session))) {
    return jsonResponse({ ok: false, error: 'Schedule write privileges required.' }, 403);
  }
  const restrictKvRls = !isOwnerOrFullGroupSession(effectiveSession);
  const nowIso = new Date().toISOString();
  let toStore = incoming;
  if (docKey === 'geo_config') {
    const parseGeoKm = (v) => {
      if (v === undefined || v === null) return { ok: true, empty: true, km: null };
      if (typeof v === 'boolean' || Array.isArray(v)) return { ok: false };
      const rawKm = (typeof v === 'object') ? v.km : v;
      if (typeof rawKm === 'boolean' || typeof rawKm === 'object' || rawKm === undefined || rawKm === null || String(rawKm).trim() === '') {
        return { ok: false };
      }
      const km = Number(String(rawKm).trim());
      if (!Number.isFinite(km) || km < 0 || km > 5000) return { ok: false };
      return { ok: true, empty: false, km: Math.round(km * 100) / 100 };
    };
    const inHubs = isPlainObj(incomingObj.companyHubs) ? incomingObj.companyHubs : {};
    const inSites = isPlainObj(incomingObj.sites) ? incomingObj.sites : {};
    const inRegions = isPlainObj(incomingObj.regions) ? incomingObj.regions : {};
    const inPairs = isPlainObj(incomingObj.pairKmOverrides) ? incomingObj.pairKmOverrides : {};
    const inVerifiedRoutes = isPlainObj(incomingObj.verifiedRoutes) ? incomingObj.verifiedRoutes : {};
    const findFirstGeoPayloadErr = () => {
      if (!isPlainObj(body)) return 'Valid non-empty JSON object required.';
      if (Object.prototype.hasOwnProperty.call(body, 'config') && !isPlainObj(body.config)) return 'Invalid config object.';
      if (!isPlainObj(incoming)) return 'Valid JSON object payload required.';
      for (const v of Object.values(inHubs)) {
        if (v === undefined || v === null) continue;
        if (!isPlainObj(v)) return 'Invalid companyHubs payload.';
        const la = ('lat' in v && v.lat !== undefined) ? v.lat : v.latitude;
        const ln = ('lng' in v && v.lng !== undefined) ? v.lng : v.longitude;
        if (!isValidLatLngPair(la, ln)) return 'Invalid hub GPS coordinates.';
      }
      for (const v of Object.values(inSites)) {
        if (v === undefined || v === null) continue;
        if (!isPlainObj(v)) return 'Invalid site geo payload.';
        if (!validateRecordGpsCoords(v)) return 'Invalid site GPS coordinates.';
        const la = ('lat' in v && v.lat !== undefined) ? v.lat : v.latitude;
        const ln = ('lng' in v && v.lng !== undefined) ? v.lng : v.longitude;
        const hasCoordKey = ('lat' in v || 'latitude' in v || 'lng' in v || 'longitude' in v || 'lon' in v);
        const isCleared = Boolean(v._pinCleared || v.pin_cleared || v.pinCleared);
        if (hasCoordKey && !isCleared && !isValidLatLngPair(la, ln)) return 'Invalid site GPS coordinates.';
        if (!hasCoordKey && !isCleared && !String(v.region || '').trim()) return 'Invalid site geo payload.';
      }
      for (const v of Object.values(inRegions)) {
        if (v === undefined || v === null) continue;
        if (!isPlainObj(v)) return 'Invalid region geo payload.';
        if (!validateRecordGpsCoords(v)) return 'Invalid region coordinates or radius.';
        const rShape = String(v.shape_type || v.zone_type || '').trim().toLowerCase();
        if (rShape === 'circle') {
          const hasRad = ('radius_km' in v) && v.radius_km !== undefined && v.radius_km !== null && String(v.radius_km).trim() !== '';
          const rk = hasRad ? Number(String(v.radius_km).trim()) : NaN;
          if (!hasRad || !Number.isFinite(rk) || rk <= 0 || rk > 500) {
            return 'Circle region radius_km must be > 0 and <= 500.';
          }
        }
      }
      for (const v of Object.values(inPairs)) {
        if (v === undefined || v === null) continue;
        if (!parseGeoKm(v).ok) return 'Invalid route KM override value (must be 0 to 5000).';
      }
      for (const v of Object.values(inVerifiedRoutes)) {
        if (v === undefined || v === null) continue;
        if (!isPlainObj(v)) return 'Invalid verified route payload.';
        if ('km' in v && v.km !== undefined && v.km !== null && !parseGeoKm(v.km).ok) {
          return 'Invalid verified route KM value (must be 0 to 5000).';
        }
        if ('coordsLngLat' in v && v.coordsLngLat !== undefined && v.coordsLngLat !== null) {
          if (!Array.isArray(v.coordsLngLat) || v.coordsLngLat.length < 2 || v.coordsLngLat.length > 128) {
            return 'Invalid verified route coordinates (expected 2 to 128 [lng, lat] points).';
          }
          for (const pt of v.coordsLngLat) {
            if (!Array.isArray(pt) || pt.length < 2 || (typeof pt[0] !== 'number' && typeof pt[0] !== 'string') || (typeof pt[1] !== 'number' && typeof pt[1] !== 'string') || String(pt[0]).trim() === '' || String(pt[1]).trim() === '') {
              return 'Invalid verified route coordinate pair.';
            }
            const lng = Number(pt[0]);
            const lat = Number(pt[1]);
            if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -85 || lat > 85) {
              return 'Verified route coordinate out of bounds.';
            }
          }
        }
        if ('elevProfileM' in v && v.elevProfileM !== undefined && v.elevProfileM !== null) {
          if (!Array.isArray(v.elevProfileM) || v.elevProfileM.length < 2 || v.elevProfileM.length > 128) {
            return 'Invalid verified route elevation profile (expected 2 to 128 samples).';
          }
          if (!Array.isArray(v.coordsLngLat) || v.elevProfileM.length !== v.coordsLngLat.length) {
            return 'Verified route elevation profile must match coordinates length.';
          }
          for (const eVal of v.elevProfileM) {
            if ((typeof eVal !== 'number' && typeof eVal !== 'string') || String(eVal).trim() === '') {
              return 'Invalid verified route elevation value.';
            }
            const n = Number(eVal);
            if (!Number.isFinite(n) || n < -500 || n > 9000) {
              return 'Verified route elevation out of bounds (must be -500 to 9000 m).';
            }
          }
        }
      }
      return '';
    };
    const geoBad400 = findFirstGeoPayloadErr();

    const exRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).first();
    const prev = exRow ? safeJsonParse(exRow.payload_json, null) : null;
    prevGeoDoc = (prev && typeof prev === 'object') ? prev : {};
    const geoLookup = await loadGeoEntityLookup(env.DB);
    const prevDelCheck = (prev && prev._deletedKeys && typeof prev._deletedKeys === 'object') ? prev._deletedKeys : {};
    const inDelCheck = isPlainObj(incomingObj._deletedKeys) ? incomingObj._deletedKeys : {};
    const describeBucketTarget = (bucket, k, val) => {
      const split = splitGeoBucketKey(k, val, 'manufacturing');
      const obj = isPlainObj(val) ? val : {};
      const co = canonicalizeCompanyName(obj.company || obj.resort || obj.entity || (bucket === 'companyHubs' ? split.bodyStr : '')) || '';
      const tt = bucket === 'companyHubs' ? 'hub' : bucket === 'sites' ? 'site' : bucket === 'regions' ? 'region' : bucket === 'pairKmOverrides' ? 'pair_km' : bucket === 'verifiedRoutes' ? 'verified_route' : 'geo_config';
      return {
        industry: split.indKey || 'manufacturing',
        company: co,
        target_type: tt,
        target_id: String(obj.id || k || ''),
        target_label: String(obj.name || split.bodyStr || k || bucket)
      };
    };

    if (restrictKvRls) {
      for (const bucket of GEO_RL_BUCKETS) {
        const prevBucket = (prev && prev[bucket] && typeof prev[bucket] === 'object') ? prev[bucket] : {};
        const inBucket = isPlainObj(incomingObj[bucket]) ? incomingObj[bucket] : {};
        for (const [bkKey, bkVal] of Object.entries(inBucket)) {
          const hasPrev = Object.prototype.hasOwnProperty.call(prevBucket, bkKey) && prevBucket[bkKey] != null;
          const changed = !hasPrev || stableRowSig(prevBucket[bkKey]) !== stableRowSig(bkVal);
          if (changed) {
            const canInc = canAccessGeoBucketEntry(effectiveSession, bucket, bkKey, bkVal, geoLookup);
            const canPrev = !hasPrev || canAccessGeoBucketEntry(effectiveSession, bucket, bkKey, prevBucket[bkKey], geoLookup);
            if (!canInc || !canPrev) {
              return await rejectGeo403(`Row-level security: cannot modify another entity geo configuration (${bucket}).`, describeBucketTarget(bucket, bkKey, bkVal || prevBucket[bkKey]));
            }
          }
        }
      }
      for (const [dk, dTs] of Object.entries(inDelCheck)) {
        const sDk = String(dk || '');
        const idx = sDk.indexOf(':');
        if (idx > 0) {
          const bucket = sDk.slice(0, idx);
          const entryKey = sDk.slice(idx + 1);
          const prevBucket = (prev && prev[bucket] && typeof prev[bucket] === 'object') ? prev[bucket] : {};
          const prevVal = Object.prototype.hasOwnProperty.call(prevBucket, entryKey) ? prevBucket[entryKey] : null;
          if (GEO_RL_BUCKETS.includes(bucket) && String(prevDelCheck[dk] || '') !== String(dTs || '') && !canAccessGeoBucketEntry(effectiveSession, bucket, entryKey, prevVal, geoLookup)) {
            return await rejectGeo403(`Row-level security: cannot delete another entity geo configuration (${bucket}).`, describeBucketTarget(bucket, entryKey, prevVal));
          }
        }
      }
    }

    if (!geoAccess.canWriteGeo) {
      const actorEm = String(effectiveSession.email || '').trim().toLowerCase();
      for (const [dk, dTs] of Object.entries(inDelCheck)) {
        if (String(prevDelCheck[dk] || '') !== String(dTs || '')) {
          const sDk = String(dk || '');
          const idx = sDk.indexOf(':');
          const b = idx > 0 ? sDk.slice(0, idx) : 'geo_config';
          const ek = idx > 0 ? sDk.slice(idx + 1) : sDk;
          return await rejectGeo403('Geo write permission required to remove pins, regions, or KM overrides.', describeBucketTarget(b, ek, prev && prev[b] ? prev[b][ek] : null));
        }
      }
      const prevHubs = (prev && prev.companyHubs && typeof prev.companyHubs === 'object') ? prev.companyHubs : {};
      for (const [k, v] of Object.entries(inHubs)) {
        if (v === undefined || v === null) continue;
        if (!(k in prevHubs) || stableRowSig(prevHubs[k]) !== stableRowSig(v)) {
          return await rejectGeo403('Geo write permission required to move or create company hubs.', describeBucketTarget('companyHubs', k, v));
        }
      }
      const prevPairs = (prev && prev.pairKmOverrides && typeof prev.pairKmOverrides === 'object') ? prev.pairKmOverrides : {};
      for (const [k, v] of Object.entries(inPairs)) {
        if (v === undefined || v === null) continue;
        if (!(k in prevPairs) || stableRowSig(prevPairs[k]) !== stableRowSig(v)) {
          return await rejectGeo403('Geo write permission required to edit route KM overrides.', describeBucketTarget('pairKmOverrides', k, v));
        }
      }
      const prevVerifiedRoutes = (prev && prev.verifiedRoutes && typeof prev.verifiedRoutes === 'object') ? prev.verifiedRoutes : {};
      for (const [k, v] of Object.entries(inVerifiedRoutes)) {
        if (v === undefined || v === null) continue;
        if (!(k in prevVerifiedRoutes) || stableRowSig(prevVerifiedRoutes[k]) !== stableRowSig(v)) {
          return await rejectGeo403('Geo write permission required to verify or modify road routes.', describeBucketTarget('verifiedRoutes', k, v));
        }
      }
      const prevPairTs = (prev && prev._pairKmTs && typeof prev._pairKmTs === 'object') ? prev._pairKmTs : {};
      const inPairTsCheck = isPlainObj(incomingObj._pairKmTs) ? incomingObj._pairKmTs : {};
      for (const [k, v] of Object.entries(inPairTsCheck)) {
        if (String(prevPairTs[k] || '') !== String(v || '')) {
          return await rejectGeo403('Geo write permission required to edit route KM timestamps.', describeBucketTarget('pairKmOverrides', k, v));
        }
      }
      const prevSites = (prev && prev.sites && typeof prev.sites === 'object') ? prev.sites : {};
      for (const [k, rawV] of Object.entries(inSites)) {
        if (rawV === undefined || rawV === null) continue;
        const v = isPlainObj(rawV) ? rawV : {};
        if (v._pinCleared || v.pin_cleared || v.pinCleared) {
          return await rejectGeo403('Geo write permission required to clear site pins.', describeBucketTarget('sites', k, rawV));
        }
        const la = normGpsCoord(('lat' in v && v.lat !== undefined) ? v.lat : v.latitude, 90);
        const ln = normGpsCoord(('lng' in v && v.lng !== undefined) ? v.lng : v.longitude, 180);
        const hasValidIncPin = la !== null && ln !== null && !(Math.abs(la) < 1e-4 && Math.abs(ln) < 1e-4);
        const split = splitGeoBucketKey(k, v, 'Manufacturing');
        const dbHits = lookupGeoSitesForBucketKey(geoLookup, split.indKey, split.bodyStr, split.hasIndPrefix, [v.name, v.id]);
        const matchedPrev = findMatchingPrevSiteEntries(prevSites, k, v, dbHits);
        if (matchedPrev.length === 1 && matchedPrev[0][0] === k && stableRowSig(matchedPrev[0][1]) === stableRowSig(rawV)) {
          continue;
        }
        for (const [pk, prevS] of matchedPrev) {
          if (pk === k && stableRowSig(prevS) === stableRowSig(rawV)) continue;
          if (!prevS || typeof prevS !== 'object' || prevS._pinCleared || prevS.pin_cleared || prevS.pinCleared) {
            return await rejectGeo403('Geo write permission required to modify existing pinned sites.', describeBucketTarget('sites', k, rawV));
          }
          const [pLa, pLn] = normalizedGpsPair(prevS, ('lat' in prevS) ? 'lat' : 'latitude', ('lng' in prevS) ? 'lng' : 'longitude');
          if (pLa !== null || pLn !== null) {
            return await rejectGeo403('Geo write permission required to modify existing pinned sites.', describeBucketTarget('sites', k, rawV));
          }
          if (!hasValidIncPin) {
            return await rejectGeo403('Geo write permission required to modify existing unpinned site entries without adding a valid pin.', describeBucketTarget('sites', k, rawV));
          }
          for (const mf of ['company', 'site_category', 'name', 'region']) {
            const pm = String(prevS[mf] || '').trim();
            if (!pm) continue;
            const nm = String(v[mf] || '').trim();
            if (nm.toLowerCase() !== pm.toLowerCase()) {
              return await rejectGeo403(`Geo write permission required to modify existing site metadata (${mf}).`, describeBucketTarget('sites', k, rawV));
            }
          }
        }
        const incDesc = describeGeoSiteEntry(k, v);
        const dbCats = new Set(dbHits.map(d => d && d.siteCategory).filter(Boolean));
        const hasDbTwin = dbCats.has('customer') && dbCats.has('supplier');
        for (const dbSite of dbHits) {
          if (hasDbTwin && incDesc.cat && dbSite.siteCategory && dbSite.siteCategory !== incDesc.cat) continue;
          if (dbSite.pinCleared) {
            return await rejectGeo403('Geo write permission required to re-pin a cleared site.', describeBucketTarget('sites', k, rawV));
          }
          if (dbSite.hasValidPin) {
            const sameCoords = (la !== null && ln !== null && Math.abs(dbSite.lat - la) < 1e-5 && Math.abs(dbSite.lng - ln) < 1e-5);
            const sameActor = Boolean(actorEm && (dbSite.modifiedBy === actorEm || dbSite.enteredBy === actorEm));
            const recent = isRecentGeoTimestamp(dbSite.modifiedAt || dbSite.enteredAt);
            if (!sameCoords || !(sameActor || recent)) {
              return await rejectGeo403('Geo write permission required to re-pin an already pinned site.', describeBucketTarget('sites', k, rawV));
            }
          }
          const dbRaw = (dbSite.raw && typeof dbSite.raw === 'object') ? dbSite.raw : {};
          for (const mf of ['company', 'site_category', 'name', 'region']) {
            if (mf === 'site_category' && v._seedCatAuto) continue;
            const pm = String((mf === 'site_category' ? dbSite.siteCategory : '') || dbRaw[mf] || dbSite[mf] || '').trim();
            const nm = String(v[mf] || '').trim();
            if (pm && nm && nm.toLowerCase() !== pm.toLowerCase()) {
              return await rejectGeo403(`Geo write permission required to modify existing site metadata (${mf}).`, describeBucketTarget('sites', k, rawV));
            }
          }
        }
      }
      const prevRegions = (prev && prev.regions && typeof prev.regions === 'object') ? prev.regions : {};
      for (const [k, rawV] of Object.entries(inRegions)) {
        if (rawV === undefined || rawV === null) continue;
        const v = isPlainObj(rawV) ? rawV : {};
        const matchedPrevRegs = findMatchingPrevRegionEntries(prevRegions, k, v);
        if (matchedPrevRegs.length > 0) {
          if (matchedPrevRegs.length === 1 && matchedPrevRegs[0][0] === k && stableRowSig(matchedPrevRegs[0][1]) === stableRowSig(rawV)) {
            continue;
          }
          return await rejectGeo403('Geo write permission required to modify existing regions.', describeBucketTarget('regions', k, rawV));
        }
        const split = splitGeoBucketKey(k, v, 'Manufacturing');
        const dbHits = lookupGeoRegionsForBucketKey(geoLookup, split.indKey, split.bodyStr, split.hasIndPrefix, [v.name, v.id]);
        for (const dbReg of dbHits) {
          if (hasRegionZoneMutation(dbReg.raw, v, { ignoreAbsentDistanceKm: true })) {
            return await rejectGeo403('Geo write permission required to modify an existing region zone.', describeBucketTarget('regions', k, rawV));
          }
          if (dbReg.hasShape) {
            const sameActor = Boolean(actorEm && (dbReg.enteredBy === actorEm || dbReg.modifiedBy === actorEm));
            const recent = isRecentGeoTimestamp(dbReg.enteredAt || dbReg.modifiedAt);
            if (!(sameActor || recent)) {
              return await rejectGeo403('Geo write permission required to modify an existing region zone.', describeBucketTarget('regions', k, rawV));
            }
          }
        }
      }
    }
    const shChk = checkRequestShellVer(request);
    if (!shChk.ok) return shChk.response;
    if (geoBad400) return jsonResponse({ ok: false, error: geoBad400 }, 400);
    // Merge happens authoritatively inside upsertGeoConfigWithCas below using fresh CAS rev state.
  } else if (docKey === 'work_schedules') {
    const reqOp = String((body && body.op) || '').trim();
    const isDelOp = reqOp === 'delete_shift' || reqOp === 'delete_policy_group';
    if (body && Object.prototype.hasOwnProperty.call(body, 'work_schedules') && (!body.work_schedules || typeof body.work_schedules !== 'object' || Array.isArray(body.work_schedules))) {
      return jsonResponse({ ok: false, error: 'Invalid work_schedules payload.' }, 400);
    }
    const wsIn = (body && body.work_schedules && typeof body.work_schedules === 'object')
      ? body.work_schedules
      : (isDelOp ? {} : incoming);
    if (!wsIn || typeof wsIn !== 'object' || (!isDelOp && !Array.isArray(wsIn.shiftTypes) && !wsIn.staffRules && !Array.isArray(wsIn.policyGroups) && !wsIn.companyPolicyDefaults)) {
      return jsonResponse({ ok: false, error: 'Invalid work_schedules payload.' }, 400);
    }
    const exRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).first();
    const prevWs = (exRow && safeJsonParse(exRow.payload_json, null)) || { shiftTypes: [], policyGroups: [], companyPolicyDefaults: {}, staffRules: {} };
    if (reqOp === 'upsert_staff_rule' && staffRuleKeyCompanyMismatch(body && body.key, body && body.item)) {
      return jsonResponse({ ok: false, error: 'Row-level security: staff rule key company does not match record company.' }, 403);
    }
    if (isDelOp && !String((body && body.id) || '').trim()) {
      return jsonResponse({ ok: false, error: 'Record id is required.' }, 400);
    }
    let reqDaytimeShiftId = '';
    let reqDaytimeCos = [];
    if (reqOp === 'set_company_daytime_shift') {
      reqDaytimeShiftId = String((body && body.shift_id) || '').trim();
      if (!reqDaytimeShiftId) {
        return jsonResponse({ ok: false, error: 'Shift selection is required.' }, 400);
      }
      const rawDtCos = Array.isArray(body && body.companies)
        ? body.companies
        : ((body && body.company) ? [body.company] : []);
      reqDaytimeCos = rawDtCos.map(c => String(c || '').trim()).filter(Boolean);
      if (!reqDaytimeCos.length) {
        return jsonResponse({ ok: false, error: 'Company scope is required.' }, 400);
      }
    }
    if (restrictKvRls) {
      if (reqOp === 'upsert_policy_group' || reqOp === 'delete_policy_group' || reqOp === 'reorder_policy_groups') {
        return jsonResponse({ ok: false, error: 'Row-level security: Owner required to modify global policy groups.' }, 403);
      }
      if (body && body.company) {
        const bCo = String(body.company || '').trim();
        if (/^all(\s+(bus|companies))?$/i.test(bCo) || !canAccessCompany(session, bCo)) {
          return jsonResponse({ ok: false, error: 'Row-level security: company is outside your assigned entities.' }, 403);
        }
      }
      if (Array.isArray(body && body.companies)) {
        for (const cItem of body.companies) {
          const cStr = String(cItem || '').trim();
          if (!cStr || /^all(\s+(bus|companies))?$/i.test(cStr) || !canAccessCompany(session, cStr)) {
            return jsonResponse({ ok: false, error: 'Row-level security: company list includes an entity outside your assigned scope.' }, 403);
          }
        }
      }
      if (body && body.item && typeof body.item === 'object') {
        let itCo = String(body.item.company || '').trim();
        if (!itCo && reqOp === 'upsert_staff_rule' && String(body.key || '').includes('|')) {
          itCo = String(body.key).split('|', 1)[0].trim();
        }
        if (itCo && (/^all(\s+(bus|companies))?$/i.test(itCo) || !canAccessCompany(session, itCo))) {
          return jsonResponse({ ok: false, error: 'Row-level security: cannot modify schedule record outside your assigned scope.' }, 403);
        }
      }
      if (reqOp === 'delete_shift') {
        const delId = String((body && body.id) || '').trim();
        const delCo = String((body && body.company) || '').trim();
        if (delCo && (/^all(\s+(bus|companies))?$/i.test(delCo) || !canAccessCompany(session, delCo))) {
          return jsonResponse({ ok: false, error: 'Row-level security: cannot delete shift schedule outside your assigned entities.' }, 403);
        }
        const prevShiftsAll = Array.isArray(prevWs.shiftTypes) ? prevWs.shiftTypes : [];
        const delCoCanon = delCo ? canonEntityKey(delCo) : '';
        const isSpecificCo = Boolean(delCoCanon && !/^all(\s+(bus|companies))?$/i.test(delCo));
        for (const exS of prevShiftsAll) {
          if (!exS || !delId || (String(exS.id || '').trim() !== delId && String(exS.shift_code || '').trim() !== delId)) continue;
          const exCo = String(exS.company || '').trim();
          if (isSpecificCo && (!exCo || /^all(\s+(bus|companies))?$/i.test(exCo) || canonEntityKey(exCo) !== delCoCanon)) {
            continue;
          }
          if (!exCo || /^all(\s+(bus|companies))?$/i.test(exCo) || !canAccessCompany(session, exCo)) {
            return jsonResponse({ ok: false, error: 'Row-level security: cannot delete cross-entity shift schedule.' }, 403);
          }
        }
      }
      if (Array.isArray(wsIn.policyGroups)) {
        const prevPgById = new Map((Array.isArray(prevWs.policyGroups) ? prevWs.policyGroups : []).filter(g => g && g.id).map(g => [String(g.id), g]));
        for (const ng of wsIn.policyGroups) {
          if (!ng || !ng.id) continue;
          const pg = prevPgById.get(String(ng.id));
          if (!pg || stableRowSig(pg) !== stableRowSig(ng)) {
            return jsonResponse({ ok: false, error: 'Row-level security: Owner required to modify global policy groups.' }, 403);
          }
        }
      }
      const prevDefs = prevWs.companyPolicyDefaults || {};
      const prevDefsByLower = new Map();
      for (const [pk, pv] of Object.entries(prevDefs)) {
        const lk = String(pk || '').trim().toLowerCase();
        if (lk && !prevDefsByLower.has(lk)) prevDefsByLower.set(lk, pv);
      }
      const nextDefs = wsIn.companyPolicyDefaults || {};
      for (const [ck, nv] of Object.entries(nextDefs)) {
        const nvCo = nv && typeof nv === 'object' ? String(nv.company || '').trim() : '';
        const mismatchDefCo = Boolean(nvCo && canonEntityKey(nvCo) !== canonEntityKey(ck));
        const prevDefMatch = prevDefs[ck] !== undefined ? prevDefs[ck] : prevDefsByLower.get(String(ck || '').trim().toLowerCase());
        if ((!canAccessCompany(session, ck) || mismatchDefCo) && stableRowSig(prevDefMatch) !== stableRowSig(nv)) {
          return jsonResponse({ ok: false, error: 'Row-level security: cannot modify another entity policy default.' }, 403);
        }
      }
      const prevShifts = Array.isArray(prevWs.shiftTypes) ? prevWs.shiftTypes : [];
      const nextShifts = Array.isArray(wsIn.shiftTypes) ? wsIn.shiftTypes : [];
      const shiftKeyFn = s => `${canonEntityKey((s && s.company) || 'All BUs') || 'all bus'}|${String((s && (s.id || s.shift_code)) || '').trim().toLowerCase()}`;
      const prevShiftByKey = new Map(prevShifts.filter(s => s && (s.id || s.shift_code)).map(s => [shiftKeyFn(s), s]));
      for (const ns of nextShifts) {
        if (!ns || !(ns.id || ns.shift_code)) continue;
        const nsCo = String(ns.company || '').trim();
        if (!nsCo || /^all(\s+(bus|companies))?$/i.test(nsCo) || !canAccessCompany(session, nsCo)) {
          const ps = prevShiftByKey.get(shiftKeyFn(ns));
          if (!ps || stableRowSig(ps) !== stableRowSig(ns)) {
            return jsonResponse({ ok: false, error: 'Row-level security: cannot modify cross-entity shift schedules.' }, 403);
          }
        }
      }
      const prevRules = prevWs.staffRules || {};
      const nextRules = wsIn.staffRules || {};
      for (const [rk, nr] of Object.entries(nextRules)) {
        const pr = prevRules[rk];
        const prevCo = String((pr && pr.company) || '').trim();
        const keyBar = String(rk || '').indexOf('|');
        const keyCo = keyBar > 0 ? String(rk).slice(0, keyBar).trim() : '';
        const nextCo = String((nr && nr.company) || '').trim();
        if (staffRuleKeyCompanyMismatch(rk, nr)) {
          // Cross-entity target or existing inaccessible rule still returns 403; own-entity mismatched rows drop silently in merge.
          if (((pr && (!prevCo || !canAccessCompany(session, prevCo))) || (keyCo && !canAccessCompany(session, keyCo)) || (nextCo && !canAccessCompany(session, nextCo))) && stableRowSig(pr) !== stableRowSig(nr)) {
            return jsonResponse({ ok: false, error: 'Row-level security: cannot modify cross-entity staff rules.' }, 403);
          }
          continue;
        }
        const co = nextCo || prevCo;
        const isBareKey = !String(rk || '').includes('|');
        if ((!co || !canAccessCompany(session, co) || (pr && (!prevCo || !canAccessCompany(session, prevCo))) || isBareKey) && stableRowSig(pr) !== stableRowSig(nr)) {
          return jsonResponse({ ok: false, error: 'Row-level security: cannot modify cross-entity staff rules.' }, 403);
        }
      }
    }
    let mergeWsIn = wsIn;
    if (reqOp === 'delete_shift' || reqOp === 'delete_policy_group') {
      const delId = String((body && body.id) || '').trim();
      if (delId) {
        const arrKey = reqOp === 'delete_policy_group' ? 'policyGroups' : 'shiftTypes';
        const prevArr = Array.isArray(prevWs[arrKey]) ? prevWs[arrKey] : [];
        const itemIn = (body && body.item && typeof body.item === 'object') ? body.item : null;
        const reqCoRaw = String((body && body.company) || (itemIn && itemIn.company) || '').trim();
        const reqCoCanon = reqCoRaw ? canonEntityKey(reqCoRaw) : '';
        const matchesDel = (x) => {
          if (!x || typeof x !== 'object') return false;
          const idX = String(x.id || '').trim();
          const scX = String(x.shift_code || '').trim();
          const matchedId = reqOp === 'delete_shift'
            ? (idX === delId || scX === delId)
            : (idX === delId);
          if (!matchedId) return false;
          if (reqOp !== 'delete_shift' || !reqCoCanon) return true;
          const xCo = String(x.company || '').trim();
          return !xCo || canonEntityKey(xCo) === reqCoCanon;
        };
        const prevMatches = prevArr.filter(matchesDel);
        const prevMatch = prevMatches[0] || null;
        const delCo = String(reqCoRaw || (prevMatch && prevMatch.company) || '').trim();
        if (reqOp === 'delete_shift' && !delCo) {
          return jsonResponse({ ok: false, error: 'Company is required when deleting a shift type' }, 400);
        }
        if (restrictKvRls) {
          const isSpecificReqCo = Boolean(reqCoCanon && !/^all(\s+(bus|companies))?$/i.test(reqCoRaw));
          for (const pm of prevMatches) {
            const pmCo = String(pm.company || '').trim();
            if (reqOp === 'delete_shift' && isSpecificReqCo && (!pmCo || /^all(\s+(bus|companies))?$/i.test(pmCo) || canonEntityKey(pmCo) !== reqCoCanon)) {
              continue;
            }
            if (pmCo && !canAccessCompany(session, pmCo)) {
              return jsonResponse({ ok: false, error: 'Row-level security: cannot delete another entity record.' }, 403);
            }
          }
          if (delCo && !canAccessCompany(session, delCo)) {
            return jsonResponse({ ok: false, error: 'Row-level security: cannot delete another entity record.' }, 403);
          }
          if (reqOp === 'delete_policy_group' && !delCo && !(prevMatch && prevMatch.company)) {
            return jsonResponse({ ok: false, error: 'Row-level security: Owner or Full Access required to delete shared policy group.' }, 403);
          }
        }
        const maxPrevMs = prevMatches.reduce((mx, pm) => {
          const ms = Date.parse(String((pm && pm.updated_at) || ''));
          return Number.isFinite(ms) && ms > mx ? ms : mx;
        }, 0);
        const prevTs = String((prevMatch && prevMatch.updated_at) || '');
        const minNextIso = new Date(Math.max(Date.now(), maxPrevMs ? maxPrevMs + 1000 : 0)).toISOString();
        const inTs = String((itemIn && itemIn.updated_at) || '');
        const inMs = inTs ? Date.parse(inTs) : NaN;
        const tombTs = (inTs && ((Number.isFinite(inMs) && maxPrevMs > 0) ? (inMs >= maxPrevMs) : (!prevTs || tsCmp(inTs, prevTs) >= 0))) ? inTs : minNextIso;
        const resolvedId = String((prevMatch && prevMatch.id) || (itemIn && itemIn.id) || delId).trim();
        const tomb = Object.assign({}, prevMatch || {}, itemIn || {}, {
          id: resolvedId,
          voided: true,
          updated_at: tombTs
        });
        if (reqOp === 'delete_shift') {
          if (!tomb.shift_code) tomb.shift_code = delId;
          if (!tomb.company) tomb.company = delCo;
        } else if (delCo && !tomb.company) {
          tomb.company = delCo;
        }
        const baseArr = Array.isArray(wsIn[arrKey]) ? wsIn[arrKey].slice() : [];
        const existingIdx = baseArr.findIndex(matchesDel);
        if (existingIdx >= 0) baseArr[existingIdx] = Object.assign({}, baseArr[existingIdx], tomb);
        else baseArr.push(tomb);
        mergeWsIn = Object.assign({}, wsIn, { [arrKey]: baseArr });
      }
    }
    toStore = mergeWorkSchedulesDocs(prevWs, mergeWsIn, session, restrictKvRls);
    const floorErr = checkWorkScheduleMinFloors(toStore, String((body && body.company) || (body && body.item && body.item.company) || ''));
    if (floorErr) {
      return jsonResponse({ ok: false, error: floorErr }, 400);
    }
    if (reqOp === 'set_company_daytime_shift') {
      const reqShLower = reqDaytimeShiftId.toLowerCase();
      for (const sx of (toStore.shiftTypes || [])) {
        if (!sx || !sx.voided) continue;
        const sxId = String(sx.id || sx.shift_code || '').trim().toLowerCase();
        if (sxId !== reqShLower) continue;
        const sxCo = String(sx.company || '').trim();
        for (const rc of reqDaytimeCos) {
          if (!sxCo || /^all(\s+(bus|companies))?$/i.test(sxCo) || canonEntityKey(sxCo) === canonEntityKey(rc)) {
            return jsonResponse({ ok: false, error: 'Selected work shift is inactive or deleted.' }, 400);
          }
        }
      }
    }
  }
  if (docKey === 'geo_config') {
    const mergeIncomingGeo = (basePrev) => {
      if (!(incoming && typeof incoming === 'object')) return incoming;
      const prevBase = (basePrev && typeof basePrev === 'object') ? basePrev : {};
      const merged = {
        companyHubs: Object.assign({}, prevBase.companyHubs || {}),
        regions: Object.assign({}, prevBase.regions || {}),
        sites: Object.assign({}, prevBase.sites || {}),
        pairKmOverrides: Object.assign({}, prevBase.pairKmOverrides || {}),
        verifiedRoutes: Object.assign({}, prevBase.verifiedRoutes || {}),
        _pairKmTs: Object.assign({}, prevBase._pairKmTs || {}),
        _deletedKeys: Object.assign({}, prevBase._deletedKeys || {}),
        updatedAt: nowIso
      };
      const inDel = (incoming._deletedKeys && typeof incoming._deletedKeys === 'object') ? incoming._deletedKeys : {};
      const inPairTs = (incoming._pairKmTs && typeof incoming._pairKmTs === 'object') ? incoming._pairKmTs : {};
      for (const [dk, dTs] of Object.entries(inDel)) {
        const tsStr = String(dTs || '');
        if (tsStr && (!merged._deletedKeys[dk] || tsCmp(tsStr, merged._deletedKeys[dk]) > 0)) {
          merged._deletedKeys[dk] = tsStr;
        }
      }
      for (const bucket of ['companyHubs', 'regions', 'sites', 'pairKmOverrides', 'verifiedRoutes']) {
        const src = (incoming[bucket] && typeof incoming[bucket] === 'object') ? incoming[bucket] : {};
        for (const [k, nxt] of Object.entries(src)) {
          if (nxt === undefined || nxt === null) continue;
          const dk = `${bucket}:${k}`;
          const cur = merged[bucket][k];
          const curTs = (cur && typeof cur === 'object' && cur.updated_at) || (bucket === 'pairKmOverrides' && merged._pairKmTs[k]) || '';
          const nxtItemTs = (nxt && typeof nxt === 'object' && nxt.updated_at) || (bucket === 'pairKmOverrides' && inPairTs[k]) || '';
          const nxtTs = nxtItemTs || (cur === undefined ? (incoming.updatedAt || nowIso) : '');
          const delTs = String(merged._deletedKeys[dk] || '');
          if (delTs && (!nxtTs || tsCmp(delTs, nxtTs) > 0)) continue;
          if (cur === undefined || !curTs || (nxtTs && tsCmp(nxtTs, curTs) >= 0)) {
            merged[bucket][k] = nxt;
            if (bucket === 'pairKmOverrides' && nxtTs) merged._pairKmTs[k] = nxtTs;
            delete merged._deletedKeys[dk];
          }
        }
      }
      for (const [dk, dTs] of Object.entries(merged._deletedKeys)) {
        const delTs = String(dTs || '');
        const idx = dk.indexOf(':');
        if (!delTs || idx <= 0) continue;
        const bucket = dk.slice(0, idx);
        const k = dk.slice(idx + 1);
        if (!merged[bucket]) continue;
        const cur = merged[bucket][k];
        const curTs = (cur && typeof cur === 'object' && cur.updated_at) || (bucket === 'pairKmOverrides' && merged._pairKmTs[k]) || '';
        if (!curTs || tsCmp(delTs, curTs) >= 0) {
          delete merged[bucket][k];
          if (bucket === 'pairKmOverrides') delete merged._pairKmTs[k];
        }
      }
      return merged;
    };
    const casRes = await upsertGeoConfigWithCas(env.DB, (prevDocCas) => mergeIncomingGeo(prevDocCas), nowIso);
    if (!casRes.ok) {
      return jsonResponse({ ok: false, error: casRes.error || 'Concurrent geo_config write conflict; please retry.' }, casRes.status || 409);
    }
    toStore = casRes.doc;
    prevGeoDoc = casRes.prevDoc || prevGeoDoc;
    try {
      await auditGeoConfigDiff(env.DB, request, effectiveSession || session, prevGeoDoc || {}, toStore);
    } catch (_) {}
    return jsonResponse({ ok: true, saved: true, updated_at: nowIso });
  }
  await env.DB.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
     VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
  ).bind(docKey, JSON.stringify(toStore), nowIso).run();
  if (docKey === 'work_schedules') {
    await patchMfgStoreSubDoc(env.DB, doc => {
      doc.workSchedules = mergeWorkSchedulesDocs(doc.workSchedules || {}, toStore, null, false);
    }, String((session && session.email) || ''));
  }
  return jsonResponse({ ok: true, saved: true, updated_at: nowIso });
}

// Owner-only notice documents in edge_kv_store (doc_key = response key); /api/sync neither serves nor patches them.
export const OWNER_NOTICE_DOCS = Object.freeze(['cashflow_behind', 'source_behind', 'changed_entries']);
export function isOwnerNoticeDoc(docKey) {
  return OWNER_NOTICE_DOCS.includes(String(docKey || ''));
}

export async function handleCashflowBehind(request, env, session, body, rawBytes = 0, bodyMeta = null, docKey = 'cashflow_behind') {
  const noticeKey = isOwnerNoticeDoc(docKey) ? String(docKey) : 'cashflow_behind';
  const isStrictOwner = Boolean(session && /\bowner\b/i.test(String(session.role || '')));
  if (request.method === 'GET') {
    if (isDemoHeader(request)) return jsonResponse({ ok: true, demo: true, [noticeKey]: null });
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    if (!isStrictOwner) return jsonResponse({ ok: false, error: 'Owner permissions required.' }, 403);
    if (!env || !env.DB) return jsonResponse({ ok: true, [noticeKey]: null });
    const row = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(noticeKey).first();
    return jsonResponse({ ok: true, [noticeKey]: row ? safeJsonParse(row.payload_json, null) : null });
  }
  if (request.method === 'POST') {
    if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    if (!isStrictOwner) return jsonResponse({ ok: false, error: 'Owner permissions required.' }, 403);
    const clen = Number(request.headers.get('Content-Length') || 0);
    if (clen > 32768 || Number(rawBytes || 0) > 32768) {
      return jsonResponse({ ok: false, error: 'Notice payload exceeds 32 KB limit.' }, 413);
    }
    if (bodyMeta && (bodyMeta.parseError || bodyMeta.emptyBody)) {
      return jsonResponse({ ok: false, error: 'Valid non-empty JSON body required.' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, error: `Invalid ${noticeKey} payload.` }, 400);
    }
    const hasWrapper = Object.prototype.hasOwnProperty.call(body, noticeKey);
    const incoming = hasWrapper ? body[noticeKey] : body;
    const validObj = incoming && typeof incoming === 'object' && !Array.isArray(incoming) &&
      typeof incoming.status === 'string' && incoming.status.trim().length > 0;
    if (!(incoming === null && hasWrapper) && !validObj) {
      return jsonResponse({ ok: false, error: `Invalid ${noticeKey} payload.` }, 400);
    }
    const rawJson = JSON.stringify(incoming);
    if (new TextEncoder().encode(rawJson).length > 32768) {
      return jsonResponse({ ok: false, error: 'Notice payload exceeds 32 KB limit.' }, 413);
    }
    if (!env || !env.DB) return jsonResponse({ ok: false, error: 'D1 not bound' }, 503);
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
       VALUES (?1, ?2, ?3, 1)
       ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
    ).bind(noticeKey, rawJson, nowIso).run();
    return jsonResponse({ ok: true, saved: true, updated_at: nowIso });
  }
  return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
}

// ---- Sync health: row sync and the row store (owner 2026-11-28) ----------------------------------------------------
// Two things could go wrong without anyone knowing: partial answers switch themselves off for every device after one
// failed comparison (row_sync.js), and the per-entry rows could stop matching the stored document (row_store.js).
// GET /api/row_store tells the Owner; POST { action: 'reset' } clears the counters, which puts partial answers back
// on and starts their comparisons again. The other actions change how the store is kept and are for the build
// scripts only (a build ticket): 'check', 'rows_on', 'rows_off', 'cutover', 'restore_document'.
const ROW_STORE_APPLY_NOTICE_AT = 5;

async function readRowStoreHealth(db) {
  let meta = null;
  let state = null;
  let head = null;
  try {
    meta = await db.prepare(
      'SELECT mode, rev, audit_ok, audit_bad, audit_note FROM store_row_meta WHERE doc_key = ?1'
    ).bind('mfg_web_store').first();
  } catch (_) { meta = null; }
  try { state = await readRowStoreState(db); } catch (_) { state = null; }
  try {
    head = await db.prepare(
      'SELECT substr(payload_json, 1, 400) AS p, updated_at FROM edge_kv_store WHERE doc_key = ?1'
    ).bind('mfg_web_store').first();
  } catch (_) { head = null; }
  const rowsAreMaster = Boolean(head && isRowsHead(String(head.p || '')));
  const auditNote = meta && meta.audit_note ? safeJsonParse(meta.audit_note, null) : null;
  const rowsNote = state && state.rows_note ? safeJsonParse(state.rows_note, null) : null;
  const partialMode = meta ? Number(meta.mode === undefined || meta.mode === null ? 2 : meta.mode) : null;
  const auditBad = meta ? Number(meta.audit_bad || 0) : 0;
  const issues = [];
  if (auditBad > 0) issues.push({ code: 'partial_off', n: auditBad, at: String((auditNote && auditNote.at) || '') });
  if (state && state.apply_bad >= ROW_STORE_APPLY_NOTICE_AT) issues.push({ code: 'copies_failing', n: state.apply_bad, at: state.apply_at });
  if (state && state.rows_bad > 0) issues.push({ code: 'rows_mismatch', n: state.rows_bad, at: String((rowsNote && rowsNote.at) || state.checked_at || '') });
  if (state && state.fell_back_at) issues.push({ code: 'fell_back', n: 1, at: state.fell_back_at });
  return {
    status: issues.length ? 'attention' : 'ok',
    issues,
    partial: meta ? {
      mode: partialMode,
      on: auditBad === 0 && (partialMode === 2 || partialMode === 3),
      rev: Number(meta.rev || 0),
      auditOk: Number(meta.audit_ok || 0),
      auditBad,
      note: auditNote
    } : null,
    rows: {
      master: rowsAreMaster ? 'rows' : 'document',
      mode: state ? state.mode : null,
      ok: state ? state.rows_ok : 0,
      bad: state ? state.rows_bad : 0,
      checkTarget: ROW_STORE_CHECK_TARGET,
      checkedAt: state ? state.checked_at : '',
      copiesFailed: state ? state.apply_bad : 0,
      masterSince: state && rowsAreMaster ? state.master_at : '',
      fellBackAt: state ? state.fell_back_at : '',
      note: rowsNote
    },
    storeUpdatedAt: head ? String(head.updated_at || '') : ''
  };
}

// Puts the document back as the master: the text the rows assemble to is written to the head row and its __part_
// rows in one batch, only while the head row still holds the commit record it was read under. The stamp does not
// move (no device sees a change) and the rows stay in step with the text.
async function restoreDocumentMaster(db) {
  const got = await readRowsForRestore(db);
  if (!got) return { ok: false, error: 'the document is already the master' };
  if (got.damaged) return { ok: false, error: 'the rows are at odds with their commit record; repair the store first' };
  const slices = chunkStringSurrogateSafe(got.text, KV_CHUNK_CHARS);
  if (slices.length > 450) return { ok: false, error: `the document needs ${slices.length} part rows, more than one batch holds` };
  const key = 'mfg_web_store';
  const newRev = got.rev + 1;
  const nowIso = new Date().toISOString();
  const anchor = await anchorOfText(got.updated_at, got.text);
  const stmts = [
    db.prepare(
      'UPDATE edge_kv_store SET payload_json = ?2, rev = ?3 WHERE doc_key = ?1 AND rev = ?4 AND payload_json = ?5'
    ).bind(key, slices[0], newRev, got.rev, got.commit)
  ];
  const headIsOurs = 'EXISTS (SELECT 1 FROM edge_kv_store h WHERE h.doc_key = ?1 AND h.rev = ?2 AND h.payload_json = ?3)';
  stmts.push(db.prepare(`DELETE FROM edge_kv_store WHERE doc_key LIKE ?4 AND ${headIsOurs}`).bind(key, newRev, slices[0], `${key}__part_%`));
  for (let partIdx = 1; partIdx < slices.length; partIdx++) {
    stmts.push(db.prepare(
      `INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev)
       SELECT ?4, ?5, ?6, '', 1 WHERE ${headIsOurs}`
    ).bind(key, newRev, slices[0], `${key}__part_${String(partIdx).padStart(4, '0')}`, slices[partIdx], got.updated_at));
  }
  stmts.push(db.prepare(
    `UPDATE store_rows_state SET master = 0, fell_back_at = NULL, rows_ts = ?4, updated_at = ?5 WHERE doc_key = ?1 AND ${headIsOurs}`
  ).bind(key, newRev, slices[0], anchor, nowIso));
  await db.batch(stmts);
  const now = await db.prepare('SELECT payload_json, rev FROM edge_kv_store WHERE doc_key = ?1').bind(key).first();
  if (!now || isRowsHead(String(now.payload_json || '')) || Number(now.rev || 0) !== newRev) {
    return { ok: false, error: 'the store changed meanwhile; try again' };
  }
  const back = await readEdgeKvDoc(db, key);
  if (!back || back.rowsMaster || back.payload_json !== got.text) return { ok: false, error: 'the document written does not read back as the rows did' };
  return { ok: true, chars: got.text.length, parts: slices.length - 1, updatedAt: got.updated_at };
}

export async function handleRowStore(request, env, session, body, rawBytes = 0, bodyMeta = null) {
  if (request.method !== 'GET' && request.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  if (request.method === 'GET' && isDemoHeader(request)) return jsonResponse({ ok: true, demo: true, row_store: null });
  if (request.method === 'POST' && isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  const isStrictOwner = Boolean(/\bowner\b/i.test(String(session.role || '')));
  if (!isStrictOwner) return jsonResponse({ ok: false, error: 'Owner permissions required.' }, 403);
  if (!env || !env.DB) return request.method === 'GET'
    ? jsonResponse({ ok: true, row_store: null })
    : jsonResponse({ ok: false, error: 'D1 not bound' }, 503);
  if (request.method === 'GET') return jsonResponse({ ok: true, row_store: await readRowStoreHealth(env.DB) });

  if (Number(rawBytes || 0) > 2048) return jsonResponse({ ok: false, error: 'Request exceeds 2 KB limit.' }, 413);
  if ((bodyMeta && (bodyMeta.parseError || bodyMeta.emptyBody)) || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: 'Valid non-empty JSON body required.' }, 400);
  }
  const action = String(body.action || '');
  if (action === 'reset') {
    await resetRowStoreCounters(env.DB);
    return jsonResponse({ ok: true, reset: true, row_store: await readRowStoreHealth(env.DB) });
  }
  // Everything below changes how the store is kept: the build scripts only.
  if (!session.build_ticket) return jsonResponse({ ok: false, error: 'This action is run by the build scripts.' }, 403);
  const key = 'mfg_web_store';
  if (action === 'rows_on' || action === 'rows_off') {
    const head = await env.DB.prepare('SELECT substr(payload_json, 1, 40) AS p FROM edge_kv_store WHERE doc_key = ?1').bind(key).first();
    if (action === 'rows_off' && head && isRowsHead(String(head.p || ''))) {
      return jsonResponse({ ok: false, error: 'The rows are the master; restore the document first.' }, 409);
    }
    const mode = await setRowStoreMode(env.DB, action === 'rows_on' ? 1 : 0);
    return jsonResponse({ ok: true, mode, row_store: await readRowStoreHealth(env.DB) });
  }
  if (action === 'check') {
    const row = await readEdgeKvDoc(env.DB, key);
    if (!row) return jsonResponse({ ok: false, error: 'No stored document.' }, 404);
    const parsed = parseStoredKvDoc(row);
    if (parsed.unreadable) return jsonResponse({ ok: false, storeUnreadable: true, error: 'The store does not read.' }, 409);
    if (row.rowsMaster) {
      return jsonResponse({ ok: true, master: 'rows', check: 'ok', chars: row.payload_json.length, row_store: await readRowStoreHealth(env.DB) });
    }
    if (row.partsInStep === false) return jsonResponse({ ok: false, error: 'The stored document is mid-write; try again.' }, 409);
    const check = await shadowAfterSave(env.DB, linesOfDoc(parsed.obj), row.updated_at, row.payload_json, true);
    return jsonResponse({ ok: check === 'ok', master: 'document', check, chars: row.payload_json.length, row_store: await readRowStoreHealth(env.DB) });
  }
  if (action === 'cutover') {
    const row = await readEdgeKvDoc(env.DB, key);
    const out = await cutoverToRows(env.DB, row);
    return jsonResponse(Object.assign({ row_store: await readRowStoreHealth(env.DB) }, out), out.ok ? 200 : 409);
  }
  if (action === 'restore_document') {
    await ensureRowSyncSchema(env.DB);
    const out = await restoreDocumentMaster(env.DB);
    forgetRowStoreMemo();
    return jsonResponse(Object.assign({ row_store: await readRowStoreHealth(env.DB) }, out), out.ok ? 200 : 409);
  }
  return jsonResponse({ ok: false, error: 'Unknown action.' }, 400);
}

// ---- Entries held on a device (owner 2026-11-18) ------------------------------------------------------------------
// On 16 and 17 Nov one device kept a day of entries to itself; they reached the store after the evening top-up, which
// could not pair them with their workbook rows. A device whose entries have waited now reports it here when it can
// reach the Edge (its sync push is refused, or it only has to refresh), and the Owner reads the list.
//   * One edge_kv_store row per seat and device: doc_key = device_unsent:<seat id>:<device id>. A seat writes only
//     its own rows; the seat, e-mail and name come from the session, never from the request.
//   * POST { device_id, label, count, since, reason, shell }: count >= 1 = holding; count 0 = sent. A row that held
//     entries for DEVICE_UNSENT_LATE_MIN_MS or longer stays as "sent late" for DEVICE_UNSENT_LATE_HOURS so the Owner
//     knows late entries arrived; a shorter hold (a signal drop) is simply removed.
//   * count >= 1 with sent_late: the device was never able to report (offline the whole time) and has just sent
//     entries that waited an hour or more: filed straight as "sent late".
//   * count 0 with all_seats: the seat's sync has just sent everything it can send from the device, so it also
//     closes the reports other seats left open for the same device (a shared device changes seats) when it can send
//     what those seats send: an Owner or full-group seat closes any; a limited seat closes a report only when it
//     may use every company the reporting seat was limited to (each report keeps its seat's companies).
//     The answer says how many reports for the device are still open (`open`), so the device knows to ask again.
//   * GET is Owner-only. /api/sync neither serves nor patches these rows (isDeviceUnsentDoc).
const DEVICE_UNSENT_PREFIX = 'device_unsent:';
//   * Why the cloud refused (owner 2026-11-25, after a hold the Owner could only read as "refused by the cloud"): a
//     `blocked` report carries `refusal` { status, code, error } = the HTTP status and the server's own text of the last
//     refused push. Reason `set_aside` = the device sent everything else and keeps only the voids the cloud refused
//     (count = how many), with the refusal of the first. Both are shown on the Owner's Held on Device bar.
const DEVICE_UNSENT_REASONS = Object.freeze(['offline', 'sign_in', 'update', 'blocked', 'retrying', 'set_aside']);
const DEVICE_UNSENT_REFUSAL_REASONS = Object.freeze(['blocked', 'set_aside']);

// The server's error text as the Owner reads it: one line, no markup characters (">=" and "<=" kept as signs).
function cleanDeviceUnsentRefusalText(v) {
  return String(v == null ? '' : v)
    .replace(/>=/g, '≥').replace(/<=/g, '≤')
    .replace(/[\u0000-\u001f\u007f<>"'`&]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}

export function cleanDeviceUnsentRefusal(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const status = Number(raw.status);
  if (!Number.isInteger(status) || status < 400 || status > 599) return null;
  const code = String(raw.code == null ? '' : raw.code);
  return {
    status,
    code: /^[a-z0-9_]{1,40}$/.test(code) ? code : '',
    error: cleanDeviceUnsentRefusalText(raw.error)
  };
}
// Which rows a `set_aside` report holds (owner 2026-11-28: a tablet held 30 voids and only the device itself could say
// which): `held` = up to DEVICE_UNSENT_HELD_MAX { t: table, id } as the device set them aside, cleaned like the
// other report text. Anything else in the list is dropped; a bad list never refuses the report.
export const DEVICE_UNSENT_HELD_MAX = 40;
export function cleanDeviceUnsentHeld(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const x of raw.slice(0, DEVICE_UNSENT_HELD_MAX * 2)) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
    const t = cleanDeviceUnsentText(x.t, 60);
    const id = cleanDeviceUnsentText(x.id, 80);
    if (!id) continue;
    const k = `${t}\u0001${id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ t, id });
    if (out.length >= DEVICE_UNSENT_HELD_MAX) break;
  }
  return out;
}
export const DEVICE_UNSENT_HOLD_DAYS = 7;
export const DEVICE_UNSENT_LATE_HOURS = 48;
export const DEVICE_UNSENT_LATE_MIN_MS = 3600000;
const DEVICE_UNSENT_MAX_ROWS = 400;
const DEVICE_UNSENT_MAX_SINCE_DAYS = 90;

export function isDeviceUnsentDoc(docKey) {
  const k = String(docKey || '');
  return k === 'device_unsent' || k.startsWith(DEVICE_UNSENT_PREFIX);
}

function cleanDeviceUnsentText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>"'`&]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// { ok: true, val } or { ok: false, error }. nowMs is passed in so the checks can be tested at a fixed time.
export function validateDeviceUnsentReport(body, nowMs) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Invalid device report.' };
  if (Object.prototype.hasOwnProperty.call(body, 'action') && body.action !== undefined) {
    if (body.action === 'dismiss') {
      const deviceId = String(body.device_id == null ? '' : body.device_id);
      if (!/^[a-z0-9]{12,32}$/.test(deviceId)) return { ok: false, error: 'Invalid device id.' };
      const userId = String(body.user_id == null ? '' : body.user_id).trim();
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(userId)) return { ok: false, error: 'Invalid seat id.' };
      return { ok: true, val: { action: 'dismiss', user_id: userId, device_id: deviceId } };
    }
    if (body.action === 'dismiss_late') {
      if (!Array.isArray(body.keys) || body.keys.length < 1 || body.keys.length > 40) {
        return { ok: false, error: 'Invalid late keys.' };
      }
      const pairs = [];
      const seen = new Set();
      for (const rawKey of body.keys) {
        if (typeof rawKey !== 'string') return { ok: false, error: 'Invalid late keys.' };
        const m = /^([A-Za-z0-9_-]{1,40}):([a-z0-9]{12,32})$/.exec(rawKey.trim());
        if (!m) return { ok: false, error: 'Invalid late keys.' };
        const k = `${m[1]}:${m[2]}`;
        if (!seen.has(k)) {
          seen.add(k);
          pairs.push({ user_id: m[1], device_id: m[2] });
        }
      }
      return { ok: true, val: { action: 'dismiss_late', pairs } };
    }
    return { ok: false, error: 'Invalid action.' };
  }
  const deviceId = String(body.device_id == null ? '' : body.device_id);
  if (!/^[a-z0-9]{12,32}$/.test(deviceId)) return { ok: false, error: 'Invalid device id.' };
  const count = body.count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 100000) return { ok: false, error: 'Invalid entry count.' };
  const val = { device_id: deviceId, count, label: cleanDeviceUnsentText(body.label, 60) };
  const shell = String(body.shell == null ? '' : body.shell);
  val.shell = /^\d{1,3}(?:\.\d{1,5}){1,3}$/.test(shell) ? shell : '';
  if (count === 0) {
    val.all_seats = body.all_seats === true;
    return { ok: true, val };
  }
  const sentLate = body.sent_late === true;
  const reason = String(body.reason == null ? '' : body.reason);
  if (!sentLate && !DEVICE_UNSENT_REASONS.includes(reason)) return { ok: false, error: 'Invalid reason.' };
  const sinceMs = Date.parse(String(body.since == null ? '' : body.since));
  if (!Number.isFinite(sinceMs) || sinceMs > nowMs + 300000 || sinceMs < nowMs - DEVICE_UNSENT_MAX_SINCE_DAYS * 86400000) {
    return { ok: false, error: 'Invalid since time.' };
  }
  val.reason = sentLate ? '' : reason;
  val.sent_late = sentLate;
  val.since = new Date(Math.min(sinceMs, nowMs)).toISOString();
  val.refusal = (!sentLate && DEVICE_UNSENT_REFUSAL_REASONS.includes(reason)) ? cleanDeviceUnsentRefusal(body.refusal) : null;
  val.held = (!sentLate && reason === 'set_aside') ? cleanDeviceUnsentHeld(body.held) : [];
  return { ok: true, val };
}

// The rows the Owner list shows at nowMs: devices still holding entries (reported within DEVICE_UNSENT_HOLD_DAYS),
// then devices whose held entries arrived within DEVICE_UNSENT_LATE_HOURS. Oldest hold first.
export function listDeviceUnsentRows(rows, nowMs) {
  const out = [];
  for (const row of (rows || [])) {
    const p = safeJsonParse(row && row.payload_json, null);
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    const state = p.state === 'sent_late' ? 'sent_late' : 'holding';
    if (state === 'holding' && String(p.dismissed_at || '').trim()) continue;
    const stampMs = Date.parse(String(state === 'sent_late' ? p.sent_at : p.reported_at) || '');
    if (!Number.isFinite(stampMs)) continue;
    const maxAgeMs = state === 'sent_late' ? DEVICE_UNSENT_LATE_HOURS * 3600000 : DEVICE_UNSENT_HOLD_DAYS * 86400000;
    if (nowMs - stampMs > maxAgeMs) continue;
    const n = Number(state === 'sent_late' ? p.sent_count : p.count);
    if (!Number.isInteger(n) || n < 1) continue;
    out.push({
      device_id: String(p.device_id || ''),
      label: String(p.label || ''),
      user_id: String(p.user_id || ''),
      email: String(p.email || ''),
      name: String(p.name || ''),
      state,
      count: state === 'sent_late' ? 0 : n,
      sent_count: state === 'sent_late' ? n : 0,
      since: String(p.since || ''),
      reason: state === 'sent_late' ? '' : String(p.reason || ''),
      refusal_status: state === 'sent_late' ? 0 : (Number.isInteger(p.refusal_status) ? p.refusal_status : 0),
      refusal_code: state === 'sent_late' ? '' : String(p.refusal_code || ''),
      refusal_text: state === 'sent_late' ? '' : String(p.refusal_text || ''),
      held: state === 'sent_late' ? [] : cleanDeviceUnsentHeld(p.held),
      shell: String(p.shell || ''),
      reported_at: String(p.reported_at || ''),
      sent_at: state === 'sent_late' ? String(p.sent_at || '') : ''
    });
  }
  out.sort((a, b) => (a.state === b.state ? String(a.since).localeCompare(String(b.since)) : (a.state === 'holding' ? -1 : 1)));
  return out;
}

async function readStoredMinSyncShellVer(db) {
  try {
    const hRow = await db.prepare("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'mfg_web_store'").first();
    if (!hRow) return '';
    const headRaw = String(hRow.payload_json || '');
    if (isRowsHead(headRaw)) {
      const sRow = await db.prepare(
        "SELECT json FROM store_rows WHERE doc_key = 'mfg_web_store' AND bucket = '@top' AND row_id = 'minSyncShellVer'"
      ).first();
      const parsed = sRow ? safeJsonParse(sRow.json, '') : '';
      const s = String(parsed || '').trim();
      return SHELL_VER_RE.test(s) ? s : '';
    }
    const fullRow = await readEdgeKvDoc(db, 'mfg_web_store');
    const obj = parseStoredKvDoc(fullRow).obj;
    const s = String((obj && obj.minSyncShellVer) || '').trim();
    return SHELL_VER_RE.test(s) ? s : '';
  } catch (_) {
    return '';
  }
}

export async function handleDeviceUnsent(request, env, session, body, bodyMeta = null) {
  if (request.method === 'GET') {
    const minSyncShellVer = effectiveMinSyncShellVer();
    if (isDemoHeader(request)) return jsonResponse({ ok: true, demo: true, devices: [], minSyncShellVer });
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    if (!/\bowner\b/i.test(String(session.role || ''))) return jsonResponse({ ok: false, error: 'Owner permissions required.' }, 403);
    if (!env || !env.DB) return jsonResponse({ ok: true, devices: [], minSyncShellVer });
    const storedFloor = await readStoredMinSyncShellVer(env.DB);
    const liveMinSyncShellVer = effectiveMinSyncShellVerForDoc(storedFloor ? { minSyncShellVer: storedFloor } : null);
    const res = await env.DB.prepare(
      "SELECT payload_json FROM edge_kv_store WHERE doc_key LIKE 'device_unsent:%' ORDER BY updated_at DESC LIMIT ?1"
    ).bind(DEVICE_UNSENT_MAX_ROWS).all();
    return jsonResponse({ ok: true, devices: listDeviceUnsentRows(res.results || [], Date.now()), minSyncShellVer: liveMinSyncShellVer });
  }
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (bodyMeta && (bodyMeta.parseError || bodyMeta.emptyBody)) {
    return jsonResponse({ ok: false, error: 'Valid non-empty JSON body required.' }, 400);
  }
  const nowMs = Date.now();
  const chk = validateDeviceUnsentReport(body, nowMs);
  if (!chk.ok) return jsonResponse({ ok: false, error: chk.error }, 400);
  const seatId = String(session.sub || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  if (!seatId) return jsonResponse({ ok: false, error: 'Seat not recognised.' }, 403);
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'D1 not bound' }, 503);
  const rl = await checkD1RateLimit(env, `device-unsent:${seatId}`, 30, 600);
  if (!rl.allowed) return jsonResponse({ ok: false, error: 'Too many device reports. Try again later.' }, 429);
  const val = chk.val;
  const nowIso = new Date(nowMs).toISOString();
  if (val.action === 'dismiss') {
    if (!/\bowner\b/i.test(String(session.role || ''))) return jsonResponse({ ok: false, error: 'Owner permissions required.' }, 403);
    const targetKey = `${DEVICE_UNSENT_PREFIX}${val.user_id}:${val.device_id}`;
    const tRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(targetKey).first();
    const tp = tRow ? safeJsonParse(tRow.payload_json, null) : null;
    if (!tp || typeof tp !== 'object' || Array.isArray(tp)) {
      return jsonResponse({ ok: true, dismissed: false });
    }
    if (tp.state === 'sent_late') {
      const delRes = await env.DB.prepare("DELETE FROM edge_kv_store WHERE doc_key = ?1 AND json_extract(payload_json, '$.state') = 'sent_late'").bind(targetKey).run();
      const deleted = Number(delRes && delRes.meta && delRes.meta.changes) || 0;
      return jsonResponse({ ok: true, dismissed: deleted > 0, state: 'sent_late' });
    }
    const dismissed = Object.assign({}, tp, {
      dismissed_at: nowIso,
      dismissed_count: Math.max(1, Number(tp.count) || 1),
      dismissed_since: String(tp.since || '')
    });
    await env.DB.prepare('UPDATE edge_kv_store SET payload_json = ?1, updated_at = ?2, rev = rev + 1 WHERE doc_key = ?3')
      .bind(JSON.stringify(dismissed), nowIso, targetKey).run();
    return jsonResponse({ ok: true, dismissed: true, state: 'holding' });
  }
  if (val.action === 'dismiss_late') {
    if (!/\bowner\b/i.test(String(session.role || ''))) return jsonResponse({ ok: false, error: 'Owner permissions required.' }, 403);
    let dismissed = 0;
    for (const pair of val.pairs) {
      const targetKey = `${DEVICE_UNSENT_PREFIX}${pair.user_id}:${pair.device_id}`;
      const tRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(targetKey).first();
      const tp = tRow ? safeJsonParse(tRow.payload_json, null) : null;
      if (tp && typeof tp === 'object' && !Array.isArray(tp) && tp.state === 'sent_late') {
        const delRes = await env.DB.prepare("DELETE FROM edge_kv_store WHERE doc_key = ?1 AND json_extract(payload_json, '$.state') = 'sent_late'").bind(targetKey).run();
        if (delRes && delRes.meta && delRes.meta.changes) dismissed += Number(delRes.meta.changes) || 0;
      }
    }
    return jsonResponse({ ok: true, dismissed, state: 'sent_late' });
  }
  const docKey = `${DEVICE_UNSENT_PREFIX}${seatId}:${val.device_id}`;
  const exRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).first();
  const prev = exRow ? safeJsonParse(exRow.payload_json, null) : null;
  const prevHolding = Boolean(prev && typeof prev === 'object' && prev.state === 'holding' && Number(prev.count) >= 1);
  if (val.count === 0) {
    // Sent. A device that held entries for an hour or more stays listed as "sent late"; a shorter hold is removed;
    // one that never reported has nothing to clear.
    const rows = [{ key: docKey, p: prev, holding: prevHolding, mayClose: true }];
    const fullGroup = isOwnerOrFullGroupSession(session);
    const others = await env.DB.prepare("SELECT doc_key, payload_json FROM edge_kv_store WHERE doc_key LIKE 'device_unsent:%' AND doc_key LIKE ?1")
      .bind(`%:${val.device_id}`).all();
    for (const o of (others.results || [])) {
      const k = String(o.doc_key || '');
      if (k === docKey || !k.startsWith(DEVICE_UNSENT_PREFIX) || !k.endsWith(`:${val.device_id}`)) continue;
      const op = safeJsonParse(o.payload_json, null);
      const holding = Boolean(op && typeof op === 'object' && op.state === 'holding' && Number(op.count) >= 1);
      const cos = holding && Array.isArray(op.companies) ? op.companies : [];
      const mayClose = Boolean(val.all_seats) && (fullGroup
        || (cos.length > 0 && !cos.includes('*') && cos.every(c => canAccessCompany(session, c))));
      rows.push({ key: k, p: op, holding, mayClose });
    }
    let changed = 0;
    let open = 0;
    let state = '';
    for (const row of rows) {
      if (!row.holding) continue;
      if (!row.mayClose) { open++; continue; }
      const heldSinceMs = Date.parse(String(row.p.since || ''));
      if (Number.isFinite(heldSinceMs) && nowMs - heldSinceMs < DEVICE_UNSENT_LATE_MIN_MS) {
        await env.DB.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(row.key).run();
        if (!state) state = 'cleared';
      } else {
        const late = Object.assign({}, row.p, { state: 'sent_late', sent_count: Number(row.p.count), count: 0, sent_at: nowIso, shell: (row.key === docKey && val.shell) || row.p.shell || '' });
        delete late.dismissed_at;
        delete late.dismissed_count;
        delete late.dismissed_since;
        await env.DB.prepare('UPDATE edge_kv_store SET payload_json = ?1, updated_at = ?2, rev = rev + 1 WHERE doc_key = ?3')
          .bind(JSON.stringify(late), nowIso, row.key).run();
        state = 'sent_late';
      }
      changed++;
    }
    return jsonResponse(changed ? { ok: true, saved: true, state, open } : { ok: true, saved: false, open });
  }
  if (val.sent_late && nowMs - Date.parse(val.since) < DEVICE_UNSENT_LATE_MIN_MS) {
    return jsonResponse({ ok: true, saved: false });   // a short wait is no late arrival
  }
  if (!exRow) {
    const cutoffIso = new Date(nowMs - DEVICE_UNSENT_HOLD_DAYS * 86400000).toISOString();
    await env.DB.prepare("DELETE FROM edge_kv_store WHERE doc_key LIKE 'device_unsent:%' AND updated_at < ?1").bind(cutoffIso).run();
    const cnt = await env.DB.prepare("SELECT COUNT(*) AS n FROM edge_kv_store WHERE doc_key LIKE 'device_unsent:%'").first();
    if (Number((cnt && cnt.n) || 0) >= DEVICE_UNSENT_MAX_ROWS) {
      return jsonResponse({ ok: false, error: 'Device list is full.' }, 429);
    }
  }
  const identity = {
    device_id: val.device_id,
    label: val.label,
    user_id: seatId,
    email: String(session.email || '').trim().toLowerCase().slice(0, 160),
    name: cleanDeviceUnsentText(session.name || session.full_name || '', 80),
    // The companies this seat sends rows for ('*' = every company): who else may close this report.
    companies: isOwnerOrFullGroupSession(session)
      ? ['*']
      : String(session.companies || '').split(/[,;|]/).map(c => cleanDeviceUnsentText(c, 60)).filter(Boolean).slice(0, 40)
  };
  if (val.sent_late) {
    const late = Object.assign({ state: 'sent_late' }, identity, {
      count: 0,
      sent_count: prevHolding ? Math.max(Number(prev.count), val.count) : val.count,
      since: (prevHolding && String(prev.since || '') && String(prev.since) < val.since) ? String(prev.since) : val.since,
      reason: '',
      shell: val.shell,
      reported_at: nowIso,
      sent_at: nowIso
    });
    await env.DB.prepare(
      `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
       VALUES (?1, ?2, ?3, 1)
       ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
    ).bind(docKey, JSON.stringify(late), nowIso).run();
    return jsonResponse({ ok: true, saved: true, state: 'sent_late' });
  }
  const effSince = (prevHolding && String(prev.since || '') && String(prev.since) < val.since) ? String(prev.since) : val.since;
  const stored = {
    state: 'holding',
    device_id: identity.device_id,
    label: identity.label,
    user_id: identity.user_id,
    email: identity.email,
    name: identity.name,
    companies: identity.companies,
    count: val.count,
    // The first time the wait was reported wins while the device keeps holding: a reload cannot shorten the wait.
    since: effSince,
    reason: val.reason,
    shell: val.shell,
    reported_at: nowIso
  };
  if (val.refusal) {
    stored.refusal_status = val.refusal.status;
    stored.refusal_code = val.refusal.code;
    stored.refusal_text = val.refusal.error;
  }
  if (val.held && val.held.length) stored.held = val.held;
  if (
    prevHolding &&
    String(prev.dismissed_at || '').trim() &&
    Number.isInteger(prev.dismissed_count) &&
    val.count <= prev.dismissed_count &&
    String(prev.dismissed_since || '') === effSince
  ) {
    stored.dismissed_at = String(prev.dismissed_at);
    stored.dismissed_count = prev.dismissed_count;
    stored.dismissed_since = effSince;
  }
  await env.DB.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
     VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
  ).bind(docKey, JSON.stringify(stored), nowIso).run();
  return jsonResponse({ ok: true, saved: true, state: 'holding' });
}

const KIOSK_OPTICAL_DIAG_PREFIX = 'kiosk_optical_diag:';
const KIOSK_OPTICAL_DIAG_MAX_ROWS = 200;
const KIOSK_OPTICAL_DIAG_RETENTION_DAYS = 30;
const KIOSK_OPTICAL_BAND_KEYS = Object.freeze(['dawn', 'day', 'dusk', 'night']);
const KIOSK_OPTICAL_INDUSTRY_ALIASES = {
  manufacturing: 'Manufacturing',
  mfg: 'Manufacturing',
  holding: 'Holding & Treasury',
  'holding & treasury': 'Holding & Treasury',
  hospitality: 'Hospitality & Resorts',
  'hospitality & resorts': 'Hospitality & Resorts',
  trading: 'Automotive & Heavy Trading',
  'automotive & heavy trading': 'Automotive & Heavy Trading',
  'real estate': 'Real Estate & Property',
  'real estate & property': 'Real Estate & Property',
  realestate: 'Real Estate & Property',
  insurance: 'Insurance & Brokerage',
  'insurance & brokerage': 'Insurance & Brokerage'
};
const KIOSK_OPTICAL_COMPANY_IND = {
  wtc: 'Manufacturing',
  bbconstruction: 'Manufacturing',
  'lions transport': 'Manufacturing',
  'bdeir holding': 'Holding & Treasury',
  blanca: 'Hospitality & Resorts',
  'la una': 'Hospitality & Resorts',
  palms: 'Hospitality & Resorts',
  voile: 'Hospitality & Resorts',
  platinum: 'Hospitality & Resorts',
  'korri auto': 'Automotive & Heavy Trading',
  shacman: 'Automotive & Heavy Trading',
  properties: 'Real Estate & Property',
  '4235 company s.a.l': 'Real Estate & Property',
  'insurance company': 'Insurance & Brokerage'
};

export function isKioskOpticalDiagDoc(docKey) {
  const k = String(docKey || '');
  return k === 'kiosk_optical_diag' || k.startsWith(KIOSK_OPTICAL_DIAG_PREFIX);
}

function clampOpticalInt(v, max = 1000000) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.round(n));
}

function clampOpticalNum(v, max = 1000000, dp = 2) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const clamped = Math.min(max, n);
  const f = Math.pow(10, dp);
  return Math.round(clamped * f) / f;
}

function canonKioskOpticalIndustry(rawInd, company) {
  const k = String(rawInd || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (k && KIOSK_OPTICAL_INDUSTRY_ALIASES[k]) return KIOSK_OPTICAL_INDUSTRY_ALIASES[k];
  const ck = canonEntityKey(company || '');
  return KIOSK_OPTICAL_COMPANY_IND[ck] || 'Manufacturing';
}

export function diagnoseKioskOpticalHealthRank(row) {
  if (!row || typeof row !== 'object') return { level: 'baseline', rank: 3 };
  const scans = Number(row.scans_total || 0);
  const hal = Number(row.hal_restarts || 0);
  if (hal >= 3) return { level: 'crit', rank: 0 };
  if (scans >= 5) {
    const padSpoof = Number(row.pad_spoof_count || 0);
    const padRate = scans > 0 ? padSpoof / scans : 0;
    let maxBandSpoof = 0;
    const bands = (row.bands && typeof row.bands === 'object') ? row.bands : {};
    for (const bk of KIOSK_OPTICAL_BAND_KEYS) {
      const b = bands[bk];
      if (b && typeof b === 'object') maxBandSpoof = Math.max(maxBandSpoof, Number(b.pad_spoof || 0));
    }
    const worstBandSpoofShare = padSpoof >= 2 ? (maxBandSpoof / padSpoof) : 0;
    if (padRate >= 0.30) return { level: 'crit', rank: 0 };
    if (padRate >= 0.18 || (padRate >= 0.12 && worstBandSpoofShare >= 0.55)) return { level: 'warn', rank: 1 };
    const lowRate = scans > 0 ? Number(row.det_low_light_count || 0) / scans : 0;
    const lumaCnt = Number(row.ambient_luma_count || 0);
    const meanLuma = lumaCnt > 0 ? Number(row.ambient_luma_sum || 0) / lumaCnt : 0;
    if (lowRate >= 0.30 || (meanLuma > 0 && meanLuma < 48 && lowRate >= 0.18)) return { level: 'warn', rank: 1 };
    const smallRate = scans > 0 ? Number(row.small_face_count || 0) / scans : 0;
    if (smallRate >= 0.28) return { level: 'warn', rank: 1 };
    const edgeCnt = Number(row.edge_verify_count || 0);
    const edgeP95 = Number(row.edge_verify_p95_ms || 0);
    const edgeFailRate = edgeCnt > 0 ? Number(row.edge_verify_fail_count || 0) / edgeCnt : 0;
    if (edgeCnt >= 3 && (edgeP95 >= 1400 || edgeFailRate >= 0.20)) return { level: 'warn', rank: 1 };
  }
  if (row.hw_brightness === 'apk_outdated') return { level: 'warn', rank: 1 };
  if (scans < 5 && hal < 2) return { level: 'baseline', rank: 3 };
  return { level: 'healthy', rank: 2 };
}

export function validateKioskOpticalDiagReport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Invalid optical diagnostics payload.' };
  }
  const deviceId = String(body.device_id == null ? '' : body.device_id).trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(deviceId)) {
    return { ok: false, error: 'Invalid device id.' };
  }
  const company = canonicalizeCompanyName(body.company || '');
  if (!company || !isKnownCanonicalCompany(company)) {
    return { ok: false, error: 'Valid canonical company required.' };
  }
  if (body.action === 'reset') {
    return { ok: true, val: { action: 'reset', device_id: deviceId, company } };
  }
  if (body.action !== undefined) {
    return { ok: false, error: 'Invalid action.' };
  }
  const site = cleanDeviceUnsentText(body.site || `${company} Main Entrance`, 80) || `${company} Main Entrance`;
  const shellRaw = String(body.shell == null ? '' : body.shell).trim();
  const shell = /^\d{1,3}(?:\.\d{1,5}){1,3}$/.test(shellRaw) ? shellRaw : '';
  const apkRaw = String(body.apk_ver == null ? '' : body.apk_ver).trim();
  const apkVer = /^\d{1,3}(?:\.\d{1,5}){0,3}$/.test(apkRaw) ? apkRaw : '';
  const hwRaw = String(body.hw_brightness == null ? '' : body.hw_brightness).trim().toLowerCase();
  const hwBrightness = (hwRaw === 'ready' || hwRaw === 'apk_outdated') ? hwRaw : 'web';
  const fillLightMode = String(body.fill_light_mode || 'auto').trim().toLowerCase() === 'off' ? 'off' : 'auto';
  const rawBands = (body.bands && typeof body.bands === 'object' && !Array.isArray(body.bands)) ? body.bands : {};
  const bands = {};
  for (const bk of KIOSK_OPTICAL_BAND_KEYS) {
    const rb = (rawBands[bk] && typeof rawBands[bk] === 'object') ? rawBands[bk] : {};
    bands[bk] = {
      scans: clampOpticalInt(rb.scans),
      low_light: clampOpticalInt(rb.low_light),
      pad_spoof: clampOpticalInt(rb.pad_spoof),
      small_face: clampOpticalInt(rb.small_face)
    };
  }
  return {
    ok: true,
    val: {
      device_id: deviceId,
      company,
      industry: canonKioskOpticalIndustry(body.industry, company),
      site,
      shell,
      apk_ver: apkVer,
      hw_brightness: hwBrightness,
      hw_boost_activations: clampOpticalInt(body.hw_boost_activations),
      fill_light_mode: fillLightMode,
      scans_total: clampOpticalInt(body.scans_total),
      punches_ok: clampOpticalInt(body.punches_ok),
      det_score_sum: clampOpticalNum(body.det_score_sum, 1000000, 4),
      det_score_count: clampOpticalInt(body.det_score_count),
      det_low_light_count: clampOpticalInt(body.det_low_light_count),
      fill_light_activations: clampOpticalInt(body.fill_light_activations),
      small_face_count: clampOpticalInt(body.small_face_count),
      pad_spoof_count: clampOpticalInt(body.pad_spoof_count),
      unrecognized_count: clampOpticalInt(body.unrecognized_count),
      liveness_timeout_count: clampOpticalInt(body.liveness_timeout_count),
      ambient_luma_sum: clampOpticalNum(body.ambient_luma_sum, 255000000, 2),
      ambient_luma_count: clampOpticalInt(body.ambient_luma_count),
      edge_verify_count: clampOpticalInt(body.edge_verify_count),
      edge_verify_ms_sum: clampOpticalInt(body.edge_verify_ms_sum, 60000000000),
      edge_verify_p95_ms: clampOpticalInt(body.edge_verify_p95_ms, 60000),
      edge_verify_fail_count: clampOpticalInt(body.edge_verify_fail_count),
      hal_restarts: clampOpticalInt(body.hal_restarts),
      bands
    }
  };
}

export function listKioskOpticalDiagRows(rows, nowMs, canReadCompany = null) {
  const out = [];
  const maxAgeMs = KIOSK_OPTICAL_DIAG_RETENTION_DAYS * 86400000;
  for (const row of (rows || [])) {
    const p = safeJsonParse(row && row.payload_json, null);
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    const repMs = Date.parse(String(p.reported_at || ''));
    if (!Number.isFinite(repMs) || (nowMs - repMs) > maxAgeMs) continue;
    const co = canonicalizeCompanyName(p.company || '');
    if (!co) continue;
    if (typeof canReadCompany === 'function' && !canReadCompany(co)) continue;
    const diag = diagnoseKioskOpticalHealthRank(p);
    out.push(Object.assign({}, p, { company: co, health_level: diag.level, _rank: diag.rank }));
  }
  out.sort((a, b) => {
    if (a._rank !== b._rank) return a._rank - b._rank;
    const scDiff = Number(b.scans_total || 0) - Number(a.scans_total || 0);
    if (scDiff !== 0) return scDiff;
    return String(b.reported_at || '').localeCompare(String(a.reported_at || ''));
  });
  for (const item of out) delete item._rank;
  return out;
}

export async function handleKioskOpticalDiag(request, env, session, body, bodyMeta = null) {
  if (request.method === 'GET') {
    if (isDemoHeader(request)) return jsonResponse({ ok: true, demo: true, stations: [] });
    if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
    if (!env || !env.DB) return jsonResponse({ ok: true, stations: [] });
    const fullGroup = isOwnerOrFullGroupSession(session);
    const res = await env.DB.prepare(
      "SELECT doc_key, payload_json FROM edge_kv_store WHERE doc_key LIKE 'kiosk_optical_diag:%' ORDER BY updated_at DESC LIMIT ?1"
    ).bind(KIOSK_OPTICAL_DIAG_MAX_ROWS).all();
    const stations = listKioskOpticalDiagRows(res.results || [], Date.now(), fullGroup ? null : co => canAccessCompany(session, co));
    return jsonResponse({ ok: true, stations });
  }
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (bodyMeta && (bodyMeta.parseError || bodyMeta.emptyBody)) {
    return jsonResponse({ ok: false, error: 'Valid non-empty JSON body required.' }, 400);
  }
  const chk = validateKioskOpticalDiagReport(body);
  if (!chk.ok) return jsonResponse({ ok: false, error: chk.error }, 400);
  const val = chk.val;
  if (!isOwnerOrFullGroupSession(session) && !canAccessCompany(session, val.company)) {
    return jsonResponse({ ok: false, error: 'Company scope denied for station optical diagnostics.' }, 403);
  }
  const seatId = String(session.sub || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  if (!seatId) return jsonResponse({ ok: false, error: 'Seat not recognised.' }, 403);
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'D1 not bound' }, 503);
  const rl = await checkD1RateLimit(env, `kiosk-opt-diag:${seatId}`, 40, 600);
  if (!rl.allowed) return jsonResponse({ ok: false, error: 'Too many optical diagnostics updates. Try again later.' }, 429);
  const coSlug = String(val.company || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const docKey = `${KIOSK_OPTICAL_DIAG_PREFIX}${coSlug}:${val.device_id}`;
  if (val.action === 'reset') {
    if (!canManageUsersSeat(session)) {
      return jsonResponse({ ok: false, error: 'Supervisor or Owner permissions required to reset station diagnostics.' }, 403);
    }
    const delRes = await env.DB.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(docKey).run();
    const deleted = Number(delRes && delRes.meta && delRes.meta.changes) || 0;
    return jsonResponse({ ok: true, reset: deleted > 0, doc_key: docKey });
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - KIOSK_OPTICAL_DIAG_RETENTION_DAYS * 86400000).toISOString();
  await env.DB.prepare("DELETE FROM edge_kv_store WHERE doc_key LIKE 'kiosk_optical_diag:%' AND updated_at < ?1").bind(cutoffIso).run();
  const stored = Object.assign({}, val, {
    doc_key: docKey,
    reported_at: nowIso,
    reported_by_seat: seatId
  });
  await env.DB.prepare(
    `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev)
     VALUES (?1, ?2, ?3, ?4, 1)
     ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by, rev = edge_kv_store.rev + 1`
  ).bind(docKey, JSON.stringify(stored), nowIso, String(session.email || seatId)).run();
  return jsonResponse({ ok: true, doc_key: docKey, reported_at: nowIso });
}

export async function handleIndustryDomainStore(request, env, session, body, ctx = null) {
  if (!env || !env.DB) {
    if (request.method === 'GET') return jsonResponse({ ok: true, industryCustomRows: {}, industryRowEdits: {} });
    return jsonResponse({ ok: false, error: 'Database unavailable' }, 503);
  }
  if (isDemoHeader(request) && request.method === 'GET') {
    return jsonResponse({ ok: true, demo: true, industryCustomRows: {}, industryRowEdits: {} });
  }
  if (request.method !== 'GET' && isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  }
  if (!session) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  const restrictRls = !isOwnerOrFullGroupSession(session);
  const seatLensDom = getSessionSeatLens(session);
  const canDomPartners = Boolean(seatLensDom && seatLensDom.books && seatLensDom.partnerSplits);
  const canDomBooks = Boolean(seatLensDom && seatLensDom.books);
  const canDomExp = Boolean(seatLensDom && seatLensDom.expenses);
  const canDomTax = Boolean(seatLensDom && seatLensDom.tax);
  const canDomTrdRes = canManageTrdReservationsSession(session);
  const hspInvLookDom = makeHspInvGuardLookupEdge(env && env.DB, null);
  // Owner / Supervisor + Entry: no stock guard. A plain Supervisor (canDomTrdRes): opening stock only. Others: all.
  const canDomHspOpening = canSetHspInvOpeningSession(session);
  const hspInvRefusedDom = canDomTrdRes ? HSP_INV_OPENING_REFUSED_EDGE : HSP_INV_GUARD_REFUSED_EDGE;
  const hspInvClosedDom = new Set();  // counts a plain Supervisor's earlier row in this request already closed
  const canDomCatMedia = canManageCatalogMediaSession(session);
  const canDomTrdPacking = canManageTrdPackingScanSession(session);
  const canDomTrdLc = canManageTrdLandedAllocSession(session);
  const canDomTrdPrice = canEditTrdShowroomPriceSession(session);
  if (request.method === 'GET') {
    const [cRes, eRes] = await env.DB.batch([
      env.DB.prepare('SELECT bucket, row_id, company, payload_json FROM industry_custom_rows ORDER BY updated_at DESC'),
      env.DB.prepare('SELECT edit_key, payload_json FROM industry_row_edits')
    ]);
    const customRows = {};
    for (const r of (cRes.results || [])) {
      const bktLow = String(r.bucket || '').trim().toLowerCase();
      if (!canDomPartners && r.bucket && PARTNER_DOM_BKTS_EDGE.has(bktLow)) continue;
      if (!canDomBooks && r.bucket && BOOKS_DOM_BKTS_EDGE.has(bktLow)) continue;
      const co = String(r.company || '').trim();
      if (restrictRls && (!co || !canAccessCompany(session, co))) continue;
      const obj = safeJsonParse(r.payload_json, null);
      if (r.bucket && obj) {
        if (!customRows[r.bucket]) customRows[r.bucket] = [];
        if (TRD_RES_DOM_BKTS_EDGE.has(bktLow)) customRows[r.bucket].push(redactTrdReservationRowForBooksLens(obj, canDomBooks));
        else if (TRD_IMPORT_LANDED_BKTS_EDGE.has(bktLow)) customRows[r.bucket].push(redactTrdImportLandedForLensEdge(obj, canDomExp, canDomTax));
        else customRows[r.bucket].push(obj);
      }
    }
    const rowEdits = {};
    for (const r of (eRes.results || [])) {
      const obj = safeJsonParse(r.payload_json, null);
      if (!r.edit_key || !obj) continue;
      const edTbl = String(obj.domainTblKey || '').trim().toLowerCase();
      if (!canDomPartners && (PARTNER_DOM_BKTS_EDGE.has(edTbl) || PARTNER_EDIT_KEY_RE_EDGE.test(String(r.edit_key)))) continue;
      if (!canDomBooks && (BOOKS_DOM_BKTS_EDGE.has(edTbl) || BOOKS_EDIT_KEY_RE_EDGE.test(String(r.edit_key)))) continue;
      if (restrictRls) {
        const edCo = String(obj.company || obj.fromCo || obj.resort || obj.entity || '').trim();
        if (!edCo || !canAccessCompany(session, edCo)) continue;
      }
      const isTrdResEd = TRD_RES_DOM_BKTS_EDGE.has(edTbl) || TRD_RES_EDIT_KEY_RE_EDGE.test(String(r.edit_key));
      const isTrdImpEd = TRD_IMPORT_LANDED_BKTS_EDGE.has(edTbl) || TRD_IMPORT_LANDED_EDIT_RE_EDGE.test(String(r.edit_key));
      if (isTrdResEd) rowEdits[r.edit_key] = redactTrdReservationRowForBooksLens(obj, canDomBooks);
      else if (isTrdImpEd) rowEdits[r.edit_key] = redactTrdImportLandedForLensEdge(obj, canDomExp, canDomTax);
      else rowEdits[r.edit_key] = obj;
    }
    return jsonResponse({ ok: true, industryCustomRows: customRows, industryRowEdits: rowEdits });
  }

  const perms = getSessionWritePerms(session);
  if (!perms.canEnterAny && !perms.modifyData && !perms.modifyText && !perms.voidData) {
    return jsonResponse({ ok: false, error: 'Role permission: read-only seat cannot modify domain records.' }, 403);
  }
  if (body && body.op === 'rollback') {
    const shChk = checkRequestShellVer(request);
    if (!shChk.ok) return shChk.response;
    const tokRes = await takeRollbackToken(env.DB, 'industry_domain_store', body.rollbackToken, session);
    if (!tokRes.ok) return jsonResponse({ ok: false, error: tokRes.error }, tokRes.status || 400);
    const entry = tokRes.entry;
    const rbRows = Array.isArray(entry.rows) ? entry.rows : [];
    const rbEdits = Array.isArray(entry.edits) ? entry.edits : [];
    for (const it of rbRows) {
      const cur = await env.DB.prepare(
        'SELECT rev, voided, company, updated_at, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2'
      ).bind(it.bucket, it.id).first();
      if (it.op === 'purge') {
        if (cur) return jsonResponse({ ok: false, error: 'Rollback conflict: purged domain row was recreated.' }, 409);
      } else {
        if (!cur || Number(cur.rev || 1) !== Number(it.writtenRev || 1) || Number(cur.voided || 0) !== Number(it.writtenVoid || 0) || String(cur.payload_json || '') !== String(it.writtenPayload || '')) {
          return jsonResponse({ ok: false, error: 'Rollback conflict: domain row was modified after commit.' }, 409);
        }
      }
    }
    for (const it of rbEdits) {
      const cur = await env.DB.prepare(
        'SELECT rev, voided, updated_at, payload_json FROM industry_row_edits WHERE edit_key = ?1'
      ).bind(it.editKey).first();
      if (it.op === 'purge') {
        if (cur) return jsonResponse({ ok: false, error: 'Rollback conflict: purged domain edit was recreated.' }, 409);
      } else {
        if (!cur || Number(cur.rev || 1) !== Number(it.writtenRev || 1) || Number(cur.voided || 0) !== Number(it.writtenVoid || 0) || String(cur.payload_json || '') !== String(it.writtenPayload || '')) {
          return jsonResponse({ ok: false, error: 'Rollback conflict: domain edit was modified after commit.' }, 409);
        }
      }
    }
    const rbStmts = [];
    for (const it of rbRows) {
      if (it.existed) {
        rbStmts.push(env.DB.prepare(
          'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
        ).bind(it.bucket, it.id, it.prevCompany || '', Number(it.prevRev || 1), Number(it.prevVoid || 0), it.prevTs || '', it.prevPayload || '{}'));
      } else {
        rbStmts.push(env.DB.prepare(
          'DELETE FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2'
        ).bind(it.bucket, it.id));
      }
    }
    for (const it of rbEdits) {
      if (it.existed) {
        rbStmts.push(env.DB.prepare(
          'INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5)'
        ).bind(it.editKey, Number(it.prevRev || 1), Number(it.prevVoid || 0), it.prevTs || '', it.prevPayload || '{}'));
      } else {
        rbStmts.push(env.DB.prepare(
          'DELETE FROM industry_row_edits WHERE edit_key = ?1'
        ).bind(it.editKey));
      }
    }
    const geoAuditIds = Array.isArray(entry.geoAuditIds) ? entry.geoAuditIds.filter(Boolean) : [];
    for (const gid of geoAuditIds) {
      rbStmts.push(env.DB.prepare('DELETE FROM geo_audit_log WHERE id = ?1').bind(String(gid)));
    }
    if (rbStmts.length) await execBatchedStmts(env.DB, rbStmts);
    return jsonResponse({ ok: true, rolledBack: true, rows: rbRows.length, edits: rbEdits.length });
  }
  const customMap = (body && body.industryCustomRows && typeof body.industryCustomRows === 'object') ? body.industryCustomRows : {};
  const editsMap = (body && body.industryRowEdits && typeof body.industryRowEdits === 'object') ? body.industryRowEdits : {};
  let savedRows = 0;
  let savedEdits = 0;
  let ignoredServerOwned = 0;   // rows and patches aimed at server-totalled till close rows
  // Sent statement and Rate Changes marks this seat may not change: left as stored and named in the answer, so one
  // refused mark never holds up the device's other saves (the app reloads the stored copy of each)
  const refusedMarks = [];
  let rlsSkipped = 0;

  const pendingRowWrites = [];
  const pendingEditWrites = [];
  const pendingPurgeRows = [];
  const pendingPurgeEdits = [];
  const rbRowsMeta = [];
  const rbEditsMeta = [];
  const pendingDomainGeoAudits = [];
  let deferredNon403 = null;
  const rejectDomainGeo403 = async (errMsg, target = {}) => {
    await recordGeoAuditEvent(env.DB, request, session, {
      action: 'blocked_403',
      outcome: 'blocked_403',
      source: 'industry_domain_store',
      industry: target.industry || 'manufacturing',
      company: target.company || '',
      target_type: 'domain_location',
      target_id: target.target_id || '',
      target_label: target.target_label || 'Domain Location',
      detail: Object.assign({ error: errMsg }, target.detail || {})
    });
    return jsonResponse({ ok: false, error: errMsg }, 403);
  };

  for (const [bucket, arr] of Object.entries(customMap)) {
    if (!bucket || !Array.isArray(arr)) continue;
    const bLow = String(bucket).trim().toLowerCase();
    const isTrdResBkt = TRD_RES_DOM_BKTS_EDGE.has(bLow);
    const isTrdImpBkt = TRD_IMPORT_LANDED_BKTS_EDGE.has(bLow);
    const isCatMediaBkt = CATALOG_MEDIA_DOM_BKTS_EDGE.has(bLow);
    if (isTrdResBkt && !canDomTrdRes) {
      return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to manage stock reservations.' }, 403);
    }
    if (isCatMediaBkt && !canDomCatMedia) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor, or catalog manager permission required to manage catalog media.' }, 403);
    }
    if (!canDomPartners && PARTNER_DOM_BKTS_EDGE.has(bLow)) {
      return jsonResponse({ ok: false, error: 'Books and Partner Splits permissions required to modify shareholder or partner ledgers.' }, 403);
    }
    if (!canDomBooks && BOOKS_DOM_BKTS_EDGE.has(bLow)) {
      return jsonResponse({ ok: false, error: 'Books permission required to modify customer collection promises.' }, 403);
    }
    for (const rawR of arr) {
      if (!rawR || typeof rawR !== 'object') continue;
      if (isCatMediaBkt) {
        const cmChk = validateCatalogMediaRowEdge(rawR);
        if (!cmChk.ok) return jsonResponse({ ok: false, error: cmChk.error }, cmChk.status);
      }
      const ridRaw = rawR.id || rawR.code;  // the value the row id is read from
      if (ridRaw != null && typeof ridRaw === 'object') { ignoredServerOwned++; continue; }
      const rid = String(rawR.id || rawR.code || '').trim();
      if (!rid) continue;
      if (isServerOwnedCustomRow(bucket, rid)) { ignoredServerOwned++; continue; }
      // The stock guard is checked further down, only on a row this request would write: a copy that is unchanged,
      // or older than the stored row, is skipped there and must not refuse the seat's whole save.
      const hspInvGuardRow = (bLow === 'hsp_inv_moves' || bLow === 'hsp_inv_counts') && !canDomHspOpening;
      const gpsValidR = validateRecordGpsCoords(rawR);
      const r = gpsValidR ? normalizeIncomingSiteCoordAliases(rawR) : Object.assign({}, rawR);
      const co = canonicalizeCompanyName(r.company || r.fromCo || r.resort || r.entity || '');
      const rowInd = inferDomainIndustry(r, bucket);
      if (restrictRls && (!co || !canAccessCompany(session, co) || (rowInd && !canAccessGeoIndustrySession(session, rowInd)))) {
        return jsonResponse({ ok: false, error: 'Row-level security: cannot save domain rows outside your assigned companies or industries.' }, 403);
      }
      const incRev = Number(r.rev || 1);
      const incVoid = r.voided ? 1 : 0;
      const incTs = String(r.updated_at || r._createdAt || '');
      const ex = await env.DB.prepare(
        'SELECT rev, voided, company, updated_at, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2'
      ).bind(bucket, rid).first();
      let rowToWrite = Object.assign({}, r);
      const serverVoidNow = new Date().toISOString();
      if (ex) {
        const exObj = safeJsonParse(ex.payload_json, {});
        if (!canDomTrdPacking && isTrdPackingScanMutationEdge(bucket, r, exObj)) {
          return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Inventory/Import modifier permission required for Packing List and VIN batch updates.' }, 403);
        }
        if (!canDomTrdLc && isTrdLandedAllocMutationEdge(bucket, r, exObj)) {
          return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Purchasing permission required to allocate landed cost.' }, 403);
        }
        if (!canDomTrdPrice && (isTrdShowroomPriceMutationEdge(bucket, r, exObj) || (Boolean(incVoid) && isTrdShowroomPriceProtectedRecordEdge(exObj, bucket)))) {
          return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to edit Trading showroom prices.' }, 403);
        }
        const exCo = canonicalizeCompanyName(ex.company || (exObj && (exObj.company || exObj.fromCo || exObj.resort || exObj.entity)) || '');
        const exInd = inferDomainIndustry(exObj, bucket);
        if (restrictRls && (!exCo || !canAccessCompany(session, exCo) || (exInd && !canAccessGeoIndustrySession(session, exInd)))) {
          return jsonResponse({ ok: false, error: 'Row-level security: cannot overwrite domain rows outside your assigned companies or industries.' }, 403);
        }
        const exVoid = Number(ex.voided || 0);
        const exRev = Number(ex.rev || 1);
        const voidNoteChanged = Boolean(exVoid) && Boolean(incVoid) && hasVoidReasonChange(exObj, r);
        if (gpsValidR && Boolean(exVoid) === Boolean(incVoid) && !voidNoteChanged && !hasGpsFieldMutation(exObj, r) && !hasNonVoidFieldChange(exObj, r, bucket) && !hasBookScopeDeltaForDomain(exObj, r)) continue;
        if (exVoid && !incVoid && (!session || !session.build_ticket) && isSyncTwinVoidBy(exObj)) {
          return jsonResponse({ ok: false, error: 'Synced workbook rows cannot be restored directly.' }, 403);
        }
        if (exVoid && !incVoid && exRev >= incRev) {
          // Another device saved a schedule under this id and undid it; this one, made on a device that never saw
          // it, would be dropped here while the answer says OK. Refused instead, before anything in the request
          // is written.
          if (isVoidedScheduleIdReuse(bucket, exObj, r)) {
            if (!deferredNon403) {
              deferredNon403 = {
                body: { ok: false, error: VOIDED_ID_CONFLICT_ERROR, code: VOIDED_ID_CONFLICT_CODE, bucket: String(bucket), id: rid },
                status: 409
              };
            }
            continue;
          }
          continue;
        }
        if (exRev > incRev && !(incVoid && !exVoid)) continue;
        if (hspInvGuardRow && await isHspInvGuardedRowMutationEdge(bucket, rawR, safeJsonParse(ex.payload_json, null), hspInvLookDom, canDomTrdRes)) {
          // An older copy (a void made before another seat restored the row) is not this seat's to apply: left
          // unwritten like any out-of-date copy, so the rest of the save goes through.
          if (exRev > incRev) continue;
          return jsonResponse({ ok: false, error: hspInvRefusedDom }, 403);
        }
        if ((hasExplicitOfficialOnlyWrite(r, exObj) || hasBookScopeMutationOnly(r, exObj) || (hasBookScopeDeltaForDomain(exObj, r) && !(Boolean(exVoid) !== Boolean(incVoid)))) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
          return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
        }
        if (!perms.voidData && !(isCatMediaBkt && canDomCatMedia) && (Boolean(exVoid) !== Boolean(incVoid) || voidNoteChanged)) {
          return jsonResponse({ ok: false, error: 'Role permission: seat cannot void or unvoid domain records.' }, 403);
        }
        const isSparsePureVoid = Boolean(
          (Boolean(exVoid) !== Boolean(incVoid) || voidNoteChanged) && !hasExplicitGpsKeyInPayload(r) && !hasNonVoidFieldChange(exObj, r, bucket)
        );
        if (isSparsePureVoid) {
          rowToWrite = restoreGpsFieldsFromBase(Object.assign({}, exObj, r), exObj);
          if (voidNoteChanged) applyExplicitVoidReason(rowToWrite, r);
          if (!incVoid) {
            stripVoidFields(rowToWrite);
          }
        }
        const gpsChanged = hasGpsFieldMutation(exObj, rowToWrite);
        if (!perms.canWriteGeoConfig && gpsChanged) {
          return await rejectDomainGeo403('Supervisor + Entry or Geo-authorized seat required to modify location coordinates.', { industry: rowInd || exInd, company: co || exCo, target_id: rid, target_label: String(r.name || exObj.name || rid), detail: { bucket } });
        }
        const mergedForRowPrice = Object.assign({}, exObj, rowToWrite);
        const allowTrdPriceRow = Boolean(!gpsChanged && Boolean(exVoid) === Boolean(incVoid) && !incVoid && canDomTrdPrice && isPureTrdShowroomPriceEditEdge(bucket, mergedForRowPrice, exObj));
        if (!perms.modifyText && !perms.modifyData && !((isTrdResBkt && canDomTrdRes) || (isCatMediaBkt && canDomCatMedia))) {
          const allowVoidOnly = Boolean(perms.voidData && (Boolean(exVoid) !== Boolean(incVoid) || voidNoteChanged) && !gpsChanged && !hasNonVoidFieldChange(exObj, rowToWrite, bucket));
          if (!allowVoidOnly && !allowTrdPriceRow) {
            return jsonResponse({ ok: false, error: 'Role permission: read-only seat cannot modify existing domain records.' }, 403);
          }
          if (allowTrdPriceRow) {
            rowToWrite = mergedForRowPrice;
          }
          if (voidNoteChanged) {
            rowToWrite = Object.assign({}, exObj, {
              rev: incRev,
              updated_at: incTs || exObj.updated_at || serverVoidNow
            });
            applyExplicitVoidReason(rowToWrite, r);
          }
        }
        if (!gpsValidR) {
          if (!deferredNon403) deferredNon403 = { body: { ok: false, error: 'Invalid GPS coordinates.' }, status: 400 };
          continue;
        }
        if (perms.modifyText && !perms.modifyData && !allowTrdPriceRow) {
          enforceStrictNumericLockFromOrig(exObj, rowToWrite);
        }
        sanitizeIncomingTwinKeys(rowToWrite, exObj, session, perms);
        preserveBookScopeForUntaxedSeat(rowToWrite, exObj, session);
        if (isTrdResBkt) preserveTrdResDepositForNoBooks(rowToWrite, exObj, canDomBooks);
        if (isTrdImpBkt) preserveTrdImportVatForNoTaxEdge(rowToWrite, exObj, canDomExp, canDomTax);
        if (!exVoid && incVoid) {
          const vrErr = checkMandatoryVoidReasonEdge(bucket, rowToWrite, session, await loadVoidReasonRuleCfgEdge(env.DB), exObj);
          if (vrErr) {
            if (!deferredNon403) deferredNon403 = { body: vrErr, status: 400 };
            continue;
          }
        }
        enforceServerVoidActorFields(rowToWrite, exObj, session, serverVoidNow);
        if (gpsChanged) {
          const ev = detectRecordGeoAuditEvent('sites', exObj, rowToWrite, 'industry_domain_store', rowInd || exInd);
          if (ev) pendingDomainGeoAudits.push(ev);
        }
      } else {
        if (hspInvGuardRow && await isHspInvGuardedRowMutationEdge(bucket, rawR, null, hspInvLookDom, canDomTrdRes)) {
          return jsonResponse({ ok: false, error: hspInvRefusedDom }, 403);
        }
        if (!canDomTrdPacking && isTrdPackingScanMutationEdge(bucket, r, null)) {
          return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Inventory/Import modifier permission required for Packing List and VIN batch updates.' }, 403);
        }
        if (!canDomTrdLc && isTrdLandedAllocMutationEdge(bucket, r, null)) {
          return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Purchasing permission required to allocate landed cost.' }, 403);
        }
        if (!canDomTrdPrice && isTrdShowroomPriceMutationEdge(bucket, r, null)) {
          return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to edit Trading showroom prices.' }, 403);
        }
        if (!perms.canEnterAny && !((isTrdResBkt && canDomTrdRes) || (isCatMediaBkt && canDomCatMedia))
          && !(canDomTrdRes && await isHspInvCountCloseCreateEdge(bucket, rawR, hspInvLookDom, hspInvClosedDom))) {
          return jsonResponse({ ok: false, error: 'Role permission: seat cannot create domain records.' }, 403);
        }
        if ((hasExplicitOfficialOnlyWrite(r) || hasBookScopeMutationOnly(r, null)) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
          return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
        }
        if (!perms.voidData && !(isCatMediaBkt && canDomCatMedia) && Boolean(incVoid)) {
          return jsonResponse({ ok: false, error: 'Role permission: seat cannot create voided domain records.' }, 403);
        }
        if (!perms.canWriteGeoConfig && (hasAnyGpsField(r) || hasExplicitGpsKeyInPayload(r))) {
          return await rejectDomainGeo403('Supervisor + Entry or Geo-authorized seat required to pin location coordinates.', { industry: rowInd, company: co, target_id: rid, target_label: String(r.name || rid), detail: { bucket } });
        }
        if (!gpsValidR) {
          if (!deferredNon403) deferredNon403 = { body: { ok: false, error: 'Invalid GPS coordinates.' }, status: 400 };
          continue;
        }
        sanitizeIncomingTwinKeys(rowToWrite, null, session, perms);
        preserveBookScopeForUntaxedSeat(rowToWrite, null, session);
        if (isTrdResBkt) preserveTrdResDepositForNoBooks(rowToWrite, null, canDomBooks);
        if (isTrdImpBkt) preserveTrdImportVatForNoTaxEdge(rowToWrite, null, canDomExp, canDomTax);
        if (incVoid) {
          const vrErr = checkMandatoryVoidReasonEdge(bucket, rowToWrite, session, await loadVoidReasonRuleCfgEdge(env.DB), null);
          if (vrErr) {
            if (!deferredNon403) deferredNon403 = { body: vrErr, status: 400 };
            continue;
          }
        }
        enforceServerVoidActorFields(rowToWrite, null, session, serverVoidNow, { allowInitialSeedEdit: !incVoid });
        const ev = detectRecordGeoAuditEvent('sites', null, rowToWrite, 'industry_domain_store', rowInd);
        if (ev) pendingDomainGeoAudits.push(ev);
      }
      const effRev = Number(rowToWrite.rev || incRev);
      const writtenPayload = JSON.stringify(rowToWrite);
      pendingRowWrites.push([bucket, rid, co, effRev, incVoid, incTs, writtenPayload]);
      rbRowsMeta.push({
        op: 'write',
        bucket,
        id: rid,
        existed: Boolean(ex),
        prevCompany: ex ? String(ex.company || '') : '',
        prevRev: ex ? Number(ex.rev || 1) : 1,
        prevVoid: ex ? Number(ex.voided || 0) : 0,
        prevTs: ex ? String(ex.updated_at || '') : '',
        prevPayload: ex ? String(ex.payload_json || '{}') : '',
        writtenRev: effRev,
        writtenVoid: incVoid,
        writtenPayload
      });
    }
  }

  for (const [ek, rawEv] of Object.entries(editsMap)) {
    if (!ek || !rawEv || typeof rawEv !== 'object') continue;
    const edTblChk = String(rawEv.domainTblKey || '').trim().toLowerCase();
    const isTrdResEdit = TRD_RES_DOM_BKTS_EDGE.has(edTblChk) || TRD_RES_EDIT_KEY_RE_EDGE.test(String(ek));
    const isCatMediaEdit = CATALOG_MEDIA_DOM_BKTS_EDGE.has(edTblChk) || CATALOG_MEDIA_EDIT_KEY_RE_EDGE.test(String(ek));
    if (isTrdResEdit && !canDomTrdRes) {
      return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to modify stock reservation edits.' }, 403);
    }
    if (isCatMediaEdit && !canDomCatMedia) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor, or catalog manager permission required to modify catalog media edits.' }, 403);
    }
    if (isCatMediaEdit) {
      const cmEdCheck = validateCatalogMediaRowEdge(rawEv, { requireTarget: false });
      if (!cmEdCheck.ok) {
        return jsonResponse({ ok: false, error: cmEdCheck.error }, cmEdCheck.status);
      }
    }
    if (!canDomPartners && (PARTNER_DOM_BKTS_EDGE.has(edTblChk) || PARTNER_EDIT_KEY_RE_EDGE.test(String(ek)))) {
      return jsonResponse({ ok: false, error: 'Books and Partner Splits permissions required to modify shareholder or partner edits.' }, 403);
    }
    if (!canDomBooks && (BOOKS_DOM_BKTS_EDGE.has(edTblChk) || BOOKS_EDIT_KEY_RE_EDGE.test(String(ek)))) {
      return jsonResponse({ ok: false, error: 'Books permission required to modify customer collection promise edits.' }, 403);
    }
    if (isServerOwnedRowEditKey(ek, rawEv)) { ignoredServerOwned++; continue; }
    const isPeriodLockWf = /^WF::(period_close|hld_close_gate)::/i.test(ek);
    const isPeriodCloseWf = /^WF::(period_close|hld_close_gate|mfg_accrual_cutoff|hsp_membership_amort|re_deferred_rent_amort|trd_period_close|ins_renewal_binder)::/i.test(ek);
    if (isPeriodCloseWf && !perms.voidData) {
      return jsonResponse({ ok: false, error: 'Supervisor or Owner permission is required to lock or reopen an accounting period.' }, 403);
    }
    const isGuardedMark = isGuardedWorkflowMarkKey(ek);
    const isStmtMark = STMT_SENT_MARK_RE.test(ek);
    const isNightCashMark = NIGHT_CASH_HANDOVER_MARK_PREFIX_RE.test(ek);
    const gpsValidE = validateRecordGpsCoords(rawEv);
    const ev = gpsValidE ? normalizeIncomingSiteCoordAliases(rawEv) : Object.assign({}, rawEv);
    const edCo = canonicalizeCompanyName(ev.company || ev.fromCo || ev.resort || ev.entity || '');
    const edInd = inferDomainIndustry(ev, ek);
    if (restrictRls && (!edCo || !canAccessCompany(session, edCo) || (edInd && !canAccessGeoIndustrySession(session, edInd)))) {
      return jsonResponse({ ok: false, error: 'Row-level security: cannot save domain edits outside your assigned companies or industries.' }, 403);
    }
    const incRev = Number(ev.rev || 1);
    const incVoid = ev.voided ? 1 : 0;
    const incTs = String(ev.updated_at || ev.updatedAt || '');
    const ex = await env.DB.prepare('SELECT rev, voided, updated_at, payload_json FROM industry_row_edits WHERE edit_key = ?1').bind(ek).first();
    // The stock guard is checked further down, only on an edit this request would write (as for rows).
    let editToWrite = Object.assign({}, ev);
    const serverEditVoidNow = new Date().toISOString();
    if (ex) {
      const exObj = safeJsonParse(ex.payload_json, {});
      if (!canDomTrdPacking && isTrdPackingScanMutationEdge(ek, ev, exObj)) {
        return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Inventory/Import modifier permission required for Packing List and VIN batch updates.' }, 403);
      }
      const isTrdImpEdit = TRD_IMPORT_LANDED_BKTS_EDGE.has(edTblChk) || TRD_IMPORT_LANDED_EDIT_RE_EDGE.test(String(ek));
      if (!canDomTrdLc && isTrdLandedAllocMutationEdge(ek, ev, exObj)) {
        return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Purchasing permission required to allocate landed cost.' }, 403);
      }
      if (!canDomTrdPrice && (isTrdShowroomPriceMutationEdge(ek, ev, exObj) || (Boolean(incVoid) && isTrdShowroomPriceProtectedRecordEdge(exObj, ek)))) {
        return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to edit Trading showroom prices.' }, 403);
      }
      if (restrictRls) {
        const exCo = canonicalizeCompanyName((exObj && (exObj.company || exObj.fromCo || exObj.resort || exObj.entity)) || '');
        const exInd = inferDomainIndustry(exObj, ek);
        if (!exCo || !canAccessCompany(session, exCo) || (exInd && !canAccessGeoIndustrySession(session, exInd))) {
          return jsonResponse({ ok: false, error: 'Row-level security: cannot overwrite domain edits outside your assigned companies or industries.' }, 403);
        }
      }
      const exVoid = Number(ex.voided || 0);
      const exRev = Number(ex.rev || 1);
      const voidNoteChanged = Boolean(exVoid) && Boolean(incVoid) && hasVoidReasonChange(exObj, ev);
      if (gpsValidE && Boolean(exVoid) === Boolean(incVoid) && !voidNoteChanged && !hasGpsFieldMutation(exObj, ev) && !hasNonVoidFieldChange(exObj, ev) && !hasBookScopeDeltaForDomain(exObj, ev)) continue;
      if (exVoid && !incVoid && (!session || !session.build_ticket) && isSyncTwinVoidBy(exObj)) {
        return jsonResponse({ ok: false, error: 'Synced workbook rows cannot be restored directly.' }, 403);
      }
      if (exVoid && !incVoid && exRev >= incRev) continue;
      if (exRev > incRev && !(incVoid && !exVoid)) continue;
      // The stored edit is read too: an incoming edit naming no guarded bucket may still overwrite a guarded one.
      if (!canDomHspOpening && await isHspInvGuardedEditEdge(ek, rawEv, safeJsonParse(ex.payload_json, null), hspInvLookDom, canDomTrdRes)) {
        if (exRev > incRev) continue;  // an out-of-date copy: left unwritten, not refused
        return jsonResponse({ ok: false, error: hspInvRefusedDom }, 403);
      }
      if (isGuardedMark) {
        const markErr = guardedWorkflowMarkError(ek, Object.assign({}, exObj, { voided: Boolean(exVoid) }), ev, perms);
        if (markErr) { refusedMarks.push({ key: ek, error: markErr }); continue; }
      }
      if (!isGuardedMark && !isPeriodCloseWf && (hasExplicitOfficialOnlyWrite(ev, exObj) || hasBookScopeMutationOnly(ev, exObj) || (hasBookScopeDeltaForDomain(exObj, ev) && !(Boolean(exVoid) !== Boolean(incVoid)))) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
        return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
      }
      if (!perms.voidData && !(isCatMediaEdit && canDomCatMedia) && (Boolean(exVoid) !== Boolean(incVoid) || voidNoteChanged)) {
        return jsonResponse({ ok: false, error: 'Role permission: seat cannot void or unvoid domain records.' }, 403);
      }
      const isSparsePureVoid = Boolean(
        (Boolean(exVoid) !== Boolean(incVoid) || voidNoteChanged) && !hasExplicitGpsKeyInPayload(ev) && !hasNonVoidFieldChange(exObj, ev)
      );
      if (isSparsePureVoid) {
        editToWrite = restoreGpsFieldsFromBase(Object.assign({}, exObj, ev), exObj);
        if (voidNoteChanged) applyExplicitVoidReason(editToWrite, ev);
        if (!incVoid) {
          stripVoidFields(editToWrite);
        }
      }
      const gpsChanged = hasGpsFieldMutation(exObj, editToWrite);
      if (!perms.canWriteGeoConfig && gpsChanged) {
        return await rejectDomainGeo403('Supervisor + Entry or Geo-authorized seat required to modify location coordinates.', { industry: edInd, company: edCo, target_id: ek, target_label: String(editToWrite.name || exObj.name || ek), detail: { editKey: ek } });
      }
      const mergedForPrice = Object.assign({}, exObj, editToWrite);
      const allowTrdPriceEdit = Boolean(!gpsChanged && Boolean(exVoid) === Boolean(incVoid) && !incVoid && canDomTrdPrice && isPureTrdShowroomPriceEditEdge(ek, mergedForPrice, exObj));
      if (!perms.modifyText && !perms.modifyData && !((isTrdResEdit && canDomTrdRes) || (isCatMediaEdit && canDomCatMedia))) {
        const allowVoidOnly = Boolean(perms.voidData && (Boolean(exVoid) !== Boolean(incVoid) || voidNoteChanged) && !gpsChanged && !hasNonVoidFieldChange(exObj, editToWrite));
        const allowPeriodClose = Boolean((isPeriodLockWf || isStmtMark || isNightCashMark) && perms.voidData && !gpsChanged);
        const mergedForSale = Object.assign({}, exObj, editToWrite);
        const allowTrdSaleMark = Boolean(!gpsChanged && Boolean(exVoid) === Boolean(incVoid) && !incVoid && canMarkTrdTruckSoldEdge(ek, mergedForSale, exObj, perms));
        if (!allowVoidOnly && !allowPeriodClose && !allowTrdSaleMark && !allowTrdPriceEdit) {
          return jsonResponse({ ok: false, error: 'Role permission: read-only seat cannot modify existing domain records.' }, 403);
        }
        if (allowTrdSaleMark) {
          editToWrite = mergedForSale;
        } else if (allowTrdPriceEdit) {
          editToWrite = mergedForPrice;
        }
        if (voidNoteChanged) {
          editToWrite = Object.assign({}, exObj, {
            rev: incRev,
            updated_at: incTs || exObj.updated_at || serverEditVoidNow,
            updatedAt: incTs || exObj.updatedAt || serverEditVoidNow
          });
          applyExplicitVoidReason(editToWrite, ev);
        }
      }
      if (!gpsValidE) {
        if (!deferredNon403) deferredNon403 = { body: { ok: false, error: 'Invalid GPS coordinates.' }, status: 400 };
        continue;
      }
      if (perms.modifyText && !perms.modifyData && !isSparsePureVoid && !(isPeriodLockWf || isStmtMark || isNightCashMark) && !allowTrdPriceEdit) {
        enforceStrictNumericLockOnDomainEdit(exObj, editToWrite);
      }
      sanitizeIncomingTwinKeys(editToWrite, exObj, session, perms);
      preserveBookScopeForUntaxedSeat(editToWrite, exObj, session);
      if (isTrdImpEdit) preserveTrdImportVatForNoTaxEdge(editToWrite, exObj, canDomExp, canDomTax);
      if (!exVoid && incVoid && !/^WF::/i.test(ek)) {
        const vrErr = checkMandatoryVoidReasonEdge(editToWrite.domainTblKey || ek, editToWrite, session, await loadVoidReasonRuleCfgEdge(env.DB), exObj);
        if (vrErr) {
          if (!deferredNon403) deferredNon403 = { body: vrErr, status: 400 };
          continue;
        }
      }
      enforceServerVoidActorFields(editToWrite, exObj, session, serverEditVoidNow);
      if (gpsChanged) {
        const ev = detectRecordGeoAuditEvent('sites', exObj, editToWrite, 'industry_domain_store', edInd);
        if (ev) pendingDomainGeoAudits.push(ev);
      }
    } else {
      if (!canDomHspOpening && await isHspInvGuardedEditEdge(ek, rawEv, null, hspInvLookDom, canDomTrdRes)) {
        return jsonResponse({ ok: false, error: hspInvRefusedDom }, 403);
      }
      if (!canDomTrdPacking && isTrdPackingScanMutationEdge(ek, ev, null)) {
        return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Inventory/Import modifier permission required for Packing List and VIN batch updates.' }, 403);
      }
      const isTrdImpEditNew = TRD_IMPORT_LANDED_BKTS_EDGE.has(edTblChk) || TRD_IMPORT_LANDED_EDIT_RE_EDGE.test(String(ek));
      if (!canDomTrdLc && isTrdLandedAllocMutationEdge(ek, ev, null)) {
        return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Purchasing permission required to allocate landed cost.' }, 403);
      }
      if (!canDomTrdPrice && isTrdShowroomPriceMutationEdge(ek, ev, null)) {
        return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to edit Trading showroom prices.' }, 403);
      }
      if (isGuardedMark) {
        const markErr = guardedWorkflowMarkError(ek, null, ev, perms);
        if (markErr) { refusedMarks.push({ key: ek, error: markErr }); continue; }
      }
      if (!isGuardedMark && !isPeriodCloseWf && (hasExplicitOfficialOnlyWrite(ev) || hasBookScopeMutationOnly(ev, null)) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
        return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
      }
      if (!perms.voidData && !(isCatMediaEdit && canDomCatMedia) && Boolean(incVoid)) {
        return jsonResponse({ ok: false, error: 'Role permission: seat cannot void domain records.' }, 403);
      }
      if (!perms.canWriteGeoConfig && (hasAnyGpsField(ev) || hasExplicitGpsKeyInPayload(ev))) {
        return await rejectDomainGeo403('Supervisor + Entry or Geo-authorized seat required to modify location coordinates.', { industry: edInd, company: edCo, target_id: ek, target_label: String(ev.name || ek), detail: { editKey: ek } });
      }
      const allowTrdPriceNewEdit = Boolean(!incVoid && !hasAnyGpsField(ev) && !hasExplicitGpsKeyInPayload(ev) && canDomTrdPrice && isPureTrdShowroomPriceEditEdge(ek, ev, null));
      if (!perms.modifyText && !perms.modifyData && !((isTrdResEdit && canDomTrdRes) || (isCatMediaEdit && canDomCatMedia))) {
        const allowVoidOnly = Boolean(perms.voidData && incVoid && !hasAnyGpsField(ev) && !hasExplicitGpsKeyInPayload(ev));
        const allowPeriodClose = Boolean((isPeriodLockWf || isStmtMark || isNightCashMark) && perms.voidData && !hasAnyGpsField(ev) && !hasExplicitGpsKeyInPayload(ev));
        const allowTrdSaleMark = Boolean(!incVoid && !hasAnyGpsField(ev) && !hasExplicitGpsKeyInPayload(ev) && canMarkTrdTruckSoldEdge(ek, ev, null, perms));
        if (!allowVoidOnly && !allowPeriodClose && !allowTrdSaleMark && !allowTrdPriceNewEdit) {
          return jsonResponse({ ok: false, error: 'Role permission: read-only seat cannot edit domain records.' }, 403);
        }
      }
      if (!gpsValidE) {
        if (!deferredNon403) deferredNon403 = { body: { ok: false, error: 'Invalid GPS coordinates.' }, status: 400 };
        continue;
      }
      if (perms.modifyText && !perms.modifyData && !(isPeriodLockWf || isStmtMark || isNightCashMark) && !allowTrdPriceNewEdit) {
        enforceStrictNumericLockOnDomainEdit(null, editToWrite);
      }
      sanitizeIncomingTwinKeys(editToWrite, null, session, perms);
      preserveBookScopeForUntaxedSeat(editToWrite, null, session);
      if (isTrdImpEditNew) preserveTrdImportVatForNoTaxEdge(editToWrite, null, canDomExp, canDomTax);
      if (incVoid && !/^WF::/i.test(ek)) {
        const vrErr = checkMandatoryVoidReasonEdge(editToWrite.domainTblKey || ek, editToWrite, session, await loadVoidReasonRuleCfgEdge(env.DB), null);
        if (vrErr) {
          if (!deferredNon403) deferredNon403 = { body: vrErr, status: 400 };
          continue;
        }
      }
      enforceServerVoidActorFields(editToWrite, null, session, serverEditVoidNow, { allowInitialSeedEdit: !incVoid });
      const geoEv = detectRecordGeoAuditEvent('sites', null, editToWrite, 'industry_domain_store', edInd);
      if (geoEv) pendingDomainGeoAudits.push(geoEv);
    }
    const effEditRev = Number(editToWrite.rev || incRev);
    const writtenPayload = JSON.stringify(editToWrite);
    pendingEditWrites.push([ek, effEditRev, incVoid, incTs, writtenPayload]);
    rbEditsMeta.push({
      op: 'write',
      editKey: ek,
      existed: Boolean(ex),
      prevRev: ex ? Number(ex.rev || 1) : 1,
      prevVoid: ex ? Number(ex.voided || 0) : 0,
      prevTs: ex ? String(ex.updated_at || '') : '',
      prevPayload: ex ? String(ex.payload_json || '{}') : '',
      writtenRev: effEditRev,
      writtenVoid: incVoid,
      writtenPayload
    });
  }

  const purgedRows = Array.isArray(body && body.purgedRows) ? body.purgedRows : [];
  if ((purgedRows.length > 0 || (Array.isArray(body && body.purgedEditKeys) && body.purgedEditKeys.length > 0)) && !perms.modifyData && !perms.voidData) {
    return jsonResponse({ ok: false, error: 'Role permission: purge requires modify or void privileges.' }, 403);
  }
  for (const pr of purgedRows) {
    if (!pr || typeof pr !== 'object') continue;
    const bk = String(pr.bucket || '').trim();
    const rid = String(pr.row_id || pr.id || '').trim();
    if (!bk || !rid || isServerOwnedCustomRow(bk, rid)) continue;
    if (TRD_RES_DOM_BKTS_EDGE.has(bk.toLowerCase()) && !canDomTrdRes) {
      return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to purge stock reservation records.' }, 403);
    }
    if (CATALOG_MEDIA_DOM_BKTS_EDGE.has(bk.toLowerCase()) && !canDomCatMedia) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor, or catalog manager permission required to purge catalog media records.' }, 403);
    }
    if ((bk.toLowerCase() === 'hsp_inv_moves' || bk.toLowerCase() === 'hsp_inv_counts') && !canDomHspOpening) {
      const exPurgeInv = await env.DB.prepare('SELECT payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2').bind(bk, rid).first();
      if (exPurgeInv && await isHspInvGuardedRowMutationEdge(bk, null, safeJsonParse(exPurgeInv.payload_json, null), hspInvLookDom, canDomTrdRes)) {
        return jsonResponse({ ok: false, error: hspInvRefusedDom }, 403);
      }
    }
    if (!canDomPartners && PARTNER_DOM_BKTS_EDGE.has(bk.toLowerCase())) {
      return jsonResponse({ ok: false, error: 'Books and Partner Splits permissions required to purge shareholder or partner records.' }, 403);
    }
    if (!canDomBooks && BOOKS_DOM_BKTS_EDGE.has(bk.toLowerCase())) {
      return jsonResponse({ ok: false, error: 'Books permission required to purge customer collection promise records.' }, 403);
    }
    if (!canDomTrdPacking && rid.toUpperCase().startsWith('IMP-SCAN-')) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Inventory/Import modifier permission required to purge Packing List records.' }, 403);
    }
    const ex = await env.DB.prepare('SELECT rev, voided, company, updated_at, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2').bind(bk, rid).first();
    if (!ex) continue;
    const exObj = safeJsonParse(ex.payload_json, {});
    if (!canDomTrdPacking && isTrdPackingRecordEdge(exObj, rid)) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Inventory/Import modifier permission required to purge Packing List records.' }, 403);
    }
    if (!canDomTrdPrice && isTrdShowroomPriceProtectedRecordEdge(exObj, bk)) {
      return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to purge Trading showroom price records.' }, 403);
    }
    const exCo = canonicalizeCompanyName(ex.company || (exObj && (exObj.company || exObj.fromCo || exObj.resort || exObj.entity)) || '');
    const exInd = inferDomainIndustry(exObj, bk);
    if (restrictRls && (!exCo || !canAccessCompany(session, exCo) || (exInd && !canAccessGeoIndustrySession(session, exInd)))) {
      return jsonResponse({ ok: false, error: 'Row-level security: cannot purge domain rows outside your assigned companies or industries.' }, 403);
    }
    if (!perms.canWriteGeoConfig && hasAnyGpsField(exObj)) {
      return await rejectDomainGeo403('Supervisor + Entry or Owner permission required to purge pinned records.', { industry: exInd, company: exCo, target_id: rid, target_label: String(exObj.name || rid), detail: { bucket: bk } });
    }
    if (hasBookScopeDeltaForDomain(exObj, {}) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
      return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
    }
    if (!perms.modifyData && !perms.voidData) {
      return jsonResponse({ ok: false, error: 'Role permission: purge requires modify or void privileges.' }, 403);
    }
    pendingPurgeRows.push([bk, rid]);
    rbRowsMeta.push({
      op: 'purge',
      bucket: bk,
      id: rid,
      existed: true,
      prevCompany: String(ex.company || ''),
      prevRev: Number(ex.rev || 1),
      prevVoid: Number(ex.voided || 0),
      prevTs: String(ex.updated_at || ''),
      prevPayload: String(ex.payload_json || '{}')
    });
  }

  const purgedEditKeys = Array.isArray(body && body.purgedEditKeys) ? body.purgedEditKeys : [];
  for (const rawEk of purgedEditKeys) {
    const ek = String(rawEk || '').trim();
    if (!ek || isServerOwnedRowEditKey(ek)) continue;
    if (TRD_RES_EDIT_KEY_RE_EDGE.test(ek) && !canDomTrdRes) {
      return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to purge stock reservation edits.' }, 403);
    }
    if (!canDomHspOpening) {
      const exPe = await env.DB.prepare('SELECT payload_json FROM industry_row_edits WHERE edit_key = ?1').bind(ek).first();
      const exPeObj = exPe ? safeJsonParse(exPe.payload_json, null) : null;
      if (exPeObj && hspInvRowEditTargetEdge(ek, exPeObj) && await isHspInvGuardedEditEdge(ek, null, exPeObj, hspInvLookDom, canDomTrdRes)) {
        return jsonResponse({ ok: false, error: hspInvRefusedDom }, 403);
      }
    }
    if (CATALOG_MEDIA_EDIT_KEY_RE_EDGE.test(ek) && !canDomCatMedia) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor, or catalog manager permission required to purge catalog media edits.' }, 403);
    }
    if (!canDomPartners && PARTNER_EDIT_KEY_RE_EDGE.test(ek)) {
      return jsonResponse({ ok: false, error: 'Books and Partner Splits permissions required to purge shareholder or partner edits.' }, 403);
    }
    if (!canDomBooks && BOOKS_EDIT_KEY_RE_EDGE.test(ek)) {
      return jsonResponse({ ok: false, error: 'Books permission required to purge customer collection promise edits.' }, 403);
    }
    if (/^WF::(period_close|hld_close_gate|mfg_accrual_cutoff|hsp_membership_amort|re_deferred_rent_amort|trd_period_close|ins_renewal_binder)::/i.test(ek) && !perms.voidData) {
      return jsonResponse({ ok: false, error: 'Supervisor or Owner permission is required to purge period-close locks.' }, 403);
    }
    const ex = await env.DB.prepare('SELECT rev, voided, updated_at, payload_json FROM industry_row_edits WHERE edit_key = ?1').bind(ek).first();
    if (!ex) continue;
    const exObj = safeJsonParse(ex.payload_json, {});
    if (!canDomTrdPacking && TRD_PACKING_EDIT_RE_EDGE.test(ek) && isTrdPackingRecordEdge(exObj, ek)) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor + Entry, or authorized Inventory/Import modifier permission required to purge Packing List or VIN edits.' }, 403);
    }
    if (!canDomTrdPrice && isTrdShowroomPriceProtectedRecordEdge(exObj, ek)) {
      return jsonResponse({ ok: false, error: 'Owner or Supervisor permission required to purge Trading showroom price edits.' }, 403);
    }
    if (isGuardedWorkflowMarkKey(ek)) {
      const markErr = guardedWorkflowMarkError(ek, Object.assign({}, exObj, { voided: Boolean(Number(ex.voided || 0)) }), null, perms);
      if (markErr) { refusedMarks.push({ key: ek, error: markErr }); continue; }
    }
    const exCoEd = canonicalizeCompanyName((exObj && (exObj.company || exObj.fromCo || exObj.resort || exObj.entity)) || '');
    const exIndEd = inferDomainIndustry(exObj, ek);
    if (restrictRls) {
      if (!exCoEd || !canAccessCompany(session, exCoEd) || (exIndEd && !canAccessGeoIndustrySession(session, exIndEd))) {
        return jsonResponse({ ok: false, error: 'Row-level security: cannot purge domain edits outside your assigned companies or industries.' }, 403);
      }
    }
    if (!perms.canWriteGeoConfig && hasAnyGpsField(exObj)) {
      return await rejectDomainGeo403('Supervisor + Entry or Owner permission required to purge pinned records.', { industry: exIndEd, company: exCoEd, target_id: ek, target_label: String(exObj.name || ek), detail: { editKey: ek } });
    }
    if (hasBookScopeDeltaForDomain(exObj, {}) && (!canTouchBookScope(session) || (perms.modifyText && !perms.modifyData))) {
      return jsonResponse({ ok: false, error: 'Seat cannot modify Official Books or Official Only classification.' }, 403);
    }
    if (!perms.modifyData && !perms.voidData) {
      return jsonResponse({ ok: false, error: 'Role permission: purge requires modify or void privileges.' }, 403);
    }
    if (hasAnyGpsField(exObj)) {
      const evP = detectRecordGeoAuditEvent('sites', exObj, { name: exObj.name, company: exCoEd, _pinCleared: true }, 'industry_domain_store', exIndEd);
      if (evP) pendingDomainGeoAudits.push(evP);
    }
    pendingPurgeEdits.push(ek);
    rbEditsMeta.push({
      op: 'purge',
      editKey: ek,
      existed: true,
      prevRev: Number(ex.rev || 1),
      prevVoid: Number(ex.voided || 0),
      prevTs: String(ex.updated_at || ''),
      prevPayload: String(ex.payload_json || '{}')
    });
  }

  if (
    pendingRowWrites.length === 0 &&
    pendingEditWrites.length === 0 &&
    pendingPurgeRows.length === 0 &&
    pendingPurgeEdits.length === 0 &&
    rlsSkipped > 0
  ) {
    return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity domain write.' }, 403);
  }
  if (refusedMarks.length && !pendingRowWrites.length && !pendingEditWrites.length && !pendingPurgeRows.length && !pendingPurgeEdits.length) {
    return jsonResponse({ ok: false, error: refusedMarks[0].error, refusedMarks }, 403);
  }
  const shChk = checkRequestShellVer(request);
  if (!shChk.ok) return shChk.response;
  if (deferredNon403) {
    return jsonResponse(deferredNon403.body, deferredNon403.status);
  }
  // Old seed ids still in use (counts only; see legacy_ids.js). Recorded only after RBAC and shell checks pass.
  const legacyHitsTask = scheduleLegacyIdHits(env, ctx, collectLegacyCandidates(body));
  if (legacyHitsTask) await legacyHitsTask;

  for (const args of pendingRowWrites) {
    await env.DB.prepare(
      'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
    ).bind(...args).run();
    savedRows++;
  }
  for (const args of pendingEditWrites) {
    await env.DB.prepare(
      'INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5)'
    ).bind(...args).run();
    savedEdits++;
  }
  let deletedLegacyRows = 0;
  for (const [bk, rid] of pendingPurgeRows) {
    await env.DB.prepare('DELETE FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2').bind(bk, rid).run();
    deletedLegacyRows++;
  }
  let deletedLegacyEdits = 0;
  for (const ek of pendingPurgeEdits) {
    await env.DB.prepare('DELETE FROM industry_row_edits WHERE edit_key = ?1').bind(ek).run();
    deletedLegacyEdits++;
  }
  const geoAuditIds = [];
  for (const geoEv of pendingDomainGeoAudits) {
    try {
      const gaid = await recordGeoAuditEvent(env.DB, request, session, geoEv);
      if (typeof gaid === 'string' && gaid) geoAuditIds.push(gaid);
    } catch (_) {}
  }

  let rollbackToken = '';
  const actorKey = getSessionActorKey(session);
  if (actorKey && (rbRowsMeta.length > 0 || rbEditsMeta.length > 0 || geoAuditIds.length > 0)) {
    try {
      rollbackToken = await storeRollbackToken(env.DB, {
        kind: 'industry_domain_store',
        actor: actorKey,
        rows: rbRowsMeta,
        edits: rbEditsMeta,
        geoAuditIds
      });
    } catch (_) {}
  }

  return jsonResponse({
    ok: true,
    rows: savedRows,
    edits: savedEdits,
    deletedLegacyRows,
    deletedLegacyEdits,
    ignoredServerOwned,
    ...(refusedMarks.length ? { refusedMarks } : {}),
    ...(rollbackToken ? { rollbackToken } : {})
  });
}

function buildBoundRecordUpsertStmt(db, canonTable, cols, rawRec) {
  let rec = rawRec;
  if (cols.has('company') && rec.company) {
    rec = Object.assign({}, rec, { company: canonicalizeCompanyName(rec.company) });
  }
  const colNames = [];
  const bindVals = [];
  for (const [k, rawV] of Object.entries(rec)) {
    if (!cols.has(k) || k === 'payload_json') continue;
    let v = rawV;
    if (typeof v === 'boolean') v = v ? 1 : 0;
    else if (v !== null && typeof v === 'object') v = JSON.stringify(v);
    colNames.push(k);
    bindVals.push(v === undefined ? null : v);
  }
  if (cols.has('payload_json')) {
    colNames.push('payload_json');
    bindVals.push(JSON.stringify(rec));
  }
  const placeholders = colNames.map((_, idx) => `?${idx + 1}`).join(',');
  return db.prepare(
    `INSERT OR REPLACE INTO ${canonTable} (${colNames.join(',')}) VALUES (${placeholders})`
  ).bind(...bindVals);
}

async function execBatchedStmts(db, stmts, chunkSize = 80) {
  for (let i = 0; i < stmts.length; i += chunkSize) {
    await db.batch(stmts.slice(i, i + chunkSize));
  }
}

const SEED_RECORDS_BUCKET_TABLES = new Set([
  'sales_tickets', 'raw_purchases', 'fuel_intakes', 'expenses', 'receipts', 'customer_receipts',
  'settlements', 'supplier_payments', 'salaries', 'salary_payments', 'attendance',
  'external_movements', 'loan_settlements', 'loans', 'conversions', 'daily_totals', 'expense_items'
]);
const SPINE_BUCKET_TABLES = new Set([
  'expenses', 'recurring_expenses', 'salaries', 'salary_payments', 'settlements', 'supplier_payments'
]);

async function loadBucketSeedJson(r2Cache, env, r2Key) {
  if (r2Cache.has(r2Key)) return r2Cache.get(r2Key);
  let parsed = null;
  try {
    if (env && env.BUCKET && typeof env.BUCKET.get === 'function') {
      const obj = await env.BUCKET.get(r2Key);
      if (obj) {
        parsed = typeof obj.json === 'function' ? await obj.json() : JSON.parse(await obj.text());
      }
    }
  } catch (_) {
    parsed = null;
  }
  r2Cache.set(r2Key, parsed);
  return parsed;
}

function findPackedSeedRowById(doc, mode, tableKeys, crKey, canonTable, targetId) {
  if (!doc || typeof doc !== 'object') return { found: false, row: null, hasTable: false };
  const mapRoot = mode === 'industries' ? doc.tables : doc.records;
  if (!mapRoot || typeof mapRoot !== 'object') return { found: false, row: null, hasTable: false };
  const pool = Array.isArray(doc._s) ? doc._s : [];
  let hasTable = false;

  for (const tk of tableKeys) {
    const tbl = mapRoot[tk];
    if (!tbl) continue;
    hasTable = true;
    if (Array.isArray(tbl)) {
      for (const r of tbl) {
        if (r && typeof r === 'object' && String(r.id || '').trim() === targetId) {
          return { found: true, row: Object.assign({}, r), hasTable: true };
        }
      }
      continue;
    }
    if (!Array.isArray(tbl.c) || !Array.isArray(tbl.r)) continue;
    const cols = tbl.c;
    const sc = Array.isArray(tbl.sc) ? tbl.sc : [];
    const pf = typeof tbl.p === 'string' ? tbl.p : '';
    const hr = Boolean(tbl.hr);
    const idIdx = cols.indexOf('id');
    const isSales = crKey === 'sales_tickets' || canonTable === 'sales_tickets';

    for (let idx = 0; idx < tbl.r.length; idx++) {
      const arr = tbl.r[idx];
      if (!Array.isArray(arr)) continue;
      let rid = '';
      if (idIdx >= 0) {
        const rawId = arr[idIdx];
        const decId = (sc[idIdx] && typeof rawId === 'number' && rawId >= 0 && rawId < pool.length) ? pool[rawId] : rawId;
        rid = String(decId == null ? '' : decId).trim();
      } else if (pf) {
        rid = `${pf}${idx}`;
      }
      if (rid !== targetId) continue;

      const unpacked = {};
      if (pf) unpacked.id = `${pf}${idx}`;
      for (let ci = 0; ci < cols.length && ci < arr.length; ci++) {
        let val = arr[ci];
        if (val === null || val === undefined) continue;
        if (sc[ci] && typeof val === 'number' && val >= 0 && val < pool.length) {
          val = pool[val];
        }
        unpacked[cols[ci]] = val;
      }
      if (!unpacked.id) unpacked.id = targetId;
      if (hr && crKey !== 'attendance' && unpacked.rep_date === undefined && unpacked.date !== undefined) {
        unpacked.rep_date = unpacked.date;
      }
      if (isSales && unpacked.total_ttc === undefined && unpacked.total !== undefined) {
        unpacked.total_ttc = unpacked.total;
      }
      return { found: true, row: unpacked, hasTable: true };
    }
  }
  return { found: false, row: null, hasTable };
}

async function lookupSeedRowFromBucket(r2Cache, env, crKey, canonTable, targetId) {
  if (env && env._seedRowsByTable && typeof env._seedRowsByTable === 'object' && env._seedRowsByTable[canonTable]) {
    const hit = env._seedRowsByTable[canonTable][targetId];
    return { found: Boolean(hit), row: hit ? Object.assign({}, hit) : null, hasSeedSource: true };
  }
  if (!env || !env.BUCKET || typeof env.BUCKET.get !== 'function') {
    return { found: false, row: null, hasSeedSource: false };
  }

  const baseKeys = Array.from(new Set([
    crKey,
    canonTable,
    ...(canonTable === 'loans' ? ['loan_settlements'] : []),
    ...(crKey === 'loan_settlements' ? ['loans'] : []),
    ...(canonTable === 'staff_members' ? ['staff'] : [])
  ].filter(Boolean)));

  const candidates = [];
  if (targetId.startsWith('dv-') && SPINE_BUCKET_TABLES.has(crKey)) {
    const spineKeys = Array.from(new Set([`spine.${crKey}`, `spine.${canonTable}`]));
    candidates.push({ r2Key: 'seeds/seed_industries.json', mode: 'industries', tableKeys: spineKeys });
  }
  if (SEED_RECORDS_BUCKET_TABLES.has(crKey) || SEED_RECORDS_BUCKET_TABLES.has(canonTable)) {
    candidates.push({ r2Key: 'seeds/seed_records.json', mode: 'records', tableKeys: baseKeys });
  }
  candidates.push({ r2Key: 'seeds/seed_core.json', mode: 'records', tableKeys: baseKeys });

  let sawSeedSource = false;
  for (const cand of candidates) {
    const doc = await loadBucketSeedJson(r2Cache, env, cand.r2Key);
    const res = findPackedSeedRowById(doc, cand.mode, cand.tableKeys, crKey, canonTable, targetId);
    if (res.hasTable) sawSeedSource = true;
    if (res.found && res.row) {
      return { found: true, row: res.row, hasSeedSource: true };
    }
  }
  return { found: false, row: null, hasSeedSource: sawSeedSource };
}

export async function mirrorStoreDeltaToD1Tables(db, storePayload, prevStorePayload = null, session = null, env = null, opts = null) {
  const stats = {
    upsertedRecords: 0,
    voidedRemoved: 0,
    upsertedPunches: 0,
    upsertedSubStores: 0,
    skippedRecords: 0,
    skippedPunches: 0
  };
  if (!db || !storePayload || typeof storePayload !== 'object') return stats;
  const forceMirrorByTable = (opts && opts.forceMirrorByTable instanceof Map) ? opts.forceMirrorByTable : null;
  const hasPrev = Boolean(prevStorePayload && typeof prevStorePayload === 'object');
  const prevCr = (hasPrev && prevStorePayload.customRecords && typeof prevStorePayload.customRecords === 'object')
    ? prevStorePayload.customRecords
    : {};
  const restrictRls = Boolean(session && !isOwnerOrFullGroupSession(session));
  const canManageSeats = Boolean(!session || canManageUsersSeat(session));

  try {
    // 1. Mirror ALL dirty customRecords across all buckets with zero truncation via D1 batching
    const cr = (storePayload.customRecords && typeof storePayload.customRecords === 'object')
      ? storePayload.customRecords
      : {};
    const allCrKeys = Array.from(new Set([...Object.keys(prevCr), ...Object.keys(cr)]));
    const dirtyByTable = new Map();
    const removedToVoid = [];
    const r2SeedCache = new Map();

    for (const crKey of allCrKeys) {
      const canonTable = CR_KEY_TO_TABLE[crKey] || crKey;
      if (!USER_WRITABLE_TABLES.has(canonTable)) continue;
      if (restrictRls && GLOBAL_RATE_TABLES.has(canonTable)) continue;
      const forceSet = forceMirrorByTable ? forceMirrorByTable.get(canonTable) : null;

      const prevList = Array.isArray(prevCr[crKey]) ? prevCr[crKey] : [];
      const prevMap = new Map();
      for (const pr of prevList) {
        if (pr && typeof pr === 'object' && pr.id) {
          prevMap.set(String(pr.id).trim(), { sig: stableRowSig(pr), row: pr });
        }
      }

      const isUniversal = UNIVERSAL_UNIQUE_TABLES.has(canonTable);
      const list = Array.isArray(cr[crKey]) ? cr[crKey] : [];
      const seenIds = new Set();
      for (let idx = 0; idx < list.length; idx++) {
        const rec = list[idx];
        if (!rec || typeof rec !== 'object' || !rec.id) continue;
        const rid = String(rec.id).trim();
        if (!rid) continue;
        seenIds.add(rid);
        if (LEGACY_POS_SEED_ID_RE.test(rid)) {
          stats.skippedRecords++;
          continue;
        }
        const prevEntry = prevMap.get(rid);
        const curSig = stableRowSig(rec);
        if (prevEntry && prevEntry.sig === curSig && !(forceSet && forceSet.has(rid))) {
          stats.skippedRecords++;
          continue;
        }
        if (restrictRls) {
          if (isUniversal) {
            if (!canAccessUniversalGeoRow(session, canonTable, rec)) continue;
            if (prevEntry && prevEntry.row && !canAccessUniversalGeoRow(session, canonTable, prevEntry.row)) continue;
          } else {
            const recCo = String(rec.company || '').trim();
            const prevCo = String((prevEntry && prevEntry.row && prevEntry.row.company) || '').trim();
            if ((recCo && !canAccessCompany(session, recCo)) || (prevCo && !canAccessCompany(session, prevCo))) continue;
            if (!recCo || (prevEntry && !prevCo)) continue;
          }
        }
        if (!dirtyByTable.has(canonTable)) dirtyByTable.set(canonTable, []);
        dirtyByTable.get(canonTable).push(rec);
      }

      if (hasPrev && prevMap.size > 0) {
        for (const [prevId, prevEntry] of prevMap.entries()) {
          if (seenIds.has(prevId)) continue;
          const pr = prevEntry.row;
          if (!pr) continue;
          if (restrictRls) {
            const prCo = String(pr.company || '').trim();
            if (isUniversal && (!canManageSeats || !canAccessUniversalGeoRow(session, canonTable, pr))) continue;
            if ((!isUniversal && !prCo) || (prCo && !canAccessCompany(session, prCo))) continue;
          }
          const seedHit = await lookupSeedRowFromBucket(r2SeedCache, env, crKey, canonTable, prevId);
          if (seedHit.found && seedHit.row) {
            const srCo = String(seedHit.row.company || '').trim();
            if (restrictRls && (isUniversal ? !canAccessUniversalGeoRow(session, canonTable, seedHit.row) : (!srCo || !canAccessCompany(session, srCo)))) continue;
            const restored = Object.assign({}, seedHit.row, { voided: Boolean(seedHit.row.voided) });
            if (!dirtyByTable.has(canonTable)) dirtyByTable.set(canonTable, []);
            dirtyByTable.get(canonTable).push(restored);
            continue;
          }
          if (pr._seed_orig && typeof pr._seed_orig === 'object' && !pr._is_app_record && pr.source !== 'app') {
            const restored = Object.assign({}, pr, pr._seed_orig, { id: prevId, voided: Boolean(pr._seed_orig.voided) });
            delete restored._seed_orig;
            delete restored._pre_void_orig;
            delete restored._pre_void_edits;
            delete restored.void_reason;
            delete restored.voided_at;
            delete restored.voided_by;
            delete restored.restored_at;
            delete restored.modified_at;
            delete restored.modified_by;
            delete restored.updated_at;
            if (!dirtyByTable.has(canonTable)) dirtyByTable.set(canonTable, []);
            dirtyByTable.get(canonTable).push(restored);
            continue;
          }
          if (POS_SEED_ID_RE.test(prevId) || pr.source === 'workbook') {
            if (pr.voided) {
              const restored = Object.assign({}, pr, { voided: false });
              delete restored.voided_at;
              delete restored.voided_by;
              if (!dirtyByTable.has(canonTable)) dirtyByTable.set(canonTable, []);
              dirtyByTable.get(canonTable).push(restored);
            }
            continue;
          }
          if (!pr.voided) {
            removedToVoid.push({ canonTable, id: prevId });
          }
        }
      }
    }

    const recordUpsertStmts = [];
    for (const [canonTable, recs] of dirtyByTable.entries()) {
      const cols = await getTableColumns(db, canonTable);
      if (!cols.size) continue;
      const isUniversal = UNIVERSAL_UNIQUE_TABLES.has(canonTable);

      // Batch-verify existing row ownership in D1 for restricted RLS sessions
      const blockedIds = new Set();
      if (restrictRls && (cols.has('company') || canonTable === 'sites' || canonTable === 'regions')) {
        const checkIds = recs.map(r => String(r.id).trim());
        for (let i = 0; i < checkIds.length; i += 80) {
          const slice = checkIds.slice(i, i + 80);
          const ph = slice.map((_, k) => `?${k + 1}`).join(',');
          const exRows = await db.prepare(`SELECT * FROM ${canonTable} WHERE id IN (${ph})`).bind(...slice).all();
          const foundMap = new Map((exRows.results || []).map(x => [String(x.id), hydrateRowJson(x)]));
          for (const cid of slice) {
            const exHyd = foundMap.get(cid);
            if (!exHyd) continue;
            if (isUniversal) {
              if (!canAccessUniversalGeoRow(session, canonTable, exHyd)) blockedIds.add(cid);
            } else {
              const exCo = String(exHyd.company || '').trim();
              if (!exCo || !canAccessCompany(session, exCo)) blockedIds.add(cid);
            }
          }
        }
      }

      if (isUniversal) {
        for (const rec of recs) {
          const rid = String(rec.id).trim();
          if (blockedIds.has(rid)) continue;
          const rUp = await upsertTableRecord(db, canonTable, rec);
          if (rUp && rUp.ok) stats.upsertedRecords++;
        }
      } else {
        for (const rec of recs) {
          const rid = String(rec.id).trim();
          if (blockedIds.has(rid)) continue;
          if (restrictRls && cols.has('company') && !String(rec.company || '').trim()) continue;
          recordUpsertStmts.push(buildBoundRecordUpsertStmt(db, canonTable, cols, rec));
        }
      }
    }

    if (recordUpsertStmts.length) {
      await execBatchedStmts(db, recordUpsertStmts, 80);
      stats.upsertedRecords += recordUpsertStmts.length;
    }

    if (removedToVoid.length) {
      const voidStmts = removedToVoid.map(v =>
        db.prepare(
          `UPDATE ${v.canonTable} SET voided = 1, payload_json = json_set(COALESCE(payload_json, '{}'), '$.voided', json('true')) WHERE id = ?1`
        ).bind(v.id)
      );
      await execBatchedStmts(db, voidStmts, 80);
      stats.voidedRemoved += voidStmts.length;
    }

    // 2. Mirror dirty kioskPunches
    const prevPunchList = (hasPrev && Array.isArray(prevStorePayload.kioskPunches)) ? prevStorePayload.kioskPunches : [];
    const prevPunchSigs = new Map();
    for (const pp of prevPunchList) {
      if (pp && typeof pp === 'object' && pp.id) {
        prevPunchSigs.set(String(pp.id).trim(), stableRowSig(pp));
      }
    }
    const punches = Array.isArray(storePayload.kioskPunches) ? storePayload.kioskPunches : [];
    const dirtyPunchStmts = [];
    for (const p of punches) {
      if (!p || typeof p !== 'object' || !p.id) continue;
      const pid = String(p.id).trim();
      if (!pid) continue;
      const pSig = stableRowSig(p);
      if (prevPunchSigs.get(pid) === pSig) {
        stats.skippedPunches++;
        continue;
      }
      const pCo = canonicalizeCompanyName(p.company || '');
      if (restrictRls) {
        if (!pCo || !canAccessCompany(session, pCo)) continue;
        const exPunch = await db.prepare('SELECT company FROM kiosk_punches WHERE id = ?1').bind(pid).first();
        if (exPunch && exPunch.company && !canAccessCompany(session, exPunch.company)) continue;
      }
      dirtyPunchStmts.push(
        db.prepare(
          `INSERT OR REPLACE INTO kiosk_punches (id, company, staff_name, punch_type, punched_at, rev, voided, payload_json, updated_at)
           VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)`
        ).bind(
          pid,
          pCo,
          String(p.staff_name || p.staff || ''),
          String(p.type || p.direction || ''),
          String(p.punched_at || p.timestamp || ''),
          Number(p.rev || 1),
          p.voided ? 1 : 0,
          JSON.stringify(p),
          String(p.updated_at || p.punched_at || '')
        )
      );
    }
    if (dirtyPunchStmts.length) {
      await execBatchedStmts(db, dirtyPunchStmts, 80);
      stats.upsertedPunches += dirtyPunchStmts.length;
    }

    // 3. Mirror dirty sub-stores (industryCustomRows, industryRowEdits, sentinelReviews, alertRules, staffBiometrics, workSchedules, Owner users)
    const subStmts = [];

    const prevIcr = (hasPrev && prevStorePayload.industryCustomRows && typeof prevStorePayload.industryCustomRows === 'object') ? prevStorePayload.industryCustomRows : {};
    const curIcr = (storePayload.industryCustomRows && typeof storePayload.industryCustomRows === 'object') ? storePayload.industryCustomRows : {};
    for (const bk of new Set([...Object.keys(prevIcr), ...Object.keys(curIcr)])) {
      if (!bk) continue;
      const arr = Array.isArray(curIcr[bk]) ? curIcr[bk] : [];
      const pArr = Array.isArray(prevIcr[bk]) ? prevIcr[bk] : [];
      const pSigs = new Map(pArr.filter(x => x && (x.id || x.code)).map(x => [String(x.id || x.code).trim(), stableRowSig(x)]));
      const curIds = new Set();
      for (const r of arr) {
        if (!r || typeof r !== 'object') continue;
        const rid = String(r.id || r.code || '').trim();
        if (!rid) continue;
        curIds.add(rid);
        if (pSigs.get(rid) === stableRowSig(r)) continue;
        if (isServerOwnedCustomRow(bk, rid)) continue;
        const co = canonicalizeCompanyName(r.company || r.fromCo || r.resort || r.entity || '');
        if (restrictRls && (!co || !canAccessCompany(session, co))) continue;
        subStmts.push(
          db.prepare(
            'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
          ).bind(bk, rid, co, Number(r.rev || 1), r.voided ? 1 : 0, String(r.updated_at || r._createdAt || ''), JSON.stringify(r))
        );
      }
      if (hasPrev) {
        for (const pr of pArr) {
          if (!pr || typeof pr !== 'object') continue;
          const prid = String(pr.id || pr.code || '').trim();
          if (!prid || curIds.has(prid) || isServerOwnedCustomRow(bk, prid)) continue;
          const pCo = canonicalizeCompanyName(pr.company || pr.fromCo || pr.resort || pr.entity || '');
          if (restrictRls && (!pCo || !canAccessCompany(session, pCo))) continue;
          subStmts.push(db.prepare('DELETE FROM industry_custom_rows WHERE bucket = ?1 AND row_id = ?2').bind(bk, prid));
        }
      }
    }

    const prevIre = (hasPrev && prevStorePayload.industryRowEdits && typeof prevStorePayload.industryRowEdits === 'object') ? prevStorePayload.industryRowEdits : {};
    const curIre = (storePayload.industryRowEdits && typeof storePayload.industryRowEdits === 'object') ? storePayload.industryRowEdits : {};
    const curIreKeys = new Set();
    for (const [ek, ev] of Object.entries(curIre)) {
      if (!ek || !ev || typeof ev !== 'object') continue;
      curIreKeys.add(ek);
      if (isServerOwnedRowEditKey(ek)) continue;
      if (prevIre[ek] && stableRowSig(prevIre[ek]) === stableRowSig(ev)) continue;
      const edCo = canonicalizeCompanyName(ev.company || ev.fromCo || ev.resort || ev.entity || '');
      if (restrictRls && (!edCo || !canAccessCompany(session, edCo))) continue;
      subStmts.push(
        db.prepare(
          'INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5)'
        ).bind(ek, Number(ev.rev || 1), ev.voided ? 1 : 0, String(ev.updated_at || ev.updatedAt || ''), JSON.stringify(ev))
      );
    }
    if (hasPrev) {
      for (const [pek, pev] of Object.entries(prevIre)) {
        if (!pek || curIreKeys.has(pek) || isServerOwnedRowEditKey(pek)) continue;
        const pEdCo = canonicalizeCompanyName((pev && (pev.company || pev.fromCo || pev.resort || pev.entity)) || '');
        if (restrictRls && (!pEdCo || !canAccessCompany(session, pEdCo))) continue;
        subStmts.push(db.prepare('DELETE FROM industry_row_edits WHERE edit_key = ?1').bind(pek));
      }
    }

    if (!session || canReviewSentinelsSession(session)) {
      const prevSr = (hasPrev && prevStorePayload.sentinelReviews && typeof prevStorePayload.sentinelReviews === 'object') ? prevStorePayload.sentinelReviews : {};
      const curSr = (storePayload.sentinelReviews && typeof storePayload.sentinelReviews === 'object') ? storePayload.sentinelReviews : {};
      const seenSrIds = new Set();
      for (const [rk, rv] of Object.entries(curSr)) {
        if (!rk || !rv || typeof rv !== 'object') continue;
        const rid = String(rv.id || rk).trim();
        if (rid) seenSrIds.add(rid);
        if (prevSr[rk] && stableRowSig(prevSr[rk]) === stableRowSig(rv)) continue;
        const rvCo = normalizeSentinelScopeCompany(rv.company || '');
        const idScope = String(rid).includes('|') ? normalizeSentinelScopeCompany(String(rid).split('|')[0]) : '';
        if (restrictRls && (!rvCo || !idScope || idScope !== rvCo || !canAccessSentinelScope(session, rvCo))) continue;
        const inTs = String(rv.updated_at || rv.checked_at || '');
        subStmts.push(
          db.prepare(
            `INSERT OR REPLACE INTO sentinel_reviews
             (id, rule_id, company, baseline_metric, baseline_secondary, baseline_badge, active, checked_by, checked_by_email, checked_at, updated_at, note)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)`
          ).bind(
            rid, String(rv.rule_id || ''), rvCo, Number(rv.baseline_metric || 0), Number(rv.baseline_secondary || 0),
            String(rv.baseline_badge || ''), rv.active === false ? 0 : 1, String(rv.checked_by || ''),
            String(rv.checked_by_email || ''), String(rv.checked_at || ''), inTs, String(rv.note || '')
          )
        );
      }
      if (hasPrev) {
        for (const [rk, prv] of Object.entries(prevSr)) {
          const prvId = String((prv && prv.id) || rk).trim();
          if (!prvId || seenSrIds.has(prvId)) continue;
          const prvCo = normalizeSentinelScopeCompany((prv && prv.company) || '');
          if (restrictRls && (!prvCo || !canAccessSentinelScope(session, prvCo))) continue;
          subStmts.push(db.prepare('DELETE FROM sentinel_reviews WHERE id = ?1').bind(prvId));
        }
      }
    }

    let touchedMapsQuotaOverride = false;
    if (canManageSeats) {
      const prevAr = (hasPrev && prevStorePayload.alertRules && typeof prevStorePayload.alertRules === 'object') ? prevStorePayload.alertRules : {};
      const curAr = (storePayload.alertRules && typeof storePayload.alertRules === 'object') ? storePayload.alertRules : {};
      if (!restrictRls) {
        const pOv = (prevAr.overrides && typeof prevAr.overrides === 'object') ? prevAr.overrides : {};
        const cOv = (curAr.overrides && typeof curAr.overrides === 'object') ? curAr.overrides : {};
        for (const [oid, ov] of Object.entries(cOv)) {
          if (!oid || !ov || typeof ov !== 'object') continue;
          if (pOv[oid] && stableRowSig(pOv[oid]) === stableRowSig(ov)) continue;
          if (MAPS_QUOTA_RULE_IDS.includes(String(oid))) touchedMapsQuotaOverride = true;
          subStmts.push(
            db.prepare('INSERT OR REPLACE INTO alert_rules (id, kind, payload_json, updated_at) VALUES (?1, ?2, ?3, ?4)')
              .bind(String(oid), 'override', JSON.stringify(ov), String(ov.updated_at || ''))
          );
        }
        if (hasPrev) {
          for (const oid of Object.keys(pOv)) {
            if (!(oid in cOv)) {
              if (MAPS_QUOTA_RULE_IDS.includes(String(oid))) touchedMapsQuotaOverride = true;
              subStmts.push(db.prepare("DELETE FROM alert_rules WHERE id = ?1 AND kind = 'override'").bind(String(oid)));
            }
          }
        }
      }
      const pCustArr = (Array.isArray(prevAr.custom) ? prevAr.custom : []).filter(x => x && x.id);
      const pCust = new Map(pCustArr.map(x => [String(x.id), stableRowSig(x)]));
      const pCustObj = new Map(pCustArr.map(x => [String(x.id), x]));
      const curCustList = Array.isArray(curAr.custom) ? curAr.custom : [];
      const seenCustIds = new Set();
      for (const crRule of curCustList) {
        if (!crRule || typeof crRule !== 'object' || !crRule.id) continue;
        const cid = String(crRule.id);
        const prevObj = pCustObj.get(cid);
        const prevCo = prevObj ? String(prevObj.company || '').trim() : '';
        const curCo = String(crRule.company || prevCo || '').trim();
        if (restrictRls) {
          if (prevObj && (!prevCo || !canAccessCompany(session, prevCo))) {
            seenCustIds.add(cid);
            continue;
          }
          if (!curCo || !canAccessCompany(session, curCo)) continue;
        }
        if (crRule.deleted) {
          subStmts.push(db.prepare("DELETE FROM alert_rules WHERE id = ?1 AND kind = 'custom'").bind(cid));
          continue;
        }
        seenCustIds.add(cid);
        if (pCust.get(cid) === stableRowSig(crRule)) continue;
        const toPersistRule = curCo && !crRule.company ? Object.assign({}, crRule, { company: curCo }) : crRule;
        subStmts.push(
          db.prepare('INSERT OR REPLACE INTO alert_rules (id, kind, payload_json, updated_at) VALUES (?1, ?2, ?3, ?4)')
            .bind(cid, 'custom', JSON.stringify(toPersistRule), String(toPersistRule.updated_at || ''))
        );
      }
      if (hasPrev) {
        for (const pid of pCust.keys()) {
          if (!seenCustIds.has(pid)) {
            if (restrictRls) {
              const prevObj = pCustObj.get(pid);
              const prevCo = prevObj ? String(prevObj.company || '').trim() : '';
              if (!prevCo || !canAccessCompany(session, prevCo)) continue;
            }
            subStmts.push(db.prepare("DELETE FROM alert_rules WHERE id = ?1 AND kind = 'custom'").bind(String(pid)));
          }
        }
      }

      if (Array.isArray(storePayload.users) && storePayload.users.length) {
        const prevUsers = (hasPrev && Array.isArray(prevStorePayload.users)) ? prevStorePayload.users : [];
        const prevUserSigByEmail = new Map();
        for (const pu of prevUsers) {
          if (pu && pu.email) prevUserSigByEmail.set(String(pu.email).trim().toLowerCase(), stableRowSig(pu));
        }
        const dirtyUsers = [];
        for (const u of storePayload.users) {
          if (!u || typeof u !== 'object' || !u.email || !u.full_name) continue;
          const emClean = String(u.email).trim().toLowerCase();
          if (prevUserSigByEmail.get(emClean) === stableRowSig(u)) continue;
          if (restrictRls) {
            const uRole = String(u.role || '').toLowerCase();
            const uCos = parseAllowedCompanies(u.companies);
            if (u.id === 'u1' || u.id === 'u2' || uRole.includes('owner') || !uCos.length || uCos.includes('*') || uCos.some(c => !canAccessCompany(session, c))) {
              continue;
            }
          }
          dirtyUsers.push(u);
        }
        if (dirtyUsers.length) {
          const exRowsRes = await db.prepare('SELECT * FROM users').all();
          const exByEmail = new Map();
          const exById = new Map();
          for (const er of (exRowsRes.results || [])) {
            if (er.id) exById.set(String(er.id), er);
            if (er.email) exByEmail.set(String(er.email).trim().toLowerCase(), er);
          }
          for (const u of dirtyUsers) {
            const emClean = String(u.email).trim().toLowerCase();
            const exU = (u.id && exById.get(String(u.id))) || exByEmail.get(emClean) || null;
            if (exU && restrictRls) {
              const exRole = String(exU.role || '').toLowerCase();
              const exCos = parseAllowedCompanies(exU.companies);
              if (exU.id === 'u1' || exU.id === 'u2' || exRole.includes('owner') || !exCos.length || exCos.includes('*') || exCos.some(c => !canAccessCompany(session, c))) {
                continue;
              }
            }
            const uid = String((exU && exU.id) || u.id || `u-${Date.now()}`);
            const bioNotStale = !(exU && exU.face_updated_at && (!u.face_updated_at || String(exU.face_updated_at) > String(u.face_updated_at)));
            const hasFreshBio = bioNotStale && Array.isArray(u.face_samples) && ((u.face_samples.length > 0 && !u.face_redacted) || u.face_cleared === true);
            const fsJson = hasFreshBio ? JSON.stringify(u.face_samples) : ((exU && exU.face_samples) || '[]');
            const ftJson = (bioNotStale && Array.isArray(u.face_thumbs) && ((u.face_thumbs.length > 0 && !u.face_redacted) || u.face_cleared === true))
              ? JSON.stringify(u.face_thumbs)
              : ((exU && exU.face_thumbs) || '[]');
            const fReq = 'face_required' in u ? (u.face_required ? 1 : 0) : (exU ? Number(exU.face_required || 0) : 0);
            const fUpd = hasFreshBio ? String(u.face_updated_at || new Date().toISOString()) : String((exU && exU.face_updated_at) || u.face_updated_at || '');
            const cpJson = (u.custom_perms && typeof u.custom_perms === 'object')
              ? JSON.stringify(u.custom_perms)
              : (typeof u.custom_perms === 'string' && u.custom_perms.trim() ? u.custom_perms.trim() : ((exU && exU.custom_perms) || '{}'));
            const authModeVal = String('auth_mode' in u ? (u.auth_mode || '') : ((exU && exU.auth_mode) || ''));
            const seatNotStale = !(exU && exU.seat_updated_at && (!u.seat_updated_at || tsCmp(u.seat_updated_at, exU.seat_updated_at) < 0));
            const seatUpd = seatNotStale
              ? String(u.seat_updated_at || (exU && exU.seat_updated_at) || new Date().toISOString())
              : String(exU.seat_updated_at);
            const mirrorSessEmail = session ? String(session.email || '').trim().toLowerCase() : '';
            const isSelfMirror = Boolean(exU && mirrorSessEmail && mirrorSessEmail === String(exU.email || '').trim().toLowerCase());
            const preserveExPin = Boolean(
              exU && (
                u.pin_redacted ||
                !String(u.pin_code || '').trim() ||
                (restrictRls && !isSelfMirror)
              )
            );
            let rawPinVal = preserveExPin
              ? String(exU.pin_code || '')
              : String(u.pin_code || (exU && exU.pin_code) || '').trim();
            if (!preserveExPin && rawPinVal && !isHashedPin(rawPinVal) && isWeakPin(rawPinVal)) {
              if (exU && exU.pin_code) rawPinVal = String(exU.pin_code || '');
              else continue;
            }
            const pinVal = (rawPinVal && !isHashedPin(rawPinVal))
              ? await hashSeatPin(rawPinVal)
              : rawPinVal;
            const effRole = String(u.role || (exU && exU.role) || 'Entry');
            const effCos = String(u.companies || (exU && exU.companies) || 'WTC');
            const effPbi = String(u.pbi_access || (exU && exU.pbi_access) || 'partial');
            const effStmts = String(u.statements_access || (exU && exU.statements_access) || 'partial');
            const effStatus = String(u.status || (exU && exU.status) || 'Active');
            const effLastLogin = String(u.last_login_at || (exU && exU.last_login_at) || '');
            const exPjSync = exU ? safeJsonParse(exU.payload_json, {}) : {};
            const canWriteIdleLockSync = !session || isStrictOwnerSession(session);
            const effIdleLockMinSync = (canWriteIdleLockSync && seatNotStale && ('idle_lock_min' in u))
              ? normalizeIdleLockMin(u.idle_lock_min)
              : normalizeIdleLockMin(exPjSync.idle_lock_min);
            const cleanPayload = stripBiometricsForPayload(Object.assign({}, exPjSync, u, {
              id: uid,
              full_name: String(u.full_name),
              email: emClean,
              role: effRole,
              companies: effCos,
              pbi_access: effPbi,
              statements_access: effStmts,
              status: effStatus,
              last_login_at: effLastLogin,
              face_required: Boolean(fReq),
              face_updated_at: fUpd,
              seat_updated_at: seatUpd,
              auth_mode: authModeVal,
              idle_lock_min: effIdleLockMinSync
            }));
            delete cleanPayload.pin_redacted;
            delete cleanPayload.face_redacted;
            delete cleanPayload.face_enrolled;
            subStmts.push(
              db.prepare(
                `INSERT OR REPLACE INTO users (
                   id, full_name, email, pin_code, role, companies, pbi_access, statements_access,
                   status, last_login_at, face_samples, face_thumbs, face_required, face_updated_at,
                   seat_updated_at, custom_perms, auth_mode, payload_json
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)`
              ).bind(
                uid, String(u.full_name), emClean, pinVal, effRole, effCos, effPbi, effStmts,
                effStatus, effLastLogin, fsJson, ftJson, fReq, fUpd, seatUpd, cpJson, authModeVal,
                JSON.stringify(cleanPayload)
              )
            );
          }
        }
      }
    } else if (session && session.email && Array.isArray(storePayload.users) && storePayload.users.length) {
      const selfEmail = String(session.email).trim().toLowerCase();
      const selfIn = storePayload.users.find(u => u && String(u.email || '').trim().toLowerCase() === selfEmail);
      const prevSelf = (hasPrev && Array.isArray(prevStorePayload.users))
        ? prevStorePayload.users.find(u => u && String(u.email || '').trim().toLowerCase() === selfEmail)
        : null;
      if (selfIn && !selfIn.face_redacted && Array.isArray(selfIn.face_samples) && (!prevSelf || stableRowSig(prevSelf) !== stableRowSig(selfIn))) {
        const exSelf = await db.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(selfEmail).first();
        const selfBioNotStale = !(exSelf && exSelf.face_updated_at && (!selfIn.face_updated_at || String(exSelf.face_updated_at) > String(selfIn.face_updated_at)));
        if (exSelf && selfBioNotStale) {
          const fsJson = JSON.stringify(selfIn.face_samples);
          const ftJson = Array.isArray(selfIn.face_thumbs) ? JSON.stringify(selfIn.face_thumbs) : (exSelf.face_thumbs || '[]');
          const fUpd = String(selfIn.face_updated_at || exSelf.face_updated_at || '');
          const lastLog = String(selfIn.last_login_at || exSelf.last_login_at || '');
          subStmts.push(
            db.prepare('UPDATE users SET last_login_at = ?1, face_samples = ?2, face_thumbs = ?3, face_updated_at = ?4 WHERE id = ?5')
              .bind(lastLog, fsJson, ftJson, fUpd, exSelf.id)
          );
        }
      }
    }

    const rawPrevSbForBio = (hasPrev && prevStorePayload.staffBiometrics && typeof prevStorePayload.staffBiometrics === 'object') ? prevStorePayload.staffBiometrics : {};
    const legacyBioAliasKeys = new Set();
    for (const rawSk of Object.keys(rawPrevSbForBio)) {
      const nk = normBioStaffKey(rawSk).slice(0, 160);
      if (nk && nk !== rawSk) legacyBioAliasKeys.add(nk);
    }
    const canCallerEnrolBio = !session || canEnrolStaffBiometricsSession(session);
    if ((canCallerEnrolBio || legacyBioAliasKeys.size > 0) && (storePayload.staffBiometrics || (hasPrev && prevStorePayload.staffBiometrics))) {
      const bioProtectedAdminNames = (session && !isOwnerOrFullGroupSession(session))
        ? await loadProtectedAdminNormNames(db)
        : null;
      const rawPrevSb = rawPrevSbForBio;
      const prevSb = normalizeStaffBiometricsMap(rawPrevSb);
      const curSb = canCallerEnrolBio ? normalizeStaffBiometricsMap(storePayload.staffBiometrics) : prevSb;
      const upsertedBioKeys = new Set();
      for (const [sk, entry] of Object.entries(curSb)) {
        if (!sk || !entry || typeof entry !== 'object') continue;
        const isLegacyMigKey = legacyBioAliasKeys.has(sk);
        if (!canCallerEnrolBio && !isLegacyMigKey) continue;
        if ((sk in rawPrevSb) && !isLegacyMigKey && prevSb[sk] && stableRowSig(prevSb[sk]) === stableRowSig(entry)) continue;
        if (canCallerEnrolBio && bioProtectedAdminNames && (bioProtectedAdminNames.has(normBioStaffKey(sk)) || bioProtectedAdminNames.has(normBioStaffKey(entry.name || '')))) continue;
        const co = canonicalizeStaffBioCompanyList(entry.company || '');
        if (canCallerEnrolBio && !isLegacyMigKey && restrictRls && (!co || !canWriteStaffBiometricCompany(session, co))) continue;
        const bioTs = String(entry.updated_at || entry.face_updated_at || '');
        const entryOut = Object.assign({}, entry, { company: co, updated_at: bioTs });
        upsertedBioKeys.add(sk);
        subStmts.push(
          db.prepare('INSERT OR REPLACE INTO staff_biometrics (staff_key, company, payload_json, updated_at) VALUES (?1, ?2, ?3, ?4)')
            .bind(sk, co, JSON.stringify(entryOut), bioTs)
        );
      }
      if (hasPrev) {
        for (const [rawSk, pEntry] of Object.entries(rawPrevSb)) {
          const sk = normBioStaffKey(rawSk).slice(0, 160);
          if (!sk) continue;
          if (sk in curSb && rawSk === sk) continue;
          const isAliasCleanup = (sk in curSb) && rawSk !== sk && (upsertedBioKeys.has(sk) || (sk in rawPrevSb));
          if (!isAliasCleanup && (!canCallerEnrolBio || !canManageSeats)) continue;
          if (!isAliasCleanup && bioProtectedAdminNames && (bioProtectedAdminNames.has(sk) || bioProtectedAdminNames.has(normBioStaffKey((pEntry && pEntry.name) || '')))) continue;
          const pCo = canonicalizeStaffBioCompanyList((pEntry && pEntry.company) || '');
          if (!isAliasCleanup && restrictRls && (!pCo || !canWriteStaffBiometricCompany(session, pCo))) continue;
          subStmts.push(db.prepare('DELETE FROM staff_biometrics WHERE staff_key = ?1').bind(String(rawSk)));
        }
      }
    }

    if (storePayload.workSchedules && (!hasPrev || stableRowSig(prevStorePayload.workSchedules) !== stableRowSig(storePayload.workSchedules))) {
      const canWriteWsMirror = !session || await resolveCanWriteWorkSchedules(db, session);
      if (canWriteWsMirror) {
        const wsIso = String(storePayload.updatedAt || new Date().toISOString());
        const kvWsRow = await db.prepare("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'work_schedules'").first();
        const liveKvWs = (kvWsRow && safeJsonParse(kvWsRow.payload_json, null)) || {};
        const mergedWs = mergeWorkSchedulesDocs(liveKvWs, storePayload.workSchedules, session, restrictRls, { trustedPerkPostings: true });
        storePayload.workSchedules = mergedWs;
        subStmts.push(
          db.prepare(
            `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev) VALUES ('work_schedules', ?1, ?2, 1)
             ON CONFLICT(doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, rev = edge_kv_store.rev + 1`
          ).bind(JSON.stringify(mergedWs), wsIso)
        );
      }
    }

    if (subStmts.length) {
      await execBatchedStmts(db, subStmts, 80);
      stats.upsertedSubStores += subStmts.length;
    }
    if (touchedMapsQuotaOverride) {
      invalidateMapsUsageMemCache();
    }
  } catch (err) {
    stats.error = String((err && err.message) || err);
  }
  return stats;
}

function compareIsoTsMs(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  const ma = sa ? Date.parse(sa) : NaN;
  const mb = sb ? Date.parse(sb) : NaN;
  if (Number.isFinite(ma) && Number.isFinite(mb)) {
    return ma < mb ? -1 : (ma > mb ? 1 : 0);
  }
  if (Number.isFinite(ma) !== Number.isFinite(mb)) {
    return Number.isFinite(ma) ? 1 : -1;
  }
  return sa < sb ? -1 : (sa > sb ? 1 : 0);
}

function mergePartyHygieneStoreDoc(incomingDoc, prevDoc, session) {
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const canManage = Boolean(canManageUsersSeat(session));
  if (!canManage) {
    if (prev.partyHygiene !== undefined) incomingDoc.partyHygiene = prev.partyHygiene;
    else delete incomingDoc.partyHygiene;
    return;
  }
  if (!(prev.partyHygiene || incomingDoc.partyHygiene)) return;
  const pPh = (prev.partyHygiene && typeof prev.partyHygiene === 'object' && prev.partyHygiene.rules && typeof prev.partyHygiene.rules === 'object') ? prev.partyHygiene.rules : {};
  const iPh = (incomingDoc.partyHygiene && typeof incomingDoc.partyHygiene === 'object' && incomingDoc.partyHygiene.rules && typeof incomingDoc.partyHygiene.rules === 'object') ? incomingDoc.partyHygiene.rules : {};
  const safeRules = {};
  const allowedKinds = new Set(['customer', 'supplier', 'site', 'staff', 'counterparty']);
  const allowedStatuses = new Set(['confirmed', 'dismissed', 'undone']);
  const isOwner = Boolean(isOwnerOrFullGroupSession(session));
  for (const [rk, pv] of Object.entries(pPh)) {
    if (!pv || typeof pv !== 'object') continue;
    safeRules[rk] = pv;
  }
  for (const [rk, iv] of Object.entries(iPh)) {
    if (Object.keys(safeRules).length >= 2000 && !(rk in safeRules)) break;
    if (!iv || typeof iv !== 'object') continue;
    const iInd = String(iv.industry || 'Manufacturing').trim();
    const iKind = String(iv.kind || '').trim().toLowerCase();
    const iStatus = String(iv.status || '').trim().toLowerCase();
    const iAlias = String(iv.alias || '').trim();
    const iCanon = String(iv.canonical || '').trim();
    if (!iInd || !allowedKinds.has(iKind) || !allowedStatuses.has(iStatus) || !iAlias || !iCanon) continue;
    const expectedKey = `${iInd}::${iKind}::${iAlias.toLowerCase().replace(/\s+/g, ' ')}`;
    if (String(rk || '') !== expectedKey) continue;
    if (!isOwner && !canAccessGeoIndustrySession(session, iInd)) continue;
    const existing = safeRules[rk];
    if (existing) {
      const exInd = String(existing.industry || 'Manufacturing').trim();
      if (!isOwner && exInd && !canAccessGeoIndustrySession(session, exInd)) continue;
      if (compareIsoTsMs(iv.updated_at, existing.updated_at) < 0) continue;
    }
    safeRules[rk] = {
      key: String(rk).slice(0, 220),
      industry: iInd.slice(0, 80),
      kind: iKind,
      alias: iAlias.slice(0, 180),
      canonical: iCanon.slice(0, 180),
      status: iStatus,
      source: String(iv.source || 'deterministic').slice(0, 40),
      reason: String(iv.reason || '').slice(0, 180),
      updated_at: (iv.updated_at && Number.isFinite(Date.parse(String(iv.updated_at)))) ? String(iv.updated_at).slice(0, 64) : new Date().toISOString(),
      updated_by: String(iv.updated_by || '').slice(0, 120)
    };
  }
  const dhNorm = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  for (const [rk, rv] of Object.entries(safeRules)) {
    if (!rv || typeof rv !== 'object') continue;
    const st = String(rv.status || '').toLowerCase();
    if (st !== 'confirmed' && st !== 'dismissed') continue;
    const rInd = String(rv.industry || 'Manufacturing').trim();
    const rKind = String(rv.kind || '').trim().toLowerCase();
    const aliasNorm = dhNorm(rv.alias);
    const canonNorm = dhNorm(rv.canonical);
    if (!rInd || !rKind || !aliasNorm || !canonNorm || aliasNorm === canonNorm) continue;
    const revRk = `${rInd}::${rKind}::${canonNorm}`;
    const rev = revRk !== rk ? safeRules[revRk] : null;
    if (!rev || typeof rev !== 'object') continue;
    const revSt = String(rev.status || '').toLowerCase();
    if (revSt !== 'confirmed' && revSt !== 'dismissed') continue;
    if (dhNorm(rev.canonical) !== aliasNorm) continue;
    if (!isOwner && (!canAccessGeoIndustrySession(session, rInd) || !canAccessGeoIndustrySession(session, String(rev.industry || rInd)))) continue;
    const cmp = compareIsoTsMs(rv.updated_at, rev.updated_at);
    const loseKey = (cmp < 0 || (cmp === 0 && rk < revRk)) ? rk : revRk;
    const winKey = loseKey === rk ? revRk : rk;
    const winRule = safeRules[winKey];
    const loser = safeRules[loseKey];
    if (loser && loser.status !== 'undone') {
      const demoted = {
        ...loser,
        status: 'undone',
        reason: 'Superseded by newer reversed alias direction'
      };
      if (winRule && compareIsoTsMs(winRule.updated_at, loser.updated_at) > 0) {
        demoted.updated_at = winRule.updated_at;
      }
      safeRules[loseKey] = demoted;
    }
  }
  incomingDoc.partyHygiene = { rules: safeRules };
}

async function enforceSyncRlsOnStoreDoc(db, incomingDoc, prevDoc, session) {
  if (!session || isOwnerOrFullGroupSession(session) || !incomingDoc || typeof incomingDoc !== 'object') {
    return incomingDoc;
  }
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const sessEmail = String(session.email || '').trim().toLowerCase();
  const canManageSeats = canManageUsersSeat(session);
  const canManageTrdRes = canManageTrdReservationsSession(session);
  const hspInvLookRls = makeHspInvGuardLookupEdge(db, prev);
  const canSetHspOpening = canSetHspInvOpeningSession(session);  // else a plain Supervisor (canManageTrdRes) is guarded on opening stock only
  const canManageCatMedia = canManageCatalogMediaSession(session);
  const canSyncRlsBooks = Boolean((getSessionSeatLens(session) || {}).books);

  // Load canonical baseline users from prevDoc or D1 fallback (closes empty-prevDoc bootstrap gap)
  let sqlIdleById = new Map();
  let sqlIdleByEm = new Map();
  let baseUsers = Array.isArray(prev.users) && prev.users.length ? prev.users : null;
  if (db) {
    const uRows = await db.prepare('SELECT * FROM users ORDER BY id').all();
    const sqlHydrated = (uRows.results || []).map(r => hydrateUserRow(r, false, false));
    for (const su of sqlHydrated) {
      if (!su || typeof su !== 'object') continue;
      if (su.id) sqlIdleById.set(String(su.id).trim(), normalizeIdleLockMin(su.idle_lock_min));
      if (su.email) sqlIdleByEm.set(String(su.email).trim().toLowerCase(), normalizeIdleLockMin(su.idle_lock_min));
    }
    if (!baseUsers) baseUsers = sqlHydrated;
  }
  baseUsers = baseUsers || [];
  const canonicalIdleFor = pu => {
    if (!pu || typeof pu !== 'object') return 0;
    const em = pu.email ? String(pu.email).trim().toLowerCase() : '';
    const uid = pu.id ? String(pu.id).trim() : '';
    if (em && sqlIdleByEm.has(em)) return sqlIdleByEm.get(em);
    if (uid && sqlIdleById.has(uid)) return sqlIdleById.get(uid);
    return normalizeIdleLockMin(pu.idle_lock_min);
  };

  // 1. Protect seat privileges/PINs in mfg_web_store.users
  const incByEmail = new Map();
  if (Array.isArray(incomingDoc.users)) {
    for (const iu of incomingDoc.users) {
      if (iu && iu.email) incByEmail.set(String(iu.email).trim().toLowerCase(), iu);
    }
  }
  if (!canManageSeats) {
    incomingDoc.users = baseUsers.map(pu => {
      if (!pu || typeof pu !== 'object') return pu;
      const em = String(pu.email || '').trim().toLowerCase();
      if (em && em === sessEmail && incByEmail.has(em)) {
        const iu = incByEmail.get(em);
        const safeSelf = Object.assign({}, pu);
        for (const k of ['last_login_at', 'face_samples', 'face_thumbs', 'face_updated_at', 'face_cleared']) {
          if (k in iu) safeSelf[k] = iu[k];
        }
        safeSelf.idle_lock_min = canonicalIdleFor(pu);
        return safeSelf;
      }
      return Object.assign({}, pu, { idle_lock_min: canonicalIdleFor(pu) });
    });
  } else {
    // Single-BU Supervisor: preserve Owner/cross-BU seats and reject Owner/cross-BU assignments
    const safeUsers = [];
    const seenEmails = new Set();
    for (const pu of baseUsers) {
      if (!pu || !pu.email) continue;
      const em = String(pu.email).trim().toLowerCase();
      seenEmails.add(em);
      const puRole = String(pu.role || '').toLowerCase();
      const puCos = parseAllowedCompanies(pu.companies);
      const puProtected = pu.id === 'u1' || pu.id === 'u2' || puRole.includes('owner') || !puCos.length || puCos.includes('*') || puCos.some(c => !canAccessCompany(session, c));
      if (puProtected || !incByEmail.has(em)) {
        safeUsers.push(Object.assign({}, pu, { idle_lock_min: canonicalIdleFor(pu) }));
        continue;
      }
      const iu = incByEmail.get(em);
      const iuRole = String(iu.role || pu.role || '').toLowerCase();
      const iuCos = parseAllowedCompanies(iu.companies || pu.companies || '');
      if (iuRole.includes('owner') || !iuCos.length || iuCos.includes('*') || iuCos.some(c => !canAccessCompany(session, c))) {
        safeUsers.push(Object.assign({}, pu, { idle_lock_min: canonicalIdleFor(pu) }));
        continue;
      }
      const mergedSeat = Object.assign({}, pu, iu);
      mergedSeat.idle_lock_min = canonicalIdleFor(pu);
      const isSelfSup = Boolean(sessEmail && em === sessEmail);
      if (iu.pin_redacted || !String(iu.pin_code || '').trim() || !isSelfSup) {
        if (pu.pin_code) mergedSeat.pin_code = pu.pin_code;
      }
      delete mergedSeat.pin_redacted;
      delete mergedSeat.face_redacted;
      delete mergedSeat._verifiedPin;
      safeUsers.push(mergedSeat);
    }
    for (const [em, iu] of incByEmail.entries()) {
      if (seenEmails.has(em) || !iu || typeof iu !== 'object') continue;
      const iuRole = String(iu.role || '').toLowerCase();
      const iuCos = parseAllowedCompanies(iu.companies || '');
      if (iuRole.includes('owner') || !iuCos.length || iuCos.includes('*') || iuCos.some(c => !canAccessCompany(session, c))) continue;
      safeUsers.push(Object.assign({}, iu, { idle_lock_min: 0 }));
    }
    incomingDoc.users = safeUsers;
  }

  // 2. Protect cross-entity & universal records in mfg_web_store.customRecords
  if (isSyncMapEdge(incomingDoc.customRecords)) {
    const prevCr = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
    const allKeys = Array.from(new Set([...Object.keys(prevCr), ...Object.keys(incomingDoc.customRecords)]));
    for (const k of allKeys) {
      if (!Object.prototype.hasOwnProperty.call(incomingDoc.customRecords, k)) {
        if (Array.isArray(prevCr[k])) incomingDoc.customRecords[k] = prevCr[k];
        continue;
      }
      const canonTable = CR_KEY_TO_TABLE[k] || k;
      if (GLOBAL_RATE_TABLES.has(canonTable)) {
        incomingDoc.customRecords[k] = Array.isArray(prevCr[k]) ? prevCr[k] : [];
        continue;
      }
      const isUniversal = UNIVERSAL_UNIQUE_TABLES.has(canonTable);
      const pList = Array.isArray(prevCr[k]) ? prevCr[k] : [];
      const iList = Array.isArray(incomingDoc.customRecords[k]) ? incomingDoc.customRecords[k] : [];
      const pMap = new Map();
      for (const pr of pList) {
        if (pr && pr.id) pMap.set(String(pr.id).trim(), pr);
      }
      const d1RowById = new Map();
      if (db && ALLOWED_TABLES.has(canonTable)) {
        const probeIds = [];
        for (const ir of iList) {
          if (!ir || typeof ir !== 'object' || !ir.id) continue;
          const rid = String(ir.id).trim();
          if (!rid || pMap.has(rid)) continue;
          if (isUniversal) {
            if (!canAccessUniversalGeoRow(session, canonTable, ir)) continue;
          } else {
            const irCo = String(ir.company || '').trim();
            if (!irCo || !canAccessCompany(session, irCo)) continue;
          }
          probeIds.push(rid);
        }
        if (probeIds.length) {
          const cols = await getTableColumns(db, canonTable);
          if (cols.has('company') || canonTable === 'sites' || canonTable === 'regions') {
            for (let i = 0; i < probeIds.length; i += 80) {
              const slice = probeIds.slice(i, i + 80);
              const ph = slice.map((_, idx) => `?${idx + 1}`).join(',');
              const exRes = await db.prepare(`SELECT * FROM ${canonTable} WHERE id IN (${ph})`).bind(...slice).all();
              for (const xr of (exRes.results || [])) {
                const hyd = hydrateRowJson(xr);
                d1RowById.set(String(xr.id).trim(), hyd);
              }
            }
          }
        }
      }
      const outList = [];
      const keptIds = new Set();
      for (const ir of iList) {
        if (!ir || typeof ir !== 'object' || !ir.id) continue;
        const rid = String(ir.id).trim();
        const pr = pMap.get(rid);
        if (pr) {
          if (isUniversal) {
            if (!canAccessUniversalGeoRow(session, canonTable, pr) || !canAccessUniversalGeoRow(session, canonTable, ir)) {
              outList.push(pr);
              keptIds.add(rid);
              continue;
            }
          } else {
            const prCo = String(pr.company || '').trim();
            const irCo = String(ir.company || '').trim();
            if ((prCo && !canAccessCompany(session, prCo)) || (irCo && !canAccessCompany(session, irCo)) || !prCo || !irCo) {
              outList.push(pr);
              keptIds.add(rid);
              continue;
            }
          }
        } else {
          if (isUniversal) {
            if (!canAccessUniversalGeoRow(session, canonTable, ir)) continue;
            if (d1RowById.has(rid)) {
              const exRowHyd = d1RowById.get(rid);
              if (!canAccessUniversalGeoRow(session, canonTable, exRowHyd)) continue;
            }
          } else {
            const irCo = String(ir.company || '').trim();
            if (!irCo || !canAccessCompany(session, irCo)) continue;
            if (d1RowById.has(rid)) {
              const exRowHyd = d1RowById.get(rid);
              const exCo = String((exRowHyd && exRowHyd.company) || '').trim();
              if (!exCo || !canAccessCompany(session, exCo)) continue;
            }
          }
        }
        outList.push(ir);
        keptIds.add(rid);
      }
      for (const pr of pList) {
        if (!pr || !pr.id) continue;
        const rid = String(pr.id).trim();
        if (keptIds.has(rid)) continue;
        if (isUniversal) {
          if (!canManageSeats || !canAccessUniversalGeoRow(session, canonTable, pr)) {
            outList.push(pr);
          }
        } else {
          const prCo = String(pr.company || '').trim();
          if (!prCo || !canAccessCompany(session, prCo)) {
            outList.push(pr);
          }
        }
      }
      incomingDoc.customRecords[k] = outList;
    }
  } else {
    restoreSyncMapEdge(incomingDoc, prev, 'customRecords');
  }

  // 2b. Protect _purgedOverrideIds against cross-BU deletion or non-legacy ID injection
  const purgeAcc = createPurgeOverrideAccumulator();
  if (Array.isArray(prev._purgedOverrideIds)) {
    for (const item of prev._purgedOverrideIds) purgeAcc.pushParsed(purgeAcc.parse(item));
  }
  if (Array.isArray(incomingDoc._purgedOverrideIds)) {
    const prevCrForPurge = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
    for (const rawItem of incomingDoc._purgedOverrideIds) {
      const parsed = purgeAcc.parse(rawItem);
      if (!parsed || purgeAcc.wouldSkip(parsed)) continue;
      const colon = parsed.base.indexOf(':');
      const tbl = parsed.base.slice(0, colon);
      const rid = parsed.base.slice(colon + 1);
      const pArr = Array.isArray(prevCrForPurge[tbl]) ? prevCrForPurge[tbl] : [];
      const pr = pArr.find(x => x && String(x.id || '').trim() === rid);
      if (isKeptWorkbookCopyRowEdge(pr)) continue;
      let prCo = String((pr && pr.company) || '').trim();
      if (!prCo && db) {
        const canonTbl = CR_KEY_TO_TABLE[tbl] || tbl;
        if (ALLOWED_TABLES.has(canonTbl)) {
          const cols = await getTableColumns(db, canonTbl);
          if (cols.has('company')) {
            const dRow = await db.prepare(`SELECT company FROM ${canonTbl} WHERE id = ?1 LIMIT 1`).bind(rid).first();
            prCo = String((dRow && dRow.company) || '').trim();
          }
        }
      }
      if (prCo && canAccessCompany(session, prCo)) {
        purgeAcc.pushParsed(parsed);
      }
    }
  }
  const safePurged = purgeAcc.finalize(2000);
  if (safePurged.length) incomingDoc._purgedOverrideIds = safePurged;
  else delete incomingDoc._purgedOverrideIds;

  // 3. Protect industryCustomRows & industryRowEdits
  if (isSyncMapEdge(incomingDoc.industryCustomRows)) {
    const prevIcr = (prev.industryCustomRows && typeof prev.industryCustomRows === 'object') ? prev.industryCustomRows : {};
    const incIcr = incomingDoc.industryCustomRows;
    const safeIcr = {};
    for (const bk of new Set([...Object.keys(prevIcr), ...Object.keys(incIcr)])) {
      const pList = Array.isArray(prevIcr[bk]) ? prevIcr[bk] : [];
      const bkLow = String(bk || '').trim().toLowerCase();
      if (TRD_RES_DOM_BKTS_EDGE.has(bkLow) && !canManageTrdRes) {
        safeIcr[bk] = pList;
        continue;
      }
      if (CATALOG_MEDIA_DOM_BKTS_EDGE.has(bkLow) && !canManageCatMedia) {
        safeIcr[bk] = pList;
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(incIcr, bk)) {
        if (pList.length) safeIcr[bk] = pList;
        continue;
      }
      const isTrdResRlsSync = TRD_RES_DOM_BKTS_EDGE.has(bkLow);
      const allowTrdResSuper = (isTrdResRlsSync && canManageTrdRes) || (CATALOG_MEDIA_DOM_BKTS_EDGE.has(bkLow) && canManageCatMedia);
      const canSyncResBooks = isTrdResRlsSync && canManageTrdRes ? Boolean((getSessionSeatLens(session) || {}).books) : false;
      const iList = Array.isArray(incIcr[bk]) ? incIcr[bk] : [];
      const pMap = new Map(pList.filter(x => x && (x.id || x.code)).map(x => [String(x.id || x.code).trim(), x]));
      const outB = [];
      const kept = new Set();
      for (const ir of iList) {
        if (!ir || typeof ir !== 'object') continue;
        const rid = String(ir.id || ir.code || '').trim();
        if (!rid) continue;
        const pr = pMap.get(rid);
        const irCo = String(ir.company || ir.fromCo || ir.resort || ir.entity || '').trim();
        const prCo = pr ? String(pr.company || pr.fromCo || pr.resort || pr.entity || '').trim() : '';
        const irInd = inferDomainIndustry(ir, bk);
        const prInd = pr ? inferDomainIndustry(pr, bk) : '';
        if (pr && (
          (prCo && !canAccessCompany(session, prCo))
          || (prInd && !canAccessGeoIndustrySession(session, prInd))
          || !irCo
          || !canAccessCompany(session, irCo)
          || (irInd && !canAccessGeoIndustrySession(session, irInd))
        )) {
          outB.push(pr);
          kept.add(rid);
          continue;
        }
        if (!pr && (!irCo || !canAccessCompany(session, irCo) || (irInd && !canAccessGeoIndustrySession(session, irInd)))) continue;
        if (!canSetHspOpening && await isHspInvGuardedRowMutationEdge(bk, ir, pr, hspInvLookRls, canManageTrdRes)) {
          if (pr) {
            outB.push(pr);
            kept.add(rid);
          }
          continue;
        }
        if (isTrdResRlsSync) {
          preserveTrdResDepositForNoBooks(ir, pr || null, canSyncRlsBooks);
        }
        outB.push(ir);
        kept.add(rid);
      }
      for (const pr of pList) {
        const rid = pr && String(pr.id || pr.code || '').trim();
        if (!rid || kept.has(rid)) continue;
        const prCo = String(pr.company || pr.fromCo || pr.resort || pr.entity || '').trim();
        const prInd = inferDomainIndustry(pr, bk);
        if (!prCo || !canAccessCompany(session, prCo) || (prInd && !canAccessGeoIndustrySession(session, prInd))) outB.push(pr);
        else if (!canSetHspOpening && await isHspInvGuardedRowMutationEdge(bk, null, pr, hspInvLookRls, canManageTrdRes)) outB.push(pr);
      }
      safeIcr[bk] = outB;
    }
    incomingDoc.industryCustomRows = safeIcr;
  } else {
    restoreSyncMapEdge(incomingDoc, prev, 'industryCustomRows');
  }

  if (isSyncMapEdge(incomingDoc.industryRowEdits)) {
    const prevIre = (prev.industryRowEdits && typeof prev.industryRowEdits === 'object') ? prev.industryRowEdits : {};
    const incIre = incomingDoc.industryRowEdits;
    const safeIre = {};
    for (const [ek, pv] of Object.entries(prevIre)) {
      const edTblP = String((pv && pv.domainTblKey) || '').trim().toLowerCase();
      if ((TRD_RES_DOM_BKTS_EDGE.has(edTblP) || TRD_RES_EDIT_KEY_RE_EDGE.test(String(ek))) && !canManageTrdRes) {
        safeIre[ek] = pv;
        continue;
      }
      if ((CATALOG_MEDIA_DOM_BKTS_EDGE.has(edTblP) || CATALOG_MEDIA_EDIT_KEY_RE_EDGE.test(String(ek))) && !canManageCatMedia) {
        safeIre[ek] = pv;
        continue;
      }
      const pCo = pv && typeof pv === 'object' ? String(pv.company || pv.fromCo || pv.resort || pv.entity || '').trim() : '';
      const pInd = (pv && typeof pv === 'object') ? inferDomainIndustry(pv, ek) : '';
      if (!pCo || !canAccessCompany(session, pCo) || (pInd && !canAccessGeoIndustrySession(session, pInd))) safeIre[ek] = pv;
      else if (!canSetHspOpening && hspInvRowEditTargetEdge(ek, pv)) {
        const ivSame = incIre[ek];
        if (!ivSame || hspInvEditSigEdge(ivSame) !== hspInvEditSigEdge(pv)) {
          if (await isHspInvGuardedEditEdge(ek, ivSame || null, pv, hspInvLookRls, canManageTrdRes)) safeIre[ek] = pv;
        }
      }
    }
    for (const [ek, iv] of Object.entries(incIre)) {
      if (ek in safeIre || !iv || typeof iv !== 'object') continue;
      const edTblI = String(iv.domainTblKey || '').trim().toLowerCase();
      if ((TRD_RES_DOM_BKTS_EDGE.has(edTblI) || TRD_RES_EDIT_KEY_RE_EDGE.test(String(ek))) && !canManageTrdRes) continue;
      if ((CATALOG_MEDIA_DOM_BKTS_EDGE.has(edTblI) || CATALOG_MEDIA_EDIT_KEY_RE_EDGE.test(String(ek))) && !canManageCatMedia) continue;
      if (!canSetHspOpening && await isHspInvGuardedEditEdge(ek, iv, prevIre[ek] || null, hspInvLookRls, canManageTrdRes)) continue;
      const iCo = String(iv.company || iv.fromCo || iv.resort || iv.entity || '').trim();
      const iInd = inferDomainIndustry(iv, ek);
      if (iCo && canAccessCompany(session, iCo) && (!iInd || canAccessGeoIndustrySession(session, iInd))) safeIre[ek] = iv;
    }
    incomingDoc.industryRowEdits = safeIre;
  } else {
    restoreSyncMapEdge(incomingDoc, prev, 'industryRowEdits');
  }

  // 4. Protect kioskPunches, sentinelReviews, staffBiometrics, alertRules, workSchedules
  if (Array.isArray(prev.kioskPunches) || Array.isArray(incomingDoc.kioskPunches)) {
    const pPunches = Array.isArray(prev.kioskPunches) ? prev.kioskPunches : [];
    const iPunches = Array.isArray(incomingDoc.kioskPunches) ? incomingDoc.kioskPunches : [];
    const pMap = new Map(pPunches.filter(x => x && x.id).map(x => [String(x.id).trim(), x]));
    const outP = [];
    const keptP = new Set();
    for (const ip of iPunches) {
      if (!ip || !ip.id) continue;
      const pid = String(ip.id).trim();
      const pp = pMap.get(pid);
      const iCo = String(ip.company || '').trim();
      const pCo = pp ? String(pp.company || '').trim() : '';
      if (pp && ((pCo && !canAccessCompany(session, pCo)) || !iCo || !canAccessCompany(session, iCo))) {
        outP.push(pp);
        keptP.add(pid);
        continue;
      }
      if (!pp && (!iCo || !canAccessCompany(session, iCo))) continue;
      outP.push(ip);
      keptP.add(pid);
    }
    for (const pp of pPunches) {
      const pid = pp && String(pp.id || '').trim();
      if (!pid || keptP.has(pid)) continue;
      const pCo = String(pp.company || '').trim();
      if (!pCo || !canAccessCompany(session, pCo)) outP.push(pp);
    }
    incomingDoc.kioskPunches = outP;
  }

  if (!canReviewSentinelsSession(session)) {
    if (prev.sentinelReviews !== undefined) incomingDoc.sentinelReviews = prev.sentinelReviews;
    else delete incomingDoc.sentinelReviews;
  } else if (prev.sentinelReviews || incomingDoc.sentinelReviews) {
    const pSr = (prev.sentinelReviews && typeof prev.sentinelReviews === 'object') ? prev.sentinelReviews : {};
    const iSr = (incomingDoc.sentinelReviews && typeof incomingDoc.sentinelReviews === 'object') ? incomingDoc.sentinelReviews : {};
    const safeSr = {};
    for (const [rk, pv] of Object.entries(pSr)) {
      const pCo = pv && typeof pv === 'object' ? String(pv.company || '').trim() : '';
      if (!pCo || !canAccessSentinelScope(session, pCo)) safeSr[rk] = pv;
    }
    for (const [rk, iv] of Object.entries(iSr)) {
      if (rk in safeSr || !iv || typeof iv !== 'object') continue;
      const iCo = normalizeSentinelScopeCompany(iv.company || '');
      const rkScope = String(rk).includes('|') ? normalizeSentinelScopeCompany(String(rk).split('|')[0]) : '';
      if (iCo && rkScope && rkScope === iCo && canAccessSentinelScope(session, iCo)) safeSr[rk] = iv;
    }
    incomingDoc.sentinelReviews = safeSr;
  }

  const canWriteWs = await resolveCanWriteWorkSchedules(db, session, baseUsers);
  if (!canWriteWs) {
    if (prev.workSchedules !== undefined) incomingDoc.workSchedules = prev.workSchedules;
    else delete incomingDoc.workSchedules;
  } else if (prev.workSchedules || incomingDoc.workSchedules) {
    const pWs = (prev.workSchedules && typeof prev.workSchedules === 'object') ? prev.workSchedules : {};
    const iWs = (incomingDoc.workSchedules && typeof incomingDoc.workSchedules === 'object') ? incomingDoc.workSchedules : {};
    const safeDefs = {};
    for (const [ck, cv] of Object.entries(iWs.companyPolicyDefaults || {})) {
      const cvCo = cv && typeof cv === 'object' ? String(cv.company || '').trim() : '';
      if (canAccessCompany(session, ck) && (!cvCo || canonEntityKey(cvCo) === canonEntityKey(ck))) {
        safeDefs[ck] = cv;
      }
    }
    const iShifts = Array.isArray(iWs.shiftTypes) ? iWs.shiftTypes : [];
    const safeShifts = [];
    for (const is of iShifts) {
      if (is && is.company && canAccessCompany(session, is.company)) safeShifts.push(is);
    }
    const pRules = (pWs.staffRules && typeof pWs.staffRules === 'object') ? pWs.staffRules : {};
    const iRules = (iWs.staffRules && typeof iWs.staffRules === 'object') ? iWs.staffRules : {};
    const safeRules = {};
    for (const [rk, iv] of Object.entries(iRules)) {
      if (!String(rk || '').includes('|') || !iv || typeof iv !== 'object' || staffRuleKeyCompanyMismatch(rk, iv)) continue;
      const pRule = pRules[rk];
      if (pRule && typeof pRule === 'object') {
        const pCo = String(pRule.company || '').trim();
        if (!pCo || !canAccessCompany(session, pCo)) continue;
      }
      const iCo = String(iv.company || '').trim();
      if (iCo && canAccessCompany(session, iCo)) safeRules[rk] = iv;
    }
    const sanitizedWs = {
      shiftTypes: safeShifts,
      policyGroups: Array.isArray(pWs.policyGroups) ? pWs.policyGroups : [],
      companyPolicyDefaults: safeDefs,
      staffRules: safeRules
    };
    incomingDoc.workSchedules = mergeWorkSchedulesDocs(pWs, sanitizedWs, session, true);
    const syncWsFloorErr = checkWorkScheduleMinFloors(incomingDoc.workSchedules);
    if (syncWsFloorErr) {
      return jsonResponse({ ok: false, error: syncWsFloorErr }, 400);
    }
  }
  const canEnrolBio = canEnrolStaffBiometricsSession(session);
  if (!canEnrolBio) {
    if (prev.staffBiometrics !== undefined) incomingDoc.staffBiometrics = normalizeStaffBiometricsMap(prev.staffBiometrics);
    else delete incomingDoc.staffBiometrics;
  } else if (prev.staffBiometrics || incomingDoc.staffBiometrics) {
    const protectedAdminNames = !isOwnerOrFullGroupSession(session)
      ? await loadProtectedAdminNormNames(db)
      : null;
    const pSb = normalizeStaffBiometricsMap(prev.staffBiometrics);
    const iSb = normalizeStaffBiometricsMap(incomingDoc.staffBiometrics, { keepInvalid: true });
    const safeSb = {};
    for (const [sk, pv] of Object.entries(pSb)) {
      const pCo = pv && typeof pv === 'object' ? String(pv.company || '').trim() : '';
      const hasInc = Object.prototype.hasOwnProperty.call(iSb, sk);
      const iv = hasInc ? iSb[sk] : null;
      const pTs = pv && typeof pv === 'object' ? String(pv.updated_at || pv.face_updated_at || '') : '';
      const iTs = iv && typeof iv === 'object' ? String(iv.updated_at || iv.face_updated_at || '') : '';
      const isProtected = Boolean(
        protectedAdminNames && (protectedAdminNames.has(normBioStaffKey(sk)) || protectedAdminNames.has(normBioStaffKey(pv && pv.name)))
      );
      if ((!canManageSeats && !hasInc) || !pCo || !canWriteStaffBiometricCompany(session, pCo) || isProtected || (iv && iTs && pTs && compareIsoTsMs(iTs, pTs) < 0)) {
        safeSb[sk] = pv;
      }
    }
    for (const [sk, iv] of Object.entries(iSb)) {
      if (sk in safeSb) continue;
      if (!iv || typeof iv !== 'object') {
        if (sk in pSb) safeSb[sk] = pSb[sk];
        continue;
      }
      if (protectedAdminNames && (protectedAdminNames.has(normBioStaffKey(sk)) || protectedAdminNames.has(normBioStaffKey(iv.name || '')))) {
        if (sk in pSb) safeSb[sk] = pSb[sk];
        continue;
      }
      const iCo = canonicalizeStaffBioCompanyList(iv.company || '');
      if (iCo && canWriteStaffBiometricCompany(session, iCo)) {
        const normUpd = String(iv.updated_at || iv.face_updated_at || '');
        safeSb[sk] = Object.assign({}, iv, { company: iCo, updated_at: normUpd || iv.updated_at || '' });
      } else if (sk in pSb) {
        safeSb[sk] = pSb[sk];
      }
    }
    incomingDoc.staffBiometrics = safeSb;
  }
  if (!canManageSeats) {
    if (prev.alertRules !== undefined) incomingDoc.alertRules = prev.alertRules;
    else delete incomingDoc.alertRules;
    if (prev.partyHygiene !== undefined) incomingDoc.partyHygiene = prev.partyHygiene;
    else delete incomingDoc.partyHygiene;
  } else {
    mergePartyHygieneStoreDoc(incomingDoc, prev, session);
    if (prev.alertRules || incomingDoc.alertRules) {
      const pAr = (prev.alertRules && typeof prev.alertRules === 'object') ? prev.alertRules : { overrides: {}, custom: [] };
      const iAr = (incomingDoc.alertRules && typeof incomingDoc.alertRules === 'object') ? incomingDoc.alertRules : { overrides: {}, custom: [] };
      const pCust = Array.isArray(pAr.custom) ? pAr.custom : [];
      const iCust = Array.isArray(iAr.custom) ? iAr.custom : [];
      const pMap = new Map(pCust.filter(x => x && x.id).map(x => [String(x.id), x]));
      const safeCust = [];
      const keptC = new Set();
      for (const ic of iCust) {
        if (!ic || !ic.id) continue;
        const cid = String(ic.id);
        const pc = pMap.get(cid);
        const iCo = String(ic.company || '').trim();
        const pCo = pc ? String(pc.company || '').trim() : '';
        if (pc && (!pCo || !canAccessCompany(session, pCo) || !iCo || !canAccessCompany(session, iCo))) {
          safeCust.push(pc);
          keptC.add(cid);
          continue;
        }
        if (!pc && (!iCo || !canAccessCompany(session, iCo))) continue;
        safeCust.push(ic);
        keptC.add(cid);
      }
      for (const pc of pCust) {
        if (!pc || !pc.id || keptC.has(String(pc.id))) continue;
        const pCo = String(pc.company || '').trim();
        if (!pCo || !canAccessCompany(session, pCo)) safeCust.push(pc);
      }
      incomingDoc.alertRules = { overrides: Object.assign({}, pAr.overrides || {}), custom: safeCust };
    }
    // workSchedules merged above via resolveCanWriteWorkSchedules + mergeWorkSchedulesDocs
  }

  if (Array.isArray(prev.sessions) || Array.isArray(incomingDoc.sessions)) {
    const pSess = Array.isArray(prev.sessions) ? prev.sessions : [];
    const iSess = Array.isArray(incomingDoc.sessions) ? incomingDoc.sessions : [];
    const sMap = new Map();
    for (const ps of pSess) {
      if (ps && ps.id) sMap.set(String(ps.id), ps);
    }
    for (const is of iSess) {
      if (!is || !is.id || sMap.has(String(is.id))) continue;
      const isEm = String(is.email || '').trim().toLowerCase();
      if (sessEmail && isEm === sessEmail) sMap.set(String(is.id), is);
    }
    incomingDoc.sessions = Array.from(sMap.values())
      .sort((a, b) => String((b && b.logged_in_at) || '').localeCompare(String((a && a.logged_in_at) || '')))
      .slice(0, 50);
  }

  if (Array.isArray(prev.stepUpAudits) || Array.isArray(incomingDoc.stepUpAudits)) {
    const pAud = Array.isArray(prev.stepUpAudits) ? prev.stepUpAudits : [];
    const iAud = Array.isArray(incomingDoc.stepUpAudits) ? incomingDoc.stepUpAudits : [];
    const aMap = new Map();
    for (const pa of pAud) {
      if (pa && pa.id) aMap.set(String(pa.id), pa);
    }
    for (const ia of iAud) {
      if (!ia || typeof ia !== 'object' || !ia.id || aMap.has(String(ia.id))) continue;
      if (isOwnerOrFullGroupSession(session)) {
        aMap.set(String(ia.id), ia);
        continue;
      }
      const iaEm = String(ia.email || '').trim().toLowerCase();
      const iaUid = String(ia.user_id || '').trim();
      const iaCo = String(ia.company || '').trim();
      const sessUid = String(session.sub || session.user_id || session.id || '').trim();
      const selfMatch = (sessEmail && iaEm === sessEmail) || (sessUid && iaUid === sessUid);
      const coOk = !iaCo || canAccessCompany(session, iaCo) || canAccessSentinelScope(session, iaCo);
      if (selfMatch && coOk) {
        aMap.set(String(ia.id), ia);
      }
    }
    incomingDoc.stepUpAudits = Array.from(aMap.values())
      .sort((a, b) => String((b && b.ts) || '').localeCompare(String((a && a.ts) || '')))
      .slice(0, 300);
  }

  if (!isOwnerOrFullGroupSession(session)) {
    if (prev.faceSettings && typeof prev.faceSettings === 'object') {
      incomingDoc.faceSettings = prev.faceSettings;
    } else {
      delete incomingDoc.faceSettings;
    }
  }

  delete incomingDoc._scopedForSession;
  return incomingDoc;
}

// 28,000-char chunks stay < 84 KB UTF-8 (strictly under D1's 100 KB SQL statement cap even on 100% 3-byte Arabic text)
const KV_CHUNK_CHARS = 28000;

function chunkStringSurrogateSafe(str, maxChars) {
  const chunks = [];
  let pos = 0;
  const len = str.length;
  while (pos < len) {
    let end = Math.min(pos + maxChars, len);
    if (end < len) {
      const code = str.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff && end > pos + 1) {
        end -= 1;
      }
    }
    chunks.push(str.slice(pos, end));
    pos = end;
  }
  return chunks.length ? chunks : [''];
}

// A stored document read back from its head + `__part_` rows. `unreadable` when a row exists but the stitched text is
// empty or does not parse to a plain object (torn parts, incident 2026-11-13); `obj` is then `{}`, never a guess.
function parseStoredKvDoc(row) {
  if (!row) return { obj: {}, unreadable: false };
  const raw = String(row.payload_json || '');
  const parsed = raw === '' ? null : safeJsonParse(raw, null);
  const isObj = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
  return { obj: isObj ? parsed : {}, unreadable: !isObj };
}

// Parts with no head row: readEdgeKvDoc returns null (a new workspace), but the store is damaged, not new.
async function hasOrphanKvParts(db, key) {
  const r = await db.prepare('SELECT 1 AS x FROM edge_kv_store WHERE doc_key LIKE ?1 LIMIT 1').bind(`${key}__part_%`).first();
  return Boolean(r);
}

export async function readEdgeKvDoc(db, key, _again = false) {
  const rows = await db.prepare(
    'SELECT doc_key, payload_json, updated_at, rev FROM edge_kv_store WHERE doc_key = ?1 OR doc_key LIKE ?2 ORDER BY doc_key ASC'
  ).bind(key, `${key}__part_%`).all();
  const list = rows.results || [];
  if (!list.length) return null;
  let head = null;
  const parts = [];
  const partStamps = [];
  for (const r of list) {
    if (r.doc_key === key) {
      head = r;
    } else {
      parts.push(String(r.payload_json || ''));
      partStamps.push(String(r.updated_at || ''));
    }
  }
  if (!head) return null;
  // The Manufacturing store once its rows are the master (row_store.js): the head row is a commit record and the
  // document is read from store_rows. Callers get the same shape as for a stored document, text included.
  if (key === 'mfg_web_store' && isRowsHead(String(head.payload_json || ''))) {
    const fromRows = await readRowsMasterDoc(db, head);
    if (fromRows && !fromRows.moved) return fromRows;
    // The head row took a document between the two reads: read that.
    if (!_again) return readEdgeKvDoc(db, key, true);
    return { payload_json: String(head.payload_json || ''), updated_at: String(head.updated_at || ''), rev: Number(head.rev || 1), partsInStep: false };
  }
  const fullJson = String(head.payload_json || '') + parts.join('');
  const headStamp = String(head.updated_at || '');
  return {
    payload_json: fullJson,
    updated_at: headStamp,
    rev: Number(head.rev || 1),
    // Every writer stamps the part rows with the head row's updated_at. A part with another stamp means this read
    // fell between a save's head row and its parts: the text may still parse and be the old content under the new
    // stamp. Row sync (row_sync.js) never anchors on such a read.
    partsInStep: partStamps.every(s => s === headStamp)
  };
}

export async function writeEdgeKvDoc(db, key, jsonStr, updatedAt, updatedBy, casOpts = null) {
  if (key === 'mfg_web_store') {
    // While the rows are the master (row_store.js) a save writes the changed rows and the head row in one batch.
    // Null: the head row holds a document, written below as always.
    const hasCas = Boolean(casOpts && typeof casOpts === 'object');
    const viaRows = await writeRowsMasterDoc(
      db, jsonStr, updatedAt, updatedBy,
      hasCas ? { updatedAt: casOpts.exists ? String(casOpts.updatedAt || '') : '' } : null,
      hasCas ? casOpts.docObj : null
    );
    if (viaRows && !viaRows.fallback) return viaRows;
    // The rows cannot hold this text exactly: it is written as a document, which is the master again once it landed.
    if (viaRows && viaRows.fallback) {
      const asDoc = await writeKvDocAsDocument(db, key, jsonStr, updatedAt, updatedBy, casOpts);
      if (asDoc && asDoc.ok) await noteRowsFellBack(db, 'a save the rows could not hold exactly');
      return asDoc;
    }
  }
  return writeKvDocAsDocument(db, key, jsonStr, updatedAt, updatedBy, casOpts);
}

async function writeKvDocAsDocument(db, key, jsonStr, updatedAt, updatedBy, casOpts = null) {
  const slices = chunkStringSurrogateSafe(jsonStr, KV_CHUNK_CHARS);
  const headSlice = slices[0];
  if (casOpts && typeof casOpts === 'object') {
    const casRes = casOpts.exists
      ? await db.prepare(
          `UPDATE edge_kv_store
           SET payload_json = ?1, updated_at = ?2, updated_by = ?3, rev = rev + 1
           WHERE doc_key = ?4 AND updated_at = ?5`
        ).bind(headSlice, updatedAt, updatedBy, key, String(casOpts.updatedAt || '')).run()
      : await db.prepare(
          `INSERT OR IGNORE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev)
           VALUES (?1, ?2, ?3, ?4, 1)`
        ).bind(key, headSlice, updatedAt, updatedBy).run();
    if (!casRes || !casRes.meta || Number(casRes.meta.changes || 0) === 0) {
      return { ok: false, conflict: true };
    }
    const tailStmts = [
      db.prepare('DELETE FROM edge_kv_store WHERE doc_key LIKE ?1').bind(`${key}__part_%`)
    ];
    for (let partIdx = 1; partIdx < slices.length; partIdx++) {
      const partKey = `${key}__part_${String(partIdx).padStart(4, '0')}`;
      tailStmts.push(
        db.prepare(
          'INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?1, ?2, ?3, ?4, 1)'
        ).bind(partKey, slices[partIdx], updatedAt, updatedBy)
      );
    }
    for (let i = 0; i < tailStmts.length; i += 500) {
      await db.batch(tailStmts.slice(i, i + 500));
    }
    return { ok: true, conflict: false };
  }

  const stmts = [
    db.prepare(
      `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev)
       VALUES (?1, ?2, ?3, ?4, 1)
       ON CONFLICT(doc_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by,
         rev = edge_kv_store.rev + 1`
    ).bind(key, headSlice, updatedAt, updatedBy),
    db.prepare('DELETE FROM edge_kv_store WHERE doc_key LIKE ?1').bind(`${key}__part_%`)
  ];

  for (let partIdx = 1; partIdx < slices.length; partIdx++) {
    const partKey = `${key}__part_${String(partIdx).padStart(4, '0')}`;
    stmts.push(
      db.prepare(
        'INSERT OR REPLACE INTO edge_kv_store (doc_key, payload_json, updated_at, updated_by, rev) VALUES (?1, ?2, ?3, ?4, 1)'
      ).bind(partKey, slices[partIdx], updatedAt, updatedBy)
    );
  }

  for (let i = 0; i < stmts.length; i += 500) {
    await db.batch(stmts.slice(i, i + 500));
  }
  return { ok: true, conflict: false };
}

function redactFaceSamplesFromUserObj(u) {
  if (!u || typeof u !== 'object') return u;
  const copy = Object.assign({}, u);
  const validCount = Array.isArray(copy.face_samples)
    ? copy.face_samples.filter(isValidFaceVec).length
    : Number(copy.face_sample_count || (copy.face_enrolled ? 1 : 0));
  copy.face_enrolled = Boolean(!copy.face_cleared && (copy.face_enrolled || validCount > 0));
  copy.face_sample_count = copy.face_enrolled ? Math.max(1, validCount) : 0;
  copy.face_redacted = Boolean(copy.face_enrolled);
  if (!copy.face_enrolled && copy.face_updated_at) copy.face_cleared = true;
  delete copy.face_samples;
  if (copy.pin_code || copy.pin_hash || copy.pin_redacted) copy.pin_redacted = true;
  delete copy.pin_code;
  delete copy.pin_hash;
  delete copy._verifiedPin;
  return copy;
}

const MAX_RETIRED_SYS_TOPUP_IDS = 20000;
const RETIRED_SYS_TOPUP_ID_RE = /^[a-z0-9][a-z0-9_-]{2,79}$/i;

export function normalizeRetiredSysTopupIds(raw) {
  if (!Array.isArray(raw) || !raw.length) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    if (typeof raw[i] !== 'string') continue;
    const s = raw[i].trim();
    if (!s || !RETIRED_SYS_TOPUP_ID_RE.test(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out.length > MAX_RETIRED_SYS_TOPUP_IDS ? out.slice(-MAX_RETIRED_SYS_TOPUP_IDS) : out;
}

function isDroppableSysTopupStubServer(tableKey, r) {
  if (!r || typeof r !== 'object' || !r.voided) return false;
  const vb = String(r.voided_by || '').trim();
  if (!/^(?:system-topup|sharepoint top-up)/i.test(vb)) return false;
  if (r.kept_for || r.voided_with_parent || r.twin_of || r.backpay_stamp || r.restored_at || r._reopenedExplicitly) return false;
  if (tableKey === 'sales_tickets') {
    const m = String(r.method || '').trim().toLowerCase();
    if (!m || m === 'credit') return false;
  }
  return true;
}

export function reconcileTruncatedAndRetiredCustomRecords(incomingDoc, prevDoc, session, truncMap, syncMeta = null) {
  if (!incomingDoc || typeof incomingDoc !== 'object') return incomingDoc;
  const isBuildTicket = Boolean(session && session.build_ticket);
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const prevRetired = normalizeRetiredSysTopupIds(prev._retiredSysTopupIds);
  let baseRetired = prevRetired;
  if (isBuildTicket && Object.prototype.hasOwnProperty.call(incomingDoc, '_retiredSysTopupIds')) {
    baseRetired = normalizeRetiredSysTopupIds(Array.isArray(incomingDoc._retiredSysTopupIds) ? incomingDoc._retiredSysTopupIds : []);
  }
  let effectiveRetired = baseRetired;
  if (isBuildTicket && incomingDoc.customRecords && typeof incomingDoc.customRecords === 'object') {
    const unretiredIds = new Set();
    for (const k of Object.keys(incomingDoc.customRecords)) {
      const list = incomingDoc.customRecords[k];
      if (!Array.isArray(list)) continue;
      for (const r of list) {
        if (!r || typeof r !== 'object' || r.id == null) continue;
        if (!r.voided || r.restored_at || r._reopenedExplicitly) {
          const rid = String(r.id).trim();
          if (rid) unretiredIds.add(rid);
        }
      }
    }
    if (unretiredIds.size) effectiveRetired = effectiveRetired.filter(id => !unretiredIds.has(id));
  }
  if (effectiveRetired.length) incomingDoc._retiredSysTopupIds = effectiveRetired;
  else delete incomingDoc._retiredSysTopupIds;

  if (isBuildTicket || !incomingDoc.customRecords || typeof incomingDoc.customRecords !== 'object') {
    return incomingDoc;
  }
  const retiredSet = effectiveRetired.length ? new Set(effectiveRetired) : null;
  const trunc = (truncMap && typeof truncMap === 'object' && !Array.isArray(truncMap)) ? truncMap : null;
  const prevCr = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
  const retiredDropped = {};
  for (const k of Object.keys(incomingDoc.customRecords)) {
    const iList = Array.isArray(incomingDoc.customRecords[k]) ? incomingDoc.customRecords[k] : null;
    if (!iList) continue;
    const pList = Array.isArray(prevCr[k]) ? prevCr[k] : [];
    const pIds = new Set();
    for (const pr of pList) {
      if (pr && typeof pr === 'object' && pr.id != null) {
        const prid = String(pr.id).trim();
        if (prid) pIds.add(prid);
      }
    }
    const wantTruncPreserve = Boolean(trunc && trunc[k] === true && pList.length);
    if (!retiredSet && !wantTruncPreserve) continue;
    const outList = [];
    const seenIds = new Set();
    for (const ir of iList) {
      if (!ir || typeof ir !== 'object') continue;
      const rid = ir.id != null ? String(ir.id).trim() : '';
      if (retiredSet && rid && retiredSet.has(rid) && !pIds.has(rid)) {
        if (!retiredDropped[k]) retiredDropped[k] = [];
        retiredDropped[k].push(rid);
        continue;
      }
      outList.push(ir);
      if (rid) seenIds.add(rid);
    }
    if (wantTruncPreserve) {
      for (const pr of pList) {
        if (!pr || typeof pr !== 'object' || pr.id == null) continue;
        const rid = String(pr.id).trim();
        if (!rid || seenIds.has(rid)) continue;
        if (isDroppableSysTopupStubServer(k, pr)) {
          outList.push(pr);
          seenIds.add(rid);
        }
      }
    }
    incomingDoc.customRecords[k] = outList;
  }
  if (syncMeta && typeof syncMeta === 'object' && Object.keys(retiredDropped).length) {
    const prevDropped = (syncMeta.retiredDropped && typeof syncMeta.retiredDropped === 'object') ? syncMeta.retiredDropped : {};
    for (const [tk, ids] of Object.entries(retiredDropped)) {
      const existing = Array.isArray(prevDropped[tk]) ? prevDropped[tk] : [];
      prevDropped[tk] = Array.from(new Set([...existing, ...ids]));
    }
    syncMeta.retiredDropped = prevDropped;
  }
  return incomingDoc;
}

const SEED_AT_BLOATED_ID_RE = /^at_[0-9a-f]{12}$/i;
const SHIFT_BACKFILL_TS_RE = /^2026-11-24T13:2\d:/;

export function isShiftBackfillBloatedSeedAttRow(r) {
  if (!r || typeof r !== 'object') return false;
  const rid = String(r.id || '').trim();
  if (!SEED_AT_BLOATED_ID_RE.test(rid)) return false;
  if (r.voided) return false;
  if (String(r.source || '').trim().toLowerCase() === 'app' || r._is_app_record || r.origin) return false;
  if (String(r.modified_by || '').trim() || r.manual_override || r.restored_at || r._reopenedExplicitly) return false;
  const eds = r._pre_void_edits;
  if (Array.isArray(eds) && eds.length > 0) {
    return eds.every(e => e && typeof e === 'object' && SHIFT_BACKFILL_TS_RE.test(String(e.at || '')));
  }
  return !String(r.entered_by || '').trim() && !String(r.modified_at || '').trim();
}

export function pruneBloatedShiftBackfillAttRows(incomingDoc, prevDoc, syncMeta = null) {
  const droppedAttIds = [];
  if (incomingDoc && incomingDoc.customRecords && Array.isArray(incomingDoc.customRecords.attendance)) {
    const kept = [];
    for (const r of incomingDoc.customRecords.attendance) {
      if (isShiftBackfillBloatedSeedAttRow(r)) {
        const rid = String(r.id || '').trim();
        if (rid) droppedAttIds.push(rid);
        continue;
      }
      kept.push(r);
    }
    if (droppedAttIds.length) incomingDoc.customRecords.attendance = kept;
  }
  if (prevDoc && prevDoc.customRecords && Array.isArray(prevDoc.customRecords.attendance)) {
    if (prevDoc.customRecords.attendance.some(isShiftBackfillBloatedSeedAttRow)) {
      prevDoc.customRecords = Object.assign({}, prevDoc.customRecords, {
        attendance: prevDoc.customRecords.attendance.filter(r => !isShiftBackfillBloatedSeedAttRow(r))
      });
    }
  }
  if (syncMeta && typeof syncMeta === 'object' && droppedAttIds.length) {
    const prevDropped = (syncMeta.retiredDropped && typeof syncMeta.retiredDropped === 'object') ? syncMeta.retiredDropped : {};
    const existing = Array.isArray(prevDropped.attendance) ? prevDropped.attendance : [];
    prevDropped.attendance = Array.from(new Set([...existing, ...droppedAttIds]));
    syncMeta.retiredDropped = prevDropped;
  }
  return droppedAttIds.length;
}

const DELTA_WIRE_KEYS = [
  '_deltaPatch', '_deletedCrIds', '_deletedIndRowIds', '_deletedIndEditKeys',
  '_deletedPunchIds', '_deletedBioKeys', '_deletedSrKeys', '_deletedPhKeys'
];

function stripDeltaWireFields(doc) {
  if (!doc || typeof doc !== 'object') return;
  for (const dk of DELTA_WIRE_KEYS) delete doc[dk];
}

function expandDeltaMfgPatch(incomingDoc, prevDoc) {
  if (!incomingDoc || typeof incomingDoc !== 'object') return;
  const delCr = (incomingDoc._deletedCrIds && typeof incomingDoc._deletedCrIds === 'object' && !Array.isArray(incomingDoc._deletedCrIds)) ? incomingDoc._deletedCrIds : {};
  const delIndRow = (incomingDoc._deletedIndRowIds && typeof incomingDoc._deletedIndRowIds === 'object' && !Array.isArray(incomingDoc._deletedIndRowIds)) ? incomingDoc._deletedIndRowIds : {};
  const delIndEdit = Array.isArray(incomingDoc._deletedIndEditKeys) ? new Set(incomingDoc._deletedIndEditKeys.map(x => String(x || '').trim()).filter(Boolean)) : null;
  const delPunch = Array.isArray(incomingDoc._deletedPunchIds) ? new Set(incomingDoc._deletedPunchIds.map(x => String(x || '').trim()).filter(Boolean)) : null;
  const delBio = Array.isArray(incomingDoc._deletedBioKeys) ? new Set(incomingDoc._deletedBioKeys.map(x => normBioStaffKey(x).slice(0, 160)).filter(Boolean)) : null;
  const delSr = Array.isArray(incomingDoc._deletedSrKeys) ? new Set(incomingDoc._deletedSrKeys.map(x => String(x || '').trim()).filter(Boolean)) : null;
  const delPh = Array.isArray(incomingDoc._deletedPhKeys) ? new Set(incomingDoc._deletedPhKeys.map(x => String(x || '').trim()).filter(Boolean)) : null;
  stripDeltaWireFields(incomingDoc);

  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  for (const tk of ['users', 'sessions', 'stepUpAudits', '_purgedOverrideIds', 'workSchedules', 'alertRules', 'roleTabPolicies', 'faceSettings', 'lbpFxRate', 'lbpFxUpdatedAt']) {
    if (!Object.prototype.hasOwnProperty.call(incomingDoc, tk) && Object.prototype.hasOwnProperty.call(prev, tk)) {
      incomingDoc[tk] = prev[tk];
    }
  }

  const prevCr = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
  const incCr = (incomingDoc.customRecords && typeof incomingDoc.customRecords === 'object') ? incomingDoc.customRecords : {};
  const mergedCr = {};
  for (const k of new Set([...Object.keys(prevCr), ...Object.keys(incCr), ...Object.keys(delCr)])) {
    const pList = Array.isArray(prevCr[k]) ? prevCr[k] : [];
    const iList = Array.isArray(incCr[k]) ? incCr[k] : [];
    const dSet = Array.isArray(delCr[k]) ? new Set(delCr[k].map(x => String(x || '').trim()).filter(Boolean)) : null;
    if (!iList.length && (!dSet || !dSet.size)) {
      mergedCr[k] = pList;
      continue;
    }
    const incById = new Map();
    const newRows = [];
    for (const ir of iList) {
      if (!ir || typeof ir !== 'object' || ir.id == null) continue;
      const rid = String(ir.id).trim();
      if (!rid) continue;
      incById.set(rid, ir);
    }
    const pIdSet = new Set(pList.map(pr => (pr && pr.id != null) ? String(pr.id).trim() : '').filter(Boolean));
    const outList = [];
    const seen = new Set();
    for (const ir of iList) {
      if (!ir || typeof ir !== 'object' || ir.id == null) continue;
      const rid = String(ir.id).trim();
      if (!rid || seen.has(rid)) continue;
      if (!pIdSet.has(rid)) {
        newRows.push(ir);
        seen.add(rid);
      }
    }
    for (const pr of pList) {
      if (!pr || typeof pr !== 'object' || pr.id == null) continue;
      const rid = String(pr.id).trim();
      if (!rid || (dSet && dSet.has(rid) && !incById.has(rid))) continue;
      if (incById.has(rid)) {
        if (!seen.has(rid)) {
          outList.push(incById.get(rid));
          seen.add(rid);
        }
      } else if (!seen.has(rid)) {
        outList.push(pr);
        seen.add(rid);
      }
    }
    mergedCr[k] = newRows.length ? [...newRows, ...outList] : outList;
  }
  incomingDoc.customRecords = mergedCr;

  const prevIcr = (prev.industryCustomRows && typeof prev.industryCustomRows === 'object') ? prev.industryCustomRows : {};
  const incIcr = (incomingDoc.industryCustomRows && typeof incomingDoc.industryCustomRows === 'object') ? incomingDoc.industryCustomRows : {};
  const mergedIcr = {};
  for (const bk of new Set([...Object.keys(prevIcr), ...Object.keys(incIcr), ...Object.keys(delIndRow)])) {
    const pList = Array.isArray(prevIcr[bk]) ? prevIcr[bk] : [];
    const iList = Array.isArray(incIcr[bk]) ? incIcr[bk] : [];
    const dSet = Array.isArray(delIndRow[bk]) ? new Set(delIndRow[bk].map(x => String(x || '').trim()).filter(Boolean)) : null;
    if (!iList.length && (!dSet || !dSet.size)) {
      if (pList.length) mergedIcr[bk] = pList;
      continue;
    }
    const incById = new Map();
    for (const ir of iList) {
      if (!ir || typeof ir !== 'object') continue;
      const rid = String(ir.id || ir.code || '').trim();
      if (rid) incById.set(rid, ir);
    }
    const pIdSet = new Set(pList.map(pr => pr && String(pr.id || pr.code || '').trim()).filter(Boolean));
    const outB = [];
    const seenB = new Set();
    for (const ir of iList) {
      if (!ir || typeof ir !== 'object') continue;
      const rid = String(ir.id || ir.code || '').trim();
      if (rid && !pIdSet.has(rid) && !seenB.has(rid)) {
        outB.push(ir);
        seenB.add(rid);
      }
    }
    for (const pr of pList) {
      if (!pr || typeof pr !== 'object') continue;
      const rid = String(pr.id || pr.code || '').trim();
      if (!rid || (dSet && dSet.has(rid) && !incById.has(rid))) continue;
      if (incById.has(rid)) {
        if (!seenB.has(rid)) { outB.push(incById.get(rid)); seenB.add(rid); }
      } else if (!seenB.has(rid)) {
        outB.push(pr);
        seenB.add(rid);
      }
    }
    mergedIcr[bk] = outB;
  }
  incomingDoc.industryCustomRows = mergedIcr;

  if (Object.prototype.hasOwnProperty.call(incomingDoc, 'industryRowEdits') || (delIndEdit && delIndEdit.size)) {
    const mergedIre = Object.assign({}, (prev.industryRowEdits && typeof prev.industryRowEdits === 'object') ? prev.industryRowEdits : {});
    if (delIndEdit) delIndEdit.forEach(ek => delete mergedIre[ek]);
    if (incomingDoc.industryRowEdits && typeof incomingDoc.industryRowEdits === 'object') {
      Object.assign(mergedIre, incomingDoc.industryRowEdits);
    }
    incomingDoc.industryRowEdits = mergedIre;
  } else if (prev.industryRowEdits && typeof prev.industryRowEdits === 'object') {
    incomingDoc.industryRowEdits = prev.industryRowEdits;
  }

  if (Object.prototype.hasOwnProperty.call(incomingDoc, 'kioskPunches') || (delPunch && delPunch.size)) {
    const pList = Array.isArray(prev.kioskPunches) ? prev.kioskPunches : [];
    const iList = Array.isArray(incomingDoc.kioskPunches) ? incomingDoc.kioskPunches : [];
    const byId = new Map();
    for (const p of pList) {
      if (p && p.id != null) {
        const pid = String(p.id).trim();
        if (pid && !(delPunch && delPunch.has(pid))) byId.set(pid, p);
      }
    }
    for (const p of iList) {
      if (p && p.id != null) {
        const pid = String(p.id).trim();
        if (pid) byId.set(pid, p);
      }
    }
    incomingDoc.kioskPunches = Array.from(byId.values())
      .sort((a, b) => String((b && (b.punched_at || b.timestamp)) || '').localeCompare(String((a && (a.punched_at || a.timestamp)) || '')))
      .slice(0, 300);
  } else if (Array.isArray(prev.kioskPunches)) {
    incomingDoc.kioskPunches = prev.kioskPunches;
  }

  if (Object.prototype.hasOwnProperty.call(incomingDoc, 'staffBiometrics') || (delBio && delBio.size)) {
    const mergedSb = normalizeStaffBiometricsMap(prev.staffBiometrics);
    if (delBio) delBio.forEach(k => delete mergedSb[k]);
    if (incomingDoc.staffBiometrics && typeof incomingDoc.staffBiometrics === 'object') {
      const incNormSb = normalizeStaffBiometricsMap(incomingDoc.staffBiometrics, { keepInvalid: true });
      Object.assign(mergedSb, incNormSb);
    }
    incomingDoc.staffBiometrics = mergedSb;
  } else if (prev.staffBiometrics && typeof prev.staffBiometrics === 'object') {
    incomingDoc.staffBiometrics = normalizeStaffBiometricsMap(prev.staffBiometrics);
  }

  if (Object.prototype.hasOwnProperty.call(incomingDoc, 'sentinelReviews') || (delSr && delSr.size)) {
    const mergedSr = Object.assign({}, (prev.sentinelReviews && typeof prev.sentinelReviews === 'object') ? prev.sentinelReviews : {});
    if (delSr) delSr.forEach(k => delete mergedSr[k]);
    if (incomingDoc.sentinelReviews && typeof incomingDoc.sentinelReviews === 'object') {
      Object.assign(mergedSr, incomingDoc.sentinelReviews);
    }
    incomingDoc.sentinelReviews = mergedSr;
  } else if (prev.sentinelReviews && typeof prev.sentinelReviews === 'object') {
    incomingDoc.sentinelReviews = prev.sentinelReviews;
  }

  if (Object.prototype.hasOwnProperty.call(incomingDoc, 'partyHygiene') || (delPh && delPh.size)) {
    const pRules = (prev.partyHygiene && prev.partyHygiene.rules && typeof prev.partyHygiene.rules === 'object') ? prev.partyHygiene.rules : {};
    const iRules = (incomingDoc.partyHygiene && incomingDoc.partyHygiene.rules && typeof incomingDoc.partyHygiene.rules === 'object') ? incomingDoc.partyHygiene.rules : {};
    const mergedRules = Object.assign({}, pRules);
    if (delPh) delPh.forEach(k => delete mergedRules[k]);
    Object.assign(mergedRules, iRules);
    incomingDoc.partyHygiene = { rules: mergedRules };
  } else if (prev.partyHygiene && typeof prev.partyHygiene === 'object') {
    incomingDoc.partyHygiene = prev.partyHygiene;
  }
}

// Whether a company-scoped seat sees one customRecords entry, and one kiosk punch. scopeStoreDocForSession filters
// with these, and row sync asks them about an entry that is no longer in a seat's document (was it ever the seat's
// to see?) with only the entry's ROW_VIS_FIELDS in hand (row_sync.js). So they may read nothing of the entry beyond
// those fields: a rule that needs another field needs it added there too (build/verify_row_sync_edge.mjs checks).
export function scopedSeatSeesCrRow(session, tableKey, r) {
  if (!r || typeof r !== 'object') return false;
  const canonTable = CR_KEY_TO_TABLE[tableKey] || tableKey;
  if (canonTable === 'staff_members' && !canSessionAccessHrIds(session, 'read')) return false;
  if (GLOBAL_RATE_TABLES.has(canonTable)) return true;
  if (UNIVERSAL_UNIQUE_TABLES.has(canonTable)) return canAccessUniversalGeoRow(session, canonTable, r);
  const co = String(r.company || '').trim();
  return Boolean(co && canAccessCompany(session, co));
}

export function scopedSeatSeesKioskPunch(session, p) {
  if (!p || typeof p !== 'object') return false;
  const co = String(p.company || '').trim();
  return Boolean(co && canAccessCompany(session, co));
}

function scopeStoreDocForSession(docObj, session) {
  if (!docObj || typeof docObj !== 'object') return docObj;
  const isBuildTicket = Boolean(session && session.build_ticket);
  if (session && isOwnerOrFullGroupSession(session)) {
    if (isBuildTicket && !Array.isArray(docObj.users) && !(docObj.staffBiometrics && typeof docObj.staffBiometrics === 'object')) return docObj;
    const ownerCopy = Object.assign({}, docObj);
    if (!isBuildTicket) delete ownerCopy._retiredSysTopupIds;
    if (Array.isArray(docObj.users)) {
      ownerCopy.users = docObj.users.map(redactFaceSamplesFromUserObj);
    }
    if (docObj.staffBiometrics && typeof docObj.staffBiometrics === 'object') {
      ownerCopy.staffBiometrics = normalizeStaffBiometricsMap(docObj.staffBiometrics);
    }
    if (!isBuildTicket && !isStrictOwnerSession(session)) {
      const lensOwn = getSessionSeatLens(session);
      const hasFullDomLens = Boolean(lensOwn && lensOwn.books && lensOwn.expenses && lensOwn.tax && lensOwn.partnerSplits);
      if (!hasFullDomLens) {
        const canDomP = Boolean(lensOwn && lensOwn.books && lensOwn.partnerSplits);
        const canDomB = Boolean(lensOwn && lensOwn.books);
        const canDomE = Boolean(lensOwn && lensOwn.expenses);
        const canDomT = Boolean(lensOwn && lensOwn.tax);
        ownerCopy._scopedForSession = true;
        if (ownerCopy.industryCustomRows && typeof ownerCopy.industryCustomRows === 'object') {
          const scopedIcr = {};
          for (const [bk, arr] of Object.entries(ownerCopy.industryCustomRows)) {
            if (!Array.isArray(arr)) continue;
            const bktLow = String(bk || '').trim().toLowerCase();
            if (!canDomP && PARTNER_DOM_BKTS_EDGE.has(bktLow)) continue;
            if (!canDomB && BOOKS_DOM_BKTS_EDGE.has(bktLow)) continue;
            const isTrdRes = TRD_RES_DOM_BKTS_EDGE.has(bktLow);
            const isTrdImp = TRD_IMPORT_LANDED_BKTS_EDGE.has(bktLow);
            scopedIcr[bk] = arr.map(r => (isTrdRes ? redactTrdReservationRowForBooksLens(r, canDomB) : (isTrdImp ? redactTrdImportLandedForLensEdge(r, canDomE, canDomT) : r)));
          }
          ownerCopy.industryCustomRows = scopedIcr;
        }
        if (ownerCopy.industryRowEdits && typeof ownerCopy.industryRowEdits === 'object') {
          const scopedIre = {};
          for (const [ek, ev] of Object.entries(ownerCopy.industryRowEdits)) {
            if (!ev || typeof ev !== 'object') continue;
            const edTbl = String(ev.domainTblKey || '').trim().toLowerCase();
            if (!canDomP && (PARTNER_DOM_BKTS_EDGE.has(edTbl) || PARTNER_EDIT_KEY_RE_EDGE.test(String(ek)))) continue;
            if (!canDomB && (BOOKS_DOM_BKTS_EDGE.has(edTbl) || BOOKS_EDIT_KEY_RE_EDGE.test(String(ek)))) continue;
            const isTrdResEd = TRD_RES_DOM_BKTS_EDGE.has(edTbl) || TRD_RES_EDIT_KEY_RE_EDGE.test(String(ek));
            const isTrdImpEd = TRD_IMPORT_LANDED_BKTS_EDGE.has(edTbl) || TRD_IMPORT_LANDED_EDIT_RE_EDGE.test(String(ek));
            scopedIre[ek] = isTrdResEd ? redactTrdReservationRowForBooksLens(ev, canDomB) : (isTrdImpEd ? redactTrdImportLandedForLensEdge(ev, canDomE, canDomT) : ev);
          }
          ownerCopy.industryRowEdits = scopedIre;
        }
      }
    }
    return ownerCopy;
  }
  const sessEmail = session ? String(session.email || '').trim().toLowerCase() : '';
  const canManage = Boolean(session && canManageUsersSeat(session));
  const copyDoc = Object.assign({}, docObj, { _scopedForSession: true });
  if (!isBuildTicket) delete copyDoc._retiredSysTopupIds;

  if (Array.isArray(docObj.users)) {
    copyDoc.users = docObj.users.map(u => {
      if (!u || typeof u !== 'object') return u;
      const em = String(u.email || '').trim().toLowerCase();
      const isSelf = Boolean(sessEmail && em === sessEmail);
      if (isSelf) {
        return redactFaceSamplesFromUserObj(u);
      }
      if (canManage) {
        const uCos = parseAllowedCompanies(u.companies);
        const uOwner = String(u.role || '').toLowerCase().includes('owner') || u.id === 'u1' || u.id === 'u2';
        if (!uOwner && uCos.length && !uCos.includes('*') && uCos.every(c => canAccessCompany(session, c))) {
          const uSup = redactFaceSamplesFromUserObj(u);
          delete uSup.pin_code;
          uSup.pin_redacted = true;
          return uSup;
        }
      }
      const uCopy = redactFaceSamplesFromUserObj(u);
      delete uCopy.pin_code;
      uCopy.pin_redacted = true;
      delete uCopy.face_thumbs;
      uCopy.custom_perms = null;
      return uCopy;
    });
  }

  if (Array.isArray(docObj.sessions)) {
    copyDoc.sessions = docObj.sessions.filter(s => {
      if (!s || typeof s !== 'object') return false;
      const sEm = String(s.email || '').trim().toLowerCase();
      if (sessEmail && sEm === sessEmail) return true;
      if (canManage) {
        const sCos = parseAllowedCompanies(s.companies);
        return sCos.length > 0 && !sCos.includes('*') && sCos.some(c => canAccessCompany(session, c));
      }
      return false;
    });
  }

  if (Array.isArray(docObj.stepUpAudits)) {
    const sessUid = session ? String(session.sub || session.user_id || session.id || '').trim() : '';
    copyDoc.stepUpAudits = docObj.stepUpAudits.filter(a => {
      if (!a || typeof a !== 'object') return false;
      const aEm = String(a.email || '').trim().toLowerCase();
      const aUid = String(a.user_id || '').trim();
      if ((sessEmail && aEm === sessEmail) || (sessUid && aUid === sessUid)) return true;
      if (canManage) {
        const aCo = String(a.company || '').trim();
        return Boolean(aCo && (canAccessCompany(session, aCo) || canAccessSentinelScope(session, aCo)));
      }
      return false;
    });
  }

  if (docObj.customRecords && typeof docObj.customRecords === 'object') {
    const scopedCr = {};
    for (const [k, list] of Object.entries(docObj.customRecords)) {
      if (!Array.isArray(list)) continue;
      scopedCr[k] = list.filter(r => scopedSeatSeesCrRow(session, k, r));
    }
    copyDoc.customRecords = scopedCr;
  }

  if (docObj.industryCustomRows && typeof docObj.industryCustomRows === 'object') {
    const lensSc = getSessionSeatLens(session);
    const canPartnersSc = Boolean(lensSc && lensSc.books && lensSc.partnerSplits);
    const canBooksSc = Boolean(lensSc && lensSc.books);
    const canExpSc = Boolean(lensSc && lensSc.expenses);
    const canTaxSc = Boolean(lensSc && lensSc.tax);
    const scopedIcr = {};
    for (const [bk, arr] of Object.entries(docObj.industryCustomRows)) {
      if (!Array.isArray(arr)) continue;
      const bktLowSc = String(bk || '').trim().toLowerCase();
      if (!canPartnersSc && PARTNER_DOM_BKTS_EDGE.has(bktLowSc)) continue;
      if (!canBooksSc && BOOKS_DOM_BKTS_EDGE.has(bktLowSc)) continue;
      const isTrdResSc = TRD_RES_DOM_BKTS_EDGE.has(bktLowSc);
      const isTrdImpSc = TRD_IMPORT_LANDED_BKTS_EDGE.has(bktLowSc);
      scopedIcr[bk] = arr.filter(r => {
        if (!r || typeof r !== 'object') return false;
        const co = String(r.company || r.fromCo || r.resort || r.entity || '').trim();
        if (!co || !canAccessCompany(session, co)) return false;
        const indD = inferDomainIndustry(r, bk);
        if (indD && !canAccessGeoIndustrySession(session, indD)) return false;
        return true;
      }).map(r => (isTrdResSc ? redactTrdReservationRowForBooksLens(r, canBooksSc) : (isTrdImpSc ? redactTrdImportLandedForLensEdge(r, canExpSc, canTaxSc) : r)));
    }
    copyDoc.industryCustomRows = scopedIcr;
  }

  if (docObj.industryRowEdits && typeof docObj.industryRowEdits === 'object') {
    const lensScE = getSessionSeatLens(session);
    const canPartnersScE = Boolean(lensScE && lensScE.books && lensScE.partnerSplits);
    const canBooksScE = Boolean(lensScE && lensScE.books);
    const canExpScE = Boolean(lensScE && lensScE.expenses);
    const canTaxScE = Boolean(lensScE && lensScE.tax);
    const scopedIre = {};
    for (const [ek, ev] of Object.entries(docObj.industryRowEdits)) {
      if (!ev || typeof ev !== 'object') continue;
      const co = String(ev.company || ev.fromCo || ev.resort || ev.entity || '').trim();
      if (!co || !canAccessCompany(session, co)) continue;
      const indD = inferDomainIndustry(ev, ek);
      if (indD && !canAccessGeoIndustrySession(session, indD)) continue;
      const edTbl = String(ev.domainTblKey || '').trim().toLowerCase();
      if (!canPartnersScE && (PARTNER_DOM_BKTS_EDGE.has(edTbl) || PARTNER_EDIT_KEY_RE_EDGE.test(String(ek)))) continue;
      if (!canBooksScE && (BOOKS_DOM_BKTS_EDGE.has(edTbl) || BOOKS_EDIT_KEY_RE_EDGE.test(String(ek)))) continue;
      const isTrdResEdSc = TRD_RES_DOM_BKTS_EDGE.has(edTbl) || TRD_RES_EDIT_KEY_RE_EDGE.test(String(ek));
      const isTrdImpEdSc = TRD_IMPORT_LANDED_BKTS_EDGE.has(edTbl) || TRD_IMPORT_LANDED_EDIT_RE_EDGE.test(String(ek));
      scopedIre[ek] = isTrdResEdSc ? redactTrdReservationRowForBooksLens(ev, canBooksScE) : (isTrdImpEdSc ? redactTrdImportLandedForLensEdge(ev, canExpScE, canTaxScE) : ev);
    }
    copyDoc.industryRowEdits = scopedIre;
  }

  if (Array.isArray(docObj.kioskPunches)) {
    copyDoc.kioskPunches = docObj.kioskPunches.filter(p => scopedSeatSeesKioskPunch(session, p));
  }

  if (docObj.sentinelReviews && typeof docObj.sentinelReviews === 'object') {
    const scopedSr = {};
    for (const [rk, rv] of Object.entries(docObj.sentinelReviews)) {
      if (!rv || typeof rv !== 'object') continue;
      const co = String(rv.company || '').trim();
      if (co && canAccessSentinelScope(session, co)) scopedSr[rk] = rv;
    }
    copyDoc.sentinelReviews = scopedSr;
  }

  if (docObj.staffBiometrics && typeof docObj.staffBiometrics === 'object') {
    const normSb = normalizeStaffBiometricsMap(docObj.staffBiometrics);
    const scopedSb = {};
    for (const [sk, bv] of Object.entries(normSb)) {
      if (!bv || typeof bv !== 'object') continue;
      const co = String(bv.company || '').trim();
      if (co && canReadStaffBiometricCompany(session, co)) scopedSb[sk] = bv;
    }
    copyDoc.staffBiometrics = scopedSb;
  }

  if (docObj.alertRules && typeof docObj.alertRules === 'object') {
    copyDoc.alertRules = scopeAlertRulesForSession(docObj.alertRules, session);
  }

  if (docObj.partyHygiene && typeof docObj.partyHygiene === 'object') {
    const rawRules = (docObj.partyHygiene.rules && typeof docObj.partyHygiene.rules === 'object') ? docObj.partyHygiene.rules : {};
    const scopedRules = {};
    for (const [rk, rv] of Object.entries(rawRules)) {
      if (!rv || typeof rv !== 'object') continue;
      const rInd = String(rv.industry || 'Manufacturing').trim();
      if (rInd && canAccessGeoIndustrySession(session, rInd)) scopedRules[rk] = rv;
    }
    copyDoc.partyHygiene = { rules: scopedRules };
  }

  if (docObj.workSchedules && typeof docObj.workSchedules === 'object') {
    copyDoc.workSchedules = scopeWorkSchedulesForSession(docObj.workSchedules, session);
  }

  if (Array.isArray(docObj._purgedOverrideIds)) {
    const canMfg = canAccessCompany(session, 'WTC') || canAccessCompany(session, 'BBConstruction') || canAccessCompany(session, 'Lions Transport');
    copyDoc._purgedOverrideIds = docObj._purgedOverrideIds.filter(raw => {
      const s = String(raw || '').trim();
      if (!LEGACY_PURGED_ENTRY_RE.test(s)) return false;
      const base = s.split('@')[0];
      const rid = base.slice(base.indexOf(':') + 1);
      if (rid.startsWith('dv-hld-')) return canAccessCompany(session, 'Bdeir Holding');
      if (rid.startsWith('dv-ins-')) return canAccessCompany(session, 'Insurance Company');
      if (rid.startsWith('dv-trd-ka-')) return canAccessCompany(session, 'Korri Auto');
      if (rid.startsWith('dv-trd-sh-')) return canAccessCompany(session, 'Shacman');
      if (rid.startsWith('dv-trd-')) return canAccessCompany(session, 'Korri Auto') || canAccessCompany(session, 'Shacman');
      if (rid.startsWith('wbmalf-wtc-') || rid.startsWith('wbrecur-wtc-')) return canAccessCompany(session, 'WTC');
      if (rid.startsWith('wbrecur-bbc-')) return canAccessCompany(session, 'BBConstruction');
      return canMfg;
    });
  }

  return copyDoc;
}

// Documents the kiosk endpoint alone reads and writes (station key hashes, when each tablet was last heard
// from, the date till sales start posting to venue revenue). They are never served or patched through the
// general store route, whatever the seat: the kiosk endpoint has its own Owner-only operations for them.
export function isKioskOwnedDoc(docKey) {
  const k = String(docKey || '');
  return k === 'kiosk_station_keys' || k === 'kiosk_station_auth' || k === 'pos_revenue_posting' || k.startsWith('kiosk_key_seen:');
}

export async function handleAuthMe(env, session, url = null, request = null) {
  const verifiedHdr = (request && session) ? await hasVerifiedHeaderSession(request, env) : false;
  const trustRequired = (!verifiedHdr && !(session && session.build_ticket) && request) ? await isBrowserTrustRequired(request, env) : false;
  const trusted = trustRequired ? await verifyBrowserTrustCookie(request, env) : true;
  if (!session || !env || !env.DB) {
    return jsonResponse({ ok: true, edge: true, authenticated: false, session: null, user: null, browser_trust_required: trustRequired, browser_trusted: trusted });
  }
  // A session opened by an Owner's seat preview is reported as such, and only to an app that asks with
  // `?pv=1` (it knows never to resume one on a fresh start). An app version from before that rule asks
  // without it and is told there is no session to resume, so it shows its sign-in screen.
  let impersonated = false;
  try {
    const sid = String(session.sid || '').trim();
    if (sid) {
      const sRow = await env.DB.prepare('SELECT method FROM auth_sessions WHERE id = ?1 LIMIT 1').bind(sid).first();
      impersonated = isSeatPreviewSessionRow(sRow);
    }
  } catch (_) {
    // The kind of session could not be read: say there is none to resume, never take a preview for an
    // ordinary sign-in.
    return jsonResponse({ ok: true, edge: true, authenticated: false, session: null, user: null, browser_trust_required: trustRequired, browser_trusted: trusted });
  }
  if (impersonated && !(url && url.searchParams && url.searchParams.get('pv') === '1')) {
    return jsonResponse({ ok: true, edge: true, authenticated: false, session: null, user: null, browser_trust_required: trustRequired, browser_trusted: trusted });
  }
  let userOut = null;
  try {
    const uid = String(session.sub || '').trim();
    const em = String(session.email || '').trim().toLowerCase();
    const row = uid
      ? await env.DB.prepare('SELECT * FROM users WHERE id = ?1 LIMIT 1').bind(uid).first()
      : (em ? await env.DB.prepare('SELECT * FROM users WHERE lower(email) = ?1 LIMIT 1').bind(em).first() : null);
    if (!row || String(row.status || '') === 'Suspended') {
      return jsonResponse({ ok: true, edge: true, authenticated: false, session: null, user: null, browser_trust_required: trustRequired, browser_trusted: trusted });
    }
    userOut = hydrateUserRow(row, true, false);
    if (userOut) {
      await attachUserPasskeysMeta(env.DB, [userOut], session);
      await attachUserTotpMeta(env.DB, [userOut], session);
    }
  } catch (_) {}
  // A session minted through an employee device grant reached here only after the router checked that grant
  // on this browser: this browser is trusted for this employee (never generally).
  const employeeDevice = session.edg ? await describeEmployeeSessionGrant(env, session) : null;
  const meOut = { ok: true, edge: true, authenticated: true, impersonated, session, user: userOut, browser_trust_required: trustRequired, browser_trusted: employeeDevice ? true : trusted };
  if (employeeDevice) meOut.employee_device = employeeDevice;
  return jsonResponse(meOut);
}

function pickSyncBase(dbr, pr) {
  if (!dbr || typeof dbr !== 'object') return pr;
  if (!pr || typeof pr !== 'object') return dbr;
  const normBaseTs = v => {
    const s = String(v || '').trim();
    return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
  };
  const pickTs = obj => {
    let best = '';
    for (const tk of ['modified_at', 'updated_at', 'updatedAt', 'price_entered_at', 'salary_entered_at', 'restored_at', 'voided_at']) {
      const cand = String(obj[tk] || '').trim();
      if (cand && (!best || tsCmp(normBaseTs(cand), normBaseTs(best)) > 0)) best = cand;
    }
    return best;
  };
  const dbTs = pickTs(dbr);
  const prTs = pickTs(pr);
  const dbVoid = Boolean(dbr.voided);
  const prVoid = Boolean(pr.voided);
  const baseTsCmpVal = tsCmp(normBaseTs(dbTs), normBaseTs(prTs));
  if (dbVoid !== prVoid) {
    if (dbVoid && (!pr.restored_at || String(dbr.voided_at || '') >= String(pr.restored_at || ''))) return dbr;
    if (prVoid && (!dbr.restored_at || String(dbr.restored_at || '') < String(pr.voided_at || ''))) return pr;
    return baseTsCmpVal >= 0 ? dbr : pr;
  }
  if (dbTs && prTs && baseTsCmpVal !== 0) return baseTsCmpVal > 0 ? dbr : pr;
  if (Boolean(dbTs) !== Boolean(prTs)) return dbTs ? dbr : pr;
  const dbEds = Array.isArray(dbr._pre_void_edits) ? dbr._pre_void_edits : [];
  const prEds = Array.isArray(pr._pre_void_edits) ? pr._pre_void_edits : [];
  const dbEd = dbEds.length;
  const prEd = prEds.length;
  if (dbEd !== prEd) return dbEd > prEd ? dbr : pr;
  if (baseTsCmpVal === 0 && dbEd > 0) {
    const dbLast = String((dbEds[dbEd - 1] && dbEds[dbEd - 1].at) || '');
    const prLast = String((prEds[prEd - 1] && prEds[prEd - 1].at) || '');
    if (dbLast && prLast) {
      const edCmp = tsCmp(normBaseTs(dbLast), normBaseTs(prLast));
      if (edCmp !== 0) return edCmp > 0 ? dbr : pr;
    }
  }
  if (!dbTs && !prTs && dbr.rev !== pr.rev) {
    return Number(dbr.rev || 1) >= Number(pr.rev || 1) ? dbr : pr;
  }
  return baseTsCmpVal >= 0 ? dbr : pr;
}

function isStaleDbVoidPayload(d1r, kvPr, sanIr) {
  return Boolean(
    d1r && d1r.voided
    && sanIr && !sanIr.voided
    && (!kvPr || !kvPr.voided)
    && !String(sanIr.restored_at || sanIr.restoredAt || '').trim()
    && !sanIr._reopenedExplicitly
    && Number(sanIr.rev || 1) <= Number(d1r.rev || 1)
    && (!kvPr || !hasNonVoidFieldChange(kvPr, sanIr))
  );
}

async function enforceSyncRoleWriteLocks(db, incomingDoc, prevDoc, session, auditOut = null) {
  if (!incomingDoc || typeof incomingDoc !== 'object' || !session) return;
  if (canTouchBookScope(session)) {
    const _cleanNullBookScopeMap = (bucketMap) => {
      if (!bucketMap || typeof bucketMap !== 'object') return;
      for (const rows of Object.values(bucketMap)) {
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;
          for (const bk of BOOK_SCOPE_LOCKED_KEYS) {
            if (Object.prototype.hasOwnProperty.call(row, bk) && row[bk] === null) delete row[bk];
          }
        }
      }
    };
    _cleanNullBookScopeMap(incomingDoc.customRecords);
    _cleanNullBookScopeMap(incomingDoc.industryCustomRows);
    if (incomingDoc.industryRowEdits && typeof incomingDoc.industryRowEdits === 'object') {
      for (const ed of Object.values(incomingDoc.industryRowEdits)) {
        if (!ed || typeof ed !== 'object') continue;
        for (const bk of BOOK_SCOPE_LOCKED_KEYS) {
          if (Object.prototype.hasOwnProperty.call(ed, bk) && ed[bk] === null) delete ed[bk];
        }
      }
    }
  }
  if (incomingDoc.industryCustomRows && typeof incomingDoc.industryCustomRows === 'object') {
    const prevIcrPre = (prevDoc && typeof prevDoc === 'object' && prevDoc.industryCustomRows && typeof prevDoc.industryCustomRows === 'object') ? prevDoc.industryCustomRows : {};
    for (const cmBk of Object.keys(incomingDoc.industryCustomRows)) {
      if (!CATALOG_MEDIA_DOM_BKTS_EDGE.has(String(cmBk || '').trim().toLowerCase())) continue;
      const cmArr = incomingDoc.industryCustomRows[cmBk];
      if (!Array.isArray(cmArr)) continue;
      const prevCmSrc = Array.isArray(prevIcrPre[cmBk]) ? prevIcrPre[cmBk] : (Array.isArray(prevIcrPre.catalog_media) ? prevIcrPre.catalog_media : []);
      const prevCmMap = new Map(
        prevCmSrc.filter(x => x && (x.id || x.code)).map(x => [String(x.id || x.code).trim(), x])
      );
      const sanCm = [];
      for (const cmR of cmArr) {
        if (!cmR || typeof cmR !== 'object') continue;
        if (validateCatalogMediaRowEdge(cmR).ok) {
          sanCm.push(cmR);
        } else {
          const cmId = String(cmR.id || cmR.code || '').trim();
          if (cmId && prevCmMap.has(cmId)) sanCm.push(prevCmMap.get(cmId));
        }
      }
      incomingDoc.industryCustomRows[cmBk] = sanCm;
    }
  }
  if (incomingDoc.industryRowEdits && typeof incomingDoc.industryRowEdits === 'object') {
    const prevIrePre = (prevDoc && typeof prevDoc === 'object' && prevDoc.industryRowEdits && typeof prevDoc.industryRowEdits === 'object') ? prevDoc.industryRowEdits : {};
    for (const cmEk of Object.keys(incomingDoc.industryRowEdits)) {
      const cmEv = incomingDoc.industryRowEdits[cmEk];
      if (!cmEv || typeof cmEv !== 'object') continue;
      const edTblPre = String(cmEv.domainTblKey || '').trim().toLowerCase();
      if (!CATALOG_MEDIA_DOM_BKTS_EDGE.has(edTblPre) && !CATALOG_MEDIA_EDIT_KEY_RE_EDGE.test(String(cmEk))) continue;
      if (!validateCatalogMediaRowEdge(cmEv, { requireTarget: false }).ok) {
        if (Object.prototype.hasOwnProperty.call(prevIrePre, cmEk)) incomingDoc.industryRowEdits[cmEk] = prevIrePre[cmEk];
        else delete incomingDoc.industryRowEdits[cmEk];
      }
    }
  }
  const perms = getSessionWritePerms(session);
  const canManageTrdRes = canManageTrdReservationsSession(session);
  const canManageCatMedia = canManageCatalogMediaSession(session);
  const canManageTrdPacking = canManageTrdPackingScanSession(session);
  const canManageTrdLc = canManageTrdLandedAllocSession(session);
  const canManageTrdPrice = canEditTrdShowroomPriceSession(session);
  const syncLens = getSessionSeatLens(session);
  const canSyncExp = Boolean(syncLens && syncLens.expenses);
  const canSyncTax = Boolean(syncLens && syncLens.tax);
  const isFullSyncWriteSeat = canTouchBookScope(session)
    && (perms.roleKey === 'Full Access (Owner)' || perms.roleKey === 'Supervisor + Entry')
    && perms.modifyData && perms.modifyText && perms.canEnterAny && perms.voidData && perms.canWriteGeoConfig;
  if (isFullSyncWriteSeat) return;
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const isReadOnly = !perms.modifyText && !perms.modifyData;
  const hspInvLookLock = makeHspInvGuardLookupEdge(db, prev);
  const canSetHspOpening = canSetHspInvOpeningSession(session);  // else a plain Supervisor (canManageTrdRes) is guarded on opening stock only
  const hspInvClosedLock = new Set();  // counts a plain Supervisor's earlier row in this save already closed

  if (isSyncMapEdge(incomingDoc.customRecords)) {
    const prevCr = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
    for (const k of new Set([...Object.keys(prevCr), ...Object.keys(incomingDoc.customRecords)])) {
      if (!Object.prototype.hasOwnProperty.call(incomingDoc.customRecords, k)) {
        if (Array.isArray(prevCr[k])) incomingDoc.customRecords[k] = prevCr[k];
        continue;
      }
      const canonTable = CR_KEY_TO_TABLE[k] || k;
      if (canonTable === 'staff_members' && !canSessionAccessHrIds(session, 'read')) {
        incomingDoc.customRecords[k] = Array.isArray(prevCr[k]) ? prevCr[k] : [];
        continue;
      }
      const pList = Array.isArray(prevCr[k]) ? prevCr[k] : [];
      const iList = Array.isArray(incomingDoc.customRecords[k]) ? incomingDoc.customRecords[k] : [];
      const pMap = new Map();
      for (const pr of pList) {
        if (pr && pr.id) pMap.set(String(pr.id).trim(), pr);
      }
      const d1Map = new Map();
      if (db && ALLOWED_TABLES.has(canonTable) && canonTable !== 'users') {
        const probeIds = [];
        for (const ir of iList) {
          if (!ir || typeof ir !== 'object' || !ir.id) continue;
          const rid = String(ir.id).trim();
          if (rid) probeIds.push(rid);
        }
        if (probeIds.length) {
          for (let i = 0; i < probeIds.length; i += 80) {
            const slice = probeIds.slice(i, i + 80);
            const ph = slice.map((_, idx) => `?${idx + 1}`).join(',');
            const exRes = await db.prepare(`SELECT * FROM ${canonTable} WHERE id IN (${ph})`).bind(...slice).all();
            for (const xr of (exRes.results || [])) {
              d1Map.set(String(xr.id).trim(), hydrateRowJson(xr));
            }
          }
        }
      }
      const outList = [];
      const keptIds = new Set();
      for (const ir of iList) {
        if (!ir || typeof ir !== 'object' || !ir.id) continue;
        const rid = String(ir.id).trim();
        const d1r = d1Map.get(rid) || null;
        const kvPr = pMap.get(rid) || null;
        const pr = pickSyncBase(d1r, kvPr) || null;
        if (!pr) {
          if (!canCreateTableRecord(perms, canonTable)) continue;
          let cleanedNew = Object.assign({}, ir);
          sanitizeIncomingTwinKeys(cleanedNew, null, session, perms);
          preserveBookScopeForUntaxedSeat(cleanedNew, null, session);
          if (!validateRecordGpsCoords(cleanedNew)) {
            stripGpsFields(cleanedNew);
            stripRegionZoneFields(cleanedNew);
          } else {
            if (!perms.canWriteGeoConfig && canonTable !== 'sites') stripGpsFields(cleanedNew);
            if (!perms.canWriteGeoConfig && canonTable !== 'regions') stripRegionZoneFields(cleanedNew);
            if (canonTable === 'sites') cleanedNew = normalizeIncomingSiteCoordAliases(cleanedNew);
          }
          if (!perms.voidData && Boolean(cleanedNew.voided)) {
            stripVoidFields(cleanedNew);
          }
          outList.push(cleanedNew);
          keptIds.add(rid);
          continue;
        }
        const wasVoid = Boolean(pr.voided);
        const nowVoid = Boolean(ir.voided);
        const voidNoteChanged = wasVoid && nowVoid && hasVoidReasonChange(pr, ir);
        let sanIr = Object.assign({}, ir);
        sanitizeIncomingTwinKeys(sanIr, pr, session, perms);
        preserveBookScopeForUntaxedSeat(sanIr, pr, session);
        if (!validateRecordGpsCoords(sanIr)) {
          restoreGpsFieldsFromBase(sanIr, pr);
          restoreRegionZoneFieldsFromBase(sanIr, pr);
        } else if (canonTable === 'sites') {
          sanIr = normalizeIncomingSiteCoordAliases(sanIr);
        }
        if (!perms.voidData && (nowVoid !== wasVoid || voidNoteChanged)) {
          if (isReadOnly) {
            outList.push(pr);
            keptIds.add(rid);
            continue;
          }
          restoreVoidFieldsFromBase(sanIr, pr);
        }
        if (
          wasVoid
          && !Boolean(sanIr.voided)
          && (!session || !session.build_ticket)
          && (
            /^(system-topup|sharepoint top-up)/i.test(String(pr.voided_by || '').trim())
            || isStaleDbVoidPayload(d1r, kvPr, sanIr)
          )
        ) {
          if (pMap.has(rid)) outList.push(pMap.get(rid));
          keptIds.add(rid);
          continue;
        }
        const isSparsePureVoid = Boolean(
          (wasVoid !== Boolean(sanIr.voided) || voidNoteChanged)
          && !hasExplicitGpsKeyInPayload(sanIr)
          && !hasExplicitRegionZoneKeyInPayload(sanIr)
          && !hasSiteSurfaceMutation(canonTable, pr, sanIr)
          && !hasNonVoidFieldChange(pr, sanIr)
        );
        let mergedIr = isSparsePureVoid
          ? restoreSiteSurfaceFromBase(restoreRegionZoneFieldsFromBase(restoreGpsFieldsFromBase(Object.assign({}, pr, sanIr), pr), pr), pr)
          : sanIr;
        if (isSparsePureVoid && voidNoteChanged) {
          applyExplicitVoidReason(mergedIr, sanIr);
        }
        if (isSparsePureVoid && !mergedIr.voided) {
          stripVoidFields(mergedIr);
        }
        const missingPinFill = isInitialMissingSitePinFill(canonTable, pr, mergedIr, perms);
        if (isReadOnly) {
          if (missingPinFill) {
            outList.push(applyInitialMissingSitePinFill(pr, mergedIr, session && session.email));
            keptIds.add(rid);
            continue;
          }
          const allowVoidOnly = Boolean(
            perms.voidData
            && (perms.roleKey === 'Supervisor' || canCreateTableRecord(perms, canonTable))
            && (wasVoid !== Boolean(mergedIr.voided) || (wasVoid && Boolean(mergedIr.voided) && hasVoidReasonChange(pr, mergedIr)))
            && !hasGpsFieldMutation(pr, mergedIr)
            && !hasRegionZoneMutation(pr, mergedIr)
            && !hasSiteSurfaceMutation(canonTable, pr, mergedIr)
            && !hasNonVoidFieldChange(pr, mergedIr)
          );
          if (allowVoidOnly) {
            const nextRowRo = Object.assign({}, pr, {
              voided: Boolean(mergedIr.voided),
              modified_at: mergedIr.modified_at || pr.modified_at || '',
              rev: mergedIr.rev || pr.rev
            });
            if (nextRowRo.voided) {
              if (!wasVoid) delete nextRowRo._reopenedExplicitly;
              nextRowRo.voided_by = wasVoid ? (pr.voided_by || mergedIr.voided_by || '') : (mergedIr.voided_by || mergedIr.voidedBy || pr.voided_by || '');
              if (wasVoid && pr.voided_by_email) nextRowRo.voided_by_email = pr.voided_by_email;
              nextRowRo.voided_at = wasVoid ? (pr.voided_at || mergedIr.voided_at || '') : (mergedIr.voided_at || mergedIr.voidedAt || pr.voided_at || '');
              if (!wasVoid || voidNoteChanged) applyExplicitVoidReason(nextRowRo, mergedIr);
            } else {
              const wasWbMatch = Boolean(
                pr.twin_of
                || pr.twin_difference
                || /^(workbook match|workbook reconciliation)/i.test(String(pr.voided_by || '').trim())
              );
              stripVoidFields(nextRowRo);
              if (mergedIr.restored_at) nextRowRo.restored_at = mergedIr.restored_at;
              if (wasWbMatch) {
                nextRowRo._reopenedExplicitly = true;
                nextRowRo.rev = Math.max(Number(pr.rev || 1) + 1, Number(mergedIr.rev || 1));
              } else if (!session || !session.build_ticket) {
                if (pr._reopenedExplicitly !== undefined) nextRowRo._reopenedExplicitly = pr._reopenedExplicitly;
                else delete nextRowRo._reopenedExplicitly;
              }
            }
            outList.push(nextRowRo);
            keptIds.add(rid);
          } else if (pMap.has(rid)) {
            if (Array.isArray(auditOut) && (canonTable === 'sites' || canonTable === 'regions') && (hasGpsFieldMutation(pr, mergedIr) || hasRegionZoneMutation(pr, mergedIr))) {
              const nc = extractEffectivePinCoords(mergedIr);
              auditOut.push({
                outcome: 'blocked_403',
                action: 'blocked_403',
                source: 'sync',
                industry: String(mergedIr._industry || pr._industry || 'manufacturing'),
                company: String(mergedIr.company || pr.company || ''),
                target_type: canonTable === 'regions' ? 'region' : 'site',
                target_id: rid,
                target_label: String(mergedIr.name || pr.name || canonTable),
                next_lat: nc ? nc.lat : null,
                next_lng: nc ? nc.lng : null,
                detail: { table: canonTable, error: 'Unauthorized read-only GPS/zone mutation reverted on sync' }
              });
            }
            outList.push(pMap.get(rid));
            keptIds.add(rid);
          }
          continue;
        }
        if (missingPinFill) {
          outList.push(applyInitialMissingSitePinFill(pr, mergedIr, session && session.email));
          keptIds.add(rid);
          continue;
        }
        const canEditTblSync = canEditExistingTableRecord(perms, canonTable);
        const allowVoidSync = Boolean(
          perms.voidData
          && (perms.roleKey === 'Supervisor' || canCreateTableRecord(perms, canonTable))
          && (wasVoid !== Boolean(mergedIr.voided) || (wasVoid && Boolean(mergedIr.voided) && hasVoidReasonChange(pr, mergedIr)))
          && !hasGpsFieldMutation(pr, mergedIr)
          && !hasRegionZoneMutation(pr, mergedIr)
          && !hasNonVoidFieldChange(pr, mergedIr)
        );
        if (!canEditTblSync && !allowVoidSync) {
          if (pMap.has(rid)) outList.push(pMap.get(rid));
          keptIds.add(rid);
          continue;
        }
        const allowUnpinnedPinAdd = !perms.canWriteGeoConfig && isInitialUnpinnedSitePinAddition(canonTable, pr, mergedIr, perms);
        if (!perms.canWriteGeoConfig) {
          if (allowUnpinnedPinAdd) {
            applyCanonSiteLatLngAliases(mergedIr);
            mergedIr._pinCleared = false;
            delete mergedIr.pin_cleared;
            delete mergedIr.pinCleared;
          } else if (hasGpsFieldMutation(pr, mergedIr)) {
            if (Array.isArray(auditOut)) {
              const nc = extractEffectivePinCoords(mergedIr);
              auditOut.push({
                outcome: 'blocked_403',
                action: 'blocked_403',
                source: 'sync',
                industry: String(mergedIr._industry || pr._industry || 'manufacturing'),
                company: String(mergedIr.company || pr.company || ''),
                target_type: canonTable === 'regions' ? 'region' : 'site',
                target_id: rid,
                target_label: String(mergedIr.name || pr.name || canonTable),
                next_lat: nc ? nc.lat : null,
                next_lng: nc ? nc.lng : null,
                detail: { table: canonTable, error: 'Unauthorized GPS mutation reverted on sync' }
              });
            }
            restoreGpsFieldsFromBase(mergedIr, pr);
          }
          if (hasRegionZoneMutation(pr, mergedIr)) {
            if (Array.isArray(auditOut)) {
              auditOut.push({
                outcome: 'blocked_403',
                action: 'blocked_403',
                source: 'sync',
                industry: String(mergedIr._industry || pr._industry || 'manufacturing'),
                company: String(mergedIr.company || pr.company || ''),
                target_type: 'region',
                target_id: rid,
                target_label: String(mergedIr.name || pr.name || canonTable),
                detail: { table: canonTable, error: 'Unauthorized region zone mutation reverted on sync' }
              });
            }
            restoreRegionZoneFieldsFromBase(mergedIr, pr);
          }
          if (hasSiteSurfaceMutation(canonTable, pr, mergedIr)) {
            if (Array.isArray(auditOut)) {
              auditOut.push({
                outcome: 'blocked_403',
                action: 'blocked_403',
                source: 'sync',
                industry: String(mergedIr._industry || pr._industry || 'manufacturing'),
                company: String(mergedIr.company || pr.company || ''),
                target_type: 'site',
                target_id: rid,
                target_label: String(mergedIr.name || pr.name || canonTable),
                detail: { table: canonTable, error: 'Unauthorized road surface mutation reverted on sync' }
              });
            }
            restoreSiteSurfaceFromBase(mergedIr, pr);
          }
        }
        if (perms.modifyText && !perms.modifyData && !allowVoidSync && !canCompletePendingForWordsOnly(perms, canonTable, pr)) {
          if (allowUnpinnedPinAdd) {
            const pinLat = mergedIr.latitude;
            const pinLng = mergedIr.longitude;
            enforceStrictNumericLockFromOrig(pr, mergedIr);
            if (pinLat !== undefined) mergedIr.latitude = pinLat;
            if (pinLng !== undefined) mergedIr.longitude = pinLng;
            mergedIr = normalizeIncomingSiteCoordAliases(mergedIr);
          } else {
            enforceStrictNumericLockFromOrig(pr, mergedIr);
          }
        }
        outList.push(mergedIr);
        keptIds.add(rid);
      }
      if (!isFullSyncWriteSeat) {
        for (const pr of pList) {
          const rid = pr && pr.id ? String(pr.id).trim() : '';
          if (rid && !keptIds.has(rid)) outList.push(pr);
        }
      }
      incomingDoc.customRecords[k] = outList;
    }
  } else {
    restoreSyncMapEdge(incomingDoc, prev, 'customRecords');
  }

  if (isSyncMapEdge(incomingDoc.industryCustomRows)) {
    const prevIcr = (prev.industryCustomRows && typeof prev.industryCustomRows === 'object') ? prev.industryCustomRows : {};
    const incIcr = incomingDoc.industryCustomRows;
    const safeIcr = {};
    for (const bk of new Set([...Object.keys(prevIcr), ...Object.keys(incIcr)])) {
      const pList = Array.isArray(prevIcr[bk]) ? prevIcr[bk] : [];
      const bkLow = String(bk || '').trim().toLowerCase();
      if (TRD_RES_DOM_BKTS_EDGE.has(bkLow) && !canManageTrdRes) {
        safeIcr[bk] = pList;
        continue;
      }
      if (CATALOG_MEDIA_DOM_BKTS_EDGE.has(bkLow) && !canManageCatMedia) {
        safeIcr[bk] = pList;
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(incIcr, bk)) {
        if (pList.length) safeIcr[bk] = pList;
        continue;
      }
      const isTrdResLockSync = TRD_RES_DOM_BKTS_EDGE.has(bkLow);
      const allowTrdResSuper = (isTrdResLockSync && canManageTrdRes) || (CATALOG_MEDIA_DOM_BKTS_EDGE.has(bkLow) && canManageCatMedia);
      const canSyncResBooks = isTrdResLockSync && canManageTrdRes ? Boolean((getSessionSeatLens(session) || {}).books) : false;
      const iList = Array.isArray(incIcr[bk]) ? incIcr[bk] : [];
      const pMap = new Map(pList.filter(x => x && (x.id || x.code)).map(x => [String(x.id || x.code).trim(), x]));
      const d1IcrMap = new Map();
      if (db && (isReadOnly || !perms.modifyData || !perms.canWriteGeoConfig || !perms.voidData || !canTouchBookScope(session) || !canManageTrdPrice || !canManageTrdLc || !canManageTrdPacking || !canManageTrdRes || !canManageCatMedia)) {
        const icrProbeIds = [];
        for (const ir of iList) {
          if (!ir || typeof ir !== 'object') continue;
          const rid = String(ir.id || ir.code || '').trim();
          if (rid) icrProbeIds.push(rid);
        }
        for (let i = 0; i < icrProbeIds.length; i += 80) {
          const slice = icrProbeIds.slice(i, i + 80);
          const ph = slice.map((_, idx) => `?${idx + 2}`).join(',');
          try {
            const exRes = await db.prepare(`SELECT row_id, rev, voided, updated_at, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id IN (${ph})`).bind(bk, ...slice).all();
            for (const xr of (exRes.results || [])) {
              const obj = safeJsonParse(xr.payload_json, {});
              obj.voided = Boolean(Number(xr.voided || 0) || obj.voided);
              if (xr.rev && obj.rev === undefined) obj.rev = Number(xr.rev);
              if (xr.updated_at && !obj.updated_at) obj.updated_at = String(xr.updated_at);
              d1IcrMap.set(String(xr.row_id).trim(), obj);
            }
          } catch (_) {}
        }
      }
      const outB = [];
      const kept = new Set();
      for (const ir of iList) {
        if (!ir || typeof ir !== 'object') continue;
        const rid = String(ir.id || ir.code || '').trim();
        if (!rid) continue;
        const d1r = d1IcrMap.get(rid) || null;
        const kvPr = pMap.get(rid) || null;
        const pr = pickSyncBase(d1r, kvPr) || null;
        if (!canManageTrdPacking && isTrdPackingScanMutationEdge(bk, ir, pr)) {
          if (pr) {
            outB.push(pr);
            kept.add(rid);
          }
          continue;
        }
        if (!canSetHspOpening && await isHspInvGuardedRowMutationEdge(bk, ir, pr, hspInvLookLock, canManageTrdRes)) {
          if (pr) {
            outB.push(pr);
            kept.add(rid);
          }
          continue;
        }
        const isTrdImpSync = TRD_IMPORT_LANDED_BKTS_EDGE.has(bkLow);
        if (!canManageTrdLc && isTrdLandedAllocMutationEdge(bk, ir, pr)) {
          if (pr) {
            outB.push(pr);
            kept.add(rid);
          }
          continue;
        }
        if (!canManageTrdPrice && (isTrdShowroomPriceMutationEdge(bk, ir, pr) || (Boolean(ir.voided) && isTrdShowroomPriceProtectedRecordEdge(pr || ir, bk)))) {
          if (pr) {
            outB.push(pr);
            kept.add(rid);
          }
          continue;
        }
        if (!pr) {
          if (!perms.canEnterAny && !allowTrdResSuper && !(canManageTrdRes && await isHspInvCountCloseCreateEdge(bk, ir, hspInvLookLock, hspInvClosedLock))) continue;
          let cleanedNew = Object.assign({}, ir);
          sanitizeIncomingTwinKeys(cleanedNew, null, session, perms);
          preserveBookScopeForUntaxedSeat(cleanedNew, null, session);
          if (isTrdResLockSync) preserveTrdResDepositForNoBooks(cleanedNew, null, canSyncResBooks);
          if (isTrdImpSync) preserveTrdImportVatForNoTaxEdge(cleanedNew, null, canSyncExp, canSyncTax);
          if (!perms.canWriteGeoConfig || !validateRecordGpsCoords(cleanedNew)) stripGpsFields(cleanedNew);
          else cleanedNew = normalizeIncomingSiteCoordAliases(cleanedNew);
          if (!perms.voidData && !(CATALOG_MEDIA_DOM_BKTS_EDGE.has(bkLow) && canManageCatMedia) && Boolean(cleanedNew.voided)) stripVoidFields(cleanedNew);
          outB.push(cleanedNew);
          kept.add(rid);
          continue;
        }
        const wasVoid = Boolean(pr.voided);
        const nowVoid = Boolean(ir.voided);
        const voidNoteChanged = wasVoid && nowVoid && hasVoidReasonChange(pr, ir);
        let sanIr = Object.assign({}, ir);
        sanitizeIncomingTwinKeys(sanIr, pr, session, perms);
        preserveBookScopeForUntaxedSeat(sanIr, pr, session);
        if (isTrdResLockSync) preserveTrdResDepositForNoBooks(sanIr, pr, canSyncResBooks);
        if (isTrdImpSync) preserveTrdImportVatForNoTaxEdge(sanIr, pr, canSyncExp, canSyncTax);
        if (!validateRecordGpsCoords(sanIr)) restoreGpsFieldsFromBase(sanIr, pr);
        else sanIr = normalizeIncomingSiteCoordAliases(sanIr);
        if (!perms.voidData && !(CATALOG_MEDIA_DOM_BKTS_EDGE.has(bkLow) && canManageCatMedia) && (nowVoid !== wasVoid || voidNoteChanged)) {
          if (isReadOnly) {
            outB.push(pr);
            kept.add(rid);
            continue;
          }
          restoreVoidFieldsFromBase(sanIr, pr);
        }
        if (
          wasVoid
          && !Boolean(sanIr.voided)
          && (!session || !session.build_ticket)
          && (
            /^(system-topup|sharepoint top-up)/i.test(String(pr.voided_by || '').trim())
            || isStaleDbVoidPayload(d1r, kvPr, sanIr)
          )
        ) {
          outB.push(pr);
          kept.add(rid);
          continue;
        }
        const isSparsePureVoid = Boolean((wasVoid !== Boolean(sanIr.voided) || voidNoteChanged) && !hasExplicitGpsKeyInPayload(sanIr) && !hasNonVoidFieldChange(pr, sanIr, bk));
        const mergedIr = isSparsePureVoid ? restoreGpsFieldsFromBase(Object.assign({}, pr, sanIr), pr) : sanIr;
        if (isSparsePureVoid && voidNoteChanged) {
          applyExplicitVoidReason(mergedIr, sanIr);
        }
        if (isSparsePureVoid && !mergedIr.voided) {
          stripVoidFields(mergedIr);
        }
        if (isTrdResLockSync) preserveTrdResDepositForNoBooks(mergedIr, pr, canSyncResBooks);
        if (isReadOnly && !allowTrdResSuper) {
          const allowVoidOnly = Boolean(perms.voidData && (wasVoid !== Boolean(mergedIr.voided) || (wasVoid && Boolean(mergedIr.voided) && hasVoidReasonChange(pr, mergedIr))) && !hasGpsFieldMutation(pr, mergedIr) && !hasNonVoidFieldChange(pr, mergedIr, bk));
          if (allowVoidOnly) {
            const nextRo = Object.assign({}, pr, { voided: Boolean(mergedIr.voided), updated_at: mergedIr.updated_at || pr.updated_at, rev: mergedIr.rev || pr.rev });
            if (nextRo.voided) {
              if (!wasVoid) delete nextRo._reopenedExplicitly;
              nextRo.voided_by = wasVoid ? (pr.voided_by || mergedIr.voided_by || '') : (mergedIr.voided_by || mergedIr.voidedBy || pr.voided_by || '');
              if (wasVoid && pr.voided_by_email) nextRo.voided_by_email = pr.voided_by_email;
              nextRo.voided_at = wasVoid ? (pr.voided_at || mergedIr.voided_at || '') : (mergedIr.voided_at || mergedIr.voidedAt || pr.voided_at || '');
              if (!wasVoid || voidNoteChanged) applyExplicitVoidReason(nextRo, mergedIr);
            } else {
              stripVoidFields(nextRo);
              if (mergedIr.restored_at) nextRo.restored_at = mergedIr.restored_at;
            }
            outB.push(nextRo);
          } else if (canManageTrdPrice && !wasVoid && !Boolean(mergedIr.voided) && !hasGpsFieldMutation(pr, mergedIr) && isPureTrdShowroomPriceEditEdge(bk, mergedIr, pr)) {
            outB.push(restoreGpsFieldsFromBase(Object.assign({}, pr, mergedIr), pr));
          } else {
            outB.push(pr);
          }
          kept.add(rid);
          continue;
        }
        if (!perms.canWriteGeoConfig && hasGpsFieldMutation(pr, mergedIr)) {
          if (Array.isArray(auditOut)) {
            const nc = extractEffectivePinCoords(mergedIr);
            auditOut.push({
              outcome: 'blocked_403',
              action: 'blocked_403',
              source: 'sync',
              industry: inferDomainIndustry(mergedIr, bk),
              company: String(mergedIr.company || mergedIr.fromCo || pr.company || ''),
              target_type: 'domain_location',
              target_id: rid,
              target_label: String(mergedIr.name || pr.name || rid),
              next_lat: nc ? nc.lat : null,
              next_lng: nc ? nc.lng : null,
              detail: { bucket: bk, error: 'Unauthorized domain GPS mutation reverted on sync' }
            });
          }
          restoreGpsFieldsFromBase(mergedIr, pr);
        }
        if (perms.modifyText && !perms.modifyData && !isSparsePureVoid && !(canManageTrdPrice && isPureTrdShowroomPriceEditEdge(bk, mergedIr, pr))) {
          enforceStrictNumericLockFromOrig(pr, mergedIr);
        }
        outB.push(mergedIr);
        kept.add(rid);
      }
      for (const pr of pList) {
        const rid = pr && String(pr.id || pr.code || '').trim();
        if (rid && !kept.has(rid)) outB.push(pr);
      }
      safeIcr[bk] = outB;
    }
    incomingDoc.industryCustomRows = safeIcr;
  } else {
    restoreSyncMapEdge(incomingDoc, prev, 'industryCustomRows');
  }

  if (isSyncMapEdge(incomingDoc.industryRowEdits)) {
    const prevIre = (prev.industryRowEdits && typeof prev.industryRowEdits === 'object') ? prev.industryRowEdits : {};
    const incIre = incomingDoc.industryRowEdits;
    const d1IreMap = new Map();
    if (db && (isReadOnly || !perms.modifyData || !perms.canWriteGeoConfig || !perms.voidData || !canTouchBookScope(session) || !canManageTrdPrice || !canManageTrdLc || !canManageTrdPacking || !canManageTrdRes || !canManageCatMedia)) {
      const ireProbeEks = [];
      for (const [ek, iv] of Object.entries(incIre)) {
        if (ek && iv && typeof iv === 'object') ireProbeEks.push(ek);
      }
      for (let i = 0; i < ireProbeEks.length; i += 80) {
        const slice = ireProbeEks.slice(i, i + 80);
        const ph = slice.map((_, idx) => `?${idx + 1}`).join(',');
        try {
          const exRes = await db.prepare(`SELECT edit_key, rev, voided, updated_at, payload_json FROM industry_row_edits WHERE edit_key IN (${ph})`).bind(...slice).all();
          for (const xr of (exRes.results || [])) {
            const obj = safeJsonParse(xr.payload_json, {});
            obj.voided = Boolean(Number(xr.voided || 0) || obj.voided);
            if (xr.rev && obj.rev === undefined) obj.rev = Number(xr.rev);
            if (xr.updated_at && !obj.updated_at) obj.updated_at = String(xr.updated_at);
            d1IreMap.set(String(xr.edit_key).trim(), obj);
          }
        } catch (_) {}
      }
    }
    const safeIre = {};
    for (const [ek, iv] of Object.entries(incIre)) {
      if (!iv || typeof iv !== 'object') continue;
      const d1v = d1IreMap.get(ek) || null;
      const kvPv = prevIre[ek] && typeof prevIre[ek] === 'object' ? prevIre[ek] : null;
      const pv = pickSyncBase(d1v, kvPv) || null;
      const edTblSync = String((iv && iv.domainTblKey) || (pv && pv.domainTblKey) || '').trim().toLowerCase();
      const isTrdResEdSync = TRD_RES_DOM_BKTS_EDGE.has(edTblSync) || TRD_RES_EDIT_KEY_RE_EDGE.test(String(ek));
      const isCatMediaEdSync = CATALOG_MEDIA_DOM_BKTS_EDGE.has(edTblSync) || CATALOG_MEDIA_EDIT_KEY_RE_EDGE.test(String(ek));
      if (!canManageTrdPacking && isTrdPackingScanMutationEdge(ek, iv, pv)) {
        if (pv) safeIre[ek] = pv;
        continue;
      }
      const isTrdImpEdSync = TRD_IMPORT_LANDED_BKTS_EDGE.has(edTblSync) || TRD_IMPORT_LANDED_EDIT_RE_EDGE.test(String(ek));
      if (!canManageTrdLc && isTrdLandedAllocMutationEdge(ek, iv, pv)) {
        if (pv) safeIre[ek] = pv;
        continue;
      }
      if (!canManageTrdPrice && (isTrdShowroomPriceMutationEdge(ek, iv, pv) || (Boolean(iv.voided) && isTrdShowroomPriceProtectedRecordEdge(pv || iv, ek)))) {
        if (pv) safeIre[ek] = pv;
        continue;
      }
      if (isTrdResEdSync && !canManageTrdRes) {
        if (pv) safeIre[ek] = pv;
        continue;
      }
      if (isCatMediaEdSync && !canManageCatMedia) {
        if (pv) safeIre[ek] = pv;
        continue;
      }
      if (!canSetHspOpening && await isHspInvGuardedEditEdge(ek, iv, pv, hspInvLookLock, canManageTrdRes)) {
        if (pv) safeIre[ek] = pv;
        continue;
      }
      const allowTrdResEdSuper = (isTrdResEdSync && canManageTrdRes) || (isCatMediaEdSync && canManageCatMedia);
      if (pv) {
        const wasVoid = Boolean(pv.voided);
        const nowVoid = Boolean(iv.voided);
        const voidNoteChanged = wasVoid && nowVoid && hasVoidReasonChange(pv, iv);
        let sanIv = Object.assign({}, iv);
        sanitizeIncomingTwinKeys(sanIv, pv, session, perms);
        preserveBookScopeForUntaxedSeat(sanIv, pv, session);
        if (isTrdImpEdSync) preserveTrdImportVatForNoTaxEdge(sanIv, pv, canSyncExp, canSyncTax);
        if (!validateRecordGpsCoords(sanIv)) restoreGpsFieldsFromBase(sanIv, pv);
        else sanIv = normalizeIncomingSiteCoordAliases(sanIv);
        if (!perms.voidData && !(isCatMediaEdSync && canManageCatMedia) && (nowVoid !== wasVoid || voidNoteChanged)) {
          if (isReadOnly) {
            safeIre[ek] = pv;
            continue;
          }
          restoreVoidFieldsFromBase(sanIv, pv);
        }
        if (
          wasVoid
          && !Boolean(sanIv.voided)
          && (!session || !session.build_ticket)
          && (
            /^(system-topup|sharepoint top-up)/i.test(String(pv.voided_by || '').trim())
            || isStaleDbVoidPayload(d1v, kvPv, sanIv)
          )
        ) {
          safeIre[ek] = pv;
          continue;
        }
        const isSparsePureVoid = Boolean((wasVoid !== Boolean(sanIv.voided) || voidNoteChanged) && !hasExplicitGpsKeyInPayload(sanIv) && !hasNonVoidFieldChange(pv, sanIv));
        const mergedIv = isSparsePureVoid ? restoreGpsFieldsFromBase(Object.assign({}, pv, sanIv), pv) : sanIv;
        if (isSparsePureVoid && voidNoteChanged) {
          applyExplicitVoidReason(mergedIv, sanIv);
        }
        if (isSparsePureVoid && !mergedIv.voided) {
          stripVoidFields(mergedIv);
        }
        if (isReadOnly && !allowTrdResEdSuper) {
          const allowVoidOnly = Boolean(perms.voidData && (wasVoid !== Boolean(mergedIv.voided) || (wasVoid && Boolean(mergedIv.voided) && hasVoidReasonChange(pv, mergedIv))) && !hasGpsFieldMutation(pv, mergedIv) && !hasNonVoidFieldChange(pv, mergedIv));
          if (!allowVoidOnly && Array.isArray(auditOut) && hasGpsFieldMutation(pv, mergedIv)) {
            const nc = extractEffectivePinCoords(mergedIv);
            auditOut.push({
              outcome: 'blocked_403',
              action: 'blocked_403',
              source: 'sync',
              industry: inferDomainIndustry(mergedIv, ek),
              company: String(mergedIv.company || mergedIv.fromCo || pv.company || ''),
              target_type: 'domain_location',
              target_id: ek,
              target_label: String(mergedIv.name || pv.name || ek),
              next_lat: nc ? nc.lat : null,
              next_lng: nc ? nc.lng : null,
              detail: { editKey: ek, error: 'Unauthorized read-only domain edit GPS mutation reverted on sync' }
            });
          }
          if (allowVoidOnly) {
            safeIre[ek] = Object.assign({}, pv, {
              voided: Boolean(mergedIv.voided),
              rev: mergedIv.rev || pv.rev,
              updated_at: mergedIv.updated_at || pv.updated_at,
              updatedAt: mergedIv.updatedAt || pv.updatedAt
            });
            if (safeIre[ek].voided) {
              if (!wasVoid) delete safeIre[ek]._reopenedExplicitly;
              safeIre[ek].voided_by = wasVoid ? (pv.voided_by || mergedIv.voided_by || '') : (mergedIv.voided_by || mergedIv.voidedBy || pv.voided_by || '');
              if (wasVoid && pv.voided_by_email) safeIre[ek].voided_by_email = pv.voided_by_email;
              safeIre[ek].voided_at = wasVoid ? (pv.voided_at || mergedIv.voided_at || '') : (mergedIv.voided_at || mergedIv.voidedAt || pv.voided_at || '');
              if (!wasVoid || voidNoteChanged) applyExplicitVoidReason(safeIre[ek], mergedIv);
            } else {
              stripVoidFields(safeIre[ek]);
              if (mergedIv.restored_at) safeIre[ek].restored_at = mergedIv.restored_at;
            }
          } else if (canManageTrdPrice && !wasVoid && !Boolean(mergedIv.voided) && !hasGpsFieldMutation(pv, mergedIv) && isPureTrdShowroomPriceEditEdge(ek, mergedIv, pv)) {
            safeIre[ek] = restoreGpsFieldsFromBase(Object.assign({}, pv, mergedIv), pv);
          } else {
            safeIre[ek] = pv;
          }
        } else {
          if (!perms.canWriteGeoConfig && hasGpsFieldMutation(pv, mergedIv)) {
            if (Array.isArray(auditOut)) {
              const nc = extractEffectivePinCoords(mergedIv);
              auditOut.push({
                outcome: 'blocked_403',
                action: 'blocked_403',
                source: 'sync',
                industry: inferDomainIndustry(mergedIv, ek),
                company: String(mergedIv.company || mergedIv.fromCo || pv.company || ''),
                target_type: 'domain_location',
                target_id: ek,
                target_label: String(mergedIv.name || pv.name || ek),
                next_lat: nc ? nc.lat : null,
                next_lng: nc ? nc.lng : null,
                detail: { editKey: ek, error: 'Unauthorized domain edit GPS mutation reverted on sync' }
              });
            }
            restoreGpsFieldsFromBase(mergedIv, pv);
          }
          if (perms.modifyText && !perms.modifyData && !isSparsePureVoid && !(canManageTrdPrice && isPureTrdShowroomPriceEditEdge(ek, mergedIv, pv))) {
            enforceStrictNumericLockOnDomainEdit(pv, mergedIv);
          }
          safeIre[ek] = mergedIv;
        }
      } else {
        if (isReadOnly && !allowTrdResEdSuper) {
          if (Array.isArray(auditOut) && (hasAnyGpsField(iv) || hasExplicitGpsKeyInPayload(iv))) {
            const nc = extractEffectivePinCoords(iv);
            auditOut.push({
              outcome: 'blocked_403',
              action: 'blocked_403',
              source: 'sync',
              industry: inferDomainIndustry(iv, ek),
              company: String(iv.company || iv.fromCo || ''),
              target_type: 'domain_location',
              target_id: ek,
              target_label: String(iv.name || ek),
              next_lat: nc ? nc.lat : null,
              next_lng: nc ? nc.lng : null,
              detail: { editKey: ek, error: 'Unauthorized read-only new domain edit GPS dropped on sync' }
            });
          }
          if (perms.voidData && Boolean(iv.voided) && validateRecordGpsCoords(iv) && !hasAnyGpsField(iv) && !hasExplicitGpsKeyInPayload(iv)) {
            const cleanedRo = Object.assign({}, iv);
            sanitizeIncomingTwinKeys(cleanedRo, null, session, perms);
            preserveBookScopeForUntaxedSeat(cleanedRo, null, session);
            safeIre[ek] = cleanedRo;
          } else if (canManageTrdPrice && !Boolean(iv.voided) && validateRecordGpsCoords(iv) && !hasAnyGpsField(iv) && !hasExplicitGpsKeyInPayload(iv) && isPureTrdShowroomPriceEditEdge(ek, iv, null)) {
            const cleanedRo = Object.assign({}, iv);
            sanitizeIncomingTwinKeys(cleanedRo, null, session, perms);
            preserveBookScopeForUntaxedSeat(cleanedRo, null, session);
            safeIre[ek] = cleanedRo;
          }
        } else {
          let cleanedNew = Object.assign({}, iv);
          sanitizeIncomingTwinKeys(cleanedNew, null, session, perms);
          preserveBookScopeForUntaxedSeat(cleanedNew, null, session);
          if (isTrdImpEdSync) preserveTrdImportVatForNoTaxEdge(cleanedNew, null, canSyncExp, canSyncTax);
          if (!perms.canWriteGeoConfig && (hasAnyGpsField(iv) || hasExplicitGpsKeyInPayload(iv)) && Array.isArray(auditOut)) {
            const nc = extractEffectivePinCoords(iv);
            auditOut.push({
              outcome: 'blocked_403',
              action: 'blocked_403',
              source: 'sync',
              industry: inferDomainIndustry(iv, ek),
              company: String(iv.company || iv.fromCo || ''),
              target_type: 'domain_location',
              target_id: ek,
              target_label: String(iv.name || ek),
              next_lat: nc ? nc.lat : null,
              next_lng: nc ? nc.lng : null,
              detail: { editKey: ek, error: 'Unauthorized new domain edit GPS stripped on sync' }
            });
          }
          if (!perms.canWriteGeoConfig || !validateRecordGpsCoords(cleanedNew)) stripGpsFields(cleanedNew);
          else cleanedNew = normalizeIncomingSiteCoordAliases(cleanedNew);
          if (!perms.voidData && !(isCatMediaEdSync && canManageCatMedia) && Boolean(cleanedNew.voided)) stripVoidFields(cleanedNew);
          if (perms.modifyText && !perms.modifyData && !(canManageTrdPrice && isPureTrdShowroomPriceEditEdge(ek, cleanedNew, null))) {
            enforceStrictNumericLockOnDomainEdit(null, cleanedNew);
          }
          safeIre[ek] = cleanedNew;
        }
      }
    }
    if (!isFullSyncWriteSeat) {
      for (const [ek, pv] of Object.entries(prevIre)) {
        if (!(ek in safeIre)) safeIre[ek] = pv;
      }
    }
    incomingDoc.industryRowEdits = safeIre;
  } else {
    restoreSyncMapEdge(incomingDoc, prev, 'industryRowEdits');
  }
}

async function enforceSyncVoidActors(db, incomingDoc, prevDoc, session, syncOptsOrMap = null) {
  if (!incomingDoc || typeof incomingDoc !== 'object' || !session || session.build_ticket) return;
  const syncOpts = (syncOptsOrMap instanceof Map)
    ? { forceMirrorByTable: syncOptsOrMap }
    : (syncOptsOrMap && typeof syncOptsOrMap === 'object' ? syncOptsOrMap : {});
  const forceMirrorByTable = syncOpts.forceMirrorByTable instanceof Map ? syncOpts.forceMirrorByTable : null;
  const patchedCrIds = syncOpts.patchedCrIds instanceof Map ? syncOpts.patchedCrIds : null;
  const prevUpdatedAt = String(syncOpts.prevUpdatedAt || (prevDoc && prevDoc.updatedAt) || '').trim();
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const nowIso = new Date().toISOString();
  const needsSyncProbe = (ir, pr, canonTable = '', patchedSet = null) => {
    if (patchedSet && (canonTable === 'attendance' || canonTable === 'work_shifts')) {
      const irId = (ir && typeof ir === 'object' && ir.id) ? String(ir.id).trim() : '';
      if (irId && patchedSet.has(irId)) return true;
    }
    if (pr && pr === ir) return false;
    if (!pr) return true;
    if (Boolean(ir.voided) !== Boolean(pr.voided)) return true;
    if (ir._pre_void_edits || ir._pre_void_orig || pr._pre_void_edits || pr._pre_void_orig) return true;
    if (hasNonVoidFieldChange(pr, ir)) return true;
    return stableRowSig(pr) !== stableRowSig(ir);
  };
  const lastEditTs = obj => {
    const eds = obj && Array.isArray(obj._pre_void_edits) ? obj._pre_void_edits : null;
    return (eds && eds.length) ? String(eds[eds.length - 1]?.at || '') : '';
  };
  const recSyncModTs = obj => {
    if (!obj || typeof obj !== 'object') return '';
    const norm = v => {
      const s = String(v || '').trim();
      return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
    };
    let best = '';
    for (const tk of ['modified_at', 'updated_at', 'updatedAt', 'price_entered_at', 'salary_entered_at', 'restored_at']) {
      const cand = String(obj[tk] || '').trim();
      if (cand && (!best || tsCmp(norm(cand), norm(best)) > 0)) best = cand;
    }
    return best;
  };
  const preserveNewerDbRowOverStaleSync = (ir, dbr, pr) => {
    if (!ir || typeof ir !== 'object' || !dbr || typeof dbr !== 'object') return false;
    const dbV = Boolean(dbr.voided);
    const irV = Boolean(ir.voided);
    const staleDbVoid = isStaleDbVoidPayload(dbr, pr, ir);
    const restoredAt = String(ir.restored_at || ir.restoredAt || '').trim();
    const dbVoidTs = String(dbr.voided_at || dbr.voidedAt || '');
    const editTs = lastEditTs(dbr);
    const irEditTs = lastEditTs(ir);
    const dbrTs = recSyncModTs(dbr);
    const dbBizTs = String(editTs || dbrTs);
    const irTs = recSyncModTs(ir);
    const irVoidTs = String(ir.voided_at || ir.voidedAt || irTs || '');
    const dbEdCnt = Array.isArray(dbr._pre_void_edits) ? dbr._pre_void_edits.length : 0;
    const irEdCnt = Array.isArray(ir._pre_void_edits) ? ir._pre_void_edits.length : 0;
    const dbOrigCnt = (dbr._pre_void_orig && typeof dbr._pre_void_orig === 'object') ? Object.keys(dbr._pre_void_orig).length : 0;
    const irOrigCnt = (ir._pre_void_orig && typeof ir._pre_void_orig === 'object') ? Object.keys(ir._pre_void_orig).length : 0;
    const prEdCnt = (pr && Array.isArray(pr._pre_void_edits)) ? pr._pre_void_edits.length : 0;
    const prOrigCnt = (pr && pr._pre_void_orig && typeof pr._pre_void_orig === 'object') ? Object.keys(pr._pre_void_orig).length : 0;
    const dbAheadOfPr = Boolean(!pr || hasNonVoidFieldChange(pr, dbr) || dbEdCnt > prEdCnt || dbOrigCnt > prOrigCnt || (dbV && !pr.voided));
    const hasDbDelta = hasNonVoidFieldChange(ir, dbr) || dbEdCnt > irEdCnt || dbOrigCnt > irOrigCnt;
    const staleUnvoidOverwrite = Boolean(
      staleDbVoid
      || (
        dbV && !irV
        && (!pr || !pr.voided)
        && !ir._reopenedExplicitly
        && (!restoredAt || (dbVoidTs && restoredAt < dbVoidTs))
        && (hasDbDelta || !irTs || (dbVoidTs && irTs < dbVoidTs))
      )
    );
    const syncTsCmp = (a, b) => {
      const norm = v => {
        const s = String(v || '').trim();
        return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
      };
      return tsCmp(norm(a), norm(b));
    };
    const sameModBehindServerEdits = Boolean(
      !dbV && !irV
      && irTs && dbrTs && syncTsCmp(irTs, dbrTs) === 0
      && editTs
      && (!irEditTs || syncTsCmp(irEditTs, editTs) < 0)
      && dbEdCnt > 0
    );
    const dbBeatsOrTiesPr = (pickSyncBase(dbr, pr) === dbr);
    let dbOlderThanInc = false;
    if (irTs && dbrTs) {
      const irDbCmp = syncTsCmp(dbrTs, irTs);
      dbOlderThanInc = Boolean(
        irDbCmp < 0
        || (irDbCmp === 0 && irEditTs && (!editTs || syncTsCmp(editTs, irEditTs) < 0))
      );
    } else if (irTs && !dbrTs) {
      dbOlderThanInc = !(editTs && syncTsCmp(editTs, irTs) >= 0);
    }
    const dbCanWinNonVoid = Boolean(dbBeatsOrTiesPr && !dbOlderThanInc);
    const isOlderTs = Boolean(dbCanWinNonVoid && ((dbAheadOfPr && dbEdCnt > irEdCnt && editTs && irTs && syncTsCmp(irTs, editTs) < 0) || sameModBehindServerEdits));
    const matchesPreEditOrig = Boolean(
      dbCanWinNonVoid
      && dbAheadOfPr
      && dbEdCnt > irEdCnt
      && dbr._pre_void_orig && typeof dbr._pre_void_orig === 'object'
      && hasNonVoidFieldChange(ir, dbr)
      && !hasNonVoidFieldChange(Object.assign({}, dbr, dbr._pre_void_orig), ir)
    );
    const uneditedStaleOverNewerDb = Boolean(dbCanWinNonVoid && (matchesPreEditOrig || (pr && !hasNonVoidFieldChange(pr, ir) && hasDbDelta)));
    if (!staleUnvoidOverwrite && !isOlderTs && !uneditedStaleOverNewerDb) return false;
    const keepBucket = ir._customBucket;
    if (!staleUnvoidOverwrite && !dbV && irV && uneditedStaleOverNewerDb && !isOlderTs && irVoidTs && (!dbBizTs || irVoidTs >= dbBizTs)) {
      const keepVoid = { voided: true };
      for (const vk of ['void_reason', 'voidReason', 'void_note', 'voidNote', 'voided_at', 'voidedAt', 'voided_by', 'voidedBy', 'voided_by_email', 'voidedByEmail', 'modified_at']) {
        if (vk in ir && ir[vk] !== undefined) keepVoid[vk] = ir[vk];
      }
      for (const k of Object.keys(ir)) delete ir[k];
      Object.assign(ir, dbr, keepVoid);
      if (keepBucket && !ir._customBucket) ir._customBucket = keepBucket;
      return false;
    }
    for (const k of Object.keys(ir)) delete ir[k];
    Object.assign(ir, dbr);
    if (keepBucket && !ir._customBucket) ir._customBucket = keepBucket;
    return true;
  };

  const syncTsCmp = (a, b) => {
    const norm = v => {
      const s = String(v || '').trim();
      return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
    };
    return tsCmp(norm(a), norm(b));
  };
  const preserveNewerSyncBaseOverStaleNonVoid = (ir, baseObj, canonTable = '') => {
    if (canonTable !== 'attendance' && canonTable !== 'work_shifts') return false;
    if (!ir || typeof ir !== 'object' || !baseObj || typeof baseObj !== 'object') return false;
    if (Boolean(ir.voided) || Boolean(baseObj.voided)) return false;
    const irTs = recSyncModTs(ir);
    const bTs = recSyncModTs(baseObj);
    if (!bTs) return false;
    const cmp = irTs ? syncTsCmp(irTs, bTs) : -1;
    const strictlyOlder = !irTs || cmp < 0;
    const bEditTs = lastEditTs(baseObj);
    const irEditTs = lastEditTs(ir);
    const bEdCnt = Array.isArray(baseObj._pre_void_edits) ? baseObj._pre_void_edits.length : 0;
    const sameModBehind = Boolean(
      cmp === 0 && bEditTs
      && (!irEditTs || syncTsCmp(irEditTs, bEditTs) < 0)
      && bEdCnt > 0
    );
    if (!strictlyOlder && !sameModBehind) return false;
    const keepBucket = ir._customBucket;
    for (const k of Object.keys(ir)) delete ir[k];
    Object.assign(ir, baseObj);
    if (keepBucket && !ir._customBucket) ir._customBucket = keepBucket;
    return true;
  };

  if (incomingDoc.customRecords && typeof incomingDoc.customRecords === 'object') {
    const prevCr = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
    const sameSaveParents = new Map();   // as in enforceSyncVoidReasonAndTwinGuards
    const guardParents = _guardKeptParents.get(incomingDoc) || null;
    for (const [k, list] of keptOrderedEntries(incomingDoc.customRecords)) {
      if (!Array.isArray(list) || !list.length) continue;
      const canonTable = CR_KEY_TO_TABLE[k] || k;
      const patchedSet = patchedCrIds ? (patchedCrIds.get(canonTable) || null) : null;
      const pList = Array.isArray(prevCr[k]) ? prevCr[k] : [];
      const pMap = new Map(pList.filter(x => x && x.id).map(x => [String(x.id).trim(), x]));
      const d1Map = new Map();
      const probedIds = new Set();
      if (db && ALLOWED_TABLES.has(canonTable)) {
        const probeIds = [];
        for (const ir of list) {
          if (!ir || typeof ir !== 'object' || !ir.id) continue;
          const rid = String(ir.id).trim();
          const pr = pMap.get(rid);
          if (needsSyncProbe(ir, pr, canonTable, patchedSet)) probeIds.push(rid);
        }
        for (const pid of probeIds) probedIds.add(pid);
        for (let i = 0; i < probeIds.length; i += 80) {
          const slice = probeIds.slice(i, i + 80);
          const ph = slice.map((_, idx) => `?${idx + 1}`).join(',');
          try {
            const exRes = await db.prepare(`SELECT * FROM ${canonTable} WHERE id IN (${ph})`).bind(...slice).all();
            for (const xr of (exRes.results || [])) {
              d1Map.set(String(xr.id).trim(), hydrateRowJson(xr));
            }
          } catch (_) {}
        }
        if ((canonTable === 'attendance' || canonTable === 'work_shifts') && prevUpdatedAt) {
          const parsedUpdMs = Date.parse(prevUpdatedAt);
          const cutoff = Number.isFinite(parsedUpdMs)
            ? new Date(parsedUpdMs - 300000).toISOString().slice(0, 19)
            : prevUpdatedAt.slice(0, 19);
          if (cutoff.length >= 10) {
            try {
              const oobRes = await db.prepare(
                `SELECT * FROM ${canonTable} WHERE modified_at >= ?1 OR voided_at >= ?1 OR entered_at >= ?1 LIMIT 200`
              ).bind(cutoff).all();
              for (const xr of (oobRes.results || [])) {
                const hid = String(xr && xr.id || '').trim();
                if (!hid) continue;
                d1Map.set(hid, hydrateRowJson(xr));
                probedIds.add(hid);
              }
            } catch (_) {}
          }
        }
      }
      for (const ir of list) {
        if (!ir || typeof ir !== 'object' || !ir.id) continue;
        const rid = String(ir.id).trim();
        const pr = pMap.get(rid) || null;
        const d1r = d1Map.get(rid) || null;
        if ((canonTable === 'attendance' || canonTable === 'work_shifts') && !d1r && !probedIds.has(rid) && !needsSyncProbe(ir, pr, canonTable, patchedSet)) {
          if (canonTable === 'attendance') {
            for (const atk of ATT_RENDER_TRANSIENT_KEYS) delete ir[atk];
          }
          continue;
        }
        // The pair marks stay as the void-reason pass left them (the stored document's): a row copied over the incoming
        // one below may come from D1, which other routes write.
        const keptMarks = {};
        for (const mk of KEPT_PAIR_KEYS_EDGE) if (mk in ir) keptMarks[mk] = ir[mk];
        const preserved = preserveNewerDbRowOverStaleSync(ir, d1r, pr);
        if (!preserved) {
          const base = pickSyncBase(d1r, pr);
          if (!preserveNewerSyncBaseOverStaleNonVoid(ir, base, canonTable)) {
            const newVoid = Boolean(ir.voided) && !(base && base.voided);
            enforceServerVoidActorFields(ir, base, session, nowIso, { allowDoorTablet: canonTable === 'attendance' });
            const keptEntry = newVoid ? keptCopyEntryForEdge(k, rid, d1r, pr, prevCr, sameSaveParents) : '';
            if (keptEntry) {
              applyKeptCopyVoidStamp(ir, keptEntry, nowIso, k, d1r);
              if (k === 'expenses') sameSaveParents.set(rid, keptEntry);
              keptMarks.kept_for = keptEntry;
            } else if (newVoid && k === 'expense_items' && d1r && !d1r.voided && guardParents
              && keptCopyEntryForEdge(k, rid, d1r, pr, prevCr, guardParents)) {
              // let through for a parent copy that did not land after all: the line stays as the server holds it
              const keepBucket = ir._customBucket;
              for (const key of Object.keys(ir)) delete ir[key];
              Object.assign(ir, d1r);
              if (keepBucket) ir._customBucket = keepBucket;
            }
          }
        }
        if (!session.build_ticket) {
          for (const mk of KEPT_PAIR_KEYS_EDGE) {
            if (mk in keptMarks) ir[mk] = keptMarks[mk];
            else delete ir[mk];
          }
        }
        if (canonTable === 'attendance') {
          for (const atk of ATT_RENDER_TRANSIENT_KEYS) delete ir[atk];
        }
        if (
          forceMirrorByTable instanceof Map
          && (canonTable === 'attendance' || canonTable === 'work_shifts')
          && !preserved
          && (probedIds.has(rid) || Boolean(d1r))
          && (
            !d1r
            || Boolean(d1r.voided) !== Boolean(ir.voided)
            || hasNonVoidFieldChange(d1r, ir)
            || String(d1r.modified_at || '') !== String(ir.modified_at || '')
          )
        ) {
          let fSet = forceMirrorByTable.get(canonTable);
          if (!fSet) { fSet = new Set(); forceMirrorByTable.set(canonTable, fSet); }
          fSet.add(rid);
        }
      }
    }
  }

  if (incomingDoc.industryCustomRows && typeof incomingDoc.industryCustomRows === 'object') {
    const prevIcr = (prev.industryCustomRows && typeof prev.industryCustomRows === 'object') ? prev.industryCustomRows : {};
    for (const [bk, list] of Object.entries(incomingDoc.industryCustomRows)) {
      if (!Array.isArray(list) || !list.length) continue;
      const pList = Array.isArray(prevIcr[bk]) ? prevIcr[bk] : [];
      const pMap = new Map(pList.filter(x => x && (x.id || x.code)).map(x => [String(x.id || x.code).trim(), x]));
      const d1Map = new Map();
      if (db) {
        const probeIds = [];
        for (const ir of list) {
          if (!ir || typeof ir !== 'object') continue;
          const rid = String(ir.id || ir.code || '').trim();
          const pr = rid ? pMap.get(rid) : null;
          if (rid && needsSyncProbe(ir, pr)) probeIds.push(rid);
        }
        for (let i = 0; i < probeIds.length; i += 80) {
          const slice = probeIds.slice(i, i + 80);
          const ph = slice.map((_, idx) => `?${idx + 2}`).join(',');
          try {
            const exRes = await db.prepare(`SELECT row_id, rev, voided, updated_at, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id IN (${ph})`).bind(bk, ...slice).all();
            for (const xr of (exRes.results || [])) {
              const obj = safeJsonParse(xr.payload_json, {});
              obj.voided = Boolean(Number(xr.voided || 0) || obj.voided);
              if (xr.rev && obj.rev === undefined) obj.rev = Number(xr.rev);
              if (xr.updated_at && !obj.updated_at) obj.updated_at = String(xr.updated_at);
              d1Map.set(String(xr.row_id).trim(), obj);
            }
          } catch (_) {}
        }
      }
      for (const ir of list) {
        if (!ir || typeof ir !== 'object') continue;
        const rid = String(ir.id || ir.code || '').trim();
        if (!rid) continue;
        const pr = pMap.get(rid) || null;
        const d1r = d1Map.get(rid) || null;
        if (preserveNewerDbRowOverStaleSync(ir, d1r, pr)) continue;
        enforceServerVoidActorFields(ir, pickSyncBase(d1r, pr), session, nowIso);
      }
    }
  }

  if (incomingDoc.industryRowEdits && typeof incomingDoc.industryRowEdits === 'object') {
    const prevIre = (prev.industryRowEdits && typeof prev.industryRowEdits === 'object') ? prev.industryRowEdits : {};
    const d1EditMap = new Map();
    if (db) {
      const probeEks = [];
      for (const [ek, iv] of Object.entries(incomingDoc.industryRowEdits)) {
        if (!ek || !iv || typeof iv !== 'object') continue;
        const pv = prevIre[ek];
        if (needsSyncProbe(iv, pv)) probeEks.push(ek);
      }
      for (let i = 0; i < probeEks.length; i += 80) {
        const slice = probeEks.slice(i, i + 80);
        const ph = slice.map((_, idx) => `?${idx + 1}`).join(',');
        try {
          const exRes = await db.prepare(`SELECT edit_key, rev, voided, updated_at, payload_json FROM industry_row_edits WHERE edit_key IN (${ph})`).bind(...slice).all();
          for (const xr of (exRes.results || [])) {
            const obj = safeJsonParse(xr.payload_json, {});
            obj.voided = Boolean(Number(xr.voided || 0) || obj.voided);
            if (xr.rev && obj.rev === undefined) obj.rev = Number(xr.rev);
            if (xr.updated_at && !obj.updated_at) obj.updated_at = String(xr.updated_at);
            d1EditMap.set(String(xr.edit_key).trim(), obj);
          }
        } catch (_) {}
      }
    }
    for (const [ek, iv] of Object.entries(incomingDoc.industryRowEdits)) {
      if (!ek || !iv || typeof iv !== 'object') continue;
      const pv = prevIre[ek] && typeof prevIre[ek] === 'object' ? prevIre[ek] : null;
      const d1e = d1EditMap.get(ek) || null;
      if (preserveNewerDbRowOverStaleSync(iv, d1e, pv)) continue;
      enforceServerVoidActorFields(iv, pickSyncBase(d1e, pv), session, nowIso);
    }
  }
}

// ---- A kept pair's Excel copy sent back by a device (owner 2026-11-28) -------------------------------------------
// A top-up keeps an ISABI entry whose facts agree with its Excel row and voids the Excel row in its place: the voided
// copy carries voided_by KEPT_APP_VOID_BY_EDGE and kept_for <entry id>, the entry kept_over_workbook <Excel id>
// (build/reconcile_cloud_store.py kept_workbook_copy). On 2026-11-28 one save dropped 66 such copies from the stored
// document while their entries kept the mark. Every device that still held a copy then sent it as a new void with no
// reason; the rule refused it ($700 receipt: "Void reason required") and the device held it as a set-aside void.
// Such a void is taken without a reason only when the cloud's own data says it is that copy (the device's row decides
// nothing): the stored document no longer holds the row, the server's D1 row of it exists and is live, exactly one live
// stored entry of the same table names it in kept_over_workbook (for an Excel expense line: names the line's parent
// expense, and the stored document already holds that parent's copy voided for the same entry), and that entry agrees
// with the D1 row on company, date and every amount the top-up compares (within its tolerances). The mark itself is
// trusted because only a build ticket can write it (sanitizeIncomingKeptKeys). The row is then stored as the top-up
// writes it, from the D1 row: voided_by KEPT_APP_VOID_BY_EDGE and kept_for = that entry, with no seat stamped as the one
// who voided it (applyKeptCopyVoidStamp, in enforceSyncVoidActors, which asks keptCopyEntryForEdge again with the same
// stored document and D1 row). Mirrored in server.py.
export const KEPT_APP_VOID_BY_EDGE = 'Workbook reconciliation (ISABI entry kept)';
function isKeptWorkbookCopyRowEdge(r) {
  return Boolean(
    r && typeof r === 'object' && r.voided && r.voided_by === KEPT_APP_VOID_BY_EDGE && String(r.kept_for || '').trim()
  );
}
export function preserveLiveKeptWorkbookCopies(incomingDoc, prevDoc, session = null) {
  if (session && session.build_ticket) return 0;
  if (!incomingDoc || typeof incomingDoc !== 'object' || !prevDoc || typeof prevDoc !== 'object') return 0;
  const prevCr = prevDoc.customRecords;
  const incCr = incomingDoc.customRecords;
  if (!prevCr || typeof prevCr !== 'object' || !incCr || typeof incCr !== 'object') return 0;
  const purgeAcc = createPurgeOverrideAccumulator();
  if (Array.isArray(prevDoc._purgedOverrideIds)) {
    for (const item of prevDoc._purgedOverrideIds) purgeAcc.pushParsed(purgeAcc.parse(item));
  }
  const activePurged = purgeAcc.finalize(2000);
  const bareSet = new Set();
  const timedMap = new Map();
  for (const entry of activePurged) {
    const atIdx = entry.indexOf('@');
    if (atIdx < 0) bareSet.add(entry);
    else {
      const base = entry.slice(0, atIdx);
      const ms = _purgeStampMs(entry.slice(atIdx + 1));
      if (ms && (!timedMap.has(base) || ms > timedMap.get(base))) timedMap.set(base, ms);
    }
  }
  const orderedKeys = Object.keys(prevCr).filter(k => k !== 'expense_items');
  if (Object.prototype.hasOwnProperty.call(prevCr, 'expense_items')) orderedKeys.push('expense_items');
  let restored = 0;
  for (const k of orderedKeys) {
    const pList = prevCr[k];
    if (!Array.isArray(pList) || !pList.length) continue;
    const entryTable = k === 'expense_items' ? 'expenses' : k;
    const entryRows = incCr[entryTable];
    if (!Array.isArray(entryRows) || !entryRows.length) continue;
    const activeEntries = new Map();
    for (const r of entryRows) {
      if (!r || typeof r !== 'object' || r.voided || r.id == null) continue;
      const eid = String(r.id).trim();
      if (eid) activeEntries.set(eid, r);
    }
    if (!activeEntries.size) continue;
    const iList = Array.isArray(incCr[k]) ? incCr[k] : [];
    const incIds = new Set();
    for (const r of iList) {
      if (r && typeof r === 'object' && r.id != null) {
        const rid = String(r.id).trim();
        if (rid) incIds.add(rid);
      }
    }
    let expById = null;
    if (k === 'expense_items') {
      expById = new Map();
      const expRows = Array.isArray(incCr.expenses) ? incCr.expenses : [];
      for (const r of expRows) {
        if (r && typeof r === 'object' && r.id != null) {
          const rid = String(r.id).trim();
          if (rid) expById.set(rid, r);
        }
      }
    }
    const toAdd = [];
    for (const pr of pList) {
      if (!isKeptWorkbookCopyRowEdge(pr) || pr.id == null) continue;
      const rid = String(pr.id).trim();
      if (!rid || incIds.has(rid)) continue;
      const pKey = `${k}:${rid}`;
      if (bareSet.has(pKey)) continue;
      if (timedMap.has(pKey) && _recPurgeMs(pr) <= timedMap.get(pKey)) continue;
      const appId = String(pr.kept_for || '').trim();
      if (!appId || !activeEntries.has(appId)) continue;
      if (k === 'expense_items') {
        const pWbId = String(pr.voided_with_parent || pr.expense_id || '').trim();
        const pWb = (pWbId && expById) ? expById.get(pWbId) : null;
        if (!pWb || !isKeptWorkbookCopyRowEdge(pWb) || String(pWb.kept_for || '').trim() !== appId) continue;
      }
      toAdd.push(Object.assign({}, pr));
      incIds.add(rid);
      restored++;
    }
    if (toAdd.length) {
      if (!Array.isArray(incCr[k])) incCr[k] = [];
      incCr[k].push(...toAdd);
    }
  }
  return restored;
}
const KEPT_PAIR_NUM_EDGE = Object.freeze({
  sales_tickets: [['qty', 0.05], ['total', 0.5], ['vat', 0.5], ['unit_price', 0.01], ['trans_price', 0.01], ['tip', 0.01]],
  raw_purchases: [['qty', 0.05], ['total', 0.5], ['cost', 0.5], ['trans_cost', 0.5]],
  fuel_intakes: [['litres', 0.1]],
  expenses: [['amount', 0.5], ['lbp_amount', 1000]],
  receipts: [['amount', 0.5], ['lbp_amount', 1000], ['discount', 0.5]],
  settlements: [['amount', 0.5], ['lbp_amount', 1000], ['discount', 0.5]],
  salaries: [['amount', 0.5], ['lbp_amount', 1000]],
  attendance: [['tally', 0.01], ['regular_hours', 0.01], ['overtime_hours', 0.01], ['extra_usd', 0.5]],
  external_movements: [['amount', 0.5], ['lbp_amount', 1000]]
});

function keptPairBlank(v) {
  return v === undefined || v === null || (typeof v === 'string' && !v.trim());
}
function keptPairNum(row, f) {
  let v = row ? row[f] : undefined;
  if (keptPairBlank(v) && f === 'amount') v = keptPairBlank(row.usd_amount) ? row.principal : row.usd_amount;
  if (keptPairBlank(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function keptPairCompany(row) {
  return String((row && row.company) || 'WTC').trim().toLowerCase().replace(/\s+/g, ' ');
}
function keptPairDate(row) {
  return String((row && (row.date || row.start_date)) || '').trim().slice(0, 10);
}
// '' when the stored entry agrees with the server's row of its Excel copy (as kept_twin_difference reads them: a figure
// the Excel row leaves blank is not compared), else the first field that differs. A row with no date never agrees.
export function keptPairFactsDiffer(crKey, entry, serverRow) {
  if (!entry || !serverRow) return 'row';
  if (keptPairCompany(entry) !== keptPairCompany(serverRow)) return 'company';
  const d = keptPairDate(serverRow);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || keptPairDate(entry) !== d) return 'date';
  if (crKey === 'expense_items') return '';
  for (const [f, tol] of (KEPT_PAIR_NUM_EDGE[crKey] || [])) {
    const w = keptPairNum(serverRow, f);
    if (w === null) continue;
    if (Math.abs((keptPairNum(entry, f) || 0) - w) >= tol) return f;
  }
  return '';
}
// The id of the stored entry whose kept Excel copy `rid` is, or '' (see above). `serverRow` = the server's D1 row of
// `rid`; `storedRow` = the stored document's row of `rid` (null when the document no longer holds it).
// The parent copies the void-reason pass let through for a save (keyed by the incoming document): a line it let through
// on that account whose parent the stamping pass then does not take is not stored voided (enforceSyncVoidActors).
const _guardKeptParents = new WeakMap();
// customRecords in save order, with expense_items last: an Excel line's parent copy can be put back in the same save.
function keptOrderedEntries(cr) {
  const all = Object.entries(cr || {});
  return all.filter(([k]) => k !== 'expense_items').concat(all.filter(([k]) => k === 'expense_items'));
}
export function keptCopyEntryForEdge(crKey, rid, serverRow, storedRow, prevCr, sameSaveParents = null) {
  const k = String(crKey || '');
  const id = String(rid || '').trim();
  if (!id || storedRow || !serverRow || typeof serverRow !== 'object' || serverRow.voided) return '';
  if (!(k === 'expense_items' || Object.prototype.hasOwnProperty.call(KEPT_PAIR_NUM_EDGE, k))) return '';
  const entryTable = k === 'expense_items' ? 'expenses' : k;
  const markId = k === 'expense_items' ? String(serverRow.expense_id || '').trim() : id;
  if (!markId) return '';
  const list = (prevCr && Array.isArray(prevCr[entryTable])) ? prevCr[entryTable] : [];
  let hit = null;
  for (const r of list) {
    // only an entry with a real id (a string of 3 or more characters) can be a kept entry
    if (!r || typeof r !== 'object' || r.voided || typeof r.id !== 'string' || r.id.trim().length < 3) continue;
    if (String(r.kept_over_workbook || '').trim() !== markId) continue;
    if (String(r.id).trim() === id || String(r.id).trim() === markId) return '';
    if (hit) return '';   // two entries name the same copy: no pair the cloud can vouch for
    hit = r;
  }
  if (!hit || keptPairFactsDiffer(k, hit, serverRow)) return '';
  if (k === 'expense_items') {
    // A line pairs only through its parent's copy as the cloud already holds it: the Excel expense voided for this
    // very entry (the parent copy is itself either the top-up's or one this rule took, both checked on amounts).
    const exp = Array.isArray(prevCr && prevCr.expenses) ? prevCr.expenses : [];
    const parentCopy = exp.find(r => r && typeof r === 'object' && String(r.id || '').trim() === markId);
    const heldParent = Boolean(parentCopy && parentCopy.voided && parentCopy.voided_by === KEPT_APP_VOID_BY_EDGE
      && String(parentCopy.kept_for || '').trim() === String(hit.id).trim());
    const parentThisSave = Boolean(sameSaveParents instanceof Map && sameSaveParents.get(markId) === String(hit.id).trim());
    if (!heldParent && !parentThisSave) return '';
  }
  return String(hit.id).trim();
}
// After the void actor stamp: a copy taken by keptCopyEntryForEdge is stored as the top-up writes it
// (reconcile_cloud_store.py kept_workbook_copy): the server's own row of it, never the device's figures, voided for the
// entry; an Excel line also names its parent (voided_with_parent). Only a void reason the device typed is kept.
function applyKeptCopyVoidStamp(ir, entryId, nowIso, crKey, serverRow) {
  if (!entryId || !ir || typeof ir !== 'object' || !ir.voided || !serverRow || typeof serverRow !== 'object') return;
  const reason = String(ir.void_reason || '').trim();
  const keepBucket = ir._customBucket;
  for (const key of Object.keys(ir)) delete ir[key];
  for (const [key, v] of Object.entries(serverRow)) {
    if (key.startsWith('_') || key === 'payload_json' || key === 'voided' || key === 'restored_at' || key === 'restored_by') continue;
    if (VOID_META_KEYS.includes(key)) continue;
    ir[key] = v;
  }
  if (String(ir.source || '').trim().toLowerCase() === 'app') delete ir.source;
  if (keepBucket) ir._customBucket = keepBucket;
  ir.voided = true;
  ir.voided_by = KEPT_APP_VOID_BY_EDGE;
  ir.voided_at = nowIso;
  ir.kept_for = entryId;
  if (crKey === 'expense_items' && String(serverRow.expense_id || '').trim()) ir.voided_with_parent = String(serverRow.expense_id).trim();
  if (reason.length >= 3) ir.void_reason = reason.slice(0, 500);
}

// Every void the rule refuses is named (owner 2026-11-25, after a seat's device held a day of entries behind one void
// with no reason): the answer lists each refused row (`refused`: kind, table, id, error; at most
// SYNC_VOID_REFUSED_MAX), so a device sets those voids aside and sends everything else. `table` / `id` / `error` stay
// the first refusal for older devices, which still hold the whole push.
export const SYNC_VOID_REFUSED_MAX = 50;
export function packSyncVoidRefusals(refused) {
  if (!Array.isArray(refused) || !refused.length) return null;
  const first = refused[0];
  return {
    ok: false,
    code: 'void_reason_required',
    error: first.error,
    table: first.table,
    id: first.id,
    refused: refused.slice(0, SYNC_VOID_REFUSED_MAX),
    refusedTotal: refused.length
  };
}

async function enforceSyncVoidReasonAndTwinGuards(db, incomingDoc, prevDoc, session) {
  if (!incomingDoc || typeof incomingDoc !== 'object' || !session || session.build_ticket) return null;
  const perms = getSessionWritePerms(session);
  const trustedTwin = Boolean(session.build_ticket || (perms && perms.roleKey === 'Full Access (Owner)'));
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const refused = [];
  const refuse = (kind, table, id, vrErr) => {
    refused.push({ kind, table: String(table || ''), id: String(id || ''), error: String((vrErr && vrErr.error) || 'Void reason required (min 3 chars).') });
  };
  let voidRuleCfg = null;
  const getRuleCfg = async () => {
    if (!voidRuleCfg) voidRuleCfg = await loadVoidReasonRuleCfgEdge(db);
    return voidRuleCfg;
  };

  if (incomingDoc.customRecords && typeof incomingDoc.customRecords === 'object') {
    const prevCr = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
    const sameSaveParents = new Map();   // Excel expense copies this save puts back -> their entry (for their lines)
    _guardKeptParents.set(incomingDoc, sameSaveParents);   // enforceSyncVoidActors checks its lines against this
    for (const [k, list] of keptOrderedEntries(incomingDoc.customRecords)) {
      if (!Array.isArray(list) || !list.length) continue;
      const canonTable = CR_KEY_TO_TABLE[k] || k;
      const pList = Array.isArray(prevCr[k]) ? prevCr[k] : [];
      const pMap = new Map(pList.filter(x => x && x.id).map(x => [String(x.id).trim(), x]));
      const d1Map = new Map();
      if (db && ALLOWED_TABLES.has(canonTable)) {
        const probeIds = [];
        for (const ir of list) {
          if (!ir || typeof ir !== 'object' || !ir.id) continue;
          const rid = String(ir.id).trim();
          const pr = pMap.get(rid);
          const needsVoidCheck = Boolean(ir.voided) && (!pr || !pr.voided);
          const needsTwinBase = !trustedTwin && !pr && ('twin_of' in ir || 'twin_difference' in ir);
          // a ticket that freezes a rate is judged against its stored row (keepTicketRateOverridesAsStored)
          const needsRateBase = !pr && TICKET_RATE_OV_TABLES.has(canonTable)
            && Boolean(ir.admin_overrides || ir.price_entered_manually || String(ir.price_rule || '') === 'Manual');
          if (rid && (needsVoidCheck || needsTwinBase || needsRateBase)) probeIds.push(rid);
        }
        for (let i = 0; i < probeIds.length; i += 80) {
          const slice = probeIds.slice(i, i + 80);
          const ph = slice.map((_, idx) => `?${idx + 1}`).join(',');
          try {
            const exRes = await db.prepare(`SELECT * FROM ${canonTable} WHERE id IN (${ph})`).bind(...slice).all();
            for (const xr of (exRes.results || [])) {
              d1Map.set(String(xr.id).trim(), hydrateRowJson(xr));
            }
          } catch (_) {}
        }
      }
      for (const ir of list) {
        if (!ir || typeof ir !== 'object') continue;
        if (!ir.id || !String(ir.id).trim()) { sanitizeIncomingKeptKeys(ir, null, session); continue; }   // no usable id: no marks
        const rid = String(ir.id).trim();
        const pr = pMap.get(rid) || null;
        const d1r = d1Map.get(rid) || null;
        const existing = (d1r && (d1r.voided || !pr)) ? d1r : (pr || d1r || null);
        if (!trustedTwin) sanitizeIncomingTwinKeys(ir, existing, session, perms);
        // every seat, the Owner too (build tickets never reach here)
        keepTicketRateOverridesAsStored(canonTable, existing, ir);
        // the stored document only (D1 rows are written by other routes too), and only for the very same id
        sanitizeIncomingKeptKeys(ir, (pr && String(pr.id) === String(ir.id)) ? pr : null, session);
        if (Boolean(ir.voided) && !(existing && existing.voided)) {
          const keptEntry = keptCopyEntryForEdge(k, rid, d1r, pr, prevCr, sameSaveParents);
          if (keptEntry) {
            if (k === 'expenses') sameSaveParents.set(rid, keptEntry);
            continue;
          }
          const cfg = await getRuleCfg();
          const checkObj = existing ? Object.assign({}, existing, ir) : ir;
          const vrErr = checkMandatoryVoidReasonEdge(k, checkObj, session, cfg, existing);
          if (vrErr) refuse('customRecords', k, rid, vrErr);
        }
      }
    }
  }

  if (incomingDoc.industryCustomRows && typeof incomingDoc.industryCustomRows === 'object') {
    const prevIcr = (prev.industryCustomRows && typeof prev.industryCustomRows === 'object') ? prev.industryCustomRows : {};
    for (const [bk, list] of Object.entries(incomingDoc.industryCustomRows)) {
      if (!Array.isArray(list) || !list.length) continue;
      const pList = Array.isArray(prevIcr[bk]) ? prevIcr[bk] : [];
      const pMap = new Map(pList.filter(x => x && (x.id || x.code)).map(x => [String(x.id || x.code).trim(), x]));
      const d1Map = new Map();
      if (db) {
        const probeIds = [];
        for (const ir of list) {
          if (!ir || typeof ir !== 'object') continue;
          const rid = String(ir.id || ir.code || '').trim();
          const pr = rid ? pMap.get(rid) : null;
          const needsVoidCheck = Boolean(ir.voided) && (!pr || !pr.voided);
          const needsTwinBase = !trustedTwin && !pr && ('twin_of' in ir || 'twin_difference' in ir);
          if (rid && (needsVoidCheck || needsTwinBase)) probeIds.push(rid);
        }
        for (let i = 0; i < probeIds.length; i += 80) {
          const slice = probeIds.slice(i, i + 80);
          const ph = slice.map((_, idx) => `?${idx + 2}`).join(',');
          try {
            const exRes = await db.prepare(`SELECT row_id, voided, payload_json FROM industry_custom_rows WHERE bucket = ?1 AND row_id IN (${ph})`).bind(bk, ...slice).all();
            for (const xr of (exRes.results || [])) {
              const obj = safeJsonParse(xr.payload_json, {});
              obj.voided = Boolean(Number(xr.voided || 0) || obj.voided);
              d1Map.set(String(xr.row_id).trim(), obj);
            }
          } catch (_) {}
        }
      }
      for (const ir of list) {
        if (!ir || typeof ir !== 'object') continue;
        const rid = String(ir.id || ir.code || '').trim();
        if (!rid) continue;
        const pr = pMap.get(rid) || null;
        const d1r = d1Map.get(rid) || null;
        const existing = (d1r && (d1r.voided || !pr)) ? d1r : (pr || d1r || null);
        if (!trustedTwin) sanitizeIncomingTwinKeys(ir, existing, session, perms);
        if (Boolean(ir.voided) && !(existing && existing.voided)) {
          const cfg = await getRuleCfg();
          const checkObj = existing ? Object.assign({}, existing, ir) : ir;
          const vrErr = checkMandatoryVoidReasonEdge(bk, checkObj, session, cfg, existing);
          if (vrErr) refuse('industryCustomRows', bk, rid, vrErr);
        }
      }
    }
  }

  if (incomingDoc.industryRowEdits && typeof incomingDoc.industryRowEdits === 'object') {
    const prevIre = (prev.industryRowEdits && typeof prev.industryRowEdits === 'object') ? prev.industryRowEdits : {};
    const d1EditMap = new Map();
    if (db) {
      const probeEks = [];
      for (const [ek, iv] of Object.entries(incomingDoc.industryRowEdits)) {
        if (!ek || !iv || typeof iv !== 'object') continue;
        const pv = prevIre[ek];
        const needsVoidCheck = Boolean(iv.voided) && (!pv || !pv.voided);
        const needsTwinBase = !trustedTwin && !pv && ('twin_of' in iv || 'twin_difference' in iv);
        if (needsVoidCheck || needsTwinBase) probeEks.push(ek);
      }
      for (let i = 0; i < probeEks.length; i += 80) {
        const slice = probeEks.slice(i, i + 80);
        const ph = slice.map((_, idx) => `?${idx + 1}`).join(',');
        try {
          const exRes = await db.prepare(`SELECT edit_key, voided, payload_json FROM industry_row_edits WHERE edit_key IN (${ph})`).bind(...slice).all();
          for (const xr of (exRes.results || [])) {
            const obj = safeJsonParse(xr.payload_json, {});
            obj.voided = Boolean(Number(xr.voided || 0) || obj.voided);
            d1EditMap.set(String(xr.edit_key).trim(), obj);
          }
        } catch (_) {}
      }
    }
    for (const [ek, iv] of Object.entries(incomingDoc.industryRowEdits)) {
      if (!ek || !iv || typeof iv !== 'object') continue;
      const pv = prevIre[ek] && typeof prevIre[ek] === 'object' ? prevIre[ek] : null;
      const d1e = d1EditMap.get(ek) || null;
      const existing = (d1e && (d1e.voided || !pv)) ? d1e : (pv || d1e || null);
      if (!trustedTwin) sanitizeIncomingTwinKeys(iv, existing, session, perms);
      if (Boolean(iv.voided) && !(existing && existing.voided) && !/^WF::/i.test(ek)) {
        const cfg = await getRuleCfg();
        const checkObj = existing ? Object.assign({}, existing, iv) : iv;
        const vrErr = checkMandatoryVoidReasonEdge((checkObj && checkObj.domainTblKey) || ek, checkObj, session, cfg, existing);
        if (vrErr) refuse('industryRowEdits', (checkObj && checkObj.domainTblKey) || '', ek, vrErr);
      }
    }
  }
  return packSyncVoidRefusals(refused);
}

export function isPushOwnedDoc(docKey) {
  const k = String(docKey || '');
  return k === 'vapid_keypair_v1'
    || k === 'day_close_push_subs_v1'
    || k === 'auth_push_vapid_v1'
    || k.startsWith('vapid_keypair_v1__part_')
    || k.startsWith('day_close_push_subs_v1__part_')
    || k.startsWith('auth_push_vapid_v1__part_');
}

async function computeSyncDocEtag(docObj) {
  const bytes = new TextEncoder().encode(JSON.stringify(docObj || {}));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
}

// ---- "Nothing changed", answered without loading the store ----------------------------------------------------------
// A device asks every half minute and the store has usually not changed in between. Working that out the long way
// means reading, parsing, scoping and hashing the whole store. Once the rows are the master (row_store.js) there is a
// short way. Every answer to a read carries an `unchangedKey`: a digest of everything that answer was built from
// besides the entries themselves:
//   the head row (commit record, stamp, revision: every save moves all three with the lines, so together they name
//     the stored text),
//   the row index line's switch and anchor (what travels, and that the index describes that text),
//   the three inputs of the overlay: the alert rules and the work schedules exactly as read (a save of either
//     restamps the store, so every seat is told anyway), and of the seats table only what the overlay takes from it
//     (overlayUsersKeyOf),
//   the whole session as verified for this request, the shape of the request, and this deploy's versions,
//   and the etag of the document the answer described.
// The device sends the key back with that etag (`ifUnchangedKey` beside `ifNoneMatchEtag`). answerMfgUnchanged reads
// the same small things again, in one batch, and builds the key again around the etag the device sent. Equal keys:
// a whole read would be handed the same inputs, so it would describe the same document, and the answer is "nothing
// changed" without one entry being read. Anything else (no key, another key, a document at the head, a read that
// fails, a request that needs the whole read) falls through to the whole read, which answers exactly as it always
// has and issues a fresh key. A device that sends no key is never answered this way.
//
// A key is honoured for less than MFG_UNCHANGED_KEY_MAX_AGE_MIN minutes from when it was issued, and the short answer
// hands the same key back, never a newer one. So every device still takes the long way a few times an hour, and
// whatever this digest might one day fail to cover (a deploy that changes a scoping rule and keeps the shell
// version, lines damaged under an untouched head row) is put right within that time, not at the next save. The long
// way also checks the short one: a key that still holds for a document whose etag came out different is logged
// (noteUnchangedKeyMiss).
export const MFG_UNCHANGED_KEY_VER = 'u1';
export const MFG_UNCHANGED_KEY_MAX_AGE_MIN = 15;
const MFG_UNCHANGED_KEY_RE = new RegExp(`^${MFG_UNCHANGED_KEY_VER}\\.([0-9a-z]{1,9})\\.[0-9a-f]{32}$`);

async function sha256HexOf(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

// JSON with every object's keys in order, so the same session always reads the same. Keys this module adds to a
// session for the length of one request (`__perkStampMs`) are left out.
function stableJsonOf(val) {
  if (val === null || typeof val !== 'object') {
    const s = JSON.stringify(val === undefined ? null : val);
    return s === undefined ? 'null' : s;
  }
  if (Array.isArray(val)) return `[${val.map(stableJsonOf).join(',')}]`;
  const parts = [];
  for (const k of Object.keys(val).sort()) {
    if (k.startsWith('__') || val[k] === undefined) continue;
    parts.push(`${JSON.stringify(k)}:${stableJsonOf(val[k])}`);
  }
  return `{${parts.join(',')}}`;
}

// What the overlay takes from the seats table, row by row and in order: id, e-mail, seat_updated_at and the lock
// setting, read exactly as overlayCanonicalSubStoresOnMfgDoc reads them. Nothing else of a seat's record is in the
// key: a seat's own record changes without the store being restamped (a face enrolled, a PIN re-hashed at sign-in),
// and a key that moved with it would tell every other seat that it had.
function overlayUsersKeyOf(uRows) {
  return (Array.isArray(uRows) ? uRows : []).map(ur => {
    if (!ur) return null;
    const pj = safeJsonParse(ur.payload_json, {});
    return [
      ur.id ? String(ur.id).trim() : '',
      ur.email ? String(ur.email).trim().toLowerCase() : '',
      String(ur.seat_updated_at || ''),
      normalizeIdleLockMin(pj && pj.idle_lock_min)
    ];
  });
}

// A digest of everything a read's answer is built from besides the store's entries and the etag.
//   head    { commit, stamp, rev } of the store as read
//   keyed   { mode, docTs, hasReq, noTrails } (shapeMfgStoreRead)
//   inputs  { arRows, wsRow, uRows } (the overlay's inputs)
async function mfgUnchangedBase(session, head, keyed, inputs) {
  return sha256HexOf(JSON.stringify([
    MFG_UNCHANGED_KEY_VER,
    ROW_SYNC_SHAPE_VER,
    String(DEPLOYED_SHELL_VER || ''),
    MIN_SYNC_SHELL_VER,
    String(head.commit),
    String(head.stamp),
    Number(head.rev),
    keyed.mode === null || keyed.mode === undefined ? null : Number(keyed.mode),
    String(keyed.docTs),
    Boolean(keyed.hasReq),
    Boolean(keyed.noTrails),
    stableJsonOf(session),
    inputs.arRows,
    inputs.wsRow ? String(inputs.wsRow.payload_json === undefined || inputs.wsRow.payload_json === null ? '' : inputs.wsRow.payload_json) : null,
    overlayUsersKeyOf(inputs.uRows)
  ]));
}

function unchangedKeyMinute(nowMs = Date.now()) {
  return Math.floor(nowMs / 60000).toString(36);
}

export async function mfgUnchangedKeyFor(base, etag, minute36) {
  return `${MFG_UNCHANGED_KEY_VER}.${minute36}.${(await sha256HexOf(`${base}|${etag}|${minute36}`)).slice(0, 32)}`;
}

// The minute a key says it was issued at (base 36), when the key is well formed and still of an age to be honoured.
function unchangedKeyLiveMinute(key, nowMs = Date.now()) {
  const m = typeof key === 'string' ? MFG_UNCHANGED_KEY_RE.exec(key) : null;
  if (!m) return '';
  // Whole minutes since the minute of issue, so a key is honoured for less than the limit, never more. A key dated
  // ahead of this machine's clock is not honoured either (the whole read answers and issues one dated here).
  const age = Math.floor(nowMs / 60000) - parseInt(m[1], 36);
  return (age >= 0 && age < MFG_UNCHANGED_KEY_MAX_AGE_MIN) ? m[1] : '';
}

function unchangedKeyRequest(request, session, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (typeof body.ifNoneMatchEtag !== 'string' || !body.ifNoneMatchEtag) return null;
  if (typeof body.ifUnchangedKey !== 'string' || !MFG_UNCHANGED_KEY_RE.test(body.ifUnchangedKey)) return null;
  if (!session || session.build_ticket || isDemoHeader(request)) return null;
  return { etag: body.ifNoneMatchEtag, key: body.ifUnchangedKey };
}

// The short way. Returns the "nothing changed" answer, or null: take the long way.
async function answerMfgUnchanged(db, request, session, body) {
  const sent = unchangedKeyRequest(request, session, body);
  if (!sent) return null;
  const minute36 = unchangedKeyLiveMinute(sent.key);
  if (!minute36) return null;
  const req = (body.rowSync && typeof body.rowSync === 'object' && !Array.isArray(body.rowSync)) ? body.rowSync : null;
  // A comparison result rides on this read: the whole read notes it.
  if (req && req.auditResult && typeof req.auditResult === 'object') return null;
  const noTrails = body.noTrails === true;
  try {
    // One batch, so one moment: the head row, the document's own `updatedAt`, the index line, the overlay's inputs.
    const res = await db.batch([...rowsGlanceStmts(db), rowMetaStmt(db), ...mfgOverlayStmts(db)]);
    const rowsAt = i => ((res && res[i] && Array.isArray(res[i].results)) ? res[i].results : null);
    if (!res || res.length !== 6 || [0, 1, 2, 3, 4, 5].some(i => !rowsAt(i))) return null;
    const head = rowsGlanceOf(rowsAt(0)[0], rowsAt(1)[0]);
    if (!head) return null;
    const meta = rowMetaOf(rowsAt(2)[0]);
    let keyed = null;
    if (!req && !noTrails) keyed = { mode: null, docTs: '', hasReq: false, noTrails: false };
    else if (!req) keyed = { mode: meta ? meta.mode : null, docTs: '', hasReq: false, noTrails };
    else if (meta) keyed = { mode: meta.mode, docTs: meta.doc_ts, hasReq: true, noTrails };
    if (!keyed) return null;
    const base = await mfgUnchangedBase(session, head, keyed, mfgOverlayInputsOf(rowsAt(3), rowsAt(4), rowsAt(5)));
    if ((await mfgUnchangedKeyFor(base, sent.etag, minute36)) !== sent.key) return null;
    // From here the answer is the whole read's "nothing changed", field for field.
    const resp = { ok: true, edge: true, deltaSyncV1: true, notModified: true, etag: sent.etag, updatedAt: head.docUpdatedAt };
    const elide = Boolean(keyed.noTrails && rowSyncElides(meta));
    if (keyed.hasReq && rowSyncServing(meta)) {
      resp.rowSyncV1 = true;
      resp.rowSync = { epoch: meta.epoch, rev: meta.rev, scope: sessionScopeSig(session, [String(DEPLOYED_SHELL_VER || ''), elide ? 1 : 0]) };
    }
    if (elide) resp.trailsOnDemand = true;
    // The same key again, never a newer one: its age keeps counting from the whole read that issued it.
    resp.unchangedKey = sent.key;
    return resp;
  } catch (err) {
    console.error(`[sync] "nothing changed" could not be answered the short way: ${String((err && err.message) || err).slice(0, 200)}`);
    return null;
  }
}

// The long way's half: the key for the answer it is about to give (`etag`), or null when this answer is not one to
// issue a key for (a document at the head, a demo or build read, an overlay input that could not be read, an index
// that could not be brought in line). `row` as readEdgeKvDoc returned it, `shaped` from shapeMfgStoreRead, `ovl` the
// overlay inputs the answer was built with.
async function issueMfgUnchangedKey(request, session, body, row, shaped, ovl, etag) {
  try {
    if (!row || !row.rowsMaster || !row.commit || row.rowsDamaged || !shaped || !shaped.keyed || !ovl || !ovl.whole || !etag) return null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    if (!session || session.build_ticket || isDemoHeader(request)) return null;
    const head = { commit: row.commit, stamp: String(row.updated_at || ''), rev: Number(row.rev || 0) };
    const base = await mfgUnchangedBase(session, head, shaped.keyed, { arRows: ovl.arRows, wsRow: ovl.wsRow, uRows: ovl.uRows });
    return { base, key: await mfgUnchangedKeyFor(base, etag, unchangedKeyMinute()) };
  } catch (err) {
    console.error(`[sync] no "nothing changed" key issued: ${String((err && err.message) || err).slice(0, 200)}`);
    return null;
  }
}

// The long way checking the short one. The device sent a key and an etag, and the whole read found another etag. If
// that key is still the one these inputs give for the etag the device sent, the short way would have answered
// "nothing changed" for a document that is not the device's: something the answer depends on is missing from the key.
// (A key past its age is checked too; the short way had simply stopped honouring it.)
export async function noteUnchangedKeyMiss(body, issued, etag) {
  try {
    if (!issued || !body || typeof body.ifUnchangedKey !== 'string' || typeof body.ifNoneMatchEtag !== 'string') return false;
    const m = MFG_UNCHANGED_KEY_RE.exec(body.ifUnchangedKey);
    if (!m || !body.ifNoneMatchEtag || body.ifNoneMatchEtag === etag) return false;
    if ((await mfgUnchangedKeyFor(issued.base, body.ifNoneMatchEtag, m[1])) !== body.ifUnchangedKey) return false;
    console.error(`[sync] a "nothing changed" key held for a document that changed (key ${body.ifUnchangedKey}, etag ${body.ifNoneMatchEtag} -> ${etag})`);
    return true;
  } catch (_) {
    return false;
  }
}

// Row sync and lighter entries (functions/_lib/row_sync.js), applied to one read of the Manufacturing store: the GET
// answer and the "someone saved before you" answers. A device opts in per request (`rowSync`, `noTrails`); a request
// without them gets exactly the answer it got before. `storedDoc` is the document as read (its keyed row sets
// untouched by the overlay), `scopedDoc` the same document scoped for the session.
//   doc       what to hash and, when `wantDocs`, to send (the scoped document; live entries without edit history
//             when the device asked for that and the cloud's mode allows it)
//   fields    extra answer fields (rowSyncV1, rowSync, rowAuditNoted, trailsOnDemand, storeChars)
//   delta     the partial answer, or null when the device must take the whole document
//   anchor    { epoch, rev, scope } while partial answers are on and the index describes this read: all a "nothing
//             changed" answer needs
// Two steps. shapeMfgStoreRead brings the index in line and decides what travels; completeMfgStoreShape, called
// only for an answer that carries entries, works out the digests the device checks its copy against and the partial
// answer. A "nothing changed" answer skips the second step and its pass over every entry.
//   keyed     what of the index line this answer was built from ({ mode, docTs, hasReq, noTrails }), for the
//             "nothing changed" key (issueMfgUnchangedKey); null when the answer is not one to issue a key for
async function shapeMfgStoreRead(db, request, session, body, storedDoc, scopedDoc, headRow) {
  const out = { doc: scopedDoc, fields: {}, delta: null, wantDocs: true, anchor: null, plan: null, keyed: null };
  const req = (body && body.rowSync && typeof body.rowSync === 'object' && !Array.isArray(body.rowSync)) ? body.rowSync : null;
  const noTrails = Boolean(body && body.noTrails === true);
  if (!headRow || !scopedDoc || typeof scopedDoc !== 'object') return out;
  if (isDemoHeader(request) || (session && session.build_ticket)) return out;
  if (!req && !noTrails) {
    // Answered as before row sync: nothing of the index line is read.
    out.keyed = { mode: null, docTs: '', hasReq: false, noTrails: false };
    return out;
  }
  const seesAll = isOwnerOrFullGroupSession(session);
  const reqRev = (req && Number.isInteger(req.rev) && req.rev >= 0) ? req.rev : null;
  let cur = null;
  let meta = null;
  let metaKnown = false;
  try {
    // A whole-store seat is cut off at the limit on every changed line. Any other seat's lines are read well past
    // it and the limit is applied later to what the seat is actually sent (completeMfgStoreShape): whether it gets a
    // partial answer must not depend on how much other companies changed.
    if (req && headRow.partsInStep !== false) {
      cur = await ensureRowIndexCurrent(db, storedDoc, headRow, reqRev, seesAll ? ROW_SYNC_MAX_DELTA_ROWS : ROW_SYNC_SCOPED_SCAN_ROWS);
    }
  } catch (err) {
    console.error(`[row-sync] index unavailable: ${String((err && err.message) || err).slice(0, 200)}`);
    cur = null;
  }
  try {
    meta = (cur && cur.meta) ? cur.meta : await readRowMeta(db);
    metaKnown = true;
  } catch (_) {}
  // The store's switch (store_row_meta.mode) could not be read: answer as before row sync, history included.
  if (!metaKnown) return out;
  const elide = noTrails && rowSyncElides(meta);
  // A device that asked of the index gets a key only when the index was found describing this read (`cur`): the
  // key then carries the index's anchor, and holds only while the index line still carries it.
  if (!req || (cur && cur.meta)) {
    out.keyed = { mode: meta ? meta.mode : null, docTs: req ? cur.meta.doc_ts : '', hasReq: Boolean(req), noTrails };
  }
  if (elide) {
    out.doc = elideTrailsInDoc(scopedDoc, (k, r) => k === 'attendance' && attendanceRowTravelsWhole(r));
    out.fields.trailsOnDemand = true;
  }
  // The size of the whole store, every company's entries included: for seats that see the whole store only.
  if (seesAll) out.fields.storeChars = String(headRow.payload_json || '').length;
  if (!req || !cur || !cur.meta) return out;
  try {
    if (req.auditResult && typeof req.auditResult === 'object') {
      // One failed comparison switches partial answers off for every device and enough clean ones end the
      // comparisons, so only a seat that sees the whole store is believed. Any other seat's report is dropped.
      if (seesAll) {
        await noteRowAuditResult(db, req.auditResult, cur.meta);
        if (rowAuditReportCounts(req.auditResult) && String(req.auditResult.epoch || '') === cur.meta.epoch) cur.meta.audit_bad += 1;
      }
      // The device keeps handing its result in until it sees this.
      out.fields.rowAuditNoted = true;
    }
  } catch (_) {}
  if (!rowSyncServing(cur.meta)) return out;
  // The seat's scope and how its entries are sent (this deploy's rules, history left out or not): a copy made under
  // another of these is answered with the whole document.
  const sig = sessionScopeSig(session, [String(DEPLOYED_SHELL_VER || ''), elide ? 1 : 0]);
  out.anchor = { epoch: cur.meta.epoch, rev: cur.meta.rev, scope: sig };
  out.plan = { req, reqRev, cur, sig, seesAll, session };
  return out;
}

// Step two of shapeMfgStoreRead, for an answer that carries entries (a whole document or a partial answer).
function completeMfgStoreShape(out) {
  const plan = out && out.plan;
  if (!plan) return out;
  out.plan = null;
  try {
    const { req, reqRev, cur, sig, seesAll, session } = plan;
    const sums = rowSumsOf(out.doc);
    if (!sums.exact) {
      // A copy keyed by id cannot stand for a document holding an entry without an id or two with one id.
      console.error('[row-sync] not offered: a row set holds an entry without an id or a repeated id');
      out.anchor = null;
      return out;
    }
    const nowEtags = topEtagsOf(out.doc);
    const canDelta = Boolean(
      reqRev !== null && cur.changed
      && String(req.epoch || '') === cur.meta.epoch
      && String(req.scope || '') === sig
      && reqRev >= cur.meta.floor_rev && reqRev <= cur.meta.rev
      && req.topEtags && typeof req.topEtags === 'object' && !Array.isArray(req.topEtags)
    );
    const couldSee = seesAll ? null : (kind, table, stub) => (
      kind === 'kioskPunches' ? scopedSeatSeesKioskPunch(session, stub) : scopedSeatSeesCrRow(session, table, stub)
    );
    let delta = canDelta ? buildRowDelta(out.doc, cur.changed, req.topEtags, reqRev, nowEtags, couldSee) : null;
    // More than the limit of the seat's own entries changed: the whole document is the lighter answer.
    if (delta && delta.size > ROW_SYNC_MAX_DELTA_ROWS) delta = null;
    out.fields.rowSyncV1 = true;
    out.fields.rowSync = {
      epoch: cur.meta.epoch,
      rev: cur.meta.rev,
      scope: sig,
      sums: sums.sums,
      topEtags: nowEtags,
      // Only a seat that sees the whole store is asked to compare (its report is the only one believed).
      auditAfter: (seesAll && cur.meta.audit_ok < ROW_SYNC_AUDIT_TARGET) ? ROW_SYNC_AUDIT_AFTER : 0
    };
    out.delta = delta;
    out.wantDocs = !delta || (req.audit === true && seesAll);
  } catch (err) {
    console.error(`[row-sync] read shaping failed: ${String((err && err.message) || err).slice(0, 200)}`);
    delete out.fields.rowSyncV1;
    delete out.fields.rowSync;
    out.anchor = null;
    out.delta = null;
    out.wantDocs = true;
  }
  return out;
}

// The device tells a seeded attendance entry bloated by the shift backfill from a real one by its edit history
// (isShiftBackfillBloatedSeedAttRow, the same test in isabi-app js/app.js), and throws the bloated ones away. So an
// attendance entry keeps its history on the way to a device whenever the test would answer differently without it:
// the device then decides about every entry exactly as it did when all history travelled.
function attendanceRowTravelsWhole(r) {
  return isShiftBackfillBloatedSeedAttRow(r) || isShiftBackfillBloatedSeedAttRow(withoutTrail(r));
}

// The "someone saved before you" answer for the Manufacturing store, whole or partial as the device asked.
async function mfgConflictReply(db, request, session, body, pKey, storedDoc, headRow, headTs, unreadable) {
  const scoped = scopeStoreDocForSession(storedDoc, session);
  const shaped = (headRow && !unreadable) ? completeMfgStoreShape(await shapeMfgStoreRead(db, request, session, body, storedDoc, scoped, headRow)) : null;
  const resp = { ok: true, conflict: true, deltaSyncV1: true, updatedAt: headTs };
  if (shaped) Object.assign(resp, shaped.fields);
  if (shaped && shaped.delta) resp.rowDelta = shaped.delta;
  if (!shaped || shaped.wantDocs) resp.docs = { [pKey]: shaped ? shaped.doc : scoped };
  if (unreadable) resp.storeUnreadable = true;
  return resp;
}

export async function handleSync(request, env, session, body, _ctx) {
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Database unavailable' }, 503);
  const isSyncReadOp = request.method === 'GET' || (body && (body.op === 'get_mfg' || body.op === 'get_control'));
  if (!isSyncReadOp && isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  }
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  const docKey = String((body && body.doc) || 'mfg_web_store');
  const patchDocKeys = (body && body.op === 'patch' && body.patch && typeof body.patch === 'object') ? Object.keys(body.patch) : [];
  if (isPushOwnedDoc(docKey) || patchDocKeys.some(isPushOwnedDoc)) {
    return jsonResponse({ ok: false, error: 'Push keys and subscriptions are managed from /api/day-close-push.' }, 403);
  }
  if (isKioskOwnedDoc(docKey) || patchDocKeys.some(isKioskOwnedDoc)) {
    return jsonResponse({ ok: false, error: 'This document is managed from Kiosks, Tablet Keys.' }, 403);
  }
  if (isOwnerNoticeDoc(docKey) || patchDocKeys.some(isOwnerNoticeDoc)) {
    const noticeDoc = isOwnerNoticeDoc(docKey) ? docKey : patchDocKeys.find(isOwnerNoticeDoc);
    return jsonResponse({ ok: false, error: `Owner notice is managed from /api/${noticeDoc}.` }, 403);
  }
  if (isDeviceUnsentDoc(docKey) || patchDocKeys.some(isDeviceUnsentDoc)) {
    return jsonResponse({ ok: false, error: 'Device reports are managed from /api/device_unsent.' }, 403);
  }
  if (isKioskOpticalDiagDoc(docKey) || patchDocKeys.some(isKioskOpticalDiagDoc)) {
    return jsonResponse({ ok: false, error: 'Station optical diagnostics are managed from /api/kiosk_optical_diag.' }, 400);
  }
  if (
    body &&
    body.op === 'patch' &&
    (docKey === 'work_schedules' || docKey === 'geo_config' || patchDocKeys.some(pk => pk === 'work_schedules' || pk === 'geo_config'))
  ) {
    return jsonResponse({ ok: false, error: 'Direct /api/sync patch on work_schedules or geo_config is not allowed; use the dedicated endpoint.' }, 403);
  }

  if (request.method === 'GET' || (body && (body.op === 'get_mfg' || body.op === 'get' || body.op === 'get_control'))) {
    const targetKey = body && body.op === 'get_control' ? 'control_store' : docKey;
    if (targetKey !== 'mfg_web_store' && !isOwnerOrFullGroupSession(session)) {
      return jsonResponse({ ok: false, error: 'Owner permissions required for control store.' }, 403);
    }
    if (targetKey === 'mfg_web_store') {
      // "Nothing changed", from the head row and a few small reads (answerMfgUnchanged). Null: the whole read below.
      const unchanged = await answerMfgUnchanged(env.DB, request, session, body);
      if (unchanged) return jsonResponse(unchanged);
    }
    const row = await readEdgeKvDoc(env.DB, targetKey);
    // A stored document that does not parse (torn __part_ rows, incident 2026-11-13) is flagged, never passed off
    // as an empty store: scripts check `storeUnreadable` and refuse to write back. The document stays `{}` so a
    // browser holding the full store still syncs; only an Owner / full-group save may rewrite it (patch below).
    const parsedRow = parseStoredKvDoc(row);
    const rawDocObj = parsedRow.obj;
    const storeUnreadable = parsedRow.unreadable || (!row && await hasOrphanKvParts(env.DB, targetKey));
    if (storeUnreadable) {
      console.error(`[sync] ${targetKey} is unreadable (${row ? String(row.payload_json || '').length + ' chars stitched' : 'parts without a head row'})`);
    }
    if (row && row.updated_at && !rawDocObj.updatedAt) rawDocObj.updatedAt = row.updated_at;
    let overlayInputs = null;
    if (targetKey === 'mfg_web_store') {
      overlayInputs = await readMfgOverlayInputs(env.DB);
      await overlayCanonicalSubStoresOnMfgDoc(env.DB, rawDocObj, overlayInputs);
      capMinShellVerForRead(rawDocObj);
    }
    // The floor a push from this device must meet now (the one the 426 check below applies), told to every seat on every
    // whole read (documents or a row delta): the stored minSyncShellVer alone can sit under MIN_SYNC_SHELL_VER (Users &
    // Security, Cloud Sync Floor row). A "nothing changed" answer, either way, carries no new field: the short way must
    // stay the whole read's answer field for field and cannot know the stored floor; the device keeps the last floor.
    const enforcedSyncFloor = (targetKey === 'mfg_web_store' && !storeUnreadable) ? effectiveMinSyncShellVerForDoc(rawDocObj) : '';
    const scopedDocObj = targetKey === 'mfg_web_store' ? scopeStoreDocForSession(rawDocObj, session) : rawDocObj;
    const shaped = (targetKey === 'mfg_web_store' && row && !storeUnreadable)
      ? await shapeMfgStoreRead(env.DB, request, session, body, rawDocObj, scopedDocObj, row)
      : null;
    const docObj = shaped ? shaped.doc : scopedDocObj;
    const etag = await computeSyncDocEtag(docObj);
    // The key a device sends back with this etag to be told "nothing changed" the short way (null: none issued).
    const issuedKey = shaped ? await issueMfgUnchangedKey(request, session, body, row, shaped, overlayInputs, etag) : null;
    if (
      targetKey === 'mfg_web_store' &&
      !storeUnreadable &&
      body &&
      typeof body.ifNoneMatchEtag === 'string' &&
      body.ifNoneMatchEtag &&
      body.ifNoneMatchEtag === etag
    ) {
      const notModResp = {
        ok: true,
        edge: true,
        deltaSyncV1: true,
        notModified: true,
        etag,
        updatedAt: String((docObj && docObj.updatedAt) || (row && row.updated_at) || '')
      };
      // Nothing this seat can see changed. The revision still moves on (other companies' entries), so the device is
      // told where the index stands and keeps asking from there.
      if (shaped && shaped.anchor) {
        notModResp.rowSyncV1 = true;
        notModResp.rowSync = shaped.anchor;
      }
      if (shaped && shaped.fields.trailsOnDemand) notModResp.trailsOnDemand = true;
      if (shaped && shaped.fields.rowAuditNoted) notModResp.rowAuditNoted = true;
      if (issuedKey) notModResp.unchangedKey = issuedKey.key;
      return jsonResponse(notModResp);
    }
    if (issuedKey) await noteUnchangedKeyMiss(body, issuedKey, etag);
    if (shaped) completeMfgStoreShape(shaped);
    const getResp = {
      ok: true,
      edge: true,
      deltaSyncV1: true,
      etag,
      updatedAt: String((row && row.updated_at) || (docObj && docObj.updatedAt) || '')
    };
    if (shaped) Object.assign(getResp, shaped.fields);
    if (enforcedSyncFloor) getResp.minSyncShellVer = enforcedSyncFloor;
    if (shaped && shaped.delta) getResp.rowDelta = shaped.delta;
    if (!shaped || shaped.wantDocs) getResp.docs = { [targetKey]: docObj };
    if (storeUnreadable) getResp.storeUnreadable = true;
    if (issuedKey) getResp.unchangedKey = issuedKey.key;
    return jsonResponse(getResp);
  }

  if (body && body.op === 'patch' && body.patch && typeof body.patch === 'object') {
    const patchKeys = Object.keys(body.patch);
    const pKey = patchKeys[0] || docKey;
    if ((pKey !== 'mfg_web_store' || patchKeys.some(pk => pk !== 'mfg_web_store')) && !isOwnerOrFullGroupSession(session)) {
      return jsonResponse({ ok: false, error: 'Owner permissions required for control store.' }, 403);
    }
    // Non-browser CLI build tickets remain exempt; all user sessions require X-ISABI-Shell >= floor.
    if (!(session && session.build_ticket)) {
      const shChk = checkRequestShellVer(request);
      if (!shChk.ok) return shChk.response;
    }
    const rawPatchDoc = body.patch[pKey];
    const incomingDoc = (rawPatchDoc && typeof rawPatchDoc === 'object')
      ? JSON.parse(JSON.stringify(rawPatchDoc))
      : {};
    delete incomingDoc._scopedForSession;
    const rawTruncMap = (incomingDoc._truncatedCrTables && typeof incomingDoc._truncatedCrTables === 'object' && !Array.isArray(incomingDoc._truncatedCrTables))
      ? incomingDoc._truncatedCrTables
      : null;
    delete incomingDoc._truncatedCrTables;
    if (pKey === 'mfg_web_store') {
      const rawVer = incomingDoc && incomingDoc.minShellVer !== undefined && incomingDoc.minShellVer !== null
        ? String(incomingDoc.minShellVer).trim()
        : '';
      const minSyncVer = effectiveMinSyncShellVer();
      if (!SHELL_VER_RE.test(rawVer) || compareShellVer(rawVer, minSyncVer) < 0) {
        return jsonResponse({
          ok: false,
          code: 'shell_outdated',
          minSyncShellVer: minSyncVer,
          receivedShellVer: rawVer,
          error: `App update required (v${minSyncVer}+) before syncing.`
        }, 426);
      }
    }
    const expectedTs = String(body.ifMatchUpdatedAt || '');
    const isDeltaPatch = Boolean(incomingDoc && incomingDoc._deltaPatch);
    if (isDeltaPatch && pKey !== 'mfg_web_store') {
      return jsonResponse({
        ok: false,
        code: 'delta_unsupported_doc',
        error: 'Delta sync patch is only supported for mfg_web_store.'
      }, 400);
    }
    if (isDeltaPatch && !expectedTs) {
      return jsonResponse({
        ok: false,
        code: 'delta_requires_if_match',
        error: 'Delta sync patch requires ifMatchUpdatedAt.'
      }, 400);
    }
    // Old seed ids as the browser sent them, before the RLS merge adds stored rows (counted once the write lands).
    const legacyCandidates = pKey === 'mfg_web_store' ? collectLegacyCandidates(incomingDoc) : null;
    // Manufacturing positional ids: reads the browser's report and removes it from the document before any
    // write, so `_legacyPosUpgrades` is never stored (taken from every patch key, counted only for the store).
    const mfgLegacySignals = takeMfgLegacySignals(incomingDoc);

    const currentRow = await readEdgeKvDoc(env.DB, pKey);
    const currentTs = currentRow ? String(currentRow.updated_at || '') : '';

    const currentParsed = parseStoredKvDoc(currentRow);

    if (pKey === 'mfg_web_store' && !(session && session.build_ticket) && !currentParsed.unreadable) {
      const docMinSyncVer = effectiveMinSyncShellVerForDoc(currentParsed.obj);
      const hdrVer = String((request && request.headers && request.headers.get('X-ISABI-Shell')) || '').trim();
      const incVer = incomingDoc && incomingDoc.minShellVer !== undefined && incomingDoc.minShellVer !== null
        ? String(incomingDoc.minShellVer).trim()
        : '';
      let badVer = null;
      if (!SHELL_VER_RE.test(hdrVer) || compareShellVer(hdrVer, docMinSyncVer) < 0) badVer = hdrVer;
      else if (!SHELL_VER_RE.test(incVer) || compareShellVer(incVer, docMinSyncVer) < 0) badVer = incVer;
      if (badVer !== null) {
        return jsonResponse({
          ok: false,
          code: 'shell_outdated',
          minSyncShellVer: docMinSyncVer,
          receivedShellVer: badVer,
          error: `App update required (v${docMinSyncVer}+) before syncing.`
        }, 426);
      }
    }

    if (expectedTs && currentTs && expectedTs !== currentTs) {
      const rawFresh = currentParsed.obj;
      if (pKey === 'mfg_web_store') {
        await overlayCanonicalSubStoresOnMfgDoc(env.DB, rawFresh);
        capMinShellVerForRead(rawFresh);
        return jsonResponse(await mfgConflictReply(env.DB, request, session, body, pKey, rawFresh, currentRow, currentTs, currentParsed.unreadable));
      }
      const conflictResp = { ok: true, conflict: true, deltaSyncV1: true, updatedAt: currentTs, docs: { [pKey]: rawFresh } };
      if (currentParsed.unreadable) conflictResp.storeUnreadable = true;
      return jsonResponse(conflictResp);
    }

    // An unreadable store can only be rewritten by a session that sees the whole store (Owner / full group). A
    // company-scoped seat would otherwise turn its own slice into the whole document: the row-level guard keeps other
    // companies' rows from the previous document, and an unreadable one has none. The browser keeps its changes and
    // retries (`Cloud read-only (503)`), and goes through once an Owner device has saved.
    if (pKey === 'mfg_web_store' && !isOwnerOrFullGroupSession(session)
      && ((currentRow && currentParsed.unreadable) || (!currentRow && await hasOrphanKvParts(env.DB, pKey)))) {
      console.error(`[sync] refused a company-scoped save onto an unreadable ${pKey} (${String((session && session.email) || '')})`);
      return jsonResponse({ ok: false, storeUnreadable: true, error: 'The shared store is being repaired; your changes stay on this device and sync once it is.' }, 503);
    }

    if (isDeltaPatch && (!currentRow || currentParsed.unreadable)) {
      const rawFresh = currentParsed.obj;
      await overlayCanonicalSubStoresOnMfgDoc(env.DB, rawFresh);
      capMinShellVerForRead(rawFresh);
      const freshDoc = scopeStoreDocForSession(rawFresh, session);
      const conflictResp = { ok: true, conflict: true, deltaSyncV1: true, updatedAt: currentTs, docs: { [pKey]: freshDoc } };
      if (currentParsed.unreadable) conflictResp.storeUnreadable = true;
      return jsonResponse(conflictResp);
    }

    // Row sync, writer side: hashes of the entries as stored, taken before any guard touches the document and only
    // while the row index describes exactly this document (row_sync.js). Never a reason to refuse the save.
    let rowIdxBegun = null;
    if (pKey === 'mfg_web_store' && currentRow && !currentParsed.unreadable && currentRow.partsInStep !== false) {
      try {
        rowIdxBegun = await beginRowIndexPatch(env.DB, currentParsed.obj, currentRow);
      } catch (_) {
        rowIdxBegun = null;
      }
    }

    let prevDoc = currentRow ? (currentParsed.unreadable ? null : currentParsed.obj) : null;
    if (pKey === 'mfg_web_store') {
      prevDoc = await overlayCanonicalSubStoresOnMfgDoc(env.DB, prevDoc || {});
      // A device that no longer downloads the edit history of live entries (`noTrails`) gets the stored history put
      // back on what it sends, before any guard reads it: the guards then see what an older device would have sent.
      if (body.noTrails === true && !(session && session.build_ticket)) rehydrateTrails(incomingDoc, prevDoc);
    }
    let crSyncMeta = null;
    let patchedCrIds = null;
    if (pKey === 'mfg_web_store') {
      if (isDeltaPatch) {
        patchedCrIds = new Map();
        const rawIncCr = (incomingDoc.customRecords && typeof incomingDoc.customRecords === 'object') ? incomingDoc.customRecords : null;
        if (rawIncCr) {
          for (const [rk, rlist] of Object.entries(rawIncCr)) {
            const canonT = CR_KEY_TO_TABLE[rk] || rk;
            if ((canonT === 'attendance' || canonT === 'work_shifts') && Array.isArray(rlist) && rlist.length) {
              const pSet = patchedCrIds.get(canonT) || new Set();
              for (const item of rlist) {
                if (item && typeof item === 'object' && item.id) pSet.add(String(item.id).trim());
              }
              if (pSet.size) patchedCrIds.set(canonT, pSet);
            }
          }
        }
        expandDeltaMfgPatch(incomingDoc, prevDoc);
      } else {
        stripDeltaWireFields(incomingDoc);
        // A whole save that lists one id twice: the row-level guard below answers every listed entry, so the second
        // mention of another company's entry stored that entry twice. One entry per id before any guard reads it.
        const repeatedIn = dropRepeatedRowIds(incomingDoc);
        if (repeatedIn) console.error(`[sync] a save listed ${repeatedIn} id(s) more than once (${String((session && session.email) || '')}); the last entry of each id was kept`);
        if (incomingDoc.staffBiometrics && typeof incomingDoc.staffBiometrics === 'object') {
          incomingDoc.staffBiometrics = normalizeStaffBiometricsMap(incomingDoc.staffBiometrics, { keepInvalid: true });
        }
      }
      crSyncMeta = {};
      pruneBloatedShiftBackfillAttRows(incomingDoc, prevDoc, crSyncMeta);
      if (isOwnerOrFullGroupSession(session)) {
        if (incomingDoc.workSchedules !== undefined || (prevDoc && prevDoc.workSchedules !== undefined)) {
          incomingDoc.workSchedules = mergeWorkSchedulesDocs(prevDoc && prevDoc.workSchedules, incomingDoc.workSchedules, session, false);
          const ownWsFloorErr = checkWorkScheduleMinFloors(incomingDoc.workSchedules);
          if (ownWsFloorErr) {
            return jsonResponse({ ok: false, error: ownWsFloorErr }, 400);
          }
        }
        if (incomingDoc.staffBiometrics && typeof incomingDoc.staffBiometrics === 'object') {
          incomingDoc.staffBiometrics = normalizeStaffBiometricsMap(incomingDoc.staffBiometrics);
        }
        mergePartyHygieneStoreDoc(incomingDoc, prevDoc, session);
        if (isStrictOwnerSession(session) && Array.isArray(incomingDoc.users) && env.DB) {
          const uRowsOwn = await env.DB.prepare('SELECT id, email, seat_updated_at, payload_json FROM users ORDER BY id').all();
          const sqlByIdOwn = new Map();
          const sqlByEmOwn = new Map();
          for (const ur of (uRowsOwn.results || [])) {
            if (!ur) continue;
            const pj = safeJsonParse(ur.payload_json, {});
            const rec = { seat_updated_at: String(ur.seat_updated_at || ''), idle_lock_min: normalizeIdleLockMin(pj && pj.idle_lock_min) };
            if (ur.id) sqlByIdOwn.set(String(ur.id).trim(), rec);
            if (ur.email) sqlByEmOwn.set(String(ur.email).trim().toLowerCase(), rec);
          }
          incomingDoc.users = incomingDoc.users.map(iu => {
            if (!iu || typeof iu !== 'object') return iu;
            const hit = (iu.email && sqlByEmOwn.get(String(iu.email).trim().toLowerCase())) || (iu.id && sqlByIdOwn.get(String(iu.id).trim())) || null;
            if (hit && hit.seat_updated_at && (!iu.seat_updated_at || tsCmp(iu.seat_updated_at, hit.seat_updated_at) < 0)) {
              return Object.assign({}, iu, { idle_lock_min: hit.idle_lock_min, seat_updated_at: hit.seat_updated_at });
            }
            return iu;
          });
        } else if (!isStrictOwnerSession(session) && Array.isArray(incomingDoc.users)) {
          let sqlUsers = null;
          if (env.DB) {
            const uRows = await env.DB.prepare('SELECT id, email, payload_json FROM users ORDER BY id').all();
            sqlUsers = (uRows.results || []).map(r => hydrateUserRow(r, false, false));
          }
          const baseUsers = (sqlUsers && sqlUsers.length)
            ? sqlUsers
            : (Array.isArray(prevDoc && prevDoc.users) ? prevDoc.users : []);
          const byId = new Map();
          const byEm = new Map();
          for (const pu of baseUsers) {
            if (!pu || typeof pu !== 'object') continue;
            if (pu.id) byId.set(String(pu.id).trim(), pu);
            if (pu.email) byEm.set(String(pu.email).trim().toLowerCase(), pu);
          }
          incomingDoc.users = incomingDoc.users.map(iu => {
            if (!iu || typeof iu !== 'object') return iu;
            const hit = (iu.email && byEm.get(String(iu.email).trim().toLowerCase())) || (iu.id && byId.get(String(iu.id).trim())) || null;
            return Object.assign({}, iu, { idle_lock_min: hit ? normalizeIdleLockMin(hit.idle_lock_min) : 0 });
          });
        }
      } else {
        const syncRlsResp = await enforceSyncRlsOnStoreDoc(env.DB, incomingDoc, prevDoc, session);
        if (syncRlsResp instanceof Response) return syncRlsResp;
      }
      reconcileTruncatedAndRetiredCustomRecords(incomingDoc, prevDoc, session, rawTruncMap, crSyncMeta);
    }
    const syncAuditBlocked = [];
    if (pKey === 'mfg_web_store') {
      await enforceSyncRoleWriteLocks(env.DB, incomingDoc, prevDoc, session, syncAuditBlocked);
      if (session) await enforceGuardedWorkflowMarksOnSyncDb(env.DB, incomingDoc, prevDoc, getSessionWritePerms(session));
      for (const blkEv of syncAuditBlocked) {
        try {
          await recordGeoAuditEvent(env.DB, request, session, blkEv);
        } catch (_) {}
      }
      stripServerOwnedCustomRows(incomingDoc, prevDoc, session);
      const syncVrErr = await enforceSyncVoidReasonAndTwinGuards(env.DB, incomingDoc, prevDoc, session);
      if (syncVrErr) {
        return jsonResponse(syncVrErr, 400);
      }
      var forceMirrorByTable = new Map();
      await enforceSyncVoidActors(env.DB, incomingDoc, prevDoc, session, {
        forceMirrorByTable,
        patchedCrIds,
        prevUpdatedAt: currentTs
      });
      // Run after enforceSyncRoleWriteLocks + enforceSyncVoidActors so a stale client's outdated void on an
      // app entry (reverted to live by DB reconciliation) cannot unlock deletion of its kept_for tombstone.
      preserveLiveKeptWorkbookCopies(incomingDoc, prevDoc, session);
      holdMinShellVer(incomingDoc, prevDoc);
      holdMinSyncShellVer(incomingDoc, prevDoc, session);
      const sameNameConflict = await checkSameNameSyncPatchConflict(env.DB, incomingDoc, prevDoc);
      if (sameNameConflict) {
        return jsonResponse(sameNameConflict, 409);
      }
      const mofSyncConflict = await checkMofSyncPatchConflict(env.DB, incomingDoc, prevDoc);
      if (mofSyncConflict) {
        return jsonResponse(mofSyncConflict, 409);
      }
    }
    let newTs = String(incomingDoc.updatedAt || new Date().toISOString());
    if (newTs === currentTs) {
      const parsedMs = Date.parse(newTs);
      newTs = Number.isFinite(parsedMs) ? new Date(parsedMs + 1).toISOString() : `${newTs}.1`;
    }
    incomingDoc.updatedAt = newTs;
    // Whatever the guards of a whole save put back from the stored document, the document written holds each id
    // once. (Not on a delta save: it carries untouched tables over as stored, and an unrelated save must not be the
    // one that drops an entry from them.)
    if (pKey === 'mfg_web_store' && !isDeltaPatch) {
      const repeatedOut = dropRepeatedRowIds(incomingDoc);
      if (repeatedOut) console.error(`[sync] ${repeatedOut} repeated id(s) dropped from the document before it was stored`);
    }

    const updatedByStr = String(incomingDoc.updatedBy || (session && session.email) || '');
    const kvPayloadDoc = (pKey === 'mfg_web_store' && Array.isArray(incomingDoc.users))
      ? Object.assign({}, incomingDoc, { users: incomingDoc.users.map(redactFaceSamplesFromUserObj) })
      : incomingDoc;

    // Claim the atomic `edge_kv_store` CAS slot FIRST so concurrent CAS losers never touch relational D1 tables
    const kvPayloadJson = JSON.stringify(kvPayloadDoc);
    const kvRes = await writeEdgeKvDoc(
      env.DB,
      pKey,
      kvPayloadJson,
      newTs,
      updatedByStr,
      { exists: Boolean(currentRow), updatedAt: currentTs, docObj: pKey === 'mfg_web_store' ? kvPayloadDoc : null }
    );
    if (kvRes && kvRes.conflict) {
      const latestRow = await readEdgeKvDoc(env.DB, pKey);
      const latestParsed = parseStoredKvDoc(latestRow);
      const latestRaw = latestParsed.obj;
      const latestTs = latestRow ? String(latestRow.updated_at || '') : '';
      if (pKey === 'mfg_web_store') {
        await overlayCanonicalSubStoresOnMfgDoc(env.DB, latestRaw);
        capMinShellVerForRead(latestRaw);
        return jsonResponse(await mfgConflictReply(env.DB, request, session, body, pKey, latestRaw, latestRow, latestTs, latestParsed.unreadable));
      }
      const latestResp = {
        ok: true,
        conflict: true,
        deltaSyncV1: true,
        updatedAt: latestTs,
        docs: { [pKey]: latestRaw }
      };
      if (latestParsed.unreadable) latestResp.storeUnreadable = true;
      return jsonResponse(latestResp);
    }

    // Row sync, writer side: the index and its anchor move together now that the head row carries the new text. A
    // failure here leaves the anchor behind, which the next reader repairs from the document; it never fails the save.
    if (rowIdxBegun) {
      try {
        await finishRowIndexPatch(env.DB, rowIdxBegun, kvPayloadDoc, newTs, kvPayloadJson);
      } catch (err) {
        console.error(`[row-sync] index update failed: ${String((err && err.message) || err).slice(0, 200)}`);
      }
    }

    // Row store, while the document is the master: the document as per-entry lines, taken now (the steps below go on
    // working with the same objects) and written once the save is whole (row_store.js).
    const shadowLines = (pKey === 'mfg_web_store' && !(kvRes && kvRes.rowsMaster)) ? linesOfDoc(kvPayloadDoc) : null;

    let mirrorStats = undefined;
    if (pKey === 'mfg_web_store') {
      mirrorStats = await mirrorStoreDeltaToD1Tables(env.DB, incomingDoc, prevDoc, session, env, { forceMirrorByTable: (typeof forceMirrorByTable !== 'undefined' ? forceMirrorByTable : null) });
      if (mirrorStats && mirrorStats.error) {
        try {
          if (currentRow) {
            await writeEdgeKvDoc(env.DB, pKey, currentRow.payload_json, currentTs, '');
          } else {
            await env.DB.batch([
              env.DB.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1').bind(pKey),
              env.DB.prepare('DELETE FROM edge_kv_store WHERE doc_key LIKE ?1').bind(`${pKey}__part_%`)
            ]);
          }
        } catch (_) {}
        return jsonResponse({ ok: false, error: `Relational mirror failed: ${mirrorStats.error}` }, 500);
      }
      if (Array.isArray(incomingDoc.users)) {
        incomingDoc.users = kvPayloadDoc.users;
      }
      try {
        await auditSyncGeoMutations(env.DB, request, session, prevDoc, incomingDoc);
      } catch (_) {}
      // Who saved, from which device, and which entries the save took out (save_log.js). Never fails the save. The row
      // index revision is logged only when the index now describes exactly the text this save stored.
      try {
        let rowRevWritten = null;
        if (rowIdxBegun) {
          try {
            const m = await readRowMeta(env.DB);
            if (m && String(m.doc_ts || '').startsWith(`${newTs}|`)) rowRevWritten = m.rev;
          } catch (_) {}
        }
        await recordStoreSave(env.DB, {
          docKey: pKey,
          session,
          deviceId: body && body.device,
          shell: request.headers.get('X-ISABI-Shell') || '',
          prevTs: currentTs,
          docTs: newTs,
          rowRev: rowRevWritten,
          delta: isDeltaPatch,
          prevDoc,
          nextDoc: kvPayloadDoc
        });
      } catch (err) {
        console.error(`[save-log] ${String((err && err.message) || err).slice(0, 200)}`);
      }
    }
    if (pKey === 'mfg_web_store' && isOwnerOrFullGroupSession(session) && incomingDoc.faceSettings && typeof incomingDoc.faceSettings === 'object') {
      const pubFs = sanitizePublicFaceSettings(incomingDoc.faceSettings);
      if (pubFs) {
        try {
          await writeEdgeKvDoc(env.DB, 'face_settings', JSON.stringify(pubFs), newTs, updatedByStr);
        } catch (_) {}
      }
    }
    if (pKey === 'mfg_web_store' && isOwnerOrFullGroupSession(session) && incomingDoc.roleTabPolicies && typeof incomingDoc.roleTabPolicies === 'object') {
      try {
        await writeEdgeKvDoc(env.DB, 'role_tab_policies', JSON.stringify(incomingDoc.roleTabPolicies), newTs, updatedByStr);
      } catch (_) {}
    }
    if (legacyCandidates) {
      const legacyHitsTask = scheduleLegacyIdHits(env, _ctx, legacyCandidates, mfgLegacySignals);
      if (legacyHitsTask) await legacyHitsTask;
    }

    // Row store: the per-entry rows are brought in step with the text this save stored and compared with it. Never a
    // reason to fail the save (rows left behind are brought in step by the next one).
    if (shadowLines) await shadowAfterSave(env.DB, shadowLines, newTs, kvPayloadJson);

    const patchOut = { ok: true, edge: true, deltaSyncV1: true, updatedAt: newTs };
    if (body.awaitMirror === true && mirrorStats) patchOut.mirrorStats = mirrorStats;
    if (crSyncMeta && crSyncMeta.retiredDropped) patchOut.retiredDropped = crSyncMeta.retiredDropped;
    return jsonResponse(patchOut);
  }

  if (docKey !== 'mfg_web_store' && !isOwnerOrFullGroupSession(session)) {
    return jsonResponse({ ok: false, error: 'Owner permissions required for non-store documents.' }, 403);
  }
  if (!(session && session.build_ticket)) {
    const shChk = checkRequestShellVer(request);
    if (!shChk.ok) return shChk.response;
  }
  return jsonResponse({ ok: false, error: 'Unsupported sync operation' }, 400);
}

async function purgePhoneScanR2Pages(env, pagesJsonRaw) {
  if (!env || !env.BUCKET || !pagesJsonRaw) return;
  const pages = safeJsonParse(pagesJsonRaw, []);
  if (!Array.isArray(pages)) return;
  for (const pg of pages) {
    if (pg && pg.r2Key) {
      try { await env.BUCKET.delete(String(pg.r2Key)); } catch (_) {}
    }
  }
}

// ID renewal requests (Staff IDs & Permits Vault, WhatsApp link to one staff member).
// A renewal link is an id_card phone-scan session that lives longer than the 10-minute desktop QR,
// can only upload (an unauthenticated GET never returns photos or fields), takes one submission,
// and is read, listed and closed only by HR seats of the staff member's company.
export const ID_RENEWAL_LINK_TTL_MS = 72 * 3600 * 1000;
export const ID_RENEWAL_REVIEW_KEEP_MS = 14 * 24 * 3600 * 1000;
export const ID_RENEWAL_SCAN_LIMIT = 6;
// An unanswered link stays listed (as expired) this long after it closes, so HR sees it lapsed.
export const ID_RENEWAL_EXPIRED_KEEP_MS = 7 * 24 * 3600 * 1000;
const ID_RENEWAL_DOC_KINDS = new Set(['id_card', 'work_permit', 'residency', 'driving_licence', 'health_card', 'missing_id']);
const ID_RENEWAL_LANGS = new Set(['en', 'ar', 'fr']);

function isIdRenewalMeta(meta) {
  return Boolean(meta && meta.mode === 'id_card' && meta.renewal === true);
}

function idRenewalSeatSeesCompany(session, company) {
  const co = String(company || '').trim();
  if (!co) return false;
  if (isOwnerOrFullGroupSession(session)) return true;
  return Boolean(canAccessCompany(session, co));
}

function idRenewalPublicView(row, meta, nowMs) {
  const isConsumed = Boolean(meta.consumed || row.status === 'consumed');
  const isExpired = Boolean(!meta.submitted && meta.expiresAtMs && nowMs > Number(meta.expiresAtMs));
  let status = String(row.status || 'waiting');
  if (isConsumed) status = 'consumed';
  else if (meta.submitted) status = 'submitted';
  else if (isExpired) status = 'expired';
  return {
    sid: row.sid,
    status,
    mode: 'id_card',
    renewal: true,
    docKind: String(meta.docKind || ''),
    lang: String(meta.lang || ''),
    consumed: isConsumed,
    expired: isExpired,
    submitted: Boolean(meta.submitted),
    scansUsed: Number(meta.scansUsed || 0),
    expiresAtMs: Number(meta.expiresAtMs || 0),
    pages: [],
    extracted: null,
    ts: Math.floor(Number(row.updated_ms || nowMs) / 1000)
  };
}

function idRenewalHrSummary(row, meta, nowMs) {
  const pub = idRenewalPublicView(row, meta, nowMs);
  return {
    sid: row.sid,
    staffId: String(meta.staffId || ''),
    company: String(meta.company || ''),
    docKind: pub.docKind,
    lang: pub.lang,
    status: pub.status,
    createdAtMs: Number(meta.createdAtMs || 0),
    expiresAtMs: Number(meta.expiresAtMs || 0),
    submittedAtMs: Number(meta.submittedAtMs || 0),
    createdBy: String(meta.createdBy || '')
  };
}

async function deleteIdRenewalRow(env, row) {
  if (row && row.pages_json) await purgePhoneScanR2Pages(env, row.pages_json);
  await env.DB.prepare('DELETE FROM phone_scan_sessions WHERE sid = ?1').bind(String(row.sid)).run();
}

async function handleIdRenewalHrOp(env, opKind, body, session, request) {
  if (!session || isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Authenticated session required.' }, 401);
  }
  const needWrite = opKind !== 'list_renewals' && opKind !== 'fetch_renewal';
  if (!canSessionAccessHrIds(session, needWrite ? 'write' : 'read')) {
    return jsonResponse({ ok: false, error: 'Role permission: unauthorized staff identity access.' }, 403);
  }
  const nowMs = Date.now();
  if (opKind === 'list_renewals') {
    // Renewal rows are few (each is purged on close or at purgeAtMs), so read them all, filter by the seat's
    // companies, then cap with photos waiting for review first: another company's rows never crowd a seat out.
    const res = await env.DB.prepare(
      `SELECT sid, status, meta_json, updated_ms FROM phone_scan_sessions
       WHERE json_extract(meta_json, '$.renewal') = 1 ORDER BY updated_ms DESC LIMIT 20000`
    ).all();
    const items = [];
    for (const row of (res.results || [])) {
      const meta = safeJsonParse(row.meta_json, {}) || {};
      if (!isIdRenewalMeta(meta) || !idRenewalSeatSeesCompany(session, meta.company)) continue;
      items.push(idRenewalHrSummary(row, meta, nowMs));
    }
    items.sort((a, b) => ((b.status === 'submitted') - (a.status === 'submitted'))
      || ((b.submittedAtMs || b.createdAtMs || 0) - (a.submittedAtMs || a.createdAtMs || 0)));
    return jsonResponse({ ok: true, items: items.slice(0, 500) });
  }
  const sid = String((body && body.sid) || '').trim().slice(0, 64);
  if (!sid) return jsonResponse({ ok: false, error: 'Missing session id' }, 400);
  const row = await env.DB.prepare('SELECT * FROM phone_scan_sessions WHERE sid = ?1').bind(sid).first();
  const meta = row ? (safeJsonParse(row.meta_json, {}) || {}) : {};
  if (!row || !isIdRenewalMeta(meta) || !idRenewalSeatSeesCompany(session, meta.company)) {
    return jsonResponse({ ok: false, error: 'Renewal request not found.' }, 404);
  }
  if (opKind === 'close_renewal') {
    await deleteIdRenewalRow(env, row);
    return jsonResponse({ ok: true, closed: true });
  }
  // fetch_renewal: the photos and fields the staff member sent, for HR review only.
  if (!meta.submitted) {
    return jsonResponse({ ok: true, renewal: idRenewalHrSummary(row, meta, nowMs), pages: [], storedPages: 0, readFailed: false, writing: false, extracted: null });
  }
  const pages = safeJsonParse(row.pages_json, []);
  const outPages = [];
  let storedPages = 0;
  let readFailed = false;
  if (Array.isArray(pages)) {
    for (const pg of pages) {
      if (!pg) continue;
      storedPages++;
      let dataUrl = pg.dataUrl || '';
      if (!dataUrl && pg.r2Key && env.BUCKET) {
        try {
          const obj = await env.BUCKET.get(String(pg.r2Key));
          if (obj) dataUrl = await obj.text();
        } catch (_) {}
      }
      if (dataUrl) outPages.push({ id: String(pg.id || ''), side: pg.side === 'back' ? 'back' : 'front', mimeType: String(pg.mimeType || 'image/jpeg'), dataUrl });
      else readFailed = true;
    }
  }
  // storedPages / readFailed let the client tell "no photo was ever stored" (safe to close) from "a stored
  // photo could not be read right now" (keep the request; never purge photos HR has not received).
  // writing: the submission is claimed but its photos are still being stored (status turns id_ready at the end).
  const writing = String(row.status || '') !== 'id_ready';
  return jsonResponse({ ok: true, renewal: idRenewalHrSummary(row, meta, nowMs), pages: outPages, storedPages, readFailed, writing, extracted: meta.extracted || null });
}

async function handleIdRenewalInit(env, body, session, request, sid, tok, nowMs) {
  if (!session || isDemoHeader(request)) {
    return jsonResponse({ ok: false, error: 'Authenticated session required to send a renewal request.' }, 401);
  }
  if (!canSessionAccessHrIds(session, 'write')) {
    return jsonResponse({ ok: false, error: 'Role permission: unauthorized staff identity request.' }, 403);
  }
  const reqCo = String((body && body.company) || '').trim().slice(0, 80);
  if (!reqCo || /^all$/i.test(reqCo) || !idRenewalSeatSeesCompany(session, reqCo)) {
    return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity scope.' }, 403);
  }
  const staffId = String((body && body.staffId) || '').trim().slice(0, 80);
  if (!staffId) return jsonResponse({ ok: false, error: 'Missing staff member.' }, 400);
  if (sid.length < 12 || tok.length < 20) {
    return jsonResponse({ ok: false, error: 'Renewal link id or key too short.' }, 400);
  }
  const docKindRaw = String((body && body.docKind) || 'id_card').trim().toLowerCase();
  const docKind = ID_RENEWAL_DOC_KINDS.has(docKindRaw) ? docKindRaw : 'id_card';
  const langRaw = String((body && body.lang) || 'en').trim().toLowerCase();
  const lang = ID_RENEWAL_LANGS.has(langRaw) ? langRaw : 'en';
  const existing = await env.DB.prepare('SELECT sid FROM phone_scan_sessions WHERE sid = ?1').bind(sid).first();
  if (existing) return jsonResponse({ ok: false, error: 'Session id already exists.' }, 409);
  // One open request per staff member and company: a request whose photos wait for review blocks a new one,
  // an unanswered one is replaced (its link stops working).
  const prior = await env.DB.prepare(
    `SELECT sid, status, pages_json, meta_json FROM phone_scan_sessions
     WHERE json_extract(meta_json, '$.renewal') = 1 AND json_extract(meta_json, '$.staffId') = ?1`
  ).bind(staffId).all();
  for (const pr of (prior.results || [])) {
    const pm = safeJsonParse(pr.meta_json, {}) || {};
    if (!isIdRenewalMeta(pm) || canonEntityKey(pm.company || '') !== canonEntityKey(reqCo)) continue;
    const prPages = safeJsonParse(pr.pages_json, []);
    const hasPhotos = Array.isArray(prPages) && prPages.length > 0;
    // A submitted request that holds no photo (a submission cut short) does not block a new request.
    if (pm.submitted && !pm.consumed && hasPhotos) {
      return jsonResponse({ ok: false, code: 'renewal_pending_review', sid: pr.sid, error: 'Photos from this staff member are waiting for review. Review them before sending a new request.' }, 409);
    }
    await deleteIdRenewalRow(env, pr);
  }
  const initMeta = {
    mode: 'id_card',
    renewal: true,
    company: reqCo,
    staffId,
    docKind,
    lang,
    createdBy: String((session && session.sub) || '').trim().slice(0, 80),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ID_RENEWAL_LINK_TTL_MS,
    purgeAtMs: nowMs + ID_RENEWAL_LINK_TTL_MS + ID_RENEWAL_EXPIRED_KEEP_MS,
    scansUsed: 0,
    consumed: false,
    consumedAtMs: 0,
    submitted: false,
    submittedAtMs: 0,
    extracted: null
  };
  await env.DB.prepare(
    `INSERT INTO phone_scan_sessions (sid, tok, status, pages_json, rtc_offer, rtc_answer, meta_json, updated_ms)
     VALUES (?1, ?2, 'waiting', '[]', '', '', ?3, ?4)`
  ).bind(sid, tok, JSON.stringify(initMeta), nowMs).run();
  return jsonResponse({ ok: true, status: 'waiting', mode: 'id_card', renewal: true, expiresAtMs: initMeta.expiresAtMs });
}

const PHONE_ID_SCALAR_KEYS = [
  'docKind', 'fullNameLatin', 'fullNameArabic', 'firstNameLatin', 'lastNameLatin',
  'firstNameArabic', 'lastNameArabic', 'fatherNameLatin', 'fatherNameArabic',
  'motherNameLatin', 'motherNameArabic', 'dob', 'birthYear', 'nationalityLatin',
  'nationalityArabic', 'idNumber', 'nssfNumber', 'gender', 'issueDate',
  'idExpiryDate', 'workPermitNumber', 'workPermitExpiryDate',
  'residencyNumber', 'residencyExpiryDate',
  'civilRegistryNumber', 'civilRegistryPlace', 'maritalStatus', 'sidesCaptured',
  'source'
];

function sanitizePhoneIdExtracted(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const k of PHONE_ID_SCALAR_KEYS) {
    if (raw[k] !== undefined && raw[k] !== null) {
      if (k === 'sidesCaptured') {
        const n = Number(raw[k]);
        if (n === 1 || n === 2) out[k] = n;
        continue;
      }
      const s = String(raw[k]).trim().slice(0, 120);
      if (s) out[k] = s;
    }
  }
  if (typeof raw.cardDataUrl === 'string' && raw.cardDataUrl.length <= 2000000
      && /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(raw.cardDataUrl)) {
    out.cardDataUrl = raw.cardDataUrl;
  }
  return out;
}

export async function verifyAndIncrementPhoneIdScan(env, rawSid, rawTok) {
  if (!env || !env.DB) return { ok: false, status: 503, code: 'db_unavailable', error: 'Database unavailable.' };
  const sid = String(rawSid || '').trim().slice(0, 64);
  const tok = String(rawTok || '').trim().slice(0, 64);
  if (!sid || !tok) return { ok: false, status: 403, code: 'missing_token', error: 'Phone scan token required.' };
  try { await getTableColumns(env.DB, 'phone_scan_sessions'); } catch (_) {}

  const nowMs = Date.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await env.DB.prepare('SELECT * FROM phone_scan_sessions WHERE sid = ?1').bind(sid).first();
    if (!row || !row.tok || row.tok !== tok) {
      return { ok: false, status: 403, code: 'invalid_token', error: 'Invalid or expired phone scan token.' };
    }
    const rawMeta = String(row.meta_json || '{}');
    const meta = safeJsonParse(rawMeta, {});
    if (!meta || meta.mode !== 'id_card') {
      return { ok: false, status: 403, code: 'wrong_mode', error: 'Token is not scoped for ID card scanning.' };
    }
    if (meta.consumed || row.status === 'consumed') {
      return { ok: false, status: 403, code: 'already_consumed', error: 'This single-use QR link has already been used.' };
    }
    if (meta.expiresAtMs && nowMs > Number(meta.expiresAtMs)) {
      return { ok: false, status: 403, code: 'expired', error: 'This single-use QR link has expired.' };
    }
    const isRenewal = isIdRenewalMeta(meta);
    if (isRenewal && meta.submitted) {
      return { ok: false, status: 403, code: 'already_submitted', error: 'This renewal link has already been used to send photos.' };
    }
    const scanLimit = isRenewal ? ID_RENEWAL_SCAN_LIMIT : 3;
    const scansUsed = Number(meta.scansUsed || 0);
    if (scansUsed >= scanLimit) {
      return { ok: false, status: 429, code: 'scan_limit_reached', error: `Maximum scan attempts (${scanLimit}) reached for this link.` };
    }
    const nextMeta = Object.assign({}, meta, { scansUsed: scansUsed + 1 });
    const nextMetaStr = JSON.stringify(nextMeta);
    const upd = await env.DB.prepare(
      `UPDATE phone_scan_sessions SET meta_json = ?1, updated_ms = ?2 WHERE sid = ?3 AND COALESCE(meta_json, '{}') = ?4`
    ).bind(nextMetaStr, nowMs, sid, rawMeta).run();
    if (upd && upd.meta && upd.meta.changes > 0) {
      return { ok: true, sid, company: String(meta.company || ''), scansUsed: scansUsed + 1 };
    }
  }
  return { ok: false, status: 409, code: 'conflict', error: 'Concurrent scan attempt; please retry.' };
}

export async function handlePhoneScan(request, env, url, body, session) {
  if (!env || !env.DB) return jsonResponse({ ok: true, found: false });
  const ipHash = await hashClientIp(request);
  const rl = await checkD1RateLimit(env, `phone-scan:${ipHash}`, 45, 60);
  if (!rl.allowed) {
    return jsonResponse({ ok: false, error: 'Phone scan rate limit exceeded.' }, 429);
  }
  try { await getTableColumns(env.DB, 'phone_scan_sessions'); } catch (_) {}
  const nowMs = Date.now();
  // Prune sessions older than 10 minutes in bounded batches, purging R2 pages BEFORE deleting each exact sid.
  // ID renewal requests are kept to their own purgeAtMs (link lifetime, then 14 days of HR review once photos arrive).
  try {
    for (let batchIdx = 0; batchIdx < 3; batchIdx++) {
      const stale = await env.DB.prepare(
        `SELECT sid, pages_json FROM phone_scan_sessions
         WHERE (COALESCE(json_extract(meta_json, '$.renewal'), 0) = 0 AND updated_ms < ?1)
            OR (json_extract(meta_json, '$.renewal') = 1 AND COALESCE(json_extract(meta_json, '$.purgeAtMs'), 0) < ?2)
         LIMIT 50`
      ).bind(nowMs - 600000, nowMs).all();
      const staleRows = stale.results || [];
      if (!staleRows.length) break;
      const staleSids = [];
      for (const sr of staleRows) {
        await purgePhoneScanR2Pages(env, sr.pages_json);
        if (sr && sr.sid) staleSids.push(String(sr.sid));
      }
      if (staleSids.length) {
        const ph = staleSids.map((_, i) => `?${i + 1}`).join(',');
        await env.DB.prepare(`DELETE FROM phone_scan_sessions WHERE sid IN (${ph})`).bind(...staleSids).run();
      }
      if (staleRows.length < 50) break;
    }
  } catch (_) {}

  if (request.method === 'GET') {
    const sid = String(url.searchParams.get('sid') || '').trim().slice(0, 64);
    const tok = String(url.searchParams.get('k') || '').trim().slice(0, 64);
    if (!sid) return jsonResponse({ ok: true, found: false });
    const row = await env.DB.prepare('SELECT * FROM phone_scan_sessions WHERE sid = ?1').bind(sid).first();
    if (!row || (row.tok && row.tok !== tok)) {
      return jsonResponse({ ok: true, found: false });
    }
    const meta = safeJsonParse(row.meta_json, {}) || {};
    if (isIdRenewalMeta(meta)) {
      // The link holder (phone) sees the request state only, never the photos or the extracted fields.
      return jsonResponse({ ok: true, found: true, session: idRenewalPublicView(row, meta, nowMs) });
    }
    const isConsumed = Boolean(meta.consumed || row.status === 'consumed');
    const isExpired = Boolean(meta.expiresAtMs && nowMs > Number(meta.expiresAtMs));
    if (meta.mode === 'id_card' && isExpired && !isConsumed && row.pages_json && row.pages_json !== '[]') {
      await purgePhoneScanR2Pages(env, row.pages_json);
      try {
        await env.DB.prepare(`UPDATE phone_scan_sessions SET pages_json = '[]', status = 'expired', updated_ms = ?1 WHERE sid = ?2`)
          .bind(nowMs, sid).run();
      } catch (_) {}
    }
    let pages = (meta.mode === 'id_card' && (isConsumed || isExpired)) ? [] : safeJsonParse(row.pages_json, []);
    // Hydrate any R2-offloaded page dataUrls
    if (env.BUCKET && Array.isArray(pages) && pages.length) {
      for (const pg of pages) {
        if (pg && pg.r2Key && !pg.dataUrl) {
          try {
            const obj = await env.BUCKET.get(pg.r2Key);
            if (obj) pg.dataUrl = await obj.text();
          } catch (_) {}
        }
      }
    }
    const sessOut = {
      sid: row.sid,
      tok: row.tok,
      status: isConsumed ? 'consumed' : (isExpired ? 'expired' : row.status),
      preset: meta && meta.preset ? String(meta.preset) : undefined,
      pages,
      rtcOffer: row.rtc_offer ? safeJsonParse(row.rtc_offer, row.rtc_offer) : undefined,
      rtcAnswer: row.rtc_answer ? safeJsonParse(row.rtc_answer, row.rtc_answer) : undefined,
      ts: Math.floor(Number(row.updated_ms || nowMs) / 1000)
    };
    if (meta && meta.mode) {
      sessOut.mode = String(meta.mode);
      sessOut.company = String(meta.company || '');
      sessOut.consumed = isConsumed;
      sessOut.expired = isExpired;
      sessOut.scansUsed = Number(meta.scansUsed || 0);
      sessOut.expiresAtMs = Number(meta.expiresAtMs || 0);
      sessOut.extracted = (isConsumed || isExpired) ? null : (meta.extracted || null);
    }
    return jsonResponse({
      ok: true,
      found: true,
      session: sessOut
    });
  }

  const sid = String((body && body.sid) || '').trim().slice(0, 64);
  const tok = String((body && (body.k || body.tok)) || '').trim().slice(0, 64);
  const opKind = String((body && body.op) || 'update').trim().toLowerCase();
  if (opKind === 'list_renewals' || opKind === 'fetch_renewal' || opKind === 'close_renewal') {
    return handleIdRenewalHrOp(env, opKind, body, session, request);
  }
  if (!sid || !tok) return jsonResponse({ ok: false, error: 'Missing session id' }, 400);
  if (opKind === 'init_id_renewal') {
    return handleIdRenewalInit(env, body, session, request, sid, tok, nowMs);
  }

  if (opKind === 'init_id_card' && (!session || isDemoHeader(request))) {
    return jsonResponse({ ok: false, error: 'Authenticated session required to initiate phone scan handoff.' }, 401);
  }
  const existing = await env.DB.prepare('SELECT * FROM phone_scan_sessions WHERE sid = ?1').bind(sid).first();
  if (!existing && (!session || isDemoHeader(request))) {
    return jsonResponse({ ok: false, error: 'Authenticated session required to initiate phone scan handoff.' }, 401);
  }
  if (existing && existing.tok !== tok) {
    return jsonResponse({ ok: false, error: 'Token mismatch' }, 403);
  }
  const existingMeta = existing ? (safeJsonParse(existing.meta_json, {}) || {}) : {};
  const existingIsRenewal = isIdRenewalMeta(existingMeta);
  if (existingIsRenewal && (opKind === 'clear' || opKind === 'consume')) {
    // Only HR closes a renewal request (close_renewal); the link holder cannot clear or consume it.
    return jsonResponse({ ok: false, error: 'Use close_renewal from an HR seat.' }, 403);
  }
  if (opKind === 'clear') {
    if (existing && existing.pages_json) {
      await purgePhoneScanR2Pages(env, existing.pages_json);
    }
    await env.DB.prepare('DELETE FROM phone_scan_sessions WHERE sid = ?1').bind(sid).run();
    return jsonResponse({ ok: true, cleared: true });
  }
  if (opKind === 'init_id_card') {
    if (!session || isDemoHeader(request)) {
      return jsonResponse({ ok: false, error: 'Authenticated session required to initiate phone scan handoff.' }, 401);
    }
    const reqCo = String((body && body.company) || '').trim().slice(0, 80);
    if (reqCo && !isOwnerOrFullGroupSession(session) && !canAccessCompany(session, reqCo) && !canAccessSentinelScope(session, reqCo)) {
      return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity scope.' }, 403);
    }
    if (!canSessionAccessHrIds(session, 'write')) {
      return jsonResponse({ ok: false, error: 'Role permission: unauthorized staff identity scan initiation.' }, 403);
    }
    if (existing) {
      return jsonResponse({ ok: false, error: 'Session id already exists.' }, 409);
    }
    const initMeta = {
      mode: 'id_card',
      company: reqCo,
      createdBy: String((session && session.sub) || '').trim().slice(0, 80),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + 600000,
      scansUsed: 0,
      consumed: false,
      consumedAtMs: 0,
      extracted: null
    };
    await env.DB.prepare(
      `INSERT INTO phone_scan_sessions (sid, tok, status, pages_json, rtc_offer, rtc_answer, meta_json, updated_ms)
       VALUES (?1, ?2, 'waiting', '[]', '', '', ?3, ?4)`
    ).bind(sid, tok, JSON.stringify(initMeta), nowMs).run();
    return jsonResponse({ ok: true, status: 'waiting', mode: 'id_card', expiresAtMs: initMeta.expiresAtMs });
  }
  if (opKind === 'consume') {
    if (!existing) return jsonResponse({ ok: false, error: 'Phone scan session not found.' }, 404);
    if (existing.pages_json) {
      await purgePhoneScanR2Pages(env, existing.pages_json);
    }
    const consumedMeta = Object.assign({}, existingMeta, {
      consumed: true,
      consumedAtMs: nowMs,
      extracted: null
    });
    await env.DB.prepare(
      `UPDATE phone_scan_sessions SET status = 'consumed', pages_json = '[]', meta_json = ?1, updated_ms = ?2 WHERE sid = ?3`
    ).bind(JSON.stringify(consumedMeta), nowMs, sid).run();
    return jsonResponse({ ok: true, consumed: true });
  }
  if (opKind === 'complete_id_card') {
    if (!existing) return jsonResponse({ ok: false, error: 'Phone scan session not found.' }, 404);
    if (existingMeta.mode !== 'id_card') {
      return jsonResponse({ ok: false, error: 'Session is not an ID card phone scan session.' }, 400);
    }
    if (existingMeta.consumed || existing.status === 'consumed') {
      return jsonResponse({ ok: false, code: 'already_consumed', error: 'This single-use QR link has already been used.' }, 403);
    }
    if (existingMeta.expiresAtMs && nowMs > Number(existingMeta.expiresAtMs)) {
      return jsonResponse({ ok: false, code: 'expired', error: 'This single-use QR link has expired.' }, 403);
    }
    if (existingIsRenewal && existingMeta.submitted) {
      return jsonResponse({ ok: false, code: 'already_submitted', error: 'This renewal link has already been used to send photos.' }, 403);
    }
    const rawExtracted = body && body.extracted;
    if (rawExtracted && typeof rawExtracted.cardDataUrl === 'string' && rawExtracted.cardDataUrl.trim()) {
      const rawCardUrl = rawExtracted.cardDataUrl.trim();
      if (rawCardUrl.length > 2000000) {
        return jsonResponse({ ok: false, error: 'ID preview exceeds 1.5 MB limit.' }, 413);
      }
      const cardChk = validateBase64MediaDataUrl(rawCardUrl, { allowPdfAndHeic: false });
      if (!cardChk.ok) {
        return jsonResponse({ ok: false, error: 'Unsupported image format for ID card preview.' }, 400);
      }
    }
    const extracted = sanitizePhoneIdExtracted(rawExtracted);
    const idPages = [];
    const safeSidId = sid.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const rawPagesIn = Array.isArray(body && body.pages)
      ? body.pages.filter(p => p && p.dataUrl).slice(0, 2)
      : [];
    const candidatePages = rawPagesIn.length
      ? rawPagesIn
      : (extracted.cardDataUrl ? [{ id: 'id-card-1', side: 'front', mimeType: 'image/jpeg', dataUrl: extracted.cardDataUrl }] : []);
    const validatedPages = [];
    for (let idx = 0; idx < candidatePages.length; idx++) {
      const pg = candidatePages[idx];
      const rawDataUrl = String(pg.dataUrl || '').trim();
      if (!rawDataUrl) continue;
      if (rawDataUrl.length > 2000000) {
        return jsonResponse({ ok: false, error: 'ID preview exceeds 1.5 MB limit.' }, 413);
      }
      const declPgMime = pg.mimeType ? String(pg.mimeType) : '';
      const imgChk = validateBase64MediaDataUrl(rawDataUrl, { allowPdfAndHeic: false, declaredMime: declPgMime });
      if (!imgChk.ok) {
        return jsonResponse({ ok: false, error: 'Unsupported image format for ID card preview.' }, 400);
      }
      validatedPages.push({
        pid: idx === 0 ? 'id-card-1' : 'id-card-2',
        side: (String(pg.side || '').toLowerCase() === 'back' || idx === 1) ? 'back' : 'front',
        safeMime: imgChk.mimeType || 'image/jpeg',
        rawDataUrl
      });
    }
    if (existingIsRenewal) {
      if (!validatedPages.length) {
        return jsonResponse({ ok: false, error: 'A renewal request needs at least one photo.' }, 400);
      }
      // Claim the single submission before any photo is written, so two submissions racing on one link can
      // neither both land nor overwrite each other's R2 objects.
      const claimMeta = Object.assign({}, existingMeta, { submitted: true, submittedAtMs: nowMs, purgeAtMs: nowMs + ID_RENEWAL_REVIEW_KEEP_MS });
      const claim = await env.DB.prepare(
        `UPDATE phone_scan_sessions SET meta_json = ?1, updated_ms = ?2
         WHERE sid = ?3 AND COALESCE(json_extract(meta_json, '$.submitted'), 0) = 0`
      ).bind(JSON.stringify(claimMeta), nowMs, sid).run();
      if (!claim || !claim.meta || !(Number(claim.meta.changes) > 0)) {
        return jsonResponse({ ok: false, code: 'already_submitted', error: 'This renewal link has already been used to send photos.' }, 403);
      }
    }
    if (validatedPages.length) {
      if (existing.pages_json) {
        await purgePhoneScanR2Pages(env, existing.pages_json);
      }
      try {
        for (const vp of validatedPages) {
          if (env.BUCKET) {
            const r2Key = `phone-scan/${safeSidId}/${vp.pid}.txt`;
            await env.BUCKET.put(r2Key, vp.rawDataUrl, {
              httpMetadata: { contentType: 'text/plain; charset=utf-8' }
            });
            idPages.push({ id: vp.pid, side: vp.side, mimeType: vp.safeMime, r2Key, ts: nowMs });
          } else {
            idPages.push({ id: vp.pid, side: vp.side, mimeType: vp.safeMime, dataUrl: vp.rawDataUrl, ts: nowMs });
          }
        }
      } catch (err) {
        if (!existingIsRenewal) throw err;
        // Give the link back so the staff member can send again, and drop any photo already written.
        await purgePhoneScanR2Pages(env, JSON.stringify(idPages));
        try {
          await env.DB.prepare('UPDATE phone_scan_sessions SET meta_json = ?1, updated_ms = ?2 WHERE sid = ?3')
            .bind(String(existing.meta_json || '{}'), nowMs, sid).run();
        } catch (_) {}
        return jsonResponse({ ok: false, error: 'Could not store the photos. Please try again.' }, 503);
      }
    }
    delete extracted.cardDataUrl;
    if (!Object.keys(extracted).length && !idPages.length) {
      return jsonResponse({ ok: false, error: 'No extracted identity fields supplied.' }, 400);
    }
    const nextMeta = Object.assign({}, existingMeta, { extracted, completedAtMs: nowMs },
      existingIsRenewal ? { submitted: true, submittedAtMs: nowMs, purgeAtMs: nowMs + ID_RENEWAL_REVIEW_KEEP_MS } : {});
    if (!existingIsRenewal) {
      await env.DB.prepare(
        `UPDATE phone_scan_sessions SET status = 'id_ready', pages_json = ?1, meta_json = ?2, updated_ms = ?3 WHERE sid = ?4`
      ).bind(JSON.stringify(idPages), JSON.stringify(nextMeta), nowMs, sid).run();
      return jsonResponse({ ok: true, status: 'id_ready' });
    }
    // Renewal: the final write is part of the same claim. If it fails, or HR closed the request in between
    // (no row left), the photos just written are deleted and, when the row is still there, the link is given back.
    let finalOk = false;
    try {
      const fin = await env.DB.prepare(
        `UPDATE phone_scan_sessions SET status = 'id_ready', pages_json = ?1, meta_json = ?2, updated_ms = ?3 WHERE sid = ?4`
      ).bind(JSON.stringify(idPages), JSON.stringify(nextMeta), nowMs, sid).run();
      finalOk = Boolean(fin && fin.meta && Number(fin.meta.changes) > 0);
    } catch (_) {
      finalOk = false;
    }
    if (!finalOk) {
      await purgePhoneScanR2Pages(env, JSON.stringify(idPages));
      try {
        await env.DB.prepare('UPDATE phone_scan_sessions SET meta_json = ?1, updated_ms = ?2 WHERE sid = ?3')
          .bind(String(existing.meta_json || '{}'), nowMs, sid).run();
      } catch (_) {}
      return jsonResponse({ ok: false, error: 'Could not store the photos. Please try again.' }, 503);
    }
    return jsonResponse({ ok: true, status: 'id_ready' });
  }
  if (existing && existingMeta.mode === 'id_card') {
    if (existingMeta.consumed || existing.status === 'consumed') {
      return jsonResponse({ ok: false, code: 'already_consumed', error: 'This single-use QR link has already been used.' }, 403);
    }
    if (existingMeta.expiresAtMs && nowMs > Number(existingMeta.expiresAtMs)) {
      return jsonResponse({ ok: false, code: 'expired', error: 'This single-use QR link has expired.' }, 403);
    }
    if (existingIsRenewal && existingMeta.submitted) {
      return jsonResponse({ ok: false, code: 'already_submitted', error: 'This renewal link has already been used to send photos.' }, 403);
    }
    const reqStatus = String((body && body.status) || '').trim().toLowerCase();
    const hasMutPayload = Boolean((Array.isArray(body && body.pages) && body.pages.length) || (body && body.rtcOffer) || (body && body.rtcAnswer));
    if (opKind !== 'update' || reqStatus !== 'connected' || hasMutPayload) {
      return jsonResponse({ ok: false, error: 'Unsupported operation for ID card phone scan session.' }, 400);
    }
    const nextSt = existing.status === 'waiting' ? 'connected' : String(existing.status || 'connected');
    await env.DB.prepare('UPDATE phone_scan_sessions SET status = ?1, updated_ms = ?2 WHERE sid = ?3')
      .bind(nextSt, nowMs, sid).run();
    const curPages = safeJsonParse(existing.pages_json, []);
    return jsonResponse({ ok: true, status: nextSt, pageCount: Array.isArray(curPages) ? curPages.length : 0 });
  }

  let status = String((body && body.status) || (existing && existing.status) || 'waiting').slice(0, 40);
  if (body && body.preset) {
    existingMeta.preset = String(body.preset).slice(0, 24);
  }
  const rtcOffer = body && body.rtcOffer ? JSON.stringify(body.rtcOffer) : String((existing && existing.rtc_offer) || '');
  const rtcAnswer = body && body.rtcAnswer ? JSON.stringify(body.rtcAnswer) : String((existing && existing.rtc_answer) || '');
  if (rtcOffer.length > 32768 || rtcAnswer.length > 32768) {
    return jsonResponse({ ok: false, error: 'WebRTC signaling payload exceeds 32 KB limit.' }, 413);
  }
  const mergedPages = existing ? safeJsonParse(existing.pages_json, []) : [];
  const seenIds = new Set(mergedPages.map(p => p && String(p.id || '')));
  const safeSid = sid.replace(/[^a-zA-Z0-9_.-]/g, '_');

  if (Array.isArray(body && body.pages) && body.pages.length) {
    for (const pg of body.pages.slice(0, 20)) {
      if (!pg || !pg.dataUrl) continue;
      const rawDataUrl = String(pg.dataUrl);
      if (rawDataUrl.length > 5600000) {
        return jsonResponse({ ok: false, error: 'Scanned page exceeds 4 MB limit.' }, 413);
      }
      const declMime = pg.mimeType ? String(pg.mimeType) : '';
      const imgChk = validateBase64MediaDataUrl(rawDataUrl, { allowPdfAndHeic: true, declaredMime: declMime });
      if (!imgChk.ok) {
        return jsonResponse({ ok: false, error: 'Unsupported image format for phone scan.' }, 400);
      }
      if (mergedPages.length >= 20) break;
      const pid = String(pg.id || `pg-${Date.now()}`).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64);
      if (seenIds.has(pid)) continue;
      seenIds.add(pid);
      const safeFileName = pg.fileName ? String(pg.fileName).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80) : '';
      const isStackSlip = Boolean(pg.stackSlip);
      const pageMeta = { id: pid, mimeType: imgChk.mimeType || 'image/jpeg', ts: nowMs };
      if (safeFileName) pageMeta.fileName = safeFileName;
      if (isStackSlip) pageMeta.stackSlip = true;
      if (env.BUCKET) {
        const r2Key = `phone-scan/${safeSid}/${pid}.txt`;
        await env.BUCKET.put(r2Key, rawDataUrl, {
          httpMetadata: { contentType: 'text/plain; charset=utf-8' }
        });
        mergedPages.push(Object.assign({}, pageMeta, { r2Key }));
      } else {
        mergedPages.push(Object.assign({}, pageMeta, { dataUrl: rawDataUrl }));
      }
    }
    status = 'pages_ready';
  }

  await env.DB.prepare(
    `INSERT OR REPLACE INTO phone_scan_sessions (sid, tok, status, pages_json, rtc_offer, rtc_answer, meta_json, updated_ms)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`
  ).bind(sid, tok, status, JSON.stringify(mergedPages.slice(0, 20)), rtcOffer, rtcAnswer, JSON.stringify(existingMeta || {}), nowMs).run();

  return jsonResponse({ ok: true, status, pageCount: mergedPages.length });
}

const SAFE_INLINE_BLOB_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);
function buildSafeRawBlobHeaders(rawMime) {
  let m = String(rawMime || '').trim().toLowerCase().split(';')[0].trim();
  if (m === 'image/jpg') m = 'image/jpeg';
  const safeInline = SAFE_INLINE_BLOB_MIMES.has(m);
  const headers = {
    'Content-Type': safeInline ? m : 'application/octet-stream',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox'
  };
  if (!safeInline) {
    headers['Content-Disposition'] = 'attachment';
  }
  return headers;
}

function canSessionAccessHrIds(session, mode = 'read') {
  if (!session || session.locked || session.kioskLocked) return false;
  if (String(session.status || '').trim().toLowerCase() === 'suspended') return false;
  if (/^kiosk_/i.test(String(session.sub || ''))) return false;
  let cp = session.custom_perms;
  if (typeof cp === 'string' && cp.trim()) {
    try { cp = JSON.parse(cp); } catch (_) { cp = null; }
  }
  if (!cp || typeof cp !== 'object' || Array.isArray(cp)) cp = {};
  if (cp.tables && typeof cp.tables === 'object' && cp.tables.staff_members === false) return false;
  const perms = getSessionWritePerms(session);
  if (mode === 'write') {
    if (!perms || !canEditExistingTableRecord(perms, 'staff_members')) return false;
  }
  if (isOwnerOrFullGroupSession(session) || perms.roleKey === 'Full Access (Owner)') return true;
  if (perms.roleKey === 'Sales') return false;
  const rawPbi = String(session.pbi_access != null ? session.pbi_access : (session.pbi || '')).trim().toLowerCase();
  if (perms.roleKey === 'Custom' || rawPbi === 'custom') {
    const rights = (cp.rights && typeof cp.rights === 'object') ? cp.rights : {};
    const dashes = (cp.dashboards && typeof cp.dashboards === 'object') ? cp.dashboards : {};
    const readOps = perms.roleKey === 'Custom'
      ? Boolean(rights.read_ops)
      : (Object.prototype.hasOwnProperty.call(rights, 'read_ops') ? Boolean(rights.read_ops) : true);
    return Boolean(readOps || dashes.dash_payroll_hr || perms.enterPayrollJv || perms.enterMaster);
  }
  return true;
}

export async function handleBlobs(request, env, session, url, body) {
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Storage unavailable' }, 503);
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required' }, 401);
  await getTableColumns(env.DB, 'document_blobs');

  if (request.method === 'GET') {
    const blobId = String(url.searchParams.get('id') || '').trim();
    if (!blobId) return jsonResponse({ ok: false, error: 'Missing blob id' }, 400);
    const meta = await env.DB.prepare('SELECT * FROM document_blobs WHERE blob_id = ?1').bind(blobId).first();
    if (!meta) return jsonResponse({ ok: true, found: false });
    if (String(meta.doc_scope || '').trim().toLowerCase() === 'hr_id') {
      if (isDemoHeader(request)) {
        return jsonResponse({ ok: false, error: 'Demo sandbox cannot access staff identity documents' }, 403);
      }
      if (!canSessionAccessHrIds(session, 'read')) {
        return jsonResponse({ ok: false, error: 'Role permission: unauthorized staff identity attachment access' }, 403);
      }
    }
    if (!isOwnerOrFullGroupSession(session) && (!meta.company || !canAccessCompany(session, meta.company))) {
      return jsonResponse({ ok: false, error: 'Unauthorized entity attachment' }, 403);
    }

    const wantRaw = url.searchParams.get('raw') === '1' || url.searchParams.get('format') === 'raw';
    if (meta.r2_key && env.BUCKET) {
      const obj = await env.BUCKET.get(meta.r2_key);
      if (obj) {
        if (wantRaw) {
          return new Response(obj.body, {
            status: 200,
            headers: buildSafeRawBlobHeaders(meta.mime_type)
          });
        }
        const ab = await obj.arrayBuffer();
        const u8 = new Uint8Array(ab);
        let bin = '';
        const chunk = 0x8000;
        for (let i = 0; i < u8.length; i += chunk) {
          bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
        }
        const b64 = btoa(bin);
        return jsonResponse({
          ok: true,
          found: true,
          id: blobId,
          mimeType: meta.mime_type || 'image/jpeg',
          docScope: meta.doc_scope || '',
          dataUrl: `data:${meta.mime_type || 'image/jpeg'};base64,${b64}`,
          storage: 'r2'
        });
      }
    }
    if (meta.data_b64) {
      if (wantRaw) {
        const bin = atob(meta.data_b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Response(bytes, {
          status: 200,
          headers: buildSafeRawBlobHeaders(meta.mime_type)
        });
      }
      return jsonResponse({
        ok: true,
        found: true,
        id: blobId,
        mimeType: meta.mime_type || 'image/jpeg',
        docScope: meta.doc_scope || '',
        dataUrl: `data:${meta.mime_type || 'image/jpeg'};base64,${meta.data_b64}`,
        storage: 'd1'
      });
    }
    return jsonResponse({ ok: true, found: false });
  }

  if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);

  if (request.method === 'DELETE') {
    const blobId = String(url.searchParams.get('id') || (body && body.id) || '').trim();
    if (!blobId) return jsonResponse({ ok: false, error: 'Missing blob id' }, 400);
    const meta = await env.DB.prepare('SELECT r2_key, company, doc_scope FROM document_blobs WHERE blob_id = ?1').bind(blobId).first();
    const metaScopeDel = meta ? String(meta.doc_scope || '').trim().toLowerCase() : '';
    if (metaScopeDel === 'hr_id' && !canSessionAccessHrIds(session, 'write')) {
      return jsonResponse({ ok: false, error: 'Role permission: unauthorized staff identity attachment delete' }, 403);
    }
    if (metaScopeDel === 'catalog_media' && !canManageCatalogMediaSession(session)) {
      return jsonResponse({ ok: false, error: 'Owner, Supervisor, or catalog manager permission required to delete catalog media' }, 403);
    }
    if (meta && !isOwnerOrFullGroupSession(session) && (!meta.company || !canAccessCompany(session, meta.company))) {
      return jsonResponse({ ok: false, error: 'Unauthorized entity attachment delete' }, 403);
    }
    if (meta && meta.r2_key && env.BUCKET) {
      try { await env.BUCKET.delete(meta.r2_key); } catch (_) {}
    }
    await env.DB.prepare('DELETE FROM document_blobs WHERE blob_id = ?1').bind(blobId).run();
    return jsonResponse({ ok: true, deleted: true });
  }

  // POST / PUT upload
  const blobId = String((body && body.id) || '').trim().slice(0, 128);
  const safeBlobId = blobId.replace(/[^a-zA-Z0-9_.:-]/g, '_');
  const dataUrl = String((body && body.dataUrl) || '');
  const rawReqScope = String((body && (body.docScope || body.doc_scope)) || '').trim().toLowerCase();
  const reqScope = (rawReqScope === 'hr_id' || rawReqScope === 'catalog_media') ? rawReqScope : '';
  let company = canonicalizeCompanyName(String((body && body.company) || '').trim());
  if (!company || !isKnownCanonicalCompany(company)) {
    const sessCos = parseAllowedCompanies(session && session.companies).filter(c => c !== '*');
    if (sessCos.length >= 1) company = canonicalizeCompanyName(sessCos[0]);
    else if (isOwnerOrFullGroupSession(session)) company = 'WTC';
  }
  if (!blobId || !safeBlobId || !dataUrl.includes(';base64,')) {
    return jsonResponse({ ok: false, error: 'Invalid blob payload' }, 400);
  }
  if (!isOwnerOrFullGroupSession(session) && (!company || !canAccessCompany(session, company))) {
    return jsonResponse({ ok: false, error: 'Unauthorized entity attachment upload' }, 403);
  }
  const exBlob = await env.DB.prepare('SELECT company, doc_scope FROM document_blobs WHERE blob_id = ?1').bind(blobId).first();
  const exBlobScope = exBlob ? String(exBlob.doc_scope || '').trim().toLowerCase() : '';
  if (exBlobScope && reqScope && exBlobScope !== reqScope) {
    return jsonResponse({ ok: false, error: 'Cannot re-scope existing attachment blob.' }, 403);
  }
  if ((reqScope === 'hr_id' || exBlobScope === 'hr_id') && !canSessionAccessHrIds(session, 'write')) {
    return jsonResponse({ ok: false, error: 'Role permission: unauthorized staff identity attachment upload' }, 403);
  }
  if ((reqScope === 'catalog_media' || exBlobScope === 'catalog_media') && !canManageCatalogMediaSession(session)) {
    return jsonResponse({ ok: false, error: 'Owner, Supervisor, or catalog manager permission required to upload catalog media' }, 403);
  }
  const effScope = exBlobScope || reqScope;
  if (!isOwnerOrFullGroupSession(session)) {
    if (exBlob && (!exBlob.company || !canAccessCompany(session, exBlob.company))) {
      return jsonResponse({ ok: false, error: 'Cannot overwrite another entity attachment' }, 403);
    }
  }

  const [prefix, b64Data] = dataUrl.split(';base64,');
  const mimeType = String(prefix.replace(/^data:/i, '') || 'image/jpeg').slice(0, 100);
  if (/svg|xml|html|javascript/i.test(mimeType)) {
    return jsonResponse({ ok: false, error: 'Unsupported attachment MIME type' }, 400);
  }
  const approxBytes = Math.floor((b64Data.length * 3) / 4);
  if (approxBytes > 8 * 1024 * 1024) {
    return jsonResponse({ ok: false, error: 'Attachment exceeds 8 MB limit' }, 413);
  }

  const nowIso = new Date().toISOString();
  if (env.BUCKET) {
    const bin = atob(b64Data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    let r2Key = `vault/${safeBlobId}`;
    if (safeBlobId !== blobId) {
      const idDigest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(blobId));
      const hex12 = Array.from(new Uint8Array(idDigest)).slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
      r2Key = `vault/${safeBlobId}__${hex12}`;
    }
    await env.BUCKET.put(r2Key, bytes, {
      httpMetadata: { contentType: mimeType }
    });
    await env.DB.prepare(
      `INSERT OR REPLACE INTO document_blobs (blob_id, mime_type, company, doc_scope, size_bytes, r2_key, data_b64, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7)`
    ).bind(blobId, mimeType, company, effScope, bytes.byteLength, r2Key, nowIso).run();
    return jsonResponse({ ok: true, id: blobId, docScope: effScope, storage: 'r2', sizeBytes: bytes.byteLength });
  }

  // Automatic D1 fallback when R2 bucket is not yet activated (up to 1.4 MB)
  if (b64Data.length > 1900000) {
    return jsonResponse({ ok: false, error: 'Enable R2 bucket for attachments larger than 1.4 MB' }, 413);
  }
  await env.DB.prepare(
    `INSERT OR REPLACE INTO document_blobs (blob_id, mime_type, company, doc_scope, size_bytes, r2_key, data_b64, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7)`
  ).bind(blobId, mimeType, company, effScope, approxBytes, b64Data, nowIso).run();
  return jsonResponse({ ok: true, id: blobId, docScope: effScope, storage: 'd1', sizeBytes: approxBytes });
}

export async function handleShowcaseLead(request, env, body) {
  if (!env || !env.DB) return jsonResponse({ ok: true, stored: false });
  const ipHash = await hashClientIp(request);
  const rl = await checkD1RateLimit(env, `leads:${ipHash}`, 5, 600);
  if (!rl.allowed) {
    return jsonResponse({ ok: false, error: 'Too many submissions. Please try again shortly.' }, 429);
  }
  const fullName = String((body && body.name) || '').trim().slice(0, 120);
  const contact = String((body && body.contact) || '').trim().slice(0, 140);
  if (!fullName || !contact) {
    return jsonResponse({ ok: false, error: 'Name and contact details are required.' }, 400);
  }
  await env.DB.prepare(
    `INSERT INTO isabi_leads (full_name, company_name, industry, scale, contact, notes, lang, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`
  ).bind(
    fullName,
    String((body && body.company) || '').trim().slice(0, 140),
    String((body && body.industry) || '').trim().slice(0, 80),
    String((body && body.scale) || '').trim().slice(0, 80),
    contact,
    String((body && body.notes) || '').trim().slice(0, 2000),
    String((body && body.lang) || 'en').slice(0, 8),
    new Date().toISOString()
  ).run();
  return jsonResponse({ ok: true, stored: true });
}

export async function handleShowcaseLog(request, env, body) {
  if (!env || !env.DB) return jsonResponse({ ok: true });
  const ipHash = await hashClientIp(request);
  const rl = await checkD1RateLimit(env, `asklog:${ipHash}`, 30, 60);
  if (!rl.allowed) {
    return jsonResponse({ ok: false, error: 'Log rate limit exceeded.' }, 429);
  }
  await env.DB.prepare(
    `INSERT INTO ask_logs (surface, lang, industry, query, reply_title, ip_hash, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
  ).bind(
    String((body && body.surface) || 'showcase').slice(0, 32),
    String((body && body.lang) || 'en').slice(0, 8),
    String((body && body.industry) || '').slice(0, 48),
    String((body && body.q) || '').slice(0, 600),
    String((body && body.replyTitle) || '').slice(0, 200),
    ipHash,
    new Date().toISOString()
  ).run();
  return jsonResponse({ ok: true });
}

// ---- Geo-Pin & Hub Audit Trail + Driver Gate Pin Approval Queue ---------------------------------------------
function geoStorePrefixForInd(raw) {
  const k = canonGeoIndustryKey(raw || 'Manufacturing').toLowerCase();
  if (!k || k === 'manufacturing') return '';
  return `${k}::`;
}

function haversineMetersEdge(la1, ln1, la2, ln2) {
  const lat1 = Number(la1);
  const lng1 = Number(ln1);
  const lat2 = Number(la2);
  const lng2 = Number(ln2);
  if (!Number.isFinite(lat1) || !Number.isFinite(lng1) || !Number.isFinite(lat2) || !Number.isFinite(lng2)) return null;
  const r = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return Math.round(r * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))));
}

function extractEffectivePinCoords(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj._pinCleared || obj.pin_cleared || obj.pinCleared) return null;
  const [la, ln] = extractSiteLatLng(obj);
  if (la === null || ln === null || !isValidLatLngPair(la, ln)) return null;
  return { lat: la, lng: ln };
}

function firstGeoCompanyHint(geoDoc) {
  if (!geoDoc || typeof geoDoc !== 'object') return '';
  for (const bucket of ['companyHubs', 'sites', 'regions']) {
    const m = geoDoc[bucket];
    if (!m || typeof m !== 'object') continue;
    for (const [k, v] of Object.entries(m)) {
      if (v && typeof v === 'object') {
        const co = canonicalizeCompanyName(v.company || v.resort || v.entity || (bucket === 'companyHubs' ? splitGeoBucketKey(k, v).bodyStr : ''));
        if (co) return co;
      }
    }
  }
  return '';
}

function parseGeoKmNumEdge(v) {
  if (v === undefined || v === null || v === '') return null;
  const raw = (typeof v === 'object' && !Array.isArray(v)) ? v.km : v;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

async function ensureGeoAuditSchema(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS geo_audit_log (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL DEFAULT '',
        outcome TEXT NOT NULL DEFAULT 'applied',
        actor_user_id TEXT DEFAULT '',
        actor_email TEXT DEFAULT '',
        actor_name TEXT DEFAULT '',
        actor_role TEXT DEFAULT '',
        source TEXT DEFAULT '',
        industry TEXT DEFAULT 'manufacturing',
        company TEXT DEFAULT '',
        target_type TEXT DEFAULT '',
        target_id TEXT DEFAULT '',
        target_label TEXT DEFAULT '',
        prev_lat REAL,
        prev_lng REAL,
        next_lat REAL,
        next_lng REAL,
        shift_meters REAL,
        detail_json TEXT DEFAULT '{}',
        ip_hash TEXT DEFAULT ''
      )`
    ).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_geo_audit_created ON geo_audit_log (created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_geo_audit_co_created ON geo_audit_log (company, created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_geo_audit_ind_created ON geo_audit_log (industry, created_at DESC)').run();
  } catch (_) {}
}

async function ensureGeoGateSuggestionsSchema(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS geo_gate_suggestions (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT '',
        resolved_at TEXT DEFAULT '',
        submitter_kind TEXT NOT NULL DEFAULT 'viewer',
        submitter_user_id TEXT DEFAULT '',
        submitter_email TEXT DEFAULT '',
        submitter_name TEXT DEFAULT '',
        submitter_role TEXT DEFAULT '',
        driver_label TEXT DEFAULT '',
        industry TEXT NOT NULL DEFAULT 'manufacturing',
        company TEXT NOT NULL DEFAULT '',
        target_type TEXT NOT NULL DEFAULT 'site',
        site_id TEXT DEFAULT '',
        site_name TEXT NOT NULL DEFAULT '',
        site_category TEXT DEFAULT '',
        existing_lat REAL,
        existing_lng REAL,
        suggested_lat REAL NOT NULL,
        suggested_lng REAL NOT NULL,
        shift_meters REAL,
        accuracy_meters REAL,
        source_url TEXT DEFAULT '',
        access_note TEXT DEFAULT '',
        decider_user_id TEXT DEFAULT '',
        decider_email TEXT DEFAULT '',
        decider_name TEXT DEFAULT '',
        decider_role TEXT DEFAULT '',
        decision_note TEXT DEFAULT '',
        promoted_target_id TEXT DEFAULT '',
        ip_hash TEXT DEFAULT ''
      )`
    ).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_geo_gate_status_created ON geo_gate_suggestions (status, created_at DESC)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_geo_gate_site ON geo_gate_suggestions (industry, company, site_name, status)').run();
  } catch (_) {}
}

async function recordGeoAuditEvent(db, request, session, ev) {
  if (!db || !ev) return '';
  await ensureGeoAuditSchema(db);
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const outcome = String(ev.outcome || 'applied').trim() === 'blocked_403' ? 'blocked_403' : 'applied';
  const action = String(ev.action || (outcome === 'blocked_403' ? 'blocked_403' : 'site_pin_moved')).trim().slice(0, 48);
  const actorUserId = String(ev.actor_user_id || (session && (session.sub || session.id)) || '').trim().slice(0, 80);
  const actorEmail = String(ev.actor_email || (session && session.email) || '').trim().toLowerCase().slice(0, 120);
  const actorName = String(ev.actor_name || (session && (session.name || session.full_name)) || actorEmail).trim().slice(0, 120);
  const actorRole = String(ev.actor_role || (session && session.role) || '').trim().slice(0, 64);
  const source = String(ev.source || 'geo_config').trim().slice(0, 48);
  const industry = canonGeoIndustryKey(ev.industry || 'manufacturing') || 'manufacturing';
  const company = canonicalizeCompanyName(ev.company || '').slice(0, 80);
  const targetType = String(ev.target_type || 'site').trim().slice(0, 40);
  const targetId = String(ev.target_id || '').trim().slice(0, 120);
  const targetLabel = String(ev.target_label || targetId || targetType).trim().slice(0, 160);
  const prevLat = Number.isFinite(Number(ev.prev_lat)) && ev.prev_lat !== null ? Math.round(Number(ev.prev_lat) * 1e6) / 1e6 : null;
  const prevLng = Number.isFinite(Number(ev.prev_lng)) && ev.prev_lng !== null ? Math.round(Number(ev.prev_lng) * 1e6) / 1e6 : null;
  const nextLat = Number.isFinite(Number(ev.next_lat)) && ev.next_lat !== null ? Math.round(Number(ev.next_lat) * 1e6) / 1e6 : null;
  const nextLng = Number.isFinite(Number(ev.next_lng)) && ev.next_lng !== null ? Math.round(Number(ev.next_lng) * 1e6) / 1e6 : null;
  const shiftM = (Number.isFinite(Number(ev.shift_meters)) && ev.shift_meters !== null)
    ? Math.round(Number(ev.shift_meters))
    : ((prevLat !== null && prevLng !== null && nextLat !== null && nextLng !== null)
      ? haversineMetersEdge(prevLat, prevLng, nextLat, nextLng)
      : null);
  const detailStr = JSON.stringify((ev.detail && typeof ev.detail === 'object') ? ev.detail : {}).slice(0, 2000);
  const ipHash = request ? await hashClientIp(request) : String(ev.ip_hash || '');

  try {
    if (outcome === 'blocked_403') {
      const cut403 = new Date(nowMs - 60000).toISOString();
      const dup403 = await db.prepare(
        `SELECT 1 AS hit FROM geo_audit_log
         WHERE outcome = 'blocked_403' AND actor_user_id = ?1 AND ip_hash = ?2 AND source = ?3 AND target_label = ?4 AND created_at >= ?5
         LIMIT 1`
      ).bind(actorUserId, ipHash, source, targetLabel, cut403).first();
      if (dup403) return '';
    } else {
      const cutOk = new Date(nowMs - 5000).toISOString();
      const qLat = nextLat !== null ? Math.round(nextLat * 1e5) / 1e5 : -999;
      const qLng = nextLng !== null ? Math.round(nextLng * 1e5) / 1e5 : -999;
      const dupOk = await db.prepare(
        `SELECT 1 AS hit FROM geo_audit_log
         WHERE outcome = 'applied' AND action = ?1 AND company = ?2 AND industry = ?3 AND target_type = ?4 AND target_label = ?5
           AND COALESCE(ROUND(next_lat, 5), -999) = ?6 AND COALESCE(ROUND(next_lng, 5), -999) = ?7 AND detail_json = ?8 AND created_at >= ?9
         LIMIT 1`
      ).bind(action, company, industry, targetType, targetLabel, qLat, qLng, detailStr, cutOk).first();
      if (dupOk) return '';
    }
    const rBytes = new Uint8Array(6);
    crypto.getRandomValues(rBytes);
    const id = 'ga_' + nowMs + '_' + Array.from(rBytes).map(b => b.toString(16).padStart(2, '0')).join('');
    await db.prepare(
      `INSERT INTO geo_audit_log (
        id, created_at, action, outcome, actor_user_id, actor_email, actor_name, actor_role,
        source, industry, company, target_type, target_id, target_label,
        prev_lat, prev_lng, next_lat, next_lng, shift_meters, detail_json, ip_hash
      ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21)`
    ).bind(
      id, createdAt, action, outcome, actorUserId, actorEmail, actorName, actorRole,
      source, industry, company, targetType, targetId, targetLabel,
      prevLat, prevLng, nextLat, nextLng, shiftM, detailStr, ipHash
    ).run();
    return id;
  } catch (_) {
    return '';
  }
}

function detectRecordGeoAuditEvent(canonTable, prevObj, nextObj, source, fallbackInd = 'manufacturing') {
  const next = (nextObj && typeof nextObj === 'object') ? nextObj : null;
  const prev = (prevObj && typeof prevObj === 'object') ? prevObj : null;
  if (!next) return null;
  const effInd = canonGeoIndustryKey(next._industry || next.industry || (prev && (prev._industry || prev.industry)) || fallbackInd || 'manufacturing') || 'manufacturing';
  const co = canonicalizeCompanyName(next.company || next.fromCo || next.resort || next.entity || (prev && (prev.company || prev.fromCo || prev.resort || prev.entity)) || '');
  const label = String(next.name || (prev && prev.name) || next.id || canonTable).trim();
  const tid = String(next.id || (prev && prev.id) || '').trim();
  const tt = canonTable === 'regions' ? 'region' : (source === 'industry_domain_store' ? 'domain_location' : 'site');

  if (canonTable === 'regions') {
    if (!hasRegionZoneMutation(prev || {}, next)) return null;
    const pLat = Number.isFinite(Number(prev && prev.center_lat)) ? Number(prev.center_lat) : null;
    const pLng = Number.isFinite(Number(prev && prev.center_lng)) ? Number(prev.center_lng) : null;
    const nLat = Number.isFinite(Number(next.center_lat)) ? Number(next.center_lat) : null;
    const nLng = Number.isFinite(Number(next.center_lng)) ? Number(next.center_lng) : null;
    return {
      outcome: 'applied',
      action: 'region_zone_changed',
      source,
      industry: effInd,
      company: co,
      target_type: 'region',
      target_id: tid,
      target_label: label,
      prev_lat: pLat,
      prev_lng: pLng,
      next_lat: nLat,
      next_lng: nLng,
      detail: { prevRadius: prev ? prev.radius_km || null : null, nextRadius: next.radius_km || null, shapeType: next.shape_type || next.zone_type || '' }
    };
  }

  const prevC = extractEffectivePinCoords(prev);
  const nextIsCleared = Boolean(next._pinCleared || next.pin_cleared || next.pinCleared);
  const nextC = extractEffectivePinCoords(next);
  if (prevC && (nextIsCleared || !nextC)) {
    return {
      outcome: 'applied',
      action: 'pin_cleared',
      source,
      industry: effInd,
      company: co,
      target_type: tt,
      target_id: tid,
      target_label: label,
      prev_lat: prevC.lat,
      prev_lng: prevC.lng,
      next_lat: null,
      next_lng: null,
      detail: { table: canonTable }
    };
  }
  if (!prevC && nextC) {
    return {
      outcome: 'applied',
      action: 'site_pin_set',
      source,
      industry: effInd,
      company: co,
      target_type: tt,
      target_id: tid,
      target_label: label,
      prev_lat: null,
      prev_lng: null,
      next_lat: nextC.lat,
      next_lng: nextC.lng,
      detail: { table: canonTable }
    };
  }
  if (prevC && nextC) {
    const dist = haversineMetersEdge(prevC.lat, prevC.lng, nextC.lat, nextC.lng);
    if (dist !== null && dist >= 1) {
      return {
        outcome: 'applied',
        action: 'site_pin_moved',
        source,
        industry: effInd,
        company: co,
        target_type: tt,
        target_id: tid,
        target_label: label,
        prev_lat: prevC.lat,
        prev_lng: prevC.lng,
        next_lat: nextC.lat,
        next_lng: nextC.lng,
        shift_meters: dist,
        detail: { table: canonTable }
      };
    }
  }
  return null;
}

async function auditGeoConfigDiff(db, request, session, prevDoc, nextDoc) {
  if (!db || !nextDoc || typeof nextDoc !== 'object') return;
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const next = nextDoc;
  const events = [];

  // 1. Company Hubs
  const pHubs = (prev.companyHubs && typeof prev.companyHubs === 'object') ? prev.companyHubs : {};
  const nHubs = (next.companyHubs && typeof next.companyHubs === 'object') ? next.companyHubs : {};
  for (const k of new Set([...Object.keys(pHubs), ...Object.keys(nHubs)])) {
    const pv = pHubs[k];
    const nv = nHubs[k];
    const split = splitGeoBucketKey(k, nv || pv || {}, 'manufacturing');
    const co = canonicalizeCompanyName((nv && nv.company) || (pv && pv.company) || split.bodyStr);
    const pC = extractEffectivePinCoords(pv);
    const nC = extractEffectivePinCoords(nv);
    if (pC && !nC) {
      events.push({ outcome: 'applied', action: 'pin_cleared', source: 'geo_config', industry: split.indKey, company: co, target_type: 'hub', target_id: k, target_label: co || k, prev_lat: pC.lat, prev_lng: pC.lng, next_lat: null, next_lng: null });
    } else if (!pC && nC) {
      events.push({ outcome: 'applied', action: 'hub_moved', source: 'geo_config', industry: split.indKey, company: co, target_type: 'hub', target_id: k, target_label: co || k, prev_lat: null, prev_lng: null, next_lat: nC.lat, next_lng: nC.lng, detail: { initial: true } });
    } else if (pC && nC) {
      const dist = haversineMetersEdge(pC.lat, pC.lng, nC.lat, nC.lng);
      if (dist !== null && dist >= 1) {
        events.push({ outcome: 'applied', action: 'hub_moved', source: 'geo_config', industry: split.indKey, company: co, target_type: 'hub', target_id: k, target_label: co || k, prev_lat: pC.lat, prev_lng: pC.lng, next_lat: nC.lat, next_lng: nC.lng, shift_meters: dist });
      }
    }
  }

  // 2. Sites (deduping plain vs typed category twin key emitted together)
  const pSites = (prev.sites && typeof prev.sites === 'object') ? prev.sites : {};
  const nSites = (next.sites && typeof next.sites === 'object') ? next.sites : {};
  const seenSiteSigs = new Set();
  const allSiteKeys = Array.from(new Set([...Object.keys(pSites), ...Object.keys(nSites)])).sort((a, b) => {
    const aCat = /^(?:.*::)?(customer|supplier):/i.test(a) ? 0 : 1;
    const bCat = /^(?:.*::)?(customer|supplier):/i.test(b) ? 0 : 1;
    return aCat - bCat || a.localeCompare(b);
  });
  for (const k of allSiteKeys) {
    const pv = pSites[k];
    const nv = nSites[k];
    const split = splitGeoBucketKey(k, nv || pv || {}, 'manufacturing');
    const obj = (nv && typeof nv === 'object') ? nv : ((pv && typeof pv === 'object') ? pv : {});
    const co = canonicalizeCompanyName(obj.company || obj.resort || obj.entity || '');
    const sName = String(obj.name || stripGeoSiteCategorySuffix(split.bodyStr) || k).trim();
    const pC = extractEffectivePinCoords(pv);
    const nIsCleared = Boolean(nv && (nv._pinCleared || nv.pin_cleared || nv.pinCleared));
    const nC = nv ? extractEffectivePinCoords(nv) : null;
    let ev = null;
    if (pC && (nIsCleared || !nC)) {
      ev = { outcome: 'applied', action: 'pin_cleared', source: 'geo_config', industry: split.indKey, company: co, target_type: 'site', target_id: String(obj.id || k), target_label: sName, prev_lat: pC.lat, prev_lng: pC.lng, next_lat: null, next_lng: null };
    } else if (!pC && nC) {
      ev = { outcome: 'applied', action: 'site_pin_set', source: 'geo_config', industry: split.indKey, company: co, target_type: 'site', target_id: String(obj.id || k), target_label: sName, prev_lat: null, prev_lng: null, next_lat: nC.lat, next_lng: nC.lng };
    } else if (pC && nC) {
      const dist = haversineMetersEdge(pC.lat, pC.lng, nC.lat, nC.lng);
      if (dist !== null && dist >= 1) {
        ev = { outcome: 'applied', action: 'site_pin_moved', source: 'geo_config', industry: split.indKey, company: co, target_type: 'site', target_id: String(obj.id || k), target_label: sName, prev_lat: pC.lat, prev_lng: pC.lng, next_lat: nC.lat, next_lng: nC.lng, shift_meters: dist };
      }
    }
    if (ev) {
      const sig = `${ev.industry}|${ev.company}|${ev.action}|${normGeoKeyToken(ev.target_label)}|${ev.next_lat}|${ev.next_lng}`;
      if (!seenSiteSigs.has(sig)) {
        seenSiteSigs.add(sig);
        events.push(ev);
      }
    }
  }

  // 3. Regions
  const pRegs = (prev.regions && typeof prev.regions === 'object') ? prev.regions : {};
  const nRegs = (next.regions && typeof next.regions === 'object') ? next.regions : {};
  for (const k of new Set([...Object.keys(pRegs), ...Object.keys(nRegs)])) {
    const pv = pRegs[k];
    const nv = nRegs[k];
    if (stableRowSig(pv || null) !== stableRowSig(nv || null) && hasRegionZoneMutation(pv || {}, nv || {})) {
      const split = splitGeoBucketKey(k, nv || pv || {}, 'manufacturing');
      const obj = (nv && typeof nv === 'object') ? nv : ((pv && typeof pv === 'object') ? pv : {});
      events.push({
        outcome: 'applied',
        action: 'region_zone_changed',
        source: 'geo_config',
        industry: split.indKey,
        company: canonicalizeCompanyName(obj.company || ''),
        target_type: 'region',
        target_id: String(obj.id || k),
        target_label: String(obj.name || split.bodyStr || k),
        prev_lat: pv && Number.isFinite(Number(pv.center_lat)) ? Number(pv.center_lat) : null,
        prev_lng: pv && Number.isFinite(Number(pv.center_lng)) ? Number(pv.center_lng) : null,
        next_lat: nv && Number.isFinite(Number(nv.center_lat)) ? Number(nv.center_lat) : null,
        next_lng: nv && Number.isFinite(Number(nv.center_lng)) ? Number(nv.center_lng) : null,
        detail: { removed: !nv, prevRadius: pv ? pv.radius_km || null : null, nextRadius: nv ? nv.radius_km || null : null }
      });
    }
  }

  // 4. pairKmOverrides
  const pPairs = (prev.pairKmOverrides && typeof prev.pairKmOverrides === 'object') ? prev.pairKmOverrides : {};
  const nPairs = (next.pairKmOverrides && typeof next.pairKmOverrides === 'object') ? next.pairKmOverrides : {};
  for (const k of new Set([...Object.keys(pPairs), ...Object.keys(nPairs)])) {
    const pKm = parseGeoKmNumEdge(pPairs[k]);
    const nKm = parseGeoKmNumEdge(nPairs[k]);
    if (pKm !== nKm) {
      const split = splitGeoBucketKey(k, (nPairs[k] && typeof nPairs[k] === 'object') ? nPairs[k] : ((pPairs[k] && typeof pPairs[k] === 'object') ? pPairs[k] : {}), 'manufacturing');
      const buMatch = String(split.bodyStr || k).match(/\bbu:([^|]+)/i);
      events.push({
        outcome: 'applied',
        action: 'pair_km_edited',
        source: 'geo_config',
        industry: split.indKey,
        company: canonicalizeCompanyName((nPairs[k] && nPairs[k].company) || (pPairs[k] && pPairs[k].company) || (buMatch ? buMatch[1].trim() : '') || ''),
        target_type: 'pair_km',
        target_id: k,
        target_label: split.bodyStr || k,
        detail: { pairKey: k, prevKm: pKm, nextKm: nKm }
      });
    }
  }

  // 5. verifiedRoutes
  const pVr = (prev.verifiedRoutes && typeof prev.verifiedRoutes === 'object') ? prev.verifiedRoutes : {};
  const nVr = (next.verifiedRoutes && typeof next.verifiedRoutes === 'object') ? next.verifiedRoutes : {};
  for (const k of new Set([...Object.keys(pVr), ...Object.keys(nVr)])) {
    const pv = pVr[k];
    const nv = nVr[k];
    if (stableRowSig(pv || null) !== stableRowSig(nv || null)) {
      const split = splitGeoBucketKey(k, nv || pv || {}, 'manufacturing');
      const buMatch = String(split.bodyStr || k).match(/\bbu:([^|]+)/i);
      events.push({
        outcome: 'applied',
        action: 'verified_route_changed',
        source: 'geo_config',
        industry: split.indKey,
        company: canonicalizeCompanyName((nv && nv.company) || (pv && pv.company) || (buMatch ? buMatch[1].trim() : '') || ''),
        target_type: 'verified_route',
        target_id: k,
        target_label: split.bodyStr || k,
        detail: { pairKey: k, prevKm: parseGeoKmNumEdge(pv), nextKm: parseGeoKmNumEdge(nv), cleared: !nv }
      });
    }
  }

  for (const ev of events) {
    await recordGeoAuditEvent(db, request, session, ev);
  }
}

async function auditSyncGeoMutations(db, request, session, prevDoc, nextDoc) {
  if (!db || !nextDoc || typeof nextDoc !== 'object') return;
  const prev = (prevDoc && typeof prevDoc === 'object') ? prevDoc : {};
  const prevCr = (prev.customRecords && typeof prev.customRecords === 'object') ? prev.customRecords : {};
  const nextCr = (nextDoc.customRecords && typeof nextDoc.customRecords === 'object') ? nextDoc.customRecords : {};
  for (const crK of ['sites', 'regions']) {
    const pArr = Array.isArray(prevCr[crK]) ? prevCr[crK] : [];
    const nArr = Array.isArray(nextCr[crK]) ? nextCr[crK] : [];
    const pMap = new Map(pArr.filter(x => x && x.id).map(x => [String(x.id).trim(), x]));
    for (const nr of nArr) {
      if (!nr || !nr.id) continue;
      const pr = pMap.get(String(nr.id).trim()) || null;
      const ev = detectRecordGeoAuditEvent(crK, pr, nr, 'sync');
      if (ev) await recordGeoAuditEvent(db, request, session, ev);
    }
  }
  const pIcr = (prev.industryCustomRows && typeof prev.industryCustomRows === 'object') ? prev.industryCustomRows : {};
  const nIcr = (nextDoc.industryCustomRows && typeof nextDoc.industryCustomRows === 'object') ? nextDoc.industryCustomRows : {};
  for (const [bk, nList] of Object.entries(nIcr)) {
    if (!Array.isArray(nList)) continue;
    const pList = Array.isArray(pIcr[bk]) ? pIcr[bk] : [];
    const pMap = new Map(pList.filter(x => x && (x.id || x.code)).map(x => [String(x.id || x.code).trim(), x]));
    for (const nr of nList) {
      if (!nr || !(nr.id || nr.code)) continue;
      const rid = String(nr.id || nr.code).trim();
      const pr = pMap.get(rid) || null;
      if (hasGpsFieldMutation(pr || {}, nr)) {
        const ev = detectRecordGeoAuditEvent('sites', pr, nr, 'sync', inferDomainIndustry(nr, bk));
        if (ev) await recordGeoAuditEvent(db, request, session, ev);
      }
    }
  }
  const pIre = (prev.industryRowEdits && typeof prev.industryRowEdits === 'object') ? prev.industryRowEdits : {};
  const nIre = (nextDoc.industryRowEdits && typeof nextDoc.industryRowEdits === 'object') ? nextDoc.industryRowEdits : {};
  for (const [ek, nv] of Object.entries(nIre)) {
    if (!nv || typeof nv !== 'object') continue;
    const pv = (pIre[ek] && typeof pIre[ek] === 'object') ? pIre[ek] : null;
    if (hasGpsFieldMutation(pv || {}, nv)) {
      const ev = detectRecordGeoAuditEvent('sites', pv, nv, 'sync', inferDomainIndustry(nv, ek));
      if (ev) await recordGeoAuditEvent(db, request, session, ev);
    }
  }
}

export async function handleGeoAuditGet(request, env, session, url) {
  if (isDemoHeader(request)) return jsonResponse({ ok: true, demo: true, audits: [], total: 0 });
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  const geoAccess = await resolveGeoWriteAccess(env.DB, session);
  const effSess = geoAccess.effectiveSession || session;
  const perms = getSessionWritePerms(effSess);
  const isSupervisorPlus = isOwnerOrFullGroupSession(effSess)
    || perms.roleKey === 'Full Access (Owner)'
    || perms.roleKey === 'Supervisor + Entry'
    || perms.roleKey === 'Supervisor';
  if (!isSupervisorPlus) {
    return jsonResponse({ ok: false, error: 'Supervisor or Owner privileges are required to view geo audit logs.' }, 403);
  }
  await ensureGeoAuditSchema(env.DB);
  const limitRaw = Number((url && url.searchParams && url.searchParams.get('limit')) || 80);
  const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.round(limitRaw))) : 80;
  const fInd = String((url && url.searchParams && url.searchParams.get('industry')) || '').trim().toLowerCase();
  const fCo = String((url && url.searchParams && url.searchParams.get('company')) || '').trim().toLowerCase();
  const fOutcome = String((url && url.searchParams && url.searchParams.get('outcome')) || '').trim().toLowerCase();
  const fAction = String((url && url.searchParams && url.searchParams.get('action')) || '').trim().toLowerCase();

  const isFullOwner = isOwnerOrFullGroupSession(effSess);
  const meId = String(effSess.sub || effSess.id || '').trim();
  const actorCoCache = new Map();
  const actorInCallerScope = async (actorIdRaw, actorEmailRaw) => {
    const aid = String(actorIdRaw || '').trim();
    const aem = String(actorEmailRaw || '').trim().toLowerCase();
    const ck = `${aid}|${aem}`;
    if (!actorCoCache.has(ck)) {
      let uRow = null;
      if (aid) uRow = await env.DB.prepare('SELECT companies FROM users WHERE id = ?1 LIMIT 1').bind(aid).first();
      if (!uRow && aem) uRow = await env.DB.prepare('SELECT companies FROM users WHERE lower(email) = ?1 LIMIT 1').bind(aem).first();
      const cos = parseAllowedCompanies(uRow ? uRow.companies : '');
      actorCoCache.set(ck, cos);
    }
    const allowed = actorCoCache.get(ck) || [];
    return allowed.some(aco => aco && aco !== '*' && canAccessSentinelScope(effSess, aco));
  };
  const res = await env.DB.prepare('SELECT * FROM geo_audit_log ORDER BY created_at DESC LIMIT 400').all();
  const out = [];
  for (const r of (res.results || [])) {
    if (!isFullOwner) {
      const rCo = String(r.company || '').trim();
      const rInd = String(r.industry || '').trim();
      if (rCo) {
        if (!canAccessSentinelScope(effSess, rCo)) continue;
      } else if (String(r.actor_user_id || '').trim() !== meId) {
        if (!(r.outcome === 'blocked_403' && await actorInCallerScope(r.actor_user_id, r.actor_email))) continue;
      }
      if (rInd && !canAccessGeoIndustrySession(effSess, rInd)) continue;
    }
    if (fInd && canonGeoIndustryKey(r.industry || '') !== canonGeoIndustryKey(fInd)) continue;
    if (fCo && String(r.company || '').trim().toLowerCase() !== fCo) continue;
    if (fOutcome && String(r.outcome || '').trim().toLowerCase() !== fOutcome) continue;
    if (fAction && String(r.action || '').trim().toLowerCase() !== fAction) continue;
    out.push({
      id: r.id,
      created_at: r.created_at,
      action: r.action,
      outcome: r.outcome,
      actor_user_id: r.actor_user_id,
      actor_email: r.actor_email,
      actor_name: r.actor_name,
      actor_role: r.actor_role,
      source: r.source,
      industry: r.industry,
      company: r.company,
      target_type: r.target_type,
      target_id: r.target_id,
      target_label: r.target_label,
      prev_lat: r.prev_lat != null ? Number(r.prev_lat) : null,
      prev_lng: r.prev_lng != null ? Number(r.prev_lng) : null,
      next_lat: r.next_lat != null ? Number(r.next_lat) : null,
      next_lng: r.next_lng != null ? Number(r.next_lng) : null,
      shift_meters: r.shift_meters != null ? Number(r.shift_meters) : null,
      detail: safeJsonParse(r.detail_json, {})
    });
    if (out.length >= limit) break;
  }
  return jsonResponse({ ok: true, audits: out, total: out.length });
}

function publicGateSuggestion(r) {
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    created_at: r.created_at,
    updated_at: r.updated_at,
    resolved_at: r.resolved_at || '',
    submitter_kind: r.submitter_kind,
    submitter_user_id: r.submitter_user_id || '',
    submitter_email: r.submitter_email || '',
    submitter_name: r.submitter_name || '',
    submitter_role: r.submitter_role || '',
    driver_label: r.driver_label || '',
    industry: r.industry || 'manufacturing',
    company: r.company || '',
    target_type: r.target_type || 'site',
    site_id: r.site_id || '',
    site_name: r.site_name || '',
    site_category: r.site_category || '',
    existing_lat: r.existing_lat != null ? Number(r.existing_lat) : null,
    existing_lng: r.existing_lng != null ? Number(r.existing_lng) : null,
    suggested_lat: Number(r.suggested_lat),
    suggested_lng: Number(r.suggested_lng),
    shift_meters: r.shift_meters != null ? Number(r.shift_meters) : null,
    accuracy_meters: r.accuracy_meters != null ? Number(r.accuracy_meters) : null,
    source_url: r.source_url || '',
    access_note: r.access_note || '',
    decider_user_id: r.decider_user_id || '',
    decider_email: r.decider_email || '',
    decider_name: r.decider_name || '',
    decider_role: r.decider_role || '',
    decision_note: r.decision_note || '',
    promoted_target_id: r.promoted_target_id || ''
  };
}

async function findExistingSiteCoordsEdge(db, { industry, company, site_id, site_name }) {
  if (!db) return null;
  const indKey = canonGeoIndustryKey(industry || 'Manufacturing').toLowerCase() || 'manufacturing';
  const nk = normGeoKeyToken(site_name);
  const sid = String(site_id || '').trim();
  const coNorm = canonicalizeCompanyName(company || '').toLowerCase();

  if (indKey === 'manufacturing') {
    if (sid) {
      const rId = await db.prepare('SELECT * FROM sites WHERE id = ?1 LIMIT 1').bind(sid).first();
      if (rId) {
        const h = hydrateRowJson(rId);
        const c = extractEffectivePinCoords(h);
        return { lat: c ? c.lat : null, lng: c ? c.lng : null, site_id: rId.id, site_name: h.name || rId.name || site_name, site_category: h.site_category || '', company: h.company || company };
      }
    }
    if (nk) {
      const rows = (await db.prepare('SELECT * FROM sites WHERE lower(trim(name)) = ?1').bind(nk).all()).results || [];
      for (const r of rows) {
        const h = hydrateRowJson(r);
        if (coNorm && canonicalizeCompanyName(h.company || '').toLowerCase() !== coNorm) continue;
        const c = extractEffectivePinCoords(h);
        if (c) return { lat: c.lat, lng: c.lng, site_id: r.id, site_name: h.name || r.name, site_category: h.site_category || '', company: h.company || company };
      }
    }
  } else if (sid || nk) {
    if (sid) {
      const rCust = await db.prepare('SELECT row_id, company, payload_json FROM industry_custom_rows WHERE row_id = ?1 LIMIT 1').bind(sid).first();
      if (rCust) {
        const obj = safeJsonParse(rCust.payload_json, {});
        const c = extractEffectivePinCoords(obj);
        if (c) return { lat: c.lat, lng: c.lng, site_id: sid, site_name: obj.siteName || obj.name || site_name, site_category: obj.site_category || '', company: obj.company || rCust.company || company };
      }
    }
    const custRows = (await db.prepare('SELECT bucket, row_id, company, payload_json FROM industry_custom_rows WHERE COALESCE(voided, 0) = 0').all()).results || [];
    for (const r of custRows) {
      const obj = safeJsonParse(r.payload_json, null);
      if (!obj || typeof obj !== 'object') continue;
      const rInd = canonGeoIndustryKey(inferDomainIndustry(obj, r.bucket) || '').toLowerCase();
      if (rInd !== indKey) continue;
      const rCo = canonicalizeCompanyName(obj.company || r.company || obj.resort || obj.entity || '').toLowerCase();
      if (coNorm && rCo && rCo !== coNorm) continue;
      const rNm = normGeoKeyToken(obj.siteName || obj.name || obj.property || obj.unit || obj.title || '');
      if ((sid && String(r.row_id || '').trim() === sid) || (nk && rNm === nk)) {
        const c = extractEffectivePinCoords(obj);
        if (c) return { lat: c.lat, lng: c.lng, site_id: String(r.row_id || sid), site_name: obj.siteName || obj.name || site_name, site_category: obj.site_category || '', company: obj.company || r.company || company };
      }
    }
    const editRows = (await db.prepare('SELECT edit_key, payload_json FROM industry_row_edits WHERE COALESCE(voided, 0) = 0').all()).results || [];
    for (const er of editRows) {
      const eobj = safeJsonParse(er.payload_json, null);
      if (!eobj || typeof eobj !== 'object') continue;
      const eInd = canonGeoIndustryKey(inferDomainIndustry(eobj, er.edit_key) || '').toLowerCase();
      if (eInd !== indKey) continue;
      const eCo = canonicalizeCompanyName(eobj.company || eobj.resort || eobj.entity || '').toLowerCase();
      if (coNorm && eCo && eCo !== coNorm) continue;
      const ePid = normGeoKeyToken(eobj.primaryId || '');
      const eSn = normGeoKeyToken(eobj.siteName || eobj.primaryId || '');
      if ((sid && ePid === normGeoKeyToken(sid)) || (nk && (eSn === nk || ePid === nk))) {
        const c = extractEffectivePinCoords(eobj);
        if (c) return { lat: c.lat, lng: c.lng, site_id: String(eobj.primaryId || sid), site_name: eobj.siteName || eobj.primaryId || site_name, site_category: eobj.site_category || '', company: eobj.company || company };
      }
    }
  }

  const kvRow = await db.prepare("SELECT payload_json FROM edge_kv_store WHERE doc_key = 'geo_config'").first();
  const geo = kvRow ? safeJsonParse(kvRow.payload_json, null) : null;
  if (geo && geo.sites && typeof geo.sites === 'object') {
    for (const [k, v] of Object.entries(geo.sites)) {
      if (!v || typeof v !== 'object') continue;
      const d = describeGeoSiteEntry(k, v);
      if (d.indKey !== indKey) continue;
      if (coNorm && d.companyNorm && d.companyNorm !== coNorm) continue;
      if ((sid && d.tokens.has(normGeoKeyToken(sid))) || (nk && d.tokens.has(nk))) {
        const c = extractEffectivePinCoords(v);
        if (c) return { lat: c.lat, lng: c.lng, site_id: sid || String(v.id || ''), site_name: v.name || site_name, site_category: v.site_category || d.cat || '', company: v.company || company };
      }
    }
  }
  return null;
}

async function upsertGeoConfigWithCas(db, buildNextFn, nowIso) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const kvRow = await db.prepare("SELECT payload_json, rev FROM edge_kv_store WHERE doc_key = 'geo_config'").first();
    const prevDoc = (kvRow && safeJsonParse(kvRow.payload_json, {})) || {};
    const nextDoc = buildNextFn(prevDoc);
    if (nextDoc && typeof nextDoc === 'object') nextDoc.updatedAt = nowIso;
    const raw = JSON.stringify(nextDoc || {});
    if (kvRow) {
      const curRev = Number(kvRow.rev ?? 0);
      const upd = await db.prepare(
        "UPDATE edge_kv_store SET payload_json = ?1, updated_at = ?2, rev = rev + 1 WHERE doc_key = 'geo_config' AND COALESCE(rev, 0) = ?3"
      ).bind(raw, nowIso, curRev).run();
      if (upd && upd.meta && Number(upd.meta.changes || 0) === 1) {
        return { ok: true, doc: nextDoc, prevDoc };
      }
    } else {
      const ins = await db.prepare(
        "INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev) VALUES ('geo_config', ?1, ?2, 1) ON CONFLICT(doc_key) DO NOTHING"
      ).bind(raw, nowIso).run();
      if (ins && ins.meta && Number(ins.meta.changes || 0) === 1) {
        return { ok: true, doc: nextDoc, prevDoc: {} };
      }
    }
  }
  return { ok: false, status: 409, error: 'Concurrent geo_config modification conflict; please retry.' };
}

async function buildGeoConfigCasBatchStmt(db, buildNextFn, nowIso) {
  const kvRow = await db.prepare("SELECT payload_json, rev FROM edge_kv_store WHERE doc_key = 'geo_config'").first();
  const prevDoc = (kvRow && safeJsonParse(kvRow.payload_json, {})) || {};
  const nextDoc = buildNextFn(prevDoc);
  if (nextDoc && typeof nextDoc === 'object') nextDoc.updatedAt = nowIso;
  const raw = JSON.stringify(nextDoc || {});
  if (kvRow) {
    const curRev = Number(kvRow.rev ?? 0);
    const stmt = db.prepare(
      `INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev)
       VALUES (
         'geo_config',
         CASE WHEN (SELECT COALESCE(rev, 0) FROM edge_kv_store WHERE doc_key = 'geo_config') = ?3 THEN ?1 ELSE NULL END,
         ?2,
         ?3 + 1
       )
       ON CONFLICT(doc_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at,
         rev = COALESCE(edge_kv_store.rev, 0) + 1`
    ).bind(raw, nowIso, curRev);
    return { stmt, doc: nextDoc, prevDoc };
  }
  const stmt = db.prepare(
    "INSERT INTO edge_kv_store (doc_key, payload_json, updated_at, rev) VALUES ('geo_config', ?1, ?2, 1)"
  ).bind(raw, nowIso);
  return { stmt, doc: nextDoc, prevDoc: {} };
}

async function promoteGatePinEdge(db, row, deciderSession, nowIso) {
  const lat = Number(row.suggested_lat);
  const lng = Number(row.suggested_lng);
  const indKey = canonGeoIndustryKey(row.industry || 'Manufacturing').toLowerCase() || 'manufacturing';
  const co = canonicalizeCompanyName(row.company || '');
  const sName = String(row.site_name || '').trim();
  const nk = normGeoKeyToken(sName);
  const cat = normGeoSiteCat(row.site_category);
  const storePfx = geoStorePrefixForInd(indKey);
  const deciderEmail = String((deciderSession && deciderSession.email) || '');
  const clearedRoutePairs = [];
  const batchStmts = [];
  let promotedTargetId = String(row.site_id || '').trim();

  // 1. Prepare atomic relational statements across sites, industry_custom_rows, and industry_row_edits
  {
    let siteRow = null;
    if (promotedTargetId) {
      siteRow = await db.prepare('SELECT * FROM sites WHERE id = ?1 LIMIT 1').bind(promotedTargetId).first();
    }
    if (!siteRow && nk) {
      const candRows = (await db.prepare('SELECT * FROM sites WHERE lower(trim(name)) = ?1').bind(nk).all()).results || [];
      siteRow = candRows.find(r => {
        const h = hydrateRowJson(r);
        if (co && canonicalizeCompanyName(h.company || '').toLowerCase() !== co.toLowerCase()) return false;
        const rInd = canonGeoIndustryKey(h._industry || h.industry || 'Manufacturing').toLowerCase() || 'manufacturing';
        return rInd === indKey;
      }) || null;
    }
    if (siteRow) {
      const hyd = hydrateRowJson(siteRow);
      hyd.latitude = lat;
      hyd.longitude = lng;
      hyd._pinCleared = false;
      delete hyd.pin_cleared;
      delete hyd.pinCleared;
      stripSiteAliasCoordKeys(hyd);
      hyd.modified_by = deciderEmail;
      hyd.modified_at = nowIso;
      const prepSite = await prepareUpsertTableRecordStmt(db, 'sites', hyd);
      if (!prepSite.ok) throw new Error(prepSite.error || 'Failed to prepare sites update');
      batchStmts.push(prepSite.stmt);
      promotedTargetId = String(siteRow.id);
    }
  }
  if (indKey !== 'manufacturing') {
    const icrHits = [];
    if (promotedTargetId) {
      const oneIcr = await db.prepare('SELECT * FROM industry_custom_rows WHERE row_id = ?1 LIMIT 1').bind(promotedTargetId).first();
      if (oneIcr) icrHits.push(oneIcr);
    }
    if (!icrHits.length && nk) {
      const allIcr = (await db.prepare('SELECT * FROM industry_custom_rows WHERE COALESCE(voided, 0) = 0').all()).results || [];
      for (const icrCand of allIcr) {
        const cobj = safeJsonParse(icrCand.payload_json, null);
        if (!cobj || typeof cobj !== 'object') continue;
        const cInd = canonGeoIndustryKey(inferDomainIndustry(cobj, icrCand.bucket) || '').toLowerCase();
        if (cInd !== indKey) continue;
        const cCo = canonicalizeCompanyName(cobj.company || icrCand.company || cobj.resort || cobj.entity || '').toLowerCase();
        if (co && cCo && cCo !== co.toLowerCase()) continue;
        const cNm = normGeoKeyToken(cobj.siteName || cobj.name || cobj.property || cobj.unit || cobj.title || '');
        if (cNm === nk) icrHits.push(icrCand);
      }
    }
    for (const icr of icrHits) {
      const obj = safeJsonParse(icr.payload_json, {});
      obj.lat = lat;
      obj.lng = lng;
      obj.latitude = lat;
      obj.longitude = lng;
      obj._pinCleared = false;
      delete obj.pin_cleared;
      delete obj.pinCleared;
      obj.updated_at = nowIso;
      const nextRev = Number(icr.rev || 1) + 1;
      batchStmts.push(
        db.prepare(
          'INSERT OR REPLACE INTO industry_custom_rows (bucket, row_id, company, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5,?6,?7)'
        ).bind(icr.bucket, icr.row_id, icr.company || co, nextRev, Number(icr.voided || 0), nowIso, JSON.stringify(obj))
      );
      if (!promotedTargetId) promotedTargetId = String(icr.row_id);
    }
    const allEdits = (await db.prepare('SELECT * FROM industry_row_edits WHERE COALESCE(voided, 0) = 0').all()).results || [];
    for (const er of allEdits) {
      const eobj = safeJsonParse(er.payload_json, null);
      if (!eobj || typeof eobj !== 'object') continue;
      const eInd = canonGeoIndustryKey(inferDomainIndustry(eobj, er.edit_key) || '').toLowerCase();
      if (eInd !== indKey) continue;
      const eCo = canonicalizeCompanyName(eobj.company || eobj.resort || eobj.entity || '').toLowerCase();
      if (co && eCo && eCo !== co.toLowerCase()) continue;
      const ePid = normGeoKeyToken(eobj.primaryId || '');
      const eSn = normGeoKeyToken(eobj.siteName || eobj.primaryId || '');
      if ((promotedTargetId && ePid === normGeoKeyToken(promotedTargetId)) || (nk && (eSn === nk || ePid === nk))) {
        const nextEdit = Object.assign({}, eobj, {
          latitude: lat,
          longitude: lng,
          _pinCleared: false,
          updated_at: nowIso,
          updatedAt: nowIso,
          rev: Number(eobj.rev || er.rev || 0) + 1,
          _revBumped: true
        });
        delete nextEdit.pin_cleared;
        delete nextEdit.pinCleared;
        batchStmts.push(
          db.prepare(
            'INSERT OR REPLACE INTO industry_row_edits (edit_key, rev, voided, updated_at, payload_json) VALUES (?1,?2,?3,?4,?5)'
          ).bind(er.edit_key, Number(er.rev || 1) + 1, Number(er.voided || 0), nowIso, JSON.stringify(nextEdit))
        );
        if (!promotedTargetId && eobj.primaryId) promotedTargetId = String(eobj.primaryId);
      }
    }
  }

  // 2. Prepare atomic CAS statement for canonical geo_config.sites + stale verifiedRoutes (> 50m shift or previously unpinned)
  let resolvedTargetKeys = [];
  const casPrep = await buildGeoConfigCasBatchStmt(db, (prevGeo) => {
    clearedRoutePairs.length = 0;
    const geo = Object.assign({ companyHubs: {}, regions: {}, sites: {}, pairKmOverrides: {}, verifiedRoutes: {}, _pairKmTs: {}, _deletedKeys: {} }, prevGeo || {});
    if (!geo.sites || typeof geo.sites !== 'object') geo.sites = {};
    if (!geo.verifiedRoutes || typeof geo.verifiedRoutes !== 'object') geo.verifiedRoutes = {};
    if (!geo._deletedKeys || typeof geo._deletedKeys !== 'object') geo._deletedKeys = {};

    const entryObj = {
      name: sName,
      site_category: cat || 'supplier',
      latitude: lat,
      longitude: lng,
      company: co,
      updated_at: nowIso,
      updatedBy: deciderEmail,
      source: 'gate_promotion',
      _pinCleared: false
    };
    if (promotedTargetId) entryObj.id = promotedTargetId;

    const targetKeys = new Set();
    if (cat) targetKeys.add(`${storePfx}${cat}:${nk}`);
    const oppCat = cat === 'customer' ? 'supplier' : (cat === 'supplier' ? 'customer' : '');
    const hasOppTwin = Boolean(oppCat && (geo.sites[`${storePfx}${oppCat}:${nk}`] || geo.sites[`${storePfx}${nk}`]));
    if (!hasOppTwin || !cat) targetKeys.add(`${storePfx}${nk}`);

    for (const [ek, ev] of Object.entries(geo.sites)) {
      if (!ev || typeof ev !== 'object') continue;
      const desc = describeGeoSiteEntry(ek, ev);
      if (desc.indKey !== indKey) continue;
      if (co && desc.companyNorm && desc.companyNorm !== co.toLowerCase()) continue;
      if ((promotedTargetId && desc.tokens.has(normGeoKeyToken(promotedTargetId))) || (nk && desc.tokens.has(nk))) {
        if (!oppCat || !desc.cat || desc.cat === cat) targetKeys.add(ek);
      }
    }
    for (const tk of targetKeys) {
      geo.sites[tk] = Object.assign({}, geo.sites[tk] || {}, entryObj);
      delete geo._deletedKeys[`sites:${tk}`];
    }
    resolvedTargetKeys = Array.from(targetKeys);

    const shouldClearRoutes = row.shift_meters == null || Number(row.shift_meters) > 50;
    if (shouldClearRoutes && nk) {
      const segNeedle = `site:${nk}`;
      for (const vrKey of Object.keys(geo.verifiedRoutes)) {
        const vrSplit = splitGeoBucketKey(vrKey, geo.verifiedRoutes[vrKey], 'manufacturing');
        if (vrSplit.indKey !== indKey) continue;
        const parts = vrSplit.bodyStr.split('||').map(x => normGeoKeyToken(x));
        if (parts.some(p => p === segNeedle || p === nk)) {
          delete geo.verifiedRoutes[vrKey];
          geo._deletedKeys[`verifiedRoutes:${vrKey}`] = nowIso;
          clearedRoutePairs.push(vrKey);
        }
      }
    }
    return geo;
  }, nowIso);

  return { promotedTargetId: promotedTargetId || resolvedTargetKeys[0] || '', clearedRoutePairs, batchStmts, geoCasStmt: casPrep.stmt };
}

async function patchPromotedMfgStoreEdge(db, row, promotedTargetId, deciderEmail, nowIso) {
  const lat = Number(row.suggested_lat);
  const lng = Number(row.suggested_lng);
  const indKey = canonGeoIndustryKey(row.industry || 'Manufacturing').toLowerCase() || 'manufacturing';
  const co = canonicalizeCompanyName(row.company || '');
  const nk = normGeoKeyToken(row.site_name || '');
  try {
    await patchMfgStoreSubDoc(db, doc => {
      if (doc.customRecords && Array.isArray(doc.customRecords.sites)) {
        const idx = doc.customRecords.sites.findIndex(x => {
          if (!x) return false;
          if (promotedTargetId && String(x.id) === promotedTargetId) return true;
          const xInd = canonGeoIndustryKey(x._industry || x.industry || 'Manufacturing').toLowerCase() || 'manufacturing';
          return xInd === indKey && normGeoKeyToken(x.name) === nk && (!co || canonicalizeCompanyName(x.company || '').toLowerCase() === co.toLowerCase());
        });
        if (idx >= 0) {
          const nextSite = Object.assign({}, doc.customRecords.sites[idx], {
            latitude: lat, longitude: lng, _pinCleared: false, modified_by: deciderEmail, modified_at: nowIso
          });
          delete nextSite.pin_cleared;
          delete nextSite.pinCleared;
          doc.customRecords.sites[idx] = nextSite;
        }
      }
      if (indKey !== 'manufacturing' && doc.industryCustomRows && typeof doc.industryCustomRows === 'object') {
        for (const [bk, arr] of Object.entries(doc.industryCustomRows)) {
          if (!Array.isArray(arr)) continue;
          for (let i = 0; i < arr.length; i++) {
            const x = arr[i];
            if (!x) continue;
            if (canonGeoIndustryKey(inferDomainIndustry(x, bk) || '').toLowerCase() !== indKey) continue;
            const xNm = normGeoKeyToken(x.siteName || x.name || x.property || x.unit || '');
            if ((promotedTargetId && String(x.id || x.code || '') === promotedTargetId) || (nk && xNm === nk && (!co || canonicalizeCompanyName(x.company || '').toLowerCase() === co.toLowerCase()))) {
              arr[i] = Object.assign({}, x, { lat, lng, latitude: lat, longitude: lng, _pinCleared: false, updated_at: nowIso });
            }
          }
        }
      }
      if (indKey !== 'manufacturing' && doc.industryRowEdits && typeof doc.industryRowEdits === 'object') {
        for (const [ek, eobj] of Object.entries(doc.industryRowEdits)) {
          if (!eobj || typeof eobj !== 'object') continue;
          if (canonGeoIndustryKey(inferDomainIndustry(eobj, ek) || '').toLowerCase() !== indKey) continue;
          const eCo = canonicalizeCompanyName(eobj.company || eobj.resort || eobj.entity || '').toLowerCase();
          if (co && eCo && eCo !== co.toLowerCase()) continue;
          const ePid = normGeoKeyToken(eobj.primaryId || '');
          const eSn = normGeoKeyToken(eobj.siteName || eobj.primaryId || '');
          if ((promotedTargetId && ePid === normGeoKeyToken(promotedTargetId)) || (nk && (eSn === nk || ePid === nk))) {
            doc.industryRowEdits[ek] = Object.assign({}, eobj, {
              latitude: lat, longitude: lng, _pinCleared: false, updated_at: nowIso, updatedAt: nowIso, rev: Number(eobj.rev || 0) + 1, _revBumped: true
            });
          }
        }
      }
    }, deciderEmail);
  } catch (_) {}
}

export async function handleGeoGateSuggestions(request, env, session, body, url) {
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  await ensureGeoGateSuggestionsSchema(env.DB);
  const rawTok = String((url && url.searchParams && url.searchParams.get('gate_token')) || (body && body.gate_token) || '').trim();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ipHash = await hashClientIp(request);

  if (rawTok) {
    const vTok = await verifyDriverGateToken(rawTok, env);
    if (!vTok.ok) return jsonResponse({ ok: false, code: vTok.code, error: vTok.error }, vTok.status || 403);
    const cl = vTok.claims;
    const tokSubmitterId = `gt:${cl.jti}`;
    if (request.method === 'GET') {
      const curSite = await findExistingSiteCoordsEdge(env.DB, {
        industry: cl.ind, company: cl.co, site_id: cl.sid, site_name: cl.sn
      });
      const subRows = (await env.DB.prepare(
        'SELECT * FROM geo_gate_suggestions WHERE submitter_user_id = ?1 ORDER BY created_at DESC LIMIT 15'
      ).bind(tokSubmitterId).all()).results || [];
      return jsonResponse({
        ok: true,
        target: {
          industry: cl.ind,
          company: cl.co,
          site_id: (curSite && curSite.site_id) || cl.sid,
          site_name: (curSite && curSite.site_name) || cl.sn,
          site_category: (curSite && curSite.site_category) || cl.sc,
          target_type: cl.tt,
          driver_label: cl.dl,
          existing_lat: curSite ? curSite.lat : null,
          existing_lng: curSite ? curSite.lng : null,
          exp: cl.exp
        },
        my_submissions: subRows.map(publicGateSuggestion)
      });
    }
    if (isDemoHeader(request)) return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
    const op = String((body && body.op) || 'create').trim().toLowerCase();
    if (op === 'cancel') {
      const sid = String((body && body.id) || '').trim();
      if (!sid) return jsonResponse({ ok: false, error: 'Suggestion id required.' }, 400);
      const upd = await env.DB.prepare(
        "UPDATE geo_gate_suggestions SET status = 'cancelled', resolved_at = ?1, updated_at = ?1 WHERE id = ?2 AND submitter_user_id = ?3 AND status = 'pending'"
      ).bind(nowIso, sid, tokSubmitterId).run();
      if (!upd || !upd.meta || Number(upd.meta.changes || 0) !== 1) {
        return jsonResponse({ ok: false, error: 'Pending suggestion not found or already decided.' }, 409);
      }
      const rowAfter = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1').bind(sid).first();
      return jsonResponse({ ok: true, suggestion: publicGateSuggestion(rowAfter) });
    }
    if (op !== 'create') {
      return jsonResponse({ ok: false, error: 'Driver gate token only supports gate coordinate submission.' }, 403);
    }
    const rl = await checkD1RateLimit(env, `gate-tok:${cl.jti}:${ipHash}`, 8, 3600, { failClosed: true });
    if (!rl.allowed) return jsonResponse({ ok: false, error: 'Rate limit reached for this gate pin link.' }, 429);

    const la = Number(body && (body.suggested_lat ?? body.lat ?? body.latitude));
    const ln = Number(body && (body.suggested_lng ?? body.lng ?? body.longitude));
    if (!isValidLatLngPair(la, ln)) {
      return jsonResponse({ ok: false, error: 'Valid non-zero latitude/longitude coordinates are required.' }, 400);
    }
    const rLat = Math.round(la * 1e6) / 1e6;
    const rLng = Math.round(ln * 1e6) / 1e6;
    const dupRow = await env.DB.prepare(
      "SELECT suggested_lat, suggested_lng FROM geo_gate_suggestions WHERE submitter_user_id = ?1 AND status = 'pending' AND industry = ?2 AND company = ?3 AND lower(trim(site_name)) = ?4 AND created_at > ?5 LIMIT 1"
    ).bind(tokSubmitterId, cl.ind, cl.co, normGeoKeyToken(cl.sn), new Date(nowMs - 60000).toISOString()).first();
    if (dupRow && (haversineMetersEdge(dupRow.suggested_lat, dupRow.suggested_lng, rLat, rLng) ?? 999) < 5) {
      return jsonResponse({ ok: false, error: 'A matching pending gate pin suggestion was already submitted.' }, 409);
    }
    const curSite = await findExistingSiteCoordsEdge(env.DB, {
      industry: cl.ind, company: cl.co, site_id: cl.sid, site_name: cl.sn
    });
    const exLat = curSite && curSite.lat != null ? curSite.lat : null;
    const exLng = curSite && curSite.lng != null ? curSite.lng : null;
    const shiftM = (exLat !== null && exLng !== null) ? haversineMetersEdge(exLat, exLng, rLat, rLng) : null;
    const accM = (body && body.accuracy_meters != null && Number.isFinite(Number(body.accuracy_meters)) && Number(body.accuracy_meters) >= 0)
      ? Math.min(50000, Math.round(Number(body.accuracy_meters))) : null;
    let srcUrl = String((body && body.source_url) || '').trim().slice(0, 400);
    if (srcUrl && !/^https?:\/\//i.test(srcUrl)) srcUrl = '';
    const note = String((body && (body.access_note ?? body.note)) || '').trim().slice(0, 400);
    const drvLbl = String((body && body.driver_label) || cl.dl || 'Driver Gate Link').trim().slice(0, 80);
    const rb = new Uint8Array(6);
    crypto.getRandomValues(rb);
    const id = 'gs_' + nowMs + '_' + Array.from(rb).map(b => b.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare(
      `INSERT INTO geo_gate_suggestions (
        id, status, created_at, updated_at, resolved_at, submitter_kind, submitter_user_id, submitter_email, submitter_name, submitter_role, driver_label,
        industry, company, target_type, site_id, site_name, site_category, existing_lat, existing_lng, suggested_lat, suggested_lng, shift_meters, accuracy_meters, source_url, access_note, ip_hash
      ) VALUES (?1,'pending',?2,?2,'','driver_link',?3,'',?4,'Driver Link',?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)`
    ).bind(
      id, nowIso, tokSubmitterId, drvLbl, drvLbl,
      cl.ind, cl.co, cl.tt || 'site', (curSite && curSite.site_id) || cl.sid, (curSite && curSite.site_name) || cl.sn, (curSite && curSite.site_category) || cl.sc,
      exLat, exLng, rLat, rLng, shiftM, accM, srcUrl, note, ipHash
    ).run();
    const createdRow = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1').bind(id).first();
    return jsonResponse({ ok: true, suggestion: publicGateSuggestion(createdRow) });
  }

  if (isDemoHeader(request)) {
    if (request.method === 'GET') return jsonResponse({ ok: true, demo: true, suggestions: [], canApprove: false });
    return jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  }
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);

  const geoAccess = await resolveGeoWriteAccess(env.DB, session);
  const effSess = geoAccess.effectiveSession || session;
  const perms = getSessionWritePerms(effSess);
  const meId = String(effSess.sub || effSess.id || '').trim();
  const meEmail = String(effSess.email || '').trim().toLowerCase();
  const isOwnerFull = isOwnerOrFullGroupSession(effSess);
  const canApprove = Boolean(geoAccess.canWriteGeo);
  const canSeeRowRls = (row) => {
    if (!row) return false;
    if (isOwnerFull) return true;
    const rCo = String(row.company || '').trim();
    const rInd = String(row.industry || '').trim();
    if (rCo && !canAccessCompany(effSess, rCo)) return false;
    if (rInd && !canAccessGeoIndustrySession(effSess, rInd)) return false;
    return Boolean(rCo);
  };

  if (request.method === 'GET') {
    const sid = String((url && url.searchParams && url.searchParams.get('id')) || '').trim();
    if (sid) {
      const row = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1 LIMIT 1').bind(sid).first();
      if (!row) return jsonResponse({ ok: false, error: 'Suggestion not found.' }, 404);
      const isMine = String(row.submitter_user_id || '') === meId;
      if (!isMine && !(canApprove && canSeeRowRls(row))) return jsonResponse({ ok: false, error: 'Suggestion not found.' }, 404);
      return jsonResponse({ ok: true, suggestion: publicGateSuggestion(row), canApprove });
    }
    const statusQ = String((url && url.searchParams && url.searchParams.get('status')) || '').trim().toLowerCase();
    if (statusQ === 'pending') {
      if (!canApprove) return jsonResponse({ ok: true, canApprove: false, suggestions: [] });
      const rows = (await env.DB.prepare("SELECT * FROM geo_gate_suggestions WHERE status = 'pending' ORDER BY created_at DESC LIMIT 200").all()).results || [];
      const out = rows.filter(canSeeRowRls).slice(0, 60).map(publicGateSuggestion);
      return jsonResponse({ ok: true, canApprove: true, suggestions: out });
    }
    if (String((url && url.searchParams && url.searchParams.get('mine')) || '').trim() === '1') {
      const since = new Date(nowMs - 30 * 86400000).toISOString();
      const rows = (await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE submitter_user_id = ?1 AND created_at > ?2 ORDER BY created_at DESC LIMIT 30').bind(meId, since).all()).results || [];
      return jsonResponse({ ok: true, canApprove, suggestions: rows.map(publicGateSuggestion) });
    }
    return jsonResponse({ ok: false, error: 'Specify id, status=pending, or mine=1.' }, 400);
  }

  const op = String((body && body.op) || '').trim().toLowerCase();
  if (op === 'mint_link') {
    const canMint = Boolean(canApprove || perms.roleKey === 'Supervisor' || perms.canEnterAny || session.kiosk || perms.roleKey === 'Kiosk' || /\bkiosk\b/i.test(String(effSess.role || '')));
    if (!canMint) {
      return jsonResponse({ ok: false, error: 'Seat does not have permission to generate driver gate links.' }, 403);
    }
    const co = canonicalizeCompanyName((body && (body.company || body.resort || body.entity)) || '');
    const ind = canonGeoIndustryKey((body && body.industry) || 'manufacturing') || 'manufacturing';
    const siteId = String((body && body.site_id) || '').trim().slice(0, 80);
    const siteName = String((body && body.site_name) || '').trim().slice(0, 160);
    const siteCat = normGeoSiteCat((body && body.site_category) || '') || String((body && body.site_category) || '').trim().slice(0, 40);
    const driverLabel = String((body && body.driver_label) || '').trim().slice(0, 80);
    const ttlHours = Math.max(1, Math.min(168, Number((body && body.ttl_hours) || 72)));
    if (!co || (!siteName && !siteId)) {
      return jsonResponse({ ok: false, error: 'Company and site name or ID are required.' }, 400);
    }
    if (!isOwnerFull && (!canAccessCompany(effSess, co) || !canAccessGeoIndustrySession(effSess, ind))) {
      return jsonResponse({ ok: false, error: 'Row-level security: unauthorized entity or industry.' }, 403);
    }
    const minted = await mintDriverGateToken({
      industry: ind,
      company: co,
      site_id: siteId,
      site_name: siteName,
      site_category: siteCat,
      target_type: String((body && body.target_type) || 'site').trim(),
      driver_label: driverLabel,
      minted_by_email: meEmail,
      minted_by_id: meId
    }, env, ttlHours);
    if (!minted || !minted.ok) {
      return jsonResponse({ ok: false, code: (minted && minted.code) || 'secret_missing', error: (minted && minted.error) || 'Gate token signing secret is not configured.' }, (minted && minted.status) || 503);
    }
    return jsonResponse({
      ok: true,
      token: minted.token,
      url_param: `?gate_pin=${encodeURIComponent(minted.token)}`,
      expires_in_hours: ttlHours,
      expires_at: new Date(minted.claims.exp * 1000).toISOString()
    });
  }

  if (op === 'create') {
    const co = canonicalizeCompanyName((body && (body.company || body.resort || body.entity)) || '');
    const ind = canonGeoIndustryKey((body && body.industry) || 'manufacturing') || 'manufacturing';
    const siteId = String((body && body.site_id) || '').trim().slice(0, 80);
    const siteName = String((body && body.site_name) || '').trim().slice(0, 160);
    const siteCat = normGeoSiteCat((body && body.site_category) || '') || String((body && body.site_category) || '').trim().slice(0, 40);
    const tt = String((body && body.target_type) || (ind === 'manufacturing' ? 'site' : 'domain_location')).trim().slice(0, 32);
    if (!co || (!siteName && !siteId)) {
      return jsonResponse({ ok: false, error: 'Company and site name are required.' }, 400);
    }
    if (!isOwnerFull && (!canAccessCompany(effSess, co) || !canAccessGeoIndustrySession(effSess, ind))) {
      await recordGeoAuditEvent(env.DB, request, effSess, {
        outcome: 'blocked_403', action: 'blocked_403', source: 'gate_promotion', industry: ind, company: co,
        target_type: tt, target_id: siteId, target_label: siteName || siteId, detail: { op: 'create', error: 'RLS rejected gate suggestion' }
      });
      return jsonResponse({ ok: false, error: 'Row-level security: cannot submit gate suggestion outside your assigned companies or industries.' }, 403);
    }
    const la = Number(body && (body.suggested_lat ?? body.lat ?? body.latitude));
    const ln = Number(body && (body.suggested_lng ?? body.lng ?? body.longitude));
    if (!isValidLatLngPair(la, ln)) {
      return jsonResponse({ ok: false, error: 'Valid non-zero coordinates are required.' }, 400);
    }
    const rLat = Math.round(la * 1e6) / 1e6;
    const rLng = Math.round(ln * 1e6) / 1e6;
    const pendCnt = Number(((await env.DB.prepare("SELECT COUNT(*) AS n FROM geo_gate_suggestions WHERE submitter_user_id = ?1 AND status = 'pending'").bind(meId).first()) || {}).n || 0);
    if (pendCnt >= 10) return jsonResponse({ ok: false, error: 'Maximum 10 pending gate pin suggestions allowed per seat.' }, 429);
    const hrCnt = Number(((await env.DB.prepare('SELECT COUNT(*) AS n FROM geo_gate_suggestions WHERE submitter_user_id = ?1 AND created_at > ?2').bind(meId, new Date(nowMs - 3600000).toISOString()).first()) || {}).n || 0);
    if (hrCnt >= 30) return jsonResponse({ ok: false, error: 'Hourly gate suggestion limit (30/hr) reached.' }, 429);

    const dup = await env.DB.prepare(
      "SELECT suggested_lat, suggested_lng FROM geo_gate_suggestions WHERE submitter_user_id = ?1 AND status = 'pending' AND industry = ?2 AND company = ?3 AND lower(trim(site_name)) = ?4 AND created_at > ?5 LIMIT 1"
    ).bind(meId, ind, co, normGeoKeyToken(siteName || siteId), new Date(nowMs - 60000).toISOString()).first();
    if (dup && (haversineMetersEdge(dup.suggested_lat, dup.suggested_lng, rLat, rLng) ?? 999) < 5) {
      return jsonResponse({ ok: false, error: 'A matching pending gate pin suggestion already exists.' }, 409);
    }
    const curSite = await findExistingSiteCoordsEdge(env.DB, { industry: ind, company: co, site_id: siteId, site_name: siteName });
    const hasValidExFallback = isValidLatLngPair(body && body.existing_lat, body && body.existing_lng);
    const exLat = curSite && curSite.lat != null ? curSite.lat : (hasValidExFallback ? Math.round(Number(body.existing_lat) * 1e6) / 1e6 : null);
    const exLng = curSite && curSite.lng != null ? curSite.lng : (hasValidExFallback ? Math.round(Number(body.existing_lng) * 1e6) / 1e6 : null);
    const shiftM = (exLat !== null && exLng !== null) ? haversineMetersEdge(exLat, exLng, rLat, rLng) : null;
    const accM = (body && body.accuracy_meters != null && Number.isFinite(Number(body.accuracy_meters)) && Number(body.accuracy_meters) >= 0)
      ? Math.min(50000, Math.round(Number(body.accuracy_meters))) : null;
    let srcUrl = String((body && body.source_url) || '').trim().slice(0, 400);
    if (srcUrl && !/^https?:\/\//i.test(srcUrl)) srcUrl = '';
    const note = String((body && (body.access_note ?? body.note)) || '').trim().slice(0, 400);
    const subKind = (session.kiosk || /kiosk/i.test(String(effSess.role || ''))) ? 'kiosk' : 'viewer';
    const rb = new Uint8Array(6);
    crypto.getRandomValues(rb);
    const id = 'gs_' + nowMs + '_' + Array.from(rb).map(b => b.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare(
      `INSERT INTO geo_gate_suggestions (
        id, status, created_at, updated_at, resolved_at, submitter_kind, submitter_user_id, submitter_email, submitter_name, submitter_role, driver_label,
        industry, company, target_type, site_id, site_name, site_category, existing_lat, existing_lng, suggested_lat, suggested_lng, shift_meters, accuracy_meters, source_url, access_note, ip_hash
      ) VALUES (?1,'pending',?2,?2,'',?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)`
    ).bind(
      id, nowIso, subKind, meId, meEmail,
      String(effSess.name || effSess.full_name || meEmail).slice(0, 120),
      String(effSess.role || 'Viewer').slice(0, 64),
      String((body && body.driver_label) || '').trim().slice(0, 80),
      ind, co, tt, (curSite && curSite.site_id) || siteId, (curSite && curSite.site_name) || siteName, (curSite && curSite.site_category) || siteCat,
      exLat, exLng, rLat, rLng, shiftM, accM, srcUrl, note, ipHash
    ).run();
    const createdRow = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1').bind(id).first();
    return jsonResponse({ ok: true, suggestion: publicGateSuggestion(createdRow) });
  }

  if (op === 'cancel') {
    const sid = String((body && body.id) || '').trim();
    if (!sid) return jsonResponse({ ok: false, error: 'Suggestion id is required.' }, 400);
    const upd = await env.DB.prepare(
      "UPDATE geo_gate_suggestions SET status = 'cancelled', resolved_at = ?1, updated_at = ?1 WHERE id = ?2 AND submitter_user_id = ?3 AND status = 'pending'"
    ).bind(nowIso, sid, meId).run();
    if (!upd || !upd.meta || Number(upd.meta.changes || 0) !== 1) {
      return jsonResponse({ ok: false, error: 'Pending suggestion not found or already decided.' }, 409);
    }
    const rowAfter = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1').bind(sid).first();
    return jsonResponse({ ok: true, suggestion: publicGateSuggestion(rowAfter) });
  }

  if (op === 'decide') {
    const sid = String((body && body.id) || '').trim();
    const decision = String((body && body.decision) || '').trim().toLowerCase();
    const decNote = String((body && body.decision_note) || '').trim().slice(0, 400);
    if (!sid || (decision !== 'approved' && decision !== 'declined')) {
      return jsonResponse({ ok: false, error: 'Suggestion id and decision (approved or declined) are required.' }, 400);
    }
    const existing = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1 LIMIT 1').bind(sid).first();
    if (!existing) return jsonResponse({ ok: false, error: 'Gate suggestion not found.' }, 404);
    if (!canApprove || !canSeeRowRls(existing)) {
      await recordGeoAuditEvent(env.DB, request, effSess, {
        outcome: 'blocked_403', action: 'blocked_403', source: 'gate_promotion',
        industry: existing.industry, company: existing.company, target_type: existing.target_type || 'site',
        target_id: existing.site_id || sid, target_label: existing.site_name || sid,
        detail: { suggestionId: sid, error: 'Unauthorized gate pin approval/decline attempt' }
      });
      return jsonResponse({ ok: false, error: 'Supervisor + Entry or Owner permissions within entity scope are required to approve gate pins.' }, 403);
    }
    if (decision === 'approved' && !isValidLatLngPair(existing.suggested_lat, existing.suggested_lng)) {
      return jsonResponse({ ok: false, error: 'Suggestion contains invalid coordinates.' }, 400);
    }
    const decName = String(effSess.name || effSess.full_name || meEmail).slice(0, 120);
    const decRole = String(effSess.role || '').slice(0, 64);
    if (decision === 'declined') {
      const upd = await env.DB.prepare(
        `UPDATE geo_gate_suggestions
         SET status = 'declined', resolved_at = ?1, updated_at = ?1, decider_user_id = ?2, decider_email = ?3, decider_name = ?4, decider_role = ?5, decision_note = ?6
         WHERE id = ?7 AND status = 'pending'`
      ).bind(nowIso, meId, meEmail, decName, decRole, decNote, sid).run();
      if (!upd || !upd.meta || Number(upd.meta.changes || 0) !== 1) {
        return jsonResponse({ ok: false, error: 'This gate pin suggestion was already decided.' }, 409);
      }
      const afterDecl = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1').bind(sid).first();
      return jsonResponse({ ok: true, suggestion: publicGateSuggestion(afterDecl), clearedRoutePairs: [] });
    }

    const stalePromotingCut = new Date(nowMs - 60000).toISOString();
    const claim = await env.DB.prepare(
      `UPDATE geo_gate_suggestions
       SET status = 'promoting', updated_at = ?1
       WHERE id = ?2 AND (status = 'pending' OR (status = 'promoting' AND updated_at < ?3))`
    ).bind(nowIso, sid, stalePromotingCut).run();
    if (!claim || !claim.meta || Number(claim.meta.changes || 0) !== 1) {
      return jsonResponse({ ok: false, error: 'This gate pin suggestion was already decided.' }, 409);
    }

    let promoRes = { promotedTargetId: '', clearedRoutePairs: [], batchStmts: [], geoCasStmt: null };
    let promoted = false;
    let casConflict = false;
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        casConflict = false;
        promoRes = await promoteGatePinEdge(env.DB, existing, effSess, nowIso);
        const approveStmt = env.DB.prepare(
          `UPDATE geo_gate_suggestions
           SET status = CASE WHEN status = 'promoting' THEN 'approved' ELSE NULL END,
               resolved_at = ?1, updated_at = ?1, decider_user_id = ?2, decider_email = ?3,
               decider_name = ?4, decider_role = ?5, decision_note = ?6, promoted_target_id = ?7
           WHERE id = ?8`
        ).bind(nowIso, meId, meEmail, decName, decRole, decNote, promoRes.promotedTargetId || '', sid);
        const stmts = [...(promoRes.batchStmts || [])];
        if (promoRes.geoCasStmt) stmts.push(promoRes.geoCasStmt);
        stmts.push(approveStmt);
        try {
          await env.DB.batch(stmts);
          promoted = true;
          break;
        } catch (batchErr) {
          const msg = String((batchErr && batchErr.message) || batchErr || '');
          if (/NOT NULL constraint failed:\s*geo_gate_suggestions\.status/i.test(msg)) {
            return jsonResponse({ ok: false, error: 'This gate pin suggestion was already decided.' }, 409);
          }
          if (/edge_kv_store/i.test(msg) && attempt < 4) {
            casConflict = true;
            continue;
          }
          if (/edge_kv_store/i.test(msg)) {
            casConflict = true;
            break;
          }
          throw batchErr;
        }
      }
      if (!promoted) {
        await env.DB.prepare("UPDATE geo_gate_suggestions SET status = 'pending', updated_at = ?1 WHERE id = ?2 AND status = 'promoting'")
          .bind(new Date().toISOString(), sid).run();
        if (casConflict) {
          return jsonResponse({ ok: false, error: 'Concurrent geo_config modification conflict; please retry.' }, 409);
        }
        return jsonResponse({ ok: false, error: 'Unable to promote gate pin suggestion.' }, 409);
      }
    } catch (promoErr) {
      try {
        await env.DB.prepare("UPDATE geo_gate_suggestions SET status = 'pending', updated_at = ?1 WHERE id = ?2 AND status = 'promoting'")
          .bind(new Date().toISOString(), sid).run();
      } catch (_) {}
      throw promoErr;
    }

    await patchPromotedMfgStoreEdge(env.DB, existing, promoRes.promotedTargetId || '', meEmail, nowIso);
    await recordGeoAuditEvent(env.DB, request, effSess, {
      outcome: 'applied',
      action: 'gate_pin_promoted',
      source: 'gate_promotion',
      industry: existing.industry,
      company: existing.company,
      target_type: existing.target_type || 'site',
      target_id: promoRes.promotedTargetId || existing.site_id || sid,
      target_label: existing.site_name || sid,
      prev_lat: existing.existing_lat,
      prev_lng: existing.existing_lng,
      next_lat: existing.suggested_lat,
      next_lng: existing.suggested_lng,
      shift_meters: existing.shift_meters,
      detail: {
        suggestionId: sid,
        submitterKind: existing.submitter_kind,
        submitter: existing.driver_label || existing.submitter_email || existing.submitter_name,
        accessNote: existing.access_note || '',
        clearedRoutePairs: promoRes.clearedRoutePairs
      }
    });
    const afterRow = await env.DB.prepare('SELECT * FROM geo_gate_suggestions WHERE id = ?1').bind(sid).first();
    return jsonResponse({
      ok: true,
      suggestion: publicGateSuggestion(afterRow),
      clearedRoutePairs: promoRes.clearedRoutePairs
    });
  }

  return jsonResponse({ ok: false, error: 'Unsupported gate-suggestions operation.' }, 400);
}
