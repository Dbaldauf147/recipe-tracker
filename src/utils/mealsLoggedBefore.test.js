import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mealsLoggedBefore } from './mealsLoggedBefore.js';

test('nobody is behind on their first day', () => {
  const meal = { entries: [{ id: 'a', mealSlot: 'lunch' }] };
  assert.equal(mealsLoggedBefore(undefined, '2026-06-10'), false);
  assert.equal(mealsLoggedBefore({ '2026-06-10': meal }, '2026-06-10'), false);
  assert.equal(mealsLoggedBefore({ '2026-06-11': meal }, '2026-06-10'), false);
  assert.equal(mealsLoggedBefore({ '2026-06-09': { entries: [] }, '2026-06-08': null }, '2026-06-10'), false);
});

test('an earlier day with a meal or a skip counts', () => {
  assert.equal(mealsLoggedBefore({ '2026-01-02': { entries: [{ id: 'a' }] } }, '2026-06-10'), true);
  assert.equal(mealsLoggedBefore({ '2026-06-09': { skippedMeals: ['lunch'] } }, '2026-06-10'), true);
  assert.equal(mealsLoggedBefore({ '2026-06-09': { daySkipped: true } }, '2026-06-10'), true);
});
