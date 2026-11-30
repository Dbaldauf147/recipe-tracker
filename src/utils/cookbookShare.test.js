import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { cookbookShareRoute } from './cookbookShareRoute.js';
import { publicCookbookRecipes, deletedRecipeIds } from '../../lib/cookbookRecipes.js';

test('cookbookShareRoute reads the token and optional recipe id', () => {
  assert.deepEqual(cookbookShareRoute('/cookbook/AbC123xyz'), { token: 'AbC123xyz', recipeId: '' });
  assert.deepEqual(cookbookShareRoute('/cookbook/AbC123xyz/'), { token: 'AbC123xyz', recipeId: '' });
  assert.deepEqual(
    cookbookShareRoute('/cookbook/AbC123xyz/1b2c-3d4e_5'),
    { token: 'AbC123xyz', recipeId: '1b2c-3d4e_5' },
  );
  assert.deepEqual(cookbookShareRoute('/', '?cookbook=AbC123xyz'), { token: 'AbC123xyz', recipeId: '' });
});

test('cookbookShareRoute forgives trailing junk and rejects other paths', () => {
  for (const tail of ['**', '.', ')', '%20']) {
    assert.equal(cookbookShareRoute(`/cookbook/AbC123xyz${tail}`).token, 'AbC123xyz', tail);
  }
  assert.deepEqual(cookbookShareRoute('/cookbook'), { token: '', recipeId: '' });
  assert.equal(cookbookShareRoute('/'), null);
  assert.equal(cookbookShareRoute('/cookbooks/AbC123xyz'), null);
  assert.equal(cookbookShareRoute('/air-fryer/AbC123xyz'), null);
});

test('publicCookbookRecipes keeps only allow-listed fields', () => {
  const [r] = publicCookbookRecipes([{
    id: 'a', title: 'Chili', category: 'lunch-dinner', servings: 4,
    ingredients: [{ quantity: '1', measurement: 'lb', ingredient: 'beef', secretNote: 'x' }, { ingredient: '' }],
    instructions: 'Brown\nSimmer', goalRatings: { a: 1 }, likedBy: ['uid1'], weeklyServings: 3,
  }]);
  assert.deepEqual(Object.keys(r).sort(), [
    'category', 'cookTime', 'cuisine', 'id', 'ingredients', 'instructions',
    'mealType', 'prepTime', 'servings', 'sourceUrl', 'title',
  ]);
  assert.equal(r.servings, '4');
  assert.deepEqual(r.ingredients, [{ quantity: '1', measurement: 'lb', ingredient: 'beef', notes: '' }]);
});

test('publicCookbookRecipes drops deleted, retired, untitled and duplicate recipes, and sorts', () => {
  const out = publicCookbookRecipes([
    { id: '1', title: 'zucchini bread' },
    { id: '2', title: 'Apple pie' },
    { id: '3', title: 'Gone' },
    { id: '4', title: 'Old', frequency: 'retired' },
    { id: '5', title: '' },
    { id: '2', title: 'Apple pie again' },
    { id: '6', title: 'Rare one', frequency: 'rare' },
    null,
  ], deletedRecipeIds({ deletedRecipeIds: ['3'] }));
  assert.deepEqual(out.map(r => r.title), ['Apple pie', 'Rare one', 'zucchini bread']);
});

test('publicCookbookRecipes refuses non-http source urls', () => {
  const [a, b] = publicCookbookRecipes([
    { id: 'a', title: 'A', sourceUrl: 'javascript:alert(1)' },
    { id: 'b', title: 'B', sourceUrl: 'https://example.com/r' },
  ]);
  assert.equal(a.sourceUrl, '');
  assert.equal(b.sourceUrl, 'https://example.com/r');
});

test('deletedRecipeIds reads both tombstone fields', () => {
  assert.deepEqual(
    deletedRecipeIds({ deletedRecipeIds: ['a', ''], deletedRecipes: [{ id: 'b' }, {}] }),
    ['a', 'b'],
  );
  assert.deepEqual(deletedRecipeIds(undefined), []);
});

test('attachPhotoVersions marks only recipes that have a photo', async () => {
  const { attachPhotoVersions } = await import('../../lib/cookbookRecipes.js');
  const out = attachPhotoVersions([{ id: 'a' }, { id: 'b' }], new Map([['a', 1700000000000], ['zzz', 5]]));
  assert.deepEqual(out, [{ id: 'a', photo: 1700000000000 }, { id: 'b' }]);
  assert.deepEqual(attachPhotoVersions([{ id: 'a' }], { a: 0 }), [{ id: 'a', photo: 1 }]);
});

test('decodePhotoDataUrl accepts image data urls only', async () => {
  const { decodePhotoDataUrl } = await import('../../lib/cookbookRecipes.js');
  const jpeg = decodePhotoDataUrl('data:image/jpeg;base64,' + Buffer.from('hello').toString('base64'));
  assert.equal(jpeg.type, 'image/jpeg');
  assert.equal(jpeg.bytes.toString(), 'hello');
  assert.equal(decodePhotoDataUrl('data:text/html;base64,PGI+'), null);
  assert.equal(decodePhotoDataUrl('data:image/svg+xml;base64,PHN2Zz4='), null);
  assert.equal(decodePhotoDataUrl('https://example.com/x.jpg'), null);
  assert.equal(decodePhotoDataUrl(undefined), null);
});
