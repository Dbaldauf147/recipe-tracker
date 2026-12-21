import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldSuggestVisited } from './visitedSuggestion.js';

test('suggests once a want-to-try spot has any score of mine', () => {
  assert.equal(shouldSuggestVisited('want-to-try', { food: 4 }), true);
  assert.equal(shouldSuggestVisited('want-to-try', { food: null, vibe: 1 }), true);
});

test('no suggestion without a real score', () => {
  assert.equal(shouldSuggestVisited('want-to-try', {}), false);
  assert.equal(shouldSuggestVisited('want-to-try', null), false);
  assert.equal(shouldSuggestVisited('want-to-try', { food: null, vibe: 0, x: '5' }), false);
});

test('no suggestion when the spot is not want-to-try', () => {
  assert.equal(shouldSuggestVisited('visited', { food: 5 }), false);
  assert.equal(shouldSuggestVisited('hold-off', { food: 5 }), false);
  assert.equal(shouldSuggestVisited(undefined, { food: 5 }), false);
});
