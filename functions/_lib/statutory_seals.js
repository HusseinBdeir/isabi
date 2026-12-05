/**
 * ISABI Systems - Statutory Filing Pack Seals & Encrypted R2 Vault Storage
 * Stores hash-pinned, AES-256-GCM encrypted Statutory Filing Packs (Option C2)
 * across all 6 verticals, with strict books+profit+tax RBAC, company RLS, and Step-Up unseal.
 */

import {
  canAccessCompany,
  getSessionSeatLens,
  getSessionWritePerms,
  isOwnerOrFullGroupSession,
  jsonResponse,
  resolveEdgeJwtSecret
} from './security.js';
import { hasFreshStepUpReceipt } from './webauthn.js';

const ENC = new TextEncoder();
const DEC = new TextDecoder();
const MAX_ZIP_BYTES = 12 * 1024 * 1024;
const MAX_SUMMARY_BYTES = 16384;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const _schemaReadyDbs = new WeakSet();

const INDUSTRY_ENTITY_NAMES = Object.freeze({
  'Manufacturing': ['WTC', 'BBConstruction', 'Lions Transport'],
  'Holding & Treasury': ['Bdeir Holding'],
  'Hospitality & Resorts': ['Blanca', 'La Una', 'Palms', 'Voile', 'Platinum'],
  'Automotive & Heavy Trading': ['Korri Auto', 'Shacman'],
  'Real Estate & Property': ['Properties', '4235 Company S.A.L'],
  'Insurance & Brokerage': ['Insurance Company']
});

const ENTITY_KEY_TO_COMPANY = Object.freeze({
  wtc: 'WTC',
  bbconstruction: 'BBConstruction',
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
});

function u8ToB64(u8) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function b64ToU8(b64) {
  const bin = atob(String(b64 || '').trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function u8ToB64Url(u8) {
  return u8ToB64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlToU8(b64u) {
  const padLen = (4 - (String(b64u || '').length % 4)) % 4;
  const b64 = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return b64ToU8(b64);
}

async function sha256HexBytes(u8) {
  const digest = await crypto.subtle.digest('SHA-256', u8);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function deriveStatutoryAesKey(env, usages) {
  const master = resolveEdgeJwtSecret(env);
  if (!master) {
    throw new Error('ISABI_JWT_SECRET is not configured');
  }
  const keyMaterial = await crypto.subtle.digest('SHA-256', ENC.encode(`isabi-statutory-pack-v1:${master}`));
  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, usages);
}

async function encryptStatutoryZip(env, sealId, manifestSha256, zipBytes) {
  const key = await deriveStatutoryAesKey(env, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = ENC.encode(`${String(sealId)}:${String(manifestSha256)}`);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    zipBytes
  );
  return `sfp1.${u8ToB64Url(iv)}.${u8ToB64Url(new Uint8Array(ctBuf))}`;
}

async function decryptStatutoryZip(env, sealId, manifestSha256, encPayload) {
  const raw = String(encPayload || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'sfp1') {
    throw new Error('Invalid encrypted statutory pack payload');
  }
  const iv = b64UrlToU8(parts[1]);
  const ct = b64UrlToU8(parts[2]);
  if (iv.length !== 12 || ct.length < 16) {
    throw new Error('Malformed statutory pack ciphertext');
  }
  const key = await deriveStatutoryAesKey(env, ['decrypt']);
  const aad = ENC.encode(`${String(sealId)}:${String(manifestSha256)}`);
  const ptBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    ct
  );
  return new Uint8Array(ptBuf);
}

export async function ensureStatutorySealsTable(db) {
  if (!db) return;
  if (_schemaReadyDbs.has(db)) return;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS statutory_filing_seals (
      seal_id TEXT PRIMARY KEY,
      entity_key TEXT NOT NULL,
      company TEXT NOT NULL DEFAULT '',
      industry TEXT NOT NULL DEFAULT '',
      period_kind TEXT NOT NULL DEFAULT 'month',
      from_date TEXT NOT NULL,
      cutoff_date TEXT NOT NULL,
      manifest_sha256 TEXT NOT NULL,
      zip_sha256 TEXT NOT NULL DEFAULT '',
      zip_bytes INTEGER NOT NULL DEFAULT 0,
      r2_key TEXT NOT NULL DEFAULT '',
      enc_b64 TEXT NOT NULL DEFAULT '',
      summary_json TEXT NOT NULL DEFAULT '{}',
      sealed_by_id TEXT NOT NULL DEFAULT '',
      sealed_by_name TEXT NOT NULL DEFAULT '',
      sealed_at TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1
    )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_statutory_seals_entity ON statutory_filing_seals (entity_key, cutoff_date DESC)'
  ).run();
  _schemaReadyDbs.add(db);
}

export function canViewStatutorySealsSession(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.demoVisitor || session.locked || String(session.status || '') === 'Suspended') return false;
  const lens = getSessionSeatLens(session);
  return Boolean(lens && lens.books && lens.profit && lens.tax && lens.partnerSplits && lens.payrollDollars);
}

export function canWriteStatutorySealsSession(session) {
  if (!canViewStatutorySealsSession(session)) return false;
  const perms = getSessionWritePerms(session);
  if (!perms) return false;
  if (perms.roleKey === 'Full Access (Owner)') return true;
  if (perms.roleKey === 'Supervisor' || perms.roleKey === 'Supervisor + Entry') return Boolean(perms.voidData);
  if (perms.roleKey === 'Custom') return Boolean(perms.voidData && perms.modifyData);
  return false;
}

function canonicalizeIndustryName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^holding/i.test(s)) return 'Holding & Treasury';
  if (/^hospitality|resort/i.test(s)) return 'Hospitality & Resorts';
  if (/^automotive|trading/i.test(s)) return 'Automotive & Heavy Trading';
  if (/^real\s*estate|property/i.test(s)) return 'Real Estate & Property';
  if (/^insurance/i.test(s)) return 'Insurance & Brokerage';
  if (/^manufacturing/i.test(s)) return 'Manufacturing';
  return s;
}

const GROUP_KEY_TO_IND = Object.freeze({
  'manufacturing-group': 'Manufacturing',
  'holding-group': 'Holding & Treasury',
  'hospitality-group': 'Hospitality & Resorts',
  'trading-group': 'Automotive & Heavy Trading',
  'realestate-group': 'Real Estate & Property',
  'insurance-group': 'Insurance & Brokerage'
});

export function canAccessSealScopeSession(session, entityKey, companyStr = '', industryStr = '') {
  if (!session || typeof session !== 'object') return false;
  if (isOwnerOrFullGroupSession(session)) return true;
  const ek = String(entityKey || '').trim().toLowerCase();
  if (!ek || ek === 'all') return false;
  if (GROUP_KEY_TO_IND[ek]) {
    const grpList = INDUSTRY_ENTITY_NAMES[GROUP_KEY_TO_IND[ek]] || [];
    return grpList.length > 0 && grpList.every(c => canAccessCompany(session, c));
  }
  if (ek.startsWith('industry:')) {
    const ind = canonicalizeIndustryName(ek.slice(9) || industryStr);
    const list = INDUSTRY_ENTITY_NAMES[ind] || [];
    return list.length > 0 && list.every(c => canAccessCompany(session, c));
  }
  const targetCo = ENTITY_KEY_TO_COMPANY[ek] || String(companyStr || '').trim();
  return Boolean(targetCo && canAccessCompany(session, targetCo));
}

function serializeSealMeta(row) {
  let summary = {};
  try {
    summary = row && row.summary_json ? JSON.parse(String(row.summary_json)) : {};
  } catch (_) {
    summary = {};
  }
  return {
    sealId: String(row.seal_id || ''),
    entityKey: String(row.entity_key || ''),
    company: String(row.company || ''),
    industry: String(row.industry || ''),
    periodKind: String(row.period_kind || 'month'),
    fromDate: String(row.from_date || ''),
    cutoffDate: String(row.cutoff_date || ''),
    manifestSha256: String(row.manifest_sha256 || ''),
    zipSha256: String(row.zip_sha256 || ''),
    zipBytes: Number(row.zip_bytes || 0),
    hasPack: Boolean(row.r2_key || row.enc_b64),
    summary: (summary && typeof summary === 'object' && !Array.isArray(summary)) ? summary : {},
    sealedById: String(row.sealed_by_id || ''),
    sealedByName: String(row.sealed_by_name || ''),
    sealedAt: String(row.sealed_at || ''),
    rev: Number(row.rev || 1)
  };
}

function safeSealFilename(row) {
  const slug = String(row.entity_key || row.company || 'entity').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'entity';
  const from = String(row.from_date || '').slice(0, 10);
  const to = String(row.cutoff_date || '').slice(0, 10);
  return `ISABI_Official_Statutory_Pack_${slug}_${from}_to_${to}.zip`;
}

export async function handleStatutorySeals(request, env, session, url, body) {
  if (request && request.headers && request.headers.get('X-ISABI-Demo') === '1') {
    return request.method === 'GET'
      ? jsonResponse({ ok: true, demo: true, seals: [] })
      : jsonResponse({ ok: false, error: 'Demo sandbox is read-only' }, 403);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Storage unavailable' }, 503);
  if (!session) return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  if (!canViewStatutorySealsSession(session)) {
    return jsonResponse({ ok: false, error: 'Role permission: statutory filing packs require Books, Profit, and Tax access.' }, 403);
  }
  await ensureStatutorySealsTable(env.DB);

  if (request.method === 'GET') {
    const dlSealId = String(url && url.searchParams ? (url.searchParams.get('download') || '') : '').trim().slice(0, 160);
    if (dlSealId) {
      const row = await env.DB.prepare('SELECT * FROM statutory_filing_seals WHERE seal_id = ?1 LIMIT 1').bind(dlSealId).first();
      if (!row) return jsonResponse({ ok: false, error: 'Statutory filing seal not found.' }, 404);
      if (!canAccessSealScopeSession(session, row.entity_key, row.company, row.industry)) {
        return jsonResponse({ ok: false, error: 'Unauthorized entity statutory filing pack.' }, 403);
      }
      let encStr = '';
      if (row.r2_key && env.BUCKET) {
        const obj = await env.BUCKET.get(String(row.r2_key));
        if (obj) encStr = DEC.decode(await obj.arrayBuffer());
      }
      if (!encStr && row.enc_b64) {
        encStr = String(row.enc_b64);
      }
      if (!encStr) {
        return jsonResponse({ ok: false, error: 'Encrypted statutory pack blob is missing.' }, 404);
      }
      let zipBytes;
      try {
        zipBytes = await decryptStatutoryZip(env, row.seal_id, row.manifest_sha256, encStr);
      } catch (err) {
        if (/not configured/i.test(String(err && err.message))) {
          return jsonResponse({ ok: false, error: 'Server statutory encryption secret is not configured.' }, 503);
        }
        return jsonResponse({ ok: false, error: 'Statutory pack integrity decryption failed.' }, 500);
      }
      const gotSha = await sha256HexBytes(zipBytes);
      if (row.zip_sha256 && gotSha !== String(row.zip_sha256).toLowerCase()) {
        return jsonResponse({ ok: false, error: 'Statutory pack SHA-256 verification failed.' }, 500);
      }
      const fileName = safeSealFilename(row);
      const wantJson = String(url.searchParams.get('format') || '').toLowerCase() === 'json';
      if (wantJson) {
        return jsonResponse({
          ok: true,
          sealId: String(row.seal_id),
          fileName,
          mimeType: 'application/zip',
          zipBase64: u8ToB64(zipBytes),
          manifestSha256: String(row.manifest_sha256),
          zipSha256: gotSha,
          zipBytes: zipBytes.length
        });
      }
      return new Response(zipBytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }

    const res = await env.DB.prepare(
      'SELECT seal_id, entity_key, company, industry, period_kind, from_date, cutoff_date, manifest_sha256, zip_sha256, zip_bytes, r2_key, enc_b64, summary_json, sealed_by_id, sealed_by_name, sealed_at, rev FROM statutory_filing_seals ORDER BY cutoff_date DESC, sealed_at DESC'
    ).all();
    const rows = (res && Array.isArray(res.results) ? res.results : [])
      .filter(r => canAccessSealScopeSession(session, r.entity_key, r.company, r.industry))
      .map(serializeSealMeta);
    return jsonResponse({ ok: true, seals: rows });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
  }

  if (!canWriteStatutorySealsSession(session)) {
    return jsonResponse({ ok: false, error: 'Role permission: Supervisor or Owner access is required to seal or unseal statutory packs.' }, 403);
  }

  const action = String((body && body.action) || 'seal').trim().toLowerCase();
  const sealId = String((body && body.sealId) || '').trim().slice(0, 160);
  if (!sealId || !/^[A-Za-z0-9:._-]{3,160}$/.test(sealId)) {
    return jsonResponse({ ok: false, error: 'Invalid statutory seal identifier.' }, 400);
  }

  if (action === 'unseal') {
    const existing = await env.DB.prepare('SELECT seal_id, entity_key, company, industry, r2_key FROM statutory_filing_seals WHERE seal_id = ?1 LIMIT 1')
      .bind(sealId)
      .first();
    if (!existing) return jsonResponse({ ok: false, error: 'Statutory filing seal not found.' }, 404);
    if (!canAccessSealScopeSession(session, existing.entity_key, existing.company, existing.industry)) {
      return jsonResponse({ ok: false, error: 'Unauthorized entity statutory filing unseal.' }, 403);
    }
    const freshStepUp = await hasFreshStepUpReceipt(env.DB, session.sid, session.sub);
    if (!freshStepUp) {
      return jsonResponse({
        ok: false,
        step_up_required: true,
        code: 'step_up_required',
        error: 'Complete fresh Step-Up verification before unsealing a statutory filing pack.'
      }, 403);
    }
    if (existing.r2_key && env.BUCKET) {
      try { await env.BUCKET.delete(String(existing.r2_key)); } catch (_) {}
    }
    await env.DB.prepare('DELETE FROM statutory_filing_seals WHERE seal_id = ?1').bind(sealId).run();
    return jsonResponse({ ok: true, unsealed: true, sealId });
  }

  if (action !== 'seal') {
    return jsonResponse({ ok: false, error: 'Unsupported statutory seal action.' }, 400);
  }

  const entityKey = String((body && body.entityKey) || '').trim().slice(0, 80);
  const company = String((body && body.company) || '').trim().slice(0, 120);
  const industry = canonicalizeIndustryName((body && body.industry) || '');
  const periodKind = String((body && body.periodKind) || 'month').trim().toLowerCase();
  const fromDate = String((body && body.fromDate) || '').trim().slice(0, 10);
  const cutoffDate = String((body && body.cutoffDate) || '').trim().slice(0, 10);
  const manifestSha256 = String((body && body.manifestSha256) || '').trim().toLowerCase();
  const zipSha256 = String((body && body.zipSha256) || '').trim().toLowerCase();
  const zipBase64 = String((body && body.zipBase64) || '').trim();
  const summaryObj = (body && body.summary && typeof body.summary === 'object' && !Array.isArray(body.summary)) ? body.summary : {};

  if (!entityKey || !ISO_DATE_RE.test(fromDate) || !ISO_DATE_RE.test(cutoffDate) || fromDate > cutoffDate) {
    return jsonResponse({ ok: false, error: 'Invalid statutory period or entity key.' }, 400);
  }
  if (!['month', 'quarter', 'year', 'custom'].includes(periodKind)) {
    return jsonResponse({ ok: false, error: 'Invalid statutory period kind.' }, 400);
  }
  const expectedSealId = `${entityKey}::${periodKind}::${fromDate}::${cutoffDate}`;
  if (sealId !== expectedSealId) {
    return jsonResponse({ ok: false, error: 'Statutory sealId does not match entityKey and period bounds.' }, 400);
  }
  if (!SHA256_HEX_RE.test(manifestSha256) || !SHA256_HEX_RE.test(zipSha256)) {
    return jsonResponse({ ok: false, error: 'Invalid SHA-256 digest.' }, 400);
  }
  if (!canAccessSealScopeSession(session, entityKey, company, industry)) {
    return jsonResponse({ ok: false, error: 'Unauthorized entity statutory filing seal.' }, 403);
  }
  const oldRow = await env.DB.prepare('SELECT entity_key, company, industry, r2_key, rev FROM statutory_filing_seals WHERE seal_id = ?1 LIMIT 1').bind(sealId).first();
  if (oldRow) {
    if (!canAccessSealScopeSession(session, oldRow.entity_key, oldRow.company, oldRow.industry)) {
      return jsonResponse({ ok: false, error: 'Unauthorized existing statutory filing seal.' }, 403);
    }
    const freshStepUp = await hasFreshStepUpReceipt(env.DB, session.sid, session.sub);
    if (!freshStepUp) {
      return jsonResponse({
        ok: false,
        step_up_required: true,
        code: 'step_up_required',
        error: 'Complete fresh Step-Up verification before re-sealing a statutory filing pack.'
      }, 403);
    }
  }
  if (!zipBase64) {
    return jsonResponse({ ok: false, error: 'Missing statutory pack ZIP payload.' }, 400);
  }
  const approxBytes = Math.floor((zipBase64.length * 3) / 4);
  if (approxBytes > MAX_ZIP_BYTES) {
    return jsonResponse({ ok: false, error: 'Statutory pack ZIP exceeds 12 MB limit.' }, 413);
  }

  let zipBytes;
  try {
    zipBytes = b64ToU8(zipBase64);
  } catch (_) {
    return jsonResponse({ ok: false, error: 'Invalid base64 ZIP encoding.' }, 400);
  }
  if (zipBytes.length < 22 || zipBytes.length > MAX_ZIP_BYTES || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b || zipBytes[2] !== 0x03 || zipBytes[3] !== 0x04) {
    return jsonResponse({ ok: false, error: 'Statutory pack payload is not a valid ZIP archive.' }, 400);
  }
  const actualZipSha = await sha256HexBytes(zipBytes);
  if (actualZipSha !== zipSha256) {
    return jsonResponse({ ok: false, error: 'Statutory pack ZIP SHA-256 mismatch.' }, 400);
  }

  const summaryJson = JSON.stringify(summaryObj);
  if (ENC.encode(summaryJson).length > MAX_SUMMARY_BYTES) {
    return jsonResponse({ ok: false, error: 'Statutory summary exceeds 16 KB limit.' }, 413);
  }

  let encStr;
  try {
    encStr = await encryptStatutoryZip(env, sealId, manifestSha256, zipBytes);
  } catch (err) {
    if (/not configured/i.test(String(err && err.message))) {
      return jsonResponse({ ok: false, error: 'Server statutory encryption secret is not configured.' }, 503);
    }
    return jsonResponse({ ok: false, error: 'Failed to encrypt statutory filing pack.' }, 500);
  }

  const safeId = sealId.replace(/[^A-Za-z0-9._-]+/g, '_');
  let r2Key = '';
  let encB64 = '';
  if (env.BUCKET) {
    r2Key = `statutory-packs/${safeId}.${actualZipSha.slice(0, 16)}.v1.enc`;
    await env.BUCKET.put(r2Key, ENC.encode(encStr), {
      httpMetadata: { contentType: 'application/octet-stream' }
    });
  } else {
    encB64 = encStr;
  }

  const nextRev = Number((oldRow && oldRow.rev) || 0) + 1;
  const sealedAt = new Date().toISOString();
  const sealedById = String(session.sub || '');
  const sealedByName = String(session.full_name || session.email || sealedById);

  try {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO statutory_filing_seals
       (seal_id, entity_key, company, industry, period_kind, from_date, cutoff_date, manifest_sha256, zip_sha256, zip_bytes, r2_key, enc_b64, summary_json, sealed_by_id, sealed_by_name, sealed_at, rev)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`
    ).bind(
      sealId,
      entityKey,
      company,
      industry,
      periodKind,
      fromDate,
      cutoffDate,
      manifestSha256,
      actualZipSha,
      zipBytes.length,
      r2Key,
      encB64,
      summaryJson,
      sealedById,
      sealedByName,
      sealedAt,
      nextRev
    ).run();
  } catch (dbErr) {
    if (r2Key && env.BUCKET && (!oldRow || String(oldRow.r2_key || '') !== r2Key)) {
      try { await env.BUCKET.delete(r2Key); } catch (_) {}
    }
    throw dbErr;
  }

  if (oldRow && oldRow.r2_key && String(oldRow.r2_key) !== r2Key && env.BUCKET) {
    try { await env.BUCKET.delete(String(oldRow.r2_key)); } catch (_) {}
  }

  return jsonResponse({
    ok: true,
    seal: serializeSealMeta({
      seal_id: sealId,
      entity_key: entityKey,
      company,
      industry,
      period_kind: periodKind,
      from_date: fromDate,
      cutoff_date: cutoffDate,
      manifest_sha256: manifestSha256,
      zip_sha256: actualZipSha,
      zip_bytes: zipBytes.length,
      r2_key: r2Key,
      enc_b64: encB64,
      summary_json: summaryJson,
      sealed_by_id: sealedById,
      sealed_by_name: sealedByName,
      sealed_at: sealedAt,
      rev: nextRev
    })
  });
}
