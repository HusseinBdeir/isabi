/**
 * ISABI Systems — Isolated External Client Portal Router, Auth & Snapshot API
 * Serves /app/client/:tenantSlug and /app/api/client/:tenantSlug/*
 * Zero Microsoft dependency; zero hardcoded tenant/currency/store constants.
 */

import {
  buildClientSessionCookie,
  checkD1RateLimit,
  clearClientSessionCookie,
  clientSessionCookieName,
  hashClientIp,
  hashSeatPin,
  isSameOriginCookieMutation,
  isSeatPreviewSessionRow,
  isValidClientSlug,
  jsonResponse,
  parseCookieHeader,
  signClientEdgeSession,
  verifyClientEdgeSession,
  verifySeatPin
} from './security.js';

import {
  MAX_XLSX_RAW_BYTES,
  buildSnapshotFromWorkbookSheets,
  unpackXlsxSheets
} from './client_workbook.js';

const CLIENT_SESSION_TTL_SEC = 60 * 60 * 24 * 14;
const MAX_PRESET_JSON_BYTES = 32768;
const MAX_PRESETS_PER_TENANT = 50;
const MAX_WORKBOOK_JSON_BYTES = 8912896;
const MAX_D1_INLINE_SNAPSHOT_BYTES = 750000;
const WRITE_CLIENT_ROLES = /^(platform\s+owner|owner|executive|controller|admin|supervisor)$/i;

const APP_SHELL_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com; media-src 'self' data: blob: mediastream:; connect-src 'self' data: blob: https://nominatim.openstreetmap.org https://router.project-osrm.org https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escJsStr(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/</g, '\\x3c')
    .replace(/>/g, '\\x3e')
    .replace(/\r/g, '')
    .replace(/\n/g, '');
}

export function parseClientPortalRoute(pathname) {
  const raw = String(pathname || '');
  const low = raw.toLowerCase();
  if (low === '/app/client') {
    return { kind: 'redirect_slash' };
  }
  if (low === '/app/client/') {
    return { kind: 'shell', tenantSlug: '' };
  }
  if (!low.startsWith('/app/client/')) {
    return null;
  }
  const rest = raw.slice('/app/client/'.length).replace(/\/+$/, '');
  if (!rest || rest.includes('/')) {
    return null;
  }
  const slug = rest.toLowerCase();
  if (!isValidClientSlug(slug)) {
    return null;
  }
  return { kind: 'shell', tenantSlug: slug };
}

export function buildClientPortalHtml(shellVerRaw, tenantSlugRaw = '', assetBaseRaw = '/app/') {
  const ver = escHtml(String(shellVerRaw || '19.6.530').replace(/[^0-9A-Za-z._-]/g, ''));
  const slug = isValidClientSlug(tenantSlugRaw) ? String(tenantSlugRaw).toLowerCase() : '';
  const assetBase = String(assetBaseRaw || '/app/').endsWith('/') ? String(assetBaseRaw || '/app/') : (String(assetBaseRaw || '/app/') + '/');
  const verJs = escJsStr(ver);
  const slugJs = escJsStr(slug);
  const baseJs = escJsStr(assetBase);

  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>ISABI Systems | Client Executive Portal</title>
  <meta name="description" content="ISABI Systems isolated client analytics and financial operations portal.">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#F4F2EE">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <link rel="icon" href="${assetBase}icon.svg?v=${ver}" type="image/svg+xml" sizes="any">
  <link rel="icon" href="${assetBase}icon-dark.svg?v=${ver}" type="image/svg+xml" sizes="any" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="${assetBase}icon.svg?v=${ver}" type="image/svg+xml" sizes="any" media="(prefers-color-scheme: light)">
  <link rel="shortcut icon" href="${assetBase}favicon.ico?v=${ver}">
  <link rel="apple-touch-icon" href="${assetBase}icon-180.png?v=${ver}">
  <link rel="manifest" href="${assetBase}manifest.json?v=${ver}">
  <script id="pre">
    try {
      window.__MFG_SHELL_VER = '${verJs}';
      window.__ISABI_ASSET_BASE = '${baseJs}';
      window.__ISABI_CLIENT_TENANT = '${slugJs}';
      var t = localStorage.getItem('isabi_client_theme') || localStorage.getItem('isabi_mfg_theme');
      if (t === 'dark' || t === 'light') {
        document.documentElement.setAttribute('data-theme', t);
        var tm = document.querySelector('meta[name="theme-color"]');
        if (tm) tm.setAttribute('content', t === 'dark' ? '#0E1A2E' : '#F4F2EE');
      }
      var isStandalone = window.navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      if (isStandalone) document.documentElement.classList.add('ios-standalone');
      var qLang = ((location.search || '').match(/[?&]lang=(en|ar|fr)\\b/i) || [])[1] || '';
      var savedLang = (!navigator.webdriver && !window.__MFG_HEADLESS_TEST)
        ? String(localStorage.getItem('isabi_client_lang') || localStorage.getItem('isabi_mfg_lang') || localStorage.getItem('isabi.lang.v1') || '').trim().toLowerCase()
        : '';
      var bootLoc = (qLang || savedLang).toLowerCase();
      if (bootLoc === 'ar' || bootLoc === 'fr') {
        document.documentElement.lang = bootLoc;
        document.documentElement.dir = bootLoc === 'ar' ? 'rtl' : 'ltr';
        if (document.head) {
          var locScript = document.createElement('script');
          locScript.defer = true;
          locScript.dataset.i18nLocale = bootLoc;
          locScript.onload = function () { locScript.dataset.i18nSettled = '1'; };
          locScript.onerror = function () { locScript.dataset.i18nSettled = '1'; };
          locScript.src = '${baseJs}js/i18n_' + bootLoc + '.js?v=' + '${verJs}';
          document.head.appendChild(locScript);
        }
      }
    } catch (_) {}
  </script>
  <link rel="stylesheet" href="${assetBase}css/form_craft.css?v=${ver}">
  <link rel="stylesheet" href="${assetBase}css/client_portal.css?v=${ver}">
  <script defer src="${assetBase}js/icons.js?v=${ver}"></script>
  <script defer src="${assetBase}js/i18n.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_portal.js?v=${ver}"></script>
</head>
<body class="cp-body">
  <div class="pwa-status-bar-surface" aria-hidden="true"></div>

  <div id="cpAuthGate" class="cp-auth-gate" role="dialog" aria-modal="true" aria-labelledby="cpAuthTitle">
    <div class="cp-auth-card">
      <div class="cp-auth-head">
        <div class="cp-brand-row">
          <img class="cp-brand-icon" src="${assetBase}icon.svg?v=${ver}" alt="ISABI Systems" width="32" height="32">
          <div>
            <div class="cp-brand-eyebrow" id="cpAuthEyebrow">ISABI Client Portal</div>
            <h1 class="cp-auth-title" id="cpAuthTitle">Secure Workspace Sign-In</h1>
          </div>
        </div>
        <div class="cp-auth-utils">
          <div id="cpGateLangSwitch" class="cp-lang-group" role="group" aria-label="Language">
            <button type="button" class="cp-pill-btn is-active" data-lang="en">EN</button>
            <button type="button" class="cp-pill-btn" data-lang="ar">عربي</button>
            <button type="button" class="cp-pill-btn" data-lang="fr">FR</button>
          </div>
          <button type="button" id="cpGateThemeBtn" class="cp-icon-btn" data-ui-tip="Toggle theme" aria-label="Toggle theme"></button>
        </div>
      </div>

      <div id="cpTenantPickerBox" class="cp-auth-section" hidden>
        <p class="cp-auth-sub" id="cpPickerHint">Enter your assigned workspace identifier to open your isolated client portal.</p>
        <form id="cpTenantPickerForm" class="cp-auth-form">
          <label class="cp-field">
            <span class="cp-field-lbl">Workspace Code</span>
            <input type="text" id="cpTenantCodeInput" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="e.g. client-workspace" required>
          </label>
          <div id="cpPickerErr" class="cp-auth-err" hidden></div>
          <button type="submit" id="cpPickerBtn" class="cp-primary-btn">Open Workspace</button>
        </form>
      </div>

      <div id="cpLoginBox" class="cp-auth-section" hidden>
        <div class="cp-tenant-badge-row">
          <span class="cp-tenant-chip" id="cpGateTenantBadge"></span>
          <span class="cp-isolation-note" id="cpGateIsolationNote">Isolated Client Account</span>
        </div>
        <div id="cpAuthChecking" class="cp-auth-checking">Verifying workspace session...</div>
        <form id="cpLoginForm" class="cp-auth-form" hidden>
          <label class="cp-field">
            <span class="cp-field-lbl">Email</span>
            <input type="email" id="cpLoginEmail" autocomplete="username" placeholder="name@company.com" required>
          </label>
          <label class="cp-field">
            <span class="cp-field-lbl">Access PIN</span>
            <input type="text" id="cpLoginPin" class="cp-pin-input" inputmode="numeric" autocomplete="off" placeholder="Enter Access PIN" required>
          </label>
          <div id="cpLoginErr" class="cp-auth-err" hidden></div>
          <button type="submit" id="cpLoginBtn" class="cp-primary-btn">Sign In</button>
        </form>
        <div class="cp-auth-foot">
          <a href="${assetBase}" id="cpOwnerPortalLink" class="cp-muted-link">Platform Owner? Sign in via Command Center</a>
        </div>
      </div>
    </div>
  </div>

  <div id="cpShell" class="cp-shell" hidden>
    <header class="cp-top" id="cpTopbar">
      <div class="cp-top-left">
        <button type="button" id="cpMobileMenuBtn" class="cp-icon-btn cp-mob-only" aria-label="Open menu"></button>
        <img class="cp-top-logo" src="${assetBase}icon.svg?v=${ver}" alt="ISABI" width="26" height="26">
        <div class="cp-title-wrap">
          <div class="cp-client-title" id="cpClientTitle">Client Portal</div>
          <div class="cp-client-meta">
            <span class="cp-meta-pill" id="cpVerticalPill"></span>
            <span class="cp-meta-pill is-access" id="cpAccessPill"></span>
          </div>
        </div>
      </div>

      <div class="cp-top-controls">
        <label class="cp-scope-wrap">
          <span class="sr-only">Entity Scope</span>
          <select id="cpEntitySelect" class="cp-select" aria-label="Entity Scope"></select>
        </label>
        <label class="cp-scope-wrap">
          <span class="sr-only">Reporting Period</span>
          <select id="cpPeriodSelect" class="cp-select" aria-label="Reporting Period"></select>
        </label>
        <div id="cpCurrencyBar" class="cp-currency-bar" role="group" aria-label="Display Currency"></div>
        <span id="cpFxPill" class="cp-fx-pill" hidden></span>
        <div id="cpLangSwitch" class="cp-lang-group" role="group" aria-label="Language">
          <button type="button" class="cp-pill-btn is-active" data-lang="en">EN</button>
          <button type="button" class="cp-pill-btn" data-lang="ar">عربي</button>
          <button type="button" class="cp-pill-btn" data-lang="fr">FR</button>
        </div>
        <button type="button" id="cpThemeBtn" class="cp-icon-btn" data-ui-tip="Toggle theme" aria-label="Toggle theme"></button>
        <a href="${assetBase}" id="cpOwnerBackLink" class="cp-btn-quiet" hidden>Command Center</a>
        <button type="button" id="cpSignOutBtn" class="cp-btn-quiet" hidden>Sign Out</button>
      </div>
    </header>

    <div class="cp-body-layout">
      <aside class="cp-rail" id="cpNav" aria-label="Client Navigation">
        <div class="cp-rail-group-lbl" id="cpNavGroupLbl">Executive Workspace</div>
        <nav class="cp-rail-links" id="cpRailLinks"></nav>
        <div class="cp-rail-foot">
          <div class="cp-asof-line" id="cpAsOfBadge"></div>
          <div class="cp-shell-ver" id="cpShellVerBadge">v${ver}</div>
        </div>
      </aside>

      <main class="cp-workspace" id="cpWorkspace" tabindex="-1"></main>
    </div>

    <nav class="cp-mobile-dock" id="cpMobileDock" aria-label="Mobile Navigation"></nav>
  </div>

  <div id="cpStoreDrawerBackdrop" class="cp-drawer-backdrop" role="dialog" aria-modal="true" aria-labelledby="cpDrawerTitle" hidden>
    <div class="cp-drawer" id="cpStoreDrawer">
      <div class="cp-drawer-head">
        <div>
          <div class="cp-drawer-eyebrow" id="cpDrawerEyebrow">Store 360 Detail</div>
          <h2 class="cp-drawer-title" id="cpDrawerTitle"></h2>
        </div>
        <button type="button" id="cpDrawerCloseBtn" class="cp-icon-btn" aria-label="Close"></button>
      </div>
      <div class="cp-drawer-body" id="cpDrawerBody"></div>
    </div>
  </div>

  <div id="cpToastHost" class="cp-toast-host" aria-live="polite"></div>
</body>
</html>
`;
}

function parseAllowedEntities(raw) {
  const txt = String(raw == null ? '' : raw).trim();
  if (!txt) return [];
  if (txt === '*' || /^all$/i.test(txt)) return ['*'];
  const out = [];
  const seen = new Set();
  for (const part of txt.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    if (clean === '*' || /^all$/i.test(clean)) return ['*'];
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function publicAccessInfo(access) {
  if (!access || !access.ok) return null;
  return {
    mode: access.mode,
    tenantSlug: access.tenantSlug,
    userId: access.userId,
    email: access.email,
    fullName: access.fullName,
    role: access.role,
    allowedEntities: access.allowedEntities,
    canWritePresets: Boolean(access.canWritePresets)
  };
}

function canRoleWritePresets(role) {
  return WRITE_CLIENT_ROLES.test(String(role || '').trim());
}

function isValidPlatformOwnerSession(request, ownerSession) {
  if (!ownerSession || ownerSession.build_ticket) return false;
  if (request && request.headers && request.headers.get('X-ISABI-Impersonate-Role')) return false;
  const roleLower = String(ownerSession.role || '').toLowerCase();
  return ownerSession.sub === 'u1' || ownerSession.sub === 'u2' || /\bowner\b/i.test(roleLower);
}

async function extractClientTokenFromRequest(request, env, tenantSlug) {
  const hdr = String(request.headers.get('X-ISABI-Client-Session') || '').trim();
  if (hdr) {
    return { token: hdr, fromHeader: true };
  }
  const cookies = parseCookieHeader(request.headers.get('Cookie') || '');
  const scopedName = clientSessionCookieName(tenantSlug);
  const rawCookie = cookies[scopedName] || cookies.isabi_client_sess || '';
  if (rawCookie) {
    if (!isSameOriginCookieMutation(request, env)) {
      return { token: '', fromHeader: false, csrfRejected: true };
    }
    return { token: rawCookie, fromHeader: false };
  }
  return { token: '', fromHeader: false };
}

export async function extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession) {
  if (!isValidClientSlug(tenantSlug)) {
    return { ok: false, status: 400, error: 'Invalid workspace identifier.' };
  }
  if (!env || !env.DB) {
    return { ok: false, status: 503, error: 'Database unavailable.' };
  }

  const tokInfo = await extractClientTokenFromRequest(request, env, tenantSlug);
  if (tokInfo.csrfRejected) {
    return { ok: false, status: 403, error: 'Cross-origin cookie request rejected.' };
  }
  if (tokInfo.token) {
    const claims = await verifyClientEdgeSession(tokInfo.token, env);
    if (!claims) {
      if (tokInfo.fromHeader) {
        return { ok: false, status: 401, error: 'Invalid or expired client session.' };
      }
    } else {
      if (String(claims.tenantSlug || '').toLowerCase() !== tenantSlug) {
        if (tokInfo.fromHeader || !isValidPlatformOwnerSession(request, ownerSession)) {
          return { ok: false, status: 403, crossTenant: true, error: 'Cross-tenant access denied.' };
        }
      } else {
        const sid = String(claims.sid || '').trim();
        const sub = String(claims.sub || '').trim();
        if (!sid || !sub) {
          if (tokInfo.fromHeader) {
            return { ok: false, status: 401, error: 'Invalid client session.' };
          }
        } else {
          const sessRow = await env.DB.prepare(
            'SELECT id, tenant_slug, user_id, expires_at FROM client_sessions WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1'
          ).bind(sid, tenantSlug).first();
          const expMs = sessRow ? Date.parse(String(sessRow.expires_at || '')) : NaN;
          const sessActive = Boolean(sessRow && Number.isFinite(expMs) && expMs > Date.now());
          if (!sessActive) {
            if (tokInfo.fromHeader || !ownerSession) {
              return { ok: false, status: 401, error: sessRow ? 'Client session expired.' : 'Client session expired or signed out.' };
            }
          } else {
            const uRow = await env.DB.prepare(
              "SELECT id, tenant_slug, full_name, email, role, allowed_entities, status FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1"
            ).bind(sub, tenantSlug).first();
            if (!uRow || String(uRow.status || 'Active').trim().toLowerCase() !== 'active') {
              return { ok: false, status: 403, error: 'Client account is inactive or revoked.' };
            }
            const roleStr = String(uRow.role || 'Viewer').trim();
            return {
              ok: true,
              mode: 'client_seat',
              tenantSlug,
              sessionId: sid,
              userId: String(uRow.id),
              email: String(uRow.email || ''),
              fullName: String(uRow.full_name || ''),
              role: roleStr,
              allowedEntities: parseAllowedEntities(uRow.allowed_entities),
              canWritePresets: canRoleWritePresets(roleStr)
            };
          }
        }
      }
    }
  }

  if (ownerSession) {
    if (ownerSession.build_ticket) {
      return { ok: false, status: 403, error: 'Build tickets cannot access client portals.' };
    }
    if (request.headers.get('X-ISABI-Impersonate-Role')) {
      return { ok: false, status: 403, error: 'Impersonated sessions cannot access client portals.' };
    }
    const roleLower = String(ownerSession.role || '').toLowerCase();
    const isPlatOwner = ownerSession.sub === 'u1' || ownerSession.sub === 'u2' || /\bowner\b/i.test(roleLower);
    if (!isPlatOwner) {
      return { ok: false, status: 403, error: 'Client portal requires a tenant seat or Platform Owner session.' };
    }
    const ownerSid = String(ownerSession.sid || '').trim();
    if (!ownerSid) {
      return { ok: false, status: 401, error: 'Authentication required.' };
    }
    const authRow = await env.DB.prepare('SELECT id, method, logged_in_at FROM auth_sessions WHERE id = ?1 LIMIT 1')
      .bind(ownerSid).first();
    if (!authRow || isSeatPreviewSessionRow(authRow)) {
      return { ok: false, status: 403, error: 'Impersonated sessions cannot access client portals.' };
    }
    return {
      ok: true,
      mode: 'platform_owner',
      tenantSlug,
      sessionId: ownerSid,
      userId: String(ownerSession.sub || ''),
      email: String(ownerSession.email || ''),
      fullName: String(ownerSession.name || ownerSession.full_name || 'Platform Owner'),
      role: 'Platform Owner',
      allowedEntities: ['*'],
      canWritePresets: true
    };
  }

  return { ok: false, status: 401, error: 'Authentication required.' };
}

function scopeClientSnapshotForAccess(doc, allowedEntities) {
  if (!doc || typeof doc !== 'object') return doc;
  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  if (allowAll) return doc;
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  const keepEntityRow = r => {
    if (!r || typeof r !== 'object') return false;
    const ek = String(r.entity_key || '').trim();
    return Boolean(ek && allowedSet.has(ek));
  };
  const sharedMetaObjects = new Set(['fxRates', 'currencyMeta']);
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === 'entities' && Array.isArray(v)) {
      out[k] = v.filter(e => e && allowedSet.has(String(e.key || '').trim()));
    } else if (Array.isArray(v)) {
      if (v.some(r => r && typeof r === 'object' && Object.prototype.hasOwnProperty.call(r, 'entity_key'))) {
        out[k] = v.filter(keepEntityRow);
      } else {
        out[k] = [];
      }
    } else if (v && typeof v === 'object') {
      if (sharedMetaObjects.has(k)) {
        out[k] = v;
      } else if (k === 'diagnosticHeadline') {
        const scopedAsOf = computeScopedAsOfDate(doc, allowedEntities);
        out[k] = scopedAsOf ? { as_of: scopedAsOf } : null;
      } else if (Object.prototype.hasOwnProperty.call(v, 'entity_key')) {
        out[k] = allowedSet.has(String(v.entity_key || '').trim()) ? v : null;
      } else {
        out[k] = null;
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

function computeScopedAsOfDate(doc, allowedEntities) {
  if (!doc || typeof doc !== 'object') return '';
  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  if (!allowAll && !allowedSet.size) return '';
  const summaryRows = Array.isArray(doc.entityMonthlySummary) ? doc.entityMonthlySummary : [];
  let maxPer = '';
  for (const r of summaryRows) {
    if (!r || r.is_ytd_rollup) continue;
    const ek = String(r.entity_key || '').trim();
    if (!allowAll && !allowedSet.has(ek)) continue;
    const per = String(r.period || '').trim();
    if (/^\d{4}-\d{2}$/.test(per) && per > maxPer) maxPer = per;
  }
  if (!maxPer) {
    return (allowAll && doc.diagnosticHeadline && doc.diagnosticHeadline.as_of) ? String(doc.diagnosticHeadline.as_of) : '';
  }
  const yr = Number(maxPer.slice(0, 4));
  const mo = Number(maxPer.slice(5, 7));
  if (!Number.isFinite(yr) || !Number.isFinite(mo) || mo < 1 || mo > 12) return '';
  const lastDay = new Date(Date.UTC(yr, mo, 0));
  return lastDay.toISOString().slice(0, 10);
}

function scopeWorkbookMetaForAccess(wbMeta, doc, allowedEntities) {
  const hasAnyScope = Array.isArray(allowedEntities) && allowedEntities.length > 0;
  if (!hasAnyScope) return { active: false };
  const allowAll = allowedEntities.includes('*');
  if (allowAll) return wbMeta || { active: false };
  const allowedSet = new Set(allowedEntities);
  const scopedAsOf = computeScopedAsOfDate(doc, allowedEntities) || String((wbMeta && wbMeta.asOf) || '');
  const countEnt = (arr) => (Array.isArray(arr) ? arr.filter(r => r && allowedSet.has(String(r.entity_key || '').trim())).length : 0);
  const scopedCounts = doc ? {
    stores: countEnt(doc.stores),
    monthlyStorePnl: countEnt(doc.monthlyStorePnl),
    entityMonthlySummary: countEnt(doc.entityMonthlySummary),
    aboveStoreMonthly: countEnt(doc.aboveStoreMonthly),
    channelMixMonthly: countEnt(doc.channelMixMonthly),
    channelPnlSummaries: countEnt(doc.channelPnlSummaries),
    storeBreakeven: countEnt(doc.storeBreakeven),
    payrollRosters: countEnt(doc.payrollRosters),
  } : {};
  return {
    active: Boolean(wbMeta && wbMeta.active),
    asOf: scopedAsOf,
    rowCounts: scopedCounts,
  };
}

async function sha256Hex(str) {
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str || ''))));
  let hex = '';
  for (let i = 0; i < dig.length; i++) hex += dig[i].toString(16).padStart(2, '0');
  return hex;
}

async function handleClientLogin(request, env, tenantSlug, url, body, parseError) {
  if (!isValidClientSlug(tenantSlug)) {
    return jsonResponse({ ok: false, error: 'Invalid workspace identifier.' }, 400);
  }
  if (parseError) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (!env || !env.DB) {
    return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  }
  const email = String((body && body.email) || '').trim().toLowerCase();
  const pin = String((body && body.pin) || '').trim();
  const device = String((body && body.device) || 'Web Browser').slice(0, 80);
  if (!email || !pin) {
    return jsonResponse({ ok: false, error: 'Email and Access PIN are required.' }, 400);
  }

  const ipHash = await hashClientIp(request);
  const emailHash = (await sha256Hex(`${tenantSlug}:${email}`)).slice(0, 16);
  const [rlIp, rlEm] = await Promise.all([
    checkD1RateLimit(env, `client-login-ip:${tenantSlug}:${ipHash}`, 12, 300, { failClosed: true }),
    checkD1RateLimit(env, `client-login-em:${tenantSlug}:${emailHash}`, 8, 300, { failClosed: true })
  ]);
  if (!rlIp.allowed || !rlEm.allowed) {
    return jsonResponse({ ok: false, rate_limited: true, error: 'Too many failed sign-in attempts. Please wait 5 minutes.' }, 429, { 'Retry-After': '300' });
  }

  const uRow = await env.DB.prepare(
    'SELECT * FROM client_users WHERE tenant_slug = ?1 AND lower(email) = ?2 LIMIT 1'
  ).bind(tenantSlug, email).first();
  if (!uRow || String(uRow.status || 'Active').trim().toLowerCase() !== 'active') {
    return jsonResponse({ ok: false, error: 'Invalid email or Access PIN.' }, 401);
  }
  const pinRes = await verifySeatPin(pin, uRow.pin_code || '');
  if (!pinRes.ok) {
    return jsonResponse({ ok: false, error: 'Invalid email or Access PIN.' }, 401);
  }

  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + CLIENT_SESSION_TTL_SEC * 1000).toISOString();
  const sidBytes = new Uint8Array(16);
  crypto.getRandomValues(sidBytes);
  const sid = 'cs_' + Array.from(sidBytes).map(b => b.toString(16).padStart(2, '0')).join('');
  const roleStr = String(uRow.role || 'Viewer').trim();
  const allowedEntities = parseAllowedEntities(uRow.allowed_entities);

  if (pinRes.needsUpgrade) {
    const newHash = await hashSeatPin(pin);
    await env.DB.prepare('UPDATE client_users SET pin_code = ?1, last_login_at = ?2, updated_at = ?2 WHERE id = ?3 AND tenant_slug = ?4')
      .bind(newHash, nowIso, uRow.id, tenantSlug).run();
  } else {
    await env.DB.prepare('UPDATE client_users SET last_login_at = ?1 WHERE id = ?2 AND tenant_slug = ?3')
      .bind(nowIso, uRow.id, tenantSlug).run();
  }

  await env.DB.prepare(
    `INSERT INTO client_sessions (id, tenant_slug, user_id, email, full_name, role, allowed_entities, device, logged_in_at, expires_at, ip_hash)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
  ).bind(
    sid,
    tenantSlug,
    String(uRow.id),
    String(uRow.email || email),
    String(uRow.full_name || ''),
    roleStr,
    String(uRow.allowed_entities == null ? '' : uRow.allowed_entities),
    device,
    nowIso,
    expIso,
    ipHash
  ).run();

  const jwt = await signClientEdgeSession({
    sid,
    sub: String(uRow.id),
    tenantSlug,
    email: String(uRow.email || email),
    role: roleStr
  }, env, CLIENT_SESSION_TTL_SEC);

  const isSecure = url.protocol === 'https:';
  return jsonResponse({
    ok: true,
    tenantSlug,
    access: {
      mode: 'client_seat',
      tenantSlug,
      userId: String(uRow.id),
      email: String(uRow.email || email),
      fullName: String(uRow.full_name || ''),
      role: roleStr,
      allowedEntities,
      canWritePresets: canRoleWritePresets(roleStr)
    }
  }, 200, {
    'Set-Cookie': buildClientSessionCookie(jwt, CLIENT_SESSION_TTL_SEC, isSecure, tenantSlug)
  });
}

async function handleClientLogout(request, env, tenantSlug, url) {
  if (!isValidClientSlug(tenantSlug)) {
    return jsonResponse({ ok: false, error: 'Invalid workspace identifier.' }, 400);
  }
  const tokInfo = await extractClientTokenFromRequest(request, env, tenantSlug);
  if (tokInfo.csrfRejected) {
    return jsonResponse({ ok: false, error: 'Cross-origin cookie request rejected.' }, 403);
  }
  if (tokInfo.token && env && env.DB) {
    const claims = await verifyClientEdgeSession(tokInfo.token, env);
    if (claims && claims.sid && String(claims.tenantSlug || '').toLowerCase() === tenantSlug) {
      await env.DB.prepare('DELETE FROM client_sessions WHERE id = ?1 AND tenant_slug = ?2')
        .bind(String(claims.sid), tenantSlug).run().catch(() => {});
    }
  }
  const isSecure = url.protocol === 'https:';
  return jsonResponse({ ok: true }, 200, {
    'Set-Cookie': clearClientSessionCookie(isSecure, tenantSlug)
  });
}

async function loadTenantBaselineSeed(env, tenantSlug) {
  let tenantRow = null;
  if (env && env.DB) {
    tenantRow = await env.DB.prepare('SELECT tenant_slug, r2_key, sha256, updated_at FROM client_tenants WHERE tenant_slug = ?1 LIMIT 1')
      .bind(tenantSlug).first().catch(() => null);
  }
  let rawText = null;
  const candidateKeys = [];
  if (tenantRow && tenantRow.r2_key) candidateKeys.push(String(tenantRow.r2_key));
  const defaultKey = `clients/${tenantSlug}/seed.json`;
  if (!candidateKeys.includes(defaultKey)) candidateKeys.push(defaultKey);

  if (env && env.BUCKET) {
    for (const k of candidateKeys) {
      try {
        const obj = await env.BUCKET.get(k);
        if (obj) {
          rawText = await obj.text();
          if (rawText) break;
        }
      } catch (_) {}
    }
  }
  if (!rawText && env && env.DB) {
    const kvRow = await env.DB.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1 LIMIT 1')
      .bind(`client_seed:${tenantSlug}`).first().catch(() => null);
    if (kvRow && kvRow.payload_json) {
      rawText = String(kvRow.payload_json);
    }
  }
  if (!rawText) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch (_) {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.accountType !== 'client' ||
    String(parsed.tenantSlug || '').toLowerCase() !== tenantSlug ||
    parsed.isolatedFromOwnerApp !== true
  ) {
    return null;
  }
  const sha = (tenantRow && tenantRow.sha256) ? String(tenantRow.sha256) : await sha256Hex(rawText);
  return { doc: parsed, sha };
}

async function loadTenantSnapshotRaw(env, tenantSlug) {
  const base = await loadTenantBaselineSeed(env, tenantSlug);
  if (!base) return null;

  let wbRow = null;
  if (env && env.DB) {
    wbRow = await env.DB.prepare(
      'SELECT file_name, r2_snapshot_key, r2_xlsx_key, snapshot_json, sha256, row_counts_json, as_of, uploaded_by, uploaded_at FROM client_workbooks WHERE tenant_slug = ?1 LIMIT 1'
    ).bind(tenantSlug).first().catch(() => null);
  }
  if (wbRow) {
    let wbText = null;
    if (env && env.BUCKET && wbRow.r2_snapshot_key) {
      try {
        const obj = await env.BUCKET.get(String(wbRow.r2_snapshot_key));
        if (obj) wbText = await obj.text();
      } catch (_) {}
    }
    if (!wbText && wbRow.snapshot_json) {
      wbText = String(wbRow.snapshot_json);
    }
    if (wbText) {
      try {
        const wbDoc = JSON.parse(wbText);
        if (
          wbDoc &&
          typeof wbDoc === 'object' &&
          wbDoc.accountType === 'client' &&
          String(wbDoc.tenantSlug || '').toLowerCase() === tenantSlug &&
          wbDoc.isolatedFromOwnerApp === true
        ) {
          let rowCounts = {};
          try { rowCounts = JSON.parse(String(wbRow.row_counts_json || '{}')); } catch (_) { rowCounts = {}; }
          const wbSha = wbRow.sha256 ? String(wbRow.sha256) : await sha256Hex(wbText);
          return {
            doc: wbDoc,
            sha: wbSha,
            baseDoc: base.doc,
            baseSha: base.sha,
            workbookMeta: {
              active: true,
              fileName: String(wbRow.file_name || ''),
              sha256: wbSha,
              asOf: String(wbRow.as_of || (wbDoc.diagnosticHeadline && wbDoc.diagnosticHeadline.as_of) || ''),
              uploadedBy: String(wbRow.uploaded_by || ''),
              uploadedAt: String(wbRow.uploaded_at || ''),
              rowCounts,
            },
          };
        }
      } catch (_) {}
    }
  }

  return {
    doc: base.doc,
    sha: base.sha,
    baseDoc: base.doc,
    baseSha: base.sha,
    workbookMeta: {
      active: false,
      asOf: (base.doc.diagnosticHeadline && base.doc.diagnosticHeadline.as_of) || '',
    },
  };
}

async function listTenantPresets(env, tenantSlug, allowedEntities = []) {
  if (!env || !env.DB) return [];
  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  const res = await env.DB.prepare(
    'SELECT id, tenant_slug, name, scope_entity, payload_json, created_by, updated_at FROM client_presets WHERE tenant_slug = ?1 ORDER BY updated_at DESC LIMIT 50'
  ).bind(tenantSlug).all();
  return (res.results || [])
    .filter(r => allowAll || allowedSet.has(String(r.scope_entity || '').trim()))
    .map(r => {
      let payload = {};
      try { payload = JSON.parse(String(r.payload_json || '{}')); } catch (_) { payload = {}; }
      return {
        id: String(r.id),
        tenantSlug: String(r.tenant_slug),
        name: String(r.name || ''),
        scopeEntity: String(r.scope_entity || ''),
        payload,
        createdBy: String(r.created_by || ''),
        updatedAt: String(r.updated_at || '')
      };
    });
}

async function listTenantPinOverrides(env, tenantSlug, doc, allowedEntities = []) {
  if (!env || !env.DB) return {};
  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  const storeEntityById = new Map();
  if (doc && Array.isArray(doc.stores)) {
    for (const st of doc.stores) {
      if (st && st.site_id) {
        storeEntityById.set(String(st.site_id).trim(), String(st.entity_key || '').trim());
      }
    }
  }
  const res = await env.DB.prepare(
    'SELECT site_id, entity_key, lat, lng, note, updated_by, updated_at FROM client_store_pins WHERE tenant_slug = ?1 ORDER BY site_id ASC'
  ).bind(tenantSlug).all().catch(() => ({ results: [] }));
  const out = {};
  for (const r of (res.results || [])) {
    const siteId = String(r.site_id || '').trim();
    if (!siteId || (storeEntityById.size > 0 && !storeEntityById.has(siteId))) continue;
    const entityKey = storeEntityById.has(siteId) ? storeEntityById.get(siteId) : String(r.entity_key || '').trim();
    if (!allowAll && (!entityKey || !allowedSet.has(entityKey))) continue;
    const lat = Number(r.lat);
    const lng = Number(r.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    out[siteId] = {
      siteId,
      entityKey,
      lat,
      lng,
      note: String(r.note || ''),
      updatedBy: String(r.updated_by || ''),
      updatedAt: String(r.updated_at || '')
    };
  }
  return out;
}

async function handleClientSnapshotGet(request, env, tenantSlug, access) {
  const loaded = await loadTenantSnapshotRaw(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client snapshot not found.' }, 404);
  }
  const [presets, pinOverrides] = await Promise.all([
    listTenantPresets(env, tenantSlug, access.allowedEntities),
    listTenantPinOverrides(env, tenantSlug, loaded.doc, access.allowedEntities)
  ]);
  const presetsStamp = presets.length ? presets.map(p => `${p.id}:${p.updatedAt}`).join(',') : '0';
  const pinVals = Object.values(pinOverrides);
  const pinsStamp = pinVals.length
    ? pinVals.map(p => `${p.siteId}:${p.lat}:${p.lng}:${p.note}:${p.updatedAt}`).join(',')
    : '0';
  const scopeSig = `${access.role || ''}|${(Array.isArray(access.allowedEntities) ? access.allowedEntities : []).join(',')}`;
  const etag = `"cs1-${loaded.sha.slice(0, 16)}-${(await sha256Hex(`${presetsStamp}|${pinsStamp}|${scopeSig}`)).slice(0, 10)}"`;
  const inm = String(request.headers.get('If-None-Match') || '').trim();
  if (inm && inm === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': 'private, no-store'
      }
    });
  }
  const scopedDoc = scopeClientSnapshotForAccess(loaded.doc, access.allowedEntities);
  return jsonResponse({
    ok: true,
    tenantSlug,
    access: publicAccessInfo(access),
    snapshot: scopedDoc,
    presets,
    pinOverrides,
    workbook: scopeWorkbookMetaForAccess(loaded.workbookMeta, loaded.doc, access.allowedEntities),
    etag
  }, 200, {
    ETag: etag,
    'Cache-Control': 'private, no-store'
  });
}

async function handleClientPresets(request, env, tenantSlug, access, body, parseError, url) {
  const allowAll = Array.isArray(access.allowedEntities) && access.allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(access.allowedEntities) ? access.allowedEntities : []);
  if (request.method === 'GET') {
    const presets = await listTenantPresets(env, tenantSlug, access.allowedEntities);
    return jsonResponse({ ok: true, tenantSlug, presets });
  }
  if (!access.canWritePresets) {
    return jsonResponse({ ok: false, error: 'Read-only client seat cannot modify presets.' }, 403);
  }
  if (request.method === 'POST') {
    if (parseError) {
      return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
    }
    const name = String((body && body.name) || '').trim().slice(0, 80);
    const scopeEntity = String((body && body.scopeEntity) || '').trim().slice(0, 64);
    const payloadObj = (body && typeof body.payload === 'object' && body.payload !== null && !Array.isArray(body.payload))
      ? body.payload
      : {};
    if (!name) {
      return jsonResponse({ ok: false, error: 'Preset name is required.' }, 400);
    }
    if (!allowAll && (!scopeEntity || !allowedSet.has(scopeEntity))) {
      return jsonResponse({ ok: false, error: 'Preset scope entity is outside your seat permissions.' }, 403);
    }
    const payloadJson = JSON.stringify(payloadObj);
    if (new TextEncoder().encode(payloadJson).length > MAX_PRESET_JSON_BYTES) {
      return jsonResponse({ ok: false, error: 'Preset payload exceeds 32 KB limit.' }, 413);
    }
    let id = String((body && body.id) || '').trim().slice(0, 64);
    if (!id) {
      const rnd = new Uint8Array(8);
      crypto.getRandomValues(rnd);
      id = 'cp_' + Array.from(rnd).map(b => b.toString(16).padStart(2, '0')).join('');
    } else if (!/^[A-Za-z0-9_-]{2,64}$/.test(id)) {
      return jsonResponse({ ok: false, error: 'Invalid preset id.' }, 400);
    }
    const existing = await env.DB.prepare('SELECT id, scope_entity FROM client_presets WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1')
      .bind(id, tenantSlug).first();
    if (existing && !allowAll && !allowedSet.has(String(existing.scope_entity || '').trim())) {
      return jsonResponse({ ok: false, error: 'Preset belongs to a restricted entity.' }, 403);
    }
    if (!existing) {
      const cntRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM client_presets WHERE tenant_slug = ?1')
        .bind(tenantSlug).first();
      if (Number((cntRow && cntRow.cnt) || 0) >= MAX_PRESETS_PER_TENANT) {
        return jsonResponse({ ok: false, error: 'Maximum preset limit reached for this workspace.' }, 409);
      }
    }
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO client_presets (id, tenant_slug, name, scope_entity, payload_json, created_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(tenant_slug, id) DO UPDATE SET
         name = excluded.name,
         scope_entity = excluded.scope_entity,
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`
    ).bind(id, tenantSlug, name, scopeEntity, payloadJson, String(access.email || access.userId || ''), nowIso).run();
    const presets = await listTenantPresets(env, tenantSlug, access.allowedEntities);
    return jsonResponse({ ok: true, id, tenantSlug, presets });
  }
  if (request.method === 'DELETE') {
    const id = String(url.searchParams.get('id') || (body && body.id) || '').trim();
    if (!id || !/^[A-Za-z0-9_-]{2,64}$/.test(id)) {
      return jsonResponse({ ok: false, error: 'Valid preset id is required.' }, 400);
    }
    const target = await env.DB.prepare('SELECT id, scope_entity FROM client_presets WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1')
      .bind(id, tenantSlug).first();
    if (!target) {
      return jsonResponse({ ok: false, error: 'Preset not found.' }, 404);
    }
    if (!allowAll && !allowedSet.has(String(target.scope_entity || '').trim())) {
      return jsonResponse({ ok: false, error: 'Preset belongs to a restricted entity.' }, 403);
    }
    await env.DB.prepare('DELETE FROM client_presets WHERE id = ?1 AND tenant_slug = ?2').bind(id, tenantSlug).run();
    const presets = await listTenantPresets(env, tenantSlug, access.allowedEntities);
    return jsonResponse({ ok: true, tenantSlug, presets });
  }
  return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
}

function parseStrictCoord(rawVal, minVal, maxVal) {
  if (
    rawVal === null ||
    rawVal === undefined ||
    typeof rawVal === 'boolean' ||
    typeof rawVal === 'object' ||
    (typeof rawVal === 'string' && !rawVal.trim())
  ) {
    return null;
  }
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num < minVal || num > maxVal) {
    return null;
  }
  return num;
}

async function handleClientPins(request, env, tenantSlug, access, body, parseError, url) {
  const loaded = await loadTenantSnapshotRaw(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client snapshot not found.' }, 404);
  }
  const storeMap = new Map();
  for (const st of (Array.isArray(loaded.doc.stores) ? loaded.doc.stores : [])) {
    if (st && st.site_id) {
      storeMap.set(String(st.site_id).trim(), st);
    }
  }
  const allowAll = Array.isArray(access.allowedEntities) && access.allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(access.allowedEntities) ? access.allowedEntities : []);

  if (request.method === 'GET') {
    const pinOverrides = await listTenantPinOverrides(env, tenantSlug, loaded.doc, access.allowedEntities);
    return jsonResponse({ ok: true, tenantSlug, pinOverrides });
  }
  if (!access.canWritePresets) {
    return jsonResponse({ ok: false, error: 'Read-only client seat cannot modify store coordinates.' }, 403);
  }
  if (request.method === 'POST') {
    if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
    }
    const siteId = String(body.siteId || '').trim();
    const storeObj = siteId ? storeMap.get(siteId) : null;
    if (!storeObj) {
      return jsonResponse({ ok: false, error: 'Store location not found in workspace.' }, 404);
    }
    const storeEntity = String(storeObj.entity_key || '').trim();
    if (!allowAll && (!storeEntity || !allowedSet.has(storeEntity))) {
      return jsonResponse({ ok: false, error: 'Store belongs to a restricted entity.' }, 403);
    }
    const latNum = parseStrictCoord(body.lat, -90, 90);
    const lngNum = parseStrictCoord(body.lng, -180, 180);
    if (latNum === null || lngNum === null || (Math.abs(latNum) < 0.0001 && Math.abs(lngNum) < 0.0001)) {
      return jsonResponse({ ok: false, error: 'Valid latitude (-90..90) and longitude (-180..180) are required.' }, 400);
    }
    const lat = Math.round(latNum * 1e6) / 1e6;
    const lng = Math.round(lngNum * 1e6) / 1e6;
    const note = String(body.note || '').trim().slice(0, 160);
    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO client_store_pins (tenant_slug, site_id, entity_key, lat, lng, note, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
       ON CONFLICT(tenant_slug, site_id) DO UPDATE SET
         entity_key = excluded.entity_key,
         lat = excluded.lat,
         lng = excluded.lng,
         note = excluded.note,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).bind(
      tenantSlug,
      siteId,
      storeEntity,
      lat,
      lng,
      note,
      String(access.email || access.userId || ''),
      nowIso
    ).run();
    const pinOverrides = await listTenantPinOverrides(env, tenantSlug, loaded.doc, access.allowedEntities);
    return jsonResponse({ ok: true, tenantSlug, siteId, pin: pinOverrides[siteId] || null, pinOverrides });
  }
  if (request.method === 'DELETE') {
    const siteId = String(url.searchParams.get('siteId') || (body && body.siteId) || '').trim();
    const storeObj = siteId ? storeMap.get(siteId) : null;
    if (!storeObj) {
      return jsonResponse({ ok: false, error: 'Store location not found in workspace.' }, 404);
    }
    const storeEntity = String(storeObj.entity_key || '').trim();
    if (!allowAll && (!storeEntity || !allowedSet.has(storeEntity))) {
      return jsonResponse({ ok: false, error: 'Store belongs to a restricted entity.' }, 403);
    }
    await env.DB.prepare('DELETE FROM client_store_pins WHERE tenant_slug = ?1 AND site_id = ?2')
      .bind(tenantSlug, siteId).run();
    const pinOverrides = await listTenantPinOverrides(env, tenantSlug, loaded.doc, access.allowedEntities);
    return jsonResponse({ ok: true, tenantSlug, siteId, pinOverrides });
  }
  return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
}

function decodeWorkbookBase64(rawStr) {
  let b64 = String(rawStr || '').trim();
  const commaIdx = b64.indexOf(',');
  if (/^data:/i.test(b64) && commaIdx > 0) {
    b64 = b64.slice(commaIdx + 1).trim();
  }
  if (!b64) return { ok: false, status: 400, error: 'Workbook payload is empty.' };
  const approxBytes = Math.floor((b64.length * 3) / 4);
  if (approxBytes > MAX_XLSX_RAW_BYTES + 256) {
    return { ok: false, status: 413, error: 'Workbook exceeds 6 MB upload limit.' };
  }
  try {
    const bin = atob(b64);
    if (bin.length > MAX_XLSX_RAW_BYTES) {
      return { ok: false, status: 413, error: 'Workbook exceeds 6 MB upload limit.' };
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return { ok: true, bytes };
  } catch (_) {
    return { ok: false, status: 400, error: 'Invalid base64 workbook encoding.' };
  }
}

async function handleClientWorkbook(request, env, tenantSlug, access, rawBytes, body, parseError) {
  const loaded = await loadTenantSnapshotRaw(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client snapshot not found.' }, 404);
  }
  const hasAnyScope = Array.isArray(access.allowedEntities) && access.allowedEntities.length > 0;
  if (request.method === 'GET') {
    return jsonResponse({
      ok: true,
      tenantSlug,
      workbook: scopeWorkbookMetaForAccess(loaded.workbookMeta, loaded.doc, access.allowedEntities),
    });
  }
  if (!access.canWritePresets || !hasAnyScope) {
    return jsonResponse({ ok: false, error: 'Read-only client seat cannot modify workspace workbooks.' }, 403);
  }
  if (request.method === 'POST') {
    if (rawBytes > MAX_WORKBOOK_JSON_BYTES) {
      return jsonResponse({ ok: false, error: 'Workbook upload request exceeds 8.5 MB limit.' }, 413);
    }
    if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
    }
    const rawName = String(body.fileName || '').replace(/.*[/\\]/, '').trim().slice(0, 140);
    if (!rawName || !/\.xlsx$/i.test(rawName)) {
      return jsonResponse({ ok: false, error: 'Please select a valid .xlsx workbook file.' }, 400);
    }
    const decoded = decodeWorkbookBase64(body.xlsxBase64);
    if (!decoded.ok) {
      return jsonResponse({ ok: false, error: decoded.error }, decoded.status || 400);
    }
    const unpacked = await unpackXlsxSheets(decoded.bytes);
    if (!unpacked.ok) {
      return jsonResponse({ ok: false, code: unpacked.code, error: unpacked.error }, unpacked.status || 422);
    }
    const built = buildSnapshotFromWorkbookSheets(unpacked.sheets, loaded.baseDoc, loaded.doc, access.allowedEntities);
    if (!built.ok) {
      return jsonResponse({ ok: false, code: built.code, error: built.error }, built.status || 422);
    }
    if (body.dryRun === true) {
      return jsonResponse({
        ok: true,
        dryRun: true,
        tenantSlug,
        fileName: rawName,
        summary: built.summary,
      });
    }

    const snapText = JSON.stringify(built.doc);
    const snapSha = await sha256Hex(snapText);
    const sha10 = snapSha.slice(0, 10);
    const r2SnapKey = `clients/${tenantSlug}/uploaded.${sha10}.json`;
    const r2XlsxKey = `clients/${tenantSlug}/workbook.${sha10}.xlsx`;
    const inlineSnap = new TextEncoder().encode(snapText).length <= MAX_D1_INLINE_SNAPSHOT_BYTES ? snapText : '';
    if (!inlineSnap && !(env && env.BUCKET)) {
      return jsonResponse({ ok: false, error: 'Object storage unavailable for large workbook snapshot.' }, 503);
    }

    const prevRow = await env.DB.prepare(
      'SELECT r2_snapshot_key, r2_xlsx_key FROM client_workbooks WHERE tenant_slug = ?1 LIMIT 1'
    ).bind(tenantSlug).first().catch(() => null);

    if (env && env.BUCKET) {
      await env.BUCKET.put(r2SnapKey, snapText);
      await env.BUCKET.put(r2XlsxKey, decoded.bytes);
    }

    const nowIso = new Date().toISOString();
    const rowCountsJson = JSON.stringify(built.summary.rowCounts || {});
    const uploadedBy = String(access.email || access.userId || '');
    await env.DB.prepare(
      `INSERT INTO client_workbooks (tenant_slug, file_name, r2_snapshot_key, r2_xlsx_key, snapshot_json, sha256, row_counts_json, as_of, uploaded_by, uploaded_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT(tenant_slug) DO UPDATE SET
         file_name = excluded.file_name,
         r2_snapshot_key = excluded.r2_snapshot_key,
         r2_xlsx_key = excluded.r2_xlsx_key,
         snapshot_json = excluded.snapshot_json,
         sha256 = excluded.sha256,
         row_counts_json = excluded.row_counts_json,
         as_of = excluded.as_of,
         uploaded_by = excluded.uploaded_by,
         uploaded_at = excluded.uploaded_at`
    ).bind(
      tenantSlug,
      rawName,
      r2SnapKey,
      r2XlsxKey,
      inlineSnap,
      snapSha,
      rowCountsJson,
      String(built.summary.asOf || ''),
      uploadedBy,
      nowIso
    ).run();

    if (env && env.BUCKET && typeof env.BUCKET.delete === 'function' && prevRow) {
      for (const oldKey of [prevRow.r2_snapshot_key, prevRow.r2_xlsx_key]) {
        if (oldKey && oldKey !== r2SnapKey && oldKey !== r2XlsxKey) {
          await env.BUCKET.delete(String(oldKey)).catch(() => {});
        }
      }
    }

    return jsonResponse({
      ok: true,
      tenantSlug,
      workbook: {
        active: true,
        fileName: rawName,
        sha256: snapSha,
        asOf: String(built.summary.asOf || ''),
        uploadedBy,
        uploadedAt: nowIso,
        rowCounts: built.summary.rowCounts || {},
      },
      summary: built.summary,
    });
  }
  if (request.method === 'DELETE') {
    if (!Array.isArray(access.allowedEntities) || !access.allowedEntities.includes('*')) {
      return jsonResponse({ ok: false, error: 'Restoring baseline workbook requires full workspace scope.' }, 403);
    }
    const prevRow = await env.DB.prepare(
      'SELECT r2_snapshot_key, r2_xlsx_key FROM client_workbooks WHERE tenant_slug = ?1 LIMIT 1'
    ).bind(tenantSlug).first().catch(() => null);
    await env.DB.prepare('DELETE FROM client_workbooks WHERE tenant_slug = ?1').bind(tenantSlug).run();
    if (env && env.BUCKET && typeof env.BUCKET.delete === 'function' && prevRow) {
      for (const oldKey of [prevRow.r2_snapshot_key, prevRow.r2_xlsx_key]) {
        if (oldKey) await env.BUCKET.delete(String(oldKey)).catch(() => {});
      }
    }
    return jsonResponse({ ok: true, tenantSlug, restoredBaseline: true });
  }
  return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
}

export async function handleClientPortalApi(request, env, parts, url, ownerSession, rawBytes, body, parseError) {
  // Expected path under /app/api: /client/:tenantSlug/...
  if (!Array.isArray(parts) || parts.length < 3 || parts[0] !== 'client') {
    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }
  const tenantSlug = String(parts[1] || '').trim().toLowerCase();
  if (!isValidClientSlug(tenantSlug)) {
    return jsonResponse({ ok: false, error: 'Invalid workspace identifier.' }, 400);
  }
  if (request.headers.get('X-ISABI-Demo') === '1') {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  const action = parts.slice(2).join('/').toLowerCase();

  if (action === 'auth/login' && request.method === 'POST') {
    return handleClientLogin(request, env, tenantSlug, url, body, parseError);
  }
  if (action === 'auth/logout' && request.method === 'POST') {
    return handleClientLogout(request, env, tenantSlug, url);
  }
  if (action === 'auth/me' && request.method === 'GET') {
    const access = await extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession);
    if (!access.ok) {
      if (access.crossTenant) {
        return jsonResponse({ ok: false, authenticated: false, tenantSlug, error: access.error }, 403);
      }
      return jsonResponse({ ok: true, authenticated: false, tenantSlug, access: null });
    }
    return jsonResponse({ ok: true, authenticated: true, tenantSlug, access: publicAccessInfo(access) });
  }

  const access = await extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession);
  if (!access.ok) {
    return jsonResponse({ ok: false, error: access.error || 'Authentication required.' }, access.status || 401);
  }

  if (action === 'snapshot' && request.method === 'GET') {
    return handleClientSnapshotGet(request, env, tenantSlug, access);
  }
  if (action === 'presets') {
    return handleClientPresets(request, env, tenantSlug, access, body, parseError, url);
  }
  if (action === 'pins') {
    return handleClientPins(request, env, tenantSlug, access, body, parseError, url);
  }
  if (action === 'workbook') {
    return handleClientWorkbook(request, env, tenantSlug, access, rawBytes, body, parseError);
  }

  return jsonResponse({ ok: false, error: 'Not found' }, 404);
}
