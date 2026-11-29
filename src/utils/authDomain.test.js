import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAuthDomain } from './authDomain.js';

const FB = 'sunday-routine.firebaseapp.com';

test('flag off: always the configured firebaseapp.com handler', () => {
  assert.equal(pickAuthDomain(FB, undefined, 'prep-day.com'), FB);
  assert.equal(pickAuthDomain(FB, 'false', 'www.prep-day.com'), FB);
});

test('flag on: the production host serves its own handler', () => {
  assert.equal(pickAuthDomain(FB, 'true', 'prep-day.com'), 'prep-day.com');
  assert.equal(pickAuthDomain(FB, 'true', 'WWW.Prep-Day.com'), 'www.prep-day.com');
});

test('flag on: previews and localhost keep firebaseapp.com', () => {
  assert.equal(pickAuthDomain(FB, 'true', 'recipe-tracker-git-x.vercel.app'), FB);
  assert.equal(pickAuthDomain(FB, 'true', 'localhost'), FB);
  assert.equal(pickAuthDomain(FB, 'true', ''), FB);
});
