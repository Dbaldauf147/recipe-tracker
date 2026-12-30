import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  summarizeHabitStatus,
  lastCompleteWeek, previousWeek, summarizeWeek, isEmptyWeek, renderWeeklySummary, TREND_WEEKS,
  TREND_MONTHS, trendMonthWeeks, shiftMonthsKey, claudeAsksForWeek,
} from '../../lib/weeklySummary.js';
import { DEFAULT_SAUNA_GOAL } from './saunaPlan.js';

// The weekly progress email (api/send-weekly-summary.js). Lives in lib/ with
// the other email renderers; tested from here because `npm test` only globs
// src/**/*.test.js.
//
// The window math is the part worth pinning down: pick the wrong week and every
// number in the email is right for the wrong seven days, with nothing to hint
// at it. The rest of these cover the tallies that mirror the app's own pages.

test('lastCompleteWeek is the finished Sun–Sat week, on every weekday', () => {
  // 2026-08-02 is a Sunday; the week that just ended is Jul 26 – Aug 1.
  for (const day of ['2026-08-02', '2026-08-03', '2026-08-05', '2026-08-08']) {
    const w = lastCompleteWeek(day);
    assert.equal(w.start, '2026-07-26', day);
    assert.equal(w.end, '2026-08-01', day);
    assert.equal(w.days.length, 7);
  }
  // The next Sunday rolls forward a whole week — never a partial one.
  assert.equal(lastCompleteWeek('2026-08-09').start, '2026-08-02');
  // Saturday still reports the week BEFORE the one it sits in: today isn't over.
  assert.equal(lastCompleteWeek('2026-08-08').end, '2026-08-01');
});

test('previousWeek is the seven days before the window', () => {
  const w = lastCompleteWeek('2026-08-02');
  const p = previousWeek(w);
  assert.equal(p.start, '2026-07-19');
  assert.equal(p.end, '2026-07-25');
});

test('the window crosses a month and a year boundary cleanly', () => {
  const w = lastCompleteWeek('2026-01-03'); // Saturday
  assert.equal(w.start, '2025-12-21');
  assert.equal(w.end, '2025-12-27');
  assert.equal(w.label, 'Dec 21 – Dec 27, 2025');
});

const WEEK = lastCompleteWeek('2026-08-02'); // Jul 26 – Aug 1

function emptyData(over = {}) {
  return { dailyLog: {}, weightLog: [], workouts: [], habits: [], habitLog: {}, ...over };
}

test('meals-tracked % counts skipped and eating-out slots, like the Week Plan tile', () => {
  const dailyLog = {
    [WEEK.days[0]]: { entries: [{ mealSlot: 'breakfast' }, { mealSlot: 'dinner' }] },
    [WEEK.days[1]]: { skippedMeals: ['breakfast'], eatingOutMeals: ['dinner'], entries: [{ mealSlot: 'lunch' }] },
    [WEEK.days[2]]: { daySkipped: true, entries: [] },
  };
  const s = summarizeWeek(emptyData({ dailyLog }), WEEK);
  // 2 + 3 (all three accounted) + 3 (skipped day) = 8 of 21 slots.
  assert.equal(s.meals.trackedSlots, 8);
  assert.equal(s.meals.pct, Math.round((8 / 21) * 100));
  assert.equal(s.meals.ateOut, 1);
  assert.equal(s.meals.daysWithMeals, 2);
});

test('macro averages are per day WITH nutrition, not per calendar day', () => {
  const dailyLog = {
    [WEEK.days[0]]: { entries: [{ mealSlot: 'lunch', nutrition: { calories: 800, protein: 50 } }] },
    [WEEK.days[1]]: { entries: [{ mealSlot: 'lunch', nutrition: { calories: 1200, protein: 90 } }] },
    [WEEK.days[2]]: { entries: [{ mealSlot: 'lunch' }] }, // logged, but no nutrition data
  };
  const s = summarizeWeek(emptyData({ dailyLog }), WEEK);
  assert.equal(s.meals.macroDays, 2);
  assert.equal(s.meals.avg.calories, 1000);
  assert.equal(s.meals.avg.protein, 70);
});

test('weight reports first/last inside the window only', () => {
  const weightLog = [
    { date: '2026-07-20', weight: 190 },  // prior week — must not leak in
    { date: WEEK.days[1], weight: 186 },
    { date: WEEK.days[5], weight: 184 },
    { date: '2026-08-04', weight: 180 },  // after the window
  ];
  const s = summarizeWeek(emptyData({ weightLog }), WEEK);
  assert.equal(s.weight.count, 2);
  assert.equal(s.weight.first, 186);
  assert.equal(s.weight.last, 184);
  assert.equal(s.weight.change, -2);
});

test('weight history is eight weeks, oldest first, using each week\'s last weigh-in', () => {
  const prior = previousWeek(WEEK);
  const weightLog = [
    { date: WEEK.days[1], weight: 179 },
    { date: WEEK.days[5], weight: 178.4 },   // last of the week wins
    { date: prior.days[2], weight: 176.4 },
    { date: previousWeek(previousWeek(prior)).days[0], weight: 181 }, // 4th week back
    { date: '2026-08-04', weight: 170 },     // after the window
  ];
  const s = summarizeWeek(emptyData({ weightLog }), WEEK);
  const h = s.weight.history;
  assert.equal(h.length, 8);
  assert.equal(h[7].start, WEEK.start);
  assert.equal(h[7].label, 'Jul 26');
  assert.deepEqual(h.map(w => w.weight), [null, null, null, null, 181, null, 176.4, 178.4]);
});

test('the email draws the weight chart with the goal line, and skips it with no weigh-ins', () => {
  const weightLog = [
    { date: previousWeek(WEEK).days[3], weight: 176.4 },
    { date: WEEK.days[4], weight: 178.4 },
  ];
  const stats = summarizeWeek(emptyData({ weightLog }), WEEK);
  const prior = summarizeWeek(emptyData({ weightLog }), previousWeek(WEEK));
  const email = renderWeeklySummary({ stats, priorStats: prior, bodyStats: { goalWeight: 175 } });
  assert.match(email.html, /Weight · last 8 weeks · lbs/);
  assert.match(email.html, /dashed line is your 175\.0 lbs goal/);
  assert.match(email.html, /border-top:1px dashed #9ca3af/);
  assert.match(email.html, />178\.4</);
  assert.match(email.html, /Vs prior week/);                 // the table stays
  assert.match(email.text, /Last weigh-in each week, last 8 weeks/);

  const none = renderWeeklySummary({
    stats: summarizeWeek(emptyData(), WEEK),
    priorStats: summarizeWeek(emptyData(), previousWeek(WEEK)),
    bodyStats: { goalWeight: 175 },
  });
  assert.doesNotMatch(none.html, /Weight · last/);
  assert.doesNotMatch(none.text, /Last weigh-in each week/);
});

test('workout volume honours per-set weights and per-arm loads', () => {
  const workouts = [
    {
      id: 'a', date: WEEK.days[1], entries: [
        { exercise: 'Row', sets: ['10', '10'], weight: '50', perArm: true },             // 100 × 20 reps
        { exercise: 'Curl', sets: ['8', '6'], useSetWeights: true, setWeights: ['30', '35'] }, // 240 + 210
        { exercise: 'Plank', sets: ['60s'] },                                             // time, no volume
      ],
    },
    { id: 'b', date: '2026-08-04', entries: [{ exercise: 'Row', sets: ['10'], weight: '50' }] }, // outside
  ];
  const s = summarizeWeek(emptyData({ workouts }), WEEK);
  assert.equal(s.workouts.sessions, 1);
  assert.equal(s.workouts.sets, 5);
  assert.equal(s.workouts.volume, 2000 + 450);
  assert.equal(s.workouts.minutes, 1);
  assert.equal(s.workouts.top[0].name, 'Row');
});

test('habit tallies respect trackDays, parked statuses and the weekly bucket', () => {
  const habits = [
    { id: 'daily', name: 'Read', cadence: 'Daily' },
    { id: 'weekdays', name: 'Floss', cadence: 'Daily', trackDays: [1, 2, 3, 4, 5] },
    { id: 'weekly', name: 'Meal prep', cadence: 'Weekly' },
    { id: 'parked', name: 'Old thing', cadence: 'Daily', status: 'On Hold' },
    { id: 'monthly', name: 'Budget', cadence: 'Monthly' },
  ];
  const habitLog = {};
  WEEK.days.forEach((d, i) => { habitLog[d] = { daily: i < 6 ? 'done' : 'missed' }; });
  habitLog[WEEK.days[1]].weekdays = 'skipped';
  habitLog['2026-W31'] = { weekly: 'exceeded' }; // Sunday-anchored key for Jul 26

  const s = summarizeWeek(emptyData({ habits, habitLog }), WEEK);
  // 7 daily + 5 weekday + 1 weekly. Parked and monthly are not scored.
  assert.equal(s.habits.due, 13);
  assert.equal(s.habits.trackedHabits, 3);
  assert.equal(s.habits.done, 6);
  assert.equal(s.habits.exceeded, 1);
  assert.equal(s.habits.missed, 1);
  assert.equal(s.habits.skipped, 1);
  assert.equal(s.habits.unlogged, 4); // Floss: 4 untouched weekdays
  // A skip is excluded from the denominator, not counted as a failure.
  assert.equal(s.habits.rate, Math.round((7 / 12) * 100));
  assert.deepEqual(s.habits.perfect, ['Meal prep']);
});

test('isEmptyWeek only fires when literally nothing was recorded', () => {
  assert.equal(isEmptyWeek(summarizeWeek(emptyData(), WEEK)), true);
  const oneWeighIn = emptyData({ weightLog: [{ date: WEEK.days[0], weight: 180 }] });
  assert.equal(isEmptyWeek(summarizeWeek(oneWeighIn, WEEK)), false);
});

test('renderWeeklySummary survives a week with no data at all', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { subject, text, html } = renderWeeklySummary({ stats, priorStats: prior });
  assert.match(subject, /Jul 26 – Aug 1, 2026/);
  assert.match(text, /No weigh-ins logged this week/);
  assert.match(html, /Your Prep Day week/);
  assert.doesNotMatch(text, /NaN|undefined/);
});

// ---- Week goals table ------------------------------------------------------
// These mirror the Week Plan sidebar's goal tiles. The tally is the fiddly
// half: which logged records count as a workout DAY, and which are excluded.

const GOALS_CONFIG = {
  workoutWeeklyGoals: { weights: 3, cardio: 1, yoga: 1, rest: 2 },
  workoutTypeCategories: { Push: 'weights', Pull: 'weights' },
  saunaGoal: 3,
  nutritionGoals: { dailyMealsTrackedPct: 80, vegServings: 5, fruitServings: 4 },
};

function goalsFor(data, config = GOALS_CONFIG) {
  return summarizeWeek({ ...emptyData(), ...data }, WEEK, { goalsConfig: config }).weekGoals;
}

function goalNamed(weekGoals, label) {
  return weekGoals.rows.find(r => r.label === label);
}

test('workout day tally excludes stretch sessions and sauna-only records', () => {
  const workouts = [
    { id: '1', date: WEEK.days[1], workoutType: 'Push', entries: [{ exercise: 'Bench', sets: ['8'] }] },
    { id: '2', date: WEEK.days[3], workoutType: 'Running', entries: [{ exercise: 'Run', sets: ['30m'] }] },
    { id: '3', date: WEEK.days[5], workoutType: 'Vinyasa', entries: [{ exercise: 'Flow', sets: ['45m'] }] },
    // A logged stretch routine is not a workout day — the day stays "rest".
    { id: '4', date: WEEK.days[2], source: 'stretch', entries: [{ exercise: 'Hamstring', sets: ['60s'] }] },
    // Sauna-only placeholder: no type, no entries. Counts for sauna, not weights.
    { id: '5', date: WEEK.days[4], sauna: true },
  ];
  const g = goalsFor({ workouts });
  assert.equal(goalNamed(g, 'Weights').actual, 1);
  assert.equal(goalNamed(g, 'Cardio').actual, 1);   // "Running" → cardio by keyword
  assert.equal(goalNamed(g, 'Yoga').actual, 1);     // "Vinyasa" → yoga by keyword
  assert.equal(goalNamed(g, 'Rest').actual, 4);     // days 0, 2, 4, 6
  assert.equal(goalNamed(g, 'Sauna').actual, 1);
});

test('an explicit type category beats the keyword guess', () => {
  // "Pull" matches no keyword and would default to weights anyway; "Recovery
  // Walk" would be guessed as cardio, but the user filed it under yoga.
  const workouts = [
    { id: '1', date: WEEK.days[1], workoutType: 'Recovery Walk', entries: [{ exercise: 'Walk', sets: ['20m'] }] },
  ];
  assert.equal(goalNamed(goalsFor({ workouts }), 'Cardio').actual, 1);
  const tagged = goalsFor({ workouts }, { ...GOALS_CONFIG, workoutTypeCategories: { 'Recovery Walk': 'yoga' } });
  assert.equal(goalNamed(tagged, 'Cardio').actual, 0);
  assert.equal(goalNamed(tagged, 'Yoga').actual, 1);
});

test('goals with no target set are left out of the table', () => {
  const g = goalsFor({}, {
    workoutWeeklyGoals: { weights: 2, cardio: 0, yoga: 0, rest: 0 },
    saunaGoal: 0,
    nutritionGoals: { dailyMealsTrackedPct: 50, vegServings: 0, fruitServings: 0 },
  });
  // A 0 goal is "not set" — a row reading 0/0 ✓ would claim unearned credit.
  assert.deepEqual(g.rows.map(r => r.label), ['Weights', 'Meals tracked']);
  assert.equal(g.total, 2);
});

test('an absent sauna goal means the Week Plan default, not "no goal"', () => {
  // The ⚙ popup writes `saunaGoal` only once it's edited, so the field is
  // simply missing for anyone still on the default — which the Week Plan is
  // showing them as a goal of DEFAULT_SAUNA_GOAL, so the email owes them the
  // row. Absent and an explicit 0 are different answers.
  const unset = { ...GOALS_CONFIG };
  delete unset.saunaGoal;
  const g = goalsFor({ workouts: [{ id: '1', date: WEEK.days[2], sauna: true }] }, unset);
  assert.equal(goalNamed(g, 'Sauna').target, DEFAULT_SAUNA_GOAL);
  assert.equal(goalNamed(g, 'Sauna').actual, 1);
  assert.equal(goalNamed(goalsFor({}, { ...GOALS_CONFIG, saunaGoal: 0 }), 'Sauna'), undefined);
});

test('produce is reported per day, against the daily target itself', () => {
  // The Week Plan tiles compare an average against the daily goal, so the email
  // does too — 35 servings across the week was a number nobody holds themselves
  // to. Over a complete week the verdict is the same either way.
  const g = goalsFor({});
  assert.equal(goalNamed(g, 'Veg').target, 5);
  assert.equal(goalNamed(g, 'Fruit').target, 4);
  assert.equal(goalNamed(g, 'Veg').unit, ' servings/day');
});

test('the per-day average divides the week total by its seven days', () => {
  // 14 veg and 7 fruit servings spread over two days = 2/day and 1/day.
  const dailyLog = {
    [WEEK.days[1]]: { entries: [{ mealSlot: 'lunch', nutrition: { vegServings: 9, fruitServings: 4 } }] },
    [WEEK.days[3]]: { entries: [{ mealSlot: 'dinner', nutrition: { vegServings: 5, fruitServings: 3 } }] },
  };
  const g = goalsFor({ dailyLog });
  assert.equal(goalNamed(g, 'Veg').actual, 2);
  assert.equal(goalNamed(g, 'Fruit').actual, 1);
  assert.equal(goalNamed(g, 'Veg').met, false);
});

test('met is inclusive, and overshooting still reads as met', () => {
  const workouts = [0, 1, 2, 3].map((i, n) => ({
    id: `w${n}`, date: WEEK.days[i], workoutType: 'Push', entries: [{ exercise: 'Bench', sets: ['5'] }],
  }));
  const g = goalsFor({ workouts });
  assert.equal(goalNamed(g, 'Weights').actual, 4);
  assert.equal(goalNamed(g, 'Weights').met, true);
});

test('the email omits the goals section entirely when nothing is configured', () => {
  const stats = summarizeWeek(emptyData(), WEEK);            // no goalsConfig
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  assert.equal(stats.weekGoals, null);
  assert.doesNotMatch(html, /Week goals/);
  assert.doesNotMatch(text, /WEEK GOALS/);
});

test('the workout totals block is gone — only the lifts that need a decision remain', () => {
  // Sessions / sets / volume / top volume were a scoreboard nobody acted on.
  // A week WITH workouts is used deliberately: an empty week would pass this
  // by rendering nothing at all.
  const workouts = [
    {
      date: WEEK.days[1], gym: 'Edge', sauna: true, entries: [
        { exercise: 'Row', sets: ['10', '10'], weight: '100' },
      ],
    },
  ];
  const stats = summarizeWeek(emptyData({ workouts }), WEEK);
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  assert.ok(stats.workouts.sessions > 0, 'the week really does have a workout in it');
  assert.doesNotMatch(html, /Sessions/);
  assert.doesNotMatch(html, /Top volume/);
  assert.doesNotMatch(html, /Timed work/);
  assert.doesNotMatch(text, /WORKOUTS/);
  assert.doesNotMatch(text, /Top volume/);
});

test('the email opens on the goals table — the stat tiles are gone', () => {
  const stats = summarizeWeek(emptyData(), WEEK, { goalsConfig: GOALS_CONFIG });
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  assert.doesNotMatch(html, /slots · goal/);       // meals tile subtitle
  assert.doesNotMatch(html, /weigh-in/);           // weight tile subtitle
  assert.doesNotMatch(html, /vs prior week<\/span>/); // the tiles' delta chips
  assert.doesNotMatch(text, /^Meals tracked:/m);
  assert.doesNotMatch(text, /^Habits: /m);
});

test('the goals table renders bars, values and a met count', () => {
  const workouts = [{ id: '1', date: WEEK.days[1], workoutType: 'Push', entries: [{ exercise: 'Bench', sets: ['8'] }] }];
  const stats = summarizeWeek({ ...emptyData(), workouts }, WEEK, { goalsConfig: GOALS_CONFIG });
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  assert.match(html, /Week goals/);
  assert.match(html, /of \d+<\/strong> goals met/);
  // The unit sits outside the nowrap span so it can drop to a second line on a
  // narrow phone without splitting the "1 / 3" itself.
  assert.match(html, /1 \/ 3<\/span> days/);
  assert.match(text, /WEEK GOALS — \d+ of \d+ met/);
  assert.doesNotMatch(html, /NaN|undefined/);
  // Singular unit when the target is 1.
  assert.match(html, /0 \/ 1<\/span> day</);
});

// ──────────────────────────────────────────── rolling met-rate (12 weeks)

function weekBack(n) {
  let w = WEEK;
  for (let i = 0; i < n; i++) w = previousWeek(w);
  return w;
}

/** `weightsDays` weights sessions in the Nth week back, one per day. */
function weightsWeek(n, weightsDays) {
  const w = weekBack(n);
  return Array.from({ length: weightsDays }, (_, i) => ({
    id: `w${n}-${i}`, date: w.days[i], workoutType: 'Push', entries: [{ exercise: 'Bench', sets: ['8'] }],
  }));
}

test('the rolling met-rate spans the reported week and the eleven before it', () => {
  // Weights goal is 3/week. Hit in the reported week and the two before it,
  // missed in the third — four weeks with anything logged in them at all.
  const workouts = [
    ...weightsWeek(0, 3), ...weightsWeek(1, 3), ...weightsWeek(2, 3), ...weightsWeek(3, 1),
  ];
  const g = goalsFor({ workouts });
  assert.deepEqual(goalNamed(g, 'Weights').trend, { met: 3, weeks: 4, pct: 75 });
  assert.equal(g.trendSpan, TREND_WEEKS);
  assert.equal(g.trendWeeks, 4);
  // This week's own Result column is untouched by the history beside it.
  assert.equal(goalNamed(g, 'Weights').met, true);
});

test('weeks with nothing logged are dropped from the rate, not counted as misses', () => {
  // Nine of the twelve weeks are blank. Counting them would report 3/12 = 25% for a
  // goal that was met every week it was actually tracked — and would score Rest
  // as met in each of them, since a week with no workouts is seven rest days.
  const workouts = [...weightsWeek(0, 3), ...weightsWeek(1, 3), ...weightsWeek(2, 3)];
  const g = goalsFor({ workouts });
  assert.deepEqual(goalNamed(g, 'Weights').trend, { met: 3, weeks: 3, pct: 100 });
  assert.deepEqual(goalNamed(g, 'Rest').trend, { met: 3, weeks: 3, pct: 100 });
  assert.equal(g.trendWeeks, 3);
});

test('a meal-only week still counts as logged', () => {
  // Activity is not just workouts: someone who logged meals but never trained
  // has a real week, and their workout goals genuinely went unmet in it.
  const older = weekBack(1);
  const g = goalsFor({
    workouts: weightsWeek(0, 3),
    dailyLog: { [older.days[2]]: { entries: [{ mealSlot: 'lunch' }] } },
  });
  assert.equal(g.trendWeeks, 2);
  assert.deepEqual(goalNamed(g, 'Weights').trend, { met: 1, weeks: 2, pct: 50 });
});

test('the first ever week reports 1 of 1, not a percentage of nothing', () => {
  const g = goalsFor({ workouts: weightsWeek(0, 3) });
  assert.deepEqual(goalNamed(g, 'Weights').trend, { met: 1, weeks: 1, pct: 100 });
  assert.deepEqual(goalNamed(g, 'Cardio').trend, { met: 0, weeks: 1, pct: 0 });
});

test('a user with no history at all gets no rate rather than 0%', () => {
  // Nothing logged anywhere means no week qualifies, so there is no denominator
  // to divide by. A row of 0% would read as twelve weeks of failure.
  const g = goalsFor({});
  assert.equal(g.trendWeeks, 0);
  assert.equal(goalNamed(g, 'Weights').trend, null);
});

test('the goals table carries the rolling met-rate column', () => {
  const workouts = [...weightsWeek(0, 3), ...weightsWeek(1, 3), ...weightsWeek(2, 1), ...weightsWeek(3, 1)];
  const stats = summarizeWeek({ ...emptyData(), workouts }, WEEK, { goalsConfig: GOALS_CONFIG });
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  assert.match(html, /12 wks/);
  assert.match(html, />50%<\/span><br><span[^>]*>2\/4</);  // Weights: met 2 of 4 logged weeks
  assert.match(html, /Percentages: weeks this goal was met out of the 4 logged weeks in the past 12 weeks/);
  assert.match(text, /12wk 50% \(2\/4\)/);
  assert.doesNotMatch(html, /NaN|undefined/);
  assert.doesNotMatch(text, /NaN|undefined/);
});

// ─────────────────────────────────────────── long-run met-rate (12 months)

test('shiftMonthsKey moves whole months and clamps to the month end', () => {
  assert.equal(shiftMonthsKey('2026-08-01', -10), '2025-10-01');
  assert.equal(shiftMonthsKey('2026-03-31', -1), '2026-02-28');
  assert.equal(shiftMonthsKey('2026-01-15', -2), '2025-11-15');
});

test('the 12-month window is the complete weeks starting inside it', () => {
  // WEEK ends Sat Aug 1 2026, so the window opens Aug 2 2025. The first week
  // starting on or after that is Sun Aug 3 2025: 52 weeks in all.
  const weeks = trendMonthWeeks(WEEK);
  assert.equal(TREND_MONTHS, 12);
  assert.equal(weeks.length, 52);
  assert.equal(weeks[0].start, WEEK.start);
  assert.equal(weeks[weeks.length - 1].start, '2025-08-03');
});

test('the 12-month rate reaches past the 12-week one', () => {
  // Weights met this week and 20 weeks ago, missed 30 weeks ago; the 12-week
  // column only sees this week, the 12-month one sees all three.
  const workouts = [...weightsWeek(0, 3), ...weightsWeek(20, 3), ...weightsWeek(30, 1)];
  const g = goalsFor({ workouts });
  assert.deepEqual(goalNamed(g, 'Weights').trend, { met: 1, weeks: 1, pct: 100 });
  assert.deepEqual(goalNamed(g, 'Weights').trendMonths, { met: 2, weeks: 3, pct: 67 });
  assert.equal(g.trendMonthsWeeks, 3);
  assert.equal(g.trendMonthsSpan, TREND_MONTHS);
  // A week outside the window (60 back) doesn't count at all.
  const g2 = goalsFor({ workouts: [...workouts, ...weightsWeek(60, 3)] });
  assert.deepEqual(goalNamed(g2, 'Weights').trendMonths, { met: 2, weeks: 3, pct: 67 });
});

test('a user with no history gets no 12-month rate rather than 0%', () => {
  const g = goalsFor({});
  assert.equal(g.trendMonthsWeeks, 0);
  assert.equal(goalNamed(g, 'Weights').trendMonths, null);
});

test('the goals table carries the 12-month column after the 12-week one', () => {
  const workouts = [...weightsWeek(0, 3), ...weightsWeek(20, 3), ...weightsWeek(30, 1)];
  const stats = summarizeWeek({ ...emptyData(), workouts }, WEEK, { goalsConfig: GOALS_CONFIG });
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  // Header order: … 12 wks, 12 mos, then Trend last.
  assert.match(html, /12 wks<\/th><th[^>]*>12 mos<\/th><th[^>]*>Trend<\/th><\/tr>/);
  assert.match(html, />67%<\/span><br><span[^>]*>2\/3<\/span><\/td><td[^>]*>/); // Weights 12-mo cell, Trend follows
  assert.match(html, /out of the 3 logged weeks in the past 12 months/);
  assert.match(text, /12mo 67% \(2\/3\)/);
  assert.doesNotMatch(html, /NaN|undefined/);
  assert.doesNotMatch(text, /NaN|undefined/);
});

// ─────────────────────────────────────────────── goal order and trend line

test('week goals run least complete first, ties by how rarely they are hit', () => {
  // Weights 2/3 this week. Rest is met (5 of 2) and always has been; Cardio and
  // Yoga were never done, so both sit at 0% and keep their configured order.
  const g = goalsFor({ workouts: [...weightsWeek(0, 2), ...weightsWeek(1, 3)] });
  const labels = g.rows.map(r => r.label);
  assert.deepEqual(labels.slice(0, 2), ['Cardio', 'Yoga']);
  assert.deepEqual(labels.slice(-2), ['Weights', 'Rest']);
  // All met: the one hit less often lately comes first.
  const g2 = goalsFor({ workouts: [...weightsWeek(0, 3), ...weightsWeek(1, 1)] }, {
    ...GOALS_CONFIG, workoutWeeklyGoals: { weights: 3, cardio: 0, yoga: 0, rest: 2 },
  });
  assert.deepEqual(g2.rows.map(r => r.label).slice(-2), ['Weights', 'Rest']);
});

test('each goal carries its last twelve weeks, oldest first, with unlogged weeks null', () => {
  const g = goalsFor({ workouts: [...weightsWeek(0, 3), ...weightsWeek(1, 1), ...weightsWeek(3, 2)] });
  assert.deepEqual(goalNamed(g, 'Weights').history, [null, null, null, null, null, null, null, null, 2, null, 1, 3]);
});

test('the Trend column is a line per goal, with bars when images cannot be drawn', () => {
  const workouts = [...weightsWeek(0, 3), ...weightsWeek(1, 1), ...weightsWeek(3, 2)];
  const stats = summarizeWeek({ ...emptyData(), workouts }, WEEK, { goalsConfig: GOALS_CONFIG });
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const drawn = [];
  const email = renderWeeklySummary({ stats, priorStats: prior, rasterize: (svg, w) => { drawn.push({ svg, w }); return Buffer.from('png'); } });
  const sparks = drawn.filter(d => d.w === 64);
  assert.equal(sparks.length, stats.weekGoals.rows.length);
  assert.match(email.html, /alt="Weights by week: –, –, –, –, –, –, –, –, 2, –, 1, 3"/);
  assert.ok(sparks.every(d => !/NaN|undefined|Infinity/.test(d.svg)));
  for (const { cid } of email.attachments) assert.ok(email.html.includes(`cid:${cid}`));

  const plain = renderWeeklySummary({ stats, priorStats: prior });
  assert.match(plain.html, /<th[^>]*>Trend<\/th><\/tr><\/thead>/);
  assert.doesNotMatch(plain.html, /cid:|▲|▼|NaN|undefined/);
  assert.match(plain.text, /········▆·▃█/);
  assert.doesNotMatch(plain.text, /NaN|undefined/);
});

test('one logged week is a number, not a trend line', () => {
  const stats = summarizeWeek({ ...emptyData(), workouts: weightsWeek(0, 3) }, WEEK, { goalsConfig: GOALS_CONFIG });
  const email = renderWeeklySummary({ stats, priorStats: stats, rasterize: () => Buffer.from('png') });
  assert.doesNotMatch(email.html, /by week:/);
});

// ─────────────────────────────────────────────────────── stretch board

// A library that tags the stretches, so the board keys off the user's own
// exerciseType exactly as the Workout page does.
const STRETCH_LIB = [
  { exercise: 'Hamstring Stretch', muscleGroup: 'Legs', exerciseType: 'Stretching' },
  { exercise: 'Pigeon Pose', muscleGroup: 'Legs', exerciseType: 'Stretching' },
  { exercise: 'Doorway Chest Stretch', muscleGroup: 'Chest', exerciseType: 'Stretching' },
  { exercise: 'Plank', muscleGroup: 'Abs', exerciseType: 'Strength Training' },
];

function stretchData(workouts, over = {}) {
  return { ...emptyData({ workouts, exerciseLibrary: STRETCH_LIB }), ...over };
}

test('the stretch board covers the reported week, not a rolling window', () => {
  const workouts = [
    // Inside the week.
    { id: 'a', date: WEEK.days[2], entries: [{ exercise: 'Hamstring Stretch', group: 'Legs', totalSeconds: 600 }] },
    // The day after the week ended — the loader pulls these for the trend
    // analysis, and they must not leak into the board.
    { id: 'b', date: '2026-08-02', entries: [{ exercise: 'Doorway Chest Stretch', group: 'Chest', totalSeconds: 900 }] },
    // Before the week started.
    { id: 'c', date: '2026-07-25', entries: [{ exercise: 'Pigeon Pose', group: 'Legs', totalSeconds: 900 }] },
  ];
  const s = summarizeWeek(stretchData(workouts), WEEK);
  const byGroup = Object.fromEntries(s.stretch.rows.map(r => [r.group, r.seconds]));
  assert.equal(byGroup.Legs, 600);
  assert.equal(byGroup.Chest, 0);
  assert.equal(s.stretch.totalSeconds, 600);
});

test('the board is always all seven regions, and only stretch-tagged time counts', () => {
  const workouts = [{
    id: 'a', date: WEEK.days[0], entries: [
      { exercise: 'Pigeon Pose', group: 'Legs', totalSeconds: 540 },   // → Hips/Glutes by name
      { exercise: 'Plank', group: 'Abs', totalSeconds: 180 },          // strength — excluded
    ],
  }];
  const s = summarizeWeek(stretchData(workouts), WEEK);
  assert.deepEqual(s.stretch.rows.map(r => r.group), [
    'Chest', 'Back', 'Shoulders', 'Arms', 'Abdominals', 'Hips/Glutes', 'Legs',
  ]);
  const byGroup = Object.fromEntries(s.stretch.rows.map(r => [r.group, r.seconds]));
  assert.equal(byGroup['Hips/Glutes'], 540);
  assert.equal(byGroup.Abdominals, 0, 'a timed plank is not stretching');
});

test('the goal comes from the user setting, and met is inclusive', () => {
  const workouts = [{
    id: 'a', date: WEEK.days[0],
    entries: [{ exercise: 'Hamstring Stretch', group: 'Legs', totalSeconds: 300 }],
  }];
  const s = summarizeWeek(stretchData(workouts, { stretchGoalMin: 5 }), WEEK);
  assert.equal(s.stretch.goalMin, 5);
  assert.equal(s.stretch.rows.find(r => r.group === 'Legs').met, true);
  assert.equal(s.stretch.met, 1);
  // Junk falls back to the app default rather than zeroing the bar.
  assert.equal(summarizeWeek(stretchData(workouts, { stretchGoalMin: 'x' }), WEEK).stretch.goalMin, 10);
});

test('the email renders the board, and omits it for someone who never stretches', () => {
  const workouts = [{
    id: 'a', date: WEEK.days[0],
    entries: [{ exercise: 'Hamstring Stretch', group: 'Legs', totalSeconds: 1020 }],
  }];
  const stats = summarizeWeek(stretchData(workouts), WEEK);
  const prior = summarizeWeek(stretchData([]), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  assert.match(html, /Stretching/);
  assert.match(html, /10 min \/ muscle group/);
  assert.match(html, /✓ 17m/);          // 1020s, goal met
  assert.match(html, />0s</);           // neglected regions still show
  assert.match(text, /STRETCHING — 1 of 7 regions/);
  assert.doesNotMatch(html, /NaN|undefined/);

  // Nothing tagged in either week — no section rather than seven zeros.
  const none = summarizeWeek(emptyData(), WEEK);
  const noneP = summarizeWeek(emptyData(), previousWeek(WEEK));
  const bare = renderWeeklySummary({ stats: none, priorStats: noneP });
  assert.doesNotMatch(bare.html, /Stretching/);
  assert.doesNotMatch(bare.text, /STRETCHING/);
});

test('a zero week still gets the board when the week before had stretching', () => {
  const priorWorkouts = [{
    id: 'p', date: previousWeek(WEEK).days[1],
    entries: [{ exercise: 'Hamstring Stretch', group: 'Legs', totalSeconds: 600 }],
  }];
  const stats = summarizeWeek(stretchData(priorWorkouts), WEEK);
  const prior = summarizeWeek(stretchData(priorWorkouts), previousWeek(WEEK));
  assert.equal(stats.stretch.totalSeconds, 0);
  const { html } = renderWeeklySummary({ stats, priorStats: prior });
  assert.match(html, /Stretching/);
  assert.match(html, /0 of 7<\/strong> regions/);
});

// ── the meals-section charts ───────────────────────────────────────────────

test('protein per day distinguishes a zero-protein day from an untracked one', () => {
  const dailyLog = {
    [WEEK.days[0]]: { entries: [{ mealSlot: 'lunch', nutrition: { protein: 40 } }, { mealSlot: 'dinner', nutrition: { protein: 55 } }] },
    [WEEK.days[1]]: { entries: [{ mealSlot: 'lunch', nutrition: { protein: 0 } }] },
    // days[2] has entries but no nutrition on them; days[3+] have nothing.
    [WEEK.days[2]]: { entries: [{ mealSlot: 'dinner' }] },
  };
  const s = summarizeWeek(emptyData({ dailyLog }), WEEK);
  const by = s.meals.proteinByDay;
  assert.equal(by.length, 7);
  assert.equal(by[0].protein, 95);
  assert.equal(by[1].protein, 0);        // logged, and it really was zero
  assert.equal(by[2].protein, null);     // logged a meal, never priced it
  assert.equal(by[6].protein, null);     // nothing logged at all
  assert.equal(by[0].dow, 'Sun');
  assert.equal(by[6].dow, 'Sat');
});

test('protein per meal averages the main meals and leaves snacks out', () => {
  const dailyLog = {
    // Two lunch items make one lunch: (30+10 + 50) / 2 meals = 45.
    [WEEK.days[0]]: { entries: [
      { mealSlot: 'lunch', nutrition: { protein: 30 } },
      { mealSlot: 'lunch', nutrition: { protein: 10 } },
      { mealSlot: 'dinner', nutrition: { protein: 50 } },
      { mealSlot: 'snack', nutrition: { protein: 20 } },
    ] },
    // Only a snack: a day total, but no meal to average.
    [WEEK.days[1]]: { entries: [{ mealSlot: 'snack', nutrition: { protein: 15 } }] },
  };
  const s = summarizeWeek(emptyData({ dailyLog }), WEEK);
  const by = s.meals.proteinByDay;
  assert.equal(by[0].protein, 110);
  assert.equal(by[0].perMeal, 45);
  assert.equal(by[1].protein, 15);
  assert.equal(by[1].perMeal, null);
  assert.equal(by[6].perMeal, null);

  const { html, text } = renderWeeklySummary({ stats: s, priorStats: s });
  assert.doesNotMatch(html, /Protein per day/);
  assert.match(html, /Avg protein per meal · g/);
  assert.match(text, /Avg protein per meal/);
});

test('a skipped day contributes no protein reading', () => {
  const dailyLog = { [WEEK.days[0]]: { daySkipped: true, entries: [{ nutrition: { protein: 40 } }] } };
  const s = summarizeWeek(emptyData({ dailyLog }), WEEK);
  assert.equal(s.meals.proteinByDay[0].protein, null);
});

test('the ate-out history is ten weeks, oldest first, ending with this one', () => {
  const dailyLog = {};
  // 3 this week, 1 the week before, 0 before that, 2 four weeks back.
  for (const d of WEEK.days.slice(0, 3)) dailyLog[d] = { entries: [{ mealSlot: 'dinner', eatingOut: true }] };
  const w1 = previousWeek(WEEK);
  dailyLog[w1.days[2]] = { entries: [{ mealSlot: 'lunch', eatingOut: true }] };
  const w3 = previousWeek(previousWeek(w1));
  dailyLog[w3.days[0]] = { eatingOutMeals: ['lunch', 'dinner'] };

  const s = summarizeWeek(emptyData({ dailyLog }), WEEK);
  const h = s.meals.ateOutHistory;
  assert.equal(h.length, 10);
  assert.deepEqual(h.map(x => x.ateOut), [0, 0, 0, 0, 0, 0, 2, 0, 1, 3]);
  assert.equal(h[9].start, WEEK.start);
  assert.equal(h[9].end, WEEK.end);
  assert.equal(h[6].start, w3.start);
  // The chart labels a column with the week's start alone, as the weight chart
  // does; the full span stays on `range` for the plain-text email.
  assert.equal(h[9].label, 'Jul 26');
  assert.equal(h[9].range, 'Jul 26–Aug 1');
  // A week inside one month says the month once.
  assert.equal(h[7].range, 'Jul 12–18');
  // The last point's count is the same number the "Ate out" line reports.
  assert.equal(h[9].ateOut, s.meals.ateOut);
});

test('ten weeks with nothing logged still return ten zero points', () => {
  const s = summarizeWeek(emptyData(), WEEK);
  assert.deepEqual(s.meals.ateOutHistory.map(x => x.ateOut), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('the email draws the per-meal protein chart, with the goal line and the week labels', () => {
  const dailyLog = {
    [WEEK.days[0]]: { entries: [{ mealSlot: 'dinner', nutrition: { protein: 60, calories: 900 } }] },
    [WEEK.days[1]]: { entries: [{ mealSlot: 'dinner', nutrition: { protein: 20, calories: 500 }, eatingOut: true }] },
  };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({
    stats: s,
    priorStats: summarizeWeek(data, previousWeek(WEEK)),
    goals: { protein: 145 },
  });
  assert.doesNotMatch(email.html, /Protein per day/);
  assert.doesNotMatch(email.html, /Meals hitting the/);
  assert.match(email.html, /Avg protein per meal/);
  assert.match(email.html, /dashed line is 48g \(your daily goal ÷ 3\)/);
  assert.match(email.html, /border-top:1px dashed/);      // the goal line itself
  assert.match(email.html, /Meals eaten out · last 10 weeks/);
  // Each chart in the section carries its own bold title, like Weight does.
  assert.match(email.html, /<h3 style="[^"]*font-weight:700[^"]*">Protein per meal<\/h3>/);
  assert.match(email.html, /<h3 style="[^"]*font-weight:700[^"]*">Meals eaten out<\/h3>/);
  // Columns are labelled by week start, like the weight chart underneath.
  assert.match(email.html, /font-size:10px;color:#111827;white-space:nowrap;">Jul 26</);
  assert.match(email.html, /#16a34a/);                    // the 60g meal beat the goal
  assert.match(email.html, /#dc2626/);                    // the 20g meal fell well short
  // Plain text carries the same numbers rather than a shrug.
  assert.doesNotMatch(email.text, /Protein per day/);
  assert.match(email.text, /Avg protein per meal \(g, breakfast\/lunch\/dinner\) — goal 48/);
  assert.match(email.text, /Sun {2}█+░* {2}60 {2}✓/);
  assert.match(email.text, /Wed {2}·+ {2}no data/);
  assert.match(email.text, /Meals eaten out, last 10 weeks/);
  // The text rows keep the full span even though the chart columns don't.
  assert.match(email.text, /Jul 26–Aug 1 {2}█+/);
});

test('with no protein goal the chart drops the goal line rather than inventing one', () => {
  const dailyLog = { [WEEK.days[0]]: { entries: [{ mealSlot: 'dinner', nutrition: { protein: 90, calories: 700 } }] } };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({ stats: s, priorStats: summarizeWeek(data, previousWeek(WEEK)), goals: {} });
  assert.match(email.html, /Avg protein per meal/);
  assert.doesNotMatch(email.html, /daily goal/);
  // Only the protein chart: the eating-out chart below has its own average rule.
  const protein = email.html.slice(email.html.indexOf('Protein per meal'), email.html.indexOf('>Meals eaten out<'));
  assert.ok(protein.length > 0);
  assert.doesNotMatch(protein, /border-top:1px dashed/);
});

test('a week with no nutrition at all draws no protein chart', () => {
  const dailyLog = { [WEEK.days[0]]: { entries: [{ mealSlot: 'dinner' }] } };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({ stats: s, priorStats: summarizeWeek(data, previousWeek(WEEK)), goals: { protein: 145 } });
  assert.doesNotMatch(email.html, /Avg protein per meal/);
  // The eating-out breakdown still renders — zero is a real answer there.
  assert.match(email.html, /Meals eaten out/);
});

// ── per-meal protein hit rate and fibre, over the same ten weeks ─────────────
// The trend the eating-out chart established, applied to meal QUALITY: what
// share of logged meals cleared the per-meal protein goal, and how much fibre
// the average logged meal carried. The traps are both "unknown isn't zero" —
// a week nobody logged must not read as a 0% week, and a meal with no fibre
// figure must not drag the fibre average down.

test('the meal-quality history is ten weeks, oldest first, ending with this one', () => {
  const dailyLog = {
    [WEEK.days[0]]: {
      entries: [
        { mealSlot: 'breakfast', nutrition: { protein: 50, fiber: 10 } },
        { mealSlot: 'dinner', nutrition: { protein: 20, fiber: 4 } },
      ],
    },
  };
  const w2 = previousWeek(previousWeek(WEEK));
  dailyLog[w2.days[3]] = { entries: [{ mealSlot: 'lunch', nutrition: { protein: 60, fiber: 8 } }] };

  const h = summarizeWeek(emptyData({ dailyLog }), WEEK).meals.qualityHistory;
  assert.equal(h.length, 10);
  assert.deepEqual(h.map(w => w.meals), [0, 0, 0, 0, 0, 0, 0, 1, 0, 2]);
  assert.equal(h[9].start, WEEK.start);
  assert.equal(h[7].start, w2.start);
  // Labels match the eating-out history's, so the columns line up under it.
  assert.equal(h[9].label, 'Jul 26');
  assert.equal(h[9].range, 'Jul 26–Aug 1');
  assert.deepEqual(h[9].proteins, [50, 20]);
  assert.equal(h[9].fiberAvg, 7);
});

test('several entries in one slot are one meal, summed', () => {
  const dailyLog = {
    [WEEK.days[0]]: {
      entries: [
        { mealSlot: 'dinner', nutrition: { protein: 30, fiber: 5 } },
        { mealSlot: 'dinner', nutrition: { protein: 15, fiber: 3 } },
      ],
    },
  };
  const h = summarizeWeek(emptyData({ dailyLog }), WEEK).meals.qualityHistory;
  assert.equal(h[9].meals, 1);
  assert.deepEqual(h[9].proteins, [45]);
  assert.equal(h[9].fiberAvg, 8);
});

test('snacks and unpriced meals are not meals here', () => {
  const dailyLog = {
    [WEEK.days[0]]: {
      entries: [
        { mealSlot: 'snack', nutrition: { protein: 40, fiber: 9 } },
        { mealSlot: 'lunch' },                                   // logged, never priced
        { mealSlot: 'dinner', nutrition: { protein: 35, fiber: 6 } },
      ],
    },
    [WEEK.days[1]]: { daySkipped: true, entries: [{ mealSlot: 'dinner', nutrition: { protein: 99, fiber: 99 } }] },
  };
  const h = summarizeWeek(emptyData({ dailyLog }), WEEK).meals.qualityHistory;
  assert.deepEqual(h[9].proteins, [35]);
  assert.equal(h[9].fiberAvg, 6);
});

test('a meal with no fibre figure is left out of the fibre average, not counted as 0g', () => {
  const dailyLog = {
    [WEEK.days[0]]: {
      entries: [
        { mealSlot: 'breakfast', nutrition: { protein: 30, fiber: 12 } },
        { mealSlot: 'dinner', nutrition: { protein: 30 } },       // no fibre estimated
      ],
    },
  };
  const h = summarizeWeek(emptyData({ dailyLog }), WEEK).meals.qualityHistory;
  assert.equal(h[9].meals, 2);            // both count as meals for protein
  assert.deepEqual(h[9].fibers, [12]);    // only one carried fibre
  assert.equal(h[9].fiberAvg, 12);        // not 6
});

test('a week that priced nothing is null fibre, not a zero-fibre week', () => {
  const h = summarizeWeek(emptyData(), WEEK).meals.qualityHistory;
  assert.equal(h.length, 10);
  assert.deepEqual(h.map(w => w.fiberAvg), Array(10).fill(null));
  assert.deepEqual(h.map(w => w.meals), Array(10).fill(0));
});

test('the email charts the fibre average over ten weeks, and no protein hit rate', () => {
  const dailyLog = {
    // 3 priced meals: two clear the 48g per-meal goal (145/3), one doesn't.
    [WEEK.days[0]]: {
      entries: [
        { mealSlot: 'breakfast', nutrition: { protein: 50, fiber: 12 } },
        { mealSlot: 'dinner', nutrition: { protein: 60, fiber: 6 } },
      ],
    },
    [WEEK.days[1]]: { entries: [{ mealSlot: 'lunch', nutrition: { protein: 20, fiber: 3 } }] },
  };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({
    stats: s,
    priorStats: summarizeWeek(data, previousWeek(WEEK)),
    goals: { protein: 145, fiber: 27 },
  });

  assert.doesNotMatch(email.html, /Meals hitting the/);
  assert.match(email.html, /Avg fibre per meal · g · last 10 weeks/);
  assert.match(email.html, /<h3 style="[^"]*font-weight:700[^"]*">Fibre per meal<\/h3>/);
  assert.match(email.html, /dashed line is 9g \(your daily goal ÷ 3\)/);
  assert.doesNotMatch(email.html, />67%</);
  // (12 + 6 + 3) / 3 = 7.0g — short of the 9g line, so the dot is amber.
  assert.match(email.html, />7\.0</);
  assert.match(email.html, /#d97706/);

  // Plain text carries the same trend.
  assert.doesNotMatch(email.text, /Meals hitting the/);
  assert.match(email.text, /Avg fibre per meal, last 10 weeks \(g\) — goal 9/);
  assert.match(email.text, /Jul 26–Aug 1 {2}█+░* {2}7\.0/);
  // A week nobody logged is a dash, not a zero. (Labels are padded to the
  // width of the longest span, so the gap is variable.)
  assert.match(email.text, /May 24–30 +·+ {2}—/);
});

test('with no protein goal the hit-rate chart is dropped rather than assumed', () => {
  const dailyLog = {
    [WEEK.days[0]]: { entries: [{ mealSlot: 'dinner', nutrition: { protein: 40, fiber: 9 } }] },
  };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({
    stats: s,
    priorStats: summarizeWeek(data, previousWeek(WEEK)),
    goals: { fiber: 27 },
  });
  assert.doesNotMatch(email.html, /protein goal · last/);
  assert.doesNotMatch(email.text, /protein goal, last/);
  // Fibre stands on its own — it has its own goal.
  assert.match(email.html, /Avg fibre per meal/);
});

test('a per-meal protein goal, when set, is the line the per-meal chart draws', () => {
  const dailyLog = {
    [WEEK.days[0]]: { entries: [
      { mealSlot: 'breakfast', nutrition: { protein: 35 } },
      { mealSlot: 'dinner', nutrition: { protein: 45 } },
    ] },
  };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({
    stats: s,
    priorStats: summarizeWeek(data, previousWeek(WEEK)),
    goals: { protein: 144, proteinPerMeal: 40 },
  });
  assert.match(email.html, /dashed line is your 40g per-meal goal/);
  assert.doesNotMatch(email.html, /daily goal ÷ 3/);
  assert.match(email.text, /Avg protein per meal \(g, breakfast\/lunch\/dinner\) — goal 40/);
  // (35 + 45) / 2 = 40 meets the 40g goal.
  assert.match(email.text, /Sun {2}█+░* {2}40 {2}✓/);
});

test('a per-meal protein goal works without a daily one', () => {
  const dailyLog = { [WEEK.days[0]]: { entries: [{ mealSlot: 'lunch', nutrition: { protein: 30 } }] } };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({
    stats: s,
    priorStats: summarizeWeek(data, previousWeek(WEEK)),
    goals: { proteinPerMeal: 35 },
  });
  assert.match(email.html, /dashed line is your 35g per-meal goal/);
  assert.match(email.html, /border-top:1px dashed/);
});

test('nobody who logs no fibre gets a fibre chart', () => {
  const dailyLog = {
    [WEEK.days[0]]: { entries: [{ mealSlot: 'dinner', nutrition: { protein: 60 } }] },
  };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK, { withProgress: true });
  const email = renderWeeklySummary({
    stats: s,
    priorStats: summarizeWeek(data, previousWeek(WEEK)),
    goals: { protein: 145, fiber: 27 },
  });
  assert.doesNotMatch(email.html, /Avg fibre per meal/);
  assert.doesNotMatch(email.text, /Avg fibre per meal/);
  // The per-meal protein chart still renders on its own.
  assert.match(email.html, /Avg protein per meal/);
});

// ---- Users chart (owner only) ----------------------------------------------
// The growth series itself is covered in adminGrowth.test.js; these pin down
// the part that belongs to the email — that the section is OFF by default, and
// that both series reach the page when it is on.

test('the Users section only appears when growth data is passed in', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const growth = [
    { date: '2026-07-19', label: 'Jul 19', total: 8, active: 3 },
    { date: '2026-07-26', label: 'Jul 26', total: 11, active: 2 },
    { date: '2026-08-02', label: 'Aug 2', total: 14, active: 5 },
  ];

  // Everyone else's summary: no user numbers anywhere in it.
  const plain = renderWeeklySummary({ stats, priorStats: prior });
  assert.doesNotMatch(plain.html, /Total users/);
  assert.doesNotMatch(plain.text, /Total users/);

  const owner = renderWeeklySummary({ stats, priorStats: prior, adminGrowth: growth });
  assert.match(owner.html, /<h2[^>]*>Users<\/h2>/);
  // No caption, no headline rows: the chart carries the numbers.
  assert.doesNotMatch(owner.html, /Users over time|the last daily snapshot|since Jul 19/);
  assert.match(owner.html, /Total users/);
  assert.match(owner.html, /Active \(7d\)/);
  // Both series are drawn, in the validated pair of hues.
  assert.match(owner.html, /background:#c96442/);
  assert.match(owner.html, /background:#2563eb/);
  // Latest figures (the table-cell fallback keeps its value rows).
  assert.match(owner.html, /14<\/span>|>14</);
  assert.doesNotMatch(owner.text, /Total users: 14|since Jul 19/);
  assert.match(owner.text, /Aug 2 +14 total · 5 active/);
  assert.doesNotMatch(owner.text, /NaN|undefined/);
});

test('the owner’s Users section lists who was active, with when and where', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const growth = [
    { date: '2026-07-26', label: 'Jul 26', total: 11, active: 2 },
    { date: '2026-08-02', label: 'Aug 2', total: 14, active: 2 },
  ];
  const activeUsers = [
    // 01:30 UTC on Aug 2 is still Aug 1 in New York.
    { name: 'Ann <B>', email: 'ann@x.com', lastSeen: '2026-08-02T01:30:00Z', via: 'web + app' },
    { name: 'Owner', email: 'BaldaufDan@gmail.com', lastSeen: '2026-08-01T12:00:00Z', via: 'web + app' },
    { name: '', email: 'bo@x.com', lastSeen: '2026-07-30T15:00:00Z', via: 'app' },
  ];
  const owner = renderWeeklySummary({ stats, priorStats: stats, adminGrowth: growth, adminActiveUsers: activeUsers });
  assert.match(owner.html, /Active users \(7d\)/);
  assert.match(owner.html, /Ann &lt;B&gt;/);
  assert.match(owner.html, />Aug 1</);
  assert.match(owner.html, /bo@x\.com/);
  assert.ok(owner.html.indexOf('ann@x.com') < owner.html.indexOf('bo@x.com'));
  // Column headers, and a rank per row that skips the owner's own account.
  assert.match(owner.html, /<th[^>]*>#<\/th><th[^>]*>Name<\/th><th[^>]*>Email<\/th><th[^>]*>Last seen<\/th><th[^>]*>Via<\/th>/);
  assert.doesNotMatch(owner.html, /BaldaufDan@gmail\.com|>Owner</);
  assert.match(owner.html, />1<\/td><td[^>]*>Ann &lt;B&gt;/);
  assert.match(owner.html, />2<\/td><td[^>]*>bo@x\.com/);
  assert.match(owner.text, /1\. Ann <B> <ann@x\.com> — Aug 1 \(web \+ app\)/);
  assert.match(owner.text, /2\. bo@x\.com — Jul 30 \(app\)/);
  assert.doesNotMatch(owner.text, /BaldaufDan/);
  // Without the list the section is unchanged.
  assert.doesNotMatch(renderWeeklySummary({ stats, priorStats: stats, adminGrowth: growth }).html, /Active users \(7d\)/);
});

test('one snapshot is not a trend, so no chart is drawn for it', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const one = renderWeeklySummary({
    stats, priorStats: prior,
    adminGrowth: [{ date: '2026-08-02', label: 'Aug 2', total: 14, active: 5 }],
  });
  assert.doesNotMatch(one.html, /Users over time/);
  // The headline rows still report what that single snapshot knows.
  assert.match(one.html, /Total users/);
  assert.doesNotMatch(one.html, /since Aug 2/);
});

test('a snapshot with no per-user rows draws the total line and skips active', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const email = renderWeeklySummary({
    stats, priorStats: prior,
    adminGrowth: [
      { date: '2026-07-26', label: 'Jul 26', total: 11, active: null },
      { date: '2026-08-02', label: 'Aug 2', total: 14, active: null },
    ],
  });
  assert.match(email.html, /<h2[^>]*>Users<\/h2>/);
  // Unknown isn't zero: no "Active (7d): 0" headline invented for it.
  assert.doesNotMatch(email.text, /Active \(7d\): 0/);
  assert.match(email.text, /14 total · — active/);
});

test('the Recipes section draws one weekly chart for all meals combined, and only when given', async () => {
  const { renderRecipeStages } = await import('../../lib/weeklySummary.js');
  const counts = (nailed, wip, other) => ({ total: nailed + wip + other, nailed, wip, new: other, unset: 0 });
  const points = [
    { week: '2026-10-04', counts: { breakfast: counts(2, 3, 1), 'lunch-dinner': counts(5, 4, 2) } },
    { week: '2026-10-11', counts: null },
    { week: '2026-10-18', counts: { breakfast: counts(3, 2, 1), 'lunch-dinner': counts(6, 4, 1) } },
  ];
  const html = renderRecipeStages(points);
  assert.equal(html.match(/common recipes by stage/gi).length, 1);
  assert.doesNotMatch(html, /Breakfast|Lunch/);
  assert.match(html, /now 17: 9 nailed down, 6 in progress, 2 new \/ no stage/);
  assert.match(html, />10\/4</);
  assert.match(html, />10\/18</);
  assert.equal(renderRecipeStages(null), '');
  assert.equal(renderRecipeStages([{ week: '2026-10-18', counts: null }]), '');
});

test('lifts hidden or snoozed on the Progress tab stay out of "lifts to watch"', () => {
  // Three flat lifts over the trailing window → all three read as stagnating.
  const end = WEEK.days[6];
  const dayKey = back => {
    const [y, m, d] = end.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - back)).toISOString().slice(0, 10);
  };
  const flat = name => [0, 7, 14, 21, 28, 35].map(b => ({
    date: dayKey(b),
    entries: [{ exercise: name, group: 'Legs', sets: ['10', '10', '10'], weight: '50' }],
  }));
  const workouts = [...flat('Toe raises'), ...flat('Leg press'), ...flat('Calf raise')];
  const names = over => summarizeWeek(emptyData({ workouts, ...over }), WEEK, { withProgress: true })
    .progress.stagnating.map(r => r.name).sort();

  assert.deepEqual(names({}), ['Calf raise', 'Leg press', 'Toe raises']);
  assert.deepEqual(names({
    progressHiddenExercises: ['toe raises'],
    // Snoozed past the week → hidden; a snooze that ran out before it → shown.
    progressSnoozedExercises: { 'leg press': '2099-01-01', 'calf raise': '2026-01-01' },
  }), ['Calf raise']);
});


// ── habit status breakdown ─────────────────────────────────────────────────
// The Habits section lists where habits stand now (working on / refreshing,
// days to Automatic) and the Not Started queue's next habits, instead of the
// week's completion stats.

function dailyLogFor(id, days, mark, asOf) {
  const log = {};
  for (let i = 0; i < days; i++) {
    const d = new Date(asOf.getFullYear(), asOf.getMonth(), asOf.getDate() - 1 - i);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    log[k] = { ...(log[k] || {}), [id]: mark };
  }
  return log;
}

test('habit status: groups and days to Automatic; the Not Started queue is left out', () => {
  const asOf = new Date(2026, 7, 2, 12);
  const habits = [
    { id: 'a', name: 'Floss', cadence: 'Daily', status: 'Current', routine: 'Night' },
    { id: 'b', name: 'Stretch', cadence: 'Daily', status: 'Refreshing' },
    { id: 'c', name: 'Weekly review', cadence: 'Weekly', status: 'Current' },
    { id: 'd', name: 'Read', cadence: 'Daily', status: 'Current' },
    { id: 'n1', name: 'Journal', status: 'Not Started', wave2: true, startOrder: 2 },
    { id: 'n2', name: 'Meditate', status: 'Not Started', nextUp: true },
    { id: 'n3', name: 'Later thing', status: 'Not Started' },
    { id: 'x', name: 'Doomscroll', cadence: 'Daily', status: 'Current', habitType: 'bad' },
  ];
  const habitLog = { ...dailyLogFor('a', 10, 'done', asOf), ...{} };
  Object.assign(habitLog, Object.fromEntries(Object.entries(dailyLogFor('d', 60, 'done', asOf))
    .map(([k, v]) => [k, { ...(habitLog[k] || {}), ...v }])));
  const s = summarizeHabitStatus(habits, habitLog, asOf);
  const [now, refreshing] = s.groups;
  assert.equal(now.title, 'Working on now');
  assert.deepEqual(now.habits.map(h => h.name), ['Floss', 'Read', 'Weekly review']);
  assert.deepEqual(now.habits[0].auto, { kind: 'days', days: 50 });
  assert.deepEqual(now.habits[1].auto, { kind: 'ready' });
  assert.deepEqual(now.habits[2].auto, { kind: 'notDaily' });
  assert.deepEqual(refreshing.habits.map(h => [h.name, h.auto.days]), [['Stretch', 60]]);
  assert.equal(s.upNext, undefined);
  // Split by routine, the ones without one last.
  assert.deepEqual(now.routines.map(r => [r.routine, r.habits.map(h => h.name)]), [['Night', ['Floss']], ['', ['Read', 'Weekly review']]]);
});

test('habit status renders in place of the completion stats', () => {
  const asOf = new Date(2026, 7, 2, 12);
  const habits = [
    { id: 'a', name: 'Floss', cadence: 'Daily', status: 'Current' },
    { id: 'n', name: 'Meditate', status: 'Not Started', nextUp: true },
  ];
  const stats = summarizeWeek(emptyData({ habits }), WEEK, { asOf });
  const prior = summarizeWeek(emptyData({ habits }), previousWeek(WEEK), { asOf });
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  assert.match(html, /Working on now/);
  // One table row per habit: status pill, name, routine, progress.
  assert.match(html, /<th[^>]*>Status<\/th><th[^>]*>Habit<\/th><th[^>]*>Routine<\/th><th[^>]*>Progress<\/th>/);
  assert.match(html, /<tr><td[^>]*border-left:4px solid #3b82f6[^>]*><span[^>]*color:#1d4ed8[^>]*>Working on now<\/span><\/td><td[^>]*>Floss<\/td><td[^>]*>.*?<\/td><td[^>]*><table[^>]*width:140px[^>]*><tr><td style="height:8px[^"]*">&nbsp;<\/td><\/tr><\/table><div[^>]*>60 days to Automatic<\/div><\/td><\/tr>/);
  assert.match(html, /<span[^>]*color:#b45309[^>]*>Refreshing<\/span><\/td><td[^>]*><span[^>]*>none<\/span>/);
  assert.doesNotMatch(html, /Up next|Meditate/);
  assert.doesNotMatch(html, /Perfect week|Needs attention|above &amp; beyond/);
  assert.match(text, /Working on now:\n {4}Floss · 60 days to Automatic/);
  assert.match(text, /Refreshing: none/);
  assert.doesNotMatch(text, /Up next|Meditate/);
  assert.match(text, /^HABITS$/m);
});

test('habit status groups each section by routine, in the page\'s routine order', () => {
  const asOf = new Date(2026, 7, 2, 12);
  const habits = [
    { id: 'a', name: 'Weekly mouth guard soak', cadence: 'Weekly', status: 'Current', routine: 'Sunday Reset' },
    { id: 'b', name: 'Lunch walk', cadence: 'Daily', status: 'Current', routine: 'Lunch' },
    { id: 'c', name: 'Morning mouthguard wash', cadence: 'Daily', status: 'Current', routine: 'Morning' },
    { id: 'd', name: '9:15 apartment clean', cadence: 'Daily', status: 'Current', routine: 'Morning' },
    { id: 'e', name: 'Relationship check in', cadence: 'Weekly', status: 'Current' },
    { id: 'f', name: 'No Snoozing', cadence: 'Daily', status: 'Refreshing', routine: 'Morning' },
    { id: 'n', name: 'Chair stretches', status: 'Not Started', nextUp: true, routine: 'Afternoon' },
    { id: 'm', name: '<b>Odd</b>', status: 'Not Started', wave2: true },
  ];
  const s = summarizeHabitStatus(habits, {}, asOf);
  // Morning before Lunch (the day's order), the weekly routine after the daily
  // ones, no routine last; alphabetical inside a routine.
  assert.deepEqual(s.groups[0].routines.map(r => [r.routine, r.habits.map(h => h.name)]), [
    ['Morning', ['9:15 apartment clean', 'Morning mouthguard wash']],
    ['Lunch', ['Lunch walk']],
    ['Sunday Reset', ['Weekly mouth guard soak']],
    ['', ['Relationship check in']],
  ]);
  // The flat list is still there, alphabetical, for anything that wants it.
  assert.equal(s.groups[0].habits.length, 5);

  const stats = summarizeWeek(emptyData({ habits }), WEEK, { asOf });
  const prior = summarizeWeek(emptyData({ habits }), previousWeek(WEEK), { asOf });
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior });
  // Each routine is a heading over its own habits, in order.
  // Rows follow the routine order, each carrying its routine in its own column.
  assert.match(html, />9:15 apartment clean<\/td><td[^>]*>Morning<\/td>.*>Morning mouthguard wash<\/td><td[^>]*>Morning<\/td>.*>Lunch walk<\/td><td[^>]*>Lunch<\/td>.*>Weekly mouth guard soak<\/td><td[^>]*>Sunday Reset<\/td>.*>Relationship check in<\/td><td[^>]*><span[^>]*>—<\/span>/s);
  // The Not Started queue isn't shown.
  assert.doesNotMatch(html, /Chair stretches|Odd|in queue/);
  assert.match(text, /Working on now:\n {4}Morning:\n {6}9:15 apartment clean · 60 days to Automatic\n {6}Morning mouthguard wash · 60 days to Automatic\n {4}Lunch:\n {6}Lunch walk/);
  assert.match(text, /No routine:\n {6}Relationship check in · Daily habits only/);
  assert.match(text, /Refreshing:\n {4}Morning:\n {6}No Snoozing/);
  assert.doesNotMatch(text, /Chair stretches|Odd/);
});

// ---- Adjustments to make (owner) ------------------------------------------

test('lists work-in-progress meals still awaiting adjustments, html and text', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  const { html, text } = renderWeeklySummary({
    stats, priorStats: prior, adjustmentsDue: [{ title: 'Turkey & Eggs Bowl' }, { title: 'Miso <Salmon>' }],
  });
  assert.match(html, /Adjustments to make/);
  assert.match(html, /Turkey &amp; Eggs Bowl/);
  assert.match(html, /Miso &lt;Salmon&gt;/);
  assert.match(text, /ADJUSTMENTS TO MAKE .*\(2\)/);
  assert.match(text, /  - Turkey & Eggs Bowl/);
});

test('no adjustments section when nothing is waiting', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const prior = summarizeWeek(emptyData(), previousWeek(WEEK));
  for (const adjustmentsDue of [null, [], [{ title: '  ' }]]) {
    const { html, text } = renderWeeklySummary({ stats, priorStats: prior, adjustmentsDue });
    assert.doesNotMatch(html, /Adjustments to make/);
    assert.doesNotMatch(text, /ADJUSTMENTS TO MAKE/);
  }
});

test('habit progress bar fills by how much of the 60-day run is done', () => {
  const asOf = new Date(2026, 7, 2, 12);
  const habits = [
    { id: 'a', name: 'Floss', cadence: 'Daily', status: 'Current' },
    { id: 'b', name: 'Stretch', cadence: 'Daily', status: 'Refreshing' },
  ];
  const habitLog = dailyLogFor('a', 30, 'done', asOf);
  const stats = summarizeWeek(emptyData({ habits, habitLog }), WEEK, { asOf });
  const prior = summarizeWeek(emptyData({ habits, habitLog }), previousWeek(WEEK), { asOf });
  const { html } = renderWeeklySummary({ stats, priorStats: prior });
  // 30 of 60 done → half of the 140px track, in the Working-on-now blue.
  assert.match(html, />Floss<\/td>.*?<td width="70" style="[^"]*width:70px;background:#3b82f6;[^"]*">&nbsp;<\/td>.*?30 days to Automatic/s);
  // Nothing logged → empty track, no filled cell.
  assert.match(html, />Stretch<\/td>.*?<table[^>]*width:140px[^>]*><tr><td style="height:8px[^"]*">&nbsp;<\/td><\/tr><\/table><div[^>]*>60 days to Automatic/s);
});

test('the eating-out chart overlays its ten-week average and labels each point', () => {
  const dailyLog = {};
  for (const d of WEEK.days.slice(0, 3)) dailyLog[d] = { entries: [{ mealSlot: 'dinner', eatingOut: true }] };
  dailyLog[previousWeek(WEEK).days[2]] = { entries: [{ mealSlot: 'lunch', eatingOut: true }] };
  const data = emptyData({ dailyLog });
  const s = summarizeWeek(data, WEEK);
  const p = summarizeWeek(data, previousWeek(WEEK));
  // 3 + 1 over ten weeks.
  const svgs = [];
  const email = renderWeeklySummary({ stats: s, priorStats: p, rasterize: svg => { svgs.push(svg); return Buffer.from('png'); } });
  assert.match(email.html, /dashed line is your 10-week average \(0\.4 a week\)/);
  const ateOut = svgs.find(svg => svg.includes('stroke-dasharray="3 5"'));
  assert.ok(ateOut, 'the eating-out image carries the average rule');
  assert.equal((ateOut.match(/fill="#374151"/g) || []).length, 10, 'a label over every week');
  assert.match(email.text, /Average: 0\.4 a week/);
  // Without a rasteriser the table fallback still draws the rule.
  const plain = renderWeeklySummary({ stats: s, priorStats: p });
  assert.match(plain.html, /Meals eaten out/);
  assert.match(plain.html, /border-top:1px dashed/);
});

test('with a rasterizer the Users chart labels its points and drops the rows of figures', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const growth = [
    { date: '2026-07-19', label: 'Jul 19', total: 8, active: 3 },
    { date: '2026-08-02', label: 'Aug 2', total: 14, active: 5 },
  ];
  const svgs = [];
  const email = renderWeeklySummary({
    stats, priorStats: stats, adminGrowth: growth,
    rasterize: svg => { svgs.push(svg); return Buffer.from('png'); },
  });
  const users = email.html.slice(email.html.indexOf('>Users</h2>'));
  // Numbers are drawn on the image (as glyph paths), not printed under it.
  const svg = svgs[svgs.length - 1];
  assert.match(svg, /<g fill="#ffffff"/);
  assert.doesNotMatch(users, />14<\/td>|>5<\/td>/);
  assert.match(users, /Aug 2/);
});

test('the owner gets a New sign-ups section listing who joined this week', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const newUsers = [
    { name: 'Ann', email: 'ann@x.com', joined: '2026-08-01', lastSeen: '', app: true },
    { name: '', email: 'bo@x.com', joined: '2026-07-29', lastSeen: '', app: false },
    { name: 'Owner', email: 'BaldaufDan@gmail.com', joined: '2026-07-29', lastSeen: '', app: true },
  ];
  const email = renderWeeklySummary({ stats, priorStats: stats, adminNewUsers: newUsers });
  assert.match(email.html, /<h2[^>]*>New sign-ups<\/h2>/);
  assert.match(email.html, /<b>2<\/b> new users in the last 7 days/);
  assert.match(email.html, />1<\/td><td[^>]*>Ann<\/td><td[^>]*>ann@x\.com<\/td><td[^>]*>Aug 1<\/td><td[^>]*>yes</);
  assert.match(email.html, />2<\/td><td[^>]*>bo@x\.com<\/td>/);
  assert.doesNotMatch(email.html, /BaldaufDan/);
  assert.match(email.text, /NEW SIGN-UPS — 2 in the last 7 days\n {2}1\. Ann <ann@x\.com> — joined Aug 1 \(app\)\n {2}2\. bo@x\.com — joined Jul 29/);

  const none = renderWeeklySummary({ stats, priorStats: stats, adminNewUsers: [] });
  assert.match(none.html, /<b>0<\/b> new users in the last 7 days/);
  // Unknown (no week-old snapshot) and everyone else's email: no section.
  assert.doesNotMatch(renderWeeklySummary({ stats, priorStats: stats }).html, /New sign-ups/);
});

test('habits and recipes share one section, habits first, recipes under it', () => {
  const asOf = new Date(2026, 7, 2, 12);
  const habits = [{ id: 'a', name: 'Floss', cadence: 'Daily', status: 'Current' }];
  const stats = summarizeWeek(emptyData({ habits }), WEEK, { asOf });
  const prior = summarizeWeek(emptyData({ habits }), previousWeek(WEEK), { asOf });
  const counts = { total: 3, nailed: 1, wip: 1, new: 1, unset: 0 };
  const recipeStages = [{ week: '2026-10-18', counts: { breakfast: counts, 'lunch-dinner': counts } }];
  const { html, text } = renderWeeklySummary({ stats, priorStats: prior, recipeStages });
  assert.match(html, /<h2[^>]*>Habits &amp; recipes<\/h2>/);
  assert.doesNotMatch(html, /<h2[^>]*>(Habits|Recipes)<\/h2>/);
  const habitsAt = html.indexOf('Working on now');
  const recipesAt = html.indexOf('Common recipes by stage');
  assert.ok(habitsAt > 0 && recipesAt > habitsAt);
  assert.match(text, /^HABITS & RECIPES$/m);
  assert.doesNotMatch(text, /^RECIPES/m);
  assert.ok(text.indexOf('Floss') < text.indexOf('Recipes — common recipes by stage'));
  assert.match(text, /Week of Oct 18, 2026: 6 — 2 nailed down, 2 in progress, 2 new \/ no stage/);
});

test('Claude asks: a dot per day, compared to the week before, gaps when not imported', () => {
  const stats = summarizeWeek(emptyData(), WEEK);
  const prior = previousWeek(WEEK);
  const entry = (day, count) => ({ source: 'Laptop', day, project: 'p', count });
  const asks = [...prior.days.map(d => entry(d, 2)), ...WEEK.days.map((d, i) => entry(d, i + 1))];
  const full = claudeAsksForWeek({ asks, asksThrough: { Laptop: '2026-08-02' } }, WEEK, prior);
  const email = renderWeeklySummary({ stats, priorStats: stats, claudeAsks: full, rasterize: () => Buffer.from('png') });
  assert.match(email.html, /<h2[^>]*>Claude asks<\/h2>/);
  assert.match(email.html, /28 asks · 4.0 a day · 14 the week before/);
  assert.match(email.text, /CLAUDE ASKS\n {2}28 asks[^\n]*\n {4}Sun {2}1\n/);
  assert.doesNotMatch(email.html, /missing days/);

  const part = claudeAsksForWeek({ asks: asks.slice(0, 10), asksThrough: { Laptop: WEEK.days[2] } }, WEEK, prior);
  assert.equal(part.known, 3);
  assert.equal(part.priorTotal, null, 'three days against seven is not a comparison');
  assert.match(renderWeeklySummary({ stats, priorStats: stats, claudeAsks: part }).html, /over the 3 days recorded[\s\S]*missing days/);

  // Logged automatically: idle days are zeros while the log is alive.
  const months = [{ asks: { a: { d: WEEK.days[0], p: 'p' }, b: { d: WEEK.days[0], p: 'p' }, c: { d: prior.days[0], p: 'p' } } }];
  const logged = claudeAsksForWeek(null, WEEK, prior, { log: { lastAt: `${WEEK.end}T15:00:00Z`, months }, today: '2026-08-02' });
  assert.deepEqual(logged.days.map(d => d.asks), [2, 0, 0, 0, 0, 0, 0]);
  assert.equal(logged.priorTotal, 1);
  assert.match(renderWeeklySummary({ stats, priorStats: stats, claudeAsks: logged }).html, /Logged automatically; last ask received Aug 1/);

  const never = claudeAsksForWeek(null, WEEK, prior);
  assert.match(renderWeeklySummary({ stats, priorStats: stats, claudeAsks: never }).html, /No Claude asks recorded for this week/);
  // Everyone but the owner.
  assert.doesNotMatch(renderWeeklySummary({ stats, priorStats: stats }).html, /Claude asks/);
});

test('the Instagram section shows only for someone who tracks it', async () => {
  const { summarizeUsageWeek, shiftDateKey } = await import('../../lib/screenTime.js');
  const wk = lastCompleteWeek('2026-12-28');
  const stats = summarizeWeek({}, wk);
  const none = renderWeeklySummary({ stats, priorStats: stats });
  assert.ok(!/instagram/i.test(none.html + none.text));

  const days = {};
  for (let i = 1; i <= 90; i++) days[shiftDateKey(wk.start, i)] = { instagram: 3600 };
  for (const d of wk.days) days[d] = { instagram: 2700 };
  const svgs = [];
  const out = renderWeeklySummary({
    stats, priorStats: stats, instagram: summarizeUsageWeek(days, wk.days),
    rasterize: svg => { svgs.push(svg); return Buffer.from('x'); },
  });
  assert.match(out.text, /45m a day · 15m less than your average over the 90 days before \(1h 00m\)/);
  assert.match(out.html, /average for each weekday over the 90 days before this week/);
  const chart = svgs.find(s => (s.match(/<path fill="#c96442"/g) || []).length === 7);
  assert.ok(chart, 'seven bars');
  assert.match(chart, /<polyline[^>]*stroke="#2563eb"/);
});
