import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recipeFrequency } from './recipeFrequency.js';

test('both To Try spellings read as toTry', () => {
  assert.equal(recipeFrequency({ frequency: 'toTry' }), 'toTry');
  assert.equal(recipeFrequency({ frequency: 'to-try' }), 'toTry');
  assert.equal(recipeFrequency({ frequency: 'To-Try' }), 'toTry');
});

test('no frequency is common, and the others pass through', () => {
  assert.equal(recipeFrequency({}), 'common');
  assert.equal(recipeFrequency(null), 'common');
  assert.equal(recipeFrequency({ frequency: '' }), 'common');
  for (const f of ['common', 'rare', 'retired']) assert.equal(recipeFrequency({ frequency: f }), f);
  assert.equal(recipeFrequency({ frequency: 'someday' }), 'someday');
});
