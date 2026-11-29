import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIngredientEatenMap, ingredientEatenHistory } from './pantryAutoAdd.js';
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
