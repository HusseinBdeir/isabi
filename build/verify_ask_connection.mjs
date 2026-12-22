import assert from 'node:assert/strict';
import * as production from '../functions/_lib/ask_connection.js';
import { createSimulatedAskProvider } from '../functions/_lib/ask_connection_simulated.js';

const hidden = { state: 'unavailable', visible: false, payer: null };
const inactive = state => ({ state, visible: true, payer: null });
const connected = { state: 'connected', visible: true, payer: 'user' };
const none = { user: 0, app: 0 };
const a = Object.freeze({ name: 'Manager' });
const b = Object.freeze({ name: 'Manager' });

// The parent integration has only a read-only status, with no enable switch.
assert.deepEqual(Object.keys(production), ['askConnectionStatus']);
assert.deepEqual(production.askConnectionStatus(), hidden);
assert.deepEqual(production.askConnectionStatus({ available: true, ...connected }), hidden);
assert.throws(() => { production.askConnectionStatus().visible = true; }, TypeError);

let clock = 100;
const disabled = createSimulatedAskProvider({ now: () => clock });
assert.equal(disabled.connect(a, 200), false);
for (const payer of ['user', 'app']) {
  assert.equal(disabled.prepare(a, payer), null);
  assert.equal(disabled.simulate(a, { payer }, true), false);
}
assert.deepEqual(disabled.status(a), hidden);
assert.deepEqual(disabled.counts(a), none);

const mock = createSimulatedAskProvider({ available: true, now: () => clock });
assert.deepEqual(mock.status(null), hidden);
assert.deepEqual(mock.status(a), inactive('disconnected'));
assert.equal(mock.prepare(a, 'user'), null);
assert.equal(mock.connect(a, clock), false);
assert.equal(mock.connect(a, Infinity), false);
assert.equal(mock.connect(a, 200), true);
assert.deepEqual(mock.status(a), connected);
assert.deepEqual(mock.status(b), inactive('disconnected'));
assert.equal(mock.prepare(b, 'user'), null);
assert.equal(mock.prepare(a, 'automatic'), null);
const delegated = mock.prepare(a, 'user');
assert.deepEqual(delegated, { payer: 'user', requiresAppConsent: false });
assert.equal(mock.simulate(b, delegated), false);
assert.equal(mock.simulate(a, { ...delegated }), false);
assert.equal(mock.simulate(a, delegated), true);
assert.equal(mock.simulate(a, delegated), false);
assert.deepEqual(mock.counts(a), { user: 1, app: 0 });
assert.deepEqual(mock.counts(b), none);

// Consent belongs to this seat and this choice only. No denied choice,
// stale confirmation, or implicit fallback can spend the app allowance.
for (const consent of [undefined, false, 'true', 1, {}]) {
  const choice = mock.prepare(a, 'app');
  assert.deepEqual(choice, { payer: 'app', requiresAppConsent: true });
  assert.equal(mock.simulate(a, choice, consent), false);
  assert.equal(mock.simulate(a, choice, true), false);
}
const old = mock.prepare(a, 'app');
const approved = mock.prepare(a, 'app');
assert.equal(mock.simulate(a, old, true), false);
assert.equal(mock.simulate(b, approved, true), false);
assert.deepEqual(mock.counts(a), { user: 1, app: 0 });
assert.equal(mock.simulate(a, approved, true), true);
assert.equal(mock.simulate(a, approved, true), false);
assert.equal(mock.simulate(a, mock.prepare(a, 'app')), false);
assert.deepEqual(mock.counts(a), { user: 1, app: 1 });
assert.deepEqual(mock.status(a), connected);

// Invalidate queued calls at expiry, revocation and disconnect, including
// across reconnects. The other seat stays connected and independently funded.
assert.equal(mock.connect(b, 500), true);
for (const state of ['expired', 'revoked', 'disconnected']) {
  for (const payer of ['user', 'app']) {
    assert.equal(mock.connect(a, clock + 10), true);
    const queued = mock.prepare(a, payer);
    if (state === 'expired') clock += 10;
    else if (state === 'revoked') mock.revoke(a);
    else mock.disconnect(a);
    assert.equal(mock.simulate(a, queued, true), false);
    assert.deepEqual(mock.status(a), inactive(state));
    assert.equal(mock.prepare(a, 'user'), null);
    assert.equal(mock.simulate(a, mock.prepare(a, 'app')), false);
    assert.equal(mock.connect(a, clock + 10), true);
    assert.equal(mock.simulate(a, queued, true), false);
    assert.deepEqual(mock.counts(a), { user: 1, app: 1 });
    assert.deepEqual(mock.status(b), connected);
  }
}
assert.deepEqual(mock.counts(b), none);
assert.deepEqual(mock.status({ ...a }), inactive('disconnected'));
assert.deepEqual(production.askConnectionStatus(), hidden);
console.log('PASS dormant Ask connection, isolated seats, lifecycle, explicit one-use app billing consent');
