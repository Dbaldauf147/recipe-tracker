import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addClicks, clicksPatch, markSent, newCounter, summarizeClicks, unsentDays } from './clickStats.js';

test('a device sends its running total, and only what is not confirmed', () => {
  let c = addClicks(addClicks(newCounter('d1'), '2026-12-29'), '2026-12-29', 2);
  const sending = unsentDays(c);
  assert.deepEqual(sending, { '2026-12-29': 3 });
  assert.deepEqual(clicksPatch(c, sending, 'web'), { days: { '2026-12-29': { web: { d1: 3 } } } });
  c = addClicks(c, '2026-12-29'); // clicked while the save was in flight
  c = markSent(c, sending, '2026-12-29');
  assert.deepEqual(unsentDays(c), { '2026-12-29': 4 });
  c = markSent(c, { '2026-12-29': 4 }, '2026-12-29');
  assert.equal(unsentDays(c), null);
  assert.deepEqual(unsentDays(addClicks(c, '2026-12-29')), { '2026-12-29': 5 });
});

test('finished days are dropped once saved, kept until then', () => {
  const c = addClicks(addClicks(newCounter('d1'), '2026-12-27'), '2026-12-28');
  const after = markSent(c, { '2026-12-27': 1 }, '2026-12-29');
  assert.deepEqual(Object.keys(after.days), ['2026-12-28']);
});

test('totals add up website and app across devices', () => {
  const s = summarizeClicks({
    '2026-12-28': { web: { a: 10, b: 5 } },
    '2026-12-29': { web: { a: 20 }, app: { p: 7 } },
  }, '2026-12-29');
  assert.equal(s.today, 27);
  assert.equal(s.avg7, 21); // two counted days, not seven
  assert.equal(s.avg30, 21);
  assert.deepEqual(s.last14[13], { date: '2026-12-29', web: 20, app: 7, total: 27 });
  assert.equal(s.last14[12].total, 15);
  assert.equal(s.last14[11].total, null);
  assert.equal(s.trackedSince, '2026-12-28');
});

test('a day with no clicks since counting began is zero', () => {
  const s = summarizeClicks({ '2026-12-27': { app: { p: 9 } } }, '2026-12-29');
  assert.equal(s.today, 0);
  assert.equal(s.avg7, 3);
  assert.equal(s.last14[12].total, 0);
});

test('no data', () => {
  const s = summarizeClicks({}, '2026-12-29');
  assert.equal(s.trackedSince, null);
  assert.equal(s.avg7, null);
  assert.ok(s.last14.every(d => d.total === null));
});
