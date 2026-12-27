import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyLogSync } from './dailyLogSyncCore.js';
import { WEIGHT_KEY, WEIGHT_PENDING_KEY, weightsToMap, mapToWeights, overlayPendingWeights, reloadShownWeights } from './weightLogCore.js';

const w = (date, weight) => ({ date, weight });

function setup(server, local) {
  const m = new Map([[WEIGHT_KEY, JSON.stringify(local)]]);
  const timers = [];
  const sync = createDailyLogSync({
    logKey: WEIGHT_KEY, pendingKey: WEIGHT_PENDING_KEY,
    decode: weightsToMap, encode: mapToWeights, toServer: mapToWeights,
    storage: { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) },
    load: async () => { if (server.down) throw new Error('offline'); return weightsToMap(server.log); },
    save: async (_uid, log) => { server.log = log; },
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  const edit = (prev, next) => sync.record(weightsToMap(prev), weightsToMap(next), 'u');
  return { sync, edit, timers, local: () => JSON.parse(m.get(WEIGHT_KEY)) };
}

test('an edit from a stale page keeps a weigh-in the phone logged since', async () => {
  const stale = [w('2026-12-01', 180)];
  const server = { log: [...stale, w('2026-12-27', 175)] };
  const { sync, edit, local } = setup(server, stale);
  edit(stale, [w('2026-12-01', 181)]);
  await sync.flush('u');
  assert.deepEqual(server.log, [w('2026-12-01', 181), w('2026-12-27', 175)]);
  assert.deepEqual(local(), server.log);
});

test('deleting a weigh-in removes only that date', async () => {
  const rows = [w('2026-12-01', 180), w('2026-12-08', 179)];
  const server = { log: [...rows, w('2026-12-27', 175)] };
  const { sync, edit } = setup(server, rows);
  edit(rows, rows.slice(1));
  await sync.flush('u');
  assert.deepEqual(server.log.map(e => e.date), ['2026-12-08', '2026-12-27']);
});

test('a failed save stays queued and lands on retry', async () => {
  const server = { log: [w('2026-12-01', 180)], down: true };
  const { sync, edit } = setup(server, server.log);
  edit(server.log, [...server.log, w('2026-12-27', 175)]);
  await sync.flush('u');
  assert.deepEqual(sync.pendingDates(), ['2026-12-27']);
  server.down = false;
  await sync.flush('u');
  assert.equal(server.log.length, 2);
  assert.deepEqual(sync.pendingDates(), []);
});

test('a server copy does not replace unsaved local dates', () => {
  const remote = [w('2026-12-01', 180), w('2026-12-02', 181)];
  const local = [w('2026-12-01', 170), w('2026-12-27', 175)];
  assert.deepEqual(overlayPendingWeights(remote, local, ['2026-12-02', '2026-12-27']), [w('2026-12-01', 180), w('2026-12-27', 175)]);
  assert.equal(overlayPendingWeights(remote, local, []), remote);
});

test('reloading keeps a half-typed row, and is a no-op when nothing changed', () => {
  const shown = [w('2026-12-27', ''), w('2026-12-01', 180)];
  assert.equal(reloadShownWeights(shown, [w('2026-12-01', 180)]), shown);
  assert.deepEqual(
    reloadShownWeights(shown, [w('2026-12-01', 180), w('2026-12-20', 177)]),
    [w('2026-12-01', 180), w('2026-12-20', 177), w('2026-12-27', '')],
  );
});
