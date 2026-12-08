// build/_http_probe.mjs
//
// One HTTP probe of the live site for verify_live_parity.mjs, asked again when the host answers with a server error
// (5xx) or does not answer at all. Kept in a file of its own so verify_parity_retry.py can test it with a fetch of
// its own, without a browser or the network.
//
// Why: 2026-12-01, v19.6.502. Cloudflare answered /app/sw.js with HTTP 500 seconds after the upload; the check
// failed, the batch stopped deployed and unpushed, and the line stood still for 20 minutes. A 4xx, a redirect or a
// wrong body is the release's own answer and is never asked again here.

export const EXIT_SERVER_ERROR = 75;          // verify_live_parity.mjs: it failed, and a server error was met on the way
export const DEFAULT_RETRY_WAITS_MS = [4000, 10000];   // waits before the 2nd and 3rd try of one probe
export const DEFAULT_PROBE_TIMEOUT_MS = 30000;         // per-attempt HTTP probe + body read timeout

export function isServerErrorStatus(status) {
  const n = Number(status);
  return Number.isInteger(n) && n >= 500 && n <= 599;
}

export function retryWaitsFromEnv(env = process.env) {
  // ISABI_PARITY_HTTP_WAITS_MS="0,0" (tests) or "" for the default; "none" = never ask again.
  const raw = String(env.ISABI_PARITY_HTTP_WAITS_MS || '').trim();
  if (!raw) return DEFAULT_RETRY_WAITS_MS;
  if (raw.toLowerCase() === 'none') return [];
  const out = raw.split(',').map(s => (s.trim() === '' ? NaN : Number(s.trim())))
    .filter(n => Number.isFinite(n) && n >= 0 && n <= 120000);
  return out.length ? out.slice(0, 5) : DEFAULT_RETRY_WAITS_MS;   // nothing readable in it: the default, not "never"
}

export function probeTimeoutFromEnv(env = process.env) {
  // ISABI_PARITY_HTTP_TIMEOUT_MS="30000" (ms, [50..300000]); "none" or "0" = disabled.
  const raw = String(env.ISABI_PARITY_HTTP_TIMEOUT_MS || '').trim();
  if (!raw) return DEFAULT_PROBE_TIMEOUT_MS;
  if (raw.toLowerCase() === 'none' || raw === '0') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 50 || n > 300000) return DEFAULT_PROBE_TIMEOUT_MS;
  return Math.round(n);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * GET (or `method`) `urlStr` once, and again after each wait in `waitsMs` while the answer is a 5xx or no answer.
 * Returns the last answer as { status, headers, bodyBytes, text, tries }. An answer that is still a 5xx after the
 * last try is returned as it is (the caller's check fails on it); no answer at all after the last try throws.
 * `onServerError(what, attempt, triesLeft)` is called for every 5xx / no-answer met, the last one included.
 */
export async function probeWithRetry(urlStr, method = 'GET', opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const waits = Array.isArray(opts.waitsMs) ? opts.waitsMs : retryWaitsFromEnv(opts.env);
  const timeoutMs = opts.timeoutMs !== undefined ? Number(opts.timeoutMs) : probeTimeoutFromEnv(opts.env);
  const sleepFn = opts.sleepFn || sleep;
  const onServerError = typeof opts.onServerError === 'function' ? opts.onServerError : () => {};
  const where = String(urlStr).split('?')[0];
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const left = waits.length - (attempt - 1);
    let out = null;
    let err = null;
    const useTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;
    const controller = useTimeout && typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    try {
      const fetchInit = {
        method,
        redirect: 'manual',
        headers: {
          'User-Agent': 'ISABI-Live-Parity-Gate/1.0',
          'Cache-Control': 'no-cache'
        }
      };
      if (controller) fetchInit.signal = controller.signal;
      const readAttempt = async () => {
        const res = await fetchImpl(urlStr, fetchInit);
        const buf = Buffer.from(await res.arrayBuffer());
        return { res, buf };
      };
      const { res, buf } = useTimeout
        ? await Promise.race([
            readAttempt(),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                try { if (controller) controller.abort(); } catch (_) {}
                reject(new Error(`probe timed out after ${timeoutMs}ms`));
              }, timeoutMs);
            })
          ])
        : await readAttempt();
      const headers = {};
      res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      out = { status: res.status, headers, bodyBytes: buf.length, text: buf.toString('utf8'), tries: attempt };
    } catch (e) {
      err = e instanceof Error ? e : new Error(String(e));
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    if (out && !isServerErrorStatus(out.status)) return out;
    onServerError(out ? `HTTP ${out.status} for ${method} ${where}` : `no answer for ${method} ${where} (${err.message})`,
      attempt, Math.max(0, left));
    if (left <= 0) {
      if (out) return out;
      throw err;
    }
    await sleepFn(waits[attempt - 1]);
  }
}
