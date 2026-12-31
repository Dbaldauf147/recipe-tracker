import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeVegServings, isVegetable } from './vegServings.js';

test('lentils and beans count, dried ones by their cooked weight', () => {
  assert.equal(computeVegServings('lentils_green', 160), 2);
  assert.equal(computeVegServings('lentils_green_dried', 160), 5);
  assert.equal(computeVegServings('black beans', 80), 1);
  for (const n of ['chickpeas/garbanzo beans', 'Kidney Beans (canned)', 'split peas_dried', 'black-eyed peas', 'boiled lentils']) {
    assert.equal(isVegetable(n), true, n);
  }
});

test('things made from pulses, and other beans, do not', () => {
  for (const n of ['lentil pasta', 'chickpea flour', 'black bean sauce', 'soybean oil', 'coffee beans', 'vanilla bean', 'pea protein', 'jelly beans']) {
    assert.equal(computeVegServings(n, 100), 0, n);
  }
});

test('"pea" is a word, not part of one', () => {
  for (const n of ['pear', 'peaches', 'peanut butter', 'peanuts', 'pearl couscous', 'pepperoni']) assert.equal(isVegetable(n), false, n);
  for (const n of ['peas', 'green peas', 'snap peas']) assert.equal(isVegetable(n), true, n);
});

test('vegetables still count however they are written; dried herbs still do not', () => {
  for (const n of ['bell pepper(s)', 'sweet potato(s)', 'carrots_baby', 'tomatoes', 'potatoes', 'brussel sprouts', 'Brussels sprouts',
    'radishes', 'collard greens', 'green beans', 'beets_pickled', 'shiitake mushrooms', 'ginger root', 'scallions', 'arugula', 'broccolini', 'regular shallot', 'bean sprouts', 'zucchini', 'asparagus', 'leeks', 'chives']) {
    assert.equal(isVegetable(n), true, n);
  }
  for (const n of ['thyme_dried', 'garlic powder', 'tomato paste', 'garlic bread', 'water', 'pistachios', '', null]) assert.equal(isVegetable(n), false, String(n));
  assert.equal(computeVegServings('green beans', 80), 1);
});
