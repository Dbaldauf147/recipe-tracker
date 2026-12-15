import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDateCell, classifyValueCell, parseBadHabitPaste } from './badHabitImport.js';

const TODAY = new Date(2026, 11, 15);

test('reads the date formats Excel copies out', () => {
  assert.equal(parseDateCell('1/5/2025'), '2025-01-05');
  assert.equal(parseDateCell('01/05/25'), '2025-01-05');
  assert.equal(parseDateCell('2025-01-05'), '2025-01-05');
  assert.equal(parseDateCell('2025/1/5'), '2025-01-05');
  assert.equal(parseDateCell('1/5/2025 0:00'), '2025-01-05');
  assert.equal(parseDateCell('Jan 5, 2025'), '2025-01-05');
  assert.equal(parseDateCell('Sunday, January 5, 2025'), '2025-01-05');
  assert.equal(parseDateCell('45662'), '2025-01-05'); // unformatted Excel serial
  assert.equal(parseDateCell('2/30/2025'), null);
  assert.equal(parseDateCell('3'), null);
  assert.equal(parseDateCell('Date'), null);
  assert.equal(parseDateCell(''), null);
});

test('classifies value cells', () => {
  for (const v of ['Yes', 'y', 'X', 'TRUE', '1', '3', '✅', 'slipped']) assert.equal(classifyValueCell(v), 'slip', v);
  for (const v of ['No', 'n', 'FALSE', '0', '-', 'clean']) assert.equal(classifyValueCell(v), 'clean', v);
  assert.equal(classifyValueCell('  '), 'blank');
  assert.equal(classifyValueCell('maybe'), 'unknown');
});

test('a single column of dates is a list of slips', () => {
  const r = parseBadHabitPaste('Dates\n1/3/2025\n1/9/2025\n1/3/2025\n', TODAY);
  assert.equal(r.mode, 'list');
  assert.deepEqual(r.slips, ['2025-01-03', '2025-01-09']);
  assert.deepEqual(r.clean, []);
  assert.equal(r.skippedRows, 1);
  assert.equal(r.firstKey, '2025-01-03');
});

test('date + value columns: yes/count is a slip, no/0/blank is clean', () => {
  const text = [
    'Day\tDate\tSmoked',
    'Fri\t1/3/2025\tYes',
    'Sat\t1/4/2025\tNo',
    'Sun\t1/5/2025\t2',
    'Mon\t1/6/2025\t',
    'Tue\t1/7/2025\t0',
    'Wed\t1/8/2025\tmaybe',
    'Total\t\t2',
  ].join('\r\n');
  const r = parseBadHabitPaste(text, TODAY);
  assert.equal(r.mode, 'values');
  assert.deepEqual(r.slips, ['2025-01-03', '2025-01-05']);
  assert.deepEqual(r.clean, ['2025-01-04', '2025-01-06', '2025-01-07']);
  assert.deepEqual(r.unknown, [['maybe', 1]]);
  assert.equal(r.skippedRows, 2);
  assert.equal(r.firstKey, '2025-01-03');
  assert.equal(r.lastKey, '2025-01-07'); // the unreadable row isn't counted either way
});

test('a day listed twice is a slip if either row says so', () => {
  const r = parseBadHabitPaste('1/3/2025\tNo\n1/3/2025\tYes', TODAY);
  assert.deepEqual(r.slips, ['2025-01-03']);
  assert.deepEqual(r.clean, []);
});

test('future dates are left out and counted', () => {
  const r = parseBadHabitPaste('12/14/2026\n12/16/2026', TODAY);
  assert.deepEqual(r.slips, ['2026-12-14']);
  assert.equal(r.future, 1);
});

test('nothing usable → empty result, no throw', () => {
  assert.deepEqual(parseBadHabitPaste('', TODAY).slips, []);
  const r = parseBadHabitPaste('hello\nworld', TODAY);
  assert.equal(r.mode, null);
  assert.equal(r.skippedRows, 2);
});
