import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchSuggestions, recipeMatchesSearch, matchingIngredient } from './recipeSearch.js';

const recipes = [
  { id: 'a', title: 'Chicken Tacos', ingredients: [{ ingredient: 'Ground Chicken' }] },
  { id: 'b', title: 'Lettuce Wraps', ingredients: [{ ingredient: 'ground chicken' }, { ingredient: 'lettuce' }] },
  { id: 'c', title: 'Bowl of Chicken Soup', ingredients: [] },
  { id: 'd', title: 'Asian Meatballs', ingredients: ['Ground chicken', 'ginger'] },
  { id: 'e', title: 'Salmoncado', ingredients: [{ ingredient: 'salmon' }] },
  { id: 'f', title: 'No ingredients' },
];

test('title matches come before ingredient matches', () => {
  const out = searchSuggestions(recipes, 'chicken');
  assert.deepEqual(out.map(s => s.recipe.id), ['a', 'c', 'd', 'b']);
  assert.equal(out[0].ingredient, null);
  assert.equal(out[2].ingredient, 'Ground chicken');
});

test('ingredient-only query finds meals by ingredient', () => {
  const out = searchSuggestions(recipes, '  Ground Chicken ');
  assert.deepEqual(out.map(s => s.recipe.id), ['d', 'a', 'b']);
  assert.ok(out.every(s => s.ingredient));
});

test('empty query and limit', () => {
  assert.deepEqual(searchSuggestions(recipes, '  '), []);
  assert.equal(searchSuggestions(recipes, 'chicken', 2).length, 2);
});

test('recipeMatchesSearch and matchingIngredient', () => {
  assert.equal(recipeMatchesSearch(recipes[1], 'ground chicken'), true);
  assert.equal(recipeMatchesSearch(recipes[4], 'chicken'), false);
  assert.equal(recipeMatchesSearch(recipes[5], 'beef'), false);
  assert.equal(recipeMatchesSearch(recipes[5], ''), true);
  assert.equal(matchingIngredient(recipes[1], 'lett'), 'lettuce');
});
