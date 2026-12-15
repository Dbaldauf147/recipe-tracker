import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyProbe, runCreditCheck, BILLING_URL } from '../../lib/aiCreditCheck.js';

const LOW = '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}';

test('classifies probe responses', () => {
  assert.equal(classifyProbe(200, ''), 'ok');
  assert.equal(classifyProbe(400, LOW), 'credits');
  assert.equal(classifyProbe(401, '{"error":{"type":"authentication_error"}}'), 'auth');
  assert.equal(classifyProbe(529, '{"error":{"type":"overloaded_error"}}'), 'transient');
  assert.equal(classifyProbe(400, '{"error":{"type":"invalid_request_error","message":"other"}}'), 'transient');
});

function harness(response) {
  const sent = []; const calls = [];
  return {
    sent, calls,
    deps: {
      apiKey: 'k', to: 'owner@example.com',
      fetchImpl: async (url, opts) => { calls.push(JSON.parse(opts.body)); if (response instanceof Error) throw response; return new Response(response.body, { status: response.status }); },
      send: async (m) => { sent.push(m); },
    },
  };
}

test('emails when credits are exhausted, with the fix', async () => {
  const h = harness({ status: 400, body: LOW });
  const r = await runCreditCheck(h.deps);
  assert.deepEqual([r.state, r.emailed, r.status], ['credits', true, 400]);
  assert.match(h.sent[0].subject, /credits/);
  assert.match(h.sent[0].text, /Plans & Billing/);
  assert.ok(h.sent[0].text.includes(BILLING_URL), 'links straight to the billing page');
  assert.equal(h.calls[0].max_tokens, 1);
});

test('emails when the key is rejected or missing', async () => {
  const h = harness({ status: 401, body: '{}' });
  assert.equal((await runCreditCheck(h.deps)).state, 'auth');
  assert.equal(h.sent.length, 1);
  const sent = [];
  const r = await runCreditCheck({ ...h.deps, apiKey: '', send: async (m) => sent.push(m) });
  assert.deepEqual([r.state, sent.length], ['missingKey', 1]);
});

test('stays quiet when healthy or transiently failing', async () => {
  for (const resp of [{ status: 200, body: '{"content":[]}' }, { status: 529, body: '{}' }, new Error('ECONNRESET')]) {
    const h = harness(resp);
    const r = await runCreditCheck(h.deps);
    assert.equal(r.emailed, false);
    assert.equal(h.sent.length, 0);
  }
});

test('no recipient → no email, no throw', async () => {
  const h = harness({ status: 400, body: LOW });
  const r = await runCreditCheck({ ...h.deps, to: '' });
  assert.deepEqual([r.state, r.emailed], ['credits', false]);
});
