import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdScreenWakeLock } from './screenWakeLock.js';

const tick = () => new Promise(r => setTimeout(r, 0));

function fakeEnv() {
  const docListeners = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener: (t, f) => { docListeners[t] = f; },
    removeEventListener: (t) => { delete docListeners[t]; },
  };
  const locks = [];
  const nav = {
    wakeLock: {
      request: async () => {
        const ls = {};
        const l = {
          released: false,
          addEventListener: (t, f) => { ls[t] = f; },
          release: async () => { if (!l.released) { l.released = true; ls.release?.(); } },
          // What the browser does when the page is hidden.
          systemRelease: () => { l.released = true; ls.release?.(); },
        };
        locks.push(l);
        return l;
      },
    },
  };
  return { doc, nav, locks, docListeners };
}

test('takes a lock and releases it when let go', async () => {
  const { doc, nav, locks } = fakeEnv();
  const release = holdScreenWakeLock(nav, doc);
  await tick();
  assert.equal(locks.length, 1);
  release();
  await tick();
  assert.equal(locks[0].released, true);
  assert.equal(locks.length, 1, 'no re-acquire after the caller lets go');
});

test('re-acquires after the browser drops the lock on hide/show', async () => {
  const { doc, nav, locks, docListeners } = fakeEnv();
  const release = holdScreenWakeLock(nav, doc);
  await tick();
  doc.visibilityState = 'hidden';
  locks[0].systemRelease();
  await tick();
  assert.equal(locks.length, 1, 'no request while hidden');
  doc.visibilityState = 'visible';
  docListeners.visibilitychange();
  await tick();
  assert.equal(locks.length, 2);
  assert.equal(locks[1].released, false);
  release();
  assert.equal(docListeners.visibilitychange, undefined);
});

test('a lock that resolves after release is released immediately', async () => {
  const { doc, nav, locks } = fakeEnv();
  const release = holdScreenWakeLock(nav, doc);
  release();
  await tick();
  await tick();
  assert.ok(locks.every(l => l.released));
});

test('no Wake Lock API is a no-op', () => {
  const release = holdScreenWakeLock({}, undefined);
  assert.doesNotThrow(release);
});
