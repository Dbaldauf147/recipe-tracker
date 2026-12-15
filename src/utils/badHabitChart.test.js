import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badHabitTrend, linearTrend } from './badHabits.js';

test('exact window reaches past 999 days and can stay monthly', () => {
  const today = new Date(2026, 11, 15);
  const log = { '2017-07-21': { h: 'done' }, '2026-12-04': { h: 'done' } };
  const t = badHabitTrend('h', log, { fromKey: '2017-07-21', bucket: 'month' }, today);
  assert.equal(t.startKey, '2017-07-21');
  assert.equal(t.unit, 'month');
  assert.equal(t.total, 2);
  assert.equal(t.buckets[0].key, '2017-07-01');
  assert.equal(t.buckets.length, 114); // Jul 2017 → Dec 2026
  // Without the cap it picks its own (coarser) size; a finer auto size is kept.
  assert.equal(badHabitTrend('h', log, { fromKey: '2017-07-21' }, today).unit, 'year');
  assert.equal(badHabitTrend('h', log, { fromKey: '2026-12-01', bucket: 'month' }, today).unit, 'day');
  // The ordinary saved range still caps at 999.
  assert.equal(badHabitTrend('h', log, { n: 5000, unit: 'days' }, today).spanDays, 999);
});

test('linearTrend fits a straight line', () => {
  assert.deepEqual(linearTrend([1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(linearTrend([4, 4, 4, 4]), [4, 4, 4, 4]);
  assert.deepEqual(linearTrend([6, 0, 0]), [5, 2, -1]); // the chart clips below zero
  assert.deepEqual(linearTrend([5]), [null]);
  assert.deepEqual(linearTrend([]), []);
});
