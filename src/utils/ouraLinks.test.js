import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ouraLinkKey, isCardio, ouraWorkoutsOn, mergeOuraWorkouts, daysToFetch } from './ouraLinks.js';

test('a link key ignores capitals and spacing, and needs both parts', () => {
  assert.equal(ouraLinkKey('2026-12-30', ' Recumbent  Upright bike '), '2026-12-30|recumbent upright bike');
  assert.equal(ouraLinkKey('2026-12-30', ''), null);
  assert.equal(ouraLinkKey('', 'Bike'), null);
});

test('only named cardio exercises', () => {
  assert.ok(isCardio({ group: 'Cardio', exercise: 'Bike' }));
  assert.ok(!isCardio({ group: 'Cardio', exercise: '' }));
  assert.ok(!isCardio({ group: 'Legs', exercise: 'Squat' }));
});

test('a day lists its own workouts in time order', () => {
  const list = [
    { id: 'pm', date: '2026-12-30', start: '2026-12-30T17:00:00-05:00' },
    { id: 'am', date: '2026-12-30', start: '2026-12-30T08:00:00-05:00' },
    { id: 'x', date: '2026-12-29', start: '2026-12-29T08:00:00-05:00' },
  ];
  assert.deepEqual(ouraWorkoutsOn(list, '2026-12-30').map(w => w.id), ['am', 'pm']);
});

test('a refresh without heart rate keeps what was known', () => {
  const hr = { avg: 120 };
  const out = mergeOuraWorkouts([{ id: 'a', heartRate: hr }], [{ id: 'a', name: 'new', heartRate: null }, { id: 'b', heartRate: null }]);
  assert.deepEqual(out, [{ id: 'a', name: 'new', heartRate: hr }, { id: 'b', heartRate: null }]);
});

test('asks Oura only when it could help', () => {
  const today = '2026-12-30';
  assert.equal(daysToFetch(today, today, true), 2);
  assert.equal(daysToFetch('2026-12-20', today, false), 12);
  assert.equal(daysToFetch('2026-12-20', today, true), 0);
  assert.equal(daysToFetch('2026-08-01', today, false), 0);
  assert.equal(daysToFetch('2026-12-31', today, false), 0);
});
