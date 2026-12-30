import test from 'node:test';
import assert from 'node:assert/strict';
import { GOAL_DEFS, goalTargets, summarizeGoals, weekStartOf } from './goals.js';
import { goalDays, goalPeriods, recentDays } from './goalPeriods.js';
import { addDays, isoDate, parseDate } from './weekGoals.js';

const START = weekStartOf('2026-12-30'); // Sun Dec 27, running into January
const def = key => GOAL_DEFS.find(d => d.key === key);
const data = (patch = {}) => ({
  dailyLog: {}, workoutsByDate: new Map(), saunaDates: new Set(), weighInDates: new Set(),
  todayKey: '2026-12-30', ...patch,
});
const lift = [{ label: 'Push', category: 'weights' }];
/** Something logged every day from `from` to `to`. */
function log(from, to, day = () => ({})) {
  const out = {};
  for (let d = parseDate(from); isoDate(d) <= to; d = addDays(d, 1)) {
    const k = isoDate(d);
    out[k] = { entries: [{ mealSlot: 'lunch', nutrition: { protein: 40 } }], ...day(k) };
  }
  return out;
}

test('weeks read the same as the table, for every goal', () => {
  const d = data({
    dailyLog: log('2026-11-10', '2026-12-30', k => ({ sleep: 6 + (Number(k.slice(-2)) % 4) })),
    workoutsByDate: new Map([['2026-12-01', lift], ['2026-12-28', lift]]),
  });
  for (const row of summarizeGoals(START, d, goalTargets({}, {})).rows) {
    assert.deepEqual(goalPeriods(row.def, 'week', START, d).map(p => p.value), row.history, row.def.key);
  }
});

test('months end with the current one and average their own nights', () => {
  const d = data({ dailyLog: log('2026-11-01', '2026-12-30', k => ({ sleep: k < '2026-12' ? 6 : 8 })) });
  const months = goalPeriods(def('sleep'), 'month', START, d);
  assert.equal(months.length, 12);
  assert.deepEqual([months[0].key, months[11].key], ['2026-01-01', '2026-12-01']);
  assert.deepEqual(months.slice(-3).map(m => m.value), [null, 6, 8]);
  assert.equal(months[11].dates.length, 31);
});

test('a month of a days-a-week goal is a weekly average', () => {
  // November 2026 is 30 days; 9 lifting days is 2.1 a week.
  const lifts = Array.from({ length: 9 }, (_, i) => [`2026-11-${String(i * 3 + 1).padStart(2, '0')}`, lift]);
  const d = data({ dailyLog: log('2026-11-01', '2026-11-30'), workoutsByDate: new Map(lifts) });
  assert.equal(goalPeriods(def('weights'), 'month', START, d)[10].value, 2.1);
});

test('one workout on the 1st is not seven a week', () => {
  const d = data({ todayKey: '2026-12-01', workoutsByDate: new Map([['2026-12-01', lift]]) });
  assert.equal(goalPeriods(def('weights'), 'month', weekStartOf('2026-12-01'), d)[11].value, 1);
});

test('weeks with nothing logged do not turn into rest days', () => {
  const d = data({ dailyLog: log('2026-11-01', '2026-11-07') });
  assert.equal(goalPeriods(def('rest'), 'month', START, d)[10].value, 7);
  assert.equal(goalDays(def('rest'), ['2026-11-07', '2026-11-08'], 2, d)[1].value, null);
});

test('days: value, whether it reached the goal, and what is still to come', () => {
  const d = data({
    dailyLog: { '2026-12-28': { sleep: 8 }, '2026-12-29': { sleep: 6 } },
    workoutsByDate: new Map([['2026-12-28', lift]]),
  });
  const dates = ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-31'];
  const sleep = goalDays(def('sleep'), dates, 7, d);
  assert.deepEqual(sleep.map(x => x.value), [null, 8, 6, null]);
  assert.deepEqual(sleep.map(x => x.good), [null, true, false, null]);
  assert.deepEqual(sleep.map(x => x.future), [false, false, false, true]);
  assert.deepEqual(goalDays(def('weights'), dates, 3, d).map(x => x.good), [false, true, false, null]);
});

test('the daily view gives every goal its four weeks of days', () => {
  const d = data({ dailyLog: log('2026-11-10', '2026-12-30', () => ({ sleep: 8, entries: [{ mealSlot: 'lunch', nutrition: { protein: 40, fiber: 9 } }] })) });
  const targets = goalTargets({}, {});
  for (const g of GOAL_DEFS.filter(x => !x.needs)) {
    const days = goalDays(g, recentDays(START), targets[g.key], d);
    assert.deepEqual([days.length, days[0].date, days[27].date], [28, '2026-12-06', '2027-01-02'], g.key);
    assert.deepEqual(days.map(x => x.value != null), days.map(x => !x.future), g.key);
  }
});
