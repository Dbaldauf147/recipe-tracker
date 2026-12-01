import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceAutoRefresh, stampAutoStatusChanges, nextRefreshCandidate, refreshReturnKey, refreshQueue, projectedRefreshStarts, refreshWave2Seam, placeRefreshQueue } from './habitAutoRefresh.js';

const auto = (id, extra = {}) => ({ id, status: 'Automatically', ...extra });

test('pushes the longest-unrefreshed automatic habit out, undated first', () => {
  const habits = [auto('a', { autoSince: '2026-09-01' }), auto('b'), auto('c', { autoSince: '2026-08-01' })];
  const next = advanceAutoRefresh(habits, '2026-10-18');
  assert.equal(next.find(h => h.id === 'b').status, 'Refreshing');
  assert.equal(next.find(h => h.id === 'b').refreshStartedAt, '2026-10-18');
  assert.equal(next.filter(h => h.status === 'Refreshing').length, 1);
});

test('only one out at a time; nothing changes mid-refresh', () => {
  const habits = [auto('a'), { id: 'b', status: 'Refreshing', refreshStartedAt: '2026-10-01' }];
  assert.equal(advanceAutoRefresh(habits, '2026-10-18'), habits);
});

test('a hand-set Refreshing habit does not hold the rotation slot', () => {
  const habits = [auto('a'), { id: 'b', status: 'Refreshing' }];
  const next = advanceAutoRefresh(habits, '2026-10-18');
  assert.equal(next.find(h => h.id === 'a').status, 'Refreshing');
});

test('returns after 60 days with a refreshed date, and the next goes out', () => {
  const habits = [
    { id: 'b', status: 'Refreshing', refreshStartedAt: '2026-08-19' },
    auto('a', { autoSince: '2026-01-01' }),
  ];
  assert.equal(refreshReturnKey(habits[0]), '2026-10-18');
  assert.equal(advanceAutoRefresh(habits, '2026-10-17'), habits);
  const next = advanceAutoRefresh(habits, '2026-10-18');
  const b = next.find(h => h.id === 'b');
  assert.deepEqual(
    [b.status, b.autoSince, b.autoSinceHow, b.autoRefreshedAt, b.refreshStartedAt],
    ['Automatically', '2026-10-18', 'refreshed', '2026-10-18', undefined],
  );
  assert.equal(next.find(h => h.id === 'a').status, 'Refreshing');
});

test('a lone automatic habit is not sent straight back out the day it returns', () => {
  const habits = [{ id: 'b', status: 'Refreshing', refreshStartedAt: '2026-08-19' }];
  const next = advanceAutoRefresh(habits, '2026-10-18');
  assert.equal(next[0].status, 'Automatically');
  assert.equal(advanceAutoRefresh(next, '2026-10-19')[0].status, 'Refreshing');
});

test('bad habits are never picked', () => {
  assert.equal(nextRefreshCandidate([auto('x', { habitType: 'bad' })], '2026-10-18'), null);
});

test('marking a habit Automatically stamps the date it was added', () => {
  const prev = [{ id: 'a', status: 'Most Days' }];
  const next = stampAutoStatusChanges(prev, [{ id: 'a', status: 'Automatically' }], '2026-10-18');
  assert.equal(next[0].autoSince, '2026-10-18');
  assert.equal(next[0].autoSinceHow, 'marked');
});

test('moving the rotation habit off Refreshing by hand frees the slot', () => {
  const prev = [{ id: 'a', status: 'Refreshing', refreshStartedAt: '2026-10-01' }];
  const next = stampAutoStatusChanges(prev, [{ ...prev[0], status: 'Most Days' }], '2026-10-18');
  assert.equal(next[0].refreshStartedAt, undefined);
});

test('unchanged statuses and new habits are left alone', () => {
  const prev = [{ id: 'a', status: 'Automatically' }];
  const same = [{ id: 'a', status: 'Automatically', name: 'x' }, { id: 'n', status: 'Automatically' }];
  assert.equal(stampAutoStatusChanges(prev, same, '2026-10-18'), same);
});

test('moving into Refreshing stamps refreshingSince', () => {
  const prev = [{ id: 'a', status: 'Most Days', refreshingSince: '2026-01-02' }];
  const next = stampAutoStatusChanges(prev, [{ ...prev[0], status: 'Refreshing' }], '2026-10-18');
  assert.equal(next[0].refreshingSince, '2026-10-18');
  // Staying on Refreshing keeps the date it went in.
  const again = stampAutoStatusChanges(next, [{ ...next[0], name: 'renamed' }], '2026-10-20');
  assert.equal(again[0].refreshingSince, '2026-10-18');
});

test('a stale marker on a habit moved off Refreshing elsewhere is cleared', () => {
  const habits = [{ id: 'b', status: 'Most Days', refreshStartedAt: '2026-10-01' }];
  assert.equal(advanceAutoRefresh(habits, '2026-10-18')[0].refreshStartedAt, undefined);
});

test('refreshQueue lists the whole rotation in order, #1 = nextRefreshCandidate', () => {
  const habits = [
    auto('a', { autoSince: '2026-09-01' }), auto('b'), auto('c', { autoSince: '2026-08-01' }),
    auto('bad', { habitType: 'bad' }), auto('today', { autoSince: '2026-10-18' }),
    { id: 'off', status: 'Most Days' },
  ];
  assert.deepEqual(refreshQueue(habits, '2026-10-18').map(h => h.id), ['b', 'c', 'a']);
  assert.equal(nextRefreshCandidate(habits, '2026-10-18').id, 'b');
});

test('projected start dates: from the out habit\'s return, then every 60 days', () => {
  const out = { id: 'o', status: 'Refreshing', refreshStartedAt: '2026-08-19' };
  const habits = [out, auto('a'), auto('b'), auto('c')];
  const q = refreshQueue(habits, '2026-10-01');
  assert.deepEqual(projectedRefreshStarts(habits, q, '2026-10-01'), ['2026-10-18', '2026-12-17', '2027-02-15']);
  // Nothing out → the next one goes today.
  const none = [auto('a'), auto('b')];
  assert.deepEqual(projectedRefreshStarts(none, refreshQueue(none, '2026-10-01'), '2026-10-01'), ['2026-10-01', '2026-11-30']);
});

test('made-next and Wave 2 placement beat the date order', () => {
  const habits = [
    auto('old', { autoSince: '2026-01-01' }), auto('mid', { autoSince: '2026-05-01' }),
    auto('w', { autoSince: '2026-09-01', refreshWave2: true, refreshOrder: 1 }),
    auto('n', { autoSince: '2026-10-01', refreshNext: true, refreshOrder: 0 }),
  ];
  assert.deepEqual(refreshQueue(habits, '2026-12-01').map(h => h.id), ['n', 'w', 'old', 'mid']);
  // …and the rotation follows it.
  assert.equal(advanceAutoRefresh(habits, '2026-12-01').find(h => h.status === 'Refreshing').id, 'n');
});

test('+ Wave 2 keeps #1 pinned and puts the habit at the end of Wave 2', () => {
  const habits = [auto('a'), auto('b'), auto('c'), auto('d')];
  const q = refreshQueue(habits, null);
  const ids = refreshWave2Seam(q, 'd');
  assert.deepEqual(ids, ['a', 'd', 'b', 'c']);
  const placed = placeRefreshQueue(habits, ids, ['d']);
  assert.deepEqual(refreshQueue(placed, null).map(h => h.id), ['a', 'd', 'b', 'c']);
  assert.equal(placed.find(h => h.id === 'a').refreshNext, true);
  assert.equal(refreshWave2Seam(q, 'a'), null);
});

test('going out to refresh, or leaving Automatically, drops the placement', () => {
  const habits = [auto('n', { refreshNext: true, refreshOrder: 0 }), auto('w', { refreshWave2: true, refreshOrder: 1 })];
  const out = advanceAutoRefresh(habits, '2026-12-01').find(h => h.id === 'n');
  assert.deepEqual([out.status, out.refreshNext, out.refreshOrder], ['Refreshing', undefined, undefined]);
  const demoted = stampAutoStatusChanges(habits, [habits[0], { ...habits[1], status: 'Most Days' }], '2026-12-01');
  assert.equal(demoted[1].refreshWave2, undefined);
  assert.equal(demoted[1].refreshOrder, undefined);
});
