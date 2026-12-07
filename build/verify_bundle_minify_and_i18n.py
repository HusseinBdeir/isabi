#!/usr/bin/env python3
"""verify_bundle_minify_and_i18n.py - offline gate for ISABI Wave 1 bundle minification,
per-locale i18n_{ar,fr}.js split, lazy LOWER_DICT indexing, and SW deferred-script trim.

Runs everywhere (Windows Equal Hosts, WSL2 THEO-Linux, and GitHub Actions Ubuntu CI where
bhfirms/isabi-app is absent). Zero network calls and zero writes outside temp directories.

Run: python build/verify_bundle_minify_and_i18n.py
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8")
BUILD = pathlib.Path(__file__).resolve().parent
ROOT = BUILD.parent
APP_DIR = ROOT / "app"
sys.path.insert(0, str(BUILD))

import sync_app as SA  # noqa: E402

FAILED: list[str] = []
COUNT = 0

DEFERRED_HEAVY_JS = (
    "geo_dispatch.js",
    "pbi_pages.js",
    "rdl_reports.js",
    "ask_isabi.js",
    "fleet_pnl.js",
    "smart_scan.js",
    "ai_edge.js",
    "demo_workspace.js",
    "owner_billing.js",
)

ANCHOR_TAGS = (
    "// <row-sync-client>",
    "// </row-sync-client>",
    "// <row-sync-glue>",
    "// </row-sync-glue>",
    "// <unchanged-key-glue>",
    "// </unchanged-key-glue>",
)


def check(label: str, cond: bool, detail: str = "") -> None:
    global COUNT
    COUNT += 1
    if not cond:
        FAILED.append(f"{label}" + (f" ({detail})" if detail else ""))


def check_synced_bundle() -> None:
    # 1. Synced app/js/app.js minification, LF hygiene, and anchor preservation
    app_js_path = APP_DIR / "js" / "app.js"
    check("app/js/app.js exists", app_js_path.is_file())
    app_js_bytes = app_js_path.read_bytes()
    check("app/js/app.js starts with isabi-sync sha256 stamp", app_js_bytes.startswith(SA.SYNC_JS_STAMP_PREFIX))
    check("app/js/app.js has 0 CRLF bytes", b"\r\n" not in app_js_bytes)
    check(
        "app/js/app.js minified under 13.0 MB ceiling",
        len(app_js_bytes) < 13_000_000,
        f"size={len(app_js_bytes):,} B",
    )
    app_js_txt = app_js_bytes.decode("utf-8")
    check("app/js/app.js preserves MIN_SYNC_SHELL_FALLBACK", bool(re.search(r"\bMIN_SYNC_SHELL_FALLBACK\s*=", app_js_txt)))
    for tag in ANCHOR_TAGS:
        check(f"app/js/app.js preserves {tag}", tag in app_js_txt)

    src_app_js = pathlib.Path(SA.APP_SRC_ROOT) / "js" / "app.js"
    if src_app_js.is_file():
        raw_size = src_app_js.stat().st_size
        check(
            "app/js/app.js shrinks authoring js/app.js by >= 15%",
            len(app_js_bytes) <= int(raw_size * 0.85),
            f"minified={len(app_js_bytes):,} vs raw={raw_size:,}",
        )

    # 2. RAW_JS_FILES stay un-prefixed
    for raw_name in SA.RAW_JS_FILES:
        raw_p = APP_DIR / "js" / raw_name
        check(f"app/js/{raw_name} exists", raw_p.is_file())
        if raw_p.is_file():
            check(
                f"app/js/{raw_name} not prefixed with minify stamp",
                not raw_p.read_bytes().startswith(SA.SYNC_JS_STAMP_PREFIX),
            )

    # 3. Split i18n core + lazy locale bundles (i18n.js + i18n_ar.js + i18n_fr.js)
    i18n_core_p = APP_DIR / "js" / "i18n.js"
    i18n_ar_p = APP_DIR / "js" / "i18n_ar.js"
    i18n_fr_p = APP_DIR / "js" / "i18n_fr.js"
    for lbl, p in (("i18n.js", i18n_core_p), ("i18n_ar.js", i18n_ar_p), ("i18n_fr.js", i18n_fr_p)):
        check(f"app/js/{lbl} exists", p.is_file())
        if p.is_file():
            b = p.read_bytes()
            check(f"app/js/{lbl} carries isabi-sync sha256 stamp", b.startswith(SA.SYNC_JS_STAMP_PREFIX))
            check(f"app/js/{lbl} has 0 CRLF bytes", b"\r\n" not in b)

    i18n_core_txt = i18n_core_p.read_text(encoding="utf-8") if i18n_core_p.is_file() else ""
    check(
        "app/js/i18n.js stripped under 700 KB (ar/fr dictionaries split out)",
        i18n_core_p.is_file() and len(i18n_core_p.read_bytes()) < 700_000,
        f"size={len(i18n_core_p.read_bytes()):,} B" if i18n_core_p.is_file() else "missing",
    )
    check(
        "app/js/i18n.js ships empty ar/fr DICT stubs",
        bool(re.search(r"const\s+DICT\s*=\s*\{\s*en\s*:\s*\{\s*\}\s*,\s*ar\s*:\s*\{\s*\}\s*,\s*fr\s*:\s*\{\s*\}\s*\}", i18n_core_txt)),
    )
    check("app/js/i18n.js initializes lazy LOWER_DICT (null)", bool(re.search(r"LOWER_DICT\s*=\s*\{\s*ar\s*:\s*null\s*,\s*fr\s*:\s*null\s*\}", i18n_core_txt)))
    check("app/js/i18n.js does not eagerly call rebuildLocaleIndex('ar') at top level", "rebuildLocaleIndex('ar')" not in i18n_core_txt and 'rebuildLocaleIndex("ar")' not in i18n_core_txt)
    check("app/js/i18n.js exposes ensureLocaleLoaded & isLocaleReady", "ensureLocaleLoaded" in i18n_core_txt and "isLocaleReady" in i18n_core_txt)

    # Execute split i18n.js + i18n_ar.js + i18n_fr.js in a clean Node vm sandbox to verify runtime registration & translation
    rt = SA._node_runtime()
    check("Node runtime available for split i18n VM verification", rt is not None)
    if rt is not None and i18n_core_p.is_file() and i18n_ar_p.is_file() and i18n_fr_p.is_file():
        node_exe, node_env = rt
        vm_script = r"""
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const [corePath, arPath, frPath] = process.argv.slice(1);
const coreCode = fs.readFileSync(corePath, 'utf8');
const arCode = fs.readFileSync(arPath, 'utf8');
const frCode = fs.readFileSync(frPath, 'utf8');

function makeCtx(preLoadAr, opts = {}) {
  const scripts = [];
  const doc = {
    readyState: 'complete',
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, classList: { toggle(){}, add(){}, remove(){} }, getAttribute(){ return null; }, setAttribute(k, v){ this[k] = v; } },
    head: { appendChild(el){ if (el && el.tagName === 'script') scripts.push(el); if (opts.failScript && el.tagName === 'script' && el.onerror) el.onerror(); } },
    body: { setAttribute(){}, querySelectorAll(){ return []; } },
    getElementById(){ return null; },
    querySelectorAll(){ return []; },
    querySelector(){ return null; },
    createTreeWalker(){ return { nextNode(){ return null; } }; },
    createElement(tag){ return { tagName: tag, style: {}, dataset: {}, setAttribute(){}, appendChild(){}, remove(){ this._removed = true; } }; },
    addEventListener(){}, removeEventListener(){}, dispatchEvent(){}
  };
  const storage = { isabi_mfg_lang: 'en' };
  const win = {
    localStorage: { getItem(k){ return storage[k] || null; }, setItem(k, v){ storage[k] = String(v); } },
    document: doc,
    location: { search: '', pathname: '/app/' },
    navigator: { language: 'en', webdriver: Boolean(opts.webdriver) },
    CustomEvent: function(type, init){ this.type = type; this.detail = init && init.detail; },
    addEventListener(){}, dispatchEvent(){}
  };
  if (opts.xhrBody !== undefined) {
    win.XMLHttpRequest = function () {
      this.open = function () {};
      this.send = function () { this.status = 200; this.responseText = opts.xhrBody; };
    };
  }
  win.window = win;
  const ctx = vm.createContext({
    window: win, document: doc, localStorage: win.localStorage, navigator: win.navigator,
    XMLHttpRequest: win.XMLHttpRequest, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    CustomEvent: win.CustomEvent, MutationObserver: function(){ return { observe(){}, disconnect(){} }; },
    requestAnimationFrame: cb => cb(), console, setTimeout, clearTimeout
  }, { codeGeneration: { strings: false, wasm: false } });
  if (preLoadAr) vm.runInContext(arCode, ctx);
  vm.runInContext(coreCode, ctx);
  return { win, ctx, doc, storage, scripts };
}

// Case A: English boot loads 0 ar/fr keys, then ar + fr register dynamically after core (CSP strings:false enforced)
const a = makeCtx(false);
assert.strictEqual(a.win.MFG_I18N.isLocaleReady('en'), true);
assert.strictEqual(a.win.MFG_I18N.isLocaleReady('ar'), false);
assert.strictEqual(a.win.MFG_I18N.isLocaleReady('fr'), false);
vm.runInContext(arCode, a.ctx);
vm.runInContext(frCode, a.ctx);
assert.strictEqual(a.win.MFG_I18N.isLocaleReady('ar'), true);
assert.strictEqual(a.win.MFG_I18N.isLocaleReady('fr'), true);
assert.ok(Object.keys(a.win.MFG_I18N.DICT.ar).length >= 15000, 'ar keys >= 15000');
assert.ok(Object.keys(a.win.MFG_I18N.DICT.fr).length >= 15000, 'fr keys >= 15000');
const arSample = a.win.MFG_I18N.t('Daily Operations', 'ar');
const frSample = a.win.MFG_I18N.t('Daily Operations', 'fr');
assert.notStrictEqual(arSample, 'Daily Operations');
assert.notStrictEqual(frSample, 'Daily Operations');

// Case B: Returning Arabic user where i18n_ar.js finishes before i18n.js
const b = makeCtx(true);
assert.strictEqual(b.win.MFG_I18N.isLocaleReady('ar'), true);
assert.strictEqual(b.win.MFG_I18N.t('Daily Operations', 'ar'), arSample);

// Case C: Supplemental registerLocale (~377 keys from doc_scanner/app) does NOT mark locale ready prematurely, and overrides still win once core bundle loads
const c = makeCtx(false);
c.win.MFG_I18N.registerLocale('ar', null, { 'Daily Operations': 'عمليات مخصّصة', 'Scanner Extra': 'ماسح إضافي' });
assert.strictEqual(c.win.MFG_I18N.isLocaleReady('ar'), false, 'supplemental keys alone must not mark ar ready');
vm.runInContext(arCode, c.ctx);
assert.strictEqual(c.win.MFG_I18N.isLocaleReady('ar'), true);
assert.strictEqual(c.win.MFG_I18N.t('Daily Operations', 'ar'), 'عمليات مخصّصة', 'supplemental override wins over core bundle');
assert.strictEqual(c.win.MFG_I18N.t('Scanner Extra', 'ar'), 'ماسح إضافي');

// Case D: WebDriver sync-XHR path works under strict CSP (no new Function / eval)
const d = makeCtx(false, { webdriver: true, xhrBody: arCode });
assert.strictEqual(d.win.MFG_I18N.ensureLocaleLoaded('ar'), true);
assert.strictEqual(d.win.MFG_I18N.isLocaleReady('ar'), true);
assert.strictEqual(d.win.MFG_I18N.t('Daily Operations', 'ar'), arSample);

// Case E: Offline load failure keeps prior active language coherent and cools down script retries
const e = makeCtx(false, { failScript: true });
e.win.MFG_I18N.setLang('ar');
assert.strictEqual(e.win.MFG_I18N.getLang(), 'en', 'failed offline load reverts/keeps active lang on en');
assert.strictEqual(e.storage.isabi_mfg_lang, 'en', 'failed offline load does not persist unready lang');
assert.strictEqual(e.scripts.length, 1);
assert.strictEqual(e.scripts[0]._removed, true, 'dead script tag removed on error');
e.win.MFG_I18N.t('Daily Operations', 'ar');
e.win.MFG_I18N.t('Overview', 'ar');
assert.strictEqual(e.scripts.length, 1, 'cooldown prevents offline <script> tag spam');

// Case F: Custom modular locale registration (e.g. 'es' in 7z-i18n) is immediately ready without fetching i18n_es.js
const f = makeCtx(false);
f.win.MFG_I18N.registerLocale('es', { label: 'ES', dir: 'ltr' }, { 'Executive Overview': 'Resumen Ejecutivo' });
assert.strictEqual(f.win.MFG_I18N.isLocaleReady('es'), true);
f.win.MFG_I18N.setLang('es', false);
assert.strictEqual(f.win.MFG_I18N.getLang(), 'es');
assert.strictEqual(f.win.MFG_I18N.t('Executive Overview', 'es'), 'Resumen Ejecutivo');
console.log('VM_OK');
"""
        chk_vm = subprocess.run(
            [node_exe, "-e", vm_script, str(i18n_core_p), str(i18n_ar_p), str(i18n_fr_p)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=node_env,
            timeout=30,
        )
        check(
            "Split i18n.js + i18n_ar.js + i18n_fr.js execute cleanly in both load orders",
            chk_vm.returncode == 0 and "VM_OK" in (chk_vm.stdout or ""),
            (chk_vm.stderr or chk_vm.stdout or "").strip()[:300],
        )

    # 4. Service Worker SHELL_ASSETS excludes the deferred modules and caches ?cb= for i18n_{ar,fr}.js
    sw_txt = (APP_DIR / "sw.js").read_text(encoding="utf-8")
    check("app/sw.js line 1 keeps SHELL_CACHE verbatim for CI/workflow", sw_txt.splitlines()[0].startswith("const SHELL_CACHE = 'isabi-mfg-v"))
    m_shell = re.search(r"const\s+SHELL_ASSETS\s*=\s*\[([\s\S]*?)\]\s*;", sw_txt)
    shell_items = re.findall(r"['\"]([^'\"]+)['\"]", m_shell.group(1)) if m_shell else []
    check("app/sw.js SHELL_ASSETS keeps >= 40 core shell entries", len(shell_items) >= 40, f"count={len(shell_items)}")
    for heavy_js in DEFERRED_HEAVY_JS:
        stem = heavy_js[:-3]
        pat = re.compile(rf"/{re.escape(stem)}(?:\.[0-9a-f]{{10}})?\.js(?:\?|$)")
        check(
            f"app/sw.js SHELL_ASSETS excludes deferred {heavy_js}",
            not any(pat.search(item) for item in shell_items),
        )
    check(
        "app/sw.js ?cb= hot-reload caches i18n_{ar,fr}.js alongside i18n.js",
        bool(re.search(r"i18n\(\?:_\(\?:ar\|fr\)\)\?\\\.js", sw_txt)),
    )

    # 4b. CSS minification (Recommendation 2) + content-hashed assets + __MFG_ASSET_MAP / KNOWN_HASHED_ASSETS
    app_css_p = APP_DIR / "css" / "app.css"
    check("app/css/app.css exists", app_css_p.is_file())
    if app_css_p.is_file():
        css_b = app_css_p.read_bytes()
        check("app/css/app.css starts with isabi-sync sha256 stamp", css_b.startswith(SA.SYNC_CSS_STAMP_PREFIX))
        check("app/css/app.css has 0 CRLF bytes", b"\r\n" not in css_b)
        src_css_p = pathlib.Path(SA.APP_SRC_ROOT) / "css" / "app.css"
        if src_css_p.is_file():
            raw_css = src_css_p.stat().st_size
            check(
                "app/css/app.css shrinks authoring css/app.css by >= 10%",
                len(css_b) <= int(raw_css * 0.90),
                f"minified={len(css_b):,} vs raw={raw_css:,}",
            )
    idx_txt = (APP_DIR / "index.html").read_text(encoding="utf-8")
    m_map = re.search(r"window\.__MFG_ASSET_MAP=(\{[^;]+\});", idx_txt)
    check("app/index.html embeds window.__MFG_ASSET_MAP", m_map is not None)
    check(
        "mfgAssetMap precedes <script id='pre'> for pre-boot i18n lookup",
        'id="mfgAssetMap"' in idx_txt and 'id="pre"' in idx_txt and idx_txt.index('id="mfgAssetMap"') < idx_txt.index('id="pre"'),
    )
    asset_map = json.loads(m_map.group(1)) if m_map else {}
    check("window.__MFG_ASSET_MAP maps js/app.js, js/rdl_reports.js, css/app.css",
          all(k in asset_map for k in ("js/app.js", "js/rdl_reports.js", "css/app.css")))
    check("window.__MFG_ASSET_MAP excludes seed_manifest.js and local_dev_roster.js",
          "js/seed_manifest.js" not in asset_map and "js/local_dev_roster.js" not in asset_map)
    for orig_rel, mapped_rel in asset_map.items():
        clean_mapped = mapped_rel.lstrip("./")
        mp = APP_DIR / clean_mapped
        cp = APP_DIR / orig_rel
        check(f"hashed twin exists & matches {clean_mapped}", mp.is_file() and cp.is_file() and mp.read_bytes() == cp.read_bytes())
    m_known = re.search(r"const\s+KNOWN_HASHED_ASSETS\s*=\s*(\[[^\]]+\]);", sw_txt)
    known_list = json.loads(m_known.group(1)) if m_known else []
    check("app/sw.js KNOWN_HASHED_ASSETS matches __MFG_ASSET_MAP values",
          sorted(known_list) == sorted(asset_map.values()))


if os.environ.get("ISABI_SYNC_IN_PROGRESS") != "1":
    check_synced_bundle()

# 5. Synthetic unit checks on extract_i18n_split_sources and minify_js_bytes (esbuild + Python fallback)
synth_i18n = (
    "/* header */\n(function () {\n"
    "  const DICT = {\n    en: {},\n    ar: {\n      \"Hello\": \"مرحبا\"\n    },\n    fr: {\n      \"Hello\": \"Bonjour\"\n    }\n  };\n\n"
    "  const LOWER_DICT = { ar: null, fr: null };\n})();\n"
).encode("utf-8")
check("has_splittable_i18n_dict detects compiled DICT block", SA.has_splittable_i18n_dict(synth_i18n) is True)
check("has_splittable_i18n_dict ignores stub file", SA.has_splittable_i18n_dict(b"/* stub */\n") is False)
c_src, ar_b, fr_b = SA.extract_i18n_split_sources(synth_i18n)
check("extract_i18n_split_sources empties core DICT and emits UTF-8 ar/fr bundles", b"ar: {}, fr: {}" in c_src and "مرحبا".encode("utf-8") in ar_b and b"Bonjour" in fr_b)

big_sample = (
    "// banner comment\n"
    "// <row-sync-client>\n"
    "function demoKeepUtf8() {\n"
    "  const msg = '360° · m³ · مرحبا · Français · //!keep-bang · /*!keep-block-bang*/';\n"
    "  return msg;\n"
    "}\n"
    "// </row-sync-client>\n"
    + ("// filler comment line for threshold\n" * 20)
).encode("utf-8")
fb_out = SA.minify_js_bytes(big_sample, esbuild_bin=None).decode("utf-8")
check(
    "Python fallback trimmer preserves UTF-8 + //! + /*! literals + anchors and strips comments",
    "// <row-sync-client>" in fb_out and "360° · m³ · مرحبا · Français · //!keep-bang · /*!keep-block-bang*/" in fb_out and "filler comment" not in fb_out,
)
esb = SA.find_esbuild_binary()
if esb:
    esb_out = SA.minify_js_bytes(big_sample, esbuild_bin=esb).decode("utf-8")
    check(
        "esbuild minifier preserves UTF-8 (--charset=utf8) + //! + /*! literals + anchors and strips comments",
        "// <row-sync-client>" in esb_out and "// </row-sync-client>" in esb_out and "360° · m³ · مرحبا · Français · //!keep-bang · /*!keep-block-bang*/" in esb_out and "filler comment" not in esb_out,
    )

if FAILED:
    print(f"verify_bundle_minify_and_i18n: {len(FAILED)} of {COUNT} checks FAILED")
    for item in FAILED:
        print("  FAIL", item)
    sys.exit(1)
print(f"verify_bundle_minify_and_i18n: {COUNT}/{COUNT} passed")
