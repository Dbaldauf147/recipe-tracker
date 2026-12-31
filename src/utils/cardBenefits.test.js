import { test } from 'node:test';
import assert from 'node:assert/strict';
import { benefitNote, benefitYear, cardBenefitGoal } from './cardBenefits.js';
import { parseDate } from './weekGoals.js';

const B = { card: 'Chase Sapphire Reserve', name: 'Dining', period: 'annual', used: 0, full: 0, total: 1, done: false, covered: false, by: '2027-12-31', lastUsed: null, renewsOn: null };

test('a week across New Year follows today, then the year it ended in', () => {
  const week = parseDate('2026-12-27');
  assert.deepEqual(['2026-12-31', '2027-01-01', '2027-03-01'].map(d => benefitYear(week, d)), [2026, 2027, 2027]);
  assert.equal(benefitYear(parseDate('2026-12-20'), '2027-03-01'), 2026);
});

test('every Chase benefit counts the same, and other cards are left out', () => {
  const goal = cardBenefitGoal([
    { ...B, name: 'Lyft', period: 'monthly', used: 3, full: 3, total: 12, done: false, by: '2027-04-30' },
    { ...B, name: 'Lounge', used: 1, full: 1, done: true, lastUsed: '2027-02-03' },
    B,
    { ...B, card: 'Amex Gold', name: 'Uber' },
  ]);
  assert.deepEqual([goal.pct, goal.complete, goal.count, goal.todo], [41, 1, 3, 2]);
  assert.deepEqual(goal.items.map(i => i.name), ['Lyft', 'Dining', 'Lounge']);
  assert.equal(cardBenefitGoal([]), null);
  assert.equal(cardBenefitGoal([{ ...B, card: 'Amex' }]), null);
});

test('each benefit says where it stands', () => {
  assert.equal(benefitNote(B), 'Use by Dec 31');
  assert.equal(benefitNote({ ...B, used: 0.4 }), '40% used · Use by Dec 31');
  assert.equal(benefitNote({ ...B, renewsOn: '2027-02-15' }), 'Renews Feb 15');
  assert.equal(benefitNote({ ...B, done: true, lastUsed: '2027-02-03' }), 'Used Feb 3');
  assert.equal(benefitNote({ ...B, done: true, covered: true, renewsOn: '2029-12-31' }), 'Covered until Dec 31, 2029');
  assert.equal(benefitNote({ ...B, period: 'monthly', full: 3, total: 12, by: '2027-04-30' }), '3 of 12 months · Use by Apr 30');
  assert.equal(benefitNote({ ...B, period: 'monthly', full: 4, total: 12, done: true }), '4 of 12 months · This month is used');
  assert.equal(benefitNote({ ...B, by: null }), 'Not used');
});
