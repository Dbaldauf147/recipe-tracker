import test from 'node:test';
import assert from 'node:assert/strict';
import { goalStatusText, goalValueText, summarizeGoals, weekStartOf } from './goals.js';
import { dayCount, kpiText, ptoProgress, workWeekly, workYear } from './workGoals.js';

const TODAY = '2026-09-16'; // a Wednesday
const SUMMARY = {
  year: 2026,
  annual: { target: 1000000, sold: 400000, deals: 3, onPace: 700000, projected: 500000, committed: 100000 },
  coverage: { actual: 1.5, goal: 3.2 },
  weekly: {
    emails: { target: 50, weeks: { '2026-08-17': 55, '2026-08-31': 40, '2026-09-07': 60, '2026-09-14': 12 }, countedAt: 1 },
    newOpps: { target: null, weeks: { '2026-09-14': 1 } },
    coverage: { target: 3.2, weeks: { '2026-09-07': 1.46 } },
  },
  kpis: [],
};
const week = (summary, day) => {
  const { defs, data, targets, unset } = workWeekly(summary, TODAY);
  const s = summarizeGoals(weekStartOf(day), data, targets, defs);
  return { ...s, unset, row: k => s.rows.find(r => r.def.key === k) };
};

test('a Monday-keyed week lands in the Sunday week around it', () => {
  const now = week(SUMMARY, TODAY);
  assert.equal(goalValueText(now.row('emails').def, now.row('emails').actual, 50), '12 / 50 emails');
  assert.equal(goalStatusText(now.row('emails')), '38 to go');
  assert.equal(week(SUMMARY, '2026-09-07').row('emails').met, true);
});

test('weeks nobody counted are left out, not misses', () => {
  const { monthRate, history } = week(SUMMARY, TODAY).row('emails');
  assert.deepEqual([monthRate.met, monthRate.weeks], [2, 3]);
  assert.deepEqual(history.slice(-5), [55, null, 40, 60, 12]);
});

test('a counted zero is a miss', () => {
  const s = { ...SUMMARY, weekly: { ...SUMMARY.weekly, emails: { target: 50, weeks: { '2026-09-07': 0 } } } };
  assert.equal(week(s, '2026-09-07').row('emails').actual, 0);
});

test('this week’s coverage is today’s, to two decimals', () => {
  const r = week(SUMMARY, TODAY).row('coverage');
  assert.equal(goalValueText(r.def, r.actual, r.target), '1.50 / 3.20×');
});

test('a goal with no target there is listed, not judged', () => {
  const s = week(SUMMARY, TODAY);
  assert.deepEqual(s.unset.map(d => d.key), ['newOpps']);
  assert.equal(s.row('newOpps'), undefined);
});

test('the year against its target', () => {
  const y = workYear(SUMMARY);
  assert.deepEqual([y.pct, y.pacePct, y.ahead, y.left, y.projectedPct], [40, 70, -300000, 600000, 50]);
  assert.equal(workYear({ annual: { target: null, sold: 5 } }), null);
  assert.equal(workYear(null), null);
});

test('pipeline figures read as the tracker shows them', () => {
  assert.deepEqual([['pct', 0.305], ['money', 1234.5], ['days', 66.5], ['count', 2.25], ['pct', null]].map(([format, v]) => kpiText({ format }, v)),
    ['31%', '$1,235', '67 days', '2.3 a month', '—']);
});

test('PTO taken against the allowance, with what is booked and the pace', () => {
  const y = { year: 2026, total: 20, taken: 5.5, scheduled: 1, left: 13.5, backup: 5, onPace: 10 };
  const p = ptoProgress(y);
  assert.deepEqual([p.pct, p.bookedPct, p.pacePct, p.ahead], [27.5, 32.5, 50, -4.5]);
  assert.equal(ptoProgress(null), null);
  assert.deepEqual([1, 0, 4.5].map(dayCount), ['1 day', '0 days', '4.5 days']);
});
