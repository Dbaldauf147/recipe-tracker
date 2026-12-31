import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTravelDay, isTravelDay, toggleEatingOutMeal, trackMeal } from './dayMarks.js';
import { mealStatsForDay } from './mealsTracked.js';

const D = '2026-11-25';

test('day marks: travel is a no-op when already in that state', () => {
  const log = { [D]: { entries: [] } };
  assert.equal(setTravelDay(log, D, false), log);
  assert.equal(setTravelDay({}, D, false)[D], undefined);
  const on = setTravelDay(log, D, true);
  assert.equal(setTravelDay(on, D, true), on);
});

test('day marks: un-skipped on the website, the day stops reading as travel', () => {
  assert.equal(isTravelDay({ travelDay: true, daySkipped: false }), false);
  assert.equal(isTravelDay({ daySkipped: true }), false);
  // ...and turning travel on again takes.
  const out = setTravelDay({ [D]: { entries: [], travelDay: true, daySkipped: false } }, D, true);
  assert.equal(isTravelDay(out[D]), true);
});

test('day marks: travel marks all three meals eating out and takes over what was there', () => {
  const day = {
    entries: [{ id: 'a', mealSlot: 'lunch' }, { id: 'b', mealSlot: 'dinner', autoSuggested: true }, { id: 's', mealSlot: 'snack' }],
    skippedMeals: ['breakfast'], eatingOutMeals: ['dinner'], cookRecipes: ['chili'],
  };
  const log = { [D]: day };
  const on = setTravelDay(log, D, true);
  assert.deepEqual(on[D].eatingOutMeals, ['breakfast', 'lunch', 'dinner']);
  assert.deepEqual(on[D].entries.map((e) => e.id), ['s']);
  assert.deepEqual(on[D].skippedMeals, []);
  assert.deepEqual(on[D].cookRecipes, ['chili']);
  assert.deepEqual(mealStatsForDay(on[D]), { tracked: 3, ateOut: 3 });
  assert.equal(log[D], day); // input untouched
  assert.equal(day.entries.length, 3);

  // Un-marking puts the day back, plus anything added meanwhile, once each.
  on[D].entries.push({ id: 'new', mealSlot: 'lunch' }, { id: 'a', mealSlot: 'lunch' });
  const off = setTravelDay(on, D, false);
  assert.deepEqual(off[D].entries.map((e) => e.id), ['a', 'b', 's', 'new']);
  assert.deepEqual(off[D].eatingOutMeals, ['dinner']);
  assert.deepEqual(off[D].skippedMeals, ['breakfast']);
  assert.equal(off[D].travelPrev, null);
});

test('day marks: a day with nothing on it still becomes three meals out', () => {
  const on = setTravelDay({}, D, true);
  assert.deepEqual(mealStatsForDay(on[D]), { tracked: 3, ateOut: 3 });
  assert.deepEqual(mealStatsForDay(setTravelDay(on, D, false)[D]), { tracked: 0, ateOut: 0 });
});

test('day marks: meals held by a day un-skipped elsewhere are not lost on re-marking', () => {
  const on = setTravelDay({ [D]: { entries: [{ id: 'a', mealSlot: 'lunch' }] } }, D, true);
  const unskipped = { [D]: { ...on[D], daySkipped: false } };
  const off = setTravelDay(setTravelDay(unskipped, D, true), D, false);
  assert.deepEqual(off[D].entries.map((e) => e.id), ['a']);
  assert.deepEqual(off[D].eatingOutMeals, []);
});

test('day marks: one meal of a travel day can be tracked after all', () => {
  const day = {
    entries: [{ id: 'a', mealSlot: 'lunch' }, { id: 'b', mealSlot: 'dinner' }],
    skippedMeals: ['breakfast'],
  };
  const on = setTravelDay({ [D]: day }, D, true);
  const one = toggleEatingOutMeal(on, D, 'lunch');
  assert.equal(isTravelDay(one[D]), false);
  assert.equal(one[D].daySkipped, false);
  assert.deepEqual(one[D].eatingOutMeals, ['breakfast', 'dinner']);
  assert.deepEqual(one[D].entries.map((e) => e.id), ['a']);
  assert.deepEqual(mealStatsForDay(one[D]), { tracked: 3, ateOut: 2 });
  // The next meal brings its own plan back; a skip doesn't return in its place.
  const two = toggleEatingOutMeal(toggleEatingOutMeal(one, D, 'dinner'), D, 'breakfast');
  assert.deepEqual(two[D].entries.map((e) => e.id).sort(), ['a', 'b']);
  assert.deepEqual(two[D].eatingOutMeals, []);
  assert.deepEqual(two[D].skippedMeals, []);
  // Travel on and off again puts each meal back once.
  const back = setTravelDay(setTravelDay(one, D, true), D, false);
  assert.deepEqual(back[D].entries.map((e) => e.id).sort(), ['a', 'b']);
});

test('day marks: a travel meal missing from the eating-out list still overrides', () => {
  const day = { entries: [], daySkipped: true, travelDay: true, eatingOutMeals: ['lunch', 'dinner'] };
  const out = toggleEatingOutMeal({ [D]: day }, D, 'breakfast');
  assert.equal(out[D].daySkipped, false);
  assert.deepEqual(out[D].eatingOutMeals, ['lunch', 'dinner']);
});

test('day marks: a new meal replaces what travel had taken off the slot', () => {
  const on = setTravelDay({ [D]: { entries: [{ id: 'a', mealSlot: 'lunch' }] } }, D, true);
  const day = trackMeal(on[D], 'lunch');
  assert.deepEqual(day.entries, []);
  assert.deepEqual(day.travelPrev.entries, []);
  assert.deepEqual(day.eatingOutMeals, ['breakfast', 'dinner']);
  // Not a main meal, not marked, or a day that is just not tracked: untouched.
  assert.equal(trackMeal(on[D], 'snack'), on[D]);
  const off = { entries: [], daySkipped: true };
  assert.equal(trackMeal(off, 'lunch'), off);
  assert.equal(trackMeal(undefined, 'lunch'), undefined);
});
