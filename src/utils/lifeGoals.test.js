import test from 'node:test';
import assert from 'node:assert/strict';
import { GOAL_AREAS, STARTER_GOALS, lifeGoalList, lifeGoals, lifeNumber, withLog } from './lifeGoals.js';
import { goalStatusText, goalValueText, summarizeGoals, weekStartOf } from './goals.js';
import { goalPeriods } from './goalPeriods.js';

const TODAY = '2026-12-30';
const summary = (saved, area, day) => {
  const { defs, data, targets } = lifeGoals(saved, area, TODAY);
  const s = summarizeGoals(weekStartOf(day), data, targets, defs);
  return { ...s, data, row: k => s.rows.find(r => r.def.key === k) };
};

test('a tab starts with its own goals, and an emptied one stays empty', () => {
  assert.deepEqual(lifeGoalList({}, 'finance'), STARTER_GOALS.finance);
  assert.deepEqual(lifeGoalList({ goals: { finance: [] } }, 'finance'), []);
});

test('nothing logged yet is not a string of misses', () => {
  const s = summary({}, 'relationships', TODAY);
  assert.equal(s.rows.length, STARTER_GOALS.relationships.length);
  assert.ok(s.rows.every(r => r.actual == null && r.monthRate == null));
});

test('once the tab is in use, a week without an entry is a miss', () => {
  let saved = withLog({}, 'date-night', '2026-12-08', 1);
  saved = withLog(saved, 'date-night', '2026-12-22', 1);
  const s = summary(saved, 'relationships', TODAY);
  const { met, weeks } = s.row('date-night').monthRate;
  assert.deepEqual([met, weeks], [2, 3]);
  assert.deepEqual([s.row('call-family').monthRate.met, s.row('call-family').monthRate.weeks], [0, 3]);
  assert.equal(s.row('date-night').actual, 0);
});

test('a goal added later is not judged on the weeks before it', () => {
  const saved = withLog({ goals: { finance: [
    ...STARTER_GOALS.finance, { id: 'new', name: 'Pay the card', type: 'save', target: 50, since: '2026-12-15' },
  ] } }, 'no-spend', '2026-11-03', 1);
  const s = summary(saved, 'finance', TODAY);
  assert.equal(s.row('new').monthRate.weeks, 2);
  assert.equal(s.row('no-spend').monthRate.weeks, 8);
  // December counts from the week it was added.
  assert.equal(goalPeriods(s.row('new').def, 'month', weekStartOf(TODAY), s.data)[10].value, null);
});

test('dollars: totals, wording, and a limit in a week with nothing entered', () => {
  let saved = withLog({}, 'save-money', '2026-12-21', 1200.5);
  saved = withLog(saved, 'extras', '2026-12-22', 80);
  saved = withLog(saved, 'extras', '2026-12-24', 45.25);
  const s = summary(saved, 'finance', '2026-12-21');
  assert.equal(goalValueText(s.row('save-money').def, 1200.5, 100), '$1,200.50 / $100');
  assert.deepEqual([s.row('extras').actual, s.row('extras').met, goalStatusText(s.row('extras'))], [125.25, false, '$25.25 over']);
  const now = summary(saved, 'finance', TODAY);
  assert.equal(now.row('extras').actual, null);
  assert.equal(now.row('save-money').actual, 0);
});

test('clearing a day removes it, and typed amounts are cleaned up', () => {
  assert.deepEqual(withLog(withLog({}, 'a', TODAY, 5), 'a', TODAY, 0).logs.a, {});
  assert.deepEqual(['$1,250.456', '0', '', 'abc', '-5'].map(t => lifeNumber(t)), [1250.46, 0, null, null, null]);
});

test('every hand-logged tab has goals to start with, and no two share an id', () => {
  const areas = GOAL_AREAS.map(a => a.key).filter(k => k !== 'health' && k !== 'work'); // those two read their figures
  assert.deepEqual(Object.keys(STARTER_GOALS).sort(), [...areas].sort());
  // Entries are saved by goal id alone, whichever tab it's in.
  const ids = areas.flatMap(a => lifeGoalList({}, a).map(g => g.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(areas.every(a => lifeGoalList({}, a).length > 0));
});
