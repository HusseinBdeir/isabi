const SHELL_CACHE = 'isabi-mfg-v19.16.1';
/* isabi-sync-src sha256:dd827e8bdd7d65f3cee632b258df8299099cc5253a1b97f5209d6d8d0e810fec */
const KNOWN_HASHED_ASSETS = ["./css/ai_edge.cc3b56c913.css","./css/app.df50176ffa.css","./css/ask_isabi.feca8ff175.css","./css/client_operating.9f1dfa5cdf.css","./css/client_portal.13e7035387.css","./css/command_palette.15c514909e.css","./css/daily_ops.fc3010833a.css","./css/date_picker.877a5692ce.css","./css/doc_scanner.b58efe0caa.css","./css/fleet_pnl.64ab87f89a.css","./css/form_craft.b7cac99833.css","./css/geo_dispatch.7d41933e21.css","./css/owner_billing.e6d7b59d51.css","./css/smart_scan.2f4adc86e3.css","./css/step_up_auth.7c2cb21614.css","./css/telematics.d3da9e3ee3.css","./css/trading_review.f02c0fe8a8.css","./css/workflow.f37a23e6f9.css","./js/a11y_dialog.d8f1979a9a.js","./js/ai_edge.23334f917b.js","./js/app.a9c6b4aa9a.js","./js/approvals.e021f46d47.js","./js/ask_isabi.f252d3e4b5.js","./js/client_branches.549b0fea24.js","./js/client_comparison.4ed9824325.js","./js/client_delivery.10159bf184.js","./js/client_diagnosis.e01e80d5a1.js","./js/client_home.2d9b4567cd.js","./js/client_margin.c5abdf0fde.js","./js/client_operating.63a4c5bdb2.js","./js/client_portal.8897c4820e.js","./js/command_palette.79bf46c13b.js","./js/daily_ops.1e79f15d19.js","./js/date_picker.8edd3d7cca.js","./js/demo_workspace.4c18a5932b.js","./js/doc_scanner.5496238c58.js","./js/endpoints.04594d2017.js","./js/face.5ad139373a.js","./js/fleet_pnl.aacdc7c4b7.js","./js/forms_engine.09190e64f3.js","./js/geo_dispatch.0b9382e69f.js","./js/i18n.de689bfdbe.js","./js/i18n_ar.a6bc8c5823.js","./js/i18n_fr.2af75847be.js","./js/icons.e5beee6099.js","./js/kiosk_print.f7c593aac0.js","./js/owner_billing.32bcd2482d.js","./js/passkeys.319950ec6b.js","./js/pbi_pages.6c781a7243.js","./js/rdl_reports.c262e6850e.js","./js/saved_views.762ab5c075.js","./js/smart_scan.695581d8d3.js","./js/step_up_auth.bda3a253e2.js","./js/table_columns.6f66e008d6.js","./js/telematics.db969d6a07.js","./js/totp_auth.9008040a48.js","./js/trading_collections.7fde755d60.js","./js/trading_compare.98534d25dd.js","./js/trading_followup.00765fc71e.js","./js/trading_inventory.0f4371c13f.js","./js/trading_margin.d3523d045c.js","./js/trading_parts.912784dc38.js","./js/trading_review.ae9d93a871.js","./js/trading_review_ui.5af101a0ae.js","./js/trading_vehicles.0d3422a446.js","./js/void_log.76b254a738.js"];
const SHELL_VER = SHELL_CACHE.replace(/^isabi-mfg-v/, '');
const DATA_CACHE = 'isabi-mfg-data-v3';
const SHELL_DIR = new URL('./', self.location.href).pathname;

// Lightweight UI shell (~500 KB gz). Heavy seed JSONs (1.7 MB gz) and Face ID models (8.2 MB gz)
// live in persistent DATA_CACHE so UI deploys (?v=...) never bust or duplicate-download them.
const SHELL_ASSETS = [
  './css/form_craft.b7cac99833.css',
  './',
  './css/date_picker.877a5692ce.css',
  './js/date_picker.8edd3d7cca.js',
  './index.html',
  './css/app.df50176ffa.css',
  './css/geo_dispatch.7d41933e21.css',
  './css/daily_ops.fc3010833a.css',
  './css/ask_isabi.feca8ff175.css',
  './css/smart_scan.2f4adc86e3.css',
  './css/doc_scanner.b58efe0caa.css',
  './css/ai_edge.cc3b56c913.css',
  './css/telematics.d3da9e3ee3.css',
  './css/step_up_auth.7c2cb21614.css',
  './css/command_palette.15c514909e.css',
  './css/workflow.f37a23e6f9.css',
  './js/face.5ad139373a.js',
  './js/endpoints.04594d2017.js',
  './js/seed_manifest.js?v=19.16.1',
  './js/icons.e5beee6099.js',
  './js/forms_engine.09190e64f3.js',
  './js/kiosk_print.f7c593aac0.js',
  './js/table_columns.6f66e008d6.js',
  './js/daily_ops.1e79f15d19.js',
  './js/i18n.de689bfdbe.js',
  './js/doc_scanner.5496238c58.js',
  './js/telematics.db969d6a07.js',
  './js/local_dev_roster.js?v=19.16.1',
  './js/step_up_auth.bda3a253e2.js',
  './js/passkeys.319950ec6b.js',
  './js/totp_auth.9008040a48.js',
  './js/command_palette.79bf46c13b.js',
  './js/a11y_dialog.d8f1979a9a.js',
  './js/approvals.e021f46d47.js',
  './js/void_log.76b254a738.js',
  './js/saved_views.762ab5c075.js',
  './js/app.a9c6b4aa9a.js',
  './manifest.json?v=19.16.1',
  './favicon.ico?v=19.16.1',
  './favicon-dark.ico?v=19.16.1',
  './icon.svg?v=19.16.1',
  './icon-dark.svg?v=19.16.1',
  './icon-180.png?v=19.16.1',
  './icon-192.png?v=19.16.1',
  './icon-512.png?v=19.16.1',
  './icon-512-maskable.png?v=19.16.1'
];

// Face ID engine + weights (about 13.7 MB): warmed for offline use only on a device that uses Face ID
// (the page says so with `warmFace`); whatever Face ID actually fetches is still cached on first use.
const FACE_ASSETS = [
  './vendor/face-api.js?v=1',
  './vendor/models/tiny_face_detector_model-weights_manifest.json',
  './vendor/models/tiny_face_detector_model.bin',
  './vendor/models/face_landmark_68_tiny_model-weights_manifest.json',
  './vendor/models/face_landmark_68_tiny_model.bin',
  './vendor/models/face_recognition_model-weights_manifest.json',
  './vendor/models/face_recognition_model.bin',
  './vendor/models/face_landmark_68_model-weights_manifest.json',
  './vendor/models/face_landmark_68_model.bin',
  './vendor/models/ssd_mobilenetv1_model-weights_manifest.json',
  './vendor/models/ssd_mobilenetv1_model.bin'
];
const MAP_ASSETS = [
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js'
];
const LOCALE_ASSETS = [
  `./js/i18n_ar.a6bc8c5823.js`,
  `./js/i18n_fr.2af75847be.js`
];

// Shell navigation: how long to wait for the network while a cached shell is ready to step in, and how long
// to keep answering from cache straight away after the network has just proved dead.
const NAV_WAIT_MS = 2000;
const NET_DOWN_HOLD_MS = 15000;
const NAV_TIMED_OUT = Symbol('nav-timed-out');
let netDownUntil = 0;

// Exact byte-length integrity map for Face ID neural weights: prevents truncated/aborted
// streams from ever being stored in or served from DATA_CACHE.
const MODEL_BIN_SIZES = {
  'face_recognition_model.bin': 6444032,
  'ssd_mobilenetv1_model.bin': 5616957,
  'face_landmark_68_model.bin': 356840,
  'tiny_face_detector_model.bin': 193321,
  'face_landmark_68_tiny_model.bin': 77224
};

function expectedModelBinBytes(rawUrl) {
  try {
    const pathname = new URL(rawUrl, self.location.href).pathname;
    const base = pathname.split('/').pop() || '';
    return MODEL_BIN_SIZES[base] || 0;
  } catch (_) {
    return 0;
  }
}

async function validateCachedVendorResponse(rawUrl, res) {
  if (!res || res.status !== 200) return null;
  const expected = expectedModelBinBytes(rawUrl);
  if (!expected) return res;
  try {
    const buf = await res.clone().arrayBuffer();
    if (!buf || buf.byteLength !== expected) return null;
  } catch (_) {
    return null;
  }
  return res;
}

function buildResponseFromBufferedEntry(entry) {
  const r = new Response(entry.buf ? entry.buf.slice(0) : null, {
    status: entry.status,
    statusText: entry.statusText,
    headers: new Headers(entry.headers)
  });
  try {
    Object.defineProperty(r, 'url', { value: entry.url });
    Object.defineProperty(r, 'redirected', { value: Boolean(entry.redirected) });
  } catch (_) {}
  return r;
}

// Deduplicate concurrent network fetches between install/warmers and active page requests
// without leaving an unconsumed ReadableStream tee branch on 6.44 MB binary responses.
const inflight = new Map();
function fetchDedup(reqOrUrl, init) {
  const key = typeof reqOrUrl === 'string' ? new URL(reqOrUrl, self.location.href).href : reqOrUrl.url;
  const existing = inflight.get(key);
  if (existing) return existing.then(buildResponseFromBufferedEntry);
  const p = (async () => {
    const res = await fetch(init ? new Request(key, init) : reqOrUrl);
    if (!res) throw new Error('Empty fetch response');
    const nullBody = res.status === 204 || res.status === 205 || res.status === 304 || res.status < 200 || res.status > 599;
    const buf = nullBody ? null : await res.arrayBuffer();
    const expected = expectedModelBinBytes(key);
    if (expected && res.status === 200 && (!buf || buf.byteLength !== expected)) {
      throw new Error(`Truncated Face ID model binary (${key}): got ${buf ? buf.byteLength : 0}, expected ${expected}`);
    }
    return {
      buf,
      status: res.status,
      statusText: res.statusText,
      headers: Array.from(res.headers.entries()),
      url: res.url || key,
      redirected: Boolean(res.redirected)
    };
  })().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, p);
  return p.then(buildResponseFromBufferedEntry);
}

function isSameOriginUrl(rawUrl) {
  if (!rawUrl) return true;
  try {
    return new URL(rawUrl, self.location.href).origin === self.location.origin;
  } catch (_) {
    return false;
  }
}

function isSameOriginHtmlShell(res) {
  if (!res || res.status !== 200) return false;
  if (!isSameOriginUrl(res.url)) return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html');
}

// A script, style, image or data URL answered with an HTML document is the host's fallback page, not the asset.
// Storing it would pin a broken file under that version until the next release, so only genuine assets are cached.
function isCacheableAsset(rawUrl, res) {
  if (!res || res.status !== 200 || !isSameOriginUrl(res.url)) return false;
  let pathname = '';
  try {
    pathname = new URL(rawUrl, self.location.href).pathname;
  } catch (_) {
    return false;
  }
  if (/(?:\/|\.html?)$/i.test(pathname)) return true;
  return !(res.headers.get('content-type') || '').toLowerCase().includes('text/html');
}

// Strip same-origin URL redirect history (`res.redirected === true` from Cloudflare Pages `308 /index.html -> /`)
// while rejecting cross-origin captive-portal redirects and guarding status `0`/`204`/`205`/`304`.
async function cleanNavigationResponse(res) {
  if (!res) return Response.error();
  if (!isSameOriginUrl(res.url)) {
    throw new Error('Cross-origin navigation redirect rejected');
  }
  if (!res.redirected) return res;
  if (res.status < 200 || res.status > 599) return res;
  const nullBody = res.status === 204 || res.status === 205 || res.status === 304;
  const body = nullBody ? null : await res.arrayBuffer();
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers)
  });
}

const HASHED_ASSET_RE = /\/(?:js|css)\/[a-z0-9_-]+\.[0-9a-f]{10}\.(?:js|css)$/i;
function isHashedShellAsset(rawUrl) {
  try {
    const u = new URL(rawUrl, self.location.href);
    return u.origin === self.location.origin && !u.search && HASHED_ASSET_RE.test(u.pathname);
  } catch (_) {
    return false;
  }
}

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache =>
      Promise.all(
        SHELL_ASSETS.map(url => {
          if (url.includes('?v=') || isHashedShellAsset(url)) {
            return cache.match(url).then(async cached => {
              if (cached) return null;
              // The page (or the previous worker) has normally just fetched this exact versioned/hashed URL. Take that
              // copy, or revalidate it (a 304 carries no body), instead of downloading the whole shell twice.
              try {
                const prior = await caches.match(new URL(url, self.location.href).href);
                if (prior && isCacheableAsset(url, prior)) {
                  await cache.put(url, prior.clone());
                  return null;
                }
              } catch (_) {}
              return fetchDedup(url, { cache: 'no-cache' })
                .then(res => (isCacheableAsset(url, res) ? cache.put(url, res) : null))
                .catch(() => null);
            });
          }
          const fetchUrl = (url === './' || url === './index.html') ? `./?v=${SHELL_VER}` : url;
          return fetchDedup(fetchUrl, { cache: 'reload' })
            .then(async res => (isSameOriginHtmlShell(res) ? cache.put(url, await cleanNavigationResponse(res)) : null))
            .catch(() => null);
        })
      )
    )
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      // Carry forward already-downloaded immutable content-hashed assets (including deferred secondary modules)
      // from prior caches before evicting legacy SHELL_CACHE containers so mobile phones do zero redundant fetches.
      try {
        if (typeof KNOWN_HASHED_ASSETS !== 'undefined' && Array.isArray(KNOWN_HASHED_ASSETS) && KNOWN_HASHED_ASSETS.length) {
          const curCache = await caches.open(SHELL_CACHE);
          for (const relAsset of KNOWN_HASHED_ASSETS) {
            if (!isHashedShellAsset(relAsset)) continue;
            if (await curCache.match(relAsset)) continue;
            const hit = await caches.match(new URL(relAsset, self.location.href).href);
            if (hit && isCacheableAsset(relAsset, hit)) {
              await curCache.put(relAsset, hit.clone()).catch(() => {});
            }
          }
        }
      } catch (_) {}
      const keys = await caches.keys();
      const legacyCaches = keys.filter(k => k.startsWith('isabi-mfg-') && k !== SHELL_CACHE && k !== DATA_CACHE);
      for (const oldKey of legacyCaches) {
        await caches.delete(oldKey).catch(() => {});
      }
      // Earlier versions could store the host's fallback page under an asset URL in the persistent data cache
      // (for example a missing vendor image). Drop those entries; genuine models, seeds and fonts are untouched.
      try {
        const dataCache = await caches.open(DATA_CACHE);
        for (const req of await dataCache.keys()) {
          if (!isSameOriginUrl(req.url)) continue;
          const hit = await dataCache.match(req);
          if (hit && !isCacheableAsset(req.url, hit)) await dataCache.delete(req).catch(() => {});
        }
      } catch (_) {}
      await self.clients.claim();
      try {
        const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const c of allClients) {
          c.postMessage({ type: 'SW_UPDATED', ver: SHELL_CACHE });
        }
      } catch (_) {}
    })()
  );
});

function isPersistentDataUrl(url) {
  return url.pathname.includes('/vendor/') || /\/seed_(?:demo_)?(core|records|industries)\.json$/.test(url.pathname);
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  if (event.request.cache === 'only-if-cached' && event.request.mode !== 'same-origin') return;
  const url = new URL(event.request.url);

  // Cache Google Fonts stylesheets & WOFF2 files in persistent DATA_CACHE (instant warm font load + offline support)
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(DATA_CACHE).then(async cache => {
        const cached = await cache.match(event.request);
        const netPromise = fetch(event.request).then(res => {
          if (res && res.status === 200) cache.put(event.request, res.clone()).catch(() => {});
          return res;
        }).catch(() => cached || Response.error());
        return cached || netPromise;
      })
    );
    return;
  }

  // Never cache cross-origin APIs (Dataverse relay), reset.html / Cloudflare `/reset`, isolated `/client/*` portals, or local SQLite REST endpoints
  if (url.origin !== self.location.origin) return;
  if (/\/reset(?:\.html)?$/i.test(url.pathname) || url.pathname.includes('/api/') || /\/client(?:\/|$)/i.test(url.pathname)) return;

  const isAnyNav = event.request.mode === 'navigate';
  const isShellNav = isAnyNav && (url.pathname === SHELL_DIR || url.pathname === SHELL_DIR + 'index.html');

  // Persistent DATA_CACHE: content-addressed seed_*.json?d=<hash> + immutable /vendor/ Face ID weights
  if (!isAnyNav && isPersistentDataUrl(url)) {
    event.respondWith(
      caches.open(DATA_CACHE).then(async cache => {
        const forceBypass = url.searchParams.has('cb');
        if (!forceBypass) {
          const exact = await cache.match(event.request);
          if (exact) {
            const validExact = await validateCachedVendorResponse(url.href, exact);
            if (validExact) return validExact;
            await cache.delete(event.request).catch(() => {});
          }
          if (url.pathname.includes('/vendor/')) {
            const ignoreQ = await cache.match(event.request, { ignoreSearch: true });
            if (ignoreQ) {
              const validIgnoreQ = await validateCachedVendorResponse(url.href, ignoreQ);
              if (validIgnoreQ) return validIgnoreQ;
              await cache.delete(event.request, { ignoreSearch: true }).catch(() => {});
            }
          }
        } else {
          await cache.delete(event.request, { ignoreSearch: true }).catch(() => {});
        }
        try {
          const res = await fetchDedup(forceBypass ? new Request(event.request.url, { cache: 'no-store' }) : event.request);
          if (isCacheableAsset(event.request.url, res)) {
            const canonicalKey = (url.pathname.includes('/vendor/') && forceBypass)
              ? new URL(url.pathname, self.location.origin).href
              : event.request;
            cache.put(canonicalKey, res.clone()).catch(() => {});
          }
          return res;
        } catch (_) {
          const fallback = await cache.match(event.request, { ignoreSearch: true });
          const validFallback = fallback ? await validateCachedVendorResponse(url.href, fallback) : null;
          return validFallback || Response.error();
        }
      })
    );
    return;
  }

  // Explicit cache-busting hot-reload (?cb=...): network-first bypassing edge cache
  if (!isAnyNav && url.searchParams.has('cb')) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async cache => {
        try {
          const res = await fetch(new Request(event.request.url, { cache: 'no-store' }));
          if (isCacheableAsset(event.request.url, res)) {
            const i18nMatch = url.pathname.match(/\/js\/(i18n(?:_(?:ar|fr))?\.js)$/);
            if (i18nMatch) {
              cache.put(`./js/${i18nMatch[1]}?v=${SHELL_VER}`, res.clone()).catch(() => {});
            }
            return res;
          }
        } catch (_) {}
        return (await cache.match(event.request, { ignoreSearch: true })) || fetch(event.request).catch(() => Response.error());
      })
    );
    return;
  }

  // Versioned (?v=...) or content-hashed immutable UI shell assets: exact cache match first
  if (!isAnyNav && (url.searchParams.has('v') || isHashedShellAsset(event.request.url))) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async cache => {
        const exact = await cache.match(event.request);
        if (exact) return exact;
        try {
          const res = await fetchDedup(event.request);
          if (isCacheableAsset(event.request.url, res)) {
            cache.put(event.request, res.clone()).catch(() => {});
          }
          return res;
        } catch (_) {
          return (await cache.match(event.request, { ignoreSearch: true })) || Response.error();
        }
      })
    );
    return;
  }

  // Shell HTML navigation (`/app/` or `/app/index.html`): network-first against canonical `./?v=...`
  // with strict same-origin `text/html` validation and `cleanNavigationResponse`. A cached shell steps in after
  // NAV_WAIT_MS (and at once for NET_DOWN_HOLD_MS after a timeout); with nothing cached the network is awaited.
  if (isShellNav) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const matchCachedShell = async () =>
          (await cache.match('./index.html')) ||
          (await cache.match('./')) ||
          (await caches.match('./index.html')) ||
          (await caches.match('./'));
        const cachedShell = await matchCachedShell();
        let rawRes = null;
        // The network copy is never aborted: when the cached shell answers first, this keeps running.
        const netShell = (async () => {
          const navUrl = new URL(`./?v=${SHELL_VER}`, self.location.href).href;
          rawRes = await fetch(new Request(navUrl, { cache: 'no-cache' }));
          if (!isSameOriginHtmlShell(rawRes)) return null;
          return cleanNavigationResponse(rawRes);
        })();
        netShell.catch(() => {});
        const storeShell = res => Promise.all([
          cache.put('./', res.clone()),
          cache.put('./index.html', res.clone())
        ]).catch(() => {});
        // A shell that arrives after the cached one has already answered was never shown, so the page never
        // fetched that release's assets. Keep it only when it is this worker's own version: a newer release's
        // HTML over this cache's older scripts would be a mixed shell on the next offline start. The newer
        // release arrives through its own Service Worker install instead.
        const finishInBackground = () => event.waitUntil(
          netShell.then(async r => {
            if (!r) return;
            netDownUntil = 0;
            const html = await r.clone().text();
            if (html.includes(`__MFG_SHELL_VER = '${SHELL_VER}'`)) await storeShell(r);
          }).catch(() => {})
        );
        try {
          if (cachedShell && Date.now() < netDownUntil) {
            finishInBackground();
            return cleanNavigationResponse(cachedShell);
          }
          let timer = null;
          const first = cachedShell
            ? await Promise.race([netShell, new Promise(resolve => { timer = setTimeout(() => resolve(NAV_TIMED_OUT), NAV_WAIT_MS); })])
            : await netShell;
          if (timer) clearTimeout(timer);
          if (first === NAV_TIMED_OUT) {
            netDownUntil = Date.now() + NET_DOWN_HOLD_MS;
            finishInBackground();
            return cleanNavigationResponse(cachedShell);
          }
          if (first) {
            netDownUntil = 0;
            event.waitUntil(storeShell(first));
            return first;
          }
          if (cachedShell) return cleanNavigationResponse(cachedShell);
          if (rawRes && isSameOriginUrl(rawRes.url)) return cleanNavigationResponse(rawRes);
          return Response.error();
        } catch (_) {
          if (cachedShell) return cleanNavigationResponse(cachedShell);
          return Response.error();
        }
      })()
    );
    return;
  }

  // Unversioned assets & direct non-shell navigations (e.g. viewing `/app/icon-512.png` or `/app/manifest.json` directly)
  event.respondWith(
    (event.request.cache === 'reload' ? fetch(event.request) : fetchDedup(event.request.url, { cache: 'no-cache' }))
      .then(async res => {
        if (!isAnyNav && isCacheableAsset(event.request.url, res)) {
          const clone = res.clone();
          caches.open(SHELL_CACHE).then(c => c.put(event.request, clone).catch(() => {})).catch(() => {});
        }
        return isAnyNav ? cleanNavigationResponse(res) : res;
      })
      .catch(async () => {
        const hit = await caches.match(event.request);
        if (hit) return isAnyNav ? cleanNavigationResponse(hit) : hit;
        return Response.error();
      })
  );
});

let warmingInProgress = false;
let pendingWarmData = null;

function mergePendingWarmData(nextData) {
  if (!nextData || nextData.type !== 'WARM_DATA_CACHE') return;
  if (!pendingWarmData) {
    pendingWarmData = Object.assign({}, nextData);
    return;
  }
  // Never let a kiosk-lite skipRecords request downgrade a queued full-records warm
  if (pendingWarmData.skipRecords === false && nextData.skipRecords === true) {
    pendingWarmData.warmFace = Boolean(pendingWarmData.warmFace || nextData.warmFace);
    pendingWarmData.authed = Boolean(pendingWarmData.authed || nextData.authed);
    pendingWarmData.isDemo = Boolean(pendingWarmData.isDemo || nextData.isDemo);
    pendingWarmData.isKiosk = Boolean(pendingWarmData.isKiosk || nextData.isKiosk);
    return;
  }
  pendingWarmData = Object.assign({}, nextData, {
    warmFace: Boolean(pendingWarmData.warmFace || nextData.warmFace),
    authed: Boolean(pendingWarmData.authed || nextData.authed),
    isDemo: Boolean(pendingWarmData.isDemo || nextData.isDemo),
    isKiosk: Boolean(pendingWarmData.isKiosk || nextData.isKiosk)
  });
}

// The records seed by year (js/app.js fetchRecordsSeedPayload, same order of choices): a device that holds the whole
// file keeps it; else, when the vault has a head for this seed, the head and its year files are what is kept, and
// only a year this device does not hold yet is downloaded. null = keep the whole file, as before.
const SEED_PART_HASH_RE = /^[0-9a-f]{10}$/;
// Counts sign-outs (PURGE_SEED_CACHE). A private seed file whose download began before a sign-out is not stored
// after it.
let seedPurgeGen = 0;
async function resolveRecordYearUrls(cache, manifest) {
  const gen = seedPurgeGen;
  try {
    const wholeHash = String((manifest && manifest.recordsHash) || '');
    const wholeUrl = String((manifest && manifest.apiRecords) || '');
    if (!SEED_PART_HASH_RE.test(wholeHash) || wholeUrl.indexOf('?d=' + wholeHash) < 0) return null;
    if (await cache.match(new URL(wholeUrl, self.location.href).href)) return null;
    const headHref = new URL('./api/seed/rhead?d=' + wholeHash, self.location.href).href;
    let res = await cache.match(headHref);
    let fromNet = false;
    if (!res) {
      res = await fetchDedup(headHref, { credentials: 'same-origin' });
      fromNet = true;
    }
    if (!res || res.status !== 200) return null;
    const head = await res.clone().json();
    const ok = head && head.v === 1 && head.whole === wholeHash && Array.isArray(head.parts) && head.parts.length > 0 && head.parts.length <= 64 &&
      head.parts.every(p => p && SEED_PART_HASH_RE.test(String(p.d || '')));
    if (!ok) {
      if (!fromNet) await cache.delete(headHref).catch(() => {});
      return null;
    }
    if (gen !== seedPurgeGen) return null;
    if (fromNet && isCacheableAsset(headHref, res)) {
      await cache.put(headHref, res);
      if (gen !== seedPurgeGen) { await cache.delete(headHref).catch(() => {}); return null; }
    }
    return [headHref].concat(head.parts.map(p => new URL('./api/seed/rpart?d=' + p.d, self.location.href).href));
  } catch (_) {
    return null;
  }
}

// A year file is named by the hash of its bytes: one whose bytes hash to anything else is not kept.
async function yearFileBytesFit(absUrl, res) {
  const m = /\/api\/seed\/rpart\?d=([0-9a-f]{10})$/.exec(absUrl);
  if (!m) return true;
  try {
    if (!(self.crypto && self.crypto.subtle && typeof self.crypto.subtle.digest === 'function')) return true;
    const dig = new Uint8Array(await self.crypto.subtle.digest('SHA-256', await res.clone().arrayBuffer()));
    let hex = '';
    for (let i = 0; i < 5; i++) hex += dig[i].toString(16).padStart(2, '0');
    return hex === m[1];
  } catch (_) {
    return false;
  }
}

async function runWarmDataCache(rawData) {
  const data = rawData || {};
  const runGen = seedPurgeGen;
  try {
    const cache = await caches.open(DATA_CACHE);
    const manifest = data.manifest || {};
    const targets = [];
    if (!data.skipMap) MAP_ASSETS.forEach(u => targets.push(u));
    if (data.warmFace) FACE_ASSETS.forEach(u => targets.push(u));
    let activeCoreHref = '';
    let activeRecHref = '';
    let activeIndHref = '';
    let activeYearHrefs = null;
    if (data.isDemo) {
      if (manifest.demoCore) { targets.push(manifest.demoCore); activeCoreHref = new URL(manifest.demoCore, self.location.href).href; }
      if (!data.skipRecords && manifest.demoRecords) { targets.push(manifest.demoRecords); activeRecHref = new URL(manifest.demoRecords, self.location.href).href; }
      if (manifest.demoIndustries) { targets.push(manifest.demoIndustries); activeIndHref = new URL(manifest.demoIndustries, self.location.href).href; }
    } else if (data.isServerHeld) {
      if (data.authed === true) {
        if (manifest.apiCore) { targets.push(manifest.apiCore); activeCoreHref = new URL(manifest.apiCore, self.location.href).href; }
        if (!data.skipRecords && manifest.apiRecords) {
          const yearHrefs = await resolveRecordYearUrls(cache, manifest);
          if (yearHrefs) {
            activeYearHrefs = new Set(yearHrefs);
            yearHrefs.forEach(u => targets.push(u));
          } else {
            targets.push(manifest.apiRecords);
            activeRecHref = new URL(manifest.apiRecords, self.location.href).href;
          }
        }
        if (manifest.apiIndustries) { targets.push(manifest.apiIndustries); activeIndHref = new URL(manifest.apiIndustries, self.location.href).href; }
      }
    } else {
      if (manifest.core) { targets.push(manifest.core); activeCoreHref = new URL(manifest.core, self.location.href).href; }
      if (!data.skipRecords && manifest.records) { targets.push(manifest.records); activeRecHref = new URL(manifest.records, self.location.href).href; }
      if (manifest.industries) { targets.push(manifest.industries); activeIndHref = new URL(manifest.industries, self.location.href).href; }
    }

    // Prune superseded seed_*.json?d=<old> or /api/seed/*?d=<old> entries so DATA_CACHE stays lean across snapshots
    const existingKeys = await cache.keys();
    for (const req of existingKeys) {
      if ((/\/seed_(?:demo_)?core\.json\b|\/api\/seed\/core\b/.test(req.url)) && activeCoreHref && req.url !== activeCoreHref) {
        await cache.delete(req);
      } else if ((/\/seed_(?:demo_)?records\.json\b|\/api\/seed\/records\b/.test(req.url)) && activeRecHref && req.url !== activeRecHref) {
        await cache.delete(req);
      } else if (activeYearHrefs && /\/api\/seed\/(?:records|rhead|rpart)\b/.test(req.url) && !activeYearHrefs.has(req.url)) {
        // Year files in use: an older head, a year a top-up replaced, and any whole records file go.
        await cache.delete(req);
      } else if ((/\/seed_(?:demo_)?industries\.json\b|\/api\/seed\/industries\b/.test(req.url)) && activeIndHref && req.url !== activeIndHref) {
        await cache.delete(req);
      }
    }

    // Sequentially warm any missing offline assets at idle so active browsing never contends for bandwidth
    for (const relUrl of targets) {
      const absUrl = new URL(relUrl, self.location.href).href;
      const isVendor = absUrl.includes('/vendor/');
      const hit = await cache.match(absUrl, isVendor ? { ignoreSearch: true } : undefined);
      const validHit = hit && isVendor ? await validateCachedVendorResponse(absUrl, hit) : hit;
      if (!validHit) {
        if (hit) await cache.delete(absUrl, isVendor ? { ignoreSearch: true } : undefined).catch(() => {});
        try {
          const isSeed = absUrl.includes('/api/seed/');
          if (isSeed && runGen !== seedPurgeGen) continue; // signed out since this warm-up began: no private seed file
          const res = await fetchDedup(absUrl, isSeed ? { credentials: 'same-origin' } : undefined);
          if (isSeed && runGen !== seedPurgeGen) continue; // signed out while it was arriving
          if (isCacheableAsset(absUrl, res) && (await yearFileBytesFit(absUrl, res))) {
            await cache.put(absUrl, res);
            if (isSeed && runGen !== seedPurgeGen) await cache.delete(absUrl).catch(() => {});
          }
        } catch (_) {}
      }
    }

    // Warm split AR/FR locale bundles into SHELL_CACHE for authenticated, demo, kiosk, or local-dev sessions
    // so offline language switching works seamlessly without inflating unauthenticated first-visit gate transfer.
    if (Boolean(data.authed || data.isDemo || data.isKiosk || !data.isServerHeld)) {
      const shellCache = await caches.open(SHELL_CACHE);
      for (const locUrl of LOCALE_ASSETS) {
        try {
          const existingLoc = await shellCache.match(locUrl);
          if (!existingLoc) {
            const locRes = await fetchDedup(locUrl);
            if (isCacheableAsset(locUrl, locRes)) {
              await shellCache.put(locUrl, locRes);
            }
          }
        } catch (_) {}
      }
    }
  } finally {
    warmingInProgress = false;
    if (pendingWarmData) {
      const next = pendingWarmData;
      pendingWarmData = null;
      warmingInProgress = true;
      await runWarmDataCache(next);
    }
  }
}

self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type === 'PURGE_SEED_CACHE') {
    seedPurgeGen++;
    // A warm-up asked for before the sign-out and still waiting its turn was asked for by a signed-in seat: it
    // is dropped, not run after the sign-out (the next page load asks again).
    pendingWarmData = null;
    event.waitUntil(
      caches.open(DATA_CACHE).then(async cache => {
        const keys = await cache.keys();
        for (const req of keys) {
          if (/\/api\/seed\/|\/seed_(core|records|industries)\.json\b/.test(req.url)) {
            await cache.delete(req).catch(() => {});
          }
        }
      }).catch(() => {})
    );
    return;
  }
  if (data.type !== 'WARM_DATA_CACHE') return;
  if (warmingInProgress) {
    mergePendingWarmData(data);
    return;
  }
  warmingInProgress = true;
  event.waitUntil(runWarmDataCache(data));
});

// ---------------------------------------------------------------- Web Push: Day-Close + Approvals Inbox
// Day-Close notifications carry tag `isabi-day-close*` (or `./#daily_ops` url) without an approval `kind`.
// Approval request payloads come from the Edge (functions/_lib/approval_push.js): { kind: 'apv_new' | 'apv_closed',
// id, tag, title, body, badge, lang, expires_at }. Every push shows one notification: iOS revokes a subscription
// that receives pushes without one, so neither branch ever returns early. A closed approval arrives as a quiet
// 'apv_closed' with the same tag, replacing the banner; APV_SYNC closes stale ones.
const APV_TAG_RE = /^apv-[A-Za-z0-9_-]{1,90}$/;
const APV_KINDS = { apv_new: 1, apv_closed: 1 };

function apvAppUrl(hash) {
  const base = (self.registration && self.registration.scope) || self.location.href;
  return new URL('./' + (hash || ''), base).href;
}

function apvSetBadge(n) {
  try {
    const nav = self.navigator;
    if (!nav) return Promise.resolve();
    if (n > 0 && nav.setAppBadge) return nav.setAppBadge(n).catch(() => {});
    if (nav.clearAppBadge) return nav.clearAppBadge().catch(() => {});
  } catch (_) {}
  return Promise.resolve();
}

// Requests this device already saw closed (newest 60), so a late "Approval needed" for one of them is shown
// as closed instead (a push is never dropped: it is still shown, just quietly). Kept outside the isabi-mfg-*
// caches, which activate prunes.
const APV_STATE_CACHE = 'isabi-apv-v1';
const APV_CLOSED_TITLE = { en: 'Request closed', ar: 'أُغلق الطلب', fr: 'Demande clôturée' };

async function apvClosedIds(add) {
  try {
    const cache = await caches.open(APV_STATE_CACHE);
    const key = apvAppUrl('__apv_closed.json');
    const hit = await cache.match(key);
    let ids = [];
    try { ids = hit ? await hit.json() : []; } catch (_) { ids = []; }
    if (!Array.isArray(ids)) ids = [];
    if (add && !ids.includes(add)) {
      ids.push(add);
      ids = ids.slice(-60);
      await cache.put(key, new Response(JSON.stringify(ids), { headers: { 'Content-Type': 'application/json' } }));
    }
    return ids;
  } catch (_) {
    return [];
  }
}

async function showApprovalPush(d) {
  let kind = String(d.kind || '');
  const id = String(d.id || '');
  let closed = kind === 'apv_closed';
  if (id) {
    const ids = await apvClosedIds(closed ? id : '');
    if (!closed && kind === 'apv_new' && ids.includes(id)) { closed = true; kind = 'apv_closed'; d = Object.assign({}, d, { title: APV_CLOSED_TITLE[d.lang] || APV_CLOSED_TITLE.en, body: '' }); }
  }
  const tag = APV_TAG_RE.test(String(d.tag || '')) ? String(d.tag) : 'apv-notice';
  const title = String(d.title || 'Approval needed').slice(0, 80);
  const opts = {
    body: String(d.body || '').slice(0, 240),
    tag,
    renotify: !closed,
    silent: closed,
    icon: apvAppUrl('icon-192.png'),
    badge: apvAppUrl('icon-192.png'),
    lang: d.lang === 'ar' || d.lang === 'fr' ? d.lang : 'en',
    dir: d.lang === 'ar' ? 'rtl' : 'ltr',
    data: { kind, id: String(d.id || ''), expires_at: String(d.expires_at || '') }
  };
  try {
    await self.registration.showNotification(title, opts);
  } catch (_) {
    try { await self.registration.showNotification(title, { body: opts.body, tag }); } catch (__) {}
  }
  // A banner for a request whose 10 minutes ran out is no longer actionable.
  try {
    const now = Date.now();
    const list = await self.registration.getNotifications();
    for (const n of list) {
      const nd = n.data || {};
      const ex = Date.parse(nd.expires_at || '');
      if (n.tag !== tag && nd.kind === 'apv_new' && ex && ex < now) n.close();
    }
  } catch (_) {}
  if (typeof d.badge === 'number') await apvSetBadge(d.badge);
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let parsed = {};
    try {
      parsed = event && event.data ? event.data.json() : {};
    } catch (_) {
      try { parsed = { body: event && event.data ? event.data.text() : '' }; } catch (_2) { parsed = {}; }
    }
    const data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    const isDayClose = !Object.prototype.hasOwnProperty.call(APV_KINDS, data.kind)
      && (String(data.tag || '').startsWith('isabi-day-close') || String(data.url || '').includes('daily_ops'));
    if (isDayClose) {
      const title = String(data.title || 'ISABI Command Center').slice(0, 80);
      const tag = String(data.tag || 'isabi-day-close');
      const options = {
        body: String(data.body || '').slice(0, 240),
        icon: './icon-192.png',
        badge: './icon-192.png',
        tag,
        renotify: true,
        data: { url: String(data.url || './#daily_ops') }
      };
      try {
        await self.registration.showNotification(title, options);
      } catch (_) {
        try { await self.registration.showNotification(title, { body: options.body, tag }); } catch (__) {}
      }
      return;
    }
    await showApprovalPush(data);
  })());
});

self.addEventListener('notificationclick', event => {
  const n = event.notification;
  const nd = (n && n.data) || {};
  const tag = String((n && n.tag) || '');
  if (n && typeof n.close === 'function') n.close();
  const isApprovalClick = APV_TAG_RE.test(tag)
    || tag === 'apv-notice'
    || Object.prototype.hasOwnProperty.call(APV_KINDS, nd.kind)
    || Object.prototype.hasOwnProperty.call(nd, 'id');
  if (!isApprovalClick) {
    const targetRel = nd.url || './#daily_ops';
    const appScope = new URL('./', self.location.href).href;
    let targetUrl = new URL('./#daily_ops', self.location.href).href;
    try {
      const parsed = new URL(targetRel, self.location.href);
      if (parsed.origin === self.location.origin && parsed.href.startsWith(appScope)) targetUrl = parsed.href;
    } catch (_) {}
    event.waitUntil((async () => {
      const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of allClients) {
        if (c && c.url && c.url.startsWith(appScope)) {
          try {
            if ('navigate' in c && typeof c.navigate === 'function') await c.navigate(targetUrl);
          } catch (_) {}
          try { if (typeof c.focus === 'function') await c.focus(); } catch (_) {}
          return;
        }
      }
      if (self.clients && typeof self.clients.openWindow === 'function') {
        try { await self.clients.openWindow(targetUrl); } catch (_) {}
      }
    })().catch(() => {}));
    return;
  }
  event.waitUntil((async () => {
    const scopePath = new URL((self.registration && self.registration.scope) || './', self.location.href).pathname;
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(c => { try { return new URL(c.url).pathname.startsWith(scopePath); } catch (_) { return false; } });
    if (win) {
      try { await win.focus(); } catch (_) {}
      try { win.postMessage({ type: 'APV_OPEN', id: String(nd.id || '') }); } catch (_) {}
      return;
    }
    // Always the app's own inbox, never an address taken from the message.
    if (self.clients.openWindow) await self.clients.openWindow(apvAppUrl('#approvals'));
  })().catch(() => {}));
});

self.addEventListener('message', event => {
  const d = event.data || {};
  if (d.type !== 'APV_SYNC') return;
  const keep = new Set((Array.isArray(d.pending) ? d.pending : []).map(String));
  event.waitUntil((async () => {
    const list = await self.registration.getNotifications();
    for (const n of list) {
      if (!APV_TAG_RE.test(String(n.tag || '')) && n.tag !== 'apv-notice') continue;
      const id = String((n.data && n.data.id) || String(n.tag).slice(4));
      if (!keep.has(id)) n.close();
    }
    await apvSetBadge(Math.max(0, Number(d.count) || 0));
  })().catch(() => {}));
});

// The browser replaced the subscription (key refresh by the push service): register the new one for the
// signed-in seat. The app re-sends it with the language at its next start-up anyway.
function apvB64u(buf) {
  const u8 = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function apvKeyBytes(b64u) {
  const raw = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(raw + '==='.slice((raw.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const old = event.oldSubscription;
    // The current server key (it may have been rotated since the old subscription was made).
    let pubKey = '';
    try {
      const cfgRes = await fetch(apvAppUrl('api/push/config'), { credentials: 'same-origin', cache: 'no-store' });
      const cfg = cfgRes.ok ? await cfgRes.json() : null;
      if (cfg && cfg.enabled && cfg.publicKey) pubKey = String(cfg.publicKey);
    } catch (_) {}
    if (!pubKey) {
      try {
        const dcRes = await fetch(apvAppUrl('api/day-close-push'), { credentials: 'same-origin', cache: 'no-store' });
        const dcCfg = dcRes.ok ? await dcRes.json() : null;
        if (dcCfg && dcCfg.vapidPublicKey) pubKey = String(dcCfg.vapidPublicKey);
      } catch (_) {}
    }
    if (!pubKey) return;
    let sub = event.newSubscription;
    const subKey = sub && sub.options && sub.options.applicationServerKey ? apvB64u(sub.options.applicationServerKey) : '';
    let usedKey = subKey;
    if (!sub || (subKey && subKey !== pubKey)) {
      if (sub) { try { await sub.unsubscribe(); } catch (_) {} }
      usedKey = pubKey;
      sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: apvKeyBytes(pubKey) });
    }
    const j = sub.toJSON();
    const oldEp = (old && old.endpoint) || '';
    // No language here: the server keeps the one stored with the subscription this one replaces.
    // only_if_replaces ensures Day-Close-only seats are not silently enrolled into Approvals Push.
    await fetch(apvAppUrl('api/push/subscribe'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, server_key: usedKey || pubKey, replaces: oldEp, only_if_replaces: true })
    }).catch(() => {});
    if (oldEp) {
      await fetch(apvAppUrl('api/day-close-push'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'rotate', subscription: j, replaces: oldEp })
      }).catch(() => {});
    }
  })().catch(() => {}));
});
