import test from 'node:test';
import assert from 'node:assert/strict';
import { whoIsAsking } from '../../lib/ownerRequest.js';
import { OWNER_EMAIL } from './pageAccess.js';
import rallyEvents from '../../api/rally-events.js';
import votingEvents from '../../api/voting-events.js';
import reachoutToday from '../../api/reachout-today.js';
import ptoYear from '../../api/pto-year.js';

const asking = (authorization, email) =>
  whoIsAsking({ headers: { authorization } }, async t => { if (t !== 'good') throw new Error('bad'); return { email }; });

test('only a valid token for the owner counts as the owner', async () => {
  assert.equal(await asking('Bearer good', OWNER_EMAIL.toUpperCase()), 'owner');
  assert.equal(await asking('Bearer good', 'someone@example.com'), 'other');
  assert.equal(await asking('Bearer good', undefined), 'other');
  assert.equal(await asking('Bearer forged', OWNER_EMAIL), 'signed-out');
  assert.equal(await asking(undefined, OWNER_EMAIL), 'signed-out');
});

test('the Rally feeds send nothing, and never call Rally, without a sign-in', async () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.RALLY_EXPORT_KEY;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error('should not be called'); };
  process.env.RALLY_EXPORT_KEY = 'k';
  try {
    for (const handler of [rallyEvents, votingEvents, reachoutToday, ptoYear]) for (const headers of [{}, { authorization: 'Bearer not-a-token' }]) {
      const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
      await handler({ headers, query: { today: '2026-12-30', start: '2026-12-27', end: '2027-01-03' } }, res);
      assert.equal(res.code, 401);
      // Just the refusal and an empty value: nothing that came from Rally.
      const { error, ...rest } = res.body;
      assert.ok(error);
      assert.deepEqual(rest, handler === ptoYear ? {} : handler === reachoutToday ? { reachedTodayCount: null } : { eventsByDay: {} });
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.RALLY_EXPORT_KEY; else process.env.RALLY_EXPORT_KEY = realKey;
  }
});
