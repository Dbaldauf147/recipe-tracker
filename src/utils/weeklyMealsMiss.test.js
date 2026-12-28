import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weeklyMealsCells, weeklyMealsMissMark, mealsPlannedGoal, plannedWindow, plannedWeekView } from './weeklyMealsMiss.js';
import { diffCells, applyCells } from './habitLogKeys.js';
import { weekKeyOfDate } from '../../api/_data/habitPeriods.js';

// Due Sunday Dec 20 2026, so it plans Mon Dec 21 – Sun Dec 27.
const habit = { id: 'h', name: 'Week Plan Page', cadence: 'Weekly', status: 'Some Days', weekDays: ['Sunday'] };
const saturday = { ...habit, weekDays: ['Saturday'] };
const rule = { source: 'prepday', trigger: 'meals_tracked_goal', habitId: 'h', mark: 'done', threshold: '' };
const DUE = '2026-12-20';
const THIS = weekKeyOfDate(DUE);
const LAST = weekKeyOfDate('2026-12-13');

const addDays = (k, n) => new Date(Date.parse(k) + n * 86400000).toISOString().slice(0, 10);
// `n` main meals planned, three a day, from `start` on.
function plan(start, n) {
  const log = {};
  for (let i = 0; i * 3 < n; i++) {
    log[addDays(start, i)] = { entries: ['breakfast', 'lunch', 'dinner'].slice(0, n - i * 3).map(mealSlot => ({ mealSlot })) };
  }
  return log;
}
const marks = (key, mark) => ({ [key]: { h: mark } });
const both = (...m) => { const log = Object.assign({}, ...m); return { habitLog: log, habitLogAuto: log }; };
const settled = marks(LAST, 'done'); // last week needs nothing
const run = (over = {}) => weeklyMealsCells({
  rule, habit, ...both(settled), dailyLog: {}, todayKey: DUE, weekKeyOf: weekKeyOfDate, ...over,
}).filter(c => c.write).map(c => [c.key, c.mark]);

test('looks at the seven days after the due day', () => {
  const ends = (weekDays) => { const w = plannedWindow({ ...habit, weekDays }, DUE); return [w.length, w[0], w[6]]; };
  assert.deepEqual(ends(['Sunday']), [7, '2026-12-21', '2026-12-27']);
  assert.deepEqual(ends(['Thursday']), [7, '2026-12-25', '2026-12-31']);
  assert.deepEqual(ends(['Saturday']), [7, '2026-12-27', '2027-01-02']);
  assert.deepEqual(ends(undefined), [7, '2026-12-27', '2027-01-02']); // no due day → Saturday
});

test('done at half of that week or more, blank below it', () => {
  assert.deepEqual(run({ dailyLog: plan('2026-12-21', 11) }), [[THIS, 'done']]); // 52%
  assert.deepEqual(run({ dailyLog: plan('2026-12-21', 10) }), []);               // 48%
  assert.deepEqual(run(), []);
});

test("this week's own meals don't count", () => {
  assert.deepEqual(run({ habit: saturday, todayKey: '2026-12-26', dailyLog: plan('2026-12-20', 21) }), []);
  assert.deepEqual(run({ habit: saturday, todayKey: '2026-12-26', dailyLog: plan('2026-12-27', 12) }), [[THIS, 'done']]);
});

test('planning it late counts, but logging your way through the week does not', () => {
  assert.deepEqual(run({ todayKey: '2026-12-22', dailyLog: plan('2026-12-21', 21) }), [[THIS, 'done']]);
  assert.deepEqual(run({ todayKey: '2026-12-25', dailyLog: plan('2026-12-21', 15) }), []);
});

test('a tick earned stays as the week is lived', () => {
  const log = both(settled, marks(THIS, 'done'));
  for (const todayKey of ['2026-12-22', '2026-12-26', '2026-12-28']) {
    assert.ok(!run({ ...log, todayKey, dailyLog: plan('2026-12-21', 12) }).some(([k]) => k === THIS), todayKey);
  }
});

test('our own tick is taken back while the week ahead is still ahead and unplanned', () => {
  const log = both(settled, marks(THIS, 'done'));
  assert.deepEqual(run(log), [[THIS, '']]);
  // …and the cleared cell can be ticked again, rather than reading as your erase.
  const next = { [THIS]: {} };
  const saved = applyCells(marks(THIS, 'done'), diffCells(next, marks(THIS, 'done')));
  assert.equal(saved[THIS]?.h, undefined);
  assert.deepEqual(run({ habitLog: { ...settled, ...saved }, habitLogAuto: { ...settled, ...saved }, dailyLog: plan('2026-12-21', 11) }), [[THIS, 'done']]);
});

test('a finished week that was never planned is Missed; a late plan still earns it', () => {
  assert.deepEqual(run(both()), [[LAST, 'missed']]);
  assert.deepEqual(run({ ...both(marks(LAST, 'missed')) }), []);
  // Due Saturday the 19th, planned on Sunday the 20th.
  assert.deepEqual(run({ habit: saturday, ...both(marks(LAST, 'missed')), dailyLog: plan(DUE, 11) }), [[LAST, 'done']]);
  assert.deepEqual(run({ ...both(), habit: { ...habit, weekEvery: 2, weekAnchor: THIS } }), []); // off week
});

test('your own marks and cleared cells are left alone', () => {
  const dailyLog = plan('2026-12-21', 21);
  for (const m of ['missed', 'skipped', 'exceeded']) assert.deepEqual(run({ habitLog: { ...settled, ...marks(THIS, m) }, dailyLog }), []);
  assert.deepEqual(run({ habitLogAuto: { ...settled, ...marks(THIS, 'done') }, dailyLog }), []);
  assert.deepEqual(run({ habitLog: { ...settled, ...marks(THIS, 'done') } }), []); // your ✓, nothing planned
});

test('only weekly meals rules, on habits that are live', () => {
  const none = both();
  assert.deepEqual(run({ ...none, habit: { ...habit, cadence: 'Daily' } }), []);
  assert.deepEqual(run({ ...none, rule: { ...rule, trigger: 'weighin_logged' } }), []);
  assert.deepEqual(run({ ...none, habit: { ...habit, status: 'On Hold' } }), []);
  assert.deepEqual(run({ ...none, habit: { ...habit, status: 'Automatically' } }), [[LAST, 'missed']]);
});

test('the percentage and the miss mark can be changed', () => {
  assert.deepEqual([mealsPlannedGoal({}), mealsPlannedGoal({ threshold: '80' }), mealsPlannedGoal({ threshold: '150' })], [50, 80, 100]);
  assert.deepEqual(run({ rule: { ...rule, threshold: '80' }, dailyLog: plan('2026-12-21', 15) }), []);
  assert.equal(weeklyMealsMissMark({}), 'missed');
  assert.deepEqual(run({ ...both(), rule: { ...rule, elseMark: 'skipped' } }), [[LAST, 'skipped']]);
  assert.deepEqual(run({ ...both(), rule: { ...rule, elseMark: '' } }), []);
});

test('the popup view: which days count, their meals, and what is still needed', () => {
  const view = (over = {}) => plannedWeekView({ rule, habit, dailyLog: {}, todayKey: DUE, weekKeyOf: weekKeyOfDate, ...over });
  const v = view({ dailyLog: { ...plan('2026-12-21', 5), '2026-12-23': { daySkipped: true }, '2026-12-24': { eatingOutMeals: ['dinner'], skippedMeals: ['lunch'] } } });
  assert.equal(v.cells.length, 14);
  assert.deepEqual(v.cells.filter(c => c.inWindow).map(c => c.date), v.days);
  assert.deepEqual(v.cells.filter(c => c.isDue).map(c => c.date), [DUE]);
  assert.deepEqual(v.cells.slice(1, 5).map(c => c.meals.length), [3, 2, 3, 2]);
  assert.deepEqual([v.filled, v.total, v.pct, v.needed, v.possible], [10, 21, 48, 1, true]);
  // Meals on days gone by are shown, but don't earn it.
  const late = view({ todayKey: '2026-12-25', dailyLog: plan('2026-12-21', 15) });
  assert.deepEqual([late.pct, late.countedPct, late.possible], [71, 14, false]);
  // Stepping back skips the off weeks of an every-other-week habit.
  assert.equal(view({ back: 1 }).days[0], '2026-12-14');
  assert.equal(view({ back: 1, habit: { ...habit, weekEvery: 2, weekAnchor: weekKeyOfDate(DUE) } }).days[0], '2026-12-07');
  // `needed` is exactly what the engine wants.
  for (const n of [0, 5, 10]) {
    const { needed } = view({ dailyLog: plan('2026-12-21', n) });
    assert.deepEqual(run({ dailyLog: plan('2026-12-21', n + needed) }), [[THIS, 'done']]);
    assert.deepEqual(run({ dailyLog: plan('2026-12-21', n + needed - 1) }), []);
  }
});
