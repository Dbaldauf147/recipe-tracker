import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MARKERS, formatValue, judge, loggedYears, waistToHeight, parseEntry } from './biomarkers.js';

const m = Object.fromEntries(MARKERS.map(x => [x.key, x]));
const level = (key, entry) => judge(m[key], entry)?.level;

test('each target is judged at its edges', () => {
  const cases = [
    ['glucose', 'glucose', { 69: 'standard', 70: 'optimal', 85: 'optimal', 86: 'standard', 99: 'standard', 100: 'off' }],
    ['triglycerides', 'triglycerides', { 60: 'optimal', 79: 'optimal', 80: 'standard', 149: 'standard', 150: 'off' }],
    ['hdl', 'hdl', { 40: 'off', 41: 'standard', 49: 'standard', 50: 'optimal', 90: 'optimal', 91: 'standard' }],
    ['waist', 'waist', { 39.5: 'optimal', 40: 'off' }],
  ];
  for (const [key, field, expected] of cases) {
    for (const [v, want] of Object.entries(expected)) {
      assert.equal(level(key, { [field]: Number(v) }), want, `${key} ${v}`);
    }
  }
});

test('blood pressure needs both numbers under target, and flags low readings', () => {
  const bp = (systolic, diastolic) => level('bloodPressure', { systolic, diastolic });
  assert.equal(bp(110, 70), 'optimal');
  assert.equal(bp(119, 79), 'optimal');
  assert.equal(bp(120, 70), 'off');
  assert.equal(bp(110, 80), 'off');
  assert.equal(judge(m.bloodPressure, { systolic: 85, diastolic: 55 }).label, 'Low');
  assert.equal(formatValue(m.bloodPressure, { systolic: 118, diastolic: 76 }), '118/76');
});

test('a marker that was not measured has no value and no verdict', () => {
  assert.equal(judge(m.glucose, {}), null);
  assert.equal(formatValue(m.glucose, undefined), null);
  assert.equal(judge(m.bloodPressure, { systolic: 118 }), null);
});

test('loggedYears is newest first and skips empty years', () => {
  assert.deepEqual(loggedYears({ 2024: { hdl: 50 }, 2026: { hdl: 55 }, 2025: {} }), ['2026', '2024']);
  assert.deepEqual(loggedYears(null), []);
});

test('waistToHeight needs both measurements', () => {
  assert.equal(waistToHeight(34, { heightFt: 5, heightIn: 10 }), 0.49);
  assert.equal(waistToHeight(34, {}), null);
  assert.equal(waistToHeight(undefined, { heightFt: 5 }), null);
});

test('parseEntry leaves out blanks and catches typos', () => {
  assert.deepEqual(parseEntry({ glucose: '82', hdl: ' ', waist: '33.5' }), { entry: { glucose: 82, waist: 33.5 }, errors: {} });
  assert.ok(parseEntry({ glucose: '8' }).errors.glucose);
  assert.ok(parseEntry({ hdl: 'abc' }).errors.hdl);
  assert.ok(parseEntry({ systolic: '118' }).errors.diastolic);
  assert.ok(parseEntry({ diastolic: '76' }).errors.systolic);
  assert.ok(parseEntry({ systolic: '76', diastolic: '118' }).errors.systolic);
});
