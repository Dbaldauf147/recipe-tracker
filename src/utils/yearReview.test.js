import test from 'node:test';
import assert from 'node:assert/strict';
import { prepDayYear, sudokuYear, longestRun, defaultYear } from './yearReview.js';

const run = (data, extra = {}) => prepDayYear({ year: 2026, today: '2026-12-24', ...data, ...extra });
const meal = (recipeName, extra = {}) => ({ type: 'recipe', recipeName, mealSlot: 'dinner', ...extra });

test('January reviews the year that just ended', () => {
  assert.equal(defaultYear('2027-01-03'), 2026);
  assert.equal(defaultYear('2026-12-24'), 2026);
});

test('longestRun crosses months and ignores repeats', () => {
  assert.deepEqual(longestRun(['2026-02-01', '2026-01-31', '2026-01-31', '2026-02-02', '2026-05-01']), { days: 3, start: '2026-01-31', end: '2026-02-02' });
  assert.equal(longestRun([]), null);
});

test('meals: this year only, nothing planned ahead, nothing skipped', () => {
  const { meals } = run({
    dailyLog: {
      '2025-12-31': { entries: [meal('Old')] },
      '2026-12-23': { entries: [meal('Chili', { nutrition: { protein: 40, vegServings: 2 } }), meal('Oats', { mealSlot: 'breakfast' })], skippedMeals: ['breakfast'] },
      '2026-12-24': { entries: [meal('chili', { nutrition: { protein: 20 } }), meal('Nobu — Black cod', { eatingOut: true, mealSlot: 'lunch' })] },
      '2026-12-28': { entries: [meal('Planned')] },
    },
  });
  assert.equal(meals.meals, 3);
  assert.equal(meals.daysLogged, 2);
  assert.deepEqual(meals.topMeals, [{ name: 'Chili', count: 2 }]);
  assert.deepEqual(meals.topRestaurants, [{ name: 'Nobu', count: 1 }]);
  assert.equal(meals.ateOut, 1);
  assert.equal(meals.proteinPerDay, 30);
  // 2 slots on the 23rd (one skipped), 2 on the 24th, out of 6 since the first.
  assert.equal(meals.trackedPct, 67);
  assert.equal(meals.months[11], 3);
});

test('workouts: days not sessions, stretches apart, per-arm weights shown as written', () => {
  const { workouts } = run({
    stretchRoutines: [{ name: 'Morning' }],
    workouts: [
      { date: '2026-03-01', workoutType: 'Push', entries: [{ exercise: 'Bench', weight: '135', sets: ['10', '8', ''] }] },
      { date: '2026-03-01', workoutType: 'Run', entries: [{ exercise: 'Treadmill', sets: ['20m'] }] },
      { date: '2026-03-02', workoutType: 'Pull', sauna: true, entries: [{ exercise: 'DB Row', weight: '70', perArm: true, sets: ['10'] }] },
      { date: '2026-03-03', workoutType: 'Stretch', entries: [{ exercise: 'Hip', notes: 'Morning', sets: ['40s'] }] },
      { date: '2026-03-04', workoutType: 'Push', entries: [{ exercise: 'Bench', weight: '135', sets: [''] }] },
      { date: '2027-01-01', workoutType: 'Push', entries: [{ exercise: 'Bench', weight: '500', sets: ['1'] }] },
    ],
  });
  assert.equal(workouts.days, 2);
  assert.equal(workouts.sets, 4);
  assert.equal(workouts.volume, 135 * 18 + 140 * 10);
  assert.equal(workouts.stretchDays, 1);
  assert.equal(workouts.saunas, 1);
  assert.equal(workouts.heaviest.weight, 135);
});

test('habits: hits across cadences, bad habits left out, streaks hold over skips and off days', () => {
  const day = (d, mark, id = 'a') => [d, { [id]: mark }];
  const { habits } = run({
    habits: [
      { id: 'a', name: 'Read', cadence: 'Daily', trackDays: [1, 2, 3, 4, 5] },
      { id: 'w', name: 'Plan', cadence: 'Weekly' },
      { id: 'b', name: 'Smoke', habitType: 'Bad' },
    ],
    habitLog: Object.fromEntries([
      day('2026-03-05', 'done'), day('2026-03-06', 'exceeded'), // Thu, Fri
      day('2026-03-09', 'skipped'), day('2026-03-10', 'done'), day('2026-03-11', 'missed'), // Mon–Wed
      ['2026-W10', { w: 'done' }], ['2025-W10', { w: 'done' }],
      day('2026-04-01', 'done', 'b'),
    ]),
  });
  assert.equal(habits.count, 4);
  assert.equal(habits.rate, 80);
  assert.deepEqual(habits.streak, { name: 'Read', days: 3 });
  assert.deepEqual(habits.top, [{ name: 'Read', count: 3 }, { name: 'Plan', count: 1 }]);
});

test('weight: first to last in the year', () => {
  const { weight } = run({ weightLog: [{ date: '2026-11-01', weight: 170.2 }, { date: '2026-01-05', weight: '175' }, { date: '2025-01-05', weight: 200 }] });
  assert.equal(weight.change, -4.8);
  assert.equal(run({}).weight, null);
});

test('an empty year is all zeros, not a crash', () => {
  const r = run({});
  assert.equal(r.meals.trackedPct, null);
  assert.equal(r.habits.rate, null);
});

test('sudoku: Eastern days, solved apart from played, best times by difficulty', () => {
  const at = s => Date.parse(s);
  const stats = [
    { solved: true, difficulty: 'Hard', totalMs: 600000, finishedAt: at('2027-01-01T03:00:00Z'), errors: 0, hints: 2, moves: [{ correct: true, tech: 'Naked Single' }, { correct: true, tech: 'Forced' }, { correct: false, tech: 'X-Wing' }] },
    { solved: true, difficulty: 'Hard', totalMs: 400000, finishedAt: at('2026-12-30T17:00:00Z'), errors: 1 },
    { solved: false, difficulty: 'Easy', totalMs: 60000, finishedAt: at('2026-05-01T17:00:00Z') },
    { solved: true, difficulty: 'Easy', finishedAt: at('2025-05-01T17:00:00Z') },
  ];
  const r = sudokuYear({ stats, abandoned: null, year: 2026, today: '2027-01-02' });
  assert.equal(r.solved, 2);
  assert.equal(r.played, 3);
  assert.equal(r.minutes, 18);
  assert.equal(r.noMistakes, 1);
  assert.equal(r.abandoned, null);
  assert.equal(r.streak.days, 2);
  assert.deepEqual(r.byDifficulty, [{ name: 'Hard', count: 2, bestMs: 400000, avgMs: 500000 }]);
  assert.deepEqual(r.topTechniques, [{ name: 'Naked Single', count: 1 }]);
});
