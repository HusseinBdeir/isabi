/**
 * ISABI Systems — Isolated External Client Portal Router, Auth & Snapshot API
 * Serves /app/client/:tenantSlug and /app/api/client/:tenantSlug/*
 * Zero Microsoft dependency; zero hardcoded tenant/currency/store constants.
 */

import { loadOperatingSnapshot } from './client_operating_snapshot.js';
import { isStrictPlatformOwnerSession } from './owner_billing.js';
import {
  RESERVED_SUBDOMAINS,
  buildClientSessionCookie,
  buildOwnerClientBridgeCookie,
  checkD1RateLimit,
  clearClientSessionCookie,
  clearOwnerClientBridgeCookie,
  clientSessionCookieName,
  constantTimeEqual,
  hashClientIp,
  hashSeatPin,
  isSameOriginCookieMutation,
  isSeatPreviewSessionRow,
  isValidClientSlug,
  jsonResponse,
  ownerClientBridgeCookieName,
  parseCookieHeader,
  resolveEdgeJwtSecret,
  signClientEdgeSession,
  signOwnerClientBridgeSession,
  verifyClientEdgeSession,
  verifyOwnerClientBridgeSession,
  verifySeatPin,
  verifyTrustedTenantProxyHost
} from './security.js';
import {
  decodeBase32,
  generateTotpSecret,
  handleTotpApi,
  verifyTotpWindow
} from './totp.js';
import {
  MAX_PASSKEYS_PER_SEAT,
  b64UrlToU8,
  coseMapToVerifiedSpki,
  decodeCborFirst,
  derEcdsaToP1363,
  formatAaguid,
  hasFreshStepUpReceipt,
  resolveWebAuthnRp,
  sanitizeDeviceLabel,
  u8ToB64Url
} from './webauthn.js';

import {
  MAX_XLSX_RAW_BYTES,
  buildSnapshotFromWorkbookSheets,
  unpackXlsxSheets
} from './client_workbook.js';
import {
  MAX_MAPPINGS_PER_TENANT,
  MAX_STATEMENTS_PER_TENANT,
  MAX_STATEMENT_JSON_BYTES,
  MAX_STATEMENT_RAW_BYTES,
  aggregatorStatementClaimAmount,
  nextAggregatorClaimHistory,
  normPlatformKey,
  parseAndReconcileAggregatorStatement,
  sanitizeSpreadsheetLabel,
  validateAggregatorClaimUpdate
} from './client_aggregators.js';
import { proxyBillingUpstream } from './owner_billing.js';
import {
  ACTION_STATUSES,
  ADVISER_ROLE,
  MAX_ACTIONS_PER_TENANT,
  MAX_ACTION_EVENTS_RETURNED,
  MAX_NOTES_PER_TENANT,
  actionFromRow,
  actionMeasurementKey,
  changedActionFields,
  findMetricConflict,
  mergeActions,
  scopeAdvisoryNotes,
  seedActionPlan,
  validateActionProgress,
  validateActionSave,
  validateNoteSave
} from './client_advisory.js';

const CLIENT_SESSION_TTL_SEC = 60 * 60 * 24 * 14;
const CLIENT_STEPUP_TTL_MS = 5 * 60 * 1000;
const CLIENT_TOTP_SETUP_TTL_MS = 10 * 60 * 1000;
const CLIENT_TOTP_LOGIN_TTL_MS = 5 * 60 * 1000;
const CLIENT_PASSKEY_CHAL_TTL_MS = 2 * 60 * 1000;
const CLIENT_HANDOFF_TTL_MS = 30 * 1000;
const DUMMY_PBKDF2_HASH = 'pbkdf2$sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MAX_SEATS_PER_TENANT = 50;
const MAX_PRESET_JSON_BYTES = 32768;
const MAX_PRESETS_PER_TENANT = 50;
const MAX_WORKBOOK_JSON_BYTES = 8912896;
const MAX_D1_INLINE_SNAPSHOT_BYTES = 750000;
const WRITE_CLIENT_ROLES = /^(platform\s+owner|owner|executive|controller|admin|supervisor)$/i;
const ADMIN_CLIENT_ROLES = /^(admin|owner)$/i;
const ALLOWED_SEAT_ROLES = new Map([
  ['admin', 'Admin'],
  ['executive', 'Executive'],
  ['controller', 'Controller'],
  ['viewer', 'Viewer'],
]);
const _clientAuthSchemaDbs = new WeakSet();
const _UTF8_ENC = new TextEncoder();
const _UTF8_DEC = new TextDecoder('utf-8', { fatal: true });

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

export function formatTenantDisplayFromSlug(slug) {
  return String(slug || '')
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ') || 'Executive Workspace';
}

const DNS_SAFE_SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

function isDnsSafeTenantSlug(slug) {
  const s = String(slug || '').trim().toLowerCase();
  return Boolean(s && !RESERVED_SUBDOMAINS.has(s) && DNS_SAFE_SUBDOMAIN_RE.test(s));
}

export function buildTenantTargetUrl(urlObj, tenantSlug, params = {}) {
  const slug = String(tenantSlug || '').trim().toLowerCase();
  const host = String((urlObj && urlObj.hostname) || '').toLowerCase();
  const isProdDomain = host === 'isabisystems.com' || host.endsWith('.isabisystems.com');
  const base = (isProdDomain && isDnsSafeTenantSlug(slug))
    ? `https://${slug}.isabisystems.com/`
    : `${(urlObj && urlObj.origin) || 'https://isabisystems.com'}/app/client/${encodeURIComponent(slug)}`;
  const qp = [];
  if (params.handoff) qp.push('handoff=' + encodeURIComponent(String(params.handoff)));
  if (params.owner_launch) qp.push('owner_launch=' + encodeURIComponent(String(params.owner_launch)));
  const qs = qp.length ? ('?' + qp.join('&')) : '';
  const hash = params.hash ? ('#' + String(params.hash).replace(/^#/, '')) : '';
  return base + qs + hash;
}

export function buildTenantWebManifestResponse(shellVerRaw, tenantSlugRaw = '', opts = {}) {
  const ver = String(shellVerRaw || '19.6.530').replace(/[^0-9A-Za-z._-]/g, '');
  const slug = isValidClientSlug(tenantSlugRaw) ? String(tenantSlugRaw).toLowerCase() : '';
  const onSubdomain = Boolean(opts && opts.onSubdomain);
  const displayName = slug ? formatTenantDisplayFromSlug(slug) : 'ISABI Systems';
  const startUrl = onSubdomain ? '/' : (slug ? `/app/client/${encodeURIComponent(slug)}/` : '/app/signin');
  const scope = onSubdomain ? '/' : (slug ? `/app/client/${encodeURIComponent(slug)}/` : '/app/');
  const iconBase = onSubdomain ? '/' : '/app/';
  const manifest = {
    name: slug ? `${displayName} | ISABI Systems` : 'ISABI Systems | Sign In',
    short_name: displayName.slice(0, 24),
    description: `${displayName} executive analytics and financial operations workspace.`,
    start_url: startUrl,
    scope,
    display: 'standalone',
    orientation: 'any',
    background_color: '#F4F2EE',
    theme_color: '#F4F2EE',
    icons: [
      { src: `${iconBase}icon-192.png?v=${ver}`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${iconBase}icon-512.png?v=${ver}`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${iconBase}icon-512-maskable.png?v=${ver}`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: `${iconBase}icon.svg?v=${ver}`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ],
  };
  return new Response(JSON.stringify(manifest, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-ISABI-Edge': '1'
    }
  });
}

export function parseClientPortalRoute(pathname) {
  const raw = String(pathname || '');
  const low = raw.toLowerCase();
  if (low === '/signin' || low === '/signin/' || low === '/app/signin' || low === '/app/signin/') {
    return { kind: 'shell', tenantSlug: '', unifiedSignIn: true };
  }
  if (low === '/app/client') {
    return { kind: 'redirect_slash' };
  }
  if (low === '/app/client/') {
    return { kind: 'shell', tenantSlug: '', unifiedSignIn: true };
  }
  if (!low.startsWith('/app/client/')) {
    return null;
  }
  const rest = raw.slice('/app/client/'.length).replace(/\/+$/, '');
  if (!rest) {
    return { kind: 'shell', tenantSlug: '', unifiedSignIn: true };
  }
  if (rest.includes('/')) {
    const parts = rest.split('/');
    if (parts.length === 2 && parts[1].toLowerCase() === 'manifest.json') {
      const mSlug = parts[0].toLowerCase();
      if (isValidClientSlug(mSlug)) {
        return { kind: 'manifest', tenantSlug: mSlug };
      }
    }
    return null;
  }
  const slug = rest.toLowerCase();
  if (!isValidClientSlug(slug)) {
    return null;
  }
  return { kind: 'shell', tenantSlug: slug };
}

export function buildClientPortalHtml(shellVerRaw, tenantSlugRaw = '', assetBaseRaw = '/app/', opts = {}) {
  const ver = escHtml(String(shellVerRaw || '19.6.530').replace(/[^0-9A-Za-z._-]/g, ''));
  const slug = isValidClientSlug(tenantSlugRaw) ? String(tenantSlugRaw).toLowerCase() : '';
  const onSubdomain = Boolean(opts && opts.onSubdomain);
  const displayName = slug ? formatTenantDisplayFromSlug(slug) : '';
  const assetBase = String(assetBaseRaw || '/app/').endsWith('/') ? String(assetBaseRaw || '/app/') : (String(assetBaseRaw || '/app/') + '/');
  const iconPrefix = onSubdomain ? '/' : assetBase;
  const manifestHref = onSubdomain
    ? `/manifest.json?v=${ver}`
    : (slug ? `${assetBase}client/${encodeURIComponent(slug)}/manifest.json?v=${ver}` : `${assetBase}manifest.json?v=${ver}`);
  const ownerPortalHref = onSubdomain ? 'https://isabisystems.com/app/' : assetBase;
  const ownerBackHref = onSubdomain ? 'https://isabisystems.com/app/#owner_clients' : `${assetBase}#owner_clients`;
  const verJs = escJsStr(ver);
  const slugJs = escJsStr(slug);
  const baseJs = escJsStr(assetBase);

  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${slug ? `${escHtml(displayName)} | ISABI Systems` : 'Sign In | ISABI Systems'}</title>
  <meta name="description" content="ISABI Systems isolated client analytics and financial operations portal.">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#F4F2EE">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <link rel="icon" href="${iconPrefix}icon.svg?v=${ver}" type="image/svg+xml" sizes="any">
  <link rel="icon" href="${iconPrefix}icon-dark.svg?v=${ver}" type="image/svg+xml" sizes="any" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="${iconPrefix}icon.svg?v=${ver}" type="image/svg+xml" sizes="any" media="(prefers-color-scheme: light)">
  <link rel="shortcut icon" href="${iconPrefix}favicon.ico?v=${ver}">
  <link rel="icon" href="${iconPrefix}favicon-dark.ico?v=${ver}" sizes="256x256 128x128 64x64 48x48 32x32 16x16" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="${iconPrefix}favicon.ico?v=${ver}" sizes="256x256 128x128 64x64 48x48 32x32 16x16" media="(prefers-color-scheme: light)">
  <link rel="apple-touch-icon" href="${iconPrefix}icon-180.png?v=${ver}">
  <link rel="manifest" href="${manifestHref}">
  <script id="pre">
    try {
      window.__MFG_SHELL_VER = '${verJs}';
      window.__ISABI_ASSET_BASE = '${baseJs}';
      window.__ISABI_CLIENT_TENANT = '${slugJs}';
      window.__ISABI_CLIENT_SUBDOMAIN = ${onSubdomain ? 'true' : 'false'};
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
  <link rel="stylesheet" href="${assetBase}css/client_operating.css?v=${ver}">
  <script defer src="${assetBase}js/icons.js?v=${ver}"></script>
  <script defer src="${assetBase}js/i18n.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_diagnosis.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_margin.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_operating.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_comparison.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_home.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_branches.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_delivery.js?v=${ver}"></script>
  <script defer src="${assetBase}js/client_portal.js?v=${ver}"></script>
</head>
<body class="cp-body">
  <div class="pwa-status-bar-surface" aria-hidden="true"></div>

  <div id="cpAuthGate" class="cp-auth-gate" role="dialog" aria-modal="true" aria-labelledby="cpAuthTitle">
    <div class="cp-auth-card">
      <div class="cp-auth-head">
        <div class="cp-brand-row">
          <img class="cp-brand-icon" src="${iconPrefix}icon.svg?v=${ver}" alt="ISABI Systems" width="32" height="32">
          <div>
            <div class="cp-brand-eyebrow" id="cpAuthEyebrow">ISABI Systems</div>
            <h1 class="cp-auth-title" id="cpAuthTitle"${slug ? ' data-no-i18n="1"' : ''}>${slug ? escHtml(displayName) : 'Sign In'}</h1>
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
        <p class="cp-auth-sub" id="cpPickerHint">Sign in with your work email and Access PIN, or use your Passkey.</p>
        <form id="cpUnifiedLoginForm" class="cp-auth-form">
          <label class="cp-field">
            <span class="cp-field-lbl" id="cpUnifiedEmailLbl">Work Email</span>
            <input type="email" id="cpUnifiedEmail" autocomplete="username" placeholder="name@company.com" required>
          </label>
          <label class="cp-field">
            <span class="cp-field-lbl" id="cpUnifiedPinLbl">Access PIN</span>
            <input type="text" id="cpUnifiedPin" class="cp-pin-input" inputmode="numeric" autocomplete="off" placeholder="Enter Access PIN" required>
          </label>
          <div id="cpPickerErr" class="cp-auth-err" hidden></div>
          <button type="submit" id="cpUnifiedLoginBtn" class="cp-primary-btn">Sign In</button>
          <button type="button" id="cpUnifiedPasskeyBtn" class="cp-btn-quiet cp-passkey-btn">Sign In with Passkey</button>
        </form>
        <div id="cpWorkspaceChoiceBox" class="cp-auth-form" hidden>
          <h2 class="cp-choice-title" id="cpWorkspaceChoiceTitle">Choose Workspace</h2>
          <p class="cp-auth-sub" id="cpWorkspaceChoiceSub">Select the organization workspace you want to open.</p>
          <div id="cpWorkspaceChoiceList" class="cp-choice-list"></div>
          <button type="button" id="cpWorkspaceChoiceBackBtn" class="cp-btn-quiet">Back to Sign-In</button>
        </div>
      </div>

      <div id="cpLoginBox" class="cp-auth-section" hidden>
        <div class="cp-tenant-badge-row">
          <span class="cp-tenant-chip" id="cpGateTenantBadge"></span>
          <span class="cp-isolation-note" id="cpGateIsolationNote">Executive Workspace</span>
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
          <button type="button" id="cpPasskeyLoginBtn" class="cp-btn-quiet cp-passkey-btn">Sign In with Passkey</button>
        </form>
      </div>

      <div id="cpTotpVerifyBox" class="cp-auth-form" hidden>
        <p class="cp-auth-sub" id="cpTotpSub">Enter the 6-digit code from your Authenticator app.</p>
        <label class="cp-field">
          <span class="sr-only" id="cpTotpInputLbl">Authenticator Code</span>
          <input type="text" id="cpTotpCodeInput" class="cp-totp-input" dir="ltr" inputmode="numeric" autocomplete="one-time-code" placeholder="000 000" maxlength="7">
        </label>
        <div id="cpTotpNumpad" class="cp-totp-numpad" data-auth-numpad="1" dir="ltr">
          <button type="button" class="cp-numpad-key" data-numpad-digit="1">1</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="2">2</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="3">3</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="4">4</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="5">5</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="6">6</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="7">7</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="8">8</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="9">9</button>
          <button type="button" class="cp-numpad-key cp-numpad-fn" data-numpad-action="paste" id="cpTotpPasteBtn">Paste</button>
          <button type="button" class="cp-numpad-key" data-numpad-digit="0">0</button>
          <button type="button" class="cp-numpad-key cp-numpad-fn" data-numpad-action="backspace" id="cpTotpBackKeyBtn" aria-label="Backspace"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/></svg></button>
        </div>
        <div id="cpTotpErr" class="cp-auth-err" hidden></div>
        <button type="button" id="cpTotpVerifyBtn" class="cp-primary-btn">Verify Code</button>
        <button type="button" id="cpTotpBackBtn" class="cp-btn-quiet">Back to Sign-In</button>
      </div>

      <div class="cp-auth-foot">
        <a href="${ownerPortalHref}" id="cpOwnerPortalLink" class="cp-muted-link">Open Command Center (Face ID &amp; Staff)</a>
      </div>
    </div>
  </div>

  <div id="cpShell" class="cp-shell" hidden>
    <header class="cp-top" id="cpTopbar">
      <div class="cp-top-left">
        <button type="button" id="cpMobileMenuBtn" class="cp-icon-btn cp-mob-only" aria-label="Open menu"></button>
        <img class="cp-top-logo" src="${iconPrefix}icon.svg?v=${ver}" alt="ISABI" width="26" height="26">
        <div class="cp-title-wrap">
          <div class="cp-client-title" id="cpClientTitle">${slug ? escHtml(displayName) : 'Executive Workspace'}</div>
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
        <button type="button" id="cpSecurityBtn" class="cp-btn-quiet" hidden>Security &amp; Seats</button>
        <a href="${ownerBackHref}" id="cpOwnerBackLink" class="cp-btn-quiet" hidden>Command Center</a>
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

function isClientWorkspaceAdmin(access) {
  if (!access || !access.ok) return false;
  if (access.mode === 'platform_owner') return true;
  const allowAll = Array.isArray(access.allowedEntities) && access.allowedEntities.includes('*');
  return Boolean(access.mode === 'client_seat' && ADMIN_CLIENT_ROLES.test(String(access.role || '').trim()) && allowAll);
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
    canWritePresets: Boolean(access.canWritePresets),
    isWorkspaceAdmin: isClientWorkspaceAdmin(access)
  };
}

function canRoleWritePresets(role) {
  return WRITE_CLIENT_ROLES.test(String(role || '').trim());
}

function isValidPlatformOwnerSession(request, ownerSession) {
  if (!ownerSession || ownerSession.build_ticket) return false;
  if (request && request.headers && request.headers.get('X-ISABI-Impersonate-Role')) return false;
  return isStrictPlatformOwnerSession(ownerSession);
}

async function resolveClientRequestContext(request, env, url) {
  const proxy = await verifyTrustedTenantProxyHost(request, env);
  if (proxy && proxy.forged) {
    return { forged: true };
  }
  const onSubdomain = Boolean(proxy && proxy.ok);
  const effectiveOrigin = onSubdomain ? proxy.publicOrigin : url.origin;
  const effectiveUrl = onSubdomain ? new URL(url.pathname + url.search, effectiveOrigin) : url;
  return {
    forged: false,
    onSubdomain,
    proxySlug: onSubdomain ? proxy.tenantSlug : '',
    effectiveOrigin,
    effectiveUrl,
    cookiePath: onSubdomain ? '/' : '/app',
    clientIpOverride: onSubdomain ? String(proxy.clientIp || '') : '',
    expectedOriginOverride: onSubdomain ? effectiveOrigin : ''
  };
}

async function verifyPlatformOwnerD1Active(request, env, ownerSession) {
  if (!ownerSession || !env || !env.DB) return null;
  if (!isValidPlatformOwnerSession(request, ownerSession)) return null;
  const ownerSid = String(ownerSession.sid || '').trim();
  if (!ownerSid) return null;
  const authRow = await env.DB.prepare('SELECT id, user_id, email, full_name, role, method, logged_in_at FROM auth_sessions WHERE id = ?1 LIMIT 1')
    .bind(ownerSid).first();
  if (!authRow || isSeatPreviewSessionRow(authRow)) return null;
  if (/\b(?:supervisor|entry|viewer|sales|custom)\b/i.test(String(authRow.role || ''))) return null;
  const uid = String(ownerSession.sub || authRow.user_id || '').trim();
  const uRow = uid
    ? await env.DB.prepare('SELECT id, email, full_name, role, status, payload_json FROM users WHERE id = ?1 LIMIT 1').bind(uid).first().catch(() => null)
    : null;
  if (!uRow) return null;
  if (String(uRow.status || 'Active').trim().toLowerCase() !== 'active') return null;
  if (uRow.payload_json) {
    try {
      const pj = JSON.parse(String(uRow.payload_json));
      if (pj && (pj.locked === true || pj.kioskLocked === true)) return null;
    } catch (_e) {}
  }
  if (!isStrictPlatformOwnerSession({ sub: uRow.id, role: uRow.role, email: uRow.email, companies: '*' })) return null;
  return {
    ownerSid,
    userId: String(uRow.id),
    email: String(uRow.email || ownerSession.email || ''),
    fullName: String(uRow.full_name || ownerSession.name || ownerSession.full_name || 'Platform Owner'),
    role: String(uRow.role || 'Full Access (Owner)')
  };
}

async function extractClientTokenFromRequest(request, env, tenantSlug, ctx = null) {
  const hdr = String(request.headers.get('X-ISABI-Client-Session') || '').trim();
  if (hdr) {
    return { token: hdr, fromHeader: true };
  }
  const cookies = parseCookieHeader(request.headers.get('Cookie') || '');
  const scopedName = clientSessionCookieName(tenantSlug);
  const rawCookie = cookies[scopedName] || cookies.isabi_client_sess || '';
  if (rawCookie) {
    const expOrigin = ctx && ctx.expectedOriginOverride ? ctx.expectedOriginOverride : '';
    if (!isSameOriginCookieMutation(request, env, expOrigin)) {
      return { token: '', fromHeader: false, csrfRejected: true };
    }
    return { token: rawCookie, fromHeader: false };
  }
  return { token: '', fromHeader: false };
}

export async function extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession, ctx = null) {
  if (!isValidClientSlug(tenantSlug)) {
    return { ok: false, status: 400, error: 'Invalid workspace identifier.' };
  }
  if (!env || !env.DB) {
    return { ok: false, status: 503, error: 'Database unavailable.' };
  }

  const cookies = parseCookieHeader(request.headers.get('Cookie') || '');
  const bridgeTok = String(cookies[ownerClientBridgeCookieName(tenantSlug)] || '').trim();
  const tokInfo = await extractClientTokenFromRequest(request, env, tenantSlug, ctx);
  if (tokInfo.csrfRejected) {
    return { ok: false, status: 403, error: 'Cross-origin cookie request rejected.' };
  }
  const canFallbackToOwner = !tokInfo.fromHeader && Boolean(ownerSession || bridgeTok);
  let clientFallbackErr = null;
  if (tokInfo.token) {
    const claims = await verifyClientEdgeSession(tokInfo.token, env);
    if (!claims) {
      if (tokInfo.fromHeader || !canFallbackToOwner) {
        return { ok: false, status: 401, error: 'Invalid or expired client session.' };
      }
      clientFallbackErr = { ok: false, status: 401, error: 'Invalid or expired client session.' };
    } else {
      if (String(claims.tenantSlug || '').toLowerCase() !== tenantSlug) {
        if (tokInfo.fromHeader || !canFallbackToOwner) {
          return { ok: false, status: 403, crossTenant: true, error: 'Cross-tenant access denied.' };
        }
        clientFallbackErr = { ok: false, status: 403, crossTenant: true, error: 'Cross-tenant access denied.' };
      } else {
        const sid = String(claims.sid || '').trim();
        const sub = String(claims.sub || '').trim();
        if (!sid || !sub) {
          if (tokInfo.fromHeader || !canFallbackToOwner) {
            return { ok: false, status: 401, error: 'Invalid client session.' };
          }
          clientFallbackErr = { ok: false, status: 401, error: 'Invalid client session.' };
        } else {
          const sessRow = await env.DB.prepare(
            'SELECT id, tenant_slug, user_id, expires_at FROM client_sessions WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1'
          ).bind(sid, tenantSlug).first();
          const expMs = sessRow ? Date.parse(String(sessRow.expires_at || '')) : NaN;
          const sessActive = Boolean(sessRow && sessRow.user_id === sub && Number.isFinite(expMs) && expMs > Date.now());
          if (!sessActive) {
            const expErr = { ok: false, status: 401, error: sessRow ? 'Client session expired.' : 'Client session expired or signed out.' };
            if (tokInfo.fromHeader || !canFallbackToOwner) {
              return expErr;
            }
            clientFallbackErr = expErr;
          } else {
            const uRow = await env.DB.prepare(
              "SELECT id, tenant_slug, full_name, email, role, allowed_entities, status FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1"
            ).bind(sub, tenantSlug).first();
            if (!uRow || String(uRow.status || 'Active').trim().toLowerCase() !== 'active') {
              const revErr = { ok: false, status: 403, error: 'Client account is inactive or revoked.' };
              if (tokInfo.fromHeader || !canFallbackToOwner) {
                return revErr;
              }
              clientFallbackErr = revErr;
            } else {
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
  }

  if (ownerSession) {
    if (ownerSession.build_ticket) {
      return { ok: false, status: 403, error: 'Build tickets cannot access client portals.' };
    }
    if (request.headers.get('X-ISABI-Impersonate-Role')) {
      return { ok: false, status: 403, error: 'Impersonated sessions cannot access client portals.' };
    }
    if (!isValidPlatformOwnerSession(request, ownerSession)) {
      return clientFallbackErr || { ok: false, status: 403, error: 'Client portal requires a tenant seat or Platform Owner session.' };
    }
    const ownerInfo = await verifyPlatformOwnerD1Active(request, env, ownerSession);
    if (!ownerInfo) {
      const ownerSid = String(ownerSession.sid || '').trim();
      return clientFallbackErr || { ok: false, status: ownerSid ? 403 : 401, error: ownerSid ? 'Impersonated sessions cannot access client portals.' : 'Authentication required.' };
    }
    return {
      ok: true,
      mode: 'platform_owner',
      tenantSlug,
      sessionId: ownerInfo.ownerSid,
      userId: ownerInfo.userId,
      email: ownerInfo.email,
      fullName: ownerInfo.fullName,
      role: 'Platform Owner',
      allowedEntities: ['*'],
      canWritePresets: true
    };
  }

  if (bridgeTok) {
    const expOrigin = ctx && ctx.expectedOriginOverride ? ctx.expectedOriginOverride : '';
    if (!isSameOriginCookieMutation(request, env, expOrigin)) {
      return { ok: false, status: 403, error: 'Cross-origin cookie request rejected.' };
    }
    const bClaims = await verifyOwnerClientBridgeSession(bridgeTok, env, tenantSlug);
    if (bClaims) {
      const bRole = String(bClaims.role || '');
      const fakeSess = {
        sid: bClaims.ownerSid,
        sub: bClaims.sub,
        email: bClaims.email,
        role: bRole === 'Platform Owner' ? 'Full Access (Owner)' : bRole,
        name: bClaims.name,
        companies: ['*']
      };
      const ownerInfo = await verifyPlatformOwnerD1Active(request, env, fakeSess);
      if (ownerInfo) {
        return {
          ok: true,
          mode: 'platform_owner',
          tenantSlug,
          sessionId: ownerInfo.ownerSid,
          userId: ownerInfo.userId,
          email: ownerInfo.email,
          fullName: ownerInfo.fullName,
          role: 'Platform Owner',
          allowedEntities: ['*'],
          canWritePresets: true
        };
      }
      return { ok: false, status: 401, error: 'Owner session expired or signed out.' };
    }
  }

  return clientFallbackErr || { ok: false, status: 401, error: 'Authentication required.' };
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
  if (allowAll) return wbMeta ? withoutProjectionFields(wbMeta) : { active: false };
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
  return sha256BytesHex(new TextEncoder().encode(String(str || '')));
}

async function sha256BytesHex(bytes) {
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (let i = 0; i < dig.length; i++) hex += dig[i].toString(16).padStart(2, '0');
  return hex;
}

async function ensureClientAuthSchema(db) {
  if (!db || _clientAuthSchemaDbs.has(db)) return;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_user_totp (
       tenant_slug TEXT NOT NULL,
       user_id TEXT NOT NULL,
       secret_enc TEXT NOT NULL DEFAULT '',
       pending_secret_enc TEXT NOT NULL DEFAULT '',
       pending_expires_at_ms INTEGER NOT NULL DEFAULT 0,
       algorithm TEXT NOT NULL DEFAULT 'SHA-1',
       digits INTEGER NOT NULL DEFAULT 6,
       period INTEGER NOT NULL DEFAULT 30,
       last_used_step INTEGER NOT NULL DEFAULT 0,
       created_at TEXT NOT NULL DEFAULT '',
       last_used_at TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (tenant_slug, user_id)
     )`
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_user_passkeys (
       id TEXT PRIMARY KEY,
       tenant_slug TEXT NOT NULL,
       user_id TEXT NOT NULL,
       credential_id TEXT NOT NULL UNIQUE,
       public_key_spki TEXT NOT NULL,
       alg INTEGER NOT NULL DEFAULT -7,
       sign_count INTEGER NOT NULL DEFAULT 0,
       transports TEXT NOT NULL DEFAULT '[]',
       aaguid TEXT NOT NULL DEFAULT '',
       device_label TEXT NOT NULL DEFAULT '',
       backup_eligible INTEGER NOT NULL DEFAULT 0,
       backup_state INTEGER NOT NULL DEFAULT 0,
       uv_verified INTEGER NOT NULL DEFAULT 1,
       created_at TEXT NOT NULL DEFAULT '',
       last_used_at TEXT NOT NULL DEFAULT ''
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_user_passkeys_seat ON client_user_passkeys (tenant_slug, user_id)'
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_auth_challenges (
       id TEXT PRIMARY KEY,
       tenant_slug TEXT NOT NULL,
       purpose TEXT NOT NULL,
       user_id TEXT NOT NULL DEFAULT '',
       caller_sid TEXT NOT NULL DEFAULT '',
       challenge_b64u TEXT NOT NULL DEFAULT '',
       rp_id TEXT NOT NULL DEFAULT '',
       origin TEXT NOT NULL DEFAULT '',
       expires_at_ms INTEGER NOT NULL DEFAULT 0,
       consumed_at TEXT NOT NULL DEFAULT '',
       created_at TEXT NOT NULL DEFAULT ''
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_auth_challenges_exp ON client_auth_challenges (expires_at_ms)'
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_aggregator_mappings (
       tenant_slug TEXT NOT NULL,
       entity_key TEXT NOT NULL DEFAULT '*',
       mapping_key TEXT NOT NULL,
       platform_name TEXT NOT NULL DEFAULT '',
       column_map_json TEXT NOT NULL DEFAULT '{}',
       updated_by TEXT NOT NULL DEFAULT '',
       updated_at TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (tenant_slug, entity_key, mapping_key)
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_agg_mappings_tenant ON client_aggregator_mappings (tenant_slug, updated_at DESC)'
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_aggregator_statements (
       id TEXT NOT NULL,
       tenant_slug TEXT NOT NULL,
       entity_key TEXT NOT NULL,
       period TEXT NOT NULL,
       platform_key TEXT NOT NULL,
       platform_name TEXT NOT NULL DEFAULT '',
       currency TEXT NOT NULL DEFAULT '',
       file_name TEXT NOT NULL DEFAULT '',
       sha256 TEXT NOT NULL DEFAULT '',
       rows_json TEXT NOT NULL DEFAULT '[]',
       summary_json TEXT NOT NULL DEFAULT '{}',
       uploaded_by TEXT NOT NULL DEFAULT '',
       uploaded_at TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (tenant_slug, id)
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_agg_stmts_scope ON client_aggregator_statements (tenant_slug, entity_key, period DESC)'
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_aggregator_claims (
       tenant_slug TEXT NOT NULL,
       statement_id TEXT NOT NULL,
       entity_key TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'open_claim',
       currency TEXT NOT NULL DEFAULT '',
       settled_amount REAL NOT NULL DEFAULT 0,
       credit_note_ref TEXT NOT NULL DEFAULT '',
       note TEXT NOT NULL DEFAULT '',
       history_json TEXT NOT NULL DEFAULT '[]',
       updated_by TEXT NOT NULL DEFAULT '',
       updated_at TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (tenant_slug, statement_id)
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_agg_claims_scope ON client_aggregator_claims (tenant_slug, entity_key, status)'
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_advisory_notes (
       tenant_slug TEXT NOT NULL,
       id TEXT NOT NULL,
       kind TEXT NOT NULL DEFAULT 'letter',
       entity_key TEXT NOT NULL DEFAULT '*',
       period TEXT NOT NULL DEFAULT '',
       target_key TEXT NOT NULL DEFAULT '',
       title TEXT NOT NULL DEFAULT '',
       body TEXT NOT NULL DEFAULT '',
       lang TEXT NOT NULL DEFAULT 'en',
       pub_title TEXT NOT NULL DEFAULT '',
       pub_body TEXT NOT NULL DEFAULT '',
       pub_lang TEXT NOT NULL DEFAULT '',
       published_at TEXT NOT NULL DEFAULT '',
       author_role TEXT NOT NULL DEFAULT 'adviser',
       created_by TEXT NOT NULL DEFAULT '',
       created_at TEXT NOT NULL DEFAULT '',
       updated_by TEXT NOT NULL DEFAULT '',
       updated_at TEXT NOT NULL DEFAULT '',
       rev TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (tenant_slug, id)
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_adv_notes_scope ON client_advisory_notes (tenant_slug, entity_key, kind, period DESC)'
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_actions (
       tenant_slug TEXT NOT NULL,
       id TEXT NOT NULL,
       entity_key TEXT NOT NULL,
       origin TEXT NOT NULL DEFAULT 'adviser',
       title TEXT NOT NULL DEFAULT '',
       track TEXT NOT NULL DEFAULT '',
       owner_role TEXT NOT NULL DEFAULT '',
       due_date TEXT NOT NULL DEFAULT '',
       status TEXT NOT NULL DEFAULT 'not_started',
       finding_code TEXT NOT NULL DEFAULT '',
       metric_json TEXT NOT NULL DEFAULT '{}',
       archived INTEGER NOT NULL DEFAULT 0,
       edited INTEGER NOT NULL DEFAULT 0,
       created_by TEXT NOT NULL DEFAULT '',
       created_at TEXT NOT NULL DEFAULT '',
       updated_by TEXT NOT NULL DEFAULT '',
       updated_at TEXT NOT NULL DEFAULT '',
       rev TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (tenant_slug, id)
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_actions_scope ON client_actions (tenant_slug, entity_key, status)'
  ).run();
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS client_action_events (
       tenant_slug TEXT NOT NULL,
       id TEXT NOT NULL,
       action_id TEXT NOT NULL,
       entity_key TEXT NOT NULL,
       kind TEXT NOT NULL DEFAULT '',
       from_status TEXT NOT NULL DEFAULT '',
       to_status TEXT NOT NULL DEFAULT '',
       note TEXT NOT NULL DEFAULT '',
       changes_json TEXT NOT NULL DEFAULT '[]',
       actor TEXT NOT NULL DEFAULT '',
       actor_name TEXT NOT NULL DEFAULT '',
       actor_role TEXT NOT NULL DEFAULT '',
       at TEXT NOT NULL DEFAULT '',
       PRIMARY KEY (tenant_slug, id)
     )`
  ).run();
  await db.prepare(
    'CREATE INDEX IF NOT EXISTS idx_client_action_events_action ON client_action_events (tenant_slug, action_id, at DESC)'
  ).run();
  _clientAuthSchemaDbs.add(db);
}

async function deriveClientTotpAesKey(env, usages) {
  const master = resolveEdgeJwtSecret(env);
  if (!master) {
    throw new Error('ISABI_JWT_SECRET is not configured');
  }
  const keyMat = await crypto.subtle.digest('SHA-256', _UTF8_ENC.encode(`isabi-client-totp-enc-v1:${master}`));
  return crypto.subtle.importKey('raw', keyMat, { name: 'AES-GCM' }, false, usages);
}

async function encryptClientTotpSecret(env, tenantSlug, userId, secretB32) {
  const key = await deriveClientTotpAesKey(env, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = _UTF8_ENC.encode(`isabi-client-totp-seat-v1:${String(tenantSlug || '')}:${String(userId || '')}`);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    _UTF8_ENC.encode(String(secretB32 || ''))
  );
  return `ct1.${u8ToB64Url(iv)}.${u8ToB64Url(new Uint8Array(ctBuf))}`;
}

async function decryptClientTotpSecret(env, tenantSlug, userId, secretEnc) {
  const parts = String(secretEnc || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'ct1') return '';
  const iv = b64UrlToU8(parts[1]);
  const ct = b64UrlToU8(parts[2]);
  if (!iv || iv.length !== 12 || !ct || ct.length < 16) return '';
  try {
    const key = await deriveClientTotpAesKey(env, ['decrypt']);
    const aad = _UTF8_ENC.encode(`isabi-client-totp-seat-v1:${String(tenantSlug || '')}:${String(userId || '')}`);
    const ptBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      key,
      ct
    );
    const dec = _UTF8_DEC.decode(new Uint8Array(ptBuf));
    return decodeBase32(dec) ? dec : '';
  } catch (_) {
    return '';
  }
}

async function writeClientStepUpReceipt(db, tenantSlug, sid, userId, method = 'Step-Up') {
  if (!db || !tenantSlug || !sid || !userId) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const docKey = `client_stepup_ok:${tenantSlug}:${sid}`;
  const payload = JSON.stringify({
    tenantSlug: String(tenantSlug),
    userId: String(userId),
    verifiedAtMs: nowMs,
    method: String(method || 'Step-Up').slice(0, 60)
  });
  await db.prepare(
    'INSERT OR REPLACE INTO edge_kv_store (doc_key, updated_at, payload_json) VALUES (?1, ?2, ?3)'
  ).bind(docKey, nowIso, payload).run();
}

async function hasFreshClientStepUpReceipt(db, tenantSlug, sid, expectedUserId, nowMs = Date.now()) {
  if (!db || !tenantSlug || !sid || !expectedUserId) return false;
  try {
    const docKey = `client_stepup_ok:${tenantSlug}:${sid}`;
    const row = await db.prepare('SELECT payload_json FROM edge_kv_store WHERE doc_key = ?1 LIMIT 1').bind(docKey).first();
    if (!row || !row.payload_json) return false;
    const p = JSON.parse(String(row.payload_json));
    if (!p || String(p.tenantSlug || '') !== String(tenantSlug) || String(p.userId || '') !== String(expectedUserId)) {
      return false;
    }
    const at = Number(p.verifiedAtMs || 0);
    return Number.isFinite(at) && at > 0 && (nowMs - at) <= CLIENT_STEPUP_TTL_MS && (nowMs - at) >= -5000;
  } catch (_) {
    return false;
  }
}

async function clearClientStepUpReceipt(db, tenantSlug, sid) {
  if (!db || !tenantSlug || !sid) return;
  await db.prepare('DELETE FROM edge_kv_store WHERE doc_key = ?1')
    .bind(`client_stepup_ok:${tenantSlug}:${sid}`).run().catch(() => {});
}

async function createClientAuthChallenge(db, { tenantSlug, purpose, userId = '', callerSid = '', rpId = '', origin = '', ttlMs = CLIENT_PASSKEY_CHAL_TTL_MS }) {
  await ensureClientAuthSchema(db);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const id = `cc_${nowMs}_${u8ToB64Url(crypto.getRandomValues(new Uint8Array(12)))}`;
  const challengeB64u = u8ToB64Url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAtMs = nowMs + ttlMs;
  await db.prepare('DELETE FROM client_auth_challenges WHERE expires_at_ms < ?1').bind(nowMs - 60000).run().catch(() => {});
  await db.prepare(
    `INSERT INTO client_auth_challenges (
       id, tenant_slug, purpose, user_id, caller_sid, challenge_b64u, rp_id, origin, expires_at_ms, consumed_at, created_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '', ?10)`
  ).bind(
    id,
    String(tenantSlug),
    String(purpose),
    String(userId || ''),
    String(callerSid || ''),
    challengeB64u,
    String(rpId || ''),
    String(origin || ''),
    expiresAtMs,
    nowIso
  ).run();
  return { challengeId: id, challenge: challengeB64u, expiresAtMs };
}

async function consumeClientAuthChallengeAtomic(db, { challengeId, tenantSlug, purpose, rpId = '', origin = '', callerSid = '' }) {
  await ensureClientAuthSchema(db);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const res = await db.prepare(
    `UPDATE client_auth_challenges
     SET consumed_at = ?1
     WHERE id = ?2 AND tenant_slug = ?3 AND purpose = ?4
       AND (?5 = '' OR rp_id = ?5)
       AND (?6 = '' OR origin = ?6)
       AND (?7 = '' OR caller_sid = ?7)
       AND consumed_at = '' AND expires_at_ms >= ?8`
  ).bind(
    nowIso,
    String(challengeId || ''),
    String(tenantSlug || ''),
    String(purpose || ''),
    String(rpId || ''),
    String(origin || ''),
    String(callerSid || ''),
    nowMs
  ).run();
  if (!res || !res.meta || res.meta.changes !== 1) return null;
  return db.prepare('SELECT * FROM client_auth_challenges WHERE id = ?1 LIMIT 1').bind(String(challengeId || '')).first();
}

async function mintClientSeatSession(env, tenantSlug, uRow, device, ipHash, url, cookiePath = '/app') {
  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + CLIENT_SESSION_TTL_SEC * 1000).toISOString();
  const sidBytes = new Uint8Array(16);
  crypto.getRandomValues(sidBytes);
  const sid = 'cs_' + Array.from(sidBytes).map(b => b.toString(16).padStart(2, '0')).join('');
  const roleStr = String(uRow.role || 'Viewer').trim();
  const allowedEntities = parseAllowedEntities(uRow.allowed_entities);
  const email = String(uRow.email || '').trim().toLowerCase();

  await env.DB.prepare(
    `INSERT INTO client_sessions (id, tenant_slug, user_id, email, full_name, role, allowed_entities, device, logged_in_at, expires_at, ip_hash)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`
  ).bind(
    sid,
    tenantSlug,
    String(uRow.id),
    email,
    String(uRow.full_name || ''),
    roleStr,
    String(uRow.allowed_entities == null ? '' : uRow.allowed_entities),
    String(device || 'Web Browser').slice(0, 80),
    nowIso,
    expIso,
    String(ipHash || '')
  ).run();

  const jwt = await signClientEdgeSession({
    sid,
    sub: String(uRow.id),
    tenantSlug,
    email,
    role: roleStr
  }, env, CLIENT_SESSION_TTL_SEC);

  const accessObj = {
    ok: true,
    mode: 'client_seat',
    tenantSlug,
    userId: String(uRow.id),
    email,
    fullName: String(uRow.full_name || ''),
    role: roleStr,
    allowedEntities,
    canWritePresets: canRoleWritePresets(roleStr)
  };
  const isSecure = url.protocol === 'https:';
  const payload = {
    ok: true,
    tenantSlug,
    access: publicAccessInfo(accessObj)
  };
  const baseRes = jsonResponse(payload, 200);
  const hdrs = new Headers(baseRes.headers);
  hdrs.append('Set-Cookie', buildClientSessionCookie(jwt, CLIENT_SESSION_TTL_SEC, isSecure, tenantSlug, cookiePath));
  hdrs.append('Set-Cookie', clearOwnerClientBridgeCookie(isSecure, tenantSlug, cookiePath));
  return new Response(JSON.stringify(payload), { status: 200, headers: hdrs });
}

async function mintClientHandoffTicket(db, { tenantSlug, userId, ipHash }) {
  await ensureClientAuthSchema(db);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const rand = crypto.getRandomValues(new Uint8Array(24));
  const rawTicket = `clh1_${u8ToB64Url(rand)}`;
  const ticketHash = await sha256Hex('isabi-clh1:' + rawTicket);
  const id = `ch_${nowMs}_${u8ToB64Url(crypto.getRandomValues(new Uint8Array(8)))}`;
  await db.prepare('DELETE FROM client_auth_challenges WHERE expires_at_ms < ?1').bind(nowMs - 60000).run().catch(() => {});
  await db.prepare(
    `INSERT INTO client_auth_challenges (
       id, tenant_slug, purpose, user_id, caller_sid, challenge_b64u, rp_id, origin, expires_at_ms, consumed_at, created_at
     ) VALUES (?1, ?2, 'subdomain_handoff', ?3, '', ?4, ?5, '', ?6, '', ?7)`
  ).bind(id, tenantSlug, String(userId || ''), ticketHash, String(ipHash || ''), nowMs + CLIENT_HANDOFF_TTL_MS, nowIso).run();
  return rawTicket;
}

async function handleClientLogin(request, env, tenantSlug, url, body, parseError, ctx = null) {
  if (!isValidClientSlug(tenantSlug)) {
    return jsonResponse({ ok: false, error: 'Invalid workspace identifier.' }, 400);
  }
  if (parseError) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (!env || !env.DB) {
    return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  }
  await ensureClientAuthSchema(env.DB);
  const email = String((body && body.email) || '').trim().toLowerCase();
  const pin = String((body && body.pin) || '').trim();
  const device = String((body && body.device) || 'Web Browser').slice(0, 80);
  if (!email || !pin) {
    return jsonResponse({ ok: false, error: 'Email and Access PIN are required.' }, 400);
  }

  const ipHash = await hashClientIp(request, ctx && ctx.clientIpOverride ? ctx.clientIpOverride : '');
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
    await verifySeatPin(pin, DUMMY_PBKDF2_HASH);
    return jsonResponse({ ok: false, error: 'Invalid email or Access PIN.' }, 401);
  }
  const pinRes = await verifySeatPin(pin, uRow.pin_code || '');
  if (!pinRes.ok) {
    return jsonResponse({ ok: false, error: 'Invalid email or Access PIN.' }, 401);
  }

  const nowIso = new Date().toISOString();
  if (pinRes.needsUpgrade) {
    const newHash = await hashSeatPin(pin);
    await env.DB.prepare('UPDATE client_users SET pin_code = ?1, updated_at = ?2 WHERE id = ?3 AND tenant_slug = ?4')
      .bind(newHash, nowIso, uRow.id, tenantSlug).run();
  }

  const totpRow = await env.DB.prepare(
    'SELECT secret_enc FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2 LIMIT 1'
  ).bind(tenantSlug, String(uRow.id)).first();
  if (totpRow && String(totpRow.secret_enc || '').trim()) {
    const chal = await createClientAuthChallenge(env.DB, {
      tenantSlug,
      purpose: 'totp_login',
      userId: String(uRow.id),
      ttlMs: CLIENT_TOTP_LOGIN_TTL_MS
    });
    return jsonResponse({
      ok: true,
      totpRequired: true,
      tenantSlug,
      challengeId: chal.challengeId,
      challengeToken: chal.challenge
    });
  }

  await env.DB.prepare('UPDATE client_users SET last_login_at = ?1 WHERE id = ?2 AND tenant_slug = ?3')
    .bind(nowIso, uRow.id, tenantSlug).run();
  return mintClientSeatSession(env, tenantSlug, uRow, device, ipHash, ctx ? ctx.effectiveUrl : url, ctx ? ctx.cookiePath : '/app');
}

async function handleClientTotpVerifyLogin(request, env, tenantSlug, url, body, parseError, ctx = null) {
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (!env || !env.DB) {
    return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  }
  await ensureClientAuthSchema(env.DB);
  const ipHash = await hashClientIp(request, ctx && ctx.clientIpOverride ? ctx.clientIpOverride : '');
  const rlIp = await checkD1RateLimit(env, `client-totp-ip:${tenantSlug}:${ipHash}`, 12, 300, { failClosed: true });
  if (!rlIp.allowed) {
    return jsonResponse({ ok: false, rate_limited: true, error: 'Too many verification attempts. Please wait 5 minutes.' }, 429, { 'Retry-After': '300' });
  }

  const challengeId = String(body.challengeId || '').trim();
  const challengeToken = String(body.challengeToken || '').trim();
  const code = String(body.code || '').replace(/\s+/g, '');
  const device = String(body.device || 'Web Browser').slice(0, 80);
  if (!challengeId || !challengeToken || !/^\d{6}$/.test(code)) {
    return jsonResponse({ ok: false, error: 'Valid verification challenge and 6-digit code are required.' }, 400);
  }

  const nowMs = Date.now();
  const chalRow = await env.DB.prepare(
    `SELECT * FROM client_auth_challenges
     WHERE id = ?1 AND tenant_slug = ?2 AND purpose = 'totp_login' AND consumed_at = '' AND expires_at_ms >= ?3
     LIMIT 1`
  ).bind(challengeId, tenantSlug, nowMs).first();
  if (!chalRow || !(await constantTimeEqual(challengeToken, String(chalRow.challenge_b64u || '')))) {
    return jsonResponse({ ok: false, error: 'Authenticator challenge expired or invalid.' }, 401);
  }

  const userId = String(chalRow.user_id || '').trim();
  const rlSeat = await checkD1RateLimit(env, `client-totp-seat:${tenantSlug}:${userId}`, 5, 900, { failClosed: true });
  if (!rlSeat.allowed) {
    await env.DB.prepare('UPDATE client_auth_challenges SET consumed_at = ?1 WHERE id = ?2')
      .bind(new Date(nowMs).toISOString(), challengeId).run().catch(() => {});
    return jsonResponse({ ok: false, rate_limited: true, error: 'Too many invalid Authenticator codes. Sign-in locked for 15 minutes.' }, 429, { 'Retry-After': '900' });
  }

  const uRow = await env.DB.prepare(
    'SELECT * FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1'
  ).bind(userId, tenantSlug).first();
  if (!uRow || String(uRow.status || 'Active').trim().toLowerCase() !== 'active') {
    return jsonResponse({ ok: false, error: 'Client account is inactive or revoked.' }, 403);
  }
  const totpRow = await env.DB.prepare(
    'SELECT * FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2 LIMIT 1'
  ).bind(tenantSlug, userId).first();
  const secretB32 = totpRow && totpRow.secret_enc ? await decryptClientTotpSecret(env, tenantSlug, userId, totpRow.secret_enc) : '';
  if (!secretB32) {
    return jsonResponse({ ok: false, error: 'Authenticator is not configured for this seat.' }, 401);
  }

  const ver = await verifyTotpWindow(secretB32, code, {
    algorithm: totpRow.algorithm || 'SHA-1',
    digits: Number(totpRow.digits || 6),
    period: Number(totpRow.period || 30),
    lastUsedStep: Number(totpRow.last_used_step || 0),
    nowMs
  });
  if (!ver.ok) {
    return jsonResponse({
      ok: false,
      error: ver.replayed ? 'This 6-digit code was already used. Wait for the next code.' : 'Invalid 6-digit Authenticator code.'
    }, 401);
  }

  const nowIso = new Date(nowMs).toISOString();
  const burnRes = await env.DB.prepare(
    'UPDATE client_user_totp SET last_used_step = ?1, last_used_at = ?2 WHERE tenant_slug = ?3 AND user_id = ?4 AND last_used_step < ?1'
  ).bind(ver.matchedStep, nowIso, tenantSlug, userId).run();
  if (!burnRes || !burnRes.meta || burnRes.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: 'This 6-digit code was already used. Wait for the next code.' }, 401);
  }
  const chalRes = await env.DB.prepare(
    "UPDATE client_auth_challenges SET consumed_at = ?1 WHERE id = ?2 AND consumed_at = ''"
  ).bind(nowIso, challengeId).run();
  if (!chalRes || !chalRes.meta || chalRes.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: 'Authenticator challenge already consumed.' }, 401);
  }

  await env.DB.prepare('UPDATE client_users SET last_login_at = ?1 WHERE id = ?2 AND tenant_slug = ?3')
    .bind(nowIso, userId, tenantSlug).run();
  return mintClientSeatSession(env, tenantSlug, uRow, device, ipHash, ctx ? ctx.effectiveUrl : url, ctx ? ctx.cookiePath : '/app');
}

async function handleClientHandoffRedeem(request, env, tenantSlug, url, body, parseError, ctx = null) {
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  const expOrigin = ctx && ctx.expectedOriginOverride ? ctx.expectedOriginOverride : '';
  if (!isSameOriginCookieMutation(request, env, expOrigin)) {
    return jsonResponse({ ok: false, error: 'Cross-origin handoff request rejected.' }, 403);
  }
  await ensureClientAuthSchema(env.DB);
  const ipHash = await hashClientIp(request, ctx && ctx.clientIpOverride ? ctx.clientIpOverride : '');
  const rl = await checkD1RateLimit(env, `client-handoff:${tenantSlug}:${ipHash}`, 20, 300, { failClosed: true });
  if (!rl.allowed) return jsonResponse({ ok: false, rate_limited: true, error: 'Too many sign-in handoff attempts. Please wait.' }, 429);

  const rawTicket = String(body.ticket || '').trim();
  if (!/^clh1_[A-Za-z0-9_-]{32,64}$/.test(rawTicket)) {
    return jsonResponse({ ok: false, error: 'Invalid or expired sign-in ticket.' }, 401);
  }
  const ticketHash = await sha256Hex('isabi-clh1:' + rawTicket);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const updRes = await env.DB.prepare(
    `UPDATE client_auth_challenges
     SET consumed_at = ?1
     WHERE tenant_slug = ?2 AND purpose = 'subdomain_handoff' AND challenge_b64u = ?3 AND consumed_at = '' AND expires_at_ms >= ?4`
  ).bind(nowIso, tenantSlug, ticketHash, nowMs).run();
  if (!updRes || !updRes.meta || updRes.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: 'Sign-in ticket expired or already used.' }, 401);
  }
  const chalRow = await env.DB.prepare(
    "SELECT user_id FROM client_auth_challenges WHERE tenant_slug = ?1 AND purpose = 'subdomain_handoff' AND challenge_b64u = ?2 LIMIT 1"
  ).bind(tenantSlug, ticketHash).first();
  const uid = String((chalRow && chalRow.user_id) || '').trim();
  const uRow = uid
    ? await env.DB.prepare('SELECT * FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1').bind(uid, tenantSlug).first()
    : null;
  if (!uRow || String(uRow.status || 'Active').trim().toLowerCase() !== 'active') {
    return jsonResponse({ ok: false, error: 'Client account is inactive or revoked.' }, 403);
  }
  await env.DB.prepare('UPDATE client_users SET last_login_at = ?1 WHERE id = ?2 AND tenant_slug = ?3')
    .bind(nowIso, uid, tenantSlug).run();
  const device = String(body.device || 'Web Browser').slice(0, 80);
  return mintClientSeatSession(env, tenantSlug, uRow, device, ipHash, ctx ? ctx.effectiveUrl : url, ctx ? ctx.cookiePath : '/app');
}

async function handleClientOwnerLaunchRedeem(request, env, tenantSlug, url, body, parseError, ctx = null) {
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (!env || !env.DB) return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  const expOrigin = ctx && ctx.expectedOriginOverride ? ctx.expectedOriginOverride : '';
  if (!isSameOriginCookieMutation(request, env, expOrigin)) {
    return jsonResponse({ ok: false, error: 'Cross-origin owner launch request rejected.' }, 403);
  }
  await ensureClientAuthSchema(env.DB);
  const ipHash = await hashClientIp(request, ctx && ctx.clientIpOverride ? ctx.clientIpOverride : '');
  const rl = await checkD1RateLimit(env, `client-olaunch:${tenantSlug}:${ipHash}`, 20, 300, { failClosed: true });
  if (!rl.allowed) return jsonResponse({ ok: false, rate_limited: true, error: 'Too many launch attempts. Please wait.' }, 429);

  const rawTicket = String(body.ticket || '').trim();
  if (!/^cplt1_[A-Za-z0-9_-]{32,64}$/.test(rawTicket)) {
    return jsonResponse({ ok: false, error: 'Invalid or expired owner launch ticket.' }, 401);
  }
  const ticketHash = await sha256Hex('isabi-cplt1:' + rawTicket);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const updRes = await env.DB.prepare(
    `UPDATE client_auth_challenges
     SET consumed_at = ?1
     WHERE tenant_slug = ?2 AND purpose = 'owner_launch' AND challenge_b64u = ?3 AND consumed_at = '' AND expires_at_ms >= ?4`
  ).bind(nowIso, tenantSlug, ticketHash, nowMs).run();
  if (!updRes || !updRes.meta || updRes.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: 'Owner launch ticket expired or already used.' }, 401);
  }
  const chalRow = await env.DB.prepare(
    "SELECT user_id, caller_sid FROM client_auth_challenges WHERE tenant_slug = ?1 AND purpose = 'owner_launch' AND challenge_b64u = ?2 LIMIT 1"
  ).bind(tenantSlug, ticketHash).first();
  const ownerSid = String((chalRow && chalRow.caller_sid) || '').trim();
  const ownerUid = String((chalRow && chalRow.user_id) || '').trim();
  const fakeOwnerSession = { sid: ownerSid, sub: ownerUid, role: 'Full Access (Owner)' };
  const ownerInfo = await verifyPlatformOwnerD1Active(request, env, fakeOwnerSession);
  if (!ownerInfo) {
    return jsonResponse({ ok: false, error: 'Owner session is inactive or revoked.' }, 403);
  }

  const effUrl = ctx ? ctx.effectiveUrl : url;
  const cookiePath = ctx ? ctx.cookiePath : '/app';
  const isSecure = effUrl.protocol === 'https:';
  const bridgeTok = await signOwnerClientBridgeSession({
    ownerSid: ownerInfo.ownerSid,
    sub: ownerInfo.userId,
    email: ownerInfo.email,
    name: ownerInfo.fullName,
    role: ownerInfo.role || 'Full Access (Owner)',
    tenantSlug
  }, env, 60 * 60 * 12);

  const accessObj = {
    ok: true,
    mode: 'platform_owner',
    tenantSlug,
    userId: ownerInfo.userId,
    email: ownerInfo.email,
    fullName: ownerInfo.fullName,
    role: 'Platform Owner',
    allowedEntities: ['*'],
    canWritePresets: true
  };
  const payload = {
    ok: true,
    authenticated: true,
    tenantSlug,
    access: publicAccessInfo(accessObj)
  };
  const baseRes = jsonResponse(payload, 200);
  const hdrs = new Headers(baseRes.headers);
  hdrs.append('Set-Cookie', buildOwnerClientBridgeCookie(bridgeTok, 60 * 60 * 12, isSecure, tenantSlug, cookiePath));
  hdrs.append('Set-Cookie', clearClientSessionCookie(isSecure, tenantSlug, cookiePath));
  return new Response(JSON.stringify(payload), { status: 200, headers: hdrs });
}

async function handleClientLogout(request, env, tenantSlug, url, ctx = null) {
  if (!isValidClientSlug(tenantSlug)) {
    return jsonResponse({ ok: false, error: 'Invalid workspace identifier.' }, 400);
  }
  const tokInfo = await extractClientTokenFromRequest(request, env, tenantSlug, ctx);
  if (tokInfo.csrfRejected) {
    return jsonResponse({ ok: false, error: 'Cross-origin cookie request rejected.' }, 403);
  }
  if (tokInfo.token && env && env.DB) {
    const claims = await verifyClientEdgeSession(tokInfo.token, env);
    if (claims && claims.sid && String(claims.tenantSlug || '').toLowerCase() === tenantSlug) {
      await env.DB.prepare('DELETE FROM client_sessions WHERE id = ?1 AND tenant_slug = ?2')
        .bind(String(claims.sid), tenantSlug).run().catch(() => {});
      await clearClientStepUpReceipt(env.DB, tenantSlug, String(claims.sid));
    }
  }
  const effUrl = ctx ? ctx.effectiveUrl : url;
  const cookiePath = ctx ? ctx.cookiePath : '/app';
  const isSecure = effUrl.protocol === 'https:';
  const baseRes = jsonResponse({ ok: true }, 200);
  const hdrs = new Headers(baseRes.headers);
  hdrs.append('Set-Cookie', clearClientSessionCookie(isSecure, tenantSlug, cookiePath));
  hdrs.append('Set-Cookie', clearOwnerClientBridgeCookie(isSecure, tenantSlug, cookiePath));
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: hdrs });
}

// Baseline-only reference tables (audited statements, feasibility studies, store groups, operating
// statistics, source coverage, diagnostic thresholds, the roadmap action plan). A workbook upload never supplies them.
const BASELINE_REFERENCE_KEYS = [
  'feasibilityAds',
  'storeGroups',
  'auditedStatements',
  'operatingStats',
  'diagnosticConfig',
  'sourceCoverage',
  'interimReviews',
  'actionPlan',
];

async function loadTenantBaselineSeed(env, tenantSlug) {
  let tenantRow = null;
  if (env && env.DB) {
    tenantRow = await env.DB.prepare('SELECT tenant_slug, r2_key, sha256, updated_at FROM client_tenants WHERE tenant_slug = ?1 LIMIT 1')
      .bind(tenantSlug).first().catch(() => null);
  }
  let rawText = null;
  let registeredSeed = false;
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
          if (rawText) {
            registeredSeed = k === tenantRow?.r2_key;
            break;
          }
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
  const registeredSha = String(tenantRow?.sha256 || '');
  const sha = (env?.OPERATING_ROOTS || !registeredSha) ? await sha256Hex(rawText) : registeredSha;
  return { doc: parsed, sha, operatingEligible: registeredSeed && sha === registeredSha };
}

async function loadTenantSnapshotRaw(env, tenantSlug) {
  const base = await loadTenantBaselineSeed(env, tenantSlug);
  if (!base) return null;

  let wbRow = null;
  let operatingEligible = base.operatingEligible;
  if (env && env.DB) {
    wbRow = await env.DB.prepare(
      'SELECT file_name, r2_snapshot_key, r2_xlsx_key, snapshot_json, sha256, row_counts_json, as_of, uploaded_by, uploaded_at FROM client_workbooks WHERE tenant_slug = ?1 LIMIT 1'
    ).bind(tenantSlug).first().catch(() => { operatingEligible = false; return null; });
  }
  if (wbRow) {
    operatingEligible = false;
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
          if (!Array.isArray(wbDoc.aggregatorContracts) && Array.isArray(base.doc.aggregatorContracts)) {
            wbDoc.aggregatorContracts = base.doc.aggregatorContracts;
          }
          const wbSha = wbRow.sha256 ? String(wbRow.sha256) : await sha256Hex(wbText);
          // Reference tables are never part of a workbook upload: they always come from the baseline seed,
          // so an overlay saved before a baseline refresh still serves the current reference data.
          let refChanged = false;
          for (const refKey of BASELINE_REFERENCE_KEYS) {
            if (Array.isArray(base.doc[refKey])) {
              wbDoc[refKey] = base.doc[refKey];
              refChanged = true;
            }
          }
          return {
            doc: wbDoc,
            sha: refChanged ? await sha256Hex(`${wbSha}|${base.sha}`) : wbSha,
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
    operatingEligible,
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

async function listTenantAggregatorMappings(env, tenantSlug, allowedEntities = []) {
  if (!env || !env.DB) return [];
  await ensureClientAuthSchema(env.DB);
  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  const res = await env.DB.prepare(
    'SELECT entity_key, mapping_key, platform_name, column_map_json, updated_by, updated_at FROM client_aggregator_mappings WHERE tenant_slug = ?1 ORDER BY updated_at DESC LIMIT 60'
  ).bind(tenantSlug).all().catch(() => ({ results: [] }));
  return (res.results || [])
    .filter(r => {
      const ek = String(r.entity_key || '*').trim();
      return allowAll || ek === '*' || allowedSet.has(ek);
    })
    .map(r => {
      const ek = String(r.entity_key || '*').trim();
      let columnMap = {};
      try { columnMap = JSON.parse(String(r.column_map_json || '{}')); } catch (_) { columnMap = {}; }
      return {
        entityKey: ek,
        mappingKey: String(r.mapping_key || ''),
        platformName: String(r.platform_name || ''),
        columnMap: (columnMap && typeof columnMap === 'object' && !Array.isArray(columnMap)) ? columnMap : {},
        updatedBy: (!allowAll && ek === '*') ? '' : String(r.updated_by || ''),
        updatedAt: String(r.updated_at || '')
      };
    });
}

async function listTenantAggregatorStatements(env, tenantSlug, allowedEntities = []) {
  if (!env || !env.DB) return [];
  await ensureClientAuthSchema(env.DB);
  const allowAll = Array.isArray(allowedEntities) && allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(allowedEntities) ? allowedEntities : []);
  const res = await env.DB.prepare(
    'SELECT id, entity_key, period, platform_key, platform_name, currency, file_name, sha256, rows_json, summary_json, uploaded_by, uploaded_at FROM client_aggregator_statements WHERE tenant_slug = ?1 ORDER BY period DESC, platform_name ASC LIMIT 240'
  ).bind(tenantSlug).all().catch(() => ({ results: [] }));
  const claimRes = await env.DB.prepare(
    'SELECT statement_id, entity_key, status, currency, settled_amount, credit_note_ref, note, history_json, updated_by, updated_at FROM client_aggregator_claims WHERE tenant_slug = ?1 LIMIT 500'
  ).bind(tenantSlug).all().catch(() => ({ results: [] }));
  const claimById = new Map((claimRes.results || []).map(c => [String(c.statement_id || ''), c]));
  return (res.results || [])
    .filter(r => allowAll || allowedSet.has(String(r.entity_key || '').trim()))
    .map(r => {
      let rows = [];
      let summary = {};
      try { rows = JSON.parse(String(r.rows_json || '[]')); } catch (_) { rows = []; }
      try { summary = JSON.parse(String(r.summary_json || '{}')); } catch (_) { summary = {}; }
      const id = String(r.id || '');
      return {
        id,
        entity_key: String(r.entity_key || ''),
        period: String(r.period || ''),
        platform_key: String(r.platform_key || ''),
        platform_name: String(r.platform_name || ''),
        currency: String(r.currency || ''),
        fileName: String(r.file_name || ''),
        sha256: String(r.sha256 || ''),
        rows: Array.isArray(rows) ? rows : [],
        summary: (summary && typeof summary === 'object' && !Array.isArray(summary)) ? summary : {},
        uploadedBy: String(r.uploaded_by || ''),
        uploadedAt: String(r.uploaded_at || ''),
        claim: publicAggregatorClaim(claimById.get(id) || null)
      };
    });
}

// Stored claim row in the JSON shape shared with server.py (null when the batch is still an Open Claim by default).
function publicAggregatorClaim(c) {
  if (!c) return null;
  let history = [];
  try { history = JSON.parse(String(c.history_json || '[]')); } catch (_) { history = []; }
  const settled = Number(c.settled_amount || 0);
  return {
    statementId: String(c.statement_id || ''),
    entityKey: String(c.entity_key || ''),
    status: String(c.status || 'open_claim'),
    currency: String(c.currency || ''),
    settledAmount: Number.isFinite(settled) ? settled : 0,
    creditNoteRef: String(c.credit_note_ref || ''),
    note: String(c.note || ''),
    history: Array.isArray(history) ? history : [],
    updatedBy: String(c.updated_by || ''),
    updatedAt: String(c.updated_at || '')
  };
}

async function handleClientAggregatorClaim(request, env, tenantSlug, access, body, parseError, doc) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  }
  const hasAnyScope = Array.isArray(access.allowedEntities) && access.allowedEntities.length > 0;
  const allowAll = Array.isArray(access.allowedEntities) && access.allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(access.allowedEntities) ? access.allowedEntities : []);
  if (!access.canWritePresets || !hasAnyScope) {
    return jsonResponse({ ok: false, error: 'Read-only client seat cannot change aggregator claims.' }, 403);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  const statementId = String(body.statementId || '').trim().slice(0, 200);
  if (!statementId) {
    return jsonResponse({ ok: false, code: 'statement_required', error: 'Statement id is required.' }, 400);
  }
  const target = await env.DB.prepare(
    'SELECT id, entity_key, currency, rows_json, summary_json, sha256 FROM client_aggregator_statements WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1'
  ).bind(statementId, tenantSlug).first();
  if (!target) {
    return jsonResponse({ ok: false, error: 'Aggregator statement not found.' }, 404);
  }
  const targetEntity = String(target.entity_key || '').trim();
  if (!allowAll && (!targetEntity || !allowedSet.has(targetEntity))) {
    return jsonResponse({ ok: false, error: 'Statement belongs to a restricted entity.' }, 403);
  }
  const currency = String(target.currency || '');
  const currMeta = (doc && doc.currencyMeta && typeof doc.currencyMeta === 'object') ? doc.currencyMeta : {};
  const cm = currMeta[currency] || {};
  const decimals = (cm.decimals !== undefined && cm.decimals !== null && Number.isInteger(Number(cm.decimals))) ? Number(cm.decimals) : 2;
  let rows = [];
  let summary = {};
  try { rows = JSON.parse(String(target.rows_json || '[]')); } catch (_) { rows = []; }
  try { summary = JSON.parse(String(target.summary_json || '{}')); } catch (_) { summary = {}; }
  const claimAmount = aggregatorStatementClaimAmount(summary, rows, decimals);
  const valid = validateAggregatorClaimUpdate(body, { claimAmount, decimals });
  if (!valid.ok) {
    return jsonResponse({ ok: false, code: valid.code, error: valid.error }, valid.status || 422);
  }
  const v = valid.value;
  const prev = await env.DB.prepare(
    'SELECT status, history_json, updated_at FROM client_aggregator_claims WHERE tenant_slug = ?1 AND statement_id = ?2 LIMIT 1'
  ).bind(tenantSlug, statementId).first().catch(() => null);
  const prevUpdatedAt = prev ? String(prev.updated_at || '') : '';
  const claimConflict = async () => {
    const [statements, mappings] = await Promise.all([
      listTenantAggregatorStatements(env, tenantSlug, access.allowedEntities),
      listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities)
    ]);
    return jsonResponse({
      ok: false,
      code: 'claim_conflict',
      error: 'This claim changed since it was opened. Review the latest status and try again.',
      statements,
      mappings
    }, 409);
  };
  // Optimistic concurrency: a caller that read the claim sends the updatedAt it saw ('' when no row existed yet)
  if (Object.prototype.hasOwnProperty.call(body, 'expectedUpdatedAt')
    && String(body.expectedUpdatedAt == null ? '' : body.expectedUpdatedAt) !== prevUpdatedAt) {
    return claimConflict();
  }
  const nowIso = new Date().toISOString();
  const actor = String(access.email || access.userId || '');
  const history = nextAggregatorClaimHistory(prev ? prev.history_json : '[]', {
    at: nowIso,
    by: actor,
    from: prev ? String(prev.status || 'open_claim') : 'open_claim',
    to: v.status,
    settledAmount: v.settledAmount,
    creditNoteRef: v.creditNoteRef
  });
  // Written only while the statement version that was validated still exists (same sha256), a claim row read earlier
  // still exists, and that row is unchanged since it was read: no orphan or resurrected row after a concurrent DELETE
  // or replace, no lost update and no lost history entry from a concurrent claim write
  const writeRes = await env.DB.prepare(
    `INSERT INTO client_aggregator_claims (
       tenant_slug, statement_id, entity_key, status, currency, settled_amount, credit_note_ref, note, history_json, updated_by, updated_at
     )
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
     WHERE EXISTS (SELECT 1 FROM client_aggregator_statements WHERE tenant_slug = ?1 AND id = ?2 AND sha256 = ?13 AND summary_json = ?14)
       AND (?12 = '' OR EXISTS (SELECT 1 FROM client_aggregator_claims WHERE tenant_slug = ?1 AND statement_id = ?2))
     ON CONFLICT(tenant_slug, statement_id) DO UPDATE SET
       entity_key = excluded.entity_key,
       status = excluded.status,
       currency = excluded.currency,
       settled_amount = excluded.settled_amount,
       credit_note_ref = excluded.credit_note_ref,
       note = excluded.note,
       history_json = excluded.history_json,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at
     WHERE client_aggregator_claims.updated_at = ?12`
  ).bind(
    tenantSlug,
    statementId,
    targetEntity,
    v.status,
    currency,
    v.settledAmount,
    v.creditNoteRef,
    v.note,
    JSON.stringify(history),
    actor,
    nowIso,
    prevUpdatedAt,
    String(target.sha256 || ''),
    String(target.summary_json || '{}')
  ).run();
  if (!writeRes || !writeRes.meta || Number(writeRes.meta.changes || 0) !== 1) {
    const still = await env.DB.prepare('SELECT 1 AS ok FROM client_aggregator_statements WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1')
      .bind(statementId, tenantSlug).first().catch(() => null);
    if (!still) {
      return jsonResponse({ ok: false, error: 'Aggregator statement not found.' }, 404);
    }
    return claimConflict();
  }
  const [statements, mappings] = await Promise.all([
    listTenantAggregatorStatements(env, tenantSlug, access.allowedEntities),
    listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities)
  ]);
  const own = statements.find(s => s.id === statementId);
  return jsonResponse({
    ok: true,
    tenantSlug,
    claimAmount,
    claim: own ? own.claim : null,
    statements,
    mappings
  });
}

// ---- Advisory layer: adviser commentary and tracked actions -------------------------------------------
// Rules live in client_advisory.js (pure). Commentary is written by the platform owner only; a client seat is
// sent the published copy of notes inside its entities and never a working copy. Actions are the roadmap
// actions of the baseline seed overlaid by client_actions rows; every change writes a client_action_events row
// in the same batch as the change it records.

/** A snapshot as sent to the portal: the seed's action plan stays on the server (the portal gets the merged list). */
function withoutActionPlan(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const out = Object.assign({}, doc);
  delete out.actionPlan;
  delete out.reviewFiles;
  delete out.reviewDate;
  // Only the scoped, independently verified snapshot field may supply operating data.
  delete out.operatingRows;
  return withoutProjectionFields(out);
}

// Suppress reserved projection fields at every depth, including workbook and
// detail overlays. They must never supply a row, count, journal or rollup.
function withoutProjectionFields(value) {
  if (!value || typeof value !== 'object') return value;
  // Copy only affected paths. The unscoped baseline must stay intact for verification.
  let out = value;
  for (const key of Object.keys(value)) {
    const reserved = /^(?:client)?(?:reconciliation|comparison|operatingrows)/i.test(key.replace(/[_-]/g, ''));
    const clean = reserved ? undefined : withoutProjectionFields(value[key]);
    if (!reserved && clean === value[key]) continue;
    if (out === value) out = Array.isArray(value) ? value.slice() : { ...value };
    if (reserved) delete out[key];
    else out[key] = clean;
  }
  return out;
}

function advisoryScope(access) {
  const allowed = Array.isArray(access && access.allowedEntities) ? access.allowedEntities : [];
  return {
    allowAll: allowed.includes('*'),
    allowedSet: new Set(allowed),
    forOwner: Boolean(access && access.mode === 'platform_owner')
  };
}

function advisoryRev() {
  const rnd = new Uint8Array(8);
  crypto.getRandomValues(rnd);
  return Array.from(rnd).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** A write that arrives with cookies must come from the portal's own origin (session cookies are ambient). */
function advisoryWriteIsSameOrigin(request, env, ctx) {
  if (!request.headers.get('Cookie')) return true;
  const expOrigin = ctx && ctx.expectedOriginOverride ? ctx.expectedOriginOverride : '';
  return isSameOriginCookieMutation(request, env, expOrigin);
}

async function listTenantAdvisoryNotes(env, tenantSlug, access) {
  if (!env || !env.DB) return [];
  await ensureClientAuthSchema(env.DB);
  const res = await env.DB.prepare(
    'SELECT id, kind, entity_key, period, target_key, title, body, lang, pub_title, pub_body, pub_lang, published_at, author_role, updated_at, rev FROM client_advisory_notes WHERE tenant_slug = ?1 ORDER BY period DESC, id ASC LIMIT 400'
  ).bind(tenantSlug).all();
  return scopeAdvisoryNotes(res.results || [], advisoryScope(access));
}

// Fingerprint only the booked evidence behind one saved review. No restricted feed
// values, hashes or raw source paths are added to the action response.
async function reviewEvidence(doc, action) {
  const m = action.metric;
  if (m?.kind !== 'amount' || m.fields?.length !== 1 || m.siteIds?.length !== 1
      || !/^\d{4}-(0[1-9]|1[0-2])$/.test(m.baselinePeriod)) return '';
  const rows = (doc.monthlyStorePnl || []).filter(r => !r.is_ytd_rollup && r.entity_key === action.entityKey
    && r.site_id === m.siteIds[0] && r.period === m.baselinePeriod);
  if (rows.length !== 1 || !Number.isFinite(rows[0][m.fields[0]])) return '';
  const r = rows[0];
  return sha256Hex(JSON.stringify([actionMeasurementKey(action.entityKey, m), r.currency,
    r[m.fields[0]], r.sales]));
}

function savedReviewHash(row) {
  try {
    const hash = JSON.parse(row?.metric_json || '{}').reviewHash;
    return typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) ? hash : '';
  } catch { return ''; }
}

async function listTenantActions(env, tenantSlug, access, doc) {
  const scope = advisoryScope(access);
  if (!env || !env.DB) return mergeActions(doc, [], [], scope);
  await ensureClientAuthSchema(env.DB);
  const [rowsRes, evRes] = await Promise.all([
    env.DB.prepare(
      'SELECT id, entity_key, origin, title, track, owner_role, due_date, status, finding_code, metric_json, archived, edited, updated_at, rev FROM client_actions WHERE tenant_slug = ?1 ORDER BY created_at ASC, id ASC LIMIT 400'
    ).bind(tenantSlug).all(),
    env.DB.prepare(
      // The newest events of every action (never a tenant-wide cut that would empty the history of older actions)
      `SELECT id, action_id, entity_key, kind, from_status, to_status, note, changes_json, actor, actor_name, actor_role, at FROM (
         SELECT e.*, ROW_NUMBER() OVER (PARTITION BY action_id ORDER BY at DESC, id DESC) AS rn
         FROM client_action_events e WHERE tenant_slug = ?1
       ) WHERE rn <= ${MAX_ACTION_EVENTS_RETURNED} ORDER BY at DESC, id DESC`
    ).bind(tenantSlug).all()
  ]);
  const rows = rowsRes.results || [];
  const actions = mergeActions(doc, rows, evRes.results || [], scope);
  const hashes = new Map(rows.map(r => [r.id, savedReviewHash(r)]));
  for (const action of actions) {
    const hash = hashes.get(action.id);
    if (hash) action.reviewRevised = hash !== await reviewEvidence(doc, action);
  }
  return actions;
}

async function handleClientAdvisoryNotes(request, env, tenantSlug, access, body, parseError, ctx) {
  const loaded = await loadTenantSnapshotRaw(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client snapshot not found.' }, 404);
  }
  await ensureClientAuthSchema(env.DB);
  if (request.method === 'GET') {
    return jsonResponse({ ok: true, tenantSlug, notes: await listTenantAdvisoryNotes(env, tenantSlug, access) });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  }
  if (access.mode !== 'platform_owner') {
    return jsonResponse({ ok: false, error: 'Adviser commentary is written by the platform owner only.' }, 403);
  }
  if (!advisoryWriteIsSameOrigin(request, env, ctx)) {
    return jsonResponse({ ok: false, error: 'Cross-origin cookie request rejected.' }, 403);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  const op = String(body.op || '').trim().toLowerCase();
  if (op !== 'save' && op !== 'publish' && op !== 'unpublish' && op !== 'delete') {
    return jsonResponse({ ok: false, code: 'invalid_op', error: 'Unknown commentary operation.' }, 400);
  }
  let v = null;
  let id = '';
  if (op === 'save' || op === 'publish') {
    const valid = validateNoteSave(body, loaded.doc);
    if (!valid.ok) {
      return jsonResponse({ ok: false, code: valid.code, error: valid.error }, valid.status || 422);
    }
    v = valid.value;
    id = v.id;
  } else {
    id = String(body.id || '').trim().slice(0, 200);
    if (!id) {
      return jsonResponse({ ok: false, code: 'note_required', error: 'Note id is required.' }, 400);
    }
  }
  const prev = await env.DB.prepare(
    'SELECT id, published_at, rev FROM client_advisory_notes WHERE tenant_slug = ?1 AND id = ?2 LIMIT 1'
  ).bind(tenantSlug, id).first().catch(() => null);
  if (!prev && (op === 'unpublish' || op === 'delete')) {
    return jsonResponse({ ok: false, error: 'Note not found.' }, 404);
  }
  const prevRev = prev ? String(prev.rev || '') : '';
  const noteConflict = async () => jsonResponse({
    ok: false,
    code: 'note_conflict',
    error: 'This note changed since it was opened. Review the latest text and try again.',
    notes: await listTenantAdvisoryNotes(env, tenantSlug, access)
  }, 409);
  if (Object.prototype.hasOwnProperty.call(body, 'expectedRev')
    && String(body.expectedRev == null ? '' : body.expectedRev) !== prevRev) {
    return noteConflict();
  }
  // Whatever changes what a client reads needs a fresh Authenticator verification of the owner's session
  const wasPublished = Boolean(prev && String(prev.published_at || ''));
  const needsStepUp = op === 'publish' || op === 'unpublish' || (op === 'delete' && wasPublished);
  if (needsStepUp && !(await hasFreshStepUpReceipt(env.DB, access.sessionId, access.userId))) {
    return jsonResponse({ ok: false, code: 'step_up_required', step_up_required: true, error: 'Verify with your Authenticator before changing what the client reads.' }, 403);
  }
  if (!prev && v) {
    const cntRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM client_advisory_notes WHERE tenant_slug = ?1')
      .bind(tenantSlug).first();
    if (Number((cntRow && cntRow.cnt) || 0) >= MAX_NOTES_PER_TENANT) {
      return jsonResponse({ ok: false, code: 'note_limit', error: 'Maximum number of notes reached for this workspace.' }, 409);
    }
  }
  const nowIso = new Date().toISOString();
  const actor = String(access.email || access.userId || '');
  const rev = advisoryRev();
  let writeRes = null;
  if (op === 'save' || op === 'publish') {
    const publish = op === 'publish';
    // Insert when no row was seen; update only the row version that was read. A save never touches the published copy.
    writeRes = await env.DB.prepare(
      `INSERT INTO client_advisory_notes (
         tenant_slug, id, kind, entity_key, period, target_key, title, body, lang,
         pub_title, pub_body, pub_lang, published_at, author_role, created_by, created_at, updated_by, updated_at, rev
       )
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?15, ?16, ?17
       WHERE ?18 = '' OR EXISTS (SELECT 1 FROM client_advisory_notes WHERE tenant_slug = ?1 AND id = ?2)
       ON CONFLICT(tenant_slug, id) DO UPDATE SET
         title = excluded.title,
         body = excluded.body,
         lang = excluded.lang,
         pub_title = CASE WHEN ?19 = 1 THEN excluded.pub_title ELSE client_advisory_notes.pub_title END,
         pub_body = CASE WHEN ?19 = 1 THEN excluded.pub_body ELSE client_advisory_notes.pub_body END,
         pub_lang = CASE WHEN ?19 = 1 THEN excluded.pub_lang ELSE client_advisory_notes.pub_lang END,
         published_at = CASE WHEN ?19 = 1 THEN excluded.published_at ELSE client_advisory_notes.published_at END,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at,
         rev = excluded.rev
       WHERE client_advisory_notes.rev = ?18`
    ).bind(
      tenantSlug, id, v.kind, v.entityKey, v.period, v.targetKey, v.title, v.body, v.lang,
      publish ? v.title : '', publish ? v.body : '', publish ? v.lang : '', publish ? nowIso : '',
      ADVISER_ROLE, actor, nowIso, rev, prevRev, publish ? 1 : 0
    ).run();
  } else if (op === 'unpublish') {
    writeRes = await env.DB.prepare(
      `UPDATE client_advisory_notes SET pub_title = '', pub_body = '', pub_lang = '', published_at = '',
         updated_by = ?3, updated_at = ?4, rev = ?5
       WHERE tenant_slug = ?1 AND id = ?2 AND rev = ?6`
    ).bind(tenantSlug, id, actor, nowIso, rev, prevRev).run();
  } else {
    writeRes = await env.DB.prepare(
      'DELETE FROM client_advisory_notes WHERE tenant_slug = ?1 AND id = ?2 AND rev = ?3'
    ).bind(tenantSlug, id, prevRev).run();
  }
  if (!writeRes || !writeRes.meta || Number(writeRes.meta.changes || 0) !== 1) {
    return noteConflict();
  }
  // The change is stored: a failed refresh of the list must not read as a failed save
  return jsonResponse({ ok: true, tenantSlug, id, notes: await listTenantAdvisoryNotes(env, tenantSlug, access).catch(() => null) });
}

async function handleClientActions(request, env, tenantSlug, access, body, parseError, ctx) {
  const loaded = await loadTenantSnapshotRaw(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client snapshot not found.' }, 404);
  }
  await ensureClientAuthSchema(env.DB);
  if (request.method === 'GET') {
    return jsonResponse({ ok: true, tenantSlug, actions: await listTenantActions(env, tenantSlug, access, loaded.doc) });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  }
  const scope = advisoryScope(access);
  const hasAnyScope = scope.allowAll || scope.allowedSet.size > 0;
  if (!access.canWritePresets || !hasAnyScope) {
    return jsonResponse({ ok: false, error: 'Read-only client seat cannot change actions.' }, 403);
  }
  if (!advisoryWriteIsSameOrigin(request, env, ctx)) {
    return jsonResponse({ ok: false, error: 'Cross-origin cookie request rejected.' }, 403);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  const op = String(body.op || '').trim().toLowerCase();
  if (op !== 'progress' && op !== 'save' && op !== 'archive' && op !== 'restore') {
    return jsonResponse({ ok: false, code: 'invalid_op', error: 'Unknown action operation.' }, 400);
  }
  if (op !== 'progress' && !scope.forOwner) {
    return jsonResponse({ ok: false, error: 'Actions are added and edited by the platform owner only.' }, 403);
  }
  if (!scope.forOwner) {
    const rl = await checkD1RateLimit(env, `client-actions:${tenantSlug}:${access.userId}`, 60, 300);
    if (!rl.allowed) {
      return jsonResponse({ ok: false, rate_limited: true, error: 'Too many action updates. Please wait a few minutes.' }, 429, { 'Retry-After': '300' });
    }
  }
  const seedById = new Map(seedActionPlan(loaded.doc).map(a => [a.id, a]));
  const id = String(body.id || '').trim().slice(0, 64);
  if (id && !/^[A-Za-z0-9_-]{2,64}$/.test(id)) {
    return jsonResponse({ ok: false, code: 'action_required', error: 'Invalid action id.' }, 400);
  }
  if (!id && op !== 'save') {
    return jsonResponse({ ok: false, code: 'action_required', error: 'Action id is required.' }, 400);
  }
  let row = null;
  let current = null;
  if (id) {
    row = await env.DB.prepare(
      'SELECT id, entity_key, origin, title, track, owner_role, due_date, status, finding_code, metric_json, archived, edited, updated_at, rev FROM client_actions WHERE tenant_slug = ?1 AND id = ?2 LIMIT 1'
    ).bind(tenantSlug, id).first().catch(() => null);
    current = row ? actionFromRow(row, seedById) : (seedById.get(id) || null);
    if (!current) {
      return jsonResponse({ ok: false, error: 'Action not found.' }, 404);
    }
    if (!scope.allowAll && !scope.allowedSet.has(current.entityKey)) {
      return jsonResponse({ ok: false, error: 'Action belongs to a restricted entity.' }, 403);
    }
    if (current.archived && !scope.forOwner) {
      return jsonResponse({ ok: false, error: 'Action not found.' }, 404);
    }
  }
  const prevRev = row ? String(row.rev || '') : '';
  // Restoring a roadmap action the seed no longer speaks for makes the stored copy the owner's own
  const seedRow = id ? seedById.get(id) : null;
  const seedOwnsRow = Boolean(seedRow) && (!row || seedRow.entityKey === String(row.entity_key || ''));
  const actionConflict = async () => jsonResponse({
    ok: false,
    code: 'action_conflict',
    error: 'This action changed since it was opened. Review the latest status and try again.',
    actions: await listTenantActions(env, tenantSlug, access, loaded.doc)
  }, 409);
  if (Object.prototype.hasOwnProperty.call(body, 'expectedRev')
    && String(body.expectedRev == null ? '' : body.expectedRev) !== prevRev) {
    return actionConflict();
  }
  // Every change the platform owner makes to the action plan needs a fresh Authenticator verification
  // (a status or a note included: the client reads it at once). Client seats write with their own session.
  if (scope.forOwner && !(await hasFreshStepUpReceipt(env.DB, access.sessionId, access.userId))) {
    return jsonResponse({ ok: false, code: 'step_up_required', step_up_required: true, error: 'Verify with your Authenticator before changing the action plan.' }, 403);
  }

  let next = null;
  let evKind = '';
  let evNote = '';
  let evChanges = [];
  if (op === 'progress') {
    const valid = validateActionProgress(body, current);
    if (!valid.ok) {
      return jsonResponse({ ok: false, code: valid.code, error: valid.error }, valid.status || 422);
    }
    next = Object.assign({}, current, { status: valid.value.status });
    evKind = valid.value.status !== current.status ? 'status' : 'note';
    evNote = valid.value.note;
  } else if (op === 'save') {
    const valid = validateActionSave(body, loaded.doc, current);
    if (!valid.ok) {
      return jsonResponse({ ok: false, code: valid.code, error: valid.error }, valid.status || 422);
    }
    const f = valid.value;
    if (!current) {
      const cntRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM client_actions WHERE tenant_slug = ?1')
        .bind(tenantSlug).first();
      if (Number((cntRow && cntRow.cnt) || 0) >= MAX_ACTIONS_PER_TENANT) {
        return jsonResponse({ ok: false, code: 'action_limit', error: 'Maximum number of actions reached for this workspace.' }, 409);
      }
      // Replaying the same review draft must not create a second target or event.
      // A fresh draft can still measure the same line with its own target.
      const reviewKey = body.reviewKey;
      if (reviewKey !== undefined && (typeof reviewKey !== 'string' || !/^[a-f0-9-]{36}$/.test(reviewKey))) {
        return jsonResponse({ ok: false, code: 'invalid_review_key', error: 'Invalid review reference.' }, 422);
      }
      const actionId = reviewKey
        ? 'ca_r_' + (await sha256Hex(JSON.stringify([tenantSlug, f.entityKey, reviewKey]))).slice(0, 32)
        : 'ca_' + advisoryRev();
      next = {
        id: actionId, entityKey: f.entityKey, origin: 'adviser', title: f.title, track: f.track, ownerRole: f.ownerRole,
        dueDate: f.dueDate, status: f.status, findingCode: f.findingCode, metric: f.metric, archived: false
      };
      evKind = 'created';
    } else {
      next = Object.assign({}, current, {
        title: f.title, track: f.track, ownerRole: f.ownerRole, dueDate: f.dueDate, status: f.status, findingCode: f.findingCode, metric: f.metric
      });
      evChanges = changedActionFields(current, next);
      if (!evChanges.length && !f.note) {
        return jsonResponse({ ok: false, code: 'nothing_to_save', error: 'Nothing was changed.' }, 422);
      }
      evKind = 'edited';
    }
    evNote = f.note;
  } else {
    const archived = op === 'archive';
    if (current.archived === archived) {
      return jsonResponse({ ok: true, tenantSlug, id, actions: await listTenantActions(env, tenantSlug, access, loaded.doc) });
    }
    next = Object.assign({}, current, { archived });
    evKind = archived ? 'archived' : 'restored';
  }

  // Money is counted once only when every action on it shares one measurement: a saved or restored action that
  // would read a line another live action already measures in another way is refused
  // (checked on the state the write leaves: a stored archive keeps the action out of the totals)
  const archivedAfter = (op === 'archive' || op === 'restore') ? Boolean(next.archived) : Boolean(row && Number(row.archived || 0) === 1);
  if ((op === 'save' || op === 'restore') && !archivedAfter && next.metric && next.metric.kind !== 'none') {
    const others = await listTenantActions(env, tenantSlug, access, loaded.doc);
    const clash = findMetricConflict(loaded.doc, others, next);
    if (clash) {
      return jsonResponse({
        ok: false,
        code: 'metric_overlap',
        error: 'Another action already measures this money in a different way.',
        conflictId: clash.id,
        conflictTitle: clash.title
      }, 422);
    }
  }
  const nowIso = new Date().toISOString();
  const actor = String(access.email || access.userId || '');
  const rev = advisoryRev();
  // Only archive and restore write the archived flag: an action served archived because the seed dropped it
  // keeps its stored flag through a status change or an edit
  const storedArchived = archivedAfter;
  const storedMetric = { ...next.metric };
  const priorHash = savedReviewHash(row);
  if (priorHash && current && actionMeasurementKey(current.entityKey, current.metric)
      === actionMeasurementKey(next.entityKey, next.metric)) {
    storedMetric.reviewHash = priorHash;
  } else if ((!current && body.reviewKey) || priorHash) {
    const evidence = await reviewEvidence(loaded.doc, next);
    if (evidence) storedMetric.reviewHash = evidence;
  }
  const fromStatus = current ? current.status : '';
  const statusMoved = Boolean(current) && ACTION_STATUSES.includes(next.status) && next.status !== current.status;
  // The change and the event that records it land together or not at all: the event is written only when
  // this request's revision is the one now stored
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO client_actions (
         tenant_slug, id, entity_key, origin, title, track, owner_role, due_date, status, finding_code, metric_json,
         archived, created_by, created_at, updated_by, updated_at, rev, edited
       )
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?13, ?14, ?15, ?17
       WHERE ?16 = '' OR EXISTS (SELECT 1 FROM client_actions WHERE tenant_slug = ?1 AND id = ?2)
       ON CONFLICT(tenant_slug, id) DO UPDATE SET
         title = excluded.title,
         track = excluded.track,
         owner_role = excluded.owner_role,
         due_date = excluded.due_date,
         status = excluded.status,
         finding_code = excluded.finding_code,
         metric_json = excluded.metric_json,
         archived = excluded.archived,
         edited = MAX(client_actions.edited, excluded.edited),
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at,
         rev = excluded.rev
       WHERE client_actions.rev = ?16`
    ).bind(
      tenantSlug, next.id, next.entityKey, next.origin, next.title, next.track, next.ownerRole, next.dueDate, next.status,
      next.findingCode, JSON.stringify(storedMetric), storedArchived ? 1 : 0, actor, nowIso, rev, prevRev,
      // Only an owner save that changes the definition makes the row the action's definition: a status, a note,
      // an archive or a restore leave the seed in charge
      ((op === 'save' && (!current || evChanges.some(c => c !== 'status')))
        || (op === 'restore' && next.origin === 'roadmap' && !seedOwnsRow)) ? 1 : 0
    ),
    env.DB.prepare(
      `INSERT INTO client_action_events (
         tenant_slug, id, action_id, entity_key, kind, from_status, to_status, note, changes_json, actor, actor_name, actor_role, at
       )
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13
       WHERE EXISTS (SELECT 1 FROM client_actions WHERE tenant_slug = ?1 AND id = ?3 AND rev = ?14)`
    ).bind(
      tenantSlug, 'ev_' + advisoryRev() + advisoryRev().slice(0, 4), next.id, next.entityKey, evKind,
      statusMoved ? fromStatus : '', statusMoved || evKind === 'created' ? next.status : '', evNote, JSON.stringify(evChanges),
      actor, scope.forOwner ? '' : String(access.fullName || ''), scope.forOwner ? ADVISER_ROLE : String(access.role || ''), nowIso, rev
    )
  ]);
  const applied = Array.isArray(results) && results[0] && results[0].meta && Number(results[0].meta.changes || 0) === 1;
  if (!applied) {
    if (op === 'save' && !current && body.reviewKey) {
      const actions = await listTenantActions(env, tenantSlug, access, loaded.doc);
      const prior = actions.find(a => a.id === next.id && a.entityKey === next.entityKey);
      if (prior && !prior.archived && !changedActionFields(prior, next).length
          && prior.events.some(e => e.kind === 'created' && e.note === evNote)) {
        return jsonResponse({ ok: true, tenantSlug, id: next.id, actions });
      }
    }
    return actionConflict();
  }
  // The change is stored: a failed refresh of the list must not read as a failed save
  return jsonResponse({ ok: true, tenantSlug, id: next.id, actions: await listTenantActions(env, tenantSlug, access, loaded.doc).catch(() => null) });
}

/**
 * Step-up of the platform owner inside a client portal: the owner's own Authenticator code, checked by the
 * Command Center's verifier (lockout, replay protection). The receipt is the owner session's own, so a
 * verification made in the Command Center counts here and the other way round.
 */
async function handleOwnerPortalStepUp(request, env, access, body, parseError, ctx) {
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (!advisoryWriteIsSameOrigin(request, env, ctx)) {
    return jsonResponse({ ok: false, error: 'Cross-origin cookie request rejected.' }, 403);
  }
  const code = String(body.totpCode || body.code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) {
    return jsonResponse({ ok: false, error: 'Enter your current 6-digit Authenticator code.' }, 400);
  }
  const res = await handleTotpApi(
    request, env, { sid: access.sessionId, sub: access.userId }, { action: 'step_up', code }, ctx && ctx.effectiveUrl ? ctx.effectiveUrl : null
  );
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  if (res.status === 200 && data && data.ok === true) {
    return jsonResponse({ ok: true, stepUpExpiresAtMs: Date.now() + CLIENT_STEPUP_TTL_MS });
  }
  // Only the outcome is passed on: the verifier's reply carries the owner's seat record
  const out = { ok: false, error: String((data && data.error) || 'Authenticator verification failed.') };
  if (data && data.rate_limited) out.rate_limited = true;
  const extra = {};
  const retryAfter = res.headers.get('Retry-After');
  if (retryAfter) extra['Retry-After'] = retryAfter;
  return jsonResponse(out, res.status === 200 ? 401 : res.status, extra);
}

function canDownloadReviews(access) {
  return isClientWorkspaceAdmin(access) && access.allowedEntities?.includes('*');
}

function reviewEntry(baseline, kind) {
  const entry = baseline?.reviewFiles?.[kind];
  const namePattern = kind === 'report' ? /^[a-z0-9_-]+\.html$/i : /^[a-z0-9_-]+\.xlsx$/i;
  if (!entry || typeof entry.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)
      || typeof entry.sha !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha)
      || typeof entry.name !== 'string' || !namePattern.test(entry.name)) return null;
  return entry;
}

async function handleClientSnapshotGet(request, env, tenantSlug, access) {
  const loaded = await loadTenantSnapshotRaw(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client snapshot not found.' }, 404);
  }
  const empty = { operatingRows: [], reconciliationRows: [] };
  const [{ operatingRows, reconciliationRows }, presets, pinOverrides, aggregatorStatements, aggregatorMappings, advisoryNotes, actions] = await Promise.all([
    !loaded.operatingEligible || loaded.workbookMeta?.active
      ? Promise.resolve(empty) : loadOperatingSnapshot(env, tenantSlug, access, loaded.doc, parseAllowedEntities).catch(() => empty),
    listTenantPresets(env, tenantSlug, access.allowedEntities),
    listTenantPinOverrides(env, tenantSlug, loaded.doc, access.allowedEntities),
    listTenantAggregatorStatements(env, tenantSlug, access.allowedEntities),
    listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities),
    listTenantAdvisoryNotes(env, tenantSlug, access).catch(() => null),
    listTenantActions(env, tenantSlug, access, loaded.doc).catch(() => null)
  ]);
  // The snapshot survives a failed read of the commentary or the tracker: it says so (the portal then shows
  // neither, never an empty letter or the seed alone) instead of failing the whole portal
  const actionsUnavailable = actions === null || advisoryNotes === null;
  // Stamped from exactly what this caller is sent, so a draft the client cannot read never moves its ETag
  const advStamp = await sha256Hex(JSON.stringify([advisoryNotes, actions, operatingRows, reconciliationRows]));
  const presetsStamp = presets.length ? presets.map(p => `${p.id}:${p.updatedAt}`).join(',') : '0';
  const pinVals = Object.values(pinOverrides);
  const pinsStamp = pinVals.length
    ? pinVals.map(p => `${p.siteId}:${p.lat}:${p.lng}:${p.note}:${p.updatedAt}`).join(',')
    : '0';
  const aggStamp = aggregatorStatements.length
    ? aggregatorStatements.map(s => `${s.id}:${s.sha256}:${s.uploadedAt}:${s.claim ? `${s.claim.status}@${s.claim.updatedAt}` : ''}`).join(',')
    : '0';
  const mapStamp = aggregatorMappings.length
    ? aggregatorMappings.map(m => `${m.entityKey}:${m.mappingKey}:${m.updatedAt}`).join(',')
    : '0';
  const reviewDate = canDownloadReviews(access) ? (reviewEntry(loaded.baseDoc, 'report')?.date || '') : '';
  const workbook = scopeWorkbookMetaForAccess(loaded.workbookMeta, loaded.doc, access.allowedEntities);
  const outDoc = withoutActionPlan(scopeClientSnapshotForAccess(loaded.doc, access.allowedEntities));
  // Hidden seed fields, comparison decisions and permission records must not
  // invalidate another seat's response. Scope and filter before evaluating 304.
  const visibleSha = await sha256Hex(JSON.stringify(outDoc));
  const stamp = [tenantSlug, access.sessionId, publicAccessInfo(access), reviewDate, workbook,
    visibleSha, presetsStamp, pinsStamp, aggStamp, mapStamp, advStamp];
  const etag = `"cs2-${await sha256Hex(JSON.stringify(stamp))}"`;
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
  return jsonResponse({
    ok: true,
    tenantSlug,
    access: publicAccessInfo(access),
    reviewDate,
    snapshot: outDoc,
    operatingRows,
    reconciliationRows,
    presets,
    pinOverrides,
    aggregatorStatements,
    aggregatorMappings,
    advisoryNotes,
    actions,
    actionsUnavailable,
    workbook,
    etag
  }, 200, {
    ETag: etag,
    'Cache-Control': 'private, no-store'
  });
}

// On-demand detail document (line-level, account-level and platform-level figures of the baseline seed).
// Same isolation contract as the snapshot: private R2 object, strict tenant markers, entity scoping on
// every array, private no-store caching and an ETag that changes with the document or the caller's scope.
function clientDetailKey(tenantSlug) {
  return `clients/${tenantSlug}/detail.json`;
}

// Object-store version stamp of the detail document, read without downloading its body.
async function headTenantDetailStamp(env, tenantSlug) {
  if (!env || !env.BUCKET || typeof env.BUCKET.head !== 'function') return '';
  try {
    const meta = await env.BUCKET.head(clientDetailKey(tenantSlug));
    return meta ? String(meta.etag || meta.httpEtag || '').replace(/"/g, '') : '';
  } catch (_) {
    return '';
  }
}

async function loadTenantDetailDoc(env, tenantSlug) {
  if (!env || !env.BUCKET) return null;
  let rawText = null;
  let stamp = '';
  try {
    const obj = await env.BUCKET.get(clientDetailKey(tenantSlug));
    if (obj) {
      rawText = await obj.text();
      stamp = String(obj.etag || obj.httpEtag || '').replace(/"/g, '');
    }
  } catch (_) {
    rawText = null;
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
    parsed.docType !== 'detail' ||
    String(parsed.tenantSlug || '').toLowerCase() !== tenantSlug ||
    parsed.isolatedFromOwnerApp !== true
  ) {
    return null;
  }
  return { doc: parsed, sha: stamp ? await sha256Hex(`r2:${stamp}`) : await sha256Hex(rawText) };
}

async function handleClientSnapshotDetailGet(request, env, tenantSlug, access) {
  let workbookActive;
  try {
    const wbRow = await env.DB.prepare('SELECT 1 AS present FROM client_workbooks WHERE tenant_slug = ?1 LIMIT 1')
      .bind(tenantSlug).first();
    workbookActive = Boolean(wbRow);
  } catch {
    // Unknown workbook state cannot validate a cached baseline detail response.
    return jsonResponse({ ok: false, error: 'Workbook state unavailable.' }, 503, { 'Cache-Control': 'private, no-store' });
  }
  const scopeSig = JSON.stringify(['scoped-detail-2', tenantSlug, access.sessionId, publicAccessInfo(access), workbookActive]);
  const scopeTag = (await sha256Hex(scopeSig)).slice(0, 10);
  const notModified = (etag) => new Response(null, {
    status: 304,
    headers: {
      ETag: etag,
      'Cache-Control': 'private, no-store'
    }
  });
  const inm = String(request.headers.get('If-None-Match') || '').trim();
  if (inm) {
    // Revalidation is answered from the object-store version stamp, without downloading or parsing the
    // document. A caller only holds this ETag after an earlier 200 that passed the isolation checks.
    const stamp = await headTenantDetailStamp(env, tenantSlug);
    if (stamp) {
      const headEtag = `"cd1-${(await sha256Hex(`r2:${stamp}`)).slice(0, 16)}-${scopeTag}"`;
      if (inm === headEtag) return notModified(headEtag);
    }
  }
  const loaded = await loadTenantDetailDoc(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client detail document not found.' }, 404);
  }
  const etag = `"cd1-${loaded.sha.slice(0, 16)}-${scopeTag}"`;
  if (inm && inm === etag) return notModified(etag);
  return jsonResponse({
    ok: true,
    tenantSlug,
    detail: withoutActionPlan(scopeClientSnapshotForAccess(loaded.doc, access.allowedEntities)),
    // The detail describes the baseline seed. While a workbook overlay is active the portal must check
    // each store-month against the live snapshot before showing sub-lines.
    workbookActive,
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
        previewSnapshot: withoutActionPlan(scopeClientSnapshotForAccess(built.doc, access.allowedEntities)),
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

function decodeStatementBase64(rawStr) {
  let b64 = String(rawStr || '').trim();
  const commaIdx = b64.indexOf(',');
  if (/^data:/i.test(b64) && commaIdx > 0) {
    b64 = b64.slice(commaIdx + 1).trim();
  }
  if (!b64) return { ok: false, status: 400, error: 'Statement payload is empty.' };
  const approxBytes = Math.floor((b64.length * 3) / 4);
  if (approxBytes > MAX_STATEMENT_RAW_BYTES + 256) {
    return { ok: false, status: 413, error: 'Statement file exceeds 4 MB upload limit.' };
  }
  try {
    const bin = atob(b64);
    if (bin.length > MAX_STATEMENT_RAW_BYTES) {
      return { ok: false, status: 413, error: 'Statement file exceeds 4 MB upload limit.' };
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return { ok: true, bytes };
  } catch (_) {
    return { ok: false, status: 400, error: 'Invalid base64 statement encoding.' };
  }
}

async function handleClientAggregators(request, env, tenantSlug, access, rawBytes, body, parseError, url, subAction = '') {
  const loaded = await loadTenantSnapshotRaw(env, tenantSlug);
  if (!loaded) {
    return jsonResponse({ ok: false, error: 'Client snapshot not found.' }, 404);
  }
  await ensureClientAuthSchema(env.DB);
  if (subAction === 'claims') {
    return handleClientAggregatorClaim(request, env, tenantSlug, access, body, parseError, loaded.doc);
  }
  const hasAnyScope = Array.isArray(access.allowedEntities) && access.allowedEntities.length > 0;
  const allowAll = Array.isArray(access.allowedEntities) && access.allowedEntities.includes('*');
  const allowedSet = new Set(Array.isArray(access.allowedEntities) ? access.allowedEntities : []);

  if (request.method === 'GET') {
    const [statements, mappings] = await Promise.all([
      listTenantAggregatorStatements(env, tenantSlug, access.allowedEntities),
      listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities)
    ]);
    return jsonResponse({ ok: true, tenantSlug, statements, mappings });
  }
  if (!access.canWritePresets || !hasAnyScope) {
    return jsonResponse({ ok: false, error: 'Read-only client seat cannot modify aggregator statements.' }, 403);
  }
  if (request.method === 'POST') {
    if (rawBytes > MAX_STATEMENT_JSON_BYTES) {
      return jsonResponse({ ok: false, error: 'Statement upload request exceeds 6 MB limit.' }, 413);
    }
    if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
    }
    const rawFiles = Array.isArray(body.files) && body.files.length
      ? body.files.slice(0, 12)
      : [{ fileName: body.fileName, fileBase64: body.fileBase64 }];
    const parsedFiles = [];
    const hashParts = [];
    for (const rf of rawFiles) {
      const fName = sanitizeSpreadsheetLabel(String((rf && rf.fileName) || '').replace(/.*[/\\]/, ''), 140);
      if (!fName || !/\.(csv|tsv|xlsx)$/i.test(fName)) {
        return jsonResponse({ ok: false, error: 'Please select a valid .csv, .tsv, or .xlsx statement file.' }, 400);
      }
      const dec = decodeStatementBase64(rf && rf.fileBase64);
      if (!dec.ok) {
        return jsonResponse({ ok: false, error: dec.error }, dec.status || 400);
      }
      parsedFiles.push({ fileName: fName, rawBytes: dec.bytes });
      hashParts.push(await sha256BytesHex(dec.bytes));
    }
    const rawName = sanitizeSpreadsheetLabel(parsedFiles.map(f => f.fileName).join(' + '), 140);
    const savedMappings = await listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities);
    const parsed = await parseAndReconcileAggregatorStatement({
      fileName: parsedFiles[0].fileName,
      rawBytes: parsedFiles[0].rawBytes,
      files: parsedFiles,
      doc: loaded.doc,
      allowedEntities: access.allowedEntities,
      savedMappings,
      columnMap: (body.columnMap && typeof body.columnMap === 'object' && !Array.isArray(body.columnMap)) ? body.columnMap : null,
      defaultPlatform: String(body.defaultPlatform || '').trim(),
      defaultPeriod: String(body.defaultPeriod || '').trim(),
      requestedSheet: String(body.sheetName || '').trim(),
      dryRun: body.dryRun === true,
    });
    if (!parsed.ok) {
      return jsonResponse({ ok: false, code: parsed.code, error: parsed.error }, parsed.status || 422);
    }

    const fileHash = parsedFiles.length === 1
      ? hashParts[0]
      : await sha256BytesHex(new TextEncoder().encode(hashParts.join('|')));
    const existingRes = await env.DB.prepare(
      'SELECT id, file_name, sha256, uploaded_at, summary_json FROM client_aggregator_statements WHERE tenant_slug = ?1'
    ).bind(tenantSlug).all().catch(() => ({ results: [] }));
    const existingById = new Map((existingRes.results || []).map(r => [String(r.id || ''), r]));
    const conflicts = (Array.isArray(parsed.batches) ? parsed.batches : [])
      .map(b => {
        const prev = existingById.get(b.id);
        if (!prev || String(prev.sha256 || '') === fileHash) return null;
        return {
          id: b.id,
          entityKey: b.entityKey,
          period: b.period,
          platformName: b.platformName,
          previousFileName: String(prev.file_name || ''),
          previousUploadedAt: String(prev.uploaded_at || ''),
        };
      })
      .filter(Boolean);

    if (body.dryRun === true) {
      return jsonResponse({
        ok: true,
        dryRun: true,
        tenantSlug,
        ...parsed,
        willReplace: conflicts.length > 0,
        conflicts,
      });
    }

    if (conflicts.length > 0 && body.replaceExisting !== true) {
      return jsonResponse({
        ok: false,
        code: 'replace_required',
        conflicts,
        error: 'One or more store-month platform batches already exist with a different file. Confirm replacement before applying.',
      }, 409);
    }

    const newCount = parsed.batches.filter(b => !existingById.has(b.id)).length;
    if (existingById.size + newCount > MAX_STATEMENTS_PER_TENANT) {
      return jsonResponse({ ok: false, error: 'Maximum aggregator statement limit reached for this workspace.' }, 409);
    }

    const nowIso = new Date().toISOString();
    const actor = String(access.email || access.userId || '');
    const stmts = parsed.batches.map(b => env.DB.prepare(
      `INSERT INTO client_aggregator_statements (
         id, tenant_slug, entity_key, period, platform_key, platform_name, currency,
         file_name, sha256, rows_json, summary_json, uploaded_by, uploaded_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
       ON CONFLICT(tenant_slug, id) DO UPDATE SET
         entity_key = excluded.entity_key,
         period = excluded.period,
         platform_key = excluded.platform_key,
         platform_name = excluded.platform_name,
         currency = excluded.currency,
         file_name = excluded.file_name,
         sha256 = excluded.sha256,
         rows_json = excluded.rows_json,
         summary_json = excluded.summary_json,
         uploaded_by = excluded.uploaded_by,
         uploaded_at = excluded.uploaded_at`
    ).bind(
      b.id,
      tenantSlug,
      b.entityKey,
      b.period,
      b.platformKey,
      b.platformName,
      b.currency,
      rawName,
      fileHash,
      JSON.stringify(b.rows),
      JSON.stringify(b.summary),
      actor,
      nowIso
    ));
    // A batch whose recoverable claim (minor units of its own currency) changes is a new audit: its claim restarts as
    // Open Claim. Batches of the same upload whose claim is unchanged keep their status, settlement and history.
    const uploadCurrMeta = (loaded.doc && loaded.doc.currencyMeta && typeof loaded.doc.currencyMeta === 'object') ? loaded.doc.currencyMeta : {};
    parsed.batches.forEach(b => {
      const prevRow = existingById.get(b.id);
      if (!prevRow) return;
      const cmB = uploadCurrMeta[b.currency] || {};
      const decB = (cmB.decimals !== undefined && cmB.decimals !== null && Number.isInteger(Number(cmB.decimals))) ? Number(cmB.decimals) : 2;
      let prevSummary = {};
      try { prevSummary = JSON.parse(String(prevRow.summary_json || '{}')); } catch (_) { prevSummary = {}; }
      const factorB = Math.pow(10, decB);
      const prevMinor = Math.round(aggregatorStatementClaimAmount(prevSummary, [], decB) * factorB);
      const nextMinor = Math.round(aggregatorStatementClaimAmount(b.summary, b.rows, decB) * factorB);
      if (prevMinor !== nextMinor) {
        stmts.push(env.DB.prepare('DELETE FROM client_aggregator_claims WHERE tenant_slug = ?1 AND statement_id = ?2').bind(tenantSlug, b.id));
      }
    });
    if (stmts.length) {
      await env.DB.batch(stmts);
    }

    const hasCustomMap = Boolean(body.columnMap && typeof body.columnMap === 'object' && !Array.isArray(body.columnMap) && Object.keys(body.columnMap).length);
    if (body.saveMapping === true && parsed.appliedMap && (String(body.defaultPlatform || '').trim() || parsed.batches.length === 1 || hasCustomMap)) {
      const mapPlatName = String(body.defaultPlatform || (parsed.batches.length === 1 ? parsed.batches[0].platformName : '') || 'Default').trim();
      const mapKey = normPlatformKey(mapPlatName);
      const mapEntityKey = allowAll ? '*' : (parsed.summary.entities[0] || '');
      if (mapEntityKey) {
        const mCnt = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM client_aggregator_mappings WHERE tenant_slug = ?1')
          .bind(tenantSlug).first().catch(() => ({ cnt: 0 }));
        const mEx = await env.DB.prepare(
          'SELECT mapping_key FROM client_aggregator_mappings WHERE tenant_slug = ?1 AND entity_key = ?2 AND mapping_key = ?3 LIMIT 1'
        ).bind(tenantSlug, mapEntityKey, mapKey).first().catch(() => null);
        if (mEx || Number((mCnt && mCnt.cnt) || 0) < MAX_MAPPINGS_PER_TENANT) {
          await env.DB.prepare(
            `INSERT INTO client_aggregator_mappings (
               tenant_slug, entity_key, mapping_key, platform_name, column_map_json, updated_by, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(tenant_slug, entity_key, mapping_key) DO UPDATE SET
               platform_name = excluded.platform_name,
               column_map_json = excluded.column_map_json,
               updated_by = excluded.updated_by,
               updated_at = excluded.updated_at`
          ).bind(
            tenantSlug,
            mapEntityKey,
            mapKey,
            sanitizeSpreadsheetLabel(mapPlatName, 64),
            JSON.stringify(parsed.appliedMap),
            actor,
            nowIso
          ).run();
        }
      }
    }

    const [statements, mappings] = await Promise.all([
      listTenantAggregatorStatements(env, tenantSlug, access.allowedEntities),
      listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities)
    ]);
    return jsonResponse({
      ok: true,
      tenantSlug,
      summary: parsed.summary,
      statements,
      mappings
    });
  }
  if (request.method === 'DELETE') {
    const delAll = String(url.searchParams.get('all') || '').trim() === '1';
    if (delAll) {
      if (!allowAll) {
        return jsonResponse({ ok: false, error: 'Clearing all aggregator statements requires full workspace scope.' }, 403);
      }
      await env.DB.batch([
        env.DB.prepare('DELETE FROM client_aggregator_statements WHERE tenant_slug = ?1').bind(tenantSlug),
        env.DB.prepare('DELETE FROM client_aggregator_claims WHERE tenant_slug = ?1').bind(tenantSlug)
      ]);
      const [statements, mappings] = await Promise.all([
        listTenantAggregatorStatements(env, tenantSlug, access.allowedEntities),
        listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities)
      ]);
      return jsonResponse({ ok: true, tenantSlug, statements, mappings });
    }
    const id = String(url.searchParams.get('id') || (body && body.id) || '').trim();
    if (!id) {
      return jsonResponse({ ok: false, error: 'Statement id is required.' }, 400);
    }
    const target = await env.DB.prepare('SELECT id, entity_key FROM client_aggregator_statements WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1')
      .bind(id, tenantSlug).first();
    if (!target) {
      return jsonResponse({ ok: false, error: 'Aggregator statement not found.' }, 404);
    }
    const targetEntity = String(target.entity_key || '').trim();
    if (!allowAll && (!targetEntity || !allowedSet.has(targetEntity))) {
      return jsonResponse({ ok: false, error: 'Statement belongs to a restricted entity.' }, 403);
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM client_aggregator_statements WHERE id = ?1 AND tenant_slug = ?2').bind(id, tenantSlug),
      env.DB.prepare('DELETE FROM client_aggregator_claims WHERE statement_id = ?1 AND tenant_slug = ?2').bind(id, tenantSlug)
    ]);
    const [statements, mappings] = await Promise.all([
      listTenantAggregatorStatements(env, tenantSlug, access.allowedEntities),
      listTenantAggregatorMappings(env, tenantSlug, access.allowedEntities)
    ]);
    return jsonResponse({ ok: true, tenantSlug, statements, mappings });
  }
  return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
}

async function handleClientStepUp(request, env, tenantSlug, access, body, parseError, ctx = null) {
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'POST required.' }, 405);
  if (access.mode === 'platform_owner') {
    return handleOwnerPortalStepUp(request, env, access, body, parseError, ctx);
  }
  if (access.mode !== 'client_seat') {
    return jsonResponse({ ok: false, error: 'Seat step-up applies only to client tenant accounts.' }, 403);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  await ensureClientAuthSchema(env.DB);
  const rl = await checkD1RateLimit(env, `client-stepup:${tenantSlug}:${access.userId}`, 8, 300, { failClosed: true });
  if (!rl.allowed) {
    return jsonResponse({ ok: false, rate_limited: true, error: 'Too many step-up attempts. Please wait 5 minutes.' }, 429, { 'Retry-After': '300' });
  }
  const currentPin = String(body.currentPin || body.pin || '').trim();
  if (!currentPin) {
    return jsonResponse({ ok: false, error: 'Current Access PIN is required.' }, 400);
  }
  const uRow = await env.DB.prepare(
    'SELECT id, pin_code, status FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1'
  ).bind(access.userId, tenantSlug).first();
  if (!uRow || String(uRow.status || 'Active').trim().toLowerCase() !== 'active') {
    return jsonResponse({ ok: false, error: 'Client account is inactive or revoked.' }, 403);
  }
  const pinRes = await verifySeatPin(currentPin, uRow.pin_code || '');
  if (!pinRes.ok) {
    return jsonResponse({ ok: false, error: 'Current Access PIN is incorrect.' }, 401);
  }
  const totpRow = await env.DB.prepare(
    'SELECT * FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2 LIMIT 1'
  ).bind(tenantSlug, access.userId).first();
  if (totpRow && String(totpRow.secret_enc || '').trim()) {
    const totpCode = String(body.totpCode || body.code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(totpCode)) {
      return jsonResponse({ ok: false, error: 'Enter your current 6-digit Authenticator code to complete step-up.' }, 400);
    }
    const secB32 = await decryptClientTotpSecret(env, tenantSlug, access.userId, totpRow.secret_enc);
    const nowMs = Date.now();
    const ver = secB32 ? await verifyTotpWindow(secB32, totpCode, {
      algorithm: totpRow.algorithm || 'SHA-1',
      digits: Number(totpRow.digits || 6),
      period: Number(totpRow.period || 30),
      lastUsedStep: Number(totpRow.last_used_step || 0),
      nowMs
    }) : { ok: false, replayed: false };
    if (!ver.ok) {
      return jsonResponse({ ok: false, error: ver.replayed ? 'This 6-digit code was already used. Wait for the next code.' : 'Invalid 6-digit Authenticator code.' }, 401);
    }
    const burnRes = await env.DB.prepare(
      'UPDATE client_user_totp SET last_used_step = ?1, last_used_at = ?2 WHERE tenant_slug = ?3 AND user_id = ?4 AND last_used_step < ?1'
    ).bind(ver.matchedStep, new Date(nowMs).toISOString(), tenantSlug, access.userId).run();
    if (!burnRes || !burnRes.meta || burnRes.meta.changes !== 1) {
      return jsonResponse({ ok: false, error: 'This 6-digit code was already used. Wait for the next code.' }, 401);
    }
  }
  await writeClientStepUpReceipt(env.DB, tenantSlug, access.sessionId, access.userId, 'PIN');
  return jsonResponse({ ok: true, stepUpExpiresAtMs: Date.now() + CLIENT_STEPUP_TTL_MS });
}

async function handleClientTotpManage(request, env, tenantSlug, access, body, parseError) {
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'POST required.' }, 405);
  if (access.mode !== 'client_seat') {
    return jsonResponse({ ok: false, error: 'Client seat Authenticator settings apply only to tenant user accounts.' }, 403);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  await ensureClientAuthSchema(env.DB);
  const action = String(body.action || '').trim().toLowerCase();
  const row = await env.DB.prepare(
    'SELECT * FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2 LIMIT 1'
  ).bind(tenantSlug, access.userId).first();
  const stepUpFresh = await hasFreshClientStepUpReceipt(env.DB, tenantSlug, access.sessionId, access.userId);

  if (action === 'status') {
    return jsonResponse({
      ok: true,
      enrolled: Boolean(row && String(row.secret_enc || '').trim()),
      createdAt: String((row && row.created_at) || ''),
      lastUsedAt: String((row && row.last_used_at) || ''),
      stepUpFresh
    });
  }

  if (!stepUpFresh) {
    return jsonResponse({ ok: false, step_up_required: true, error: 'Verify your Access PIN before modifying Authenticator settings.' }, 403);
  }

  if (action === 'setup_start') {
    const secret = generateTotpSecret();
    const pendingEnc = await encryptClientTotpSecret(env, tenantSlug, access.userId, secret);
    const expMs = Date.now() + CLIENT_TOTP_SETUP_TTL_MS;
    await env.DB.prepare(
      `INSERT INTO client_user_totp (tenant_slug, user_id, secret_enc, pending_secret_enc, pending_expires_at_ms, algorithm, digits, period, last_used_step, created_at, last_used_at)
       VALUES (?1, ?2, '', ?3, ?4, 'SHA-1', 6, 30, 0, '', '')
       ON CONFLICT(tenant_slug, user_id) DO UPDATE SET
         pending_secret_enc = excluded.pending_secret_enc,
         pending_expires_at_ms = excluded.pending_expires_at_ms`
    ).bind(tenantSlug, access.userId, pendingEnc, expMs).run();
    const label = `${tenantSlug}:${access.email || access.userId}`;
    const otpauthUri = `otpauth://totp/ISABI%20Client%20Portal:${encodeURIComponent(label)}?secret=${encodeURIComponent(secret)}&issuer=ISABI%20Client%20Portal&algorithm=SHA1&digits=6&period=30`;
    return jsonResponse({ ok: true, secret, otpauthUri, expiresAtMs: expMs });
  }

  if (action === 'setup_confirm') {
    const code = String(body.code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) {
      return jsonResponse({ ok: false, error: 'Enter the 6-digit code from your Authenticator app.' }, 400);
    }
    const nowMs = Date.now();
    if (!row || !row.pending_secret_enc || Number(row.pending_expires_at_ms || 0) < nowMs) {
      return jsonResponse({ ok: false, error: 'Authenticator setup expired. Generate a new QR code and try again.' }, 400);
    }
    const secB32 = await decryptClientTotpSecret(env, tenantSlug, access.userId, row.pending_secret_enc);
    if (!secB32) {
      return jsonResponse({ ok: false, error: 'Pending Authenticator setup is corrupted. Generate a new QR code.' }, 400);
    }
    const ver = await verifyTotpWindow(secB32, code, { algorithm: 'SHA-1', digits: 6, period: 30, lastUsedStep: 0, nowMs });
    if (!ver.ok) {
      return jsonResponse({ ok: false, error: 'Invalid 6-digit Authenticator code.' }, 401);
    }
    const permEnc = await encryptClientTotpSecret(env, tenantSlug, access.userId, secB32);
    const nowIso = new Date(nowMs).toISOString();
    await env.DB.prepare(
      `UPDATE client_user_totp
       SET secret_enc = ?1, pending_secret_enc = '', pending_expires_at_ms = 0, last_used_step = ?2, created_at = ?3, last_used_at = ?3
       WHERE tenant_slug = ?4 AND user_id = ?5`
    ).bind(permEnc, ver.matchedStep, nowIso, tenantSlug, access.userId).run();
    await env.DB.prepare('DELETE FROM client_sessions WHERE tenant_slug = ?1 AND user_id = ?2 AND id != ?3')
      .bind(tenantSlug, access.userId, access.sessionId).run().catch(() => {});
    return jsonResponse({ ok: true, enrolled: true, createdAt: nowIso });
  }

  if (action === 'disable') {
    const code = String(body.code || '').replace(/\s+/g, '');
    if (!row || !String(row.secret_enc || '').trim()) {
      return jsonResponse({ ok: false, error: 'Authenticator is not enabled on this seat.' }, 400);
    }
    if (!/^\d{6}$/.test(code)) {
      return jsonResponse({ ok: false, error: 'Enter a live 6-digit Authenticator code to disable 2FA.' }, 400);
    }
    const secB32 = await decryptClientTotpSecret(env, tenantSlug, access.userId, row.secret_enc);
    const nowMs = Date.now();
    const ver = secB32 ? await verifyTotpWindow(secB32, code, {
      algorithm: row.algorithm || 'SHA-1',
      digits: Number(row.digits || 6),
      period: Number(row.period || 30),
      lastUsedStep: Number(row.last_used_step || 0),
      nowMs
    }) : { ok: false, replayed: false };
    if (!ver.ok) {
      return jsonResponse({ ok: false, error: ver.replayed ? 'This 6-digit code was already used.' : 'Invalid 6-digit Authenticator code.' }, 401);
    }
    const burnRes = await env.DB.prepare(
      'UPDATE client_user_totp SET last_used_step = ?1 WHERE tenant_slug = ?2 AND user_id = ?3 AND last_used_step < ?1'
    ).bind(ver.matchedStep, tenantSlug, access.userId).run();
    if (!burnRes || !burnRes.meta || burnRes.meta.changes !== 1) {
      return jsonResponse({ ok: false, error: 'This 6-digit code was already used.' }, 401);
    }
    await env.DB.prepare('DELETE FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2')
      .bind(tenantSlug, access.userId).run();
    return jsonResponse({ ok: true, enrolled: false });
  }

  return jsonResponse({ ok: false, error: 'Unsupported Authenticator action.' }, 400);
}

async function verifyClientPasskeyAssertion(env, { challengeId, challengeTenantSlug, challengePurpose, rp, cred, restrictTenantSlug = '' }) {
  const resp = cred && cred.response && typeof cred.response === 'object' ? cred.response : null;
  const rawIdStr = String((cred && (cred.rawId || cred.id)) || '').trim();
  if (!challengeId || !rawIdStr || !resp) {
    return { ok: false, status: 400, error: 'Incomplete passkey assertion payload.' };
  }
  const clientDataU8 = b64UrlToU8(resp.clientDataJSON);
  const authDataU8 = b64UrlToU8(resp.authenticatorData);
  const sigU8 = b64UrlToU8(resp.signature);
  if (!clientDataU8 || !authDataU8 || !sigU8 || authDataU8.length < 37) {
    return { ok: false, status: 400, error: 'Malformed WebAuthn assertion bytes.' };
  }
  const chalRow = await consumeClientAuthChallengeAtomic(env.DB, {
    challengeId,
    tenantSlug: challengeTenantSlug,
    purpose: challengePurpose,
    rpId: rp.rpId,
    origin: rp.expectedOrigin
  });
  if (!chalRow) {
    return { ok: false, status: 401, code: 'challenge_invalid', error: 'Passkey challenge expired or already used.' };
  }
  let cdObj = null;
  try { cdObj = JSON.parse(_UTF8_DEC.decode(clientDataU8)); } catch (_) { cdObj = null; }
  if (!cdObj || cdObj.type !== 'webauthn.get' || cdObj.origin !== rp.expectedOrigin || cdObj.crossOrigin === true) {
    return { ok: false, status: 401, error: 'Passkey origin or ceremony type mismatch.' };
  }
  if (!(await constantTimeEqual(String(cdObj.challenge || ''), String(chalRow.challenge_b64u || '')))) {
    return { ok: false, status: 401, error: 'Passkey challenge mismatch.' };
  }
  const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', _UTF8_ENC.encode(rp.rpId)));
  let rpMatch = authDataU8.length >= 37;
  if (rpMatch) {
    let diff = 0;
    for (let i = 0; i < 32; i += 1) diff |= authDataU8[i] ^ rpHash[i];
    if (diff !== 0) rpMatch = false;
  }
  if (!rpMatch) {
    return { ok: false, status: 401, error: 'Passkey RP ID hash mismatch.' };
  }
  const flags = authDataU8[32];
  if ((flags & 0x01) === 0 || (flags & 0x04) === 0) {
    return { ok: false, status: 401, code: 'uv_required', error: 'Passkey requires device biometric or PIN confirmation (UV).' };
  }
  const newSignCount = (
    ((authDataU8[33] << 24) >>> 0) | (authDataU8[34] << 16) | (authDataU8[35] << 8) | authDataU8[36]
  ) >>> 0;

  const querySql = restrictTenantSlug
    ? `SELECT pk.*,
              u.id AS u_id, u.tenant_slug AS u_tenant_slug, u.full_name AS u_full_name,
              u.email AS u_email, u.role AS u_role, u.allowed_entities AS u_allowed_entities, u.status AS u_status
       FROM client_user_passkeys pk
       JOIN client_users u ON u.id = pk.user_id AND u.tenant_slug = pk.tenant_slug
       WHERE pk.credential_id = ?1 AND pk.tenant_slug = ?2
       LIMIT 1`
    : `SELECT pk.*,
              u.id AS u_id, u.tenant_slug AS u_tenant_slug, u.full_name AS u_full_name,
              u.email AS u_email, u.role AS u_role, u.allowed_entities AS u_allowed_entities, u.status AS u_status
       FROM client_user_passkeys pk
       JOIN client_users u ON u.id = pk.user_id AND u.tenant_slug = pk.tenant_slug
       WHERE pk.credential_id = ?1
       LIMIT 1`;
  const joined = restrictTenantSlug
    ? await env.DB.prepare(querySql).bind(rawIdStr, restrictTenantSlug).first()
    : await env.DB.prepare(querySql).bind(rawIdStr).first();
  if (!joined) {
    return { ok: false, status: 401, error: 'Unrecognized passkey for this client workspace.' };
  }
  const resolvedSlug = String(joined.u_tenant_slug || joined.tenant_slug || '').trim().toLowerCase();
  if (String(joined.u_status || 'Active').trim().toLowerCase() !== 'active') {
    return { ok: false, status: 403, error: 'Client account is inactive or revoked.' };
  }
  if (resp.userHandle) {
    const uhU8 = b64UrlToU8(resp.userHandle);
    if (uhU8 && uhU8.length > 0) {
      let uhStr = '';
      try { uhStr = _UTF8_DEC.decode(uhU8); } catch (_) { uhStr = ''; }
      const expectedHandle = `${resolvedSlug}:${String(joined.u_id)}`;
      if (uhStr && uhStr !== expectedHandle && uhStr !== String(joined.u_id)) {
        return { ok: false, status: 401, error: 'Passkey user handle mismatch.' };
      }
    }
  }
  const spkiU8 = b64UrlToU8(joined.public_key_spki);
  if (!spkiU8) return { ok: false, status: 500, error: 'Stored passkey public key is corrupted.' };
  const cdHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataU8));
  const signedData = new Uint8Array(authDataU8.length + cdHash.length);
  signedData.set(authDataU8, 0);
  signedData.set(cdHash, authDataU8.length);
  const alg = Number(joined.alg || -7);
  let sigValid = false;
  if (alg === -7) {
    const p1363 = derEcdsaToP1363(sigU8);
    if (p1363) {
      try {
        const key = await crypto.subtle.importKey('spki', spkiU8, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        sigValid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, p1363, signedData);
      } catch (_) { sigValid = false; }
    }
  } else if (alg === -257) {
    try {
      const key = await crypto.subtle.importKey('spki', spkiU8, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      sigValid = await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sigU8, signedData);
    } catch (_) { sigValid = false; }
  }
  if (!sigValid) {
    return { ok: false, status: 401, error: 'Passkey signature verification failed.' };
  }
  const storedCount = Number(joined.sign_count || 0);
  if ((storedCount > 0 || newSignCount > 0) && newSignCount <= storedCount) {
    return { ok: false, status: 403, code: 'passkey_cloned_authenticator', error: 'Authenticator counter rollback detected.' };
  }
  const nowIso = new Date().toISOString();
  const updRes = await env.DB.prepare(
    `UPDATE client_user_passkeys
     SET sign_count = ?1, last_used_at = ?2, uv_verified = 1
     WHERE id = ?3 AND tenant_slug = ?4 AND (sign_count < ?1 OR (sign_count = 0 AND ?1 = 0))`
  ).bind(newSignCount, nowIso, String(joined.id), resolvedSlug).run();
  if (!updRes || !updRes.meta || updRes.meta.changes !== 1) {
    return { ok: false, status: 409, code: 'passkey_replay_conflict', error: 'Concurrent passkey replay detected.' };
  }
  await env.DB.prepare('UPDATE client_users SET last_login_at = ?1 WHERE id = ?2 AND tenant_slug = ?3')
    .bind(nowIso, String(joined.u_id), resolvedSlug).run();
  return {
    ok: true,
    tenantSlug: resolvedSlug,
    uRow: {
      id: joined.u_id,
      email: joined.u_email,
      full_name: joined.u_full_name,
      role: joined.u_role,
      allowed_entities: joined.u_allowed_entities
    }
  };
}

async function handleClientPasskeys(request, env, tenantSlug, access, url, body, parseError, ctx = null) {
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'POST required.' }, 405);
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  const effUrl = (ctx && ctx.effectiveUrl) || url;
  const rp = resolveWebAuthnRp(request, effUrl);
  if (!rp.ok) return jsonResponse({ ok: false, error: rp.error }, rp.status || 400);
  await ensureClientAuthSchema(env.DB);
  const action = String(body.action || '').trim().toLowerCase();
  const ipHash = await hashClientIp(request, ctx && ctx.clientIpOverride ? ctx.clientIpOverride : '');

  if (action === 'login_options') {
    const rl = await checkD1RateLimit(env, `client-pk-opt:${tenantSlug}:${ipHash}`, 20, 300, { failClosed: true });
    if (!rl.allowed) return jsonResponse({ ok: false, rate_limited: true, error: 'Too many passkey requests. Please wait.' }, 429);
    const chal = await createClientAuthChallenge(env.DB, {
      tenantSlug,
      purpose: 'passkey_login',
      rpId: rp.rpId,
      origin: rp.expectedOrigin,
      ttlMs: CLIENT_PASSKEY_CHAL_TTL_MS
    });
    return jsonResponse({
      ok: true,
      challengeId: chal.challengeId,
      options: {
        challenge: chal.challenge,
        rpId: rp.rpId,
        allowCredentials: [],
        userVerification: 'required',
        timeout: 60000
      }
    });
  }

  if (action === 'login_verify') {
    const rl = await checkD1RateLimit(env, `client-pk-ver:${tenantSlug}:${ipHash}`, 15, 300, { failClosed: true });
    if (!rl.allowed) return jsonResponse({ ok: false, rate_limited: true, error: 'Too many passkey sign-in attempts. Please wait.' }, 429);
    const ver = await verifyClientPasskeyAssertion(env, {
      challengeId: String(body.challengeId || '').trim(),
      challengeTenantSlug: tenantSlug,
      challengePurpose: 'passkey_login',
      rp,
      cred: body.credential && typeof body.credential === 'object' ? body.credential : null,
      restrictTenantSlug: tenantSlug
    });
    if (!ver.ok) {
      const out = { ok: false, error: ver.error };
      if (ver.code) out.code = ver.code;
      return jsonResponse(out, ver.status || 401);
    }
    return mintClientSeatSession(
      env,
      ver.tenantSlug,
      ver.uRow,
      String(body.device || 'Passkey'),
      ipHash,
      effUrl,
      ctx ? ctx.cookiePath : '/app'
    );
  }

  if (!access || !access.ok) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (access.mode !== 'client_seat') {
    return jsonResponse({ ok: false, error: 'Client passkey management applies only to tenant seat accounts.' }, 403);
  }
  const stepUpFresh = await hasFreshClientStepUpReceipt(env.DB, tenantSlug, access.sessionId, access.userId);

  if (action === 'list') {
    const res = await env.DB.prepare(
      `SELECT id, alg, sign_count, transports, device_label, backup_eligible, backup_state, uv_verified, created_at, last_used_at
       FROM client_user_passkeys
       WHERE tenant_slug = ?1 AND user_id = ?2
       ORDER BY created_at DESC`
    ).bind(tenantSlug, access.userId).all();
    const passkeys = (res.results || []).map(r => {
      let trList = [];
      try { const p = JSON.parse(String(r.transports || '[]')); if (Array.isArray(p)) trList = p; } catch (_) {}
      return {
        id: String(r.id),
        alg: Number(r.alg || -7),
        sign_count: Number(r.sign_count || 0),
        transports: trList,
        device_label: String(r.device_label || 'Trusted Passkey'),
        backup_eligible: Boolean(r.backup_eligible),
        backup_state: Boolean(r.backup_state),
        created_at: String(r.created_at || ''),
        last_used_at: String(r.last_used_at || '')
      };
    });
    return jsonResponse({ ok: true, max_passkeys: MAX_PASSKEYS_PER_SEAT, stepUpFresh, passkeys });
  }

  if (!stepUpFresh) {
    return jsonResponse({ ok: false, step_up_required: true, error: 'Verify your Access PIN before modifying passkeys.' }, 403);
  }

  if (action === 'delete') {
    const pkId = String(body.id || '').trim();
    if (!pkId) return jsonResponse({ ok: false, error: 'Passkey id is required.' }, 400);
    const delRes = await env.DB.prepare('DELETE FROM client_user_passkeys WHERE id = ?1 AND tenant_slug = ?2 AND user_id = ?3')
      .bind(pkId, tenantSlug, access.userId).run();
    if (!delRes || !delRes.meta || delRes.meta.changes !== 1) {
      return jsonResponse({ ok: false, error: 'Passkey not found.' }, 404);
    }
    return jsonResponse({ ok: true, deleted_id: pkId });
  }

  const existingRes = await env.DB.prepare(
    'SELECT credential_id, transports FROM client_user_passkeys WHERE tenant_slug = ?1 AND user_id = ?2'
  ).bind(tenantSlug, access.userId).all();
  const existingList = existingRes.results || [];
  if (existingList.length >= MAX_PASSKEYS_PER_SEAT) {
    return jsonResponse({ ok: false, error: `Maximum ${MAX_PASSKEYS_PER_SEAT} passkeys reached for this seat.` }, 400);
  }

  if (action === 'register_options') {
    const chal = await createClientAuthChallenge(env.DB, {
      tenantSlug,
      purpose: 'register',
      userId: access.userId,
      callerSid: access.sessionId,
      rpId: rp.rpId,
      origin: rp.expectedOrigin,
      ttlMs: CLIENT_PASSKEY_CHAL_TTL_MS
    });
    const excludeCredentials = existingList.map(r => {
      let trList = [];
      try { trList = JSON.parse(String(r.transports || '[]')); } catch (_) { trList = []; }
      return {
        type: 'public-key',
        id: String(r.credential_id),
        transports: Array.isArray(trList) && trList.length ? trList : undefined
      };
    });
    return jsonResponse({
      ok: true,
      challengeId: chal.challengeId,
      options: {
        challenge: chal.challenge,
        rp: { id: rp.rpId, name: 'ISABI Client Portal' },
        user: {
          id: u8ToB64Url(_UTF8_ENC.encode(`${tenantSlug}:${access.userId}`)),
          name: String(access.email || access.userId),
          displayName: String(access.fullName || access.email || access.userId)
        },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        timeout: 60000,
        attestation: 'none',
        excludeCredentials
      }
    });
  }

  if (action === 'register_verify') {
    const challengeId = String(body.challengeId || '').trim();
    const cred = body.credential && typeof body.credential === 'object' ? body.credential : null;
    const resp = cred && cred.response && typeof cred.response === 'object' ? cred.response : null;
    if (!challengeId || !cred || !resp) {
      return jsonResponse({ ok: false, error: 'Passkey registration challengeId and credential are required.' }, 400);
    }
    const chalRow = await consumeClientAuthChallengeAtomic(env.DB, {
      challengeId,
      tenantSlug,
      purpose: 'register',
      rpId: rp.rpId,
      origin: rp.expectedOrigin,
      callerSid: access.sessionId
    });
    if (!chalRow || String(chalRow.user_id || '') !== String(access.userId)) {
      return jsonResponse({ ok: false, error: 'Registration challenge expired or invalid.' }, 401);
    }
    const clientDataU8 = b64UrlToU8(resp.clientDataJSON);
    const attObjU8 = b64UrlToU8(resp.attestationObject);
    const rawIdU8 = b64UrlToU8(cred.rawId || cred.id);
    if (!clientDataU8 || !attObjU8 || !rawIdU8 || rawIdU8.length === 0 || rawIdU8.length > 1024) {
      return jsonResponse({ ok: false, error: 'Malformed WebAuthn registration payload.' }, 400);
    }
    let cdObj = null;
    try { cdObj = JSON.parse(_UTF8_DEC.decode(clientDataU8)); } catch (_) { cdObj = null; }
    if (!cdObj || cdObj.type !== 'webauthn.create' || cdObj.origin !== rp.expectedOrigin || cdObj.crossOrigin === true) {
      return jsonResponse({ ok: false, error: 'Passkey registration origin or ceremony mismatch.' }, 401);
    }
    if (!(await constantTimeEqual(String(cdObj.challenge || ''), String(chalRow.challenge_b64u || '')))) {
      return jsonResponse({ ok: false, error: 'Passkey registration challenge mismatch.' }, 401);
    }
    let attMap = null;
    try { attMap = decodeCborFirst(attObjU8, 0, 0).value; } catch (_) { attMap = null; }
    if (!(attMap instanceof Map)) {
      return jsonResponse({ ok: false, error: 'Invalid attestationObject structure.' }, 400);
    }
    const authDataU8 = attMap.get('authData');
    if (!(authDataU8 instanceof Uint8Array) || authDataU8.length < 55) {
      return jsonResponse({ ok: false, error: 'Missing attested credential data.' }, 400);
    }
    const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', _UTF8_ENC.encode(rp.rpId)));
    let rpOk = true;
    for (let i = 0; i < 32; i += 1) {
      if (authDataU8[i] !== rpHash[i]) { rpOk = false; break; }
    }
    if (!rpOk) return jsonResponse({ ok: false, error: 'Attestation RP ID hash mismatch.' }, 401);
    const flags = authDataU8[32];
    if ((flags & 0x01) === 0 || (flags & 0x04) === 0 || (flags & 0x40) === 0) {
      return jsonResponse({ ok: false, error: 'Passkey registration requires User Verification (UV) and attested credential data.' }, 401);
    }
    const initSignCount = (
      ((authDataU8[33] << 24) >>> 0) | (authDataU8[34] << 16) | (authDataU8[35] << 8) | authDataU8[36]
    ) >>> 0;
    const aaguidStr = formatAaguid(authDataU8.subarray(37, 53));
    const credIdLen = (authDataU8[53] << 8) | authDataU8[54];
    if (credIdLen < 1 || credIdLen > 1024 || 55 + credIdLen >= authDataU8.length) {
      return jsonResponse({ ok: false, error: 'Invalid attested credentialId length.' }, 400);
    }
    const authCredId = authDataU8.subarray(55, 55 + credIdLen);
    if (authCredId.length !== rawIdU8.length || authCredId.some((b, idx) => b !== rawIdU8[idx])) {
      return jsonResponse({ ok: false, error: 'Credential ID mismatch between authData and rawId.' }, 400);
    }
    let coseRes = null;
    try {
      coseRes = await coseMapToVerifiedSpki(decodeCborFirst(authDataU8, 55 + credIdLen, 0).value);
    } catch (_) { coseRes = null; }
    if (!coseRes || !coseRes.ok) {
      return jsonResponse({ ok: false, error: (coseRes && coseRes.error) || 'Invalid passkey public key.' }, 400);
    }
    const credIdB64u = u8ToB64Url(authCredId);
    const transportsRaw = Array.isArray(resp.transports) ? resp.transports : (Array.isArray(cred.transports) ? cred.transports : []);
    const transportsClean = transportsRaw.map(t => String(t || '').trim().slice(0, 24)).filter(Boolean).slice(0, 8);
    const deviceLabel = sanitizeDeviceLabel(body.device_label || body.deviceLabel || 'Security Device Passkey');
    const pkId = `cpk_${Date.now()}_${u8ToB64Url(crypto.getRandomValues(new Uint8Array(6)))}`;
    const nowIso = new Date().toISOString();
    try {
      const ins = await env.DB.prepare(
        `INSERT INTO client_user_passkeys (
           id, tenant_slug, user_id, credential_id, public_key_spki, alg, sign_count, transports, aaguid,
           device_label, backup_eligible, backup_state, uv_verified, created_at, last_used_at
         )
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ''
         WHERE (SELECT COUNT(*) FROM client_user_passkeys WHERE tenant_slug = ?2 AND user_id = ?3) < ?14`
      ).bind(
        pkId, tenantSlug, access.userId, credIdB64u, coseRes.spkiB64u, coseRes.alg,
        initSignCount, JSON.stringify(transportsClean), aaguidStr, deviceLabel,
        (flags & 0x08) ? 1 : 0, (flags & 0x10) ? 1 : 0, nowIso, MAX_PASSKEYS_PER_SEAT
      ).run();
      if (!ins || !ins.meta || ins.meta.changes !== 1) {
        return jsonResponse({ ok: false, error: `Maximum ${MAX_PASSKEYS_PER_SEAT} passkeys reached for this seat.` }, 400);
      }
    } catch (err) {
      if (/UNIQUE constraint failed/i.test(String((err && err.message) || err || ''))) {
        return jsonResponse({ ok: false, error: 'This passkey is already registered.' }, 409);
      }
      throw err;
    }
    return jsonResponse({
      ok: true,
      passkey: {
        id: pkId,
        alg: coseRes.alg,
        sign_count: initSignCount,
        transports: transportsClean,
        device_label: deviceLabel,
        created_at: nowIso,
        last_used_at: ''
      }
    });
  }

  return jsonResponse({ ok: false, error: 'Unsupported passkey action.' }, 400);
}

async function handleClientPinRotate(request, env, tenantSlug, access, body, parseError) {
  if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'POST required.' }, 405);
  if (access.mode !== 'client_seat') {
    return jsonResponse({ ok: false, error: 'Client PIN rotation applies only to tenant seat accounts.' }, 403);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  const fresh = await hasFreshClientStepUpReceipt(env.DB, tenantSlug, access.sessionId, access.userId);
  if (!fresh) {
    return jsonResponse({ ok: false, step_up_required: true, error: 'Complete step-up verification before changing your Access PIN.' }, 403);
  }
  const newPin = String(body.newPin || '').trim();
  if (!/^\d{4,12}$/.test(newPin)) {
    return jsonResponse({ ok: false, error: 'New Access PIN must be 4 to 12 digits.' }, 400);
  }
  const pinHash = await hashSeatPin(newPin);
  const nowIso = new Date().toISOString();
  await env.DB.prepare('UPDATE client_users SET pin_code = ?1, updated_at = ?2 WHERE id = ?3 AND tenant_slug = ?4')
    .bind(pinHash, nowIso, access.userId, tenantSlug).run();
  await clearClientStepUpReceipt(env.DB, tenantSlug, access.sessionId);
  await env.DB.prepare('DELETE FROM client_sessions WHERE tenant_slug = ?1 AND user_id = ?2 AND id != ?3')
    .bind(tenantSlug, access.userId, access.sessionId).run().catch(() => {});
  return jsonResponse({ ok: true });
}

async function listTenantSeatSummaries(db, tenantSlug) {
  await ensureClientAuthSchema(db);
  const [usersRes, totpRes, pkRes] = await Promise.all([
    db.prepare(
      'SELECT id, full_name, email, role, allowed_entities, status, last_login_at, created_at, updated_at FROM client_users WHERE tenant_slug = ?1 ORDER BY created_at ASC, email ASC'
    ).bind(tenantSlug).all(),
    db.prepare(
      "SELECT user_id FROM client_user_totp WHERE tenant_slug = ?1 AND COALESCE(secret_enc, '') != ''"
    ).bind(tenantSlug).all(),
    db.prepare(
      'SELECT user_id, COUNT(*) AS cnt FROM client_user_passkeys WHERE tenant_slug = ?1 GROUP BY user_id'
    ).bind(tenantSlug).all()
  ]);
  const totpSet = new Set((totpRes.results || []).map(r => String(r.user_id || '')));
  const pkMap = new Map((pkRes.results || []).map(r => [String(r.user_id || ''), Number(r.cnt || 0)]));
  return (usersRes.results || []).map(u => {
    const uid = String(u.id);
    return {
      id: uid,
      fullName: String(u.full_name || ''),
      email: String(u.email || ''),
      role: String(u.role || 'Viewer'),
      allowedEntities: parseAllowedEntities(u.allowed_entities),
      status: String(u.status || 'Active'),
      lastLoginAt: String(u.last_login_at || ''),
      createdAt: String(u.created_at || ''),
      totpEnrolled: totpSet.has(uid),
      passkeyCount: pkMap.get(uid) || 0
    };
  });
}

async function handleClientSeats(request, env, tenantSlug, access, body, parseError) {
  if (!isClientWorkspaceAdmin(access)) {
    return jsonResponse({ ok: false, error: 'Admin access required to manage workspace client seats.' }, 403);
  }
  await ensureClientAuthSchema(env.DB);
  const base = await loadTenantBaselineSeed(env, tenantSlug);
  const entities = (base && base.doc && Array.isArray(base.doc.entities))
    ? base.doc.entities.filter(e => e && e.country !== 'ALL' && e.key).map(e => ({
      key: String(e.key),
      name: String(e.name || e.key),
      country: String(e.country || '')
    }))
    : [];
  const validEntKeys = new Set(entities.map(e => e.key));

  if (request.method === 'GET') {
    const seats = await listTenantSeatSummaries(env.DB, tenantSlug);
    return jsonResponse({ ok: true, tenantSlug, entities, seats });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed.' }, 405);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (access.mode === 'client_seat') {
    const fresh = await hasFreshClientStepUpReceipt(env.DB, tenantSlug, access.sessionId, access.userId);
    if (!fresh) {
      return jsonResponse({ ok: false, step_up_required: true, error: 'Complete step-up verification before modifying client seats.' }, 403);
    }
  }

  const op = String(body.op || '').trim().toLowerCase();
  const nowIso = new Date().toISOString();

  if (op === 'upsert') {
    const rawId = String(body.id || '').trim().slice(0, 64);
    const fullName = String(body.fullName || '').trim().slice(0, 80);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
    const roleRaw = String(body.role || '').trim().toLowerCase();
    const roleNorm = ALLOWED_SEAT_ROLES.get(roleRaw) || '';
    const rawStatus = String(body.status || 'Active').trim();
    const statusNorm = /^suspended$/i.test(rawStatus) ? 'Suspended' : 'Active';
    const rawPin = String(body.pin || '').trim();
    const rawAllowed = Array.isArray(body.allowedEntities) ? body.allowedEntities : parseAllowedEntities(body.allowedEntities);

    if (!fullName) return jsonResponse({ ok: false, error: 'Full name is required.' }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonResponse({ ok: false, error: 'Valid email address is required.' }, 400);
    if (!roleNorm) return jsonResponse({ ok: false, error: 'Role must be Admin, Executive, Controller, or Viewer.' }, 400);
    if (!Array.isArray(rawAllowed) || !rawAllowed.length) {
      return jsonResponse({ ok: false, error: 'Select at least one entity scope.' }, 400);
    }
    let allowedStr = '';
    if (rawAllowed.includes('*')) {
      allowedStr = '*';
    } else {
      const bad = rawAllowed.filter(k => !validEntKeys.has(String(k || '').trim()));
      if (bad.length) return jsonResponse({ ok: false, error: `Unknown entity scope: ${bad[0]}` }, 400);
      allowedStr = Array.from(new Set(rawAllowed.map(k => String(k).trim()))).join(',');
    }

    const existing = rawId
      ? await env.DB.prepare('SELECT * FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1').bind(rawId, tenantSlug).first()
      : null;
    if (rawId && !existing) {
      return jsonResponse({ ok: false, error: 'Client seat not found.' }, 404);
    }
    if (existing && access.mode === 'client_seat' && String(existing.id) === String(access.userId)) {
      if (statusNorm !== 'Active' || !ADMIN_CLIENT_ROLES.test(roleNorm) || allowedStr !== '*') {
        return jsonResponse({ ok: false, error: 'You cannot suspend, demote, or restrict your own active Admin seat.' }, 400);
      }
    }
    if (!existing && !/^\d{4,12}$/.test(rawPin)) {
      return jsonResponse({ ok: false, error: 'Access PIN (4 to 12 digits) is required when provisioning a new seat.' }, 400);
    }
    if (rawPin && !/^\d{4,12}$/.test(rawPin)) {
      return jsonResponse({ ok: false, error: 'Access PIN must be 4 to 12 digits.' }, 400);
    }
    if (!existing) {
      const cntRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM client_users WHERE tenant_slug = ?1')
        .bind(tenantSlug).first();
      if (Number((cntRow && cntRow.cnt) || 0) >= MAX_SEATS_PER_TENANT) {
        return jsonResponse({ ok: false, error: 'Maximum client seat limit reached for this workspace.' }, 409);
      }
    }
    const dupRow = await env.DB.prepare(
      'SELECT id FROM client_users WHERE tenant_slug = ?1 AND lower(email) = ?2 LIMIT 1'
    ).bind(tenantSlug, email).first();
    if (dupRow && (!existing || String(dupRow.id) !== String(existing.id))) {
      return jsonResponse({ ok: false, error: 'A client seat with this email already exists in this workspace.' }, 409);
    }

    const seatId = existing ? String(existing.id) : `cu_${u8ToB64Url(crypto.getRandomValues(new Uint8Array(9))).replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
    const nextPinHash = rawPin ? await hashSeatPin(rawPin) : String(existing.pin_code || '');

    if (existing) {
      await env.DB.prepare(
        `UPDATE client_users
         SET full_name = ?1, email = ?2, pin_code = ?3, role = ?4, allowed_entities = ?5, status = ?6, updated_at = ?7
         WHERE id = ?8 AND tenant_slug = ?9`
      ).bind(fullName, email, nextPinHash, roleNorm, allowedStr, statusNorm, nowIso, seatId, tenantSlug).run();
      const changedAuth = Boolean(rawPin)
        || String(existing.role || '') !== roleNorm
        || String(existing.allowed_entities || '') !== allowedStr
        || String(existing.status || '') !== statusNorm;
      if (changedAuth) {
        await env.DB.prepare('DELETE FROM client_sessions WHERE tenant_slug = ?1 AND user_id = ?2 AND id != ?3')
          .bind(tenantSlug, seatId, String(access.sessionId || '')).run().catch(() => {});
      }
    } else {
      await env.DB.prepare(
        `INSERT INTO client_users (id, tenant_slug, full_name, email, pin_code, role, allowed_entities, status, last_login_at, created_at, updated_at, payload_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '', ?9, ?9, '{}')`
      ).bind(seatId, tenantSlug, fullName, email, nextPinHash, roleNorm, allowedStr, statusNorm, nowIso).run();
    }
    const seats = await listTenantSeatSummaries(env.DB, tenantSlug);
    return jsonResponse({ ok: true, id: seatId, tenantSlug, seats });
  }

  if (op === 'set_status') {
    const targetId = String(body.id || '').trim();
    const statusNorm = /^suspended$/i.test(String(body.status || '')) ? 'Suspended' : 'Active';
    if (!targetId) return jsonResponse({ ok: false, error: 'Seat id is required.' }, 400);
    if (access.mode === 'client_seat' && targetId === String(access.userId) && statusNorm !== 'Active') {
      return jsonResponse({ ok: false, error: 'You cannot suspend your own active Admin seat.' }, 400);
    }
    const res = await env.DB.prepare(
      'UPDATE client_users SET status = ?1, updated_at = ?2 WHERE id = ?3 AND tenant_slug = ?4'
    ).bind(statusNorm, nowIso, targetId, tenantSlug).run();
    if (!res || !res.meta || res.meta.changes !== 1) {
      return jsonResponse({ ok: false, error: 'Client seat not found.' }, 404);
    }
    if (statusNorm === 'Suspended') {
      await env.DB.prepare('DELETE FROM client_sessions WHERE tenant_slug = ?1 AND user_id = ?2')
        .bind(tenantSlug, targetId).run().catch(() => {});
    }
    const seats = await listTenantSeatSummaries(env.DB, tenantSlug);
    return jsonResponse({ ok: true, tenantSlug, seats });
  }

  if (op === 'reset_mfa') {
    const targetId = String(body.id || '').trim();
    if (!targetId) return jsonResponse({ ok: false, error: 'Seat id is required.' }, 400);
    const exists = await env.DB.prepare('SELECT id FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1')
      .bind(targetId, tenantSlug).first();
    if (!exists) return jsonResponse({ ok: false, error: 'Client seat not found.' }, 404);
    await Promise.all([
      env.DB.prepare('DELETE FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2').bind(tenantSlug, targetId).run(),
      env.DB.prepare('DELETE FROM client_user_passkeys WHERE tenant_slug = ?1 AND user_id = ?2').bind(tenantSlug, targetId).run(),
      env.DB.prepare('DELETE FROM client_sessions WHERE tenant_slug = ?1 AND user_id = ?2 AND id != ?3')
        .bind(tenantSlug, targetId, String(access.sessionId || '')).run().catch(() => {})
    ]);
    const seats = await listTenantSeatSummaries(env.DB, tenantSlug);
    return jsonResponse({ ok: true, tenantSlug, seats });
  }

  return jsonResponse({ ok: false, error: 'Unsupported seat management operation.' }, 400);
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
  const ctx = await resolveClientRequestContext(request, env, url);
  if (ctx.forged) {
    return jsonResponse({ ok: false, error: 'Invalid tenant proxy signature.' }, 403);
  }
  if (ctx.onSubdomain && ctx.proxySlug !== tenantSlug) {
    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }
  if (request.headers.get('X-ISABI-Demo') === '1') {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  const action = parts.slice(2).join('/').toLowerCase();

  if (action === 'auth/login' && request.method === 'POST') {
    return handleClientLogin(request, env, tenantSlug, url, body, parseError, ctx);
  }
  if (action === 'auth/totp/verify-login' && request.method === 'POST') {
    return handleClientTotpVerifyLogin(request, env, tenantSlug, url, body, parseError, ctx);
  }
  if (action === 'auth/handoff' && request.method === 'POST') {
    return handleClientHandoffRedeem(request, env, tenantSlug, url, body, parseError, ctx);
  }
  if (action === 'auth/owner-launch' && request.method === 'POST') {
    return handleClientOwnerLaunchRedeem(request, env, tenantSlug, url, body, parseError, ctx);
  }
  if (action === 'auth/passkeys' && request.method === 'POST') {
    const pkAct = String((body && body.action) || '').trim().toLowerCase();
    if (pkAct === 'login_options' || pkAct === 'login_verify') {
      return handleClientPasskeys(request, env, tenantSlug, null, url, body, parseError, ctx);
    }
  }
  if (action === 'auth/logout' && request.method === 'POST') {
    return handleClientLogout(request, env, tenantSlug, url, ctx);
  }
  if (action === 'auth/me' && request.method === 'GET') {
    const access = await extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession, ctx);
    if (!access.ok) {
      if (access.crossTenant) {
        return jsonResponse({ ok: false, authenticated: false, tenantSlug, error: access.error }, 403);
      }
      return jsonResponse({ ok: true, authenticated: false, tenantSlug, access: null });
    }
    return jsonResponse({ ok: true, authenticated: true, tenantSlug, access: publicAccessInfo(access) });
  }

  const access = await extractAndVerifyClientAccess(request, env, tenantSlug, ownerSession, ctx);
  if (!access.ok) {
    return jsonResponse({ ok: false, error: access.error || 'Authentication required.' }, access.status || 401);
  }

  // Combined financial attachments must never pass through public static assets or a country-scoped seat.
  if (request.method === 'GET' && (action === 'review/report' || action === 'review/register')) {
    if (!canDownloadReviews(access)) {
      return jsonResponse({ ok: false, error: 'Workspace administrator required.' }, 403);
    }
    const baseline = await loadTenantBaselineSeed(env, tenantSlug);
    const entry = reviewEntry(baseline?.doc, action.split('/')[1]);
    const missing = () => jsonResponse({ ok: false, error: 'Review file unavailable.' }, 404);
    if (!env.BUCKET || !entry) return missing();
    const limit = 5 * 1024 * 1024;
    let bytes;
    try {
      const file = await env.BUCKET.get(`clients/${tenantSlug}/reviews/${entry.date}/${entry.sha}/${entry.name}`);
      if (!file || file.size > limit) return missing();
      bytes = await file.arrayBuffer();
    } catch (_) {
      return missing();
    }
    if (!bytes.byteLength || bytes.byteLength > limit
        || await sha256BytesHex(new Uint8Array(bytes)) !== entry.sha) return missing();
    return new Response(bytes, { headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${entry.name}"`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Robots-Tag': 'noindex, nofollow',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store'
    } });
  }
  if (action === 'snapshot' && request.method === 'GET') {
    return handleClientSnapshotGet(request, env, tenantSlug, access);
  }
  if (action === 'snapshot/detail' && request.method === 'GET') {
    return handleClientSnapshotDetailGet(request, env, tenantSlug, access);
  }
  if (action === 'presets') {
    return handleClientPresets(request, env, tenantSlug, access, body, parseError, ctx.effectiveUrl);
  }
  if (action === 'pins') {
    return handleClientPins(request, env, tenantSlug, access, body, parseError, ctx.effectiveUrl);
  }
  if (action === 'workbook') {
    return handleClientWorkbook(request, env, tenantSlug, access, rawBytes, body, parseError);
  }
  if (action === 'aggregators') {
    return handleClientAggregators(request, env, tenantSlug, access, rawBytes, body, parseError, url);
  }
  if (action === 'aggregators/claims') {
    return handleClientAggregators(request, env, tenantSlug, access, rawBytes, body, parseError, url, 'claims');
  }
  if (action === 'advisory/notes') {
    return handleClientAdvisoryNotes(request, env, tenantSlug, access, body, parseError, ctx);
  }
  if (action === 'actions') {
    return handleClientActions(request, env, tenantSlug, access, body, parseError, ctx);
  }
  if (action === 'auth/step-up') {
    return handleClientStepUp(request, env, tenantSlug, access, body, parseError, ctx);
  }
  if (action === 'auth/totp') {
    return handleClientTotpManage(request, env, tenantSlug, access, body, parseError);
  }
  if (action === 'auth/passkeys') {
    return handleClientPasskeys(request, env, tenantSlug, access, url, body, parseError, ctx);
  }
  if (action === 'auth/pin') {
    return handleClientPinRotate(request, env, tenantSlug, access, body, parseError);
  }
  if (action === 'seats') {
    return handleClientSeats(request, env, tenantSlug, access, body, parseError);
  }
  if (action === 'billing' && request.method === 'GET') {
    return proxyBillingUpstream(request, env, {
      method: 'GET',
      targetPath: `/api/billing/portal/${encodeURIComponent(tenantSlug)}`,
      search: '',
      actor: 'client_portal',
      userId: String(access.userId || ''),
      tenantSlug,
      stepUpOk: false,
    });
  }

  return jsonResponse({ ok: false, error: 'Not found' }, 404);
}

export async function handleUnifiedClientAuthApi(request, env, parts, url, body, parseError) {
  if (!Array.isArray(parts) || parts.length !== 2 || parts[0] !== 'client-auth') {
    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'POST required.' }, 405);
  }
  if (request.headers.get('X-ISABI-Demo') === '1') {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
  }
  if (!env || !env.DB) {
    return jsonResponse({ ok: false, error: 'Database unavailable.' }, 503);
  }
  const ctx = await resolveClientRequestContext(request, env, url);
  if (ctx.forged) {
    return jsonResponse({ ok: false, error: 'Invalid tenant proxy signature.' }, 403);
  }
  if (ctx.onSubdomain) {
    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }
  if (!isSameOriginCookieMutation(request, env)) {
    return jsonResponse({ ok: false, error: 'Cross-origin request rejected.' }, 403);
  }
  await ensureClientAuthSchema(env.DB);
  const sub = String(parts[1] || '').trim().toLowerCase();
  const ipHash = await hashClientIp(request);

  if (sub === 'login') {
    const email = String(body.email || '').trim().toLowerCase();
    const pin = String(body.pin || '').trim();
    const requestedSlug = String(body.tenantSlug || '').trim().toLowerCase();
    if (!email || !pin) {
      return jsonResponse({ ok: false, error: 'Email and Access PIN are required.' }, 400);
    }
    const emailHash = (await sha256Hex('unified:' + email)).slice(0, 16);
    const [rlIp, rlEm] = await Promise.all([
      checkD1RateLimit(env, `client-uni-ip:${ipHash}`, 20, 300, { failClosed: true }),
      checkD1RateLimit(env, `client-uni-em:${emailHash}`, 10, 300, { failClosed: true })
    ]);
    if (!rlIp.allowed || !rlEm.allowed) {
      return jsonResponse({ ok: false, rate_limited: true, error: 'Too many failed sign-in attempts. Please wait 5 minutes.' }, 429, { 'Retry-After': '300' });
    }

    const clientRowsRes = await env.DB.prepare(
      `SELECT cu.*, ct.client_name, ct.vertical
       FROM client_users cu
       JOIN client_tenants ct ON ct.tenant_slug = cu.tenant_slug
       WHERE lower(cu.email) = ?1`
    ).bind(email).all().catch(() => ({ results: [] }));
    const activeClientRows = (clientRowsRes.results || []).filter(r => String(r.status || 'Active').trim().toLowerCase() === 'active');

    const staffRow = await env.DB.prepare(
      'SELECT id, email, pin_code, status FROM users WHERE lower(email) = ?1 LIMIT 1'
    ).bind(email).first().catch(() => null);
    const activeStaffRow = (staffRow && String(staffRow.status || 'Active').trim().toLowerCase() === 'active') ? staffRow : null;

    const matchedClients = [];
    let didVerify = false;
    const nowIso = new Date().toISOString();
    for (const r of activeClientRows) {
      didVerify = true;
      const pRes = await verifySeatPin(pin, r.pin_code || '');
      if (pRes.ok) {
        if (pRes.needsUpgrade) {
          const newHash = await hashSeatPin(pin);
          await env.DB.prepare('UPDATE client_users SET pin_code = ?1, updated_at = ?2 WHERE id = ?3 AND tenant_slug = ?4')
            .bind(newHash, nowIso, String(r.id), String(r.tenant_slug)).run().catch(() => {});
        }
        matchedClients.push(r);
      }
    }

    let staffMatched = false;
    if (!matchedClients.length && activeStaffRow) {
      didVerify = true;
      const sRes = await verifySeatPin(pin, activeStaffRow.pin_code || '');
      if (sRes.ok) staffMatched = true;
    }

    if (!didVerify) {
      await verifySeatPin(pin, DUMMY_PBKDF2_HASH);
    }

    if (!matchedClients.length && !staffMatched) {
      return jsonResponse({ ok: false, error: 'Invalid email or Access PIN.' }, 401);
    }

    if (!matchedClients.length && staffMatched) {
      return jsonResponse({
        ok: true,
        target: 'command_center',
        redirectUrl: '/app/'
      });
    }

    let picked = null;
    if (matchedClients.length > 1) {
      if (requestedSlug) {
        picked = matchedClients.find(m => String(m.tenant_slug || '').trim().toLowerCase() === requestedSlug) || null;
      }
      if (!picked) {
        return jsonResponse({
          ok: true,
          chooseWorkspace: true,
          workspaces: matchedClients.map(m => ({
            tenantSlug: String(m.tenant_slug || '').trim().toLowerCase(),
            clientName: String(m.client_name || formatTenantDisplayFromSlug(m.tenant_slug)),
            vertical: String(m.vertical || '')
          }))
        });
      }
    } else {
      picked = matchedClients[0];
    }

    const pickedSlug = String(picked.tenant_slug || '').trim().toLowerCase();
    const totpRow = await env.DB.prepare(
      'SELECT secret_enc FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2 LIMIT 1'
    ).bind(pickedSlug, String(picked.id)).first();
    if (totpRow && String(totpRow.secret_enc || '').trim()) {
      const chal = await createClientAuthChallenge(env.DB, {
        tenantSlug: pickedSlug,
        purpose: 'unified_totp_login',
        userId: String(picked.id),
        rpId: ipHash,
        ttlMs: CLIENT_TOTP_LOGIN_TTL_MS
      });
      return jsonResponse({
        ok: true,
        totpRequired: true,
        tenantSlug: pickedSlug,
        challengeId: chal.challengeId,
        challengeToken: chal.challenge
      });
    }

    const handoffTicket = await mintClientHandoffTicket(env.DB, {
      tenantSlug: pickedSlug,
      userId: String(picked.id),
      ipHash
    });
    return jsonResponse({
      ok: true,
      tenantSlug: pickedSlug,
      redirectUrl: buildTenantTargetUrl(url, pickedSlug, { handoff: handoffTicket })
    });
  }

  if (sub === 'totp-verify') {
    const rlIp = await checkD1RateLimit(env, `client-uni-totp-ip:${ipHash}`, 15, 300, { failClosed: true });
    if (!rlIp.allowed) {
      return jsonResponse({ ok: false, rate_limited: true, error: 'Too many verification attempts. Please wait 5 minutes.' }, 429, { 'Retry-After': '300' });
    }
    const challengeId = String(body.challengeId || '').trim();
    const challengeToken = String(body.challengeToken || '').trim();
    const code = String(body.code || '').replace(/\s+/g, '');
    if (!challengeId || !challengeToken || !/^\d{6}$/.test(code)) {
      return jsonResponse({ ok: false, error: 'Valid verification challenge and 6-digit code are required.' }, 400);
    }
    const nowMs = Date.now();
    const chalRow = await env.DB.prepare(
      `SELECT * FROM client_auth_challenges
       WHERE id = ?1 AND purpose = 'unified_totp_login' AND consumed_at = '' AND expires_at_ms >= ?2
       LIMIT 1`
    ).bind(challengeId, nowMs).first();
    if (!chalRow || !(await constantTimeEqual(challengeToken, String(chalRow.challenge_b64u || '')))) {
      return jsonResponse({ ok: false, error: 'Authenticator challenge expired or invalid.' }, 401);
    }
    const tenantSlug = String(chalRow.tenant_slug || '').trim().toLowerCase();
    const userId = String(chalRow.user_id || '').trim();
    const rlSeat = await checkD1RateLimit(env, `client-totp-seat:${tenantSlug}:${userId}`, 5, 900, { failClosed: true });
    if (!rlSeat.allowed) {
      await env.DB.prepare('UPDATE client_auth_challenges SET consumed_at = ?1 WHERE id = ?2')
        .bind(new Date(nowMs).toISOString(), challengeId).run().catch(() => {});
      return jsonResponse({ ok: false, rate_limited: true, error: 'Too many invalid Authenticator codes. Sign-in locked for 15 minutes.' }, 429, { 'Retry-After': '900' });
    }
    const uRow = await env.DB.prepare(
      'SELECT * FROM client_users WHERE id = ?1 AND tenant_slug = ?2 LIMIT 1'
    ).bind(userId, tenantSlug).first();
    if (!uRow || String(uRow.status || 'Active').trim().toLowerCase() !== 'active') {
      return jsonResponse({ ok: false, error: 'Client account is inactive or revoked.' }, 403);
    }
    const totpRow = await env.DB.prepare(
      'SELECT * FROM client_user_totp WHERE tenant_slug = ?1 AND user_id = ?2 LIMIT 1'
    ).bind(tenantSlug, userId).first();
    const secretB32 = totpRow && totpRow.secret_enc ? await decryptClientTotpSecret(env, tenantSlug, userId, totpRow.secret_enc) : '';
    if (!secretB32) {
      return jsonResponse({ ok: false, error: 'Authenticator is not configured for this seat.' }, 401);
    }
    const ver = await verifyTotpWindow(secretB32, code, {
      algorithm: totpRow.algorithm || 'SHA-1',
      digits: Number(totpRow.digits || 6),
      period: Number(totpRow.period || 30),
      lastUsedStep: Number(totpRow.last_used_step || 0),
      nowMs
    });
    if (!ver.ok) {
      return jsonResponse({
        ok: false,
        error: ver.replayed ? 'This 6-digit code was already used. Wait for the next code.' : 'Invalid 6-digit Authenticator code.'
      }, 401);
    }
    const nowIso = new Date(nowMs).toISOString();
    const burnRes = await env.DB.prepare(
      'UPDATE client_user_totp SET last_used_step = ?1, last_used_at = ?2 WHERE tenant_slug = ?3 AND user_id = ?4 AND last_used_step < ?1'
    ).bind(ver.matchedStep, nowIso, tenantSlug, userId).run();
    if (!burnRes || !burnRes.meta || burnRes.meta.changes !== 1) {
      return jsonResponse({ ok: false, error: 'This 6-digit code was already used. Wait for the next code.' }, 401);
    }
    const chalRes = await env.DB.prepare(
      "UPDATE client_auth_challenges SET consumed_at = ?1 WHERE id = ?2 AND consumed_at = ''"
    ).bind(nowIso, challengeId).run();
    if (!chalRes || !chalRes.meta || chalRes.meta.changes !== 1) {
      return jsonResponse({ ok: false, error: 'Authenticator challenge already consumed.' }, 401);
    }
    const handoffTicket = await mintClientHandoffTicket(env.DB, {
      tenantSlug,
      userId,
      ipHash
    });
    return jsonResponse({
      ok: true,
      tenantSlug,
      redirectUrl: buildTenantTargetUrl(url, tenantSlug, { handoff: handoffTicket })
    });
  }

  if (sub === 'passkeys') {
    const rp = resolveWebAuthnRp(request, url);
    if (!rp.ok) return jsonResponse({ ok: false, error: rp.error }, rp.status || 400);
    const pkAct = String(body.action || '').trim().toLowerCase();
    if (pkAct === 'login_options') {
      const rl = await checkD1RateLimit(env, `client-uni-pk-opt:${ipHash}`, 20, 300, { failClosed: true });
      if (!rl.allowed) return jsonResponse({ ok: false, rate_limited: true, error: 'Too many passkey requests. Please wait.' }, 429);
      const chal = await createClientAuthChallenge(env.DB, {
        tenantSlug: '__unified__',
        purpose: 'unified_passkey_login',
        rpId: rp.rpId,
        origin: rp.expectedOrigin,
        ttlMs: CLIENT_PASSKEY_CHAL_TTL_MS
      });
      return jsonResponse({
        ok: true,
        challengeId: chal.challengeId,
        options: {
          challenge: chal.challenge,
          rpId: rp.rpId,
          allowCredentials: [],
          userVerification: 'required',
          timeout: 60000
        }
      });
    }
    if (pkAct === 'login_verify') {
      const rl = await checkD1RateLimit(env, `client-uni-pk-ver:${ipHash}`, 15, 300, { failClosed: true });
      if (!rl.allowed) return jsonResponse({ ok: false, rate_limited: true, error: 'Too many passkey sign-in attempts. Please wait.' }, 429);
      const ver = await verifyClientPasskeyAssertion(env, {
        challengeId: String(body.challengeId || '').trim(),
        challengeTenantSlug: '__unified__',
        challengePurpose: 'unified_passkey_login',
        rp,
        cred: body.credential && typeof body.credential === 'object' ? body.credential : null,
        restrictTenantSlug: ''
      });
      if (!ver.ok) {
        const out = { ok: false, error: ver.error };
        if (ver.code) out.code = ver.code;
        return jsonResponse(out, ver.status || 401);
      }
      const handoffTicket = await mintClientHandoffTicket(env.DB, {
        tenantSlug: ver.tenantSlug,
        userId: String(ver.uRow.id),
        ipHash
      });
      return jsonResponse({
        ok: true,
        tenantSlug: ver.tenantSlug,
        redirectUrl: buildTenantTargetUrl(url, ver.tenantSlug, { handoff: handoffTicket })
      });
    }
  }

  return jsonResponse({ ok: false, error: 'Not found' }, 404);
}

export async function handleOwnerClientsApi(request, env, parts, url, ownerSession, body, parseError) {
  if (!Array.isArray(parts) || parts[0] !== 'owner_clients') {
    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }
  if (request.headers.get('X-ISABI-Demo') === '1') {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (!ownerSession) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  const ownerInfo = await verifyPlatformOwnerD1Active(request, env, ownerSession);
  if (!ownerInfo) {
    return jsonResponse({ ok: false, error: 'Client workspaces launcher is restricted to Platform Owner seats.' }, 403);
  }
  if (!isSameOriginCookieMutation(request, env)) {
    return jsonResponse({ ok: false, error: 'Cross-origin request rejected.' }, 403);
  }
  await ensureClientAuthSchema(env.DB);

  if (request.method === 'GET' && parts.length === 1) {
    const tRes = await env.DB.prepare(
      'SELECT tenant_slug, client_name, vertical, schema_version, updated_at FROM client_tenants ORDER BY tenant_slug ASC'
    ).all();
    const uRes = await env.DB.prepare(
      'SELECT tenant_slug, role, status FROM client_users'
    ).all().catch(() => ({ results: [] }));
    const wRes = await env.DB.prepare(
      'SELECT tenant_slug, file_name, as_of, uploaded_at FROM client_workbooks'
    ).all().catch(() => ({ results: [] }));
    const invRes = await env.DB.prepare(
      "SELECT tenant_slug, COUNT(*) AS cnt FROM client_invoices WHERE tenant_slug != '' GROUP BY tenant_slug"
    ).all().catch(() => ({ results: [] }));

    const seatStats = new Map();
    for (const u of (uRes.results || [])) {
      const slug = String(u.tenant_slug || '').trim().toLowerCase();
      if (!slug) continue;
      const cur = seatStats.get(slug) || { activeSeats: 0, totalSeats: 0, adminSeats: 0 };
      cur.totalSeats += 1;
      const active = String(u.status || 'Active').trim().toLowerCase() === 'active';
      if (active) {
        cur.activeSeats += 1;
        if (ADMIN_CLIENT_ROLES.test(String(u.role || '').trim())) {
          cur.adminSeats += 1;
        }
      }
      seatStats.set(slug, cur);
    }
    const wbMap = new Map();
    for (const w of (wRes.results || [])) {
      const slug = String(w.tenant_slug || '').trim().toLowerCase();
      if (slug) wbMap.set(slug, w);
    }
    const invMap = new Map();
    for (const ir of (invRes.results || [])) {
      const slug = String(ir.tenant_slug || '').trim().toLowerCase();
      if (slug) invMap.set(slug, Number(ir.cnt || 0));
    }

    const tenants = (tRes.results || []).map(t => {
      const slug = String(t.tenant_slug || '').trim().toLowerCase();
      const ss = seatStats.get(slug) || { activeSeats: 0, totalSeats: 0, adminSeats: 0 };
      const wb = wbMap.get(slug) || null;
      const invCnt = invMap.get(slug) || 0;
      return {
        tenantSlug: slug,
        clientName: String(t.client_name || formatTenantDisplayFromSlug(slug)),
        vertical: String(t.vertical || ''),
        schemaVersion: Number(t.schema_version || 1),
        updatedAt: String(t.updated_at || ''),
        activeSeats: ss.activeSeats,
        totalSeats: ss.totalSeats,
        adminSeats: ss.adminSeats,
        hasOverlayWorkbook: Boolean(wb),
        workbookFileName: wb ? String(wb.file_name || '') : '',
        workbookAsOf: wb ? String(wb.as_of || '') : '',
        workbookUpdatedAt: wb ? String(wb.uploaded_at || '') : '',
        invoiceCount: invCnt,
        subdomainUrl: isDnsSafeTenantSlug(slug) ? `https://${slug}.isabisystems.com/` : '',
        pathUrl: `/app/client/${encodeURIComponent(slug)}`
      };
    });
    tenants.sort((a, b) => (
      ((b.activeSeats + b.invoiceCount) - (a.activeSeats + a.invoiceCount))
      || a.clientName.localeCompare(b.clientName)
    ));
    return jsonResponse({ ok: true, tenants });
  }

  if (request.method === 'POST' && parts.length === 1) {
    if (parseError || !body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, code: 'invalid_json', error: 'Malformed JSON body.' }, 400);
    }
    const act = String(body.action || '').trim().toLowerCase();
    if (act === 'launch_ticket') {
      const tenantSlug = String(body.tenantSlug || '').trim().toLowerCase();
      if (!isValidClientSlug(tenantSlug)) {
        return jsonResponse({ ok: false, error: 'Invalid workspace identifier.' }, 400);
      }
      const tRow = await env.DB.prepare('SELECT tenant_slug FROM client_tenants WHERE tenant_slug = ?1 LIMIT 1')
        .bind(tenantSlug).first();
      if (!tRow) {
        return jsonResponse({ ok: false, error: 'Client workspace not found.' }, 404);
      }
      const target = String(body.target || '').trim().toLowerCase() === 'seats' ? 'seats' : 'overview';
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const rawTicket = `cplt1_${u8ToB64Url(crypto.getRandomValues(new Uint8Array(24)))}`;
      const ticketHash = await sha256Hex('isabi-cplt1:' + rawTicket);
      const id = `col_${nowMs}_${u8ToB64Url(crypto.getRandomValues(new Uint8Array(8)))}`;
      await env.DB.prepare('DELETE FROM client_auth_challenges WHERE expires_at_ms < ?1').bind(nowMs - 60000).run().catch(() => {});
      await env.DB.prepare(
        `INSERT INTO client_auth_challenges (
           id, tenant_slug, purpose, user_id, caller_sid, challenge_b64u, rp_id, origin, expires_at_ms, consumed_at, created_at
         ) VALUES (?1, ?2, 'owner_launch', ?3, ?4, ?5, '', '', ?6, '', ?7)`
      ).bind(id, tenantSlug, ownerInfo.userId, ownerInfo.ownerSid, ticketHash, nowMs + CLIENT_HANDOFF_TTL_MS, nowIso).run();
      return jsonResponse({
        ok: true,
        tenantSlug,
        launchUrl: buildTenantTargetUrl(url, tenantSlug, {
          owner_launch: rawTicket,
          hash: target === 'seats' ? 'seats' : ''
        })
      });
    }
  }

  return jsonResponse({ ok: false, error: 'Not found' }, 404);
}
