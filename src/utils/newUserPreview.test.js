import test from 'node:test';
import assert from 'node:assert/strict';
import { isNewUserPreviewPath, createScopedStorage, previewUser, PREVIEW_PREFIX } from './newUserPreview.js';
import { APP_DEFAULT_KEYS, publicAppDefaults } from '../../lib/newUserDefaults.js';
import { OWNER_EMAIL } from './pageAccess.js';

function fakeStorage(seed = {}) {
  const m = new Map(Object.entries(seed));
  return {
    get length() { return m.size; },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, v),
    removeItem: k => m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

test('only the preview address is the preview', () => {
  for (const p of ['/new-user', '/new-user/', '/new-user.html']) assert.equal(isNewUserPreviewPath(p), true, p);
  for (const p of ['/', '', '/new-users', '/new-user/x', '/cookbook/new-user']) assert.equal(isNewUserPreviewPath(p), false, p);
});

test('scoped storage cannot see, change or clear the real data', () => {
  const real = { 'recipe-tracker-recipes': '[1]', 'sunday-daily-log': '{}' };
  const base = fakeStorage(real);
  const s = createScopedStorage(base, PREVIEW_PREFIX);
  assert.equal(s.getItem('recipe-tracker-recipes'), null);
  assert.equal(s.length, 0);
  s.setItem('recipe-tracker-recipes', '[2]');
  s.setItem('n', 5);
  assert.equal(s.getItem('n'), '5');
  assert.equal(s.length, 2);
  assert.deepEqual([s.key(0), s.key(1), s.key(2)], ['recipe-tracker-recipes', 'n', null]);
  s.removeItem('sunday-daily-log');
  s.clear();
  assert.equal(s.length, 0);
  assert.deepEqual(base.dump(), real);
});

test('the stand-in account has no uid and is never the owner', () => {
  const u = previewUser({ name: '  Sam Lee ' });
  assert.equal(u.uid, null);
  assert.equal(u.displayName, 'Sam Lee');
  assert.notEqual(u.email, OWNER_EMAIL);
  assert.equal(previewUser().displayName, 'New User');
});

test('the public defaults are an allow-list', () => {
  assert.deepEqual(publicAppDefaults({ pageAccess: { history: true }, catLayout: [], secret: 1 }), { pageAccess: { history: true }, catLayout: [] });
  assert.deepEqual(publicAppDefaults(null), {});
  assert.deepEqual(APP_DEFAULT_KEYS, ['pageAccess', 'catLayout']);
});
