import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chartRangeDates, weekRangeLabel, splitPlanned, uniqueSeries, planKey, WEEK_RANGE } from './chartRange.js';

const TODAY = '2026-12-28'; // a Monday

test('the week range is the Sun–Sat week the table shows, across a year end', () => {
  const d = chartRangeDates(WEEK_RANGE, TODAY, '2026-12-27');
  assert.equal(d.length, 7);
  assert.equal(d[0], '2026-12-27');
  assert.equal(d[6], '2027-01-02');
});

test('the week range follows the table to another week', () => {
  assert.equal(chartRangeDates(WEEK_RANGE, TODAY, '2027-01-03')[0], '2027-01-03');
});

test('a day-count range still ends today', () => {
  const d = chartRangeDates(7, TODAY, '2027-01-03');
  assert.deepEqual([d.length, d[0], d[6]], [7, '2026-12-22', TODAY]);
});

test('the label only says "This week" for the current week', () => {
  assert.equal(weekRangeLabel('2026-12-27', TODAY), 'This week');
  assert.equal(weekRangeLabel('2027-01-03', TODAY), 'Week of 1/3');
});

test('future values move to the plan series, joined at today', () => {
  const rows = [
    { dateStr: '2026-12-27', cal: 10 },
    { dateStr: TODAY, cal: 44 },
    { dateStr: '2026-12-29', cal: 24 },
  ];
  const [past, today, future] = splitPlanned(rows, ['cal'], TODAY);
  assert.deepEqual([past.cal, past[planKey('cal')]], [10, undefined]);
  assert.deepEqual([today.cal, today[planKey('cal')]], [44, 44]);
  assert.deepEqual([future.cal, future[planKey('cal')]], [null, 24]);
});

test('no future days means no plan series', () => {
  const rows = [{ dateStr: TODAY, cal: 44 }];
  assert.equal(splitPlanned(rows, ['cal'], TODAY), rows);
});

test('the tooltip lists today once, not once per series', () => {
  const out = uniqueSeries([
    { dataKey: 'cal', value: 44 }, { dataKey: planKey('cal'), value: 44 }, { dataKey: 'fat', value: null },
  ]);
  assert.deepEqual(out.map(p => p.dataKey), ['cal']);
});
