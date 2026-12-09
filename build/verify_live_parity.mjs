#!/usr/bin/env node
/**
 * build/verify_live_parity.mjs
 *
 * Post-deploy live parity & security verification gate for ISABI Systems.
 *
 * Phases:
 *   A. Release diff: compares live `/app/sw.js` against `isabi` (HEAD + WT),
 *      `isabi-app` (HEAD + WT), and `ISABICommandReleasesReference.md`, failing
 *      on any shell version regression.
 *   B. Edge security & asset hygiene HTTP probes (`401` `/app/api/users`,
 *      `204` `OPTIONS`, `404` internal build/config/seed paths, HSTS + XFO + XCTO).
 *   C. Headless Chromium/Edge 6-industry hub, sub-tab & system-tray walk with
 *      sync quarantine (`__MFG_HEADLESS_TEST = true`) and $0-quota LLM stubbing
 *      by default (`--allow-live-llm` to opt in).
 *   D. Interactive click suite across 30+ studios, modals, forms, inspectors &
 *      drawers (including Mfg `#aieMfgVoiceStrip` + `#aieMfgOpenBatchBtn` ->
 *      `#aiBatchIntakeModal`, sibling `#aieIndVoiceStrip`, `#treasuryForecastModal`,
 *      `#inventoryOptimizerModal`, `#tabletKeysModal`, `#rolePermissionsMatrixPanel`).
 *   E. Release-log `#id` code + DOM/visibility audit across every `live` release
 *      (`#id:conditional` = code presence only), plus optional `--sync-release-log`
 *      status-line updater (never rewrites a hand-written status line).
 *      Release log: THEO_RELEASE_LOG, `--release-log`, else ~/bhfirms/memory.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadlessBrowser } from './_headless_browser.mjs';
import { cmpVer, parseReleaseLog, syncReleaseLogStatusLines } from './_release_log.mjs';
import { EXIT_SERVER_ERROR, isServerErrorStatus, probeWithRetry } from './_http_probe.mjs';
import { readGateScope } from './_gate_scope.mjs';

const gateScope = readGateScope();
const tStart = Date.now();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ISABI_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    url: 'https://isabisystems.com/app/?demo=1&autologin=1&nosse=1',
    syncReleaseLog: false,
    allowLiveLlm: false,
    skipEdgeHttp: false,
    smokeBrowser: false,
    // THEO memory folder (Cloudflare memory vault). Absent in CI: Phase E is skipped and Phase A
    // compares the live shell with the repo heads only (it still runs and passes).
    releaseLogPath: process.env.THEO_RELEASE_LOG || path.join(
      os.homedir(),
      'bhfirms',
      'memory',
      'ISABICommandReleasesReference.md'
    ),
    devRepoPath: process.env.ISABI_APP_REPO || path.resolve(ISABI_ROOT, '..', 'isabi-app'),
    jsonOut: ''
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (a.startsWith('--url=')) opts.url = a.slice(6);
    else if (a === '--sync-release-log') opts.syncReleaseLog = true;
    else if (a === '--allow-live-llm') opts.allowLiveLlm = true;
    else if (a === '--skip-edge-http') opts.skipEdgeHttp = true;
    else if (a === '--smoke-browser') opts.smokeBrowser = true;
    else if (a === '--release-log' && argv[i + 1]) opts.releaseLogPath = argv[++i];
    else if (a.startsWith('--release-log=')) opts.releaseLogPath = a.slice(14);
    else if (a === '--dev-repo' && argv[i + 1]) opts.devRepoPath = argv[++i];
    else if (a === '--json-out' && argv[i + 1]) opts.jsonOut = argv[++i];
    else if (a.startsWith('--json-out=')) opts.jsonOut = a.slice(11);
  }
  return opts;
}

const OPTS = parseArgs(process.argv);
const TARGET_URL = new URL(OPTS.url);
const IS_LOCAL_TARGET = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(TARGET_URL.hostname);
const ORIGIN = TARGET_URL.origin;
const APP_BASE_PATH = TARGET_URL.pathname.startsWith('/app') ? '/app/' : '/';
const APP_ORIGIN_BASE = `${ORIGIN}${APP_BASE_PATH}`;

const NON_DOM_PROSE_TOKENS = new Set([
  'idx', // v19.6.240 prose reference to SharePoint workbook `#idx` suffixes
  'hsp_expenses', // Hospitality hub route alias (`targetHubView: 'hsp_expenses'` -> `expenses`)
  'NNN' // v19.6.262 prose: voucher reference format `#NNN`
]);

// Hidden <input type="file"> or master-checkbox sub-controls that live in DOM with 0x0 or clipped styling
// Anchors a later release removed on purpose (owner decisions); older release entries keep naming them.
const RETIRED_RELEASE_ANCHORS = new Set([
  // v19.6.289: studio shortcuts left the Cash Flow & Treasury tabs (they live on Overview, Dashboards and their own pages)
  'cfWhatIfBtn', 'cfCollectionForecastBtn', 'cfPayablesOptimizerBtn', 'cfInventoryOptimizerBtn',
  // Cash Flow declutter: retired redundant inline brief buttons, till scrubber bar, start-date/sibling strips & 4th combined card
  'cfLiquidityBriefBtn', 'cfListenBriefBtn', 'cfTillValTot', 'cfTillStartWarn', 'cfSiblingTillOff',
  'cfTillScrub', 'cfTillScrubDayBtn', 'cfTillScrubHover', 'cfTillScrubNext', 'cfTillScrubPrev',
  'cfTillScrubRange', 'cfTillScrubSegPill', 'cfTillScrubUsd', 'cfTillScrubZoom',
  'cfTillScrubDate', 'cfTillScrubIn', 'cfTillScrubOut', 'cfTillScrubLbp', 'cfTillScrubReset',
  // Entry modal Module switcher: retired v19.6.435 #modalIndustryQuickBar and replaced #ideUnsavedPrompt with #indUnsavedPrompt
  'modalIndustryQuickBar', 'ideUnsavedPrompt',
  // v19.6.485 Attendance & OT Policy streamline: retired policy-level & legacy Tab 3 grace inputs (Work Shifts own baseline grace)
  'ssmEarlyGraceInput', 'pgmGrace', 'pgmEarlyGrace',
  // v19.6.489 Policy & Perks Studio: retired shift-owned grace controls (IN/OUT grace is exclusively Policy-owned)
  'ssmResetShiftGraceBtn', 'stmExcGrace', 'stmExcEarlyGrace',
  // Unified Sites table on #raw: retired duplicate #sitesPanel into #rawSiteBalPanel
  'sitesPanel'
]);

const NON_VISUAL_DOM_IDS = new Set([
  'indEntryScanFileInput',
  'permSelectAllTabsPagesCb'
]);

const CONDITIONAL_ROUTE_OR_STATE_IDS = new Set([
  // Auth / logged-out / PIN / step-up / non-demo Owner-only overlays (`canManageTabletKeys` requires `!isDemoSandboxSession()`)
  'authGate', 'loginScreen', 'loginCard', 'loginForm', 'quickSeatList',
  'pinSetupOverlay', 'stepUpAuthModal', 'suaPinInput', 'suaAiBriefBox', 'nuRolePopover', 'nu_auth_mode',
  'tabletKeysModal', 'kioskStationKeysOpenBtn',
  // Mobile-only navigation chrome (desktop viewport is 1440x900)
  'mobileSubnav', 'mobileBottomNav', 'mobileDrawer', 'mobilePageGuideBtn', 'mobileLangBtn', 'mobileSearchBtn',
  // Dedicated `?kiosk=*` URL mode, live WebRTC camera hardware, QR phone scan & split OCR preview
  'thermalPrintModal', 'docCamModal', 'docCamCardSubBar', 'docCamTopDeck', 'docCamConfirmBtn',
  'docCamGuide', 'docCamPhoneQrBtn', 'pscCardSubBar', 'phoneScanCompanionShell',
  'ssPageSwitcher', 'ssSplitPreviewPane', 'faceCamVideo', 'faceEnrollModal',
  'entryUnsavedPrompt', 'indUnsavedPrompt', 'telHistoryReconDrawer',
  // Conditional transient states (mutually exclusive reopen toggle, fuzzy hint, pinned cover note, tour spotlight, folded/chip-only Cash Flow panels)
  'hldReopenAllEntitiesBtn', 'pgTourSpotlight', 'pgTourCard', 'pgInlineAnswerBox', 'stmtPinnedCoverNote', 'aieFuzzyPartyHint',
  'cfAppOnlyStrip', 'cfSalesPanel', 'cfExpPanel', 'cfBorPanel', 'cfBorUnsplitRow',
  'cfSalPanel', 'cfExtPanel', 'cfExtdConvPanel', 'cfConvOnlyPanel'
]);

// Narrow prefix exemption strictly for dedicated `?kiosk=` mode, biometric camera, and pre-login overlays
// (never matches #tillRecentPanel, #stepUpWatchdogPanel, or #kioskStationKeysOpenBtn)
const KIOSK_OR_AUTH_OVERLAY_PREFIX_RE = /^(kiosk(?!StationKeysOpenBtn)|wall|pump|scale|face|login|pinSetup|nu_|nuRole|stepUpAuth)/;

const checks = [];
function pass(name, detail = '') {
  checks.push({ ok: true, name, detail });
  console.log(`PASS  ${name}${detail ? ' - ' + detail : ''}`);
}
function fail(name, detail = '') {
  checks.push({ ok: false, name, detail });
  console.error(`FAIL  ${name}${detail ? ' - ' + detail : ''}`);
}
function info(name, detail = '') {
  console.log(`INFO  ${name}${detail ? ' - ' + detail : ''}`);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function extractShellVer(text) {
  const m = String(text || '').match(/v19\.\d+\.\d+/);
  return m ? m[0] : '';
}

function readGitFileVer(repoDir, relPath) {
  try {
    if (!fs.existsSync(repoDir)) return '';
    const out = execFileSync('git', ['show', `HEAD:${relPath}`], {
      cwd: repoDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return extractShellVer(out);
  } catch (_) {
    return '';
  }
}

function readWtFileVer(repoDir, relPath) {
  try {
    const p = path.join(repoDir, relPath);
    if (!fs.existsSync(p)) return '';
    return extractShellVer(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    return '';
  }
}

// A server error in the first seconds after an upload is the host still settling, not the release (2026-12-01,
// v19.6.502: one HTTP 500 for /app/sw.js stopped a batch that was live and unpushed for 20 minutes). Each probe that
// meets a 5xx answer or gets no answer is asked again by probeWithRetry (_http_probe.mjs); what was met is counted in
// `serverErrors`, and a run that still fails after having met one ends with EXIT_SERVER_ERROR, which tells
// deploy_cloudflare.py to wait and run the whole check once more. A failure with no server error in sight exits 1.
const serverErrors = { count: 0, first: '' };
function noteServerError(what) {
  serverErrors.count += 1;
  if (!serverErrors.first) serverErrors.first = String(what || '').slice(0, 200);
}

async function fetchHttpProbe(urlStr, method = 'GET') {
  return probeWithRetry(urlStr, method, {
    onServerError: (what, attempt, more) => {
      noteServerError(what);
      info('server-error', `${what}${more ? `; asking again (${attempt} of ${attempt + more})` : '; no tries left'}`);
    }
  });
}

async function createCdpClient(wsUrl, handlers = {}) {
  const ws = new WebSocket(wsUrl);
  let msgId = 0;
  const pending = new Map();

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Timed out connecting to CDP WebSocket')), 10000);
    ws.onopen = () => { clearTimeout(t); resolve(); };
    ws.onerror = err => { clearTimeout(t); reject(err instanceof Error ? err : new Error('CDP WebSocket error')); };
  });

  const client = {
    send(method, params = {}, timeoutMs = 25000) {
      return new Promise((resolve, reject) => {
        const id = ++msgId;
        const timer = setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`CDP timeout on ${method}`));
          }
        }, timeoutMs);
        pending.set(id, {
          resolve: v => { clearTimeout(timer); resolve(v); },
          reject: e => { clearTimeout(timer); reject(e); }
        });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    async evaluate(expression, timeoutMs = 45000) {
      const r = await client.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true
      }, timeoutMs);
      if (r.exceptionDetails) {
        const desc = r.exceptionDetails.exception
          ? (r.exceptionDetails.exception.description || r.exceptionDetails.text)
          : r.exceptionDetails.text;
        throw new Error(desc || 'Runtime.evaluate exception');
      }
      return r.result ? r.result.value : undefined;
    },
    close() {
      for (const [id, p] of pending.entries()) {
        pending.delete(id);
        p.reject(new Error('CDP client closed'));
      }
      try { ws.close(); } catch (_) {}
    }
  };

  ws.onclose = () => {
    for (const [id, p] of pending.entries()) {
      pending.delete(id);
      p.reject(new Error('CDP WebSocket closed unexpectedly'));
    }
  };
  ws.onmessage = async ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
      return;
    }
    if (typeof handlers.onEvent === 'function') {
      await handlers.onEvent(msg, client);
    }
  };

  return client;
}

async function runSmokeBrowserCheck() {
  let session = null;
  let cdp = null;
  try {
    session = await launchHeadlessBrowser({
      width: 1440,
      height: 900,
      onCandidateFailed: a => info('browser-fallback', `${a.bin} did not start, trying next`)
    });
    cdp = await createCdpClient(session.pageTarget.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    const ua = await cdp.evaluate('navigator.userAgent', 10000);
    if (typeof ua !== 'string' || !ua.trim()) {
      throw new Error('navigator.userAgent returned empty value');
    }
    pass('smoke-browser', `${session.browserBin} (${ua.slice(0, 80)})`);
  } catch (err) {
    if (err && err.code === 'NO_BROWSER_BINARY') {
      fail('smoke-browser-binary', err.message);
    } else {
      fail('smoke-browser', err && err.message ? err.message : String(err));
    }
  } finally {
    if (cdp) cdp.close();
    if (session) await session.close();
  }
  const passCount = checks.filter(c => c.ok).length;
  const failCount = checks.filter(c => !c.ok).length;
  gateScope.logFilteredRun('verify_live_parity', tStart);
  console.log(`\nLive Parity Summary: ${passCount}/${checks.length} passed (${failCount} failed)`);
  process.exit(failCount > 0 ? 1 : 0);
}

function buildDeterministicAiStubPayload(postBodyStr) {
  let task = 'generic';
  try {
    const parsed = JSON.parse(postBodyStr || '{}');
    task = String(parsed.task || parsed.mode || 'generic');
  } catch (_) {}
  const responseObj = {
    ok: true,
    mode: 'parity_stub_zero_quota',
    task,
    note: 'Deterministic parity stub active. All ledger figures remain 100% rule-computed.',
    summary: 'Deterministic parity stub active. Review variances directly in the table.',
    bullets: [
      'Deterministic ledger figures verified.',
      'Zero external LLM tokens consumed during parity gate.',
      'Review highlighted operational rows.'
    ],
    draft_en: 'Dear Counterparty, kindly confirm the scheduled balance at your earliest convenience.',
    draft_ar: 'يرجى تأكيد الرصيد المجدول في أقرب وقت ممكن.',
    draft_fr: 'Veuillez confirmer le solde prevu dans les meilleurs delais.'
  };
  return JSON.stringify(responseObj);
}

async function main() {
  if (OPTS.smokeBrowser) {
    await runSmokeBrowserCheck();
    return;
  }
  const report = {
    timestamp: new Date().toISOString(),
    targetUrl: OPTS.url,
    versions: {},
    edgeSecurity: [],
    walk: null,
    launchers: [],
    releaseAnchorAudit: null,
    runtimeExceptions: []
  };

  // =========================================================================
  // PHASE A: Release & Git/WT Version Diff + Anti-Regression Gate
  // =========================================================================
  const swUrl = `${APP_ORIGIN_BASE}sw.js?t=${Date.now()}`;
  const liveSwProbe = await fetchHttpProbe(swUrl, 'GET');
  const liveVer = extractShellVer(liveSwProbe.text);
  const deployHeadVer = readGitFileVer(ISABI_ROOT, 'app/sw.js');
  const deployWtVer = readWtFileVer(ISABI_ROOT, 'app/sw.js');
  const devHeadVer = readGitFileVer(OPTS.devRepoPath, 'sw.js');
  const devWtVer = readWtFileVer(OPTS.devRepoPath, 'sw.js');

  report.versions = { liveVer, deployHeadVer, deployWtVer, devHeadVer, devWtVer };
  info(
    'version-matrix',
    `live=${liveVer || 'NONE'} | isabi(HEAD=${deployHeadVer || '?'}, WT=${deployWtVer || '?'}) | isabi-app(HEAD=${devHeadVer || '?'}, WT=${devWtVer || '?'})`
  );

  if (!liveVer) {
    fail('phaseA-live-sw-version', `Could not read SHELL_CACHE version from ${swUrl} (HTTP ${liveSwProbe.status})`);
  } else {
    pass('phaseA-live-sw-version', `${swUrl} serving ${liveVer}`);
  }

  const parsedLog = parseReleaseLog(OPTS.releaseLogPath);
  if (parsedLog.exists || !IS_LOCAL_TARGET) {
    let highestRecordedLive = 'v19.6.200';
    for (const e of parsedLog.entries) {
      if (/\blive\b/i.test(e.statusText) && !/\bpending\b/i.test(e.statusText)) {
        if (cmpVer(e.ver, highestRecordedLive) > 0) highestRecordedLive = e.ver;
      }
    }
    if (!IS_LOCAL_TARGET) {
      if (deployHeadVer && cmpVer(deployHeadVer, highestRecordedLive) > 0) highestRecordedLive = deployHeadVer;
      if (deployWtVer && cmpVer(deployWtVer, highestRecordedLive) > 0) highestRecordedLive = deployWtVer;
    }
    if (liveVer && cmpVer(liveVer, highestRecordedLive) < 0) {
      fail('phaseA-anti-regression', `Live version ${liveVer} is behind expected ${highestRecordedLive}`);
    } else {
      pass('phaseA-anti-regression', `Live ${liveVer} >= baseline ${highestRecordedLive}`);
    }

    const pendingCommitted = parsedLog.entries
      .filter(e => cmpVer(e.ver, liveVer) > 0 && (cmpVer(e.ver, devHeadVer || 'v0.0.0') <= 0 || cmpVer(e.ver, deployHeadVer || 'v0.0.0') <= 0))
      .map(e => e.ver);
    const uncommittedVers = [];
    if (devWtVer && devHeadVer && cmpVer(devWtVer, devHeadVer) > 0) uncommittedVers.push(`isabi-app WT=${devWtVer}`);
    if (deployWtVer && deployHeadVer && cmpVer(deployWtVer, deployHeadVer) > 0) uncommittedVers.push(`isabi WT=${deployWtVer}`);

    info('release-status-summary', [
      `LIVE<=${liveVer}`,
      `COMMITTED_PENDING=[${pendingCommitted.join(', ') || 'none'}]`,
      `UNCOMMITTED=[${uncommittedVers.join(', ') || 'none'}]`
    ].join(' | '));
  } else {
    info('phaseA-release-log', `Release log not found at ${OPTS.releaseLogPath} (skipping release-log diff)`);
  }

  // =========================================================================
  // PHASE B: Edge Security & Asset Hygiene HTTP Probes (Suggestion 1 Gate)
  // =========================================================================
  if (!IS_LOCAL_TARGET && !OPTS.skipEdgeHttp) {
    const secProbes = [
      { label: 'showcase-root', method: 'GET', path: '/', expectStatus: [200], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'app-sw', method: 'GET', path: '/app/sw.js', expectStatus: [200], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'api-users-unauth-401', method: 'GET', path: '/app/api/users', expectStatus: [401], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'api-seed-unauth-401', method: 'GET', path: '/app/api/seed/core', expectStatus: [401], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'api-options-204', method: 'OPTIONS', path: '/app/api/users', expectStatus: [204], zeroBody: true, requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'api-kiosk-options-204', method: 'OPTIONS', path: '/app/api/kiosk/verify', expectStatus: [204], zeroBody: true, requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'block-build-script', method: 'GET', path: '/build/assemble.py', expectStatus: [404], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'block-wrangler-toml', method: 'GET', path: '/wrangler.toml', expectStatus: [404], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'block-migrations-sql', method: 'GET', path: '/migrations/0001_schema.sql', expectStatus: [404], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'block-app-server-py', method: 'GET', path: '/app/server.py', expectStatus: [404], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'block-raw-seed-core', method: 'GET', path: '/app/js/seed_core.json', expectStatus: [404], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'block-raw-seed-records', method: 'GET', path: '/app/js/seed_records.json', expectStatus: [404], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'block-raw-seed-industries', method: 'GET', path: '/app/js/seed_industries.json', expectStatus: [404], requireHsts: true, requireXfo: true, requireXcto: true },
      { label: 'allow-demo-seed-core', method: 'GET', path: '/app/js/seed_demo_core.json', expectStatus: [200], requireHsts: true, requireXfo: true, requireXcto: true }
    ];

    for (const sp of secProbes) {
      const pRes = await fetchHttpProbe(`${ORIGIN}${sp.path}`, sp.method);
      const statusOk = sp.expectStatus.includes(pRes.status);
      const bodyOk = !sp.zeroBody || pRes.bodyBytes === 0;
      const hstsOk = !sp.requireHsts || Boolean(pRes.headers['strict-transport-security']);
      const xfoOk = !sp.requireXfo || /^(DENY|SAMEORIGIN)$/i.test(String(pRes.headers['x-frame-options'] || ''));
      const xctoOk = !sp.requireXcto || /^nosniff$/i.test(String(pRes.headers['x-content-type-options'] || ''));
      const allOk = statusOk && bodyOk && hstsOk && xfoOk && xctoOk;
      report.edgeSecurity.push({
        label: sp.label,
        path: sp.path,
        method: sp.method,
        status: pRes.status,
        hsts: Boolean(pRes.headers['strict-transport-security']),
        xfo: pRes.headers['x-frame-options'] || null,
        xcto: pRes.headers['x-content-type-options'] || null,
        ok: allOk
      });
      if (allOk) {
        pass(`phaseB-${sp.label}`, `${sp.method} ${sp.path} -> ${pRes.status} (HSTS=${Boolean(pRes.headers['strict-transport-security'])}, XFO=${pRes.headers['x-frame-options'] || 'n/a'})`);
      } else {
        fail(`phaseB-${sp.label}`, `${sp.method} ${sp.path} -> status=${pRes.status} bytes=${pRes.bodyBytes} hsts=${Boolean(pRes.headers['strict-transport-security'])} xfo=${pRes.headers['x-frame-options'] || 'none'} xcto=${pRes.headers['x-content-type-options'] || 'none'}`);
      }
    }
  } else {
    info('phaseB-edge-security', 'Skipped remote Edge static/headers probes (local target or --skip-edge-http)');
  }

  // =========================================================================
  // Fetch Live Served Code Bundle Tokens (for Phase E `#id` Code Presence Audit)
  // =========================================================================
  const codeParts = [];
  const appIndexProbe = await fetchHttpProbe(APP_ORIGIN_BASE, 'GET');
  codeParts.push(appIndexProbe.text);
  if (!IS_LOCAL_TARGET) {
    try {
      const rootProbe = await fetchHttpProbe(`${ORIGIN}/`, 'GET');
      if (rootProbe.status === 200) codeParts.push(rootProbe.text);
    } catch (_) {}
  }
  const assetRefs = new Set();
  const assetRe = /(?:(?:src|href)="([^"]+\.(?:js|css)(?:\?[^"]*)?)"|['"]((?:js|css)\/[A-Za-z0-9_./-]+\.(?:js|css)(?:\?[^'"\s]*)?)['"])/g;
  let am;
  while ((am = assetRe.exec(appIndexProbe.text)) !== null) {
    const ref = am[1] || am[2];
    if (!ref) continue;
    if (/^https?:\/\//i.test(ref) && !ref.startsWith(ORIGIN)) continue;
    if (/seed_.*\.json/i.test(ref)) continue;
    const absUrl = new URL(ref, APP_ORIGIN_BASE).toString();
    assetRefs.add(absUrl);
  }
  for (const aUrl of assetRefs) {
    try {
      const aProbe = await fetchHttpProbe(aUrl, 'GET');
      if (aProbe.status === 200) codeParts.push(aProbe.text);
    } catch (_) {}
  }
  const servedCodeTokens = new Set((codeParts.join('\n').match(/[A-Za-z][A-Za-z0-9_-]{2,}/g)) || []);
  info('served-bundle-indexed', `${assetRefs.size} assets indexed (${servedCodeTokens.size.toLocaleString()} unique tokens)`);

  // =========================================================================
  // PHASE C: Headless CDP Boot + 6-Industry Hub, Sub-Tab & System-Tray Walk
  // =========================================================================
  let session = null;
  let cdp = null;
  const runtimeExceptions = [];
  const cdpSend = (method, params, timeoutMs) => cdp.send(method, params, timeoutMs);
  const evaluate = (expression, timeoutMs) => cdp.evaluate(expression, timeoutMs);

  try {
    session = await launchHeadlessBrowser({
      width: 1440,
      height: 900,
      onCandidateFailed: a => info('browser-fallback', `${a.bin} did not start, trying next`)
    });
    cdp = await createCdpClient(session.pageTarget.webSocketDebuggerUrl, {
      onEvent: async (msg, client) => {
        if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params && msg.params.exceptionDetails;
          const text = (d && ((d.exception && d.exception.description) || d.text)) || 'Unknown exception';
          runtimeExceptions.push(text.slice(0, 300));
        } else if (msg.method === 'Network.responseReceived') {
          // The page's own requests: a 5xx from this site during the walk is the same passing trouble.
          const r = msg.params && msg.params.response;
          if (r && isServerErrorStatus(r.status) && String(r.url || '').startsWith(ORIGIN)) {
            noteServerError(`HTTP ${r.status} for ${String(r.url).split('?')[0]} (in the page)`);
          }
        } else if (msg.method === 'Fetch.requestPaused') {
          const { requestId, request } = msg.params;
          try {
            const stubBody = buildDeterministicAiStubPayload(request && request.postData);
            await client.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: 'application/json; charset=utf-8' },
                { name: 'Cache-Control', value: 'no-store' }
              ],
              body: Buffer.from(stubBody, 'utf8').toString('base64')
            });
          } catch (_) {
            try { await client.send('Fetch.continueRequest', { requestId }); } catch (__) {}
          }
        }
      }
    });

    await cdpSend('Runtime.enable');
    await cdpSend('Page.enable');
    try { await cdpSend('Network.enable'); } catch (_) { /* only feeds the server-error count */ }
    await cdpSend('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__MFG_HEADLESS_TEST = true;'
    });
    await cdpSend('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });

    if (!OPTS.allowLiveLlm) {
      await cdpSend('Fetch.enable', {
        patterns: [
          { urlPattern: '*/api/ai-edge*', requestStage: 'Request' },
          { urlPattern: '*/api/ask*', requestStage: 'Request' }
        ]
      });
      info('llm-quota-guard', 'Stubbing /api/ai-edge and /api/ask via CDP Fetch ($0 Gemini quota burn)');
    }

    await cdpSend('Page.navigate', { url: OPTS.url }, 90000);

    // Wait for Command Center boot + seed records ready + #authGate sign-in
    // Note: when window.__MFG_HEADLESS_TEST is true, app.js intentionally pauses on #authGate
    // even with autologin=1 until a quick-seat or demo sandbox button is clicked.
    const bootTimeoutMs = Number(process.env.ISABI_PARITY_BOOT_TIMEOUT_MS) || (IS_LOCAL_TARGET ? 45000 : 240000);
    const bootDeadline = Date.now() + bootTimeoutMs;
    let booted = false;
    while (Date.now() < bootDeadline) {
      try {
        const state = await evaluate(`(() => {
          const seedOk = Boolean(window.MFG_SEED && window.MFG_SEED._recordsReady && window.MFG_ENTERPRISE && window.MFG_AI_EDGE);
          if (!seedOk) return { ready: false };
          const gateEl = document.getElementById('authGate') || document.getElementById('loginScreen');
          const gateLocked = Boolean(document.body.classList.contains('locked') || (gateEl && !gateEl.hidden && getComputedStyle(gateEl).display !== 'none'));
          if (gateLocked) {
            const seat = document.querySelector('[data-quick-seat*="hussein"], [data-quick-seat], #authDemoBtn, #enterDemoBtn, [data-demo-enter]');
            if (seat) seat.click();
            return { ready: false, clickedSeat: Boolean(seat) };
          }
          const wsEl = document.getElementById('workspace');
          return { ready: Boolean(wsEl && wsEl.offsetParent !== null && wsEl.children.length > 0) };
        })()`, 15000);
        if (state && state.ready) {
          booted = true;
          break;
        }
      } catch (_) {}
      await sleep(300);
    }
    if (!booted) {
      throw new Error(`Timed out waiting for Command Center workspace at ${OPTS.url}`);
    }
    pass('phaseC-app-boot', 'Command Center workspace booted & demo Owner session active');

    const allLogIds = parsedLog.exists
      ? Array.from(new Set(parsedLog.entries.flatMap(e => e.ids))).filter(id => !NON_DOM_PROSE_TOKENS.has(id))
      : [];

    // Execute full 6-industry walk inside page (or filtered subset when ISABI_GATE_INDUSTRIES / ISABI_GATE_VIEWS is set)
    const walkRes = await evaluate(`(async () => {
      const IDS = ${JSON.stringify(allLogIds)};
      const GS = ${JSON.stringify(gateScope.serializable())};
      const ent = window.MFG_ENTERPRISE;
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const vis = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        let p = el;
        while (p && p !== document.documentElement) {
          const c = getComputedStyle(p);
          if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) === 0) return false;
          p = p.parentElement;
        }
        return true;
      };
      const catalog = typeof ent.getCompanyCatalog === 'function' ? ent.getCompanyCatalog() : [];
      const pickCo = (preferred, industryRe) => {
        if (catalog.some(c => c && c.key === preferred)) return preferred;
        const byInd = catalog.find(c => c && industryRe.test(String(c.industry || '')));
        return byInd ? byInd.key : preferred;
      };
      const FULL_COS = [
        'manufacturing-group',
        pickCo('bdeirholding', /Holding/i),
        pickCo('blanca', /Hospitality/i),
        pickCo('shacman', /Trading/i),
        pickCo('4235company', /Real Estate/i),
        pickCo('insurance', /Insurance/i)
      ];
      const IND_BY_IDX = ['mfg', 'hld', 'hsp', 'trd', 're', 'ins'];
      const COS = !GS.isFiltered ? FULL_COS : FULL_COS.filter((_, idx) => GS.industries.includes(IND_BY_IDX[idx]));
      const wantView = v => !GS.isFiltered || GS.allViews || GS.views.includes(v);
      const seenVisible = {};
      const seenDom = {};
      const walked = [];
      const errors = [];
      const mojibakeHits = [];

      const scan = tag => {
        const ws = document.getElementById('workspace');
        if (ws && /Â·|â€|Ãƒ/.test(ws.textContent || '')) {
          if (mojibakeHits.length < 10) mojibakeHits.push(tag);
        }
        for (const id of IDS) {
          const el = document.getElementById(id);
          if (!el) continue;
          if (!seenDom[id]) seenDom[id] = [];
          if (seenDom[id].length < 3) seenDom[id].push(tag);
          if (vis(el)) {
            if (!seenVisible[id]) seenVisible[id] = [];
            if (seenVisible[id].length < 3) seenVisible[id].push(tag);
          }
        }
      };

      for (const co of COS) {
        try { ent.selectCompanyScope(co); } catch (e) { errors.push(co + ' select: ' + e.message); continue; }
        await sleep(220);
        if (GS.isFiltered && !GS.allViews) {
          for (const tv of GS.views) {
            try { ent.setView(tv); } catch (e) { errors.push(co + '/' + tv + ': ' + e.message); continue; }
            await sleep(80);
            walked.push(co + '/' + tv);
            scan(co + '/' + tv);
          }
          continue;
        }
        const hubs = Array.from(document.querySelectorAll('#sidebarNav .nav-item'))
          .filter(n => n.offsetParent)
          .map(n => n.dataset.view)
          .filter(Boolean);
        const tray = Array.from(document.querySelectorAll('#railSystemBar [data-view]'))
          .map(n => n.dataset.view)
          .filter(Boolean);
        const done = new Set();
        for (const hub of hubs.concat(tray)) {
          if (done.has(hub)) continue;
          if (!wantView(hub)) continue;
          try { ent.setView(hub); } catch (e) { errors.push(co + '/' + hub + ': ' + e.message); continue; }
          await sleep(90);
          done.add(hub);
          walked.push(co + '/' + hub);
          scan(co + '/' + hub);
          const subs = Array.from(document.querySelectorAll('#hubSubtabBar [data-hub-subtab]'))
            .map(n => n.dataset.hubSubtab)
            .filter(Boolean);
          for (const sv of subs) {
            if (done.has(sv)) continue;
            if (!wantView(sv)) continue;
            try { ent.setView(sv); } catch (e) { errors.push(co + '/' + sv + ': ' + e.message); continue; }
            await sleep(75);
            done.add(sv);
            walked.push(co + '/' + sv);
            scan(co + '/' + sv);
          }
        }
      }

      window.__PARITY_WALK = { COS, FULL_COS, seenVisible, seenDom, walked };
      return {
        companies: COS,
        walkedCount: walked.length,
        errors,
        mojibakeHits,
        domCount: Object.keys(seenDom).length,
        visCount: Object.keys(seenVisible).length
      };
    })()`, 240000);

    report.walk = walkRes;
    const minWalked = !gateScope.isFiltered ? 220 : (gateScope.allViews ? gateScope.scaleMin(220, walkRes.companies.length, 6, 1) : Math.max(1, walkRes.companies.length * gateScope.views.length));
    if (walkRes.walkedCount >= minWalked && walkRes.errors.length === 0 && walkRes.mojibakeHits.length === 0) {
      pass('phaseC-6-industry-walk', `${walkRes.walkedCount} views walked across ${walkRes.companies.length} industries (0 nav errors, 0 mojibake)`);
    } else {
      fail('phaseC-6-industry-walk', `walked=${walkRes.walkedCount} (min=${minWalked}), errors=${JSON.stringify(walkRes.errors)}, mojibake=${JSON.stringify(walkRes.mojibakeHits)}`);
    }

    // =========================================================================
    // PHASE D: Interactive Studio, Modal, Form & Drawer Click Suite (30+ Launchers)
    // =========================================================================
    const clickSuite = await evaluate(`(async () => {
      const IDS = ${JSON.stringify(allLogIds)};
      const GS = ${JSON.stringify(gateScope.serializable())};
      const ent = window.MFG_ENTERPRISE;
      const W = window.__PARITY_WALK || { FULL_COS: ['manufacturing-group', 'bdeirholding', 'blanca', 'shacman', '4235company', 'insurance'], seenVisible: {}, seenDom: {} };
      const [M, HLD, HSP, TRD, RE, INS] = W.FULL_COS || ['manufacturing-group', 'bdeirholding', 'blanca', 'shacman', '4235company', 'insurance'];
      const coIndMap = { [M]: 'mfg', [HLD]: 'hld', [HSP]: 'hsp', [TRD]: 'trd', [RE]: 're', [INS]: 'ins' };
      const inScope = (co, view) => {
        if (!GS.isFiltered) return true;
        const ind = co === 'all' ? null : coIndMap[co];
        const indOk = ind ? GS.industries.includes(ind) : (GS.industries.includes('mfg') || GS.industries.includes('hld'));
        const viewOk = GS.allViews || GS.views.includes(view);
        return indOk && viewOk;
      };
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const $ = id => document.getElementById(id);
      const vis = el => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        let p = el;
        while (p && p !== document.documentElement) {
          const c = getComputedStyle(p);
          if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) === 0) return false;
          p = p.parentElement;
        }
        return true;
      };
      const recordSeen = (ids, tag) => {
        for (const id of ids) {
          const el = $(id);
          if (!el) continue;
          if (!W.seenDom[id]) W.seenDom[id] = [];
          if (W.seenDom[id].length < 3) W.seenDom[id].push(tag);
          if (vis(el)) {
            if (!W.seenVisible[id]) W.seenVisible[id] = [];
            if (W.seenVisible[id].length < 3) W.seenVisible[id].push(tag);
          }
        }
      };
      const scanAllIds = tag => recordSeen(IDS, tag);
      const closeAll = async () => {
        for (let k = 0; k < 3; k++) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
          await sleep(60);
        }
        if (window.MFG_AI_EDGE && typeof window.MFG_AI_EDGE.closeBatchIntakeModal === 'function') {
          window.MFG_AI_EDGE.closeBatchIntakeModal();
        }
        for (const sel of ['#closeAiDrawerBtn', '#unsavedEntryDiscardBtn', '#indEntryModalCloseBtn', '#modalCloseBtn', '#entryModalClose', '#inspectorCloseBtn', '#tabletKeysCloseBtn', '[data-close-modal]', '.modal-close-btn', '.wi-close', '.cf-close', '.po-close', '.pg-close', '.popover-close', '[aria-label="Close"]']) {
          document.querySelectorAll(sel).forEach(b => { if (vis(b)) { try { b.click(); } catch (_) {} } });
        }
        await sleep(80);
      };
      const go = async (co, view) => {
        await closeAll();
        if (ent.STATE.company !== co) { ent.selectCompanyScope(co); await sleep(200); }
        ent.setView(view);
        await sleep(160);
      };
      const out = [];
      const test = async (label, co, view, clickTarget, expectIds, opts = {}) => {
        if (!inScope(co, view)) return;
        const row = { label, at: co + '/' + view, ok: [], missing: [], mojibake: false };
        try {
          await go(co, view);
          const btn = typeof clickTarget === 'function' ? clickTarget() : $(clickTarget);
          if (!btn || !vis(btn)) {
            row.error = 'launcher not visible: ' + (typeof clickTarget === 'string' ? clickTarget : label);
            out.push(row);
            return;
          }
          recordSeen([btn.id].filter(Boolean), label);
          btn.click();
          await sleep(opts.wait || 280);
          const seenInTest = new Set();
          const captureExpected = subTag => {
            recordSeen(expectIds, subTag);
            scanAllIds(subTag);
            for (const id of expectIds) {
              if (vis($(id))) seenInTest.add(id);
            }
          };
          captureExpected(label);
          const primary = $(expectIds[0]);
          if (primary && /Â·|â€|Ãƒ/.test(primary.textContent || '')) row.mojibake = true;
          if (opts.afterClick) {
            await opts.afterClick(row, captureExpected);
            captureExpected(label + ':after');
          }
          for (const id of expectIds) {
            (seenInTest.has(id) ? row.ok : row.missing).push(id);
          }
        } catch (e) {
          row.error = String(e && e.message ? e.message : e);
        }
        await closeAll();
        out.push(row);
      };

      const toggleIn = panelId => () => {
        const p = $(panelId);
        if (!p) return null;
        return Array.from(p.querySelectorAll('button')).find(b => /Toggle/i.test(b.id) || /^(Open|Show)\b/i.test((b.textContent || '').trim())) || null;
      };
      const newEntryBtn = () => $('newEntryBtn') || Array.from(document.querySelectorAll('button')).find(b => vis(b) && /New Entry/i.test(b.textContent || ''));

      // 1-6: CEO Overview Studios & Variance Brief (including v19.6.243 Treasury & Inventory)
      await test('what-if-studio', M, 'overview', 'ceoWhatIfBtn', ['whatIfSimulatorModal', 'wiBreakEvenBanner', 'wiApplyAlertRuleBtn', 'wiOpenPricingHubBtn', 'wiWhatsappDraftInput']);
      await test('collection-forecast-studio', M, 'overview', 'ceoCollectionForecastBtn', ['collectionForecastModal', 'cfCallListTable', 'cfWhatsappDraftInput']);
      await test('payables-optimizer-studio', M, 'overview', 'ceoPayablesOptimizerBtn', ['payablesOptimizerModal', 'poDisbursementTable', 'poWhatsappDraftInput']);
      await test('treasury-runway-studio', M, 'overview', 'ceoTreasuryForecastBtn', ['treasuryForecastModal']);
      await test('inventory-optimizer-studio', M, 'overview', 'ceoInventoryOptimizerBtn', ['inventoryOptimizerModal']);
      await test('ceo-variance-brief', M, 'overview', 'ceoVarianceBriefBtn', ['ceoPeriodSummaryPopover']);

      // 7: Topbar More menu (#langSwitch) + Page Guide (Key Insights | Interactive Tour | Ask & Share)
      if (!GS.isFiltered) {
        const topMoreBtn = $('topbarMoreBtn');
        if (topMoreBtn && vis(topMoreBtn)) {
          topMoreBtn.click();
          await sleep(140);
          scanAllIds('topbar-more-popover');
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
          await sleep(80);
        }
      }
      const openTopbarPageGuide = () => {
        let b = $('topbarPageGuideBtn');
        if (b && vis(b)) {
          recordSeen(['topbarPageGuideBtn', 'topbarPageListenBtn'], 'topbar-direct');
          return b;
        }
        const more = $('topbarMoreBtn') || $('mobileMoreBtn');
        if (more && vis(more)) {
          try { more.click(); } catch (_) {}
          recordSeen(['topbarPageGuideBtn', 'topbarPageListenBtn'], 'topbar-more-menu');
        }
        return $('topbarPageGuideBtn');
      };
      // v19.6.289: the Page Guide footer offers only the studios that suit the page; Overview keeps all five.
      await test('page-guide-studio-shortcuts', M, 'overview', openTopbarPageGuide,
        ['pageGuidePopover', 'pgOpenWhatIfBtn', 'pgOpenCollectionForecastBtn', 'pgOpenPayablesOptimizerBtn', 'pgOpenTreasuryForecastBtn', 'pgOpenInventoryOptimizerBtn'], { wait: 350 });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      await sleep(80);
      await test('page-guide-and-tour', M, 'cashflow', openTopbarPageGuide, ['pageGuidePopover', 'pgAskInput', 'pgMaturityBridgeCard', 'pgOpenTreasuryForecastBtn', 'pgWhatsappDraftInput'], {
        wait: 350,
        afterClick: async (row, captureExpected) => {
          const pg = $('pageGuidePopover');
          const askTabBtn = pg && (pg.querySelector('[data-pg-tab="ask"]') || Array.from(pg.querySelectorAll('button')).find(b => vis(b) && /ask|share/i.test(b.textContent || '')));
          if (askTabBtn) {
            askTabBtn.click();
            await sleep(200);
            captureExpected('page-guide-ask');
          }
          const tourBtn = pg && (pg.querySelector('[data-pg-tab="tour"]') || Array.from(pg.querySelectorAll('button')).find(b => vis(b) && /tour|walk/i.test(b.textContent || '')));
          if (tourBtn) {
            tourBtn.click();
            await sleep(220);
            captureExpected('page-guide-tour');
            row.tourStarted = vis($('pgTourNextBtn'));
          }
        }
      });

      // 8: Ask ISABI Drawer (#askIsabiBtn -> #aiDrawer + #aiAutoVoiceBtn)
      await test('ask-isabi-drawer', M, 'overview', 'askIsabiBtn', ['aiDrawer', 'aiAutoVoiceBtn']);

      // 8b: Global Command Palette (v19.6.248: #topbarSearchBtn -> #cmdPaletteModal + zero-match #cmdPaletteAskBtn)
      if ($('topbarSearchBtn') && vis($('topbarSearchBtn'))) {
        await test('command-palette', M, 'overview', 'topbarSearchBtn', ['cmdPaletteModal'], {
          wait: 220,
          afterClick: async () => {
            const inp = document.querySelector('#cmdPaletteModal input');
            if (inp) {
              inp.value = 'zzzz_unmatched_query_999';
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              await sleep(140);
              scanAllIds('cmd-palette-zero-match');
            }
          }
        });
      }

      // 9-13: Operational, Sentinel, Dashboard & Statement Briefs
      await test('daily-ops-handover', M, 'daily_ops', 'dopsHandoverBriefBtn', ['dailyOpsHandoverPopover', 'dopsWhatsappDraftInput']);
      await test('daily-ops-explain-drivers', M, 'daily_ops', 'dopsAiBriefBtn', ['dopsAiBriefCard'], { wait: 350 });
      await test('sentinel-triage-brief', M, 'sentinels', 'snExplainTriageBtn', ['sentinelTriagePopover', 'snWhatsappDraftInput']);
      await test('pbi-explain-outliers', M, 'pbi', 'pbiExplainOutliersBtn', ['pbiVariancePopover']);
      await test('statement-explain-variance', M, 'statements', 'stmtExplainVarianceBtn', ['stmtVariancePopover']);

      // 14-26: All 13 Phase-16 Recon & Phase-17 Period-Close Studios across all 6 verticals
      await test('mfg-statement-recon', M, 'raw', toggleIn('mfgAiStatementReconPanel'), ['mfgAiStatementReconPanel', 'mfgAiPostReconBtn']);
      await test('mfg-period-close', M, 'ledger', toggleIn('mfgPeriodClosePanel'), ['mfgPeriodClosePanel', 'mfgAiCutoffSweepBtn', 'mfgConfirmationPackBtn']);
      await test('holding-14-entity-close', HLD, 'hld_consolidation', toggleIn('hldCloseGatePanel'), ['hldCloseGatePanel', 'hldBoardPackBriefBtn', 'hldBoardPackListenBtn', 'hldSealAll14EntitiesBtn']);
      await test('holding-bank-sweep', HLD, 'hld_interactions', toggleIn('hldAiBankSweepPanel'), ['hldAiBankSweepPanel', 'hldAiPostBankSweepBtn']);
      await test('holding-semantic-matcher', HLD, 'hld_interactions', toggleIn('hldAiMatchPanel'), ['hldAiMatchPanel']);
      await test('hospitality-settlement-recon', HSP, 'hsp_revenue', toggleIn('hspAiSettlementReconPanel'), ['hspAiSettlementReconPanel', 'hspAiPostClearBtn']);
      await test('hospitality-period-close', HSP, 'ledger', toggleIn('hspPeriodClosePanel'), ['hspPeriodClosePanel', 'hspAiShrinkageBriefBtn']);
      await test('trading-landed-warranty', TRD, 'trd_sales', toggleIn('trdAiLandedWarrantyPanel'), ['trdAiLandedWarrantyPanel', 'trdAiPostPackBtn']);
      await test('trading-period-close', TRD, 'ledger', toggleIn('trdPeriodClosePanel'), ['trdPeriodClosePanel', 'trdAiBottleneckEtaBtn']);
      await test('realestate-cam-recon', RE, 're_leases', toggleIn('reAiCamDepositReconPanel'), ['reAiCamDepositReconPanel', 'reAiPostCamBtn', 'reAiArrearsDraftBtn']);
      await test('realestate-period-close', RE, 'ledger', toggleIn('rePeriodClosePanel'), ['rePeriodClosePanel', 'reAiAddendumParserBtn']);
      await test('insurance-bordereau-recon', INS, 'ins_policies', toggleIn('insAiBordereauPanel'), ['insAiBordereauPanel', 'insAiPostBordereauBtn']);
      await test('insurance-period-close', INS, 'ledger', toggleIn('insPeriodClosePanel'), ['insPeriodClosePanel', 'insAiRenewalBriefBtn']);

      // 27-29: + New Entry Voice-to-Form & Batch Table (Manufacturing + Sibling Industry across tab switches)
      await test('mfg-new-entry-voice-and-batch', M, 'sales', newEntryBtn, ['entryModal', 'entryModuleSwitchBtn', 'entryMobAiQuickBar', 'entrySmartScanBar', 'aieMfgVoiceStrip', 'aieMfgOpenBatchBtn', 'entryAttachmentsBar'], {
        wait: 260,
        afterClick: async (row, captureExpected) => {
          const qScan = document.querySelector('#entryMobAiQuickBar [data-mob-ai="scan"]');
          if (qScan) { qScan.click(); await sleep(80); captureExpected('mfg-scan-open'); scanAllIds('mfg-scan-open'); }
          const qVoice = document.querySelector('#entryMobAiQuickBar [data-mob-ai="voice"]');
          if (qVoice) { qVoice.click(); await sleep(80); captureExpected('mfg-voice-open'); scanAllIds('mfg-voice-open'); }
          const batchBtn = $('aieMfgOpenBatchBtn');
          if (batchBtn && vis(batchBtn)) {
            batchBtn.click();
            await sleep(180);
            scanAllIds('mfg-batch-intake');
            row.batchModalVisible = vis($('aiBatchIntakeModal'));
            if (!row.batchModalVisible) row.missing.push('aiBatchIntakeModal');
            window.MFG_AI_EDGE.closeBatchIntakeModal();
          } else {
            row.missing.push('aiBatchIntakeModal');
          }
          const clickEntryFormTab = async (formKey, tag) => {
            for (const g of document.querySelectorAll('#entryModal [data-pa-group]')) {
              const t = document.querySelector('#entryModal .modal-tab[data-form="' + formKey + '"]');
              if (t && vis(t)) break;
              g.click();
              await sleep(60);
            }
            const tab = document.querySelector('#entryModal .modal-tab[data-form="' + formKey + '"]');
            if (tab) {
              tab.click();
              await sleep(120);
              const discard = $('unsavedEntryDiscardBtn');
              if (discard && vis(discard)) { discard.click(); await sleep(100); }
              scanAllIds(tag);
            }
          };
          await clickEntryFormTab('fuel', 'mfg-fuel-tab');
          await clickEntryFormTab('companyequipment', 'mfg-coeq-tab');
          if (!$('f_vin') || !vis($('f_vin'))) await clickEntryFormTab('equipment', 'mfg-eq-tab');
          const vinInp = $('f_vin');
          if (vinInp && vis(vinInp)) {
            vinInp.value = 'LZGJLDR4XRX018442';
            vinInp.dispatchEvent(new Event('input', { bubbles: true }));
            await sleep(80);
            scanAllIds('mfg-eq-vin-hint');
          }
          const treGrp = document.querySelector('#entryModal [data-pa-group="treasury"]');
          if (treGrp) {
            treGrp.click();
            await sleep(90);
            const d1 = $('unsavedEntryDiscardBtn');
            if (d1 && vis(d1)) { d1.click(); await sleep(80); }
          }
          const extdBtn = document.querySelector('#entryModal .modal-tab[data-form="extended"]');
          if (extdBtn) {
            extdBtn.click();
            await sleep(120);
            const discard = $('unsavedEntryDiscardBtn');
            if (discard && vis(discard)) { discard.click(); await sleep(100); }
            scanAllIds('mfg-extd-group');
          }
        }
      });

      // Extended Movement kind selector (#wrap_ext_kind on Holding / All scope)
      if (inScope('all', 'external')) {
      await go('all', 'external');
      const allExtdBtn = newEntryBtn();
      if (allExtdBtn && vis(allExtdBtn)) {
        allExtdBtn.click();
        await sleep(160);
        for (const g of document.querySelectorAll('#entryModal [data-pa-group]')) {
          const extTab = document.querySelector('#entryModal .modal-tab[data-form="external"]');
          if (extTab && vis(extTab)) break;
          g.click();
          await sleep(60);
        }
        const qExtd = document.querySelector('#entryModal .modal-tab[data-form="extended"]');
        const extTab = qExtd || document.querySelector('#entryModal .modal-tab[data-form="external"]');
        if (extTab) {
          extTab.click();
          await sleep(120);
          const discard = $('unsavedEntryDiscardBtn');
          if (discard && vis(discard)) { discard.click(); await sleep(100); }
        }
        const coSelAll = $('f_company');
        if (coSelAll && !vis($('wrap_ext_kind'))) {
          coSelAll.value = 'Bdeir Holding';
          coSelAll.dispatchEvent(new Event('input', { bubbles: true }));
          coSelAll.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(100);
        }
        scanAllIds('all-extd-kind');
        await closeAll();
      }
      }

      await test('sibling-new-entry-voice-and-tab-switch', HSP, 'hsp_revenue', newEntryBtn, ['indDomainEntryModal', 'ideModuleSwitchBtn', 'indMobAiQuickBar', 'indEntrySmartScanBar', 'aieIndVoiceStrip', 'aieIndOpenBatchBtn', 'indEntryAttachmentsBar'], {
        wait: 260,
        afterClick: async (row, captureExpected) => {
          const qScan = document.querySelector('#indMobAiQuickBar [data-mob-ai="scan"]');
          if (qScan) { qScan.click(); await sleep(80); captureExpected('ind-scan-open'); scanAllIds('ind-scan-open'); }
          const qVoice = document.querySelector('#indMobAiQuickBar [data-mob-ai="voice"]');
          if (qVoice) { qVoice.click(); await sleep(80); captureExpected('ind-voice-open'); scanAllIds('ind-voice-open'); }
          const altTab = Array.from(document.querySelectorAll('#indDomainEntryModal [data-ide-switch-form]'))
            .find(b => b.getAttribute('data-ide-switch-form') !== 'hsp_revenue');
          if (altTab) {
            altTab.click();
            await sleep(160);
            scanAllIds('ind-alt-tab');
            if (!vis($('aieIndVoiceStrip'))) row.missing.push('aieIndVoiceStripAfterTabSwitch');
          }
        }
      });

      // Touch Trading VIN/Chassis controls + Insurance chrono schedule controls on #indDomainEntryModal
      const clickDomainFormTab = async (matchFn, tag) => {
        const findTab = () => Array.from(document.querySelectorAll('#indDomainEntryModal [data-ide-switch-form]')).find(matchFn);
        if (!findTab()) {
          for (const g of document.querySelectorAll('#indDomainEntryModal [data-ide-dom-group]')) {
            if (g.classList.contains('active')) continue;
            g.click();
            await sleep(90);
            const discG = $('unsavedIndDiscardBtn') || $('ideUnsavedDiscardBtn');
            if (discG && vis(discG)) { discG.click(); await sleep(90); }
            if (findTab()) break;
          }
        }
        const tab = findTab();
        if (tab) {
          if (!tab.classList.contains('active')) {
            tab.click();
            await sleep(140);
            const discT = $('unsavedIndDiscardBtn') || $('ideUnsavedDiscardBtn');
            if (discT && vis(discT)) { discT.click(); await sleep(100); }
          }
          await sleep(60);
          scanAllIds(tag);
        }
      };
      await test('trading-new-entry-vin-controls', TRD, 'trd_sales', newEntryBtn, ['indDomainEntryModal', 'ide_chassis'], {
        wait: 220,
        afterClick: async () => {
          await clickDomainFormTab(b => b.getAttribute('data-ide-switch-form') === 'trd_trucks', 'trd-trucks-tab');
        }
      });
      await test('insurance-new-entry-chrono-controls', INS, 'ins_policies', newEntryBtn, ['indDomainEntryModal', 'ideRateSourceHint'], {
        wait: 220,
        afterClick: async () => {
          await clickDomainFormTab(b => /agr|carrier|schedule|rate/i.test(b.getAttribute('data-ide-switch-form') || '') || /Agreement|Schedule/i.test(b.textContent || ''), 'ins-agr-tab');
        }
      });

      // 31-32: 360 Inspectors (Manufacturing + Sibling Domain; single-row More Actions popover since v19.6.500)
      await test('mfg-360-inspector', M, 'customers', () => Array.from(document.querySelectorAll('#workspace .rel-link')).find(vis), ['recordInspector', 'inspExplainBriefBtn', 'inspListenReviewBtn', 'inspAiDraftBtn'], {
        wait: 260,
        afterClick: async (_row, captureExpected) => {
          const moreBtn = $('inspMoreActionsBtn');
          if (moreBtn && vis(moreBtn)) {
            moreBtn.click();
            await sleep(140);
            captureExpected('mfg-360-more');
          }
          const expBtn = $('inspExplainBriefBtn');
          if (expBtn && vis(expBtn)) {
            expBtn.click();
            await sleep(220);
            scanAllIds('mfg-360-brief');
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
            await sleep(80);
          } else if (moreBtn && vis($('inspMoreActionsPopover'))) {
            moreBtn.click();
            await sleep(80);
          }
          const modBtn = $('inspModifyRecordBtn');
          if (modBtn && vis(modBtn)) {
            modBtn.click();
            await sleep(160);
            scanAllIds('mfg-360-modify-drawer');
          }
        }
      });
      await test('domain-360-inspector', INS, 'ins_policies', () => Array.from(document.querySelectorAll('#workspace table tbody tr')).find(vis), ['recordInspector', 'indInspExplainBriefBtn', 'indInspListenReviewBtn', 'indInspAiDraftBtn', 'indInspAttachmentsBox', 'indInspSaveChangesBtn', 'indInspVoidRowBtn'], {
        wait: 260,
        afterClick: async (_row, captureExpected) => {
          const moreBtn = $('inspMoreActionsBtn');
          if (moreBtn && vis(moreBtn)) {
            moreBtn.click();
            await sleep(140);
            captureExpected('domain-360-more');
            moreBtn.click();
            await sleep(80);
          }
        }
      });

      // 33: Users & Security Seat Permissions Matrix (#openSeatInspectorBtn -> #checkRolePermsBtn)
      await test('users-seat-permissions-matrix', M, 'users', 'openSeatInspectorBtn', ['rolePermissionsMatrixPanel', 'permSecHubsPages'], {
        wait: 260,
        afterClick: async () => {
          const custBtn = $('checkRolePermsBtn');
          if (custBtn && vis(custBtn)) {
            custBtn.click();
            await sleep(220);
          }
          scanAllIds('users-permissions');
        }
      });

      // 34: Kiosks Tablet Station Keys Window (v19.6.245 — when Owner/Admin button is rendered)
      if (inScope(M, 'kiosks')) {
        await go(M, 'kiosks');
        const tkBtn = $('kioskStationKeysOpenBtn');
        if (tkBtn && vis(tkBtn)) {
          await test('kiosks-tablet-station-keys', M, 'kiosks', 'kioskStationKeysOpenBtn', ['tabletKeysModal', 'tabletKeysBody']);
        }
      }

      return out;
    })()`, 180000);

    report.launchers = clickSuite;
    const failedLaunchers = clickSuite.filter(r => r.error || (r.missing && r.missing.length > 0) || r.mojibake);
    if (failedLaunchers.length === 0) {
      pass('phaseD-interactive-launchers', `${clickSuite.length}/${clickSuite.length} studios, modals, forms & inspectors opened cleanly`);
    } else {
      for (const fl of failedLaunchers) {
        fail(`phaseD-${fl.label}`, `at=${fl.at} err=${fl.error || 'none'} missing=[${(fl.missing || []).join(', ')}] mojibake=${fl.mojibake}`);
      }
    }

    // =========================================================================
    // PHASE E: Release-Log `#id` Code & Reachability Gate + --sync-release-log
    // =========================================================================
    if (parsedLog.exists && liveVer) {
      const reachState = await evaluate(`(() => {
        const W = window.__PARITY_WALK || { walked: [], seenVisible: {}, seenDom: {} };
        const viewKeys = Array.from(new Set(W.walked.map(w => w.split('/')[1]).filter(Boolean)));
        return {
          viewKeys,
          seenDomIds: Object.keys(W.seenDom),
          seenVisIds: Object.keys(W.seenVisible)
        };
      })()`, 15000);

      const walkedViewsSet = new Set(reachState.viewKeys);
      const seenDomSet = new Set(reachState.seenDomIds);
      const seenVisSet = new Set(reachState.seenVisIds);

      const liveCodeMissingByHeader = new Map(); // keyed by entry line: some versions have several entries
      const allLiveCodeMissing = [];
      const unreachableLiveIds = [];

      for (const entry of parsedLog.entries) {
        const missInCode = [];
        for (const id of entry.ids) {
          if (NON_DOM_PROSE_TOKENS.has(id) || RETIRED_RELEASE_ANCHORS.has(id)) continue;
          if (!servedCodeTokens.has(id) && !seenDomSet.has(id)) {
            missInCode.push(id);
          }
        }
        liveCodeMissingByHeader.set(entry.headerLine, missInCode);

        if (cmpVer(entry.ver, liveVer) <= 0) {
          for (const mId of missInCode) {
            allLiveCodeMissing.push(`${entry.ver}:#${mId}`);
          }
          for (const id of entry.ids) {
            if (NON_DOM_PROSE_TOKENS.has(id) || RETIRED_RELEASE_ANCHORS.has(id)) continue;
            if (entry.conditional.has(id)) continue;
            if (walkedViewsSet.has(id)) continue;
            if (seenVisSet.has(id)) continue;
            if (NON_VISUAL_DOM_IDS.has(id) && seenDomSet.has(id)) continue;
            if (CONDITIONAL_ROUTE_OR_STATE_IDS.has(id)) continue;
            if (KIOSK_OR_AUTH_OVERLAY_PREFIX_RE.test(id)) continue;
            unreachableLiveIds.push(`${entry.ver}:#${id}`);
          }
        }
      }

      report.releaseAnchorAudit = {
        checkedReleases: parsedLog.entries.filter(e => cmpVer(e.ver, liveVer) <= 0).length,
        missingInLiveCode: allLiveCodeMissing,
        unreachableLiveIds
      };

      if (allLiveCodeMissing.length === 0) {
        pass('phaseE-release-log-code-anchors', `0 missing #id anchors in served bundle across all releases <= ${liveVer}`);
      } else {
        fail('phaseE-release-log-code-anchors', `Missing in live code: ${allLiveCodeMissing.join(', ')}`);
      }

      if (!gateScope.isFiltered) {
        if (unreachableLiveIds.length === 0) {
          pass('phaseE-release-log-dom-reachability', '100% of expected desktop release #id anchors visibly reached in walk/click suite');
        } else {
          fail('phaseE-release-log-dom-reachability', `Unreached #id anchors: ${unreachableLiveIds.join(', ')}`);
        }
      }

      if (OPTS.syncReleaseLog && !gateScope.isFiltered) {
        const syncRes = syncReleaseLogStatusLines(OPTS.releaseLogPath, liveVer, liveCodeMissingByHeader);
        info('phaseE-sync-release-log', `Updated ${syncRes.updated} status line(s) in ${OPTS.releaseLogPath}`);
      }
    }

    // Runtime exception check
    report.runtimeExceptions = runtimeExceptions;
    if (runtimeExceptions.length === 0) {
      pass('phaseC-zero-runtime-exceptions', '0 uncaught JS runtime exceptions across entire walk & click suite');
    } else {
      fail('phaseC-zero-runtime-exceptions', `${runtimeExceptions.length} exception(s): ${runtimeExceptions[0]}`);
    }
  } catch (err) {
    if (err && err.code === 'NO_BROWSER_BINARY') {
      fail('phaseC-browser-binary', err.message);
    } else {
      fail('phaseC-browser-harness', err && err.message ? err.message : String(err));
    }
  } finally {
    if (cdp) cdp.close();
    if (session) await session.close();
  }

  if (OPTS.jsonOut) {
    report.passed = checks.filter(c => c.ok).length;
    report.failed = checks.filter(c => !c.ok).length;
    fs.mkdirSync(path.dirname(path.resolve(OPTS.jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(OPTS.jsonOut), JSON.stringify(report, null, 2), 'utf8');
  }

  const passCount = checks.filter(c => c.ok).length;
  const failCount = checks.filter(c => !c.ok).length;
  gateScope.logFilteredRun('verify_live_parity', tStart);
  console.log(`\nLive Parity Summary: ${passCount}/${checks.length} passed (${failCount} failed)`);
  if (failCount > 0 && serverErrors.count > 0) {
    console.log(`SERVER ERRORS MET: ${serverErrors.count} (first: ${serverErrors.first}). Exit ${EXIT_SERVER_ERROR}: `
      + 'worth one more run after a wait.');
    process.exit(EXIT_SERVER_ERROR);
  }
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('FATAL verify_live_parity error:', err && err.stack ? err.stack : err);
  // A probe that got no answer at all after its retries lands here (fetch threw): the same passing trouble.
  process.exit(serverErrors.count > 0 ? EXIT_SERVER_ERROR : 1);
});
