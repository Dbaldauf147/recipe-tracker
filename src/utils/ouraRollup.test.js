import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rollupOuraDaily, normalizeOuraWorkouts, groupByYear, shiftDay,
} from './ouraRollup.js';

const night = (over = {}) => ({
  day: '2026-12-20', type: 'long_sleep',
  total_sleep_duration: 27000, rem_sleep_duration: 5400, deep_sleep_duration: 3600,
  light_sleep_duration: 18000, awake_time: 1800, time_in_bed: 28800,
  average_hrv: 48, lowest_heart_rate: 51, ...over,
});

test('one day gathers all four collections, converting seconds to hours', () => {
  const daily = rollupOuraDaily({
    sleep: [night()],
    dailySleep: [{ day: '2026-12-20', score: 82 }],
    readiness: [{ day: '2026-12-20', score: 77, temperature_deviation: -0.2 }],
    activity: [{ day: '2026-12-20', score: 90, steps: 9123, total_calories: 2650, active_calories: 520 }],
  });
  assert.deepEqual(daily, {
    '2026-12-20': {
      sleepHours: 7.5,
      sleepBreakdown: { remHours: 1.5, deepHours: 1, coreHours: 5, awakeHours: 0.5, inBedHours: 8 },
      hrv: 48, restingHeartRate: 51, sleepScore: 82,
      readiness: 77, temperatureDeviation: -0.2,
      activityScore: 90, steps: 9123, calories: 2650, activeCalories: 520,
    },
  });
});

test('a nap does not replace the night, whichever order they arrive in', () => {
  const nap = night({ type: 'sleep', total_sleep_duration: 3600 });
  for (const sleep of [[nap, night()], [night(), nap]]) {
    assert.equal(rollupOuraDaily({ sleep })['2026-12-20'].sleepHours, 7.5);
  }
});

test('sleep the wearer deleted or rejected is ignored', () => {
  assert.deepEqual(rollupOuraDaily({
    sleep: [night({ type: 'deleted' }), night({ type: 'rest' })],
  }), {});
});

// Oura sends null scores until a day has enough data. Stored, they would
// overwrite a real score on the next merge.
test('null scores are left out rather than stored', () => {
  assert.deepEqual(rollupOuraDaily({
    readiness: [{ day: '2026-12-20', score: null, temperature_deviation: null }],
    activity: [{ day: '2026-12-21', score: null, steps: 0, total_calories: 1700, active_calories: 0 }],
  }), { '2026-12-21': { steps: 0, calories: 1700, activeCalories: 0 } });
});

test('workouts fall back to a readable activity name', () => {
  const [a, b] = normalizeOuraWorkouts([
    { id: '1', day: '2026-12-20', activity: 'strength_training', calories: 210.6 },
    { id: '2', day: '2026-12-20', activity: 'running', label: 'Park loop', calories: null },
  ]);
  assert.equal(a.name, 'strength training');
  assert.equal(a.calories, 211);
  assert.equal(b.name, 'Park loop');
  assert.equal(b.calories, null);
});

test('days split into year documents', () => {
  assert.deepEqual(groupByYear({ '2025-12-31': { steps: 1 }, '2026-01-01': { steps: 2 } }), {
    2025: { '2025-12-31': { steps: 1 } },
    2026: { '2026-01-01': { steps: 2 } },
  });
});

test('shiftDay crosses month, year and DST boundaries', () => {
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('2026-03-09', -1), '2026-03-08');
});
