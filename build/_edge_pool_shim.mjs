// build/_edge_pool_shim.mjs: serves a light browser gate's Edge from the warm pool of build/_edge_pool.py.
//
// sync_app.py loads this file into a light gate with NODE_OPTIONS=--import=<this file> and three env vars
// (ISABI_EDGE_POOL_URL, _TOKEN, _RUN) when it runs the gate inside its Edge pool. It stands in for
// child_process.spawn of msedge.exe when it can serve that launch exactly:
//   headless, --remote-debugging-port=N, --user-data-dir=<a fresh folder>, stdio ignored, no env of its own, no other
//   flag than FLAVOR_FLAGS / INERT_FLAGS (kept in step with _edge_pool.py), at most the page about:blank.
// Then it leases a warm Edge started with the same flags, makes a new browser context in it (Edge disposes of the
// context and its pages when this process's connection ends, however the gate ends), opens a background window of
// the gate's --window-size (the same sizes, position and focus as a cold Edge's window), and serves on port N the
// DevTools HTTP endpoints (/json/version, /json, /json/list, /json/new, /json/activate, /json/close, /json/protocol)
// and page websockets of that context only. The gate gets a stand-in child process: kill() closes the context,
// 'exit' and 'close' follow; pid is undefined (a taskkill of it fails, as for an Edge already gone).
// Any other launch, or a lease or set-up that fails, starts the gate's own Edge exactly as asked, as before.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FLAVOR_FLAGS = new Set(['--headless=new', '--enable-automation', '--disable-gpu', '--disable-ipc-flooding-protection', '--hide-scrollbars', '--mute-audio']);
export const INERT_FLAGS = new Set(['--no-first-run', '--no-default-browser-check']);
export const EDGE_ENV_KEYS = ['TZ', 'LANG', 'LANGUAGE', 'LC_ALL'];
// The rules of _edge_pool.py gate_may_pool, for the script this shim is loaded into (a gate's child script too, which
// inherits NODE_OPTIONS): opted out, speaks to the browser target, or judges elapsed time. Same patterns (checked).
export const OPT_OUT_MARK = 'edge-pool: off';
export const BROWSER_LEVEL_RX = /Target\.(?:createTarget|createBrowserContext|disposeBrowserContext|getBrowserContexts|getTargets|setDiscoverTargets|attachToBrowserTarget|exposeDevToolsProtocol)\b|(?<![\w$])Browser\.[a-zA-Z]|\/devtools\/browser|remote-debugging-pipe/;
export const TIMING_RX = /\b(?:[Bb]udget|BUDGET)|\w*(?:Ms|_ms)\s*<=?\s*\(?[\w.]*\d{2,}/;
export function scriptMayPool(text) {
  if (typeof text !== 'string') return false;
  return !text.includes(OPT_OUT_MARK) && !BROWSER_LEVEL_RX.test(text) && !TIMING_RX.test(text);
}
export const DEFAULT_WINDOW = [780, 580];   // a headless Edge's window when no --window-size is given
const LEASE_TIMEOUT_MS = 50000;             // the broker may start an Edge (up to 20 s, twice)
const CDP_TIMEOUT_MS = 15000;

const POOL_URL = process.env.ISABI_EDGE_POOL_URL || '';
const POOL_TOKEN = process.env.ISABI_EDGE_POOL_TOKEN || '';
const POOL_RUN = process.env.ISABI_EDGE_POOL_RUN || '';
const realSpawn = childProcess.spawn;
const pooledProfiles = new Set();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// { ok: true, port, udd, size, flags, exe } when the pool can serve this spawn; else { ok: false, reason } ('' = not Edge).
export function parseEdgeLaunch(command, args, options) {
  if (typeof command !== 'string' || !/^msedge(\.exe)?$/i.test(path.basename(command))) return { ok: false, reason: '' };
  const no = reason => ({ ok: false, reason });
  if (!Array.isArray(args)) return no('no argument list');
  const o = options || {};
  if (o.shell) return no('shell');
  if (o.detached) return no('detached');
  if (o.env) return no('an env of its own');
  if (o.argv0) return no('argv0');
  const st = o.stdio;
  if (!(st === 'ignore' || (Array.isArray(st) && st.length === 3 && st.every(s => s === 'ignore')))) return no('stdio not ignored');
  let port = 0, udd = '', size = null, pages = 0;
  const flags = [];
  for (const a of args) {
    if (typeof a !== 'string') return no('an argument that is not text');
    let m;
    if ((m = /^--remote-debugging-port=(\d+)$/.exec(a))) { port = Number(m[1]); continue; }
    if (a.startsWith('--user-data-dir=')) { udd = a.slice('--user-data-dir='.length).replace(/^"(.*)"$/, '$1'); continue; }
    if ((m = /^--window-size=(\d+),(\d+)$/.exec(a))) { size = [Number(m[1]), Number(m[2])]; continue; }
    if (a === '--headless') { flags.push('--headless=new'); continue; }
    if (FLAVOR_FLAGS.has(a) || INERT_FLAGS.has(a)) { flags.push(a); continue; }
    if (!a.startsWith('-')) {
      if (a !== 'about:blank' || ++pages > 1) return no('a start page');
      continue;
    }
    return no(`flag ${a.split('=')[0]}`);
  }
  if (!(port > 0 && port < 65536)) return no('no --remote-debugging-port');
  if (!udd) return no('no --user-data-dir');
  if (!flags.includes('--headless=new')) return no('not headless');
  const abs = path.resolve(udd);
  if (pooledProfiles.has(abs.toLowerCase())) return no('second start on one profile');
  for (const f of ['Local State', 'Default', 'First Run']) {
    if (fs.existsSync(path.join(abs, f))) return no('a profile already used');
  }
  return { ok: true, port, udd: abs, size, flags: [...new Set(flags.filter(f => !INERT_FLAGS.has(f)))].sort(), exe: command };
}

function postJson(url, body, timeoutMs, { unref = false } = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length }, agent: false }, res => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', c => { b += c; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('broker did not answer')));
    req.on('error', reject);
    if (unref) req.on('socket', s => s.unref());
    req.end(data);
  });
}

function note(reason) {
  if (!reason || !POOL_URL) return;
  postJson(POOL_URL.replace(/\/lease$/, '/note'), { token: POOL_TOKEN, run: POOL_RUN, reason }, 3000, { unref: true }).catch(() => {});
}

function upstream(port, method, pathname, timeoutMs = CDP_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, agent: false }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Edge did not answer ${pathname}`)));
    req.on('error', reject);
    req.end();
  });
}

class Cdp {
  static open(url, timeoutMs = CDP_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const t = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('DevTools connection timed out')); }, timeoutMs);
      ws.onopen = () => { clearTimeout(t); resolve(new Cdp(ws)); };
      ws.onerror = () => { clearTimeout(t); reject(new Error('DevTools connection failed')); };
    });
  }
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.onEvent = null; this.onClose = null; this.closed = false;
    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')); } catch (_) { return; }
      if (m.id) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id); clearTimeout(p.t);
        if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}`)); else p.resolve(m.result);
      } else if (this.onEvent) {
        try { this.onEvent(m); } catch (_) {}
      }
    };
    ws.onclose = () => {
      this.closed = true;
      for (const p of this.pending.values()) { clearTimeout(p.t); p.reject(new Error('DevTools connection closed')); }
      this.pending.clear();
      if (this.onClose) this.onClose();
    };
  }
  send(method, params = {}, timeoutMs = CDP_TIMEOUT_MS, sessionId) {
    if (this.closed) return Promise.reject(new Error('DevTools connection closed'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method}: timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, t, method });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

const DEBUG = process.env.ISABI_EDGE_POOL_DEBUG === '1';
const t0 = Date.now();
const dbg = msg => { if (DEBUG) process.stderr.write(`edge pool [${Date.now() - t0} ms] ${msg}\n`); };

// One browser context of a pooled Edge, served to the gate on its own DevTools port.
async function openContext(launch) {
  dbg('lease');
  const lease = await postJson(POOL_URL, {
    token: POOL_TOKEN, run: POOL_RUN, flags: launch.flags, exe: launch.exe,
    env: Object.fromEntries(EDGE_ENV_KEYS.map(k => [k, process.env[k] || ''])),
  }, LEASE_TIMEOUT_MS).catch(e => ({ ok: false, reason: `broker: ${e.message}` }));
  if (!lease || !lease.ok) {
    const err = new Error(`pool: ${(lease && lease.reason) || 'no answer'}`);
    err.fromBroker = true;
    throw err;
  }
  const up = Number(lease.port);
  dbg('leased ' + up);
  const b = await Cdp.open(lease.ws);
  dbg('browser connected');
  const mine = new Map();      // targetId -> type, this context's targets
  const others = new Set();    // targets of other contexts
  let ctxId = '';
  b.onEvent = m => {
    if (m.method === 'Target.targetCreated' || m.method === 'Target.targetInfoChanged') {
      const t = m.params && m.params.targetInfo;
      if (!t) return;
      if (ctxId && t.browserContextId === ctxId) mine.set(t.targetId, t.type); else others.add(t.targetId);
    } else if (m.method === 'Target.targetDestroyed') {
      mine.delete(m.params.targetId); others.delete(m.params.targetId);
    }
  };
  let server = null;
  const sockets = new Set();
  let closing = false;
  const ctx = { onLost: null };
  try {
    await b.send('Target.setDiscoverTargets', { discover: true });
    ({ browserContextId: ctxId } = await b.send('Target.createBrowserContext', { disposeOnDetach: true }));
    const { targetId } = await b.send('Target.createTarget', { url: 'about:blank', browserContextId: ctxId, newWindow: true, background: true });
    mine.set(targetId, 'page');
    dbg('context + page');
    const { windowId } = await b.send('Browser.getWindowForTarget', { targetId });
    const [w, h] = launch.size || DEFAULT_WINDOW;
    await b.send('Browser.setWindowBounds', { windowId, bounds: { left: 10, top: 10, width: w, height: h } });
    // The page sees the new size a moment later and its frame in a second step: wait until the window is the size asked
    // and its frame is the one the Edge's own first page shows now (firstPageOf), so the gate's first look measures
    // what its own cold window would show at this point of a run.
    const { bounds } = await b.send('Browser.getWindowBounds', { windowId });
    if (!lease.firstPage) throw new Error("this Edge's first page unknown");   // the gate's own Edge then (_fallBack)
    const { sessionId: firstSession } = await b.send('Target.attachToTarget', { targetId: String(lease.firstPage), flatten: true });
    const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true });
    dbg('bounds ' + JSON.stringify(bounds));
    try {
      const SIZES = { expression: '[outerWidth, outerHeight, innerWidth, innerHeight]', returnByValue: true };
      let settled = false;
      let last = null;
      let frame = null;
      for (let i = 0; i < 220 && !settled; i++) {   // about 7 s at most; on a busy PC the second pass can take seconds
        const f = await b.send('Runtime.evaluate', SIZES, CDP_TIMEOUT_MS, firstSession);
        const r = await b.send('Runtime.evaluate', SIZES, CDP_TIMEOUT_MS, sessionId);
        const fv = f && f.result && f.result.value;
        last = r && r.result && r.result.value;
        frame = Array.isArray(fv) ? [fv[0] - fv[2], fv[1] - fv[3]] : null;
        settled = Array.isArray(last) && frame && last[0] === bounds.width && last[1] === bounds.height
          && last[0] - last[2] === frame[0] && last[1] - last[3] === frame[1];
        if (settled) dbg('settled after ' + i + ' frame ' + JSON.stringify(frame));
        else {
          if (i === 40) await b.send('Browser.setWindowBounds', { windowId, bounds: { left: 10, top: 10, width: w, height: h } }).catch(() => {});
          await sleep(25);
        }
      }
      if (!settled) throw new Error(`window did not settle: ${JSON.stringify(last)} frame ${JSON.stringify(frame)}`);
    } finally {
      await b.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      await b.send('Target.detachFromTarget', { sessionId: firstSession }).catch(() => {});
    }

    const isMine = async id => {
      if (mine.has(id)) return true;
      if (others.has(id) || !id) return false;
      try {
        const { targetInfo } = await b.send('Target.getTargetInfo', { targetId: id });
        if (targetInfo.browserContextId === ctxId) { mine.set(id, targetInfo.type); return true; }
      } catch (_) {}
      others.add(id);
      return false;
    };
    // Edge's own DevTools server answers only a Host that is an IP address or localhost (DNS rebinding): so does this.
    const HOST_OK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
    const HOST_REFUSED = 'Host header is specified and is not an IP address or localhost.';
    const hostOf = req => {
      const h = String(req.headers.host || '');
      return HOST_OK.test(h) && /:\d+$/.test(h) ? h : `127.0.0.1:${launch.port}`;
    };
    const hostRefused = req => req.headers.host !== undefined && !HOST_OK.test(String(req.headers.host));
    const rewrite = (obj, host) => JSON.parse(JSON.stringify(obj).split(`127.0.0.1:${up}`).join(host).split(`localhost:${up}`).join(host));
    const sendJson = (res, code, obj) => {
      const body = Buffer.from(JSON.stringify(obj, null, 2));
      res.writeHead(code, { 'Content-Type': 'application/json; charset=UTF-8', 'Content-Length': body.length });
      res.end(body);
    };
    const sendText = (res, code, text) => {
      const body = Buffer.from(text);
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=UTF-8', 'Content-Length': body.length });
      res.end(body);
    };
    const relay = async (req, res, pathname) => {
      const r = await upstream(up, req.method, pathname);
      const host = hostOf(req);
      const text = r.body.toString('utf8').split(`127.0.0.1:${up}`).join(host).split(`localhost:${up}`).join(host);
      res.writeHead(r.status, { 'Content-Type': r.headers['content-type'] || 'application/json; charset=UTF-8', 'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    };
    const listMine = async () => {
      const r = await upstream(up, 'GET', '/json/list');
      const out = [];
      for (const t of JSON.parse(r.body.toString('utf8'))) if (await isMine(t.id)) out.push(t);
      return out;
    };

    server = http.createServer(async (req, res) => {
      try {
        if (hostRefused(req)) return sendText(res, 500, HOST_REFUSED);
        const u = new URL(req.url, 'http://127.0.0.1');
        const p = u.pathname.replace(/\/+$/, '') || '/';
        const host = hostOf(req);
        if (p === '/json/version') {
          const r = await upstream(up, 'GET', '/json/version');
          const v = JSON.parse(r.body.toString('utf8'));
          v.webSocketDebuggerUrl = `ws://${host}/devtools/browser/${ctxId}`;
          return sendJson(res, 200, v);
        }
        if (p === '/json' || p === '/json/list') return sendJson(res, 200, rewrite(await listMine(), host));
        if (p === '/json/protocol') return await relay(req, res, '/json/protocol');
        if (p === '/json/new') {
          if (req.method !== 'PUT') return sendText(res, 405, `Using unsafe HTTP verb ${req.method} to invoke /json/new. This action supports only PUT verb.`);
          const url = u.search ? decodeURIComponent(u.search.slice(1)) : 'about:blank';
          const { targetId: id } = await b.send('Target.createTarget', { url, browserContextId: ctxId });
          mine.set(id, 'page');
          for (let i = 0; i < 40; i++) {
            const t = (await listMine()).find(x => x.id === id);
            if (t) return sendJson(res, 200, rewrite(t, host));
            await sleep(50);
          }
          return sendText(res, 500, 'Could not create new page');
        }
        const m = /^\/json\/(activate|close)\/([^/]+)$/.exec(p);
        if (m) {
          if (!(await isMine(m[2]))) return sendText(res, 404, `No such target id: ${m[2]}`);
          return await relay(req, res, p);
        }
        return sendText(res, 404, `Unknown command: ${p.replace(/^\/json\/?/, '')}`);
      } catch (e) {
        try { sendText(res, 500, String((e && e.message) || e)); } catch (_) {}
      }
    });
    server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    server.on('upgrade', async (req, sock, head) => {
      sockets.add(sock);
      if (hostRefused(req)) {
        sock.end(`HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n${HOST_REFUSED}`);
        return;
      }
      const m = /^\/devtools\/(?:page|worker|service_worker|shared_worker|iframe|other)\/([^/?#]+)/.exec(req.url || '');
      if (!m || !(await isMine(m[1]))) {
        if (/^\/devtools\/browser\//.test(req.url || '')) {
          process.stderr.write('edge pool: this gate opened the browser target, which a pooled context does not serve; put "edge-pool: off" in the gate so it starts its own Edge\n');
        }
        sock.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }
      const upSock = net.connect(up, '127.0.0.1');
      sockets.add(upSock);
      const drop = () => { sock.destroy(); upSock.destroy(); };
      sock.on('error', drop); upSock.on('error', drop); sock.on('close', drop); upSock.on('close', drop);
      upSock.once('connect', () => {
        let hdr = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i];
          hdr += `${k}: ${k.toLowerCase() === 'host' ? `127.0.0.1:${up}` : req.rawHeaders[i + 1]}\r\n`;
        }
        upSock.write(`${hdr}\r\n`);
        if (head && head.length) upSock.write(head);
        sock.pipe(upSock);
        upSock.pipe(sock);
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(launch.port, '127.0.0.1', () => { server.removeListener('error', reject); dbg('serving ' + launch.port); resolve(); });
    });
  } catch (e) {
    try { if (server) server.close(); } catch (_) {}
    b.close();
    throw e;
  }

  const shut = () => {
    try { server.close(); } catch (_) {}
    try { server.closeAllConnections(); } catch (_) {}
    for (const s of sockets) { try { s.destroy(); } catch (_) {} }
    sockets.clear();
  };
  b.onClose = () => {   // the pooled Edge went away under the gate: as if its own Edge had ended
    if (closing) return;
    closing = true;
    shut();
    if (ctx.onLost) ctx.onLost();
  };
  ctx.close = async () => {
    if (closing) return;
    closing = true;
    shut();
    await b.send('Target.disposeBrowserContext', { browserContextId: ctxId }, 3000).catch(() => {});
    b.close();
  };
  ctx.ref = () => { try { server.ref(); } catch (_) {} };
  ctx.unref = () => { try { server.unref(); } catch (_) {} };
  return ctx;
}

// The child process a gate gets for a pooled Edge.
class PooledEdge extends EventEmitter {
  constructor(command, args, options, launch) {
    super();
    this.spawnfile = command;
    this.spawnargs = [command, ...args];
    this.stdin = null; this.stdout = null; this.stderr = null; this.stdio = [null, null, null];
    this.pid = undefined;
    this.killed = false; this.exitCode = null; this.signalCode = null; this.connected = false;
    this._spawnArgs = [command, args, options];
    this._launch = launch;
    this._ctx = null; this._real = null; this._ended = false; this._refd = true;
    process.nextTick(() => this.emit('spawn'));
    openContext(launch).then(ctx => {
      if (this.killed) { ctx.close().finally(() => this._finish(null, this.signalCode)); return; }
      this._ctx = ctx;
      ctx.onLost = () => this._finish(1, null);
      if (!this._refd) ctx.unref();
    }, err => this._fallBack(err));
  }
  _fallBack(err) {
    if (!(err && err.fromBroker)) note(`set-up failed: ${String((err && err.message) || err).slice(0, 80)}`);
    pooledProfiles.delete(this._launch.udd.toLowerCase());   // its own Edge writes a real profile there
    if (this.killed) { this._finish(null, this.signalCode); return; }
    let real;
    try { real = realSpawn(...this._spawnArgs); } catch (e) { this._ended = true; this.emit('error', e); return; }
    this._real = real;
    this.pid = real.pid;
    real.on('error', e => this.emit('error', e));
    real.on('exit', (code, sig) => { this.exitCode = code; this.signalCode = sig; this._ended = true; this.emit('exit', code, sig); });
    real.on('close', (code, sig) => this.emit('close', code, sig));
    if (!this._refd) real.unref();
  }
  _finish(code, sig) {
    if (this._ended) return;
    this._ended = true;
    this.exitCode = code; this.signalCode = sig;
    this.emit('exit', code, sig);
    this.emit('close', code, sig);
  }
  kill(sig = 'SIGTERM') {
    if (this._real) { const ok = this._real.kill(sig); this.killed = this._real.killed; return ok; }
    if (this._ended || this.killed) return false;
    this.killed = true;
    this.signalCode = typeof sig === 'string' ? sig : 'SIGTERM';
    if (this._ctx) {
      const ctx = this._ctx;
      this._ctx = null;
      ctx.close().finally(() => this._finish(null, this.signalCode));
    }   // still opening: it is closed and finished as soon as it opens; a gate's own Edge is not started
    return true;
  }
  ref() { this._refd = true; if (this._real) this._real.ref(); if (this._ctx) this._ctx.ref(); }
  unref() { this._refd = false; if (this._real) this._real.unref(); if (this._ctx) this._ctx.unref(); }
  disconnect() {}
  send() { return false; }
}

function install() {
  childProcess.spawn = function spawn(command, args, options) {
    let launch;
    try {
      launch = Array.isArray(args) ? parseEdgeLaunch(command, args, options) : parseEdgeLaunch(command, null, args);
    } catch (_) {
      launch = { ok: false, reason: '' };
    }
    if (!launch.ok) {
      if (launch.reason) {
        if (launch.reason === 'second start on one profile') {
          // A restart on one profile checks what the profile kept, and the pooled context kept nothing on disk: this
          // run could pass on missing state. It fails instead (sync_app.py's second run has no pool).
          process.stderr.write('edge pool: Edge started a second time on one profile; this start gets its own Edge, which does not see what the pooled context kept, so this run is failed and run again without the pool. Put "edge-pool: off" in a gate that restarts Edge on one profile.\n');
          process.on('exit', () => { if (!process.exitCode) process.exitCode = 1; });
        }
        note(launch.reason);
      }
      return realSpawn.apply(this, arguments);
    }
    pooledProfiles.add(launch.udd.toLowerCase());
    return new PooledEdge(command, args, options, launch);
  };
  syncBuiltinESMExports();
}

// node build/_edge_pool_shim.mjs --warm <browser websocket URL> <ms since that Edge started> <its pid>
// Run by _edge_pool.py right after it starts an Edge. For a few seconds after start-up a new Edge holds up new pages
// for 3 to 4 s once (measured 2026-12-09 on Edge 158: the first page of a context made 0.5 to 5 s after start answers
// in about 3.5 s, every later one in about 50 ms; a cold gate pays it in its first page load). This opens a context
// and a page until one has been slow and the next quick, or the Edge is WARM_SETTLED_MS old and quick, so a gate
// never meets it.
export const WARM_SETTLED_MS = 6000;
export const WARM_SLOW_MS = 1500;
export async function warm(wsUrl, startedAgoMs = 0, { maxMs = 25000, expectPid = 0 } = {}) {
  const t0w = Date.now() - Math.max(0, Number(startedAgoMs) || 0);
  let ownPages = [];   // the Edge's own first page(s), before any warm-up window exists: their chrome is a cold window's
  {
    const b = await Cdp.open(wsUrl);
    try {
      if (Number(expectPid) > 0) {
        // The browser on this port must be the Edge the pool started (another process could have taken the port first).
        const { processInfo } = await b.send('SystemInfo.getProcessInfo');
        const browser = (processInfo || []).find(p => p.type === 'browser');
        if (!browser || Number(browser.id) !== Number(expectPid)) {
          throw new Error(`the browser on this port is pid ${browser ? browser.id : '?'}, not the Edge started (${expectPid})`);
        }
      }
      const { targetInfos } = await b.send('Target.getTargets');
      ownPages = (targetInfos || []).filter(t => t.type === 'page' && t.url === 'about:blank').map(t => t.targetId);
    } finally {
      b.close();
    }
  }
  let seenSlow = false;
  for (let round = 1; Date.now() - t0w < maxMs; round++) {
    const b = await Cdp.open(wsUrl);
    const t = Date.now();
    try {
      const { browserContextId } = await b.send('Target.createBrowserContext', { disposeOnDetach: true });
      const { targetId } = await b.send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true, background: true });
      const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true });
      await b.send('Runtime.evaluate', { expression: '1', returnByValue: true }, 20000, sessionId);
      await b.send('Target.disposeBrowserContext', { browserContextId }, 10000).catch(() => {});
    } finally {
      b.close();
    }
    const took = Date.now() - t;
    if (took >= WARM_SLOW_MS) seenSlow = true;
    else if (seenSlow || Date.now() - t0w >= WARM_SETTLED_MS) {
      const firstPage = await firstPageOf(wsUrl, ownPages);
      if (!firstPage) throw new Error("Edge's own first page not found");
      return { rounds: round, ms: Date.now() - t0w, seenSlow, firstPage };
    }
    await sleep(150);
  }
  throw new Error(`Edge still slow ${maxMs} ms after start`);
}

// The Edge's own first page (one of `ownPages`, noted before any warm-up window was made), still open. A window keeps
// a frame around its page (outer minus inner size) that a cold Edge's window has too, and it changes during a run: on
// Edge 158 without --enable-automation 30 x 95 px for the first 5 to 10 s, then 30 x 129 when a bar appears; 30 x 142
// all along with it. A resized background window passes through other frames first, so openContext waits until its
// frame is the one this page shows at that moment: what the gate's own cold window would show then.
async function firstPageOf(wsUrl, ownPages) {
  const b = await Cdp.open(wsUrl);
  try {
    const { targetInfos } = await b.send('Target.getTargets');
    const first = (targetInfos || []).find(t => t.type === 'page' && t.url === 'about:blank' && (ownPages || []).includes(t.targetId));
    return first ? first.targetId : '';
  } catch (_) {
    return '';
  } finally {
    b.close();
  }
}

const isMain = (() => {
  try { return path.resolve(process.argv[1] || '').toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase(); } catch (_) { return false; }
})();

if (isMain && process.argv[2] === '--warm') {
  warm(process.argv[3], Number(process.argv[4] || 0), { expectPid: Number(process.argv[5] || 0) }).then(r => {
    process.stdout.write(`${JSON.stringify(r)}\n`);
    process.exit(0);
  }, e => {
    process.stderr.write(`${(e && e.message) || e}\n`);
    process.exit(1);
  });
} else if (POOL_URL && POOL_TOKEN && POOL_RUN && typeof globalThis.WebSocket === 'function'
    && !/^(off|0|false|no)$/i.test(String(process.env.ISABI_EDGE_POOL || '').trim())) {
  let mainText = null;
  try { mainText = fs.readFileSync(path.resolve(process.argv[1] || ''), 'utf8'); } catch (_) {}
  if (scriptMayPool(mainText)) {
    try { install(); } catch (_) { /* the gate starts its own Edge */ }
  }
}
