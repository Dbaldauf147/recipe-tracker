import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weeklyMealsCells, weeklyMealsMissMark, MEALS_LOOKBACK_WEEKS } from './weeklyMealsMiss.js';
import { sundayWeekDates } from './mealsTracked.js';
import { ARCHIVE_AFTER_DAYS } from './dailyLogArchive.js';
import { weekKeyOfDate } from '../../api/_data/habitPeriods.js';

const habit = { id: 'h', name: 'Week Plan Page', cadence: 'Weekly', status: 'Some Days' };
const rule = { source: 'prepday', trigger: 'meals_tracked_goal', habitId: 'h', mark: 'done', threshold: '' };
// Sunday Dec 20 2026: the week Dec 13–19 (W51) has just ended.
const TODAY = '2026-12-20';
const LAST = weekKeyOfDate('2026-12-13');
const OLDER = weekKeyOfDate('2026-12-06');

// A log with `n` of the week's 21 main-meal slots filled.
function week(start, n) {
  const log = {};
  sundayWeekDates(start).forEach((day, i) => {
    log[day] = { entries: ['breakfast', 'lunch', 'dinner'].slice(0, Math.max(0, n - i * 3)).map(mealSlot => ({ mealSlot })) };
  });
  return log;
}
const run = (over = {}) => weeklyMealsCells({
  rule, habit, habitLog: {}, habitLogAuto: {}, dailyLog: {}, goal: 50,
  todayKey: TODAY, weekKeyOf: weekKeyOfDate, ...over,
}).filter(c => c.write).map(c => [c.key, c.mark]);
const marks = (key, mark) => ({ [key]: { h: mark } });

test('a finished week at half or less is Missed; over half is Done', () => {
  assert.deepEqual(run({ dailyLog: week('2026-12-13', 10) }), [[LAST, 'missed']]); // 48%
  assert.deepEqual(run({ dailyLog: week('2026-12-13', 11) }), [[LAST, 'done']]);   // 52%
  assert.deepEqual(run(), [[LAST, 'missed']]);
});

test('the week still in progress is never judged', () => {
  for (const todayKey of ['2026-12-13', '2026-12-16', '2026-12-19']) {
    assert.ok(!run({ todayKey }).some(([k]) => k === LAST), todayKey);
  }
});

test('works across the year boundary', () => {
  assert.deepEqual(run({ todayKey: '2027-01-03' }), [[weekKeyOfDate('2026-12-27'), 'missed']]);
});

test('your own marks and cleared cells are left alone', () => {
  for (const m of ['done', 'skipped', 'exceeded']) assert.deepEqual(run({ habitLog: marks(LAST, m) }), []);
  assert.deepEqual(run({ habitLogAuto: marks(LAST, 'missed') }), []);
  assert.deepEqual(run({ habitLog: marks(LAST, 'done'), habitLogAuto: marks(LAST, 'missed') }), []);
});

test('an auto ✓ is corrected when the week ended short after all', () => {
  assert.deepEqual(run({ habitLog: marks(LAST, 'done'), habitLogAuto: marks(LAST, 'done') }), [[LAST, 'missed']]);
});

test('meals logged late turn an older auto ✕ into ✓, but old blanks stay blank', () => {
  const dailyLog = { ...week('2026-12-06', 15), ...week('2026-12-13', 15) };
  const log = { ...marks(OLDER, 'missed'), ...marks(LAST, 'done') };
  assert.deepEqual(run({ dailyLog, habitLog: log, habitLogAuto: log }), [[OLDER, 'done']]);
  assert.deepEqual(run({ dailyLog, habitLog: marks(LAST, 'done'), habitLogAuto: marks(LAST, 'done') }), []);
});

test('re-running over its own ✕ writes nothing', () => {
  assert.deepEqual(run({ habitLog: marks(LAST, 'missed'), habitLogAuto: marks(LAST, 'missed') }), []);
});

test('only weekly meals rules, on habits that are live', () => {
  assert.deepEqual(run({ habit: { ...habit, cadence: 'Daily' } }), []);
  assert.deepEqual(run({ rule: { ...rule, trigger: 'weighin_logged' } }), []);
  assert.deepEqual(run({ habit: { ...habit, status: 'On Hold' } }), []);
  assert.deepEqual(run({ habit: { ...habit, status: 'Automatically' } }), [[LAST, 'missed']]);
});

test('the miss mark can be changed or turned off', () => {
  assert.equal(weeklyMealsMissMark({}), 'missed');
  assert.deepEqual(run({ rule: { ...rule, elseMark: 'skipped' } }), [[LAST, 'skipped']]);
  assert.deepEqual(run({ rule: { ...rule, elseMark: '' } }), []);
});

test('never looks at days old enough to have been archived', () => {
  assert.ok(MEALS_LOOKBACK_WEEKS * 7 + 6 < ARCHIVE_AFTER_DAYS);
});
