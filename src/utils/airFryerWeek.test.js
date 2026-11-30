import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekIngredientNames } from '../../lib/airFryerWeek.js';
import { indexRecipesByGuide } from './airFryerRecipes.js';

const recipes = [
  { id: 'a', title: 'Tacos', ingredients: [{ ingredient: 'Chicken thighs' }, { ingredient: 'Tortillas' }] },
  { id: 'b', title: 'Salmon bowl', ingredients: [{ ingredient: 'salmon fillet' }, { ingredient: 'chicken thighs' }] },
  { id: 'c', title: 'Not this week', ingredients: [{ ingredient: 'Broccoli' }] },
  { id: 'd', title: 'Deleted', ingredients: [{ ingredient: 'Shrimp' }] },
];

test('weekIngredientNames returns only planned, non-deleted ingredient names, de-duplicated', () => {
  assert.deepEqual(
    weekIngredientNames(['a', 'b', 'd'], recipes, ['d']),
    ['Chicken thighs', 'Tortillas', 'salmon fillet'],
  );
});

test('weekIngredientNames tolerates missing or malformed data', () => {
  assert.deepEqual(weekIngredientNames(undefined, recipes), []);
  assert.deepEqual(weekIngredientNames(['a'], null), []);
  assert.deepEqual(weekIngredientNames(['x'], [null, { id: 'x', ingredients: 'nope' }]), []);
});

test('the names light up the matching guide rows the way the share page matches them', () => {
  const rows = [{ name: 'Chicken thighs (bone-in)' }, { name: 'Salmon fillet' }, { name: 'Broccoli' }];
  const names = weekIngredientNames(['a', 'b'], recipes);
  const idx = indexRecipesByGuide(rows, [{ id: 'week', ingredients: names.map(ingredient => ({ ingredient })) }], new Set(['week']));
  const lit = Object.keys(idx).filter(k => idx[k].weekRecipes.length > 0).sort();
  assert.deepEqual(lit, ['chicken thighs (bone-in)', 'salmon fillet']);
});
