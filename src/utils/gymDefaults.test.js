import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultGyms } from './gymDefaults.js';

test('a new account gets neutral places', () => {
  assert.deepEqual(defaultGyms([]), ['Gym', 'Home', 'Other']);
  assert.deepEqual(defaultGyms([{ date: '2026-09-01', gym: ' ' }]), ['Gym', 'Home', 'Other']);
});

test('history comes first, most used then most recent', () => {
  const w = (gym, date) => ({ gym, date });
  assert.deepEqual(
    defaultGyms([w('Hotel', '2026-09-09'), w('Edge South Tower', '2026-09-01'), w('edge south tower', '2026-09-02')]),
    ['Edge South Tower', 'Hotel', 'Home', 'Other'],
  );
  assert.deepEqual(defaultGyms([w('Home', '2026-09-01'), w('Park', '2026-09-02')]), ['Park', 'Home', 'Other']);
});
