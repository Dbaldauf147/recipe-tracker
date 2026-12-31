import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARDIO_GOALS, bpmRange, cardioGoalAt, cardioMinutesByDay, cardioWorkoutsOn, percentRange } from './cardioGoals.js';
import { goalTargets, goalWrite, summarizeGoals, weekStartOf } from './goals.js';
import { goalPeriods } from './goalPeriods.js';

test('ranges follow max heart rate', () => {
  assert.deepEqual(CARDIO_GOALS.map(percentRange), ['60–70%', '75–85%', '90–95%']);
  assert.deepEqual(CARDIO_GOALS.map(g => bpmRange(g, 180)), ['108–126 bpm', '135–153 bpm', '162–171 bpm']);
  assert.equal(bpmRange(CARDIO_GOALS[0], null), null);
});

test('a heart rate counts where the page says it does', () => {
  // Max 183: 110–128, 137–156, 165 and up.
  const at = [109, 110, 128, 129, 137, 156, 157, 165, 180].map(b => cardioGoalAt(b, 183));
  assert.deepEqual(at, [null, 'cardioLong', 'cardioLong', null, 'cardioTempo', 'cardioTempo', null, 'cardioIntervals', 'cardioIntervals']);
});

/** `n` minutes at one heart rate. */
const session = (date, bpm, n, activity = 'running') => ({
  date, activity, heartRate: { points: Array.from({ length: n }, (_, min) => ({ min, bpm })) },
});

test('minutes by day: lifting is out, and days without the ring are unknown', () => {
  const days = ['2026-12-01', '2026-12-07', '2026-12-08'];
  const out = cardioMinutesByDay([
    session('2026-12-07', 120, 30), session('2026-12-07', 170, 4), session('2026-12-07', 120, 50, 'strength training'),
    { date: '2026-12-09', activity: 'cycling', heartRate: null },
  ], days, 183);
  assert.deepEqual(out['2026-12-07'], { cardioLong: 30, cardioTempo: 0, cardioIntervals: 4 });
  assert.equal(out['2026-12-08'].cardioLong, 0);
  assert.equal(out['2026-12-01'], undefined); // before the first workout
  assert.equal(out['2026-12-10'], undefined);
  assert.deepEqual(cardioMinutesByDay([session('2026-12-07', 120, 30)], days, null), {});
});

test('a day’s workouts add up to its minutes, and say why one was left out', () => {
  const all = [
    { ...session('2026-12-07', 120, 11), id: 'b', start: '2026-12-07T18:00:00Z' },
    { ...session('2026-12-07', 120, 21), id: 'a', start: '2026-12-07T08:00:00Z' },
    { ...session('2026-12-07', 120, 50, 'strength training'), id: 'c', start: '2026-12-07T19:00:00Z' },
    { id: 'd', date: '2026-12-07', activity: 'cycling', heartRate: null, start: '2026-12-07T20:00:00Z' },
    session('2026-12-08', 120, 40),
  ];
  const day = cardioWorkoutsOn(all, '2026-12-07', 'cardioLong', 183);
  assert.deepEqual(day.map(x => [x.workout.id, x.minutes, x.skipped]), [['a', 21, null], ['b', 11, null], ['c', 0, 'kind'], ['d', 0, 'noHeartRate']]);
  assert.equal(day.reduce((s, x) => s + x.minutes, 0), cardioMinutesByDay(all, [], 183)['2026-12-07'].cardioLong);
  assert.deepEqual(cardioWorkoutsOn(all, '2026-12-09', 'cardioLong', 183), []);
});

test('the cardio goals are rows like any other, and only when asked for', () => {
  const start = weekStartOf('2026-12-07');
  const data = {
    dailyLog: { '2026-12-07': { daySkipped: true } }, workoutsByDate: new Map(), saunaDates: new Set(), weighInDates: new Set(), todayKey: '2026-12-30',
  };
  const targets = goalTargets({}, {});
  assert.equal(summarizeGoals(start, data, targets).rows.length, 12);
  data.cardioMinutes = cardioMinutesByDay([session('2026-12-07', 120, 30), session('2026-12-09', 120, 20)], [], 183);
  const { rows } = summarizeGoals(start, data, targets);
  const long = rows.find(r => r.def.key === 'cardioLong');
  assert.equal(rows.length, 15);
  assert.deepEqual([long.actual, long.target, long.met, long.weekRate.weeks], [50, 45, true, 1]);
  // A month is an average week: 50 minutes over December's one counted week.
  assert.equal(goalPeriods(long.def, 'month', start, data)[11].value, 50);
});

test('changing one cardio goal keeps the other two', () => {
  const w = goalWrite('cardioTempo', 40, goalTargets({ cardioMinuteGoals: { long: 150 } }, {}));
  assert.deepEqual([w.field, w.value], ['cardioMinuteGoals', { long: 150, tempo: 40, intervals: 6 }]);
});
