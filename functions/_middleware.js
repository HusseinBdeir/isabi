// functions/_middleware.js - Direct 200 OK emergency Service Worker reset endpoints (bypasses Cloudflare Pages 308 .html strip)
import { DEPLOYED_SHELL_VER } from './_lib/deployed_shell.js';
import { buildClientPortalHtml, buildTenantWebManifestResponse, parseClientPortalRoute } from './_lib/client_portal.js';
import { verifyTrustedTenantProxyHost } from './_lib/security.js';

function buildResetHtml(isApp, isLegacyHost, opts = {}) {
  const onSubdomain = Boolean(opts && opts.onSubdomain);
  const title = isApp ? 'Resetting ISABI Command Center Cache...' : 'Resetting ISABI Systems Cache...';
  const sub = isApp ? 'Preserving local database records and redirecting...' : 'Preserving local settings and redirecting...';
  const iconPrefix = onSubdomain ? '/' : (isApp ? '/app/' : '/');
  const redirectTarget = onSubdomain ? '/' : ((isLegacyHost ? 'https://isabisystems.com' : '') + (isApp ? '/app/' : '/'));
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <link rel="icon" href="${iconPrefix}icon.svg?v=${DEPLOYED_SHELL_VER}" type="image/svg+xml" sizes="any">
  <link rel="icon" href="${iconPrefix}icon-dark.svg?v=${DEPLOYED_SHELL_VER}" type="image/svg+xml" sizes="any" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="${iconPrefix}icon.svg?v=${DEPLOYED_SHELL_VER}" type="image/svg+xml" sizes="any" media="(prefers-color-scheme: light)">
  <link rel="shortcut icon" href="${iconPrefix}favicon.ico?v=${DEPLOYED_SHELL_VER}">
  <link rel="icon" href="${iconPrefix}favicon-dark.ico?v=${DEPLOYED_SHELL_VER}" sizes="256x256 128x128 64x64 48x48 32x32 16x16" media="(prefers-color-scheme: dark)">
  <link rel="icon" href="${iconPrefix}favicon.ico?v=${DEPLOYED_SHELL_VER}" sizes="256x256 128x128 64x64 48x48 32x32 16x16" media="(prefers-color-scheme: light)">
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; background: #FAF9F6; color: #281D15; display: grid; place-items: center; height: 100vh; }
    .card { padding: 24px 32px; background: #FCF9F2; border: 1px solid #C4913A; border-radius: 12px; text-align: center; box-shadow: 0 10px 28px rgba(40, 29, 21, 0.08); }
    p { color: #4A3628; margin-bottom: 0; }
  </style>
</head>
<body>
  <div class="card">
    <h3>Clearing Service Worker &amp; Cache...</h3>
    <p id="status">${sub}</p>
  </div>
  <script>
    (async function() {
      try {
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          for (const r of regs) await r.unregister();
        }
        if ('caches' in window) {
          const keys = await caches.keys();
          for (const k of keys) await caches.delete(k);
        }
      } catch (e) {}
      location.replace('${redirectTarget}' + ((function() {
        try {
          if (${onSubdomain ? 'true' : 'false'}) return '?';
          var qs = new URLSearchParams(location.search);
          var c = (qs.get('client') || '').trim().toLowerCase();
          if (${isApp ? 'true' : 'false'} && /^[a-z0-9][a-z0-9_-]{1,39}$/.test(c)) {
            return 'client/' + encodeURIComponent(c) + '?';
          }
          var k = qs.get('kiosk');
          return (${isApp ? 'true' : 'false'} && /^(attendance|sales|raw|fuel|plant)$/i.test(k || ''))
            ? '?kiosk=' + encodeURIComponent(String(k).toLowerCase()) + '&'
            : '?';
        } catch (_) { return '?'; }
      })()) + 'reset=' + Date.now());
    })();
  </script>
</body>
</html>
`;
}

const SHOWCASE_404_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const SHOWCASE_SHELL_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const APP_SHELL_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com; media-src 'self' data: blob: mediastream:; connect-src 'self' data: blob: https://nominatim.openstreetmap.org https://router.project-osrm.org https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function buildLegacyHostSwMigrationScript() {
  return `// Legacy host Service Worker clean migration to https://isabisystems.com
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try { await self.clients.claim(); } catch (_) {}
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    } catch (_) {}
    try {
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) {
        try { await client.navigate(client.url); } catch (_) {}
      }
    } catch (_) {}
    try { await self.registration.unregister(); } catch (_) {}
  })());
});
`;
}

function isBlockedInternalPath(pathname) {
  const p = String(pathname || '').toLowerCase();
  if (
    p === '/wrangler.toml' ||
    p === '/app/server.py' ||
    p === '/app/js/seed_data.js' ||
    p === '/app/js/seed_core.json' ||
    p === '/app/js/seed_records.json' ||
    p === '/app/js/seed_industries.json' ||
    p.startsWith('/build/') ||
    p === '/build' ||
    p.startsWith('/functions/') ||
    p === '/functions' ||
    p.startsWith('/migrations/') ||
    p === '/migrations' ||
    p.startsWith('/exports/') ||
    p === '/exports' ||
    p.startsWith('/data/') ||
    p === '/data' ||
    p.startsWith('/app/data/') ||
    p === '/app/data'
  ) {
    return true;
  }
  return false;
}

function resolveLegacyIsabiPath(pathname) {
  const p = String(pathname || '');
  const pl = p.toLowerCase();
  if (pl === '/isabi/app' || pl === '/isabi/app/') return '/app/';
  if (pl.startsWith('/isabi/app/')) {
    const rest = p.slice('/isabi/app/'.length).replace(/^[\/\\]+/, '');
    return '/app/' + rest;
  }
  if (pl === '/isabi' || pl.startsWith('/isabi/')) return '/';
  return null;
}

export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const p = url.pathname;
  // Use only the routed HTTP Host / URL hostname (never trust client-supplied X-Forwarded-Host)
  const rawHostHdr = String(request.headers.get('host') || url.hostname || '').trim().toLowerCase();
  const rawHost = (rawHostHdr.startsWith('[') && rawHostHdr.includes(']')
    ? rawHostHdr.slice(0, rawHostHdr.indexOf(']') + 1)
    : rawHostHdr.split(':')[0]).replace(/\.+$/, '');

  if (isBlockedInternalPath(p)) {
    return new Response(request.method === 'HEAD' ? null : 'Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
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

  const pLower = p.toLowerCase();
  const tenantProxy = await verifyTrustedTenantProxyHost(request, context.env);
  if (tenantProxy && tenantProxy.forged) {
    return new Response(request.method === 'HEAD' ? null : 'Forbidden', {
      status: 403,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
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
  if (tenantProxy && tenantProxy.ok) {
    let tenantExists = false;
    try {
      if (context.env && context.env.DB) {
        const trow = await context.env.DB.prepare('SELECT tenant_slug FROM client_tenants WHERE tenant_slug = ?1 LIMIT 1')
          .bind(tenantProxy.tenantSlug).first();
        tenantExists = Boolean(trow && trow.tenant_slug);
      }
    } catch (_) {
      tenantExists = false;
    }
    if (!tenantExists) {
      return new Response(request.method === 'HEAD' ? null : 'Not Found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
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
    const subPrefix = '/app/client/' + tenantProxy.tenantSlug;
    if ((request.method === 'GET' || request.method === 'HEAD') && (pLower === subPrefix || pLower === subPrefix + '/')) {
      return new Response(null, {
        status: 301,
        headers: {
          'Location': tenantProxy.publicOrigin + '/' + (url.search || ''),
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
          'Referrer-Policy': 'no-referrer',
          'X-ISABI-Edge': '1'
        }
      });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && (pLower === '/' || pLower === '/index.html')) {
      const hasTicketParam = url.searchParams.has('handoff') || url.searchParams.has('owner_launch');
      const hdrs = new Headers({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy': APP_SHELL_CSP,
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': hasTicketParam ? 'no-referrer' : 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(self), bluetooth=(self), usb=(), payment=()',
        'X-ISABI-Edge': '1'
      });
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers: hdrs });
      const html = buildClientPortalHtml(DEPLOYED_SHELL_VER, tenantProxy.tenantSlug, '/app/', { onSubdomain: true });
      return new Response(html, { status: 200, headers: hdrs });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && (pLower === '/manifest.json' || pLower === '/app/manifest.json')) {
      const mRes = buildTenantWebManifestResponse(DEPLOYED_SHELL_VER, tenantProxy.tenantSlug, { onSubdomain: true });
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers: mRes.headers });
      return mRes;
    }
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      (pLower === '/reset' || pLower === '/reset.html' || pLower === '/app/reset' || pLower === '/app/reset.html')
    ) {
      const html = buildResetHtml(true, false, { onSubdomain: true });
      return new Response(request.method === 'HEAD' ? null : html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
          'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(self)',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'X-ISABI-Edge': '1'
        }
      });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && pLower === '/robots.txt') {
      return new Response(request.method === 'HEAD' ? null : 'User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
          'X-ISABI-Edge': '1'
        }
      });
    }
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      (pLower === '/favicon.ico' || pLower === '/favicon-dark.ico' || pLower === '/icon.svg' || pLower === '/icon-dark.svg'
        || pLower === '/icon-180.png' || pLower === '/icon-192.png' || pLower === '/icon-512.png'
        || pLower === '/icon-512-maskable.png')
    ) {
      const fetchAsset = req => (context.env && context.env.ASSETS ? context.env.ASSETS.fetch(req) : context.next(req));
      const assetRes = await fetchAsset(new Request(new URL('/app' + pLower + (url.search || ''), url.origin), { method: request.method }));
      if (assetRes && assetRes.status === 200) {
        const hdrs = new Headers(assetRes.headers);
        hdrs.set('X-Robots-Tag', 'noindex, nofollow');
        hdrs.set('X-Content-Type-Options', 'nosniff');
        hdrs.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
        return new Response(request.method === 'HEAD' ? null : assetRes.body, { status: 200, headers: hdrs });
      }
    }
    const isAllowedSubdomainAsset = (request.method === 'GET' || request.method === 'HEAD') && (
      pLower.startsWith('/app/css/') || pLower.startsWith('/app/js/') || pLower.startsWith('/app/vendor/')
      || pLower.startsWith('/app/icon') || pLower === '/app/favicon.ico' || pLower === '/app/favicon-dark.ico'
    );
    const isAllowedSubdomainApi = pLower.startsWith('/app/api/client/' + tenantProxy.tenantSlug + '/');
    if (!isAllowedSubdomainAsset && !isAllowedSubdomainApi) {
      return new Response(request.method === 'HEAD' ? null : 'Not Found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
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
    const subRes = await context.next();
    if (!subRes || subRes.status === 101) return subRes;
    const subHdrs = new Headers(subRes.headers);
    subHdrs.set('X-Robots-Tag', 'noindex, nofollow');
    if (isAllowedSubdomainAsset && subRes.status === 200 && /^\/app\/(?:js|css)\/[a-z0-9_-]+\.[0-9a-f]{10}\.(?:js|css)$/i.test(pLower)) {
      subHdrs.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    const nullBody = subRes.status === 204 || subRes.status === 205 || subRes.status === 304;
    return new Response(nullBody ? null : subRes.body, { status: subRes.status, statusText: subRes.statusText, headers: subHdrs });
  }
  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    (rawHost === 'isabi-systems.pages.dev' || rawHost === 'www.isabisystems.com') &&
    (pLower === '/sw.js' || pLower === '/app/sw.js')
  ) {
    const swJs = buildLegacyHostSwMigrationScript();
    return new Response(request.method === 'HEAD' ? null : swJs, {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Service-Worker-Allowed': pLower === '/app/sw.js' ? '/app/' : '/',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-ISABI-Edge': '1'
      }
    });
  }

  const isLegacyHost = rawHost === 'isabi-systems.pages.dev' || rawHost === 'www.isabisystems.com';
  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    (pLower === '/reset' || pLower === '/reset.html' || pLower === '/app/reset' || pLower === '/app/reset.html')
  ) {
    const isApp = pLower.startsWith('/app/');
    const html = buildResetHtml(isApp, isLegacyHost);
    return new Response(request.method === 'HEAD' ? null : html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
        'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(self)',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-ISABI-Edge': '1'
      }
    });
  }

  const isApiRoute = pLower === '/api' || pLower.startsWith('/api/') || pLower === '/app/api' || pLower.startsWith('/app/api/');
  const legacyTarget = resolveLegacyIsabiPath(p);
  const needsHostRedirect = !isApiRoute && isLegacyHost;

  if (needsHostRedirect || legacyTarget !== null) {
    const isLocalHost = rawHost === '127.0.0.1' || rawHost === 'localhost' || rawHost === '[::1]';
    const targetOrigin = isLocalHost ? url.origin : 'https://isabisystems.com';
    const rawTargetPath = legacyTarget !== null ? legacyTarget : p;
    const safePath = '/' + String(rawTargetPath || '/').replace(/^[\/\\]+/, '');
    const locationUrl = targetOrigin + safePath + (url.search || '');
    const parsedTarget = new URL(locationUrl);
    if (parsedTarget.origin === targetOrigin) {
      const code = (request.method === 'GET' || request.method === 'HEAD') ? 301 : 308;
      const redirHdrs = {
        'Location': parsedTarget.toString(),
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-ISABI-Edge': '1'
      };
      if (rawHost.endsWith('.pages.dev')) {
        redirHdrs['X-Robots-Tag'] = 'noindex, nofollow';
      }
      return new Response(null, {
        status: code,
        headers: redirHdrs
      });
    }
  }

  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    (pLower === '/app/client' || pLower.startsWith('/app/client/') || pLower === '/signin' || pLower === '/signin/' || pLower === '/app/signin' || pLower === '/app/signin/')
  ) {
    const clientRoute = parseClientPortalRoute(p);
    if (clientRoute && clientRoute.kind === 'redirect_slash') {
      const targetOrigin = isLegacyHost ? 'https://isabisystems.com' : url.origin;
      return new Response(null, {
        status: 301,
        headers: {
          'Location': targetOrigin + '/app/client/' + (url.search || ''),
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
    if (clientRoute && clientRoute.kind === 'manifest') {
      const mRes = buildTenantWebManifestResponse(DEPLOYED_SHELL_VER, clientRoute.tenantSlug, { onSubdomain: false });
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers: mRes.headers });
      return mRes;
    }
    if (clientRoute && clientRoute.kind === 'shell') {
      const hasTicketParam = url.searchParams.has('handoff') || url.searchParams.has('owner_launch');
      const hdrs = new Headers({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy': APP_SHELL_CSP,
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': hasTicketParam ? 'no-referrer' : 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(self), bluetooth=(self), usb=(), payment=()',
        'X-ISABI-Edge': '1'
      });
      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers: hdrs });
      }
      const html = buildClientPortalHtml(DEPLOYED_SHELL_VER, clientRoute.tenantSlug, '/app/', { onSubdomain: false });
      return new Response(html, { status: 200, headers: hdrs });
    }
  }

  // Serve canonical shell HTML directly at /index.html and /app/index.html with HTTP 200 (0 redirects)
  // so legacy Service Workers (pre-v19.6.218) fetching ./index.html?v=... upgrade cleanly without ERR_FAILED.
  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    (pLower === '/index.html' || pLower === '/app/index.html')
  ) {
    const isAppIdx = pLower.startsWith('/app/');
    const canonicalPath = isAppIdx ? '/app/' : '/';
    const fetchAsset = req => (context.env && context.env.ASSETS ? context.env.ASSETS.fetch(req) : context.next(req));
    const assetRes = await fetchAsset(new Request(new URL(canonicalPath, url.origin), { method: 'GET' }));
    if (assetRes && assetRes.status === 200) {
      const hdrs = new Headers(assetRes.headers);
      hdrs.delete('Location');
      hdrs.set('Content-Type', 'text/html; charset=utf-8');
      hdrs.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      hdrs.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
      hdrs.set('X-Content-Type-Options', 'nosniff');
      hdrs.set('X-Frame-Options', 'DENY');
      hdrs.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      hdrs.set('Permissions-Policy', 'microphone=(self), camera=(self), geolocation=(self), bluetooth=(self), usb=(), payment=()');
      hdrs.set('X-ISABI-Edge', '1');
      if (!hdrs.has('Content-Security-Policy')) {
        hdrs.set('Content-Security-Policy', isAppIdx ? APP_SHELL_CSP : SHOWCASE_SHELL_CSP);
      }
      if (rawHost.endsWith('.pages.dev')) {
        hdrs.set('X-Robots-Tag', 'noindex, nofollow');
      }
      if (request.method === 'HEAD') {
        if (assetRes.body) assetRes.body.cancel().catch(() => {});
        return new Response(null, { status: 200, headers: hdrs });
      }
      return new Response(assetRes.body, {
        status: 200,
        headers: hdrs
      });
    }
  }

  if (
    (request.method === 'GET' || request.method === 'HEAD') &&
    (pLower === '/404' ||
      pLower === '/404/' ||
      pLower === '/404.html' ||
      pLower === '/__isabi_404_template__' ||
      pLower === '/__isabi_404_template__.html')
  ) {
    const fetchAsset = req => (context.env && context.env.ASSETS ? context.env.ASSETS.fetch(req) : context.next(req));
    let assetRes = await fetchAsset(new Request(new URL('/404', url.origin), { method: 'GET' }));
    if (!assetRes || (assetRes.status >= 300 && assetRes.status < 400)) {
      assetRes = await fetchAsset(new Request(new URL('/__isabi_404_template__', url.origin), { method: 'GET' }));
    }
    return new Response(request.method === 'HEAD' ? null : (assetRes ? assetRes.body : 'Not Found'), {
      status: 404,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy': SHOWCASE_404_CSP,
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(self), bluetooth=(self), usb=(), payment=()',
        'X-ISABI-Edge': '1'
      }
    });
  }

  const res = await context.next();
  if (!res || res.status === 101) return res;

  const isPreviewPagesDev = rawHost.endsWith('.pages.dev');
  const isImmutableHashedShellAsset =
    (request.method === 'GET' || request.method === 'HEAD') &&
    res.status === 200 &&
    /^\/app\/(?:js|css)\/[a-z0-9_-]+\.[0-9a-f]{10}\.(?:js|css)$/i.test(pLower);
  if (res.status === 404 || isPreviewPagesDev || isImmutableHashedShellAsset) {
    const hdrs = new Headers(res.headers);
    if (isPreviewPagesDev || res.status === 404) {
      hdrs.set('X-Robots-Tag', 'noindex, nofollow');
    }
    if (isImmutableHashedShellAsset) {
      hdrs.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    if (res.status === 404) {
      hdrs.set('Cache-Control', 'no-store');
      if (!hdrs.has('Strict-Transport-Security')) hdrs.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
      if (!hdrs.has('X-Content-Type-Options')) hdrs.set('X-Content-Type-Options', 'nosniff');
      if (!hdrs.has('X-Frame-Options')) hdrs.set('X-Frame-Options', 'DENY');
      if (!hdrs.has('Referrer-Policy')) hdrs.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      if (!hdrs.has('X-ISABI-Edge')) hdrs.set('X-ISABI-Edge', '1');
      if ((hdrs.get('Content-Type') || '').toLowerCase().includes('text/html') && !hdrs.has('Content-Security-Policy')) {
        hdrs.set('Content-Security-Policy', SHOWCASE_404_CSP);
      }
    }
    const nullBody = res.status === 204 || res.status === 205 || res.status === 304;
    return new Response(nullBody ? null : res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: hdrs
    });
  }

  return res;
}
