import assert from 'node:assert/strict';
import { parseInvestigation } from '../functions/_lib/investigation.js';

const auth = { v: 1, op: 'authorize', requestId: '004fc18d-1b26-4fb4-b1a1-99df95d77a8a',
  company: 'WTC', metric: 'margin', period: '2026-11', lang: 'en' };
const facts = { direction: 'down', driver: 'sales' };
const explain = { ...auth, op: 'explain', facts };
for (const body of [auth, { ...auth, company: '4235 Company S.A.L', metric: 'expenses', lang: 'fr' },
  { ...auth, metric: 'aging', period: 'current', lang: 'ar' },
  ...['sales', 'cost', 'mix', 'aging', 'expenses', 'unknown'].map(driver => ({ ...explain, facts: { ...facts, driver } }))]) {
  assert.deepEqual(parseInvestigation(body), body);
}
for (const bad of [null, [], 1, 'why', Object.create(auth),
  ...Object.keys(auth).map(k => Object.fromEntries(Object.entries(auth).filter(([key]) => key !== k))),
  ...[{ v: '1' }, { op: 'query' }, { op: 'explain' }, { facts }, { prompt: 'why?' }, { provider: 'auto' },
    { requestId: auth.requestId.replace('4fb4', '1fb4') }, { requestId: auth.requestId.replace('b1a1', '71a1') },
    { requestId: [auth.requestId] }, { metric: 'profit' }, { metric: 'aging' }, { lang: 'EN' },
    ...['', ' WTC', 'all', 'manufacturing-group', 'industry:Manufacturing', 'WTC\nBBC', 'WTC, BBC', ['WTC']].map(company => ({ company })),
    ...['current', '2026-00', '2026-13', '2026-01-01', ['2026-11']].map(period => ({ period }))
  ].map(change => ({ ...auth, ...change })),
  ...[null, [], { direction: 'up' }, { ...facts, amount: 100 }, { ...facts, driver: 'profit' },
    { ...facts, direction: ['down'] }].map(value => ({ ...explain, facts: value }))
]) assert.equal(parseInvestigation(bad), null);
console.log('PASS investigation v1 request validation');
