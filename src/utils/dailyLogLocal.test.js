import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyLogLocal, newestDays, DAILY_LOG_KEY } from './dailyLogLocal.js';
import { createDailyLogSync, PENDING_KEY } from './dailyLogSyncCore.js';

/** localStorage with a size limit, like the real one. */
function smallStorage(limit) {
  const m = new Map();
  return {
    limit,
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem(k, v) {
      let used = String(v).length;
      for (const [key, val] of m) if (key !== k) used += val.length;
      if (used > this.limit) throw new Error('QuotaExceededError');
      m.set(k, String(v));
    },
    removeItem: k => { m.delete(k); },
  };
}
const day = (n) => new Date(Date.UTC(2024, 0, 1 + n)).toISOString().slice(0, 10);
const bigLog = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [day(i), { entries: [{ id: `m${i}`, mealSlot: 'lunch', note: 'x'.repeat(80) }] }]));
const onDisk = (s) => JSON.parse(s.getItem(DAILY_LOG_KEY));

test('a log that fits is simply on disk', () => {
  const s = smallStorage(1e6);
  const local = createDailyLogLocal(s, { headroom: 100 });
  local.write(bigLog(10));
  assert.deepEqual(onDisk(s), bigLog(10));
  assert.deepEqual(local.read(), bigLog(10));
});

test('a log too big for the disk still reads back whole; the disk keeps the newest days', () => {
  const s = smallStorage(20_000);
  const local = createDailyLogLocal(s, { headroom: 1000 });
  const log = bigLog(700);
  local.write(log);
  assert.deepEqual(local.read(), log);
  const disk = onDisk(s);
  assert.ok(disk[day(699)] && !disk[day(0)]);
  assert.ok(JSON.stringify(disk).length <= 19_000, 'leaves headroom');
});

test('unsaved days stay on disk however old they are', () => {
  const s = smallStorage(20_000);
  const local = createDailyLogLocal(s, { headroom: 1000 });
  local.write(bigLog(700), [day(3)]);
  assert.ok(onDisk(s)[day(3)]);
  assert.deepEqual(Object.keys(newestDays(bigLog(10), 0, [day(3)])), [day(3)]);
});

test('another tab and another account', () => {
  const s = smallStorage(20_000);
  const local = createDailyLogLocal(s, { headroom: 1000 });
  local.write(bigLog(700));
  s.setItem(DAILY_LOG_KEY, JSON.stringify({ [day(699)]: { entries: [], daySkipped: true } }));
  local.absorbDisk();
  assert.equal(local.read()[day(699)].daySkipped, true);
  assert.ok(local.read()[day(0)]);
  s.removeItem(DAILY_LOG_KEY);
  local.forget();
  assert.deepEqual(local.read(), {});
});

test('with the disk full, an edit is seen at once, reaches the server, and loses nothing', async () => {
  const s = smallStorage(20_000);
  const local = createDailyLogLocal(s, { headroom: 1000 });
  let server = bigLog(700);
  const sync = createDailyLogSync({
    storage: s, local, setTimer: () => 0, clearTimer: () => {},
    load: async () => structuredClone(server),
    save: async (_u, log) => { server = structuredClone(log); },
  });
  local.write(server);
  const next = { ...local.read(), [day(699)]: { entries: [], daySkipped: true, travelDay: true } };
  sync.record(local.read(), next, null);
  assert.equal(local.read()[day(699)].travelDay, true);
  assert.equal(Object.keys(local.read()).length, 700);
  await sync.flush('u');
  assert.equal(server[day(699)].travelDay, true);
  assert.equal(Object.keys(server).length, 700);
  assert.equal(s.getItem(PENDING_KEY), null);
});
