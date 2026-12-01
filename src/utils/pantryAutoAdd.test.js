import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildIngredientEatenMap, ingredientEatenHistory, markPurchased, purchaseHistory, sinceDriver,
} from './pantryAutoAdd.js';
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

test('markPurchased keeps a log of the days an item was marked', () => {
  // Marked once before the log existed: that date becomes the first entry.
  let item = { ingredient: 'brussel sprouts', lastPurchased: '2026-11-20T15:00:00.000Z' };
  assert.deepEqual(purchaseHistory(item), [{ date: '2026-11-20T15:00:00.000Z', via: null }]);

  item = markPurchased(item, 'manual', '2026-11-25T15:00:00.000Z');
  item = markPurchased(item, 'manual', '2026-11-28T15:00:00.000Z');
  item = markPurchased(item, 'reset', '2026-11-28T16:00:00.000Z'); // same day: replaces
  assert.equal(item.lastPurchased, '2026-11-28T16:00:00.000Z');
  assert.equal(item.lastPurchasedVia, 'reset');
  assert.deepEqual(purchaseHistory(item), [
    { date: '2026-11-28T16:00:00.000Z', via: 'reset' },
    { date: '2026-11-25T15:00:00.000Z', via: 'manual' },
    { date: '2026-11-20T15:00:00.000Z', via: null },
  ]);
  assert.equal(purchaseHistory(item, 1).length, 1);
  assert.deepEqual(purchaseHistory({ ingredient: 'kiwi' }), []);
});

test('markPurchased caps the log', () => {
  let item = { ingredient: 'pear' };
  for (let d = 1; d <= 40; d++) item = markPurchased(item, 'manual', new Date(2026, 0, d, 12).toISOString());
  assert.equal(item.purchaseLog.length, 30);
  assert.equal(item.purchaseLog.at(-1).date, item.lastPurchased);
});

test('a bought snack must be checked off as done before a new one is auto-added', async () => {
  const { markPurchased, setFinished, findTopSnack, unfinishedItems, weeklyAutoPicks } = await import('./pantryAutoAdd.js');
  const now = new Date('2026-12-01T12:00:00Z');
  const old = '2026-08-01T12:00:00Z';
  const kefir = markPurchased({ ingredient: 'kefir' }, 'reset', '2026-11-28T12:00:00Z');
  const venison = { ingredient: 'venison sticks', lastPurchased: old };
  assert.equal(kefir.onHand, true);
  assert.deepEqual(unfinishedItems([kefir, venison]).map(i => i.ingredient), ['kefir']);
  assert.equal(findTopSnack([kefir, venison], new Map(), now), null);
  assert.deepEqual(weeklyAutoPicks({ snacks: [kefir, venison], fruit: [{ ingredient: 'pear' }], eatenMap: new Map(), now }), ['pear']);

  const done = setFinished(kefir, true, '2026-11-30T12:00:00Z');
  assert.equal(done.onHand, undefined);
  assert.equal(done.finishedAt, '2026-11-30T12:00:00Z');
  assert.equal(findTopSnack([done, venison], new Map(), now)?.ingredient, 'venison sticks');
  // Unchecking puts it back on hand.
  assert.equal(setFinished(done, false).onHand, true);
  // Adding a name to the widget isn't buying it.
  assert.equal(markPurchased({ ingredient: 'popcorn' }, 'added').onHand, undefined);
});
