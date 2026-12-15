import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestionCacheKey, readCachedSuggestions, writeCachedSuggestions, CACHE_TTL_MS } from '../../lib/suggestionCache.js';

const recipe = { title: 'Sweet Potato Chili', ingredients: [{ quantity: '1', measurement: 'cup', ingredient: 'bone broth' }], instructions: 'Simmer 30 min.', cuisine: 'American' };

test('key ignores case and whitespace but tracks recipe content', () => {
  const k = suggestionCacheKey(recipe);
  assert.equal(k, suggestionCacheKey({ ...recipe, title: '  sweet  potato chili ' }));
  assert.notEqual(k, suggestionCacheKey({ ...recipe, title: 'Turkey Chili' }));
  assert.notEqual(k, suggestionCacheKey({ ...recipe, ingredients: [...recipe.ingredients, { quantity: '1', measurement: '', ingredient: 'lime' }] }));
  assert.notEqual(k, suggestionCacheKey({ ...recipe, cuisine: 'Mexican' }));
  assert.match(k, /^suggest-[0-9a-f]{40}$/);
});

test('key only depends on the first 500 chars of instructions, like the prompt', () => {
  const long = 'x'.repeat(500);
  assert.equal(suggestionCacheKey({ ...recipe, instructions: long + 'A' }), suggestionCacheKey({ ...recipe, instructions: long + 'B' }));
});

function fakeDb() {
  const store = new Map();
  return { store, collection: () => ({ doc: (id) => ({
    get: async () => ({ exists: store.has(id), data: () => store.get(id) }),
    set: async (v) => { store.set(id, v); },
  }) }) };
}

test('read returns a fresh entry, ignores an expired one', async () => {
  const db = fakeDb();
  await writeCachedSuggestions(db, 'k', { tips: ['a'] }, 1000);
  assert.deepEqual(await readCachedSuggestions(db, 'k', 2000), { tips: ['a'] });
  assert.equal(await readCachedSuggestions(db, 'k', 1000 + CACHE_TTL_MS + 1), null);
  assert.equal(await readCachedSuggestions(db, 'missing', 2000), null);
});

test('a broken Firestore never throws', async () => {
  const broken = { collection: () => { throw new Error('no creds'); } };
  assert.equal(await readCachedSuggestions(broken, 'k'), null);
  await writeCachedSuggestions(broken, 'k', {});
});

test('a hung Firestore times out instead of blocking', async () => {
  const hung = { collection: () => ({ doc: () => ({ get: () => new Promise(() => {}), set: () => new Promise(() => {}) }) }) };
  const t = Date.now();
  assert.equal(await readCachedSuggestions(hung, 'k'), null);
  await writeCachedSuggestions(hung, 'k', {});
  assert.ok(Date.now() - t < 4000);
});
