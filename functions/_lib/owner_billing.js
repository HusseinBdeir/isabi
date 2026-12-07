/**
 * ISABI Systems - Owner Billing Studio & Client Portal D1 Bridge Proxy
 * Bridges Platform Owner (/app/api/owner_billing/*) and Tenant Portal (/app/api/client/:slug/billing)
 * to isabi-site (/api/billing/*) using single-use 30s D1 tickets (billing_bridge_tickets).
 */

import { isOwnerOrFullGroupSession, isSameOriginCookieMutation, jsonResponse } from './security.js';
import { hasFreshStepUpReceipt } from './webauthn.js';

const BILLING_UPSTREAMS = ['https://isabisystems.com', 'https://next.isabisystems.com'];
const BRIDGE_TICKET_TTL_MS = 30000;
const ID_TOKEN_RE = /^[A-Za-z0-9_-]{3,96}$/;
const STEP_UP_ACTIONS = new Set(['confirm-payment', 'reject-payment', 'void', 'rotate-token']);
const OTHER_INVOICE_ACTIONS = new Set(['send-draft', 'resend-receipt']);

const UTF8_ENC = new TextEncoder();

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256HexUtf8(text) {
  const digest = await crypto.subtle.digest('SHA-256', UTF8_ENC.encode(String(text || '')));
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function ensureBridgeTicketsTable(db) {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS billing_bridge_tickets (
      ticket_hash TEXT PRIMARY KEY,
      actor TEXT NOT NULL DEFAULT 'platform_owner',
      user_id TEXT NOT NULL DEFAULT '',
      tenant_slug TEXT NOT NULL DEFAULT '',
      http_method TEXT NOT NULL DEFAULT 'GET',
      target_path TEXT NOT NULL DEFAULT '',
      step_up_ok INTEGER NOT NULL DEFAULT 0,
      expires_at_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT ''
    )`
  ).run();
}

export function isStrictPlatformOwnerSession(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.demo || session.clientSlug) return false;
  if (!isOwnerOrFullGroupSession(session)) return false;
  const sub = String(session.sub || '').trim().toLowerCase();
  const role = String(session.role || '').trim();
  const email = String(session.email || '').trim().toLowerCase();
  if (/\b(?:supervisor|entry|viewer|sales|custom)\b/i.test(role)) {
    return false;
  }
  return (
    sub === 'u1' ||
    sub === 'u2' ||
    role === 'Full Access (Owner)' ||
    /^(?:husseinbdeir|hbdeir)@(?:bhfirms|isabisystems)\.com$/i.test(email)
  );
}

export async function mintBillingBridgeTicket(
  env,
  {
    method = 'GET',
    targetPath = '',
    actor = 'platform_owner',
    userId = '',
    tenantSlug = '',
    stepUpOk = false,
    ttlMs = BRIDGE_TICKET_TTL_MS,
  }
) {
  if (!env || !env.DB) {
    throw new Error('D1 database unavailable for bridge ticket minting.');
  }
  await ensureBridgeTicketsTable(env.DB);
  const rand = new Uint8Array(24);
  crypto.getRandomValues(rand);
  const rawTicket = `bbt1_${bytesToBase64Url(rand)}`;
  const ticketHash = await sha256HexUtf8(`isabi-billing-bridge-v1:${rawTicket}`);
  const nowMs = Date.now();
  const safeTtl = Math.max(5000, Math.min(120000, Number(ttlMs) || BRIDGE_TICKET_TTL_MS));
  const cleanMethod = String(method || 'GET').toUpperCase();
  const cleanPath = String(targetPath || '');
  const nowIso = new Date(nowMs).toISOString();

  await env.DB.prepare('DELETE FROM billing_bridge_tickets WHERE expires_at_ms <= ?1').bind(nowMs).run().catch(() => {});
  await env.DB.prepare(
    `INSERT INTO billing_bridge_tickets (
      ticket_hash, actor, user_id, tenant_slug, http_method, target_path, step_up_ok, expires_at_ms, created_at
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
  )
    .bind(
      ticketHash,
      String(actor || 'platform_owner'),
      String(userId || ''),
      String(tenantSlug || '').toLowerCase(),
      cleanMethod,
      cleanPath,
      stepUpOk ? 1 : 0,
      nowMs + safeTtl,
      nowIso
    )
    .run();

  return { rawTicket, ticketHash };
}

export async function proxyBillingUpstream(
  request,
  env,
  {
    method = 'GET',
    targetPath = '',
    search = '',
    rawBody = null,
    contentType = '',
    actor = 'platform_owner',
    userId = '',
    tenantSlug = '',
    stepUpOk = false,
  }
) {
  if (!env || !env.DB) {
    return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  }
  const cleanMethod = String(method || 'GET').toUpperCase();
  const cleanPath = String(targetPath || '');
  const safeSearch = search && String(search).startsWith('?') ? String(search) : '';
  const fetchFn = typeof env.BILLING_UPSTREAM_FETCH === 'function' ? env.BILLING_UPSTREAM_FETCH : fetch;
  const upstreams = Array.isArray(env.BILLING_UPSTREAMS) && env.BILLING_UPSTREAMS.length
    ? env.BILLING_UPSTREAMS
    : BILLING_UPSTREAMS;

  let lastErr = null;
  for (let i = 0; i < upstreams.length; i += 1) {
    const base = String(upstreams[i] || '').replace(/\/+$/, '');
    if (!base) continue;
    let ticket = '';
    let ticketHash = '';
    try {
      const minted = await mintBillingBridgeTicket(env, {
        method: cleanMethod,
        targetPath: cleanPath,
        actor,
        userId,
        tenantSlug,
        stepUpOk,
      });
      ticket = minted.rawTicket;
      ticketHash = minted.ticketHash;
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || 'Unable to authorize billing bridge.' }, 503);
    }

    const cleanupUnconsumedTicket = async () => {
      if (!ticketHash) return;
      await env.DB.prepare('DELETE FROM billing_bridge_tickets WHERE ticket_hash = ?1').bind(ticketHash).run().catch(() => {});
    };

    const headers = new Headers();
    headers.set('X-ISABI-Billing-Ticket', ticket);
    headers.set('Accept', 'application/json, image/*, application/pdf, */*');
    const ua = request && request.headers ? request.headers.get('User-Agent') : '';
    if (ua) headers.set('User-Agent', ua);
    if (rawBody !== null && rawBody !== undefined && cleanMethod !== 'GET' && cleanMethod !== 'HEAD') {
      headers.set('Content-Type', contentType || 'application/json');
    }

    try {
      const upRes = await fetchFn(`${base}${cleanPath}${safeSearch}`, {
        method: cleanMethod,
        headers,
        body: rawBody !== null && rawBody !== undefined && cleanMethod !== 'GET' && cleanMethod !== 'HEAD' ? rawBody : undefined,
      });
      if ((upRes.status === 502 || upRes.status === 503) && i + 1 < upstreams.length) {
        await cleanupUnconsumedTicket();
        lastErr = new Error(`Upstream HTTP ${upRes.status}`);
        continue;
      }
      if (upRes.status === 502 || upRes.status === 503) {
        await cleanupUnconsumedTicket();
      }
      const resHeaders = new Headers();
      const ct = upRes.headers.get('Content-Type') || 'application/json; charset=utf-8';
      resHeaders.set('Content-Type', ct);
      resHeaders.set('Cache-Control', 'no-store');
      const disp = upRes.headers.get('Content-Disposition');
      if (disp) resHeaders.set('Content-Disposition', disp);
      const buf = await upRes.arrayBuffer();
      return new Response(buf, { status: upRes.status, headers: resHeaders });
    } catch (err) {
      await cleanupUnconsumedTicket();
      lastErr = err;
      if (i + 1 < upstreams.length) continue;
    }
  }

  return jsonResponse(
    { ok: false, error: lastErr?.message || 'Billing service temporarily unavailable.' },
    502
  );
}

export async function handleOwnerBillingApi(request, env, session, subPath, url, rawBodyText = '') {
  if (request.headers.get('X-ISABI-Demo') === '1') {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (!session) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (!isStrictPlatformOwnerSession(session)) {
    return jsonResponse({ ok: false, error: 'Owner billing studio is restricted to Platform Owner seats.' }, 403);
  }

  const method = String(request.method || 'GET').toUpperCase();
  const usedCookie =
    !request.headers.get('X-ISABI-Session') &&
    /(?:^|;\s*)isabi_edge_sess=/.test(String(request.headers.get('Cookie') || ''));
  if (method !== 'GET' && method !== 'HEAD') {
    if (usedCookie && !isSameOriginCookieMutation(request, env)) {
      return jsonResponse({ ok: false, error: 'Cross-origin mutation blocked.' }, 403);
    }
  }

  const cleanSub = String(subPath || '').replace(/\/+$/, '');
  const segs = cleanSub.replace(/^\/owner_billing\/?/, '').split('/').filter(Boolean);
  const search = url && url.search ? url.search : '';
  const bodyArg = method === 'GET' || method === 'HEAD' ? null : (rawBodyText || '{}');

  let targetPath = '';
  let requiresStepUp = false;

  if (segs.length === 1 && segs[0] === 'overview' && method === 'GET') {
    targetPath = '/api/billing/studio-overview';
  } else if (segs.length === 1 && segs[0] === 'gateways' && method === 'GET') {
    targetPath = '/api/billing/gateways';
  } else if (segs.length === 1 && segs[0] === 'invoices' && (method === 'GET' || method === 'POST')) {
    targetPath = '/api/billing/invoices';
  } else if (segs.length === 2 && segs[0] === 'invoices' && ID_TOKEN_RE.test(segs[1]) && method === 'GET') {
    targetPath = `/api/billing/invoices/${encodeURIComponent(segs[1])}`;
  } else if (segs.length === 3 && segs[0] === 'invoices' && ID_TOKEN_RE.test(segs[1]) && segs[2] === 'events' && method === 'GET') {
    targetPath = `/api/billing/invoices/${encodeURIComponent(segs[1])}/events`;
  } else if (
    segs.length === 3 &&
    segs[0] === 'invoices' &&
    ID_TOKEN_RE.test(segs[1]) &&
    (STEP_UP_ACTIONS.has(segs[2]) || OTHER_INVOICE_ACTIONS.has(segs[2])) &&
    method === 'POST'
  ) {
    targetPath = `/api/billing/invoices/${encodeURIComponent(segs[1])}/${segs[2]}`;
    requiresStepUp = STEP_UP_ACTIONS.has(segs[2]);
  } else if (segs.length === 2 && segs[0] === 'proofs' && ID_TOKEN_RE.test(segs[1]) && method === 'GET') {
    targetPath = `/api/billing/proofs/${encodeURIComponent(segs[1])}`;
  } else if (segs.length === 3 && segs[0] === 'payments' && ID_TOKEN_RE.test(segs[1]) && segs[2] === 'proof' && method === 'GET') {
    targetPath = `/api/billing/proofs/${encodeURIComponent(segs[1])}`;
  } else if (segs.length === 3 && segs[0] === 'payments' && ID_TOKEN_RE.test(segs[1]) && segs[2] === 'fee' && method === 'POST') {
    targetPath = `/api/billing/payments/${encodeURIComponent(segs[1])}/fee`;
    requiresStepUp = true;
  } else if (segs.length === 1 && segs[0] === 'retainers' && (method === 'GET' || method === 'POST')) {
    targetPath = '/api/billing/retainers';
  } else if (
    segs.length === 3 &&
    segs[0] === 'retainers' &&
    ID_TOKEN_RE.test(segs[1]) &&
    (segs[2] === 'pause' || segs[2] === 'resume' || segs[2] === 'cancel' || segs[2] === 'issue-now') &&
    method === 'POST'
  ) {
    targetPath = `/api/billing/retainers/${encodeURIComponent(segs[1])}/${segs[2]}`;
    requiresStepUp = segs[2] === 'cancel';
  } else if (segs.length === 2 && segs[0] === 'proofs' && segs[1] === 'prune-rejected' && method === 'POST') {
    targetPath = '/api/billing/proofs/prune-rejected';
  } else {
    return jsonResponse({ ok: false, error: 'Owner billing endpoint not found.' }, 404);
  }

  let stepUpOk = false;
  if (requiresStepUp) {
    stepUpOk = await hasFreshStepUpReceipt(env.DB, session.sid, session.sub);
    if (!stepUpOk) {
      return jsonResponse(
        {
          ok: false,
          code: 'step_up_required',
          stepUpRequired: true,
          error: 'Owner Authenticator verification required.',
        },
        403
      );
    }
  }

  return proxyBillingUpstream(request, env, {
    method,
    targetPath,
    search,
    rawBody: bodyArg,
    contentType: 'application/json',
    actor: 'platform_owner',
    userId: String(session.sub || ''),
    tenantSlug: '',
    stepUpOk,
  });
}
