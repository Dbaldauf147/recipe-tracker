import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUntracked, isUntrackedDay, badStreakRuns, badLongestStreak, badHabitTrend } from './badHabits.js';

const log = (...keys) => Object.fromEntries(keys.map(k => [k, { h: 'done' }]));

test('normalizeUntracked sorts, swaps, merges and drops junk', () => {
  assert.deepEqual(normalizeUntracked([
    { from: '2026-05-10', to: '2026-05-01' },
    { from: '2026-01-01', to: '2026-01-31' },
    { from: '2026-02-01', to: '2026-02-10' }, // touches January → merged
    { from: '2026-05-05', to: '2026-06-01' }, // overlaps May → merged
    { from: 'bad', to: '2026-01-01' }, null,
  ]), [
    { from: '2026-01-01', to: '2026-02-10' },
    { from: '2026-05-01', to: '2026-06-01' },
  ]);
  assert.deepEqual(normalizeUntracked(undefined), []);
  const r = normalizeUntracked([{ from: '2026-01-01', to: '2026-01-31' }]);
  assert.equal(isUntrackedDay(r, '2026-01-15'), true);
  assert.equal(isUntrackedDay(r, '2026-02-01'), false);
});

test('an untracked range splits a streak', () => {
  const today = new Date(2026, 11, 15);
  const l = log('2025-10-27', '2026-10-08');
  // Without it: one long run Oct 28 2025 → Oct 7 2026.
  assert.equal(badLongestStreak('h', l, today).fromKey, '2025-10-28');
  const gaps = [{ from: '2025-11-01', to: '2026-09-30' }];
  const runs = badStreakRuns('h', l, today, null, gaps);
  assert.deepEqual(runs.map(r => [r.fromKey, r.toKey]), [
    ['2026-10-09', '2026-12-15'],
    ['2026-10-01', '2026-10-07'],
    ['2025-10-28', '2025-10-31'],
  ]);
});

test('a run wholly inside an untracked range disappears; no slips + start date still works', () => {
  const today = new Date(2026, 0, 31);
  const runs = badStreakRuns('h', {}, today, '2026-01-01', [{ from: '2026-01-10', to: '2026-01-20' }]);
  assert.deepEqual(runs.map(r => r.days), [11, 9]);
  assert.deepEqual(badStreakRuns('h', log('2026-01-05', '2026-01-09'), today, null, [{ from: '2026-01-06', to: '2026-01-08' }])
    .map(r => [r.fromKey, r.toKey]), [['2026-01-10', '2026-01-31']]);
});

test('trend: untracked days are not clean, and buckets say so', () => {
  const today = new Date(2026, 11, 31);
  const l = log('2026-01-15', '2026-12-01');
  const t = badHabitTrend('h', l, { n: 1, unit: 'years' }, today, [{ from: '2026-03-01', to: '2026-10-31' }]);
  assert.equal(t.unit, 'month');
  assert.equal(t.spanDays, 365);
  assert.equal(t.untrackedDays, 245);
  assert.equal(t.cleanDays, 365 - 2 - 245);
  assert.equal(t.perWeek, Math.round((2 / 120) * 7 * 10) / 10);
  const byKey = Object.fromEntries(t.buckets.map(b => [b.key, b]));
  assert.equal(byKey['2026-05-01'].tracked, false);
  assert.equal(byKey['2026-05-01'].untracked, 31);
  assert.equal(byKey['2026-01-01'].tracked, true);
  // Longest clean run can't bridge the gap.
  assert.equal(t.longestClean, 44); // Jan 16 → Feb 28
});

test('a slip inside an untracked range still counts, and that day is not "untracked"', () => {
  const today = new Date(2026, 0, 31);
  const t = badHabitTrend('h', log('2026-01-10'), { n: 1, unit: 'months' }, today, [{ from: '2026-01-05', to: '2026-01-14' }]);
  assert.equal(t.total, 1);
  assert.equal(t.untrackedDays, 9);
});
