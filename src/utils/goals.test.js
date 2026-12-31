import test from 'node:test';
import assert from 'node:assert/strict';
import { GOAL_DEFS, goalStatusText, goalTargets, goalValueText, goalWrite, groupGoals, monthWeeks, stepsByDay, summarizeGoals, weekActuals, weekStartOf, } from './goals.js';
import { addDays, buildWorkoutsByDate, isoDate, saunaDatesOf, weekDates } from './weekGoals.js';
import { summarizeGoals as emailGoals, summarizeGoalTrend, summarizeGoalTrendMonths } from '../../lib/weeklySummary.js';
const START = weekStartOf('2026-12-20'); // Sun Dec 20 – Sat Dec 26
const WEEK = weekDates(START);
const AFTER = '2026-12-30';
function data(patch = {}) {
  return {
    dailyLog: {}, workoutsByDate: new Map(), saunaDates: new Set(), weighInDates: new Set(),
    todayKey: AFTER, ...patch,
  };
}
const row = (s, key) => s.rows.find(r => r.def.key === key);
const meal = (mealSlot, nutrition = {}, extra = {}) => ({ mealSlot, nutrition, ...extra });

test('untouched goals fall back to the defaults the Week Plan and email use', () => {
  const t = goalTargets({}, {});
  assert.deepEqual([t.weights, t.cardio, t.yoga, t.rest, t.sauna, t.tracked, t.veg, t.fruit], [3, 1, 1, 2, 3, 50, 5, 2]);
  assert.deepEqual([t.sleep, t.eatingOut], [7, 3]);
});

test('per-meal goals: own goal, else a third of the daily one', () => {
  assert.equal(goalTargets({}, { protein: 144 }).proteinMeal, 48);
  assert.equal(goalTargets({}, { protein: 144, proteinPerMeal: 40 }).proteinMeal, 40);
  assert.equal(goalTargets({}, { fiber: 27 }).fiberMeal, 9);
  assert.equal(goalTargets({ fiberPerMealGoal: 12 }, { fiber: 27 }).fiberMeal, 12);
});

test('what an edit saves is what the next read gives back', () => {
  let fields = {};
  let nutrition = { calories: 2000 };
  for (const def of GOAL_DEFS) {
    const w = goalWrite(def.key, 4, goalTargets(fields, nutrition));
    if (w.store === 'user')
      fields = { ...fields, [w.field]: w.value };
    else
      nutrition = { ...nutrition, [w.field]: w.value };
  }
  const t = goalTargets(fields, nutrition);
  for (const def of GOAL_DEFS)
    assert.equal(t[def.key], 4, def.key);
  // Only the four workout keys go in the shared field.
  assert.deepEqual(Object.keys(fields.workoutWeeklyGoals).sort(), ['cardio', 'rest', 'weights', 'yoga']);
  assert.equal(nutrition.calories, 2000);
});

test('sleep averages the nights with a reading, filling gaps from the ring', () => {
  const d = data({
    dailyLog: { [WEEK[0]]: { sleep: 8 }, [WEEK[1]]: { sleep: 0 }, [WEEK[2]]: { sleep: 6 } },
    wearableSleep: { [WEEK[0]]: 2, [WEEK[1]]: 7.6 },
  });
  assert.equal(weekActuals(WEEK, d).sleep, 7.2);
  assert.equal(weekActuals(WEEK, data()).sleep, null);
});

test('per meal: items in a slot are one meal, snacks and skipped days are out', () => {
  const d = data({ dailyLog: {
      [WEEK[0]]: { entries: [
          meal('lunch', { protein: 30, fiber: 4 }), meal('lunch', { protein: 10, fiber: 2 }),
          meal('dinner', { protein: 50 }), meal('snack', { protein: 99, fiber: 99 }),
        ] },
      [WEEK[1]]: { daySkipped: true, entries: [meal('dinner', { protein: 200, fiber: 50 })] },
    } });
  const a = weekActuals(WEEK, d);
  assert.equal(a.proteinMeal, 45);
  assert.equal(a.fiberMeal, 6); // dinner had no fiber figure: unknown, not zero
});

test('eating out is a limit: met only under it once the week is over', () => {
  const out = (n) => ({ dailyLog: Object.fromEntries(WEEK.map((d, i) => [d, {
        entries: [meal('dinner', {}, { eatingOut: i < n })],
      }])) });
  const t = goalTargets({}, {});
  assert.equal(row(summarizeGoals(START, data(out(2)), t), 'eatingOut').met, true);
  // Under 3 means 3 is already a miss.
  const at = row(summarizeGoals(START, data(out(3)), t), 'eatingOut');
  assert.deepEqual([at.met, at.pct, goalStatusText(at)], [false, 67, '1 too many']);
  const over = row(summarizeGoals(START, data(out(5)), t), 'eatingOut');
  assert.equal(over.met, false);
  assert.equal(goalStatusText(over), '3 too many');
  // Mid-week it can still go wrong, so it isn't counted as met yet.
  const live = row(summarizeGoals(START, data({ ...out(1), todayKey: WEEK[3] }), t), 'eatingOut');
  assert.deepEqual([live.met, live.onTrack], [false, true]);
  // Nothing logged is not a week of cooking at home.
  assert.equal(weekActuals(WEEK, data()).eatingOut, null);
  // A limit of 0 is "never", not "off".
  const none = row(summarizeGoals(START, data(out(0)), goalTargets({ eatingOutWeeklyMax: 0 }, {})), 'eatingOut');
  assert.equal(none.met, true);
  assert.equal(goalValueText(none.def, none.actual, none.target), '0 / 0 meals max');
});

test('the rates skip empty weeks, and a running week does not count yet', () => {
  const yoga = [{ label: 'Yoga', category: 'yoga' }];
  const lift = [{ label: 'Legs', category: 'weights' }];
  const at = (weeksAgo) => isoDate(addDays(START, -7 * weeksAgo));
  const workoutsByDate = new Map([[at(0), lift], [at(1), yoga], [at(2), lift], [at(15), yoga]]);
  const t = goalTargets({}, {});
  const done = row(summarizeGoals(START, data({ workoutsByDate }), t), 'yoga');
  assert.deepEqual(done.weekRate, { met: 1, weeks: 3, pct: 33 });
  assert.deepEqual(done.monthRate, { met: 2, weeks: 4, pct: 50 });
  assert.deepEqual(done.history, [null, null, null, null, null, null, null, null, null, 0, 1, 0]);
  const live = row(summarizeGoals(START, data({ workoutsByDate, todayKey: WEEK[2] }), t), 'yoga');
  assert.deepEqual(live.weekRate, { met: 1, weeks: 2, pct: 50 });
  assert.equal(live.history.length, 12);
  // Saturday itself is still running.
  assert.equal(summarizeGoals(START, data({ todayKey: WEEK[6] }), t).running, true);
});

test('twelve months is about 52 weeks, all starting inside the window', () => {
  const weeks = monthWeeks(START);
  assert.equal(weeks[0][0], WEEK[0]);
  assert.equal(weeks.length, 52);
  assert.equal(weeks[51][0], '2025-12-28');
});

test('least complete first; a goal of 0 is off, not met', () => {
  const s = summarizeGoals(START, data({ saunaDates: new Set(WEEK.slice(0, 3)) }), goalTargets({ workoutWeeklyGoals: { yoga: 0 } }, {}));
  assert.equal(s.rows.some(r => r.def.key === 'yoga'), false);
  assert.deepEqual(s.off.map(d => d.key), ['yoga']);
  assert.equal(s.rows.length, 11);
  assert.ok(s.rows.every((r, i) => i === 0 || s.rows[i - 1].pct <= r.pct));
  assert.equal(row(s, 'sauna').met, true);
});

test('wording follows the email', () => {
  const def = (k) => GOAL_DEFS.find(d => d.key === k);
  assert.equal(goalValueText(def('yoga'), 0, 1), '0 / 1 day');
  assert.equal(goalValueText(def('weights'), 2, 3), '2 / 3 days');
  assert.equal(goalValueText(def('tracked'), 57, 50), '57% / 50%');
  assert.equal(goalValueText(def('veg'), 2.5, 5), '2.5 / 5 servings/day');
  assert.equal(goalValueText(def('sleep'), null, 7), '— / 7 h/night');
  assert.equal(goalValueText(def('eatingOut'), 2, 3), '2 / under 3 meals');
});

test('a finished week reads the same here as in the weekly email', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dailyLog = {};
  const workouts = [];
  for (let i = 0; i < 400; i++) {
    const d = isoDate(addDays(START, 6 - i));
    if (i > 40 && i < 60) continue; // a gap: weeks both should leave out
    dailyLog[d] = { entries: ['breakfast', 'lunch', 'dinner'].filter(() => rnd() < 0.5)
      .map(s => meal(s, { vegServings: rnd() * 6, fruitServings: rnd() * 3 })) };
    if (rnd() < 0.6) workouts.push({ date: d, workoutType: ['Legs', 'Running', 'Yoga', 'PT'][Math.floor(rnd() * 4)], sauna: rnd() < 0.6 });
  }
  const config = { workoutWeeklyGoals: { weights: 2 }, nutritionGoals: { vegServings: 4 } };
  const week = { start: WEEK[0], end: WEEK[6], days: WEEK };
  const email = { dailyLog, workouts };
  const now = emailGoals(email, week, config).rows;
  const recent = summarizeGoalTrend(email, week, config).byLabel;
  const months = summarizeGoalTrendMonths(email, week, config).byLabel;
  const page = summarizeGoals(START, data({
    dailyLog, workoutsByDate: buildWorkoutsByDate(workouts, {}), saunaDates: saunaDatesOf(workouts),
  }), goalTargets(config, config.nutritionGoals));
  assert.equal(now.length, 8);
  for (const e of now) {
    const r = page.rows.find(x => x.def.label === e.label);
    assert.deepEqual([r.actual, r.target, r.met], [e.actual, e.target, e.met], e.label);
    const { met, weeks, actuals } = recent.get(e.label);
    assert.deepEqual([r.weekRate.met, r.weekRate.weeks], [met, weeks], e.label);
    assert.deepEqual(r.history, [...actuals].reverse(), e.label);
    const m = months.get(e.label);
    assert.deepEqual([r.monthRate.met, r.monthRate.weeks], [m.met, m.weeks], e.label);
  }
});

test('groups go by the past twelve months, not the past weeks, and a few weeks is too new to tell', () => {
  const r = (key, met, weeks) => ({ def: { key }, weekRate: { met: 0, weeks: 12, pct: 0 }, monthRate: weeks ? { met, weeks, pct: Math.round((met / weeks) * 100) } : null });
  const groups = groupGoals([r('a', 4, 10), r('b', 8, 10), r('c', 5, 10), r('d', 0, 2), r('e', 10, 10), r('f', 0, 0), r('g', 7, 10)]);
  assert.deepEqual(groups.map(g => [g.key, g.rows.map(x => x.def.key).join('')]),
    [['weak', 'a'], ['stable', 'cg'], ['strong', 'be'], ['new', 'df']]);
  assert.deepEqual(groupGoals([r('a', 1, 10)]).map(g => g.key), ['weak']);
});

test('steps: the phone’s count, the ring’s where it has none, and not a day still running', () => {
  const steps = stepsByDay(
    { [WEEK[0]]: { steps: 12000 }, [WEEK[1]]: { steps: 0 }, [AFTER]: { steps: 900 } },
    { [WEEK[0]]: { steps: 5 }, [WEEK[1]]: { steps: 9001 }, '2026-12-29': { steps: 11000 } },
  );
  const d = data({ steps });
  assert.equal(weekActuals(WEEK, d).steps, 10501);
  assert.equal(weekActuals(weekDates(weekStartOf(AFTER)), d).steps, 11000);
  assert.equal(weekActuals([AFTER], d).steps, 900);
  const r = row(summarizeGoals(START, d, goalTargets({}, {})), 'steps');
  assert.equal(goalValueText(r.def, r.actual, r.target), '10,501 / 10,000');
  // No steps from anywhere: no row.
  assert.equal(stepsByDay({ [WEEK[0]]: { steps: 0 } }, {}), undefined);
  assert.equal(row(summarizeGoals(START, data(), goalTargets({}, {})), 'steps'), undefined);
});
