import test from 'node:test';
import assert from 'node:assert/strict';
import { eventListBounds, collectPages, indexSyncedEvents } from './calendarEventList.js';

const kindOf = (ev) => ev.kind;
const at = (id, dateTime, created, kind = 'sauna') => ({ id, created, kind, start: { dateTime } });

test('the listing covers the last evening in winter and summer', () => {
  const winter = eventListBounds('2026-11-20', '2026-12-26');
  assert.ok(Date.parse('2026-12-26T23:59:00-05:00') < Date.parse(winter.timeMax));
  const summer = eventListBounds('2026-06-01', '2026-07-04');
  assert.ok(Date.parse('2026-07-04T23:59:00-04:00') < Date.parse(summer.timeMax));
});

test('the bound rolls over month and year ends', () => {
  assert.equal(eventListBounds('2026-12-01', '2026-12-31').timeMax, '2027-01-01T12:00:00Z');
});

test('collectPages follows every page token', async () => {
  const pages = { '': { items: [1], nextPageToken: 'a' }, a: { nextPageToken: 'b' }, b: { items: [2] } };
  assert.deepEqual(await collectPages(async (t) => pages[t]), [1, 2]);
});

test('duplicates keep the oldest event whatever order they arrive in', () => {
  const a = at('a', '2026-12-26T19:15:00-05:00', '2026-12-13T00:00:00Z');
  const b = at('b', '2026-12-26T19:15:00-05:00', '2026-12-14T00:00:00Z');
  const c = at('c', '2026-12-26T18:00:00-05:00', '2026-12-15T00:00:00Z', 'weights');
  const { existing, duplicates } = indexSyncedEvents([c, b, a], { windowEnd: '2026-12-26', kindOf });
  assert.equal(existing.get('2026-12-26|sauna').id, 'a');
  assert.equal(existing.get('2026-12-26|weights').id, 'c');
  assert.deepEqual(duplicates.map(e => e.id), ['b']);
});

test('events past the window are neither kept nor deleted', () => {
  const ev = at('x', '2026-12-27T06:00:00-05:00', '2026-12-13T00:00:00Z');
  const { existing, duplicates } = indexSyncedEvents([ev, ev], { windowEnd: '2026-12-26', kindOf });
  assert.equal(existing.size, 0);
  assert.equal(duplicates.length, 0);
});
