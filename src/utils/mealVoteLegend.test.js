import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMealVoteEmail, renderMealVoteAmp } from '../../lib/mealVoteEmail.js';

const ballotWith = (...verdicts) => ({
  weekOf: '2026-12-27',
  options: {
    breakfast: verdicts.map((joanne, i) => ({ id: `b${i}`, title: `Meal ${joanne || 'plain'}`, ...(joanne ? { joanne } : {}) })),
    'lunch-dinner': [{ id: 'l1', title: 'Tacos' }],
  },
  voters: {},
  votes: {},
});
const voter = { id: 'v0', name: 'Dan', email: 'd@x.co', token: 't' };
const render = (ballot) => {
  const args = { base: 'https://p.co', uid: 'u', ballot, voter };
  return { ...renderMealVoteEmail(args), amp: renderMealVoteAmp(args) };
};
const count = (s, part) => s.split(part).length - 1;

test('Joanne\'s view is said once, in a legend above the meals, and shown on each meal', () => {
  const m = render(ballotWith('yes', 'yes', 'no', ''));
  for (const html of [m.html, m.amp]) {
    assert.equal(count(html, 'Joanne likes'), 1);
    assert.equal(count(html, 'Joanne: not a fan'), 1);
    assert.ok(html.indexOf('Joanne likes') < html.indexOf('Breakfast'));
    assert.equal(count(html, '✓&nbsp;Meal yes'), 2);
    assert.equal(count(html, '✕&nbsp;Meal no'), 1);
    assert.match(html, />Meal plain</);
  }
  // Plain text has no colour to key, so it still says it per meal.
  assert.match(m.text, /1\. Meal yes \(Joanne likes it\)/);
});

test('the legend lists only the views on show, and goes away with none', () => {
  const ok = render(ballotWith('ok'));
  const none = render(ballotWith(''));
  for (const html of [ok.html, ok.amp]) {
    assert.match(html, /Joanne: it&#39;s OK/);
    assert.doesNotMatch(html, /Joanne likes|not a fan/);
  }
  for (const html of [none.html, none.amp]) assert.doesNotMatch(html.slice(html.indexOf('<body>') + 1), /Joanne/);
});
