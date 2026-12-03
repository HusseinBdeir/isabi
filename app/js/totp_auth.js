(() => {
  'use strict';

  const DEFAULT_API_BASE = './api/auth/totp';
  const SETUP_TTL_MS = 10 * 60 * 1000;
  const CLIPBOARD_CLEAR_MS = 30 * 1000;

  let _setupState = null;
  let _expiryTimer = null;
  let _clipboardTimer = null;
  let _lastCopiedSecret = '';
  const _activePushCancelFns = new Set();

  function tr(str) {
    try {
      if (window.MFG_I18N && typeof window.MFG_I18N.t === 'function') {
        return window.MFG_I18N.t(str);
      }
    } catch (_) {}
    return String(str || '');
  }

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeTotpCode(raw) {
    return String(raw == null ? '' : raw).replace(/\D+/g, '').slice(0, 6);
  }

  function formatSecretGrouped(secretB32) {
    const clean = String(secretB32 || '').toUpperCase().replace(/[^A-Z2-7]+/g, '');
    return clean.replace(/(.{4})/g, '$1 ').trim();
  }

  function totpTrashSvg() {
    return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
  }

  function totpShieldSvg() {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><rect x="9" y="9" width="6" height="6" rx="1"/></svg>';
  }

  function isEligibleSeat(u) {
    if (!u || typeof u !== 'object') return false;
    if (String(u.status || 'Active').trim().toLowerCase() === 'suspended') return false;
    if (u.locked || u.kioskLocked || u.isKioskStaffOnly) return false;
    const id = String(u.id || '').trim().toLowerCase();
    const email = String(u.email || '').trim().toLowerCase();
    if (!id || id.startsWith('kiosk_') || email.includes('@kiosk.') || email.endsWith('@terminal.isabi')) {
      return false;
    }
    return true;
  }

  function formatShortDate(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    try {
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) return s.slice(0, 16);
      return d.toISOString().slice(0, 16).replace('T', ' ');
    } catch (_) {
      return s.slice(0, 16);
    }
  }

  // ---- Pure-JS ISO/IEC 18004 Byte-mode ECC-L QR SVG Encoder (Versions 1..15) ----
  const QR_EC_L_TABLE = [
    null,
    [26, 19, 7, 1, 19, 0, 0],
    [44, 34, 10, 1, 34, 0, 0],
    [70, 55, 15, 1, 55, 0, 0],
    [100, 80, 20, 1, 80, 0, 0],
    [134, 108, 26, 1, 108, 0, 0],
    [172, 136, 18, 2, 68, 0, 0],
    [196, 156, 20, 2, 78, 0, 0],
    [242, 194, 24, 2, 97, 0, 0],
    [292, 232, 30, 2, 116, 0, 0],
    [346, 274, 18, 2, 68, 2, 69],
    [404, 324, 20, 4, 81, 0, 0],
    [466, 370, 24, 2, 92, 2, 93],
    [532, 428, 26, 4, 107, 0, 0],
    [581, 461, 30, 3, 115, 1, 116],
    [655, 523, 22, 5, 87, 1, 88]
  ];
  const QR_ALIGN_TABLE = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70]
  ];
  const QR_GF_EXP = new Uint8Array(512);
  const QR_GF_LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      QR_GF_EXP[i] = x;
      QR_GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
  })();

  function qrGfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
  }

  function qrRsComputeEc(dataBytes, ecLen) {
    let gen = [1];
    for (let i = 0; i < ecLen; i += 1) {
      const next = new Array(gen.length + 1).fill(0);
      const root = QR_GF_EXP[i];
      for (let j = 0; j < gen.length; j += 1) {
        next[j] ^= gen[j];
        next[j + 1] ^= qrGfMul(gen[j], root);
      }
      gen = next;
    }
    const rem = new Array(dataBytes.length + ecLen).fill(0);
    for (let i = 0; i < dataBytes.length; i += 1) rem[i] = dataBytes[i];
    for (let i = 0; i < dataBytes.length; i += 1) {
      const factor = rem[i];
      if (factor !== 0) {
        for (let j = 1; j < gen.length; j += 1) {
          rem[i + j] ^= qrGfMul(gen[j], factor);
        }
      }
    }
    return rem.slice(dataBytes.length);
  }

  function qrBchDigit(val) {
    let d = 0;
    while (val !== 0) {
      d += 1;
      val >>>= 1;
    }
    return d;
  }

  function qrFormatBits(maskIdx) {
    const data = (0b01 << 3) | (maskIdx & 7);
    let rem = data << 10;
    const poly = 0x537;
    while (qrBchDigit(rem) >= 11) {
      rem ^= poly << (qrBchDigit(rem) - 11);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function qrVersionBits(ver) {
    let rem = ver << 12;
    const poly = 0x1f25;
    while (qrBchDigit(rem) >= 13) {
      rem ^= poly << (qrBchDigit(rem) - 13);
    }
    return (ver << 12) | rem;
  }

  function encodeQrCodeSvg(text) {
    const payload = new TextEncoder().encode(String(text || ''));
    let ver = 0;
    for (let v = 1; v < QR_EC_L_TABLE.length; v += 1) {
      const reqBytes = Math.ceil(((v <= 9 ? 12 : 20) + payload.length * 8) / 8);
      if (reqBytes <= QR_EC_L_TABLE[v][1]) {
        ver = v;
        break;
      }
    }
    if (!ver) throw new Error('Authenticator setup URI exceeds supported QR code size.');
    const [, dataCap, ecPerBlock, g1Count, g1Data, g2Count, g2Data] = QR_EC_L_TABLE[ver];

    const bits = [];
    const pushBits = (val, n) => {
      for (let i = n - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(payload.length, ver <= 9 ? 8 : 16);
    for (let i = 0; i < payload.length; i += 1) pushBits(payload[i], 8);
    const maxBits = dataCap * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i += 1) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (bits.length < maxBits) {
      pushBits(padBytes[padIdx % 2], 8);
      padIdx += 1;
    }
    const rawData = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let k = 0; k < 8; k += 1) b = (b << 1) | bits[i + k];
      rawData.push(b);
    }

    const dataBlocks = [];
    const ecBlocks = [];
    let off = 0;
    for (let i = 0; i < g1Count; i += 1) {
      const blk = rawData.slice(off, off + g1Data);
      off += g1Data;
      dataBlocks.push(blk);
      ecBlocks.push(qrRsComputeEc(blk, ecPerBlock));
    }
    for (let i = 0; i < g2Count; i += 1) {
      const blk = rawData.slice(off, off + g2Data);
      off += g2Data;
      dataBlocks.push(blk);
      ecBlocks.push(qrRsComputeEc(blk, ecPerBlock));
    }

    const allBits = [];
    const maxBlkLen = Math.max(g1Data, g2Data);
    for (let col = 0; col < maxBlkLen; col += 1) {
      for (const blk of dataBlocks) {
        if (col < blk.length) {
          for (let b = 7; b >= 0; b -= 1) allBits.push((blk[col] >>> b) & 1);
        }
      }
    }
    for (let col = 0; col < ecPerBlock; col += 1) {
      for (const ec of ecBlocks) {
        for (let b = 7; b >= 0; b -= 1) allBits.push((ec[col] >>> b) & 1);
      }
    }

    const size = ver * 4 + 17;
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const base = Array.from({ length: size }, () => new Uint8Array(size));
    const setF = (r, c, v) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      base[r][c] = v ? 1 : 0;
      isFunc[r][c] = 1;
    };
    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr += 1) {
        for (let dc = -1; dc <= 7; dc += 1) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const dark =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setF(r, c, dark);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i += 1) {
      setF(6, i, i % 2 === 0);
      setF(i, 6, i % 2 === 0);
    }
    setF(size - 8, 8, 1);

    const aligns = QR_ALIGN_TABLE[ver] || [];
    for (const cr of aligns) {
      for (const cc of aligns) {
        if ((cr <= 8 && cc <= 8) || (cr <= 8 && cc >= size - 9) || (cr >= size - 9 && cc <= 8)) continue;
        for (let dr = -2; dr <= 2; dr += 1) {
          for (let dc = -2; dc <= 2; dc += 1) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setF(cr + dr, cc + dc, dark);
          }
        }
      }
    }

    for (let i = 0; i <= 8; i += 1) {
      if (i !== 6) {
        setF(8, i, 0);
        setF(i, 8, 0);
      }
    }
    for (let i = 0; i < 8; i += 1) setF(8, size - 1 - i, 0);
    for (let i = 0; i < 7; i += 1) setF(size - 1 - i, 8, 0);

    if (ver >= 7) {
      const vBits = qrVersionBits(ver);
      for (let i = 0; i < 18; i += 1) {
        const bit = (vBits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = (i % 3) + size - 11;
        setF(a, b, bit);
        setF(b, a, bit);
      }
    }

    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step += 1) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx += 1) {
          const c = right - dx;
          if (!isFunc[r][c]) {
            base[r][c] = bitIdx < allBits.length ? allBits[bitIdx] : 0;
            bitIdx += 1;
          }
        }
      }
      upward = !upward;
    }

    const applyMaskAndFormat = mask => {
      const g = base.map(row => new Uint8Array(row));
      for (let r = 0; r < size; r += 1) {
        for (let c = 0; c < size; c += 1) {
          if (isFunc[r][c]) continue;
          let inv = false;
          if (mask === 0) inv = (r + c) % 2 === 0;
          else if (mask === 1) inv = r % 2 === 0;
          else if (mask === 2) inv = c % 3 === 0;
          else if (mask === 3) inv = (r + c) % 3 === 0;
          else if (mask === 4) inv = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
          else if (mask === 5) inv = ((r * c) % 2 + (r * c) % 3) === 0;
          else if (mask === 6) inv = (((r * c) % 2 + (r * c) % 3) % 2) === 0;
          else inv = (((r + c) % 2 + (r * c) % 3) % 2) === 0;
          if (inv) g[r][c] ^= 1;
        }
      }
      const fBits = qrFormatBits(mask);
      for (let i = 0; i <= 5; i += 1) g[8][i] = (fBits >>> i) & 1;
      g[8][7] = (fBits >>> 6) & 1;
      g[8][8] = (fBits >>> 7) & 1;
      g[7][8] = (fBits >>> 8) & 1;
      for (let i = 9; i < 15; i += 1) g[14 - i][8] = (fBits >>> i) & 1;
      for (let i = 0; i < 8; i += 1) g[8][size - 1 - i] = (fBits >>> i) & 1;
      for (let i = 8; i < 15; i += 1) g[size - 15 + i][8] = (fBits >>> i) & 1;
      return g;
    };

    const penaltyScore = g => {
      let score = 0;
      for (let r = 0; r < size; r += 1) {
        let runColor = g[r][0];
        let runLen = 1;
        for (let c = 1; c < size; c += 1) {
          if (g[r][c] === runColor) {
            runLen += 1;
          } else {
            if (runLen >= 5) score += 3 + (runLen - 5);
            runColor = g[r][c];
            runLen = 1;
          }
        }
        if (runLen >= 5) score += 3 + (runLen - 5);
      }
      for (let c = 0; c < size; c += 1) {
        let runColor = g[0][c];
        let runLen = 1;
        for (let r = 1; r < size; r += 1) {
          if (g[r][c] === runColor) {
            runLen += 1;
          } else {
            if (runLen >= 5) score += 3 + (runLen - 5);
            runColor = g[r][c];
            runLen = 1;
          }
        }
        if (runLen >= 5) score += 3 + (runLen - 5);
      }
      for (let r = 0; r < size - 1; r += 1) {
        for (let c = 0; c < size - 1; c += 1) {
          const sum = g[r][c] + g[r + 1][c] + g[r][c + 1] + g[r + 1][c + 1];
          if (sum === 0 || sum === 4) score += 3;
        }
      }
      return score;
    };

    let bestGrid = null;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m += 1) {
      const cand = applyMaskAndFormat(m);
      const s = penaltyScore(cand);
      if (s < bestScore) {
        bestScore = s;
        bestGrid = cand;
      }
    }

    const qz = 4;
    const dim = size + qz * 2;
    const paths = [];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (bestGrid[r][c]) paths.push(`M${c + qz},${r + qz}h1v1h-1z`);
      }
    }
    return `<svg viewBox="0 0 ${dim} ${dim}" role="img" aria-label="${esc(tr('ISABI Systems Authenticator QR Code'))}"><rect width="100%" height="100%" fill="#FFFFFF"/><path d="${paths.join('')}" fill="#111111"/></svg>`;
  }

  // ---- REST API helpers (POST ./api/auth/totp) ----
  async function apiPost(payload) {
    const fetcher = (typeof window.ISABI_EDGE_FETCH === 'function')
      ? window.ISABI_EDGE_FETCH
      : ((url, init) => fetch(url, init));
    const res = await fetcher(DEFAULT_API_BASE, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j || j.ok === false) {
      const msg = (j && j.error) || `${tr('Authenticator request failed')} (HTTP ${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = (j && j.code) || '';
      err.stepUpRequired = Boolean(j && j.step_up_required);
      err.twoFactorFaceRequired = Boolean(j && j.two_factor_face_required);
      err.noPushDevice = Boolean(j && j.noPushDevice);
      err.rateLimited = Boolean(j && j.rate_limited);
      err.retryAfterSec = Number((j && j.retry_after_sec) || 0);
      err.email = (j && j.email) || '';
      throw err;
    }
    return j;
  }

  async function fetchStatus(userId) {
    return apiPost({ action: 'status', user_id: userId || '' });
  }

  async function beginEnroll(userId) {
    return apiPost({ action: 'enroll_begin', user_id: userId || '' });
  }

  async function confirmEnroll(code) {
    return apiPost({ action: 'enroll_confirm', code: normalizeTotpCode(code) });
  }

  async function revokeTotp(userId) {
    return apiPost({ action: 'revoke', user_id: userId || '' });
  }

  async function sendTestPush() {
    return apiPost({ action: 'push_test' });
  }

  async function clearPushPhones(userId) {
    return apiPost({ action: 'push_clear', user_id: userId || '' });
  }

  async function verifyStepUp(opts = {}) {
    const body = {
      action: 'step_up',
      code: normalizeTotpCode(opts.code)
    };
    if (Array.isArray(opts.face_descriptor) && opts.face_descriptor.length === 128) {
      body.face_descriptor = opts.face_descriptor;
    }
    return apiPost(body);
  }

  async function loginWithTotp(opts = {}) {
    const body = {
      action: 'login',
      email: String(opts.email || '').trim().toLowerCase(),
      code: normalizeTotpCode(opts.code),
      device: String(opts.device || 'Authenticator Sign-In').slice(0, 60)
    };
    if (Array.isArray(opts.face_descriptor) && opts.face_descriptor.length === 128) {
      body.face_descriptor = opts.face_descriptor;
    }
    return apiPost(body);
  }

  async function startPushApproval(opts = {}) {
    const body = {
      action: 'push_start',
      purpose: String(opts.purpose || 'login').trim().toLowerCase()
    };
    if (opts.email) {
      body.email = String(opts.email).trim().toLowerCase();
    }
    return apiPost(body);
  }

  async function pollPushApproval(opts = {}) {
    const body = {
      action: 'push_poll',
      challengeId: String(opts.challengeId || '').trim(),
      claimSecret: String(opts.claimSecret || '').trim(),
      device: String(opts.device || 'Authenticator Push Sign-In').slice(0, 60)
    };
    if (Array.isArray(opts.face_descriptor) && opts.face_descriptor.length === 128) {
      body.face_descriptor = opts.face_descriptor;
    }
    return apiPost(body);
  }

  function runPushApprovalFlow(opts = {}) {
    const containerEl = opts.containerEl;
    const triggerBtn = opts.triggerBtn || null;
    const purpose = String(opts.purpose || 'login').trim().toLowerCase();
    const device = String(opts.device || (purpose === 'step_up' ? 'Web Browser (Push Step-Up)' : 'Web Browser (Push Approval)')).slice(0, 60);
    let aborted = false;
    let pollTimer = null;
    let tickTimer = null;

    const cleanup = () => {
      aborted = true;
      if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
      if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
      _activePushCancelFns.delete(cancel);
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
    };

    const cancel = () => {
      cleanup();
      if (containerEl) {
        containerEl.hidden = true;
        containerEl.innerHTML = '';
      }
      if (typeof opts.onCancel === 'function') {
        try { opts.onCancel(); } catch (_) {}
      }
    };

    _activePushCancelFns.add(cancel);

    const start = async () => {
      const email = typeof opts.getEmail === 'function' ? String(opts.getEmail() || '').trim().toLowerCase() : '';
      if (purpose === 'login' && !email) {
        cleanup();
        if (typeof opts.onError === 'function') {
          opts.onError(new Error(tr('Enter your work email first.')));
        }
        return;
      }
      if (triggerBtn) triggerBtn.disabled = true;
      if (containerEl) {
        containerEl.hidden = false;
        containerEl.innerHTML = `<div class="auth-push-wait"><span class="auth-push-hint">${esc(tr('Waiting for approval on phone'))}...</span></div>`;
      }
      try {
        if (typeof opts.onBeforeStart === 'function') {
          await opts.onBeforeStart();
        }
        const started = await startPushApproval({ purpose, email });
        if (aborted) return;
        const challengeId = String((started && started.challengeId) || '').trim();
        const claimSecret = String((started && started.claimSecret) || '').trim();
        const matchNumber = String((started && started.matchNumber) || '').trim();
        const expiresAt = Number((started && started.expiresAt) || (Date.now() + 60000));
        if (!challengeId || !claimSecret || !matchNumber) {
          throw new Error(tr('Approval request expired. Try again or enter your 6-digit code.'));
        }
        if (containerEl) {
          containerEl.hidden = false;
          containerEl.innerHTML = `
            <div class="auth-push-card">
              <div class="auth-push-top">
                <div class="auth-push-num" data-no-i18n="1" dir="ltr">${esc(matchNumber)}</div>
                <div class="auth-push-meta">
                  <div class="auth-push-hint">${esc(tr('Open Authenticator on your phone and tap'))} <strong data-no-i18n="1" dir="ltr">${esc(matchNumber)}</strong></div>
                  <div class="auth-push-sub" id="${esc(containerEl.id || 'push')}Sub">${esc(tr('Waiting for approval on phone'))} (<span data-no-i18n="1" dir="ltr" class="auth-push-ttl">${formatCountdown(expiresAt - Date.now())}</span>)</div>
                </div>
              </div>
              <button type="button" class="btn auth-push-cancel-btn">${esc(tr('Cancel'))}</button>
            </div>
          `;
          const cancelBtn = containerEl.querySelector('.auth-push-cancel-btn');
          if (cancelBtn) cancelBtn.addEventListener('click', cancel);
        }
        const ttlEl = containerEl ? containerEl.querySelector('.auth-push-ttl') : null;
        const subEl = containerEl ? containerEl.querySelector('.auth-push-sub') : null;
        tickTimer = setInterval(() => {
          if (aborted) return;
          if (ttlEl && ttlEl.isConnected) ttlEl.textContent = formatCountdown(expiresAt - Date.now());
        }, 500);

        let waitingFaceBio = false;
        const scheduleNext = ms => {
          if (aborted) return;
          pollTimer = setTimeout(doPoll, ms);
        };
        const doPoll = async () => {
          if (aborted) return;
          if (Date.now() > expiresAt + 1500) {
            cleanup();
            if (containerEl) { containerEl.hidden = true; containerEl.innerHTML = ''; }
            if (typeof opts.onError === 'function') {
              opts.onError(new Error(tr('Approval request timed out. Try again or enter your 6-digit code.')));
            }
            return;
          }
          const faceVec = typeof opts.getFaceDescriptor === 'function' ? opts.getFaceDescriptor() : undefined;
          if (waitingFaceBio && (!Array.isArray(faceVec) || faceVec.length !== 128)) {
            scheduleNext(1000);
            return;
          }
          try {
            const pollRes = await pollPushApproval({
              challengeId,
              claimSecret,
              face_descriptor: faceVec,
              device
            });
            if (aborted) return;
            const st = String((pollRes && pollRes.status) || '').toLowerCase();
            if (st === 'approved') {
              cleanup();
              if (containerEl) { containerEl.hidden = true; containerEl.innerHTML = ''; }
              if (typeof opts.onApproved === 'function') await opts.onApproved(pollRes);
              return;
            }
            if (st === 'denied') {
              cleanup();
              if (containerEl) { containerEl.hidden = true; containerEl.innerHTML = ''; }
              if (typeof opts.onError === 'function') {
                opts.onError(new Error(tr('Approval request was denied on your phone.')));
              }
              return;
            }
            if (st === 'expired') {
              cleanup();
              if (containerEl) { containerEl.hidden = true; containerEl.innerHTML = ''; }
              if (typeof opts.onError === 'function') {
                opts.onError(new Error(tr('Approval request expired. Try again or enter your 6-digit code.')));
              }
              return;
            }
            scheduleNext(1500);
          } catch (pollErr) {
            if (aborted) return;
            if (pollErr && pollErr.twoFactorFaceRequired) {
              waitingFaceBio = true;
              if (subEl && subEl.isConnected) {
                subEl.textContent = tr('Approved on phone. Complete Face ID verification to finish.');
              }
              if (typeof opts.onError === 'function') {
                opts.onError(pollErr);
              }
              scheduleNext(1000);
              return;
            }
            cleanup();
            if (containerEl) { containerEl.hidden = true; containerEl.innerHTML = ''; }
            if (typeof opts.onError === 'function') {
              opts.onError(pollErr);
            }
          }
        };
        scheduleNext(1200);
      } catch (err) {
        if (aborted) return;
        cleanup();
        if (containerEl) { containerEl.hidden = true; containerEl.innerHTML = ''; }
        if (err && (err.status === 404 || err.noPushDevice || err.code === 'no_push_device')) {
          if (triggerBtn) triggerBtn.hidden = true;
          const noDevErr = new Error(tr('No push-enabled phone is linked yet. Enter your 6-digit code or open Authenticator on your phone to enable 1-tap approvals.'));
          noDevErr.status = 404;
          if (typeof opts.onError === 'function') opts.onError(noDevErr);
          return;
        }
        if (typeof opts.onError === 'function') opts.onError(err);
      }
    };

    start();
    return cancel;
  }

  function clearSetupTimers() {
    if (_expiryTimer) {
      clearInterval(_expiryTimer);
      _expiryTimer = null;
    }
  }

  function clearSensitiveState() {
    clearSetupTimers();
    Array.from(_activePushCancelFns).forEach(fn => {
      try { fn(); } catch (_) {}
    });
    _activePushCancelFns.clear();
    _setupState = null;
    try {
      const card = document.getElementById('totpSetupCard');
      if (card) {
        card.hidden = true;
        card.innerHTML = '';
      }
    } catch (_) {}
  }

  function formatCountdown(remMs) {
    const secs = Math.max(0, Math.ceil(remMs / 1000));
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  }

  function renderSetupCardInner(st) {
    if (!st || !st.otpauth_uri || !st.secret) return '';
    const remMs = Math.max(0, Number(st.expires_at_ms || 0) - Date.now());
    const qrSvg = encodeQrCodeSvg(st.otpauth_uri);
    return `
      <div class="totp-setup-hdr">
        <div>
          <strong>${esc(tr('Scan QR Code with Your Authenticator App'))}</strong>
          <div class="totp-setup-sub">${esc(tr('Compatible with Apple Passwords, 1Password, and Google Authenticator'))}</div>
        </div>
        <span class="badge badge-warn totp-expiry-pill" id="totpExpiryBadge">${esc(tr('Expires in'))} <span data-no-i18n="1" dir="ltr">${formatCountdown(remMs)}</span></span>
      </div>
      <div class="totp-setup-grid">
        <div class="totp-qr-wrap">
          <div class="totp-qr-box" id="totpQrBox">${qrSvg}</div>
          <div class="totp-qr-caption" data-no-i18n="1" dir="ltr">${esc(st.issuer || 'ISABI Systems')} · ${esc(st.account || '')}</div>
        </div>
        <div class="totp-manual-wrap">
          <div class="totp-field-lbl">${esc(tr('Manual Setup Key'))}</div>
          <div class="totp-secret-row">
            <code class="totp-secret-code" id="totpManualKeyCode" data-no-i18n="1" dir="ltr">${esc(formatSecretGrouped(st.secret))}</code>
            <button type="button" class="btn totp-copy-btn" id="totpCopyKeyBtn">${esc(tr('Copy Key'))}</button>
          </div>
          <label class="totp-field-lbl" for="totpConfirmInput" style="margin-top:10px">${esc(tr('Enter 6-digit code to activate'))}</label>
          <div class="totp-confirm-row">
            <input type="text" id="totpConfirmInput" class="totp-code-input" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" dir="ltr" placeholder="000000" aria-label="${esc(tr('6-digit Authenticator code'))}">
            <button type="button" class="btn btn-primary totp-confirm-btn" id="totpConfirmBtn">${esc(tr('Confirm & Activate'))}</button>
            <button type="button" class="btn totp-cancel-btn" id="totpCancelSetupBtn">${esc(tr('Cancel'))}</button>
          </div>
          <div class="totp-err-box" id="totpSetupError" hidden></div>
        </div>
      </div>
    `;
  }

  function renderTotpPanelHtml(ctx = {}) {
    const active = ctx.activeUser;
    if (!active || ctx.isDemo || !ctx.hasServerApi || !isEligibleSeat(active)) {
      return '';
    }
    const users = Array.isArray(ctx.users) ? ctx.users : [];
    const isOwner = Boolean(ctx.isOwner);
    const isPinOnly = ctx.seatAuthMode === 'pin_only';
    const enrolled = Boolean(active.totp_enrolled);
    const createdStr = formatShortDate(active.totp_created_at);
    const lastUsedStr = formatShortDate(active.totp_last_used_at);
    const pushCount = Math.max(0, Number(active.totp_push_count || 0));
    const lastPushStr = formatShortDate(active.totp_last_push_at);
    const showActiveSetup = Boolean(_setupState && String(_setupState.userId || '') === String(active.id || '') && !isPinOnly);

    const statusBadgeCls = isPinOnly ? 'badge-muted' : (enrolled ? 'badge-ok' : 'badge-warn');
    const statusBadgeLbl = isPinOnly
      ? tr('Disabled (PIN-Only)')
      : (enrolled ? tr('Enrolled') : tr('Not Set Up'));

    const otherEnrolled = isOwner
      ? users.filter(u => u && String(u.id || '') !== String(active.id || '') && isEligibleSeat(u) && u.totp_enrolled)
      : [];

    return `
      <div class="panel-card pk-panel-card totp-panel-card" id="totpAuthPanel" style="margin-bottom:14px">
        <div class="panel-head">
          <div>
            <div class="panel-title">${totpShieldSvg()}<span>${esc(tr('Authenticator App (TOTP 2FA)'))}</span></div>
            <div class="pk-panel-sub">${esc(tr('Use 6-digit offline Authenticator codes for account sign-in, step-up checks, and Supervisor overrides.'))}</div>
          </div>
          <span class="badge ${statusBadgeCls}" id="totpSeatStatusBadge">${esc(statusBadgeLbl)}</span>
        </div>

        <div class="totp-seat-bar">
          ${isPinOnly ? `
            <div class="pk-empty-note" id="totpPinOnlyNotice">${esc(tr('Authenticator is disabled while PIN-Only verification is active for this seat.'))}</div>
          ` : (enrolled ? `
            <div class="totp-enrolled-meta">
              <div>
                <strong>${esc(tr('Authenticator active for your account'))}</strong>
                <div class="pk-row-meta" data-no-i18n="1" dir="ltr">
                  ${createdStr ? `${esc(tr('Added'))} ${esc(createdStr)}` : ''}
                  ${createdStr && lastUsedStr ? ' · ' : ''}
                  ${lastUsedStr ? `${esc(tr('Last used'))} ${esc(lastUsedStr)}` : (!createdStr ? esc(tr('Ready for 6-digit verification')) : '')}
                </div>
              </div>
              <div class="totp-btn-group">
                <button type="button" class="btn totp-setup-btn" id="totpBeginSetupBtn">${esc(tr('Rotate Authenticator Key'))}</button>
                <button type="button" class="btn pk-del-btn totp-revoke-btn" id="totpSelfRevokeBtn" title="${esc(tr('Revoke Authenticator'))}">${totpTrashSvg()}<span>${esc(tr('Revoke'))}</span></button>
              </div>
            </div>
            <div class="totp-enrolled-meta totp-push-health-bar" id="totpPushHealthBar" style="margin-top:8px">
              <div>
                <strong>${esc(tr('Push Approval Phones'))}</strong>
                <div class="pk-row-meta" id="totpPushMetaText" data-no-i18n="1" dir="ltr">
                  ${pushCount > 0
                    ? `${pushCount} ${esc(pushCount === 1 ? tr('paired phone') : tr('paired phones'))} · ${lastPushStr ? `${esc(tr('Last push'))} ${esc(lastPushStr)}` : esc(tr('No push sent yet'))}`
                    : `${esc(tr('0 paired phones'))} · ${esc(tr('Enable Sign-In Push in Authenticator Settings to approve in 1 tap'))}`}
                </div>
              </div>
              <div class="totp-btn-group">
                <button type="button" class="btn totp-setup-btn" id="totpTestPushBtn" ${pushCount > 0 ? '' : 'disabled'}>${esc(tr('Send Test Push'))}</button>
                <button type="button" class="btn pk-del-btn totp-revoke-btn" id="totpClearPushBtn" ${pushCount > 0 ? '' : 'disabled'}>${totpTrashSvg()}<span>${esc(tr('Clear Paired Phones'))}</span></button>
              </div>
            </div>
          ` : `
            <div class="totp-enrolled-meta">
              <div class="pk-empty-note">${esc(tr('No Authenticator app configured yet. Link Apple Passwords, 1Password, or Google Authenticator to generate 6-digit codes offline.'))}</div>
              <button type="button" class="btn btn-primary totp-setup-btn" id="totpBeginSetupBtn">${esc(tr('Set Up Authenticator'))}</button>
            </div>
          `)}
        </div>

        <div class="totp-setup-card" id="totpSetupCard" ${showActiveSetup ? '' : 'hidden'}>${showActiveSetup ? renderSetupCardInner(_setupState) : ''}</div>

        ${otherEnrolled.length ? `
          <div class="pk-team-wrap">
            <div class="pk-team-hdr">${esc(tr('Team Authenticator Enrollment'))}</div>
            <div class="pk-list-wrap">
              ${otherEnrolled.map(u => {
                const cAt = formatShortDate(u.totp_created_at);
                const lAt = formatShortDate(u.totp_last_used_at);
                const uPushCount = Math.max(0, Number(u.totp_push_count || 0));
                const uLastPush = formatShortDate(u.totp_last_push_at);
                return `
                  <div class="pk-row" data-totp-user-id="${esc(u.id)}">
                    <div class="pk-row-main">
                      <div class="pk-row-title" data-no-i18n="1">${esc(u.full_name)} (${esc(u.role)})</div>
                      <div class="pk-row-meta" data-no-i18n="1" dir="ltr">
                        ${esc(u.email)}${cAt ? ` · ${esc(tr('Added'))} ${esc(cAt)}` : ''}${lAt ? ` · ${esc(tr('Last used'))} ${esc(lAt)}` : ''}${uPushCount > 0 ? ` · ${uPushCount} ${esc(uPushCount === 1 ? tr('paired phone') : tr('paired phones'))}${uLastPush ? ` · ${esc(tr('Last push'))} ${esc(uLastPush)}` : ''}` : ''}
                      </div>
                    </div>
                    <div class="totp-btn-group">
                      ${uPushCount > 0 ? `<button type="button" class="btn totp-setup-btn" data-totp-clear-push="${esc(u.id)}">${esc(tr('Clear Paired Phones'))}</button>` : ''}
                      <button type="button" class="btn pk-del-btn totp-revoke-btn" data-totp-revoke="${esc(u.id)}" title="${esc(tr('Revoke Authenticator'))}">${totpTrashSvg()}<span>${esc(tr('Revoke'))}</span></button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  function wireTotpPanel(rootEl, opts = {}) {
    const host = rootEl || document;
    const panel = host.querySelector('#totpAuthPanel');
    if (!panel) return;
    const active = opts.activeUser;
    const toast = typeof opts.toast === 'function' ? opts.toast : () => {};
    const onMutated = typeof opts.onMutated === 'function' ? opts.onMutated : async () => {};
    let busy = false;

    const runWithStepUp = async (actionKey, actionLabel, fn) => {
      try {
        return await fn();
      } catch (err) {
        if (err && (err.stepUpRequired || (err.status === 403 && /Step-Up|step_up/i.test(String(err.message || '')))) && typeof window.requireStepUpAuth === 'function') {
          const ok = await window.requireStepUpAuth({
            actionKey,
            actionLabel,
            alwaysChallenge: true,
            forceFresh: true
          });
          if (!ok) return null;
          return await fn();
        }
        throw err;
      }
    };

    const startExpiryCountdown = () => {
      clearSetupTimers();
      if (!_setupState || !_setupState.expires_at_ms) return;
      _expiryTimer = setInterval(() => {
        if (!_setupState) {
          clearSetupTimers();
          return;
        }
        const rem = Number(_setupState.expires_at_ms || 0) - Date.now();
        const badge = panel.querySelector('#totpExpiryBadge');
        if (rem <= 0) {
          clearSensitiveState();
          toast(tr('Authenticator setup expired. Generate a new QR code to continue.'), 'err');
          return;
        }
        if (badge && badge.isConnected) {
          badge.innerHTML = `${esc(tr('Expires in'))} <span data-no-i18n="1" dir="ltr">${formatCountdown(rem)}</span>`;
        }
      }, 1000);
    };

    const bindSetupCardEvents = () => {
      const card = panel.querySelector('#totpSetupCard');
      if (!card || card.hidden) return;
      const copyBtn = card.querySelector('#totpCopyKeyBtn');
      const codeInp = card.querySelector('#totpConfirmInput');
      const confirmBtn = card.querySelector('#totpConfirmBtn');
      const cancelBtn = card.querySelector('#totpCancelSetupBtn');
      const errBox = card.querySelector('#totpSetupError');

      if (copyBtn) {
        copyBtn.onclick = async () => {
          if (!_setupState || !_setupState.secret) return;
          const secretText = String(_setupState.secret);
          try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(secretText);
            } else {
              throw new Error('clipboard_unavailable');
            }
            _lastCopiedSecret = secretText;
            if (_clipboardTimer) clearTimeout(_clipboardTimer);
            _clipboardTimer = setTimeout(async () => {
              try {
                if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
                  const cur = await navigator.clipboard.readText();
                  if (cur === _lastCopiedSecret && typeof navigator.clipboard.writeText === 'function') {
                    await navigator.clipboard.writeText('');
                  }
                } else if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                  await navigator.clipboard.writeText('');
                }
              } catch (_) {}
              _lastCopiedSecret = '';
            }, CLIPBOARD_CLEAR_MS);
            copyBtn.textContent = tr('Copied');
            toast(tr('Setup key copied. Clipboard clears automatically in 30s.'), 'ok');
            setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = tr('Copy Key'); }, 2200);
          } catch (_) {
            toast(tr('Copy setup key manually from the screen.'), 'err');
          }
        };
      }

      const submitConfirm = async () => {
        if (busy) return;
        const code = normalizeTotpCode(codeInp && codeInp.value);
        if (code.length !== 6) {
          if (errBox) {
            errBox.hidden = false;
            errBox.textContent = tr('Enter the 6-digit code shown in your Authenticator app.');
          }
          return;
        }
        busy = true;
        if (confirmBtn) confirmBtn.disabled = true;
        if (errBox) errBox.hidden = true;
        try {
          const j = await confirmEnroll(code);
          clearSensitiveState();
          toast(tr('Authenticator (TOTP 2FA) enabled for your account.'), 'ok');
          await onMutated(j && j.user ? j.user : null);
        } catch (err) {
          if (errBox) {
            errBox.hidden = false;
            errBox.textContent = (err && err.message) || tr('Invalid 6-digit verification code.');
          }
          if (err && err.code === 'setup_expired') {
            clearSensitiveState();
          }
        } finally {
          busy = false;
          if (confirmBtn && confirmBtn.isConnected) confirmBtn.disabled = false;
        }
      };

      if (confirmBtn) confirmBtn.onclick = submitConfirm;
      if (codeInp) {
        codeInp.oninput = () => {
          const clean = normalizeTotpCode(codeInp.value);
          if (codeInp.value !== clean) codeInp.value = clean;
          if (clean.length === 6 && !busy) {
            submitConfirm();
          }
        };
        codeInp.onkeydown = ev => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            submitConfirm();
          }
        };
        setTimeout(() => { try { codeInp.focus({ preventScroll: true }); } catch (_) {} }, 30);
      }
      if (cancelBtn) {
        cancelBtn.onclick = () => {
          clearSensitiveState();
        };
      }
      startExpiryCountdown();
    };

    const beginBtn = panel.querySelector('#totpBeginSetupBtn');
    if (beginBtn && active) {
      beginBtn.onclick = async () => {
        if (busy) return;
        busy = true;
        beginBtn.disabled = true;
        try {
          const res = await runWithStepUp('totp_enroll', 'Set Up Authenticator (2FA)', () => beginEnroll(active.id));
          if (!res) return;
          _setupState = {
            userId: String(active.id || ''),
            secret: String(res.secret || ''),
            otpauth_uri: String(res.otpauth_uri || ''),
            issuer: String(res.issuer || 'ISABI Systems'),
            account: String(res.account || active.email || ''),
            expires_at_ms: Number(res.expires_at_ms || (Date.now() + SETUP_TTL_MS))
          };
          const card = panel.querySelector('#totpSetupCard');
          if (card) {
            card.innerHTML = renderSetupCardInner(_setupState);
            card.hidden = false;
            bindSetupCardEvents();
          }
        } catch (err) {
          toast((err && err.message) || tr('Could not start Authenticator setup.'), 'err');
        } finally {
          busy = false;
          if (beginBtn.isConnected) beginBtn.disabled = false;
        }
      };
    }

    const bindRevokeBtn = (btn, targetUid, isSelf) => {
      if (!btn || !targetUid) return;
      btn.onclick = async () => {
        if (busy) return;
        busy = true;
        btn.disabled = true;
        try {
          const res = await runWithStepUp(
            'totp_revoke',
            isSelf ? 'Remove Authenticator (2FA)' : 'Revoke Seat Authenticator (2FA)',
            () => revokeTotp(targetUid)
          );
          if (!res) return;
          if (_setupState && String(_setupState.userId || '') === String(targetUid)) {
            clearSensitiveState();
          }
          toast(tr('Authenticator removed.'), 'ok');
          await onMutated(null);
        } catch (err) {
          toast((err && err.message) || tr('Could not remove Authenticator.'), 'err');
        } finally {
          busy = false;
          if (btn.isConnected) btn.disabled = false;
        }
      };
    };

    if (active) {
      bindRevokeBtn(panel.querySelector('#totpSelfRevokeBtn'), active.id, true);
    }
    panel.querySelectorAll('[data-totp-revoke]').forEach(btn => {
      bindRevokeBtn(btn, btn.getAttribute('data-totp-revoke') || '', false);
    });

    const formatPushHealthMetaHtml = (count, lastAtIso) => {
      const n = Math.max(0, Number(count || 0));
      const lp = formatShortDate(lastAtIso);
      if (n > 0) {
        return `${n} ${esc(n === 1 ? tr('paired phone') : tr('paired phones'))} · ${lp ? `${esc(tr('Last push'))} ${esc(lp)}` : esc(tr('No push sent yet'))}`;
      }
      return `${esc(tr('0 paired phones'))} · ${esc(tr('Enable Sign-In Push in Authenticator Settings to approve in 1 tap'))}`;
    };

    const testPushBtn = panel.querySelector('#totpTestPushBtn');
    if (testPushBtn && active) {
      testPushBtn.onclick = async () => {
        if (busy) return;
        busy = true;
        testPushBtn.disabled = true;
        try {
          const res = await runWithStepUp('totp_push_test', tr('Send Test Push Notification'), () => sendTestPush());
          if (!res) return;
          if (Number(res.delivered || 0) > 0) {
            toast(tr('Test push delivered.'), 'ok');
          } else if (Number(res.pruned || 0) > 0) {
            toast(tr('No paired phones accepted the push; stale subscriptions were cleared.'), 'err');
          } else {
            toast(tr('Could not send test push.'), 'err');
          }
          await onMutated(res.user || null);
        } catch (err) {
          toast((err && err.message) || tr('Could not send test push.'), 'err');
        } finally {
          busy = false;
          if (testPushBtn.isConnected) {
            testPushBtn.disabled = Math.max(0, Number((active && active.totp_push_count) || 0)) === 0;
          }
        }
      };
    }

    const bindClearPushBtn = (btn, targetUid) => {
      if (!btn || !targetUid) return;
      btn.onclick = async () => {
        if (busy) return;
        busy = true;
        btn.disabled = true;
        try {
          const res = await runWithStepUp(
            'totp_push_clear',
            tr('Clear Paired Push Phones'),
            () => clearPushPhones(targetUid)
          );
          if (!res) return;
          toast(tr('Cleared paired push phones.'), 'ok');
          await onMutated(res.user || null);
        } catch (err) {
          toast((err && err.message) || tr('Could not clear paired phones.'), 'err');
        } finally {
          busy = false;
          if (btn.isConnected && active && String(targetUid) === String(active.id || '')) {
            btn.disabled = Math.max(0, Number(active.totp_push_count || 0)) === 0;
          } else if (btn.isConnected) {
            btn.disabled = false;
          }
        }
      };
    };

    if (active) {
      bindClearPushBtn(panel.querySelector('#totpClearPushBtn'), active.id);
    }
    panel.querySelectorAll('[data-totp-clear-push]').forEach(btn => {
      bindClearPushBtn(btn, btn.getAttribute('data-totp-clear-push') || '');
    });

    if (active && Boolean(active.totp_enrolled) && opts.seatAuthMode !== 'pin_only' && panel.querySelector('#totpPushHealthBar')) {
      fetchStatus().then(st => {
        if (!panel.isConnected || !st || !st.ok) return;
        const nextCount = Math.max(0, Number(st.push_device_count || 0));
        const nextLast = String(st.last_push_at || '');
        const prevCount = Math.max(0, Number(active.totp_push_count || 0));
        const prevLast = String(active.totp_last_push_at || '');
        if (nextCount !== prevCount || nextLast !== prevLast) {
          active.totp_push_count = nextCount;
          active.totp_last_push_at = nextLast;
          const metaEl = panel.querySelector('#totpPushMetaText');
          if (metaEl) metaEl.innerHTML = formatPushHealthMetaHtml(nextCount, nextLast);
          if (!busy) {
            const tpBtn = panel.querySelector('#totpTestPushBtn');
            const cpBtn = panel.querySelector('#totpClearPushBtn');
            if (tpBtn) tpBtn.disabled = nextCount === 0;
            if (cpBtn) cpBtn.disabled = nextCount === 0;
          }
        }
      }).catch(() => {});
    }

    if (_setupState && active && String(_setupState.userId || '') === String(active.id || '')) {
      const card = panel.querySelector('#totpSetupCard');
      if (card && !card.hidden) bindSetupCardEvents();
    }
  }

  window.ISABI_TOTP = {
    isEligibleSeat,
    normalizeTotpCode,
    formatSecretGrouped,
    encodeQrCodeSvg,
    fetchStatus,
    beginEnroll,
    confirmEnroll,
    revokeTotp,
    sendTestPush,
    clearPushPhones,
    verifyStepUp,
    loginWithTotp,
    startPushApproval,
    pollPushApproval,
    runPushApprovalFlow,
    renderTotpPanelHtml,
    wireTotpPanel,
    clearSensitiveState
  };
})();
