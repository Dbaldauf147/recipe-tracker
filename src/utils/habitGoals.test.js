import test from 'node:test';
import assert from 'node:assert/strict';
import { habitDays, habitGoal, withMark } from './habitGoals.js';
import { STARTER_GOALS, lifeGoalList, lifeGoals, withLog } from './lifeGoals.js';
import { goalResultText, goalStatusText, summarizeGoals, weekStartOf } from './goals.js';
import { goalDays, goalPeriods } from './goalPeriods.js';
import { periodKey } from './habitOutstanding.js';
import { addDays, isoDate, parseDate } from './weekGoals.js';

const TODAY = '2026-12-30'; // a Wednesday
const reach = { id: 'r1', name: 'Daily Reach Out', cadence: 'Daily' };
const plans = { id: 'p1', name: 'Make next week plans w/Sam', cadence: 'Weekly', weekDays: ['friday'] };
const habits = [reach, plans, { id: 'x', name: 'Floss', cadence: 'Daily' }];
const week = day => periodKey('Weekly', parseDate(day));
function summary(habitLog, { saved = {}, list = habits, day = TODAY } = {}) {
  const { defs, data, targets } = lifeGoals(saved, 'relationships', TODAY, { habits: list, habitLog });
  const s = summarizeGoals(weekStartOf(day), data, targets, defs);
  return { data, targets, row: k => s.rows.find(r => r.def.key === k) };
}

test('the two habits are pulled in, the first in place of the starter like it', () => {
  const ids = lifeGoalList({}, 'relationships', habits).map(g => g.id);
  assert.deepEqual(ids, ['date-night', 'phone-free', 'see-friends', 'call-family', 'habit-r1', 'habit-p1']);
  assert.deepEqual(lifeGoalList({}, 'finance', habits), STARTER_GOALS.finance);
  assert.deepEqual(lifeGoalList({}, 'relationships', []), STARTER_GOALS.relationships);
  // Entries already made by hand are not thrown away.
  assert.ok(lifeGoalList(withLog({}, 'reach-out', TODAY, 1), 'relationships', habits).some(g => g.id === 'reach-out'));
});

test('one you removed does not come back', () => {
  const saved = { goals: { relationships: [habitGoal(plans)] }, habitsPulled: { relationships: true } };
  assert.deepEqual(lifeGoalList(saved, 'relationships', habits).map(g => g.habitId), ['p1']);
});

test('a daily habit counts its done days, from its first mark', () => {
  const habitLog = {};
  for (let i = 1; i <= 16; i++) habitLog[isoDate(addDays(parseDate(TODAY), -i))] = { r1: i === 5 ? 'missed' : i === 6 ? 'exceeded' : 'done' };
  const s = summary(habitLog); // Dec 14 to Dec 29
  const r = s.row('habit-r1');
  assert.deepEqual([r.actual, r.target], [3, 7]);
  // Dec 13–19 has six days, Dec 20–26 has six done and a miss.
  assert.deepEqual([r.monthRate.met, r.monthRate.weeks], [0, 2]);
  assert.equal(s.row('date-night').actual, null, 'the habit does not start the other goals');
});

test('a weekly habit is once a week, on its due day, or today if that is ahead', () => {
  const habitLog = { [week('2026-12-14')]: { p1: 'done' }, [week('2026-12-21')]: { p1: 'missed' }, [week(TODAY)]: { p1: 'done' } };
  assert.deepEqual(Object.keys(habitDays(plans, habitLog, TODAY).days).sort(), ['2026-12-18', TODAY]);
  const s = summary(habitLog);
  const r = s.row('habit-p1');
  assert.deepEqual([r.actual, r.target, r.met], [1, 1, true]);
  assert.deepEqual([r.monthRate.met, r.monthRate.weeks], [1, 2]);
  assert.deepEqual(goalPeriods(r.def, 'week', weekStartOf(TODAY), s.data).slice(-4).map(p => p.value), [null, 1, 0, 1]);
  assert.deepEqual(goalDays(r.def, ['2026-12-17', '2026-12-18'], 1, s.data).map(d => d.good), [false, true]);
});

test('a skipped week is left out, and so is an off week', () => {
  const skipped = summary({ [week('2026-12-07')]: { p1: 'done' }, [week('2026-12-14')]: { p1: 'skipped' } });
  // Dec 6 met, Dec 13 skipped, Dec 20 never marked.
  assert.deepEqual([skipped.row('habit-p1').monthRate.met, skipped.row('habit-p1').monthRate.weeks], [1, 2]);
  const biweekly = { ...plans, weekEvery: 2, weekAnchor: week('2026-12-07') };
  const off = summary({ [week('2026-12-07')]: { p1: 'done' }, [week('2026-12-21')]: { p1: 'done' } }, { list: [biweekly] });
  assert.deepEqual([off.row('habit-p1').monthRate.met, off.row('habit-p1').monthRate.weeks], [2, 2]);
});

test('a deleted habit has nothing to judge', () => {
  const saved = { goals: { relationships: [habitGoal(reach)] }, habitsPulled: { relationships: true } };
  assert.equal(summary({}, { saved, list: [] }).row('habit-r1').actual, null);
});

test('marking a habit from the Goals page changes only that cell', () => {
  const log = { [TODAY]: { r1: 'missed', other: 'done' }, '2026-12-01': { r1: 'done' } };
  const done = withMark(log, { key: TODAY, habitId: 'r1', mark: 'done' });
  assert.deepEqual(done, { [TODAY]: { r1: 'done', other: 'done' }, '2026-12-01': { r1: 'done' } });
  assert.deepEqual(withMark(done, { key: TODAY, habitId: 'r1', mark: null })[TODAY], { other: 'done' });
  assert.equal(log[TODAY].r1, 'missed');
  assert.deepEqual(withMark({}, { key: TODAY, habitId: 'r1', mark: 'done' }), { [TODAY]: { r1: 'done' } });
});

test('a daily goal is judged a day at a time', () => {
  const day = i => isoDate(addDays(parseDate(TODAY), -i));
  const saved = { goals: { relationships: [{ ...habitGoal(habits.find(h => h.id === 'r1')), daily: true }] }, habitsPulled: { relationships: true } };
  const habitLog = {};
  for (let i = 1; i <= 30; i++) if (i !== 9) habitLog[day(i)] = { r1: i === 5 ? 'missed' : i === 6 ? 'skipped' : 'done' };
  const rowOf = (log, start = TODAY) => {
    const { defs, data, targets } = lifeGoals(saved, 'relationships', TODAY, { habits, habitLog: log });
    return { ...summarizeGoals(weekStartOf(start), data, targets, defs).rows[0], data };
  };

  // 30 days: one missed, one left blank, one skipped and so not counted.
  const before = rowOf(habitLog);
  assert.deepEqual([before.monthRate.met, before.monthRate.weeks], [27, 29]);
  assert.equal(before.met, false);
  assert.equal(goalStatusText(before), 'not done yet today');
  // Dec 27 to 29 were done, and today isn't a miss while it's still open.
  assert.deepEqual(before.daily, { done: 3, due: 3, pending: true, today: false });
  assert.equal(before.actual, 100);

  const after = rowOf({ ...habitLog, [TODAY]: { r1: 'done' } });
  assert.equal(after.met, true);
  assert.equal(goalStatusText(after), '✓ done today');
  assert.deepEqual([after.monthRate.met, after.monthRate.weeks], [28, 30]);
  assert.equal(goalResultText(after).split(' / ')[0], String(before.daily.done + 1));

  const days = goalDays(after.def, [day(9), day(6), day(1), TODAY], 100, after.data);
  assert.deepEqual(days.map(d => d.good), [false, null, true, true]);
  assert.equal(rowOf(habitLog, day(28)).met, true);
});

test('a new daily goal has nothing to judge before it began', () => {
  const saved = { goals: { finance: [{ id: 'g1', name: 'Budget', type: 'days', target: 7, daily: true, since: TODAY }] } };
  const { defs, data, targets } = lifeGoals(saved, 'finance', TODAY);
  const s = summarizeGoals(weekStartOf(TODAY), data, targets, defs);
  assert.equal(s.rows[0].monthRate, null);
  assert.equal(goalResultText(s.rows[0]), '0 / 1 day');
  assert.equal(s.met, 0);
});

test('a meditation habit shows up in Personal Development', () => {
  const list = [{ id: 'm1', name: 'Meditation', cadence: 'Daily' }, ...habits];
  assert.equal(lifeGoalList({}, 'personal', list).find(g => g.habitId)?.id, 'habit-m1');
  assert.equal(lifeGoalList({}, 'relationships', list).some(g => g.habitId === 'm1'), false);
});

const checkIn = { id: 'c1', name: 'Relationship check in', cadence: 'Monthly' };
const monthly = (habitLog, opts) => summary(habitLog, { list: [checkIn], ...opts });

test('a monthly habit is judged by month', () => {
  // Marked in October to December; September was left blank before it began.
  const s = monthly({ '2026-10': { c1: 'done' }, '2026-11': { c1: 'done' }, '2026-12': { c1: 'done' } });
  const r = s.row('habit-c1');
  assert.deepEqual([r.met, goalResultText(r), goalStatusText(r)], [true, '1 / 1 in December', '✓ met']);
  assert.deepEqual([r.monthRate.met, r.monthRate.weeks, r.weekRate.weeks], [3, 3, 3]);
  assert.deepEqual(r.history.slice(-4), [null, 1, 1, 1]);
  assert.deepEqual(goalPeriods(r.def, 'month', weekStartOf(TODAY), s.data).slice(-4).map(p => p.value), [null, 1, 1, 1]);
  // It sits on the 1st, and the other weeks and days aren't misses.
  assert.deepEqual(goalPeriods(r.def, 'week', weekStartOf(TODAY), s.data).slice(-5).map(p => p.value), [1, null, null, null, null]);
  assert.deepEqual(goalDays(r.def, ['2026-12-01', '2026-12-02'], 1, s.data).map(d => d.good), [true, null]);
});

test('this month is not a miss until it is over', () => {
  const s = monthly({ '2026-09': { c1: 'done' }, '2026-11': { c1: 'done' } });
  const r = s.row('habit-c1');
  assert.deepEqual([r.met, goalResultText(r), goalStatusText(r)], [false, '0 / 1 in December', 'not done yet']);
  assert.deepEqual([r.monthRate.met, r.monthRate.weeks], [2, 3]); // October was left blank
  assert.deepEqual(monthly({ '2026-09': { c1: 'done' }, '2026-11': { c1: 'done' } }, { day: '2026-11-10' }).row('habit-c1').met, true);
});

test('skipped months and off months are left out', () => {
  const list = [{ ...checkIn, monthEvery: 2, monthAnchor: '2026-09' }];
  const r = monthly({ '2026-07': { c1: 'done' }, '2026-09': { c1: 'skipped' }, '2026-11': { c1: 'done' } }, { list }).row('habit-c1');
  assert.deepEqual([r.monthRate.met, r.monthRate.weeks, goalStatusText(r)], [2, 2, 'not due']);
});

test('a habit that joins a tab later leaves out what you removed before', () => {
  const saved = { goals: { relationships: [habitGoal(plans)] }, habitsPulled: { relationships: true } };
  assert.deepEqual(lifeGoalList(saved, 'relationships', [...habits, checkIn]).map(g => g.habitId), ['p1', 'c1']);
  assert.deepEqual(lifeGoalList({ ...saved, habitsPulled: { relationships: 2 } }, 'relationships', [...habits, checkIn]).map(g => g.habitId), ['p1']);
});
