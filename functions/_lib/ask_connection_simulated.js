// Offline contract fixture only. Production never imports this module.
// Seat objects represent distinct, trusted seat sessions, even when their
// display names match. No account identifiers or shared connection state.
import { askConnectionStatus } from './ask_connection.js';

export function createSimulatedAskProvider({ available = false, now = Date.now } = {}) {
  const seats = new WeakMap();

  function current(seat) {
    if (available !== true || !seat || typeof seat !== 'object') return null;
    if (!seats.has(seat)) seats.set(seat, {
      state: 'disconnected', expiresAt: null, pending: null, userCalls: 0, appCalls: 0
    });
    const entry = seats.get(seat);
    if (entry.state === 'connected' && !(now() < entry.expiresAt)) {
      transition(entry, 'expired');
    }
    return entry;
  }

  function transition(entry, state, expiresAt = null) {
    entry.state = state;
    entry.expiresAt = expiresAt;
    entry.pending = null;
  }

  function status(seat) {
    const entry = current(seat);
    return entry ? { state: entry.state, visible: true, payer: entry.state === 'connected' ? 'user' : null }
      : askConnectionStatus();
  }

  return {
    status,
    connect(seat, expiresAt) {
      const entry = current(seat);
      if (!entry || !Number.isSafeInteger(expiresAt) || expiresAt <= now()) return false;
      transition(entry, 'connected', expiresAt);
      return true;
    },
    revoke(seat) {
      const entry = current(seat);
      if (entry) transition(entry, 'revoked');
    },
    disconnect(seat) {
      const entry = current(seat);
      if (entry) transition(entry, 'disconnected');
    },
    // The caller displays this choice before asking for consent. Choices are
    // single-use and invalidated by a new choice or any connection change.
    prepare(seat, payer) {
      const entry = current(seat);
      if (!entry) return null;
      entry.pending = null;
      if (payer !== 'app' && !(payer === 'user' && entry.state === 'connected')) return null;
      entry.pending = Object.freeze({ payer, requiresAppConsent: payer === 'app' });
      return entry.pending;
    },
    simulate(seat, choice, appConsent = false) {
      const entry = current(seat);
      if (!entry || !choice || entry.pending !== choice) return false;
      entry.pending = null;
      if (choice.payer === 'app') {
        if (appConsent !== true) return false;
        entry.appCalls++;
      } else {
        if (entry.state !== 'connected') return false;
        entry.userCalls++;
      }
      return true;
    },
    counts(seat) {
      const entry = current(seat);
      return { user: entry?.userCalls ?? 0, app: entry?.appCalls ?? 0 };
    }
  };
}
