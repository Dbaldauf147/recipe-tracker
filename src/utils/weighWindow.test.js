import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekWeighWindowDays } from './weighWindow.js';

// Today is a Monday (dow 1); i days back has dow (1 - i) mod 7.
const back = (days, todayDow = 1) => i => days.includes(((todayDow - i) % 7 + 7) % 7);

test('weekly on one day: a weigh-in in the last 6 days covers it', () => {
  assert.equal(weekWeighWindowDays(back([1])), 7);
});

test('two days a week: window reaches back to the other weigh day', () => {
  // Thursday (dow 4) with Mon + Thu: Monday is 3 days back.
  assert.equal(weekWeighWindowDays(back([1, 4], 4)), 3);
  // Monday with Mon + Thu: Thursday is 4 days back.
  assert.equal(weekWeighWindowDays(back([1, 4], 1)), 4);
});

test('every N weeks adds the skipped weeks', () => {
  assert.equal(weekWeighWindowDays(back([1]), 2), 14);
  assert.equal(weekWeighWindowDays(back([1]), undefined), 7);
});
