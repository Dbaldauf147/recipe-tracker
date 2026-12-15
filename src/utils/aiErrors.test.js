import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anthropicFailure, AI_CREDITS_EXHAUSTED } from '../../lib/aiErrors.js';

test('recognises the Anthropic low-credit error', () => {
  const body = JSON.stringify({
    type: 'error',
    error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' },
  });
  const out = anthropicFailure(400, body);
  assert.equal(out.status, 503);
  assert.equal(out.body.code, AI_CREDITS_EXHAUSTED);
  assert.match(out.body.error, /credit/i);
});

test('leaves other failures to the route', () => {
  assert.equal(anthropicFailure(529, '{"error":{"type":"overloaded_error"}}'), null);
  assert.equal(anthropicFailure(500, ''), null);
  assert.equal(anthropicFailure(500, undefined), null);
});
