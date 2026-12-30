import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zoneOf, zoneMinutes, workoutKinds, heartRateTrends, estimateMaxHeartRate, isMaxHeartRate } from './heartRateZones.js';
import { encodeStoredWorkout, decodeStoredWorkout, isSettled } from './ouraRollup.js';

const w = (date, avg, activity = 'running') => ({
  id: date + activity, date, start: `${date}T10:00:00Z`, activity, name: activity,
  heartRate: { avg, max: avg + 20, points: [{ min: 0, bpm: avg }, { min: 1, bpm: avg }] },
});

test('zone edges match Oura: 50, 60, 70, 80, 90%', () => {
  assert.deepEqual([99, 100, 119, 120, 140, 160, 179, 180, 210].map(b => zoneOf(b, 200)), [0, 1, 1, 2, 3, 4, 4, 5, 5]);
});

test('a reading lasts until the next one, up to five minutes', () => {
  assert.deepEqual(zoneMinutes([{ min: 0, bpm: 110 }, { min: 3, bpm: 150 }, { min: 30, bpm: 190 }], 200), [0, 3, 0, 5, 0, 1]);
  assert.deepEqual(zoneMinutes([], 200), [0, 0, 0, 0, 0, 0]);
});

test('max heart rate', () => {
  assert.equal(estimateMaxHeartRate(35), 185);
  assert.equal(estimateMaxHeartRate(undefined), null);
  assert.equal(estimateMaxHeartRate(''), null);
  assert.ok(isMaxHeartRate(190) && !isMaxHeartRate(19) && !isMaxHeartRate(NaN) && !isMaxHeartRate(undefined));
});

test('kinds: most frequent first, only those with heart rate', () => {
  const list = [w('2026-12-01', 120), w('2026-12-02', 120), w('2026-12-03', 110, 'yoga'), { ...w('2026-12-04', 1, 'walking'), heartRate: null }];
  assert.deepEqual(workoutKinds(list), ['running', 'yoga']);
});

test('weekly trends keep empty weeks and compare four weeks with the four before', () => {
  const list = [w('2026-12-28', 130), w('2026-12-10', 140), w('2026-11-20', 150), w('2026-12-28', 90, 'yoga'), w('2026-01-01', 99)];
  const t = heartRateTrends(list, { kind: 'running', days: 90, today: '2026-12-30', maxHr: 200 });
  assert.equal(t.monthly, false);
  assert.deepEqual(t.workouts.map(x => x.date), ['2026-11-20', '2026-12-10', '2026-12-28']);
  assert.deepEqual(t.periods.at(-1), { start: '2026-12-27', count: 1, avg: 130, zones: [0, 0, 2, 0, 0, 0] });
  assert.deepEqual(t.periods.at(-2), { start: '2026-12-20', count: 0, avg: null, zones: [0, 0, 0, 0, 0, 0] });
  assert.equal(t.recent, 135);
  assert.equal(t.before, 150);
});

test('a long range goes by month, across years', () => {
  const t = heartRateTrends([w('2025-11-30', 120), w('2026-02-01', 130)], { days: null, today: '2026-12-30', maxHr: null });
  assert.equal(t.monthly, true);
  assert.equal(t.periods.length, 14);
  assert.equal(t.periods[0].start, '2025-11-01');
  assert.equal(t.periods[3].avg, 130);
});

test('stored workouts round trip, and are settled two days on', () => {
  const x = { ...w('2026-12-01', 120), end: '2026-12-01T11:00:00Z' };
  assert.deepEqual(decodeStoredWorkout(encodeStoredWorkout(x, 1)), x);
  assert.equal(decodeStoredWorkout(encodeStoredWorkout({ ...x, heartRate: null }, 1)).heartRate, null);
  assert.equal(isSettled(encodeStoredWorkout(x, Date.parse('2026-12-02T11:00:00Z'))), false);
  assert.equal(isSettled(encodeStoredWorkout(x, Date.parse('2026-12-04T11:00:00Z'))), true);
  assert.equal(isSettled(undefined), false);
});
