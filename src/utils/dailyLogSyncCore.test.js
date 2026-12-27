import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyLogSync, DAILY_LOG_KEY, PENDING_KEY } from './dailyLogSyncCore.js';

const meal = (id, slot = 'dinner') => ({ id, mealSlot: slot, type: 'recipe', recipeName: id });

function memStorage(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
    json: k => (m.has(k) ? JSON.parse(m.get(k)) : undefined),
  };
}

function fakeServer(initial = {}) {
  const s = { log: structuredClone(initial), failNext: 0, saves: 0 };
  s.load = async () => {
    if (s.failNext > 0) { s.failNext--; throw new Error('offline'); }
    return structuredClone(s.log);
  };
  s.save = async (_uid, log) => { s.saves++; s.log = structuredClone(log); };
  return s;
}

function setup(server, storage) {
  const timers = [];
  const sync = createDailyLogSync({
    storage,
    load: server.load,
    save: server.save,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
  });
  return { sync, timers };
}

test('an edit from a stale copy saves only its own day', async () => {
  // The server has meals the phone logged after this tab loaded its copy.
  const server = fakeServer({
    '2026-12-13': { entries: [meal('turkey-chili', 'lunch')] },
    '2026-12-15': { entries: [meal('salmon')] },
  });
  const storage = memStorage({ [DAILY_LOG_KEY]: {} });
  const { sync } = setup(server, storage);

  const staleCopy = {};
  const edited = { '2026-12-14': { entries: [meal('big-egg-breakfast')] } };
  sync.record(staleCopy, edited, 'u1');
  await sync.flush('u1');

  assert.deepEqual(Object.keys(server.log).sort(), ['2026-12-13', '2026-12-14', '2026-12-15']);
  assert.equal(server.log['2026-12-13'].entries[0].id, 'turkey-chili');
  assert.equal(server.log['2026-12-15'].entries[0].id, 'salmon');
  assert.equal(storage.json(PENDING_KEY), undefined, 'queue empty after the save lands');
  // And this browser's copy now has the phone's meals too.
  assert.equal(storage.json(DAILY_LOG_KEY)['2026-12-13'].entries[0].id, 'turkey-chili');
});

test('a failed save stays queued and lands on retry', async () => {
  const server = fakeServer({});
  server.failNext = 1;
  const storage = memStorage();
  const { sync, timers } = setup(server, storage);

  sync.record({}, { '2026-12-16': { entries: [meal('meatballs')] } }, 'u1');
  await sync.flush('u1');
  assert.deepEqual(storage.json(PENDING_KEY), ['2026-12-16'], 'still queued after failure');
  assert.equal(server.saves, 0);

  const retry = timers.find(t => t.ms >= 5000);
  assert.ok(retry, 'a retry is scheduled');
  retry.fn();
  await sync.flush('u1');
  assert.equal(server.log['2026-12-16'].entries[0].id, 'meatballs');
  assert.equal(storage.json(PENDING_KEY), undefined);
});

test('the queue survives a reload (a new engine over the same storage)', async () => {
  const server = fakeServer({ '2026-12-13': { entries: [meal('oats', 'breakfast')] } });
  server.failNext = 1;
  const storage = memStorage();
  setup(server, storage).sync.record({}, { '2026-12-17': { entries: [meal('wrap', 'lunch')] } }, 'u1');
  await new Promise(r => setTimeout(r, 0));

  const reloaded = setup(server, storage).sync;
  assert.deepEqual(reloaded.pendingDates(), ['2026-12-17']);
  await reloaded.flush('u1');
  assert.equal(server.log['2026-12-17'].entries[0].id, 'wrap');
  assert.equal(server.log['2026-12-13'].entries[0].id, 'oats');
});

test('deleting a meal deletes it on the server without touching other days', async () => {
  const server = fakeServer({
    '2026-12-14': { entries: [meal('a'), meal('b', 'lunch')] },
    '2026-12-15': { entries: [meal('c')] },
  });
  const storage = memStorage({ [DAILY_LOG_KEY]: server.log });
  const { sync } = setup(server, storage);
  const prev = storage.json(DAILY_LOG_KEY);
  const next = { ...prev, '2026-12-14': { entries: [meal('b', 'lunch')] } };
  sync.record(prev, next, 'u1');
  await sync.flush('u1');
  assert.deepEqual(server.log['2026-12-14'].entries.map(e => e.id), ['b']);
  assert.deepEqual(server.log['2026-12-15'].entries.map(e => e.id), ['c']);
});

test('an edit made while a save is in flight is not dropped', async () => {
  const server = fakeServer({});
  let release;
  const gate = new Promise(r => { release = r; });
  const realSave = server.save;
  let first = true;
  server.save = async (uid, log) => { if (first) { first = false; await gate; } return realSave(uid, log); };
  const storage = memStorage();
  const { sync } = setup(server, storage);

  sync.record({}, { d1: { entries: [meal('one')] } }, 'u1');
  const local1 = storage.json(DAILY_LOG_KEY);
  // Edit the same day again before the first write returns.
  sync.record(local1, { d1: { entries: [meal('one'), meal('two', 'lunch')] } }, 'u1');
  release();
  await sync.flush('u1');
  await sync.flush('u1');
  assert.deepEqual(server.log.d1.entries.map(e => e.id), ['one', 'two']);
  assert.deepEqual(sync.pendingDates(), []);
});

test('nothing recorded when nothing changed', () => {
  const storage = memStorage();
  const { sync } = setup(fakeServer(), storage);
  const log = { d: { entries: [meal('x')] } };
  assert.deepEqual(sync.record(log, { ...log }, 'u1'), []);
  assert.equal(storage.json(PENDING_KEY), undefined);
});

test('per-ingredient nutrition is not sent to the server', async () => {
  const server = fakeServer({});
  const { sync } = setup(server, memStorage());
  sync.record({}, { d: { entries: [{ ...meal('x'), nutritionPerIngredient: [{ big: 1 }] }] } }, 'u1');
  await sync.flush('u1');
  assert.equal(server.log.d.entries[0].nutritionPerIngredient, undefined);
});

test('a flush with nothing queued does not block later saves', async () => {
  // Track Meals flushes once on load, usually with an empty queue. That run
  // finished synchronously and left the engine believing it was still going.
  const server = fakeServer({});
  const { sync } = setup(server, memStorage());
  await sync.flush('u');
  sync.record({}, { '2026-12-27': { entries: [meal('a')] } }, 'u');
  await sync.flush('u');
  assert.equal(server.saves, 1);
  assert.deepEqual(sync.pendingDates(), []);
});
