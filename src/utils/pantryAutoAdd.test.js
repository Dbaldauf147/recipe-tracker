import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIngredientEatenMap, ingredientEatenHistory, sinceDriver } from './pantryAutoAdd.js';
import { lookupEatenDate } from './eatenMatch.js';

const recipes = { r1: { title: 'Cherry Smoothie', ingredients: [{ ingredient: 'frozen cherries' }, { ingredient: 'banana' }] } };
const getRecipe = id => recipes[id];

const log = {
  '2026-11-10': { entries: [{ type: 'recipe', recipeId: 'r1', recipeName: 'Cherry Smoothie' }] },
  '2026-11-20': { entries: [
    { type: 'custom_meal', recipeName: 'Yogurt bowl', ingredientNutrition: [{ ingredient: 'Cherries' }, { ingredient: 'greek yogurt' }] },
    { type: 'recipe', recipeId: 'r1' }, // no stored name: falls back to the recipe's title
    { type: 'recipe', recipeId: 'r1', recipeName: 'Cherry Smoothie' }, // same meal twice in a day
  ] },
  '2026-11-24': { entries: [
    { type: 'custom', ingredientName: 'Frozen Cherries', mealSlot: 'snack' },
    { type: 'custom', ingredientName: 'dried cherries' },
  ] },
  '2026-11-25': { entries: [{ type: 'custom', ingredientName: 'pear' }] },
};

test('a food logged by itself counts as eaten', () => {
  const map = buildIngredientEatenMap(getRecipe, log);
  assert.equal(lookupEatenDate('cherries', map), '2026-11-24');
  assert.equal(lookupEatenDate('pear', map), '2026-11-25');
  assert.equal(lookupEatenDate('banana(s)', map), '2026-11-20');
});

test('history lists the days and meals, newest first', () => {
  assert.deepEqual(ingredientEatenHistory('cherries', getRecipe, { log }), [
    { date: '2026-11-24', meals: [{ name: 'Frozen Cherries', solo: true }] },
    { date: '2026-11-20', meals: [{ name: 'Yogurt bowl', solo: false }, { name: 'Cherry Smoothie', solo: false }] },
    { date: '2026-11-10', meals: [{ name: 'Cherry Smoothie', solo: false }] },
  ]);
});

test('history honours the limit and is empty for food never logged', () => {
  assert.equal(ingredientEatenHistory('cherries', getRecipe, { log, limit: 1 }).length, 1);
  assert.deepEqual(ingredientEatenHistory('kiwi', getRecipe, { log }), []);
  assert.deepEqual(ingredientEatenHistory('cherries', getRecipe, { log: null }), []);
});

test('sinceDriver names whichever date the Since number counts from', () => {
  const map = buildIngredientEatenMap(getRecipe, log); // cherries eaten 2026-11-24
  assert.deepEqual(sinceDriver({ ingredient: 'cherries' }, map),
    { source: 'eaten', date: '2026-11-24', eaten: '2026-11-24', purchased: null, via: null });
  // Marked bought after it was last eaten: that's what Since counts from.
  const bought = { ingredient: 'cherries', lastPurchased: '2026-11-29T10:00:00.000Z', lastPurchasedVia: 'reset' };
  assert.deepEqual(sinceDriver(bought, map),
    { source: 'purchased', date: bought.lastPurchased, eaten: '2026-11-24', purchased: bought.lastPurchased, via: 'reset' });
  // Marked bought before it was last eaten: the meal wins.
  assert.equal(sinceDriver({ ingredient: 'cherries', lastPurchased: '2026-11-01T10:00:00.000Z' }, map).source, 'eaten');
  assert.deepEqual(sinceDriver({ ingredient: 'kiwi' }, map),
    { source: null, date: null, eaten: null, purchased: null, via: null });
});
