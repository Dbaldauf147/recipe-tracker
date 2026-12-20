import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedDates, overlayDates, refreshLocalFromRemote, mealsMissingFrom, applyMissingMeals, describeMissingMeals } from './dailyLogMerge.js';

const meal = (id, slot = 'dinner') => ({ id, mealSlot: slot, type: 'recipe', recipeName: id });

test('changedDates: only the days that actually differ', () => {
  const prev = { a: { entries: [meal('x')] }, b: { entries: [] }, c: { entries: [meal('y')] } };
  const next = { a: { entries: [meal('x')] }, b: { entries: [meal('z')] }, d: { entries: [] } };
  assert.deepEqual(changedDates(prev, next), ['b', 'c', 'd']);
  assert.deepEqual(changedDates(prev, prev), []);
  assert.deepEqual(changedDates(null, { a: {} }), ['a']);
});

test('overlayDates: replaces and removes only the given dates', () => {
  const base = { a: 1, b: 2, c: 3 };
  assert.deepEqual(overlayDates(base, { a: 9 }, ['a', 'c']), { a: 9, b: 2 });
  assert.deepEqual(base, { a: 1, b: 2, c: 3 }, 'base is not mutated');
});

// The bug: a tab holding an old copy of the week saved it whole, erasing the
// meals another device logged after that copy was taken.
test('a stale copy no longer erases meals logged elsewhere', () => {
  const staleTab = { '2026-12-14': { entries: [] }, '2026-12-15': { entries: [] } };
  const server = {
    '2026-12-14': { entries: [meal('lunch-from-phone', 'lunch')] },
    '2026-12-15': { entries: [meal('dinner-from-phone')] },
  };
  // The stale tab adds one meal on the 14th.
  const edited = { ...staleTab, '2026-12-16': { entries: [meal('big-egg', 'breakfast')] } };
  const dates = changedDates(staleTab, edited);
  assert.deepEqual(dates, ['2026-12-16']);
  const written = overlayDates(server, edited, dates);
  assert.equal(written['2026-12-14'].entries[0].id, 'lunch-from-phone');
  assert.equal(written['2026-12-15'].entries[0].id, 'dinner-from-phone');
  assert.equal(written['2026-12-16'].entries[0].id, 'big-egg');
});

test('refreshLocalFromRemote: server wins except on unsaved dates and local-only days', () => {
  const local = { a: { entries: [meal('old')] }, b: { entries: [meal('unsaved')] }, c: { entries: [meal('local-only')] } };
  const remote = { a: { entries: [meal('new')] }, b: { entries: [] } };
  const out = refreshLocalFromRemote(local, remote, ['b']);
  assert.equal(out.a.entries[0].id, 'new');
  assert.equal(out.b.entries[0].id, 'unsaved');
  assert.equal(out.c.entries[0].id, 'local-only');
});

test('refreshLocalFromRemote: an unsaved day deletion stays deleted', () => {
  const out = refreshLocalFromRemote({}, { a: { entries: [meal('x')] } }, ['a']);
  assert.equal(out.a, undefined);
});

test('restore: brings back meals lost from a day that still has others', () => {
  const backup = {
    '2026-12-14': { entries: [meal('oats', 'breakfast'), meal('salmoncado', 'lunch')] },
    '2026-12-15': { entries: [meal('meatballs')], skippedMeals: ['lunch'] },
  };
  const current = { '2026-12-14': { entries: [meal('big-egg')] } };
  const missing = mealsMissingFrom(current, backup);
  assert.deepEqual(missing.dates, ['2026-12-14', '2026-12-15']);
  assert.equal(missing.entryCount, 3);
  const out = applyMissingMeals(current, backup, missing);
  assert.deepEqual(out['2026-12-14'].entries.map(e => e.id), ['big-egg', 'oats', 'salmoncado']);
  assert.deepEqual(out['2026-12-15'].skippedMeals, ['lunch'], 'a whole missing day keeps its skips');
  assert.deepEqual(describeMissingMeals(missing)[0], { date: '2026-12-14', whole: false, names: ['oats', 'salmoncado'] });
});

test('restore: nothing to add when every backup meal is present; never removes', () => {
  const backup = { d: { entries: [meal('a')] } };
  const current = { d: { entries: [meal('a'), meal('new')] }, e: { entries: [meal('x')] } };
  const missing = mealsMissingFrom(current, backup);
  assert.equal(missing.entryCount, 0);
  assert.deepEqual(applyMissingMeals(current, backup, missing), current);
});

test('restore: auto-suggested entries are not added to a day that has meals', () => {
  const backup = { d: { entries: [{ ...meal('auto'), autoSuggested: true }, meal('real', 'lunch')] } };
  const current = { d: { entries: [meal('other')] } };
  assert.deepEqual(mealsMissingFrom(current, backup).byDate.d.entries.map(e => e.id), ['real']);
});
