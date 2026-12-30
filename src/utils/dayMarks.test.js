import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTravelDay, isTravelDay } from './dayMarks.js';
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
