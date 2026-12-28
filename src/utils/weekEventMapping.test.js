// The Week Plan's quick-map popup: which events it offers, and how.
// ⚠️ The PrepDay app has the same suite in src/utils/weekEventMapping.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mappableEvents, HOLIDAY_SOURCE, isEventMapped, shouldOfferMap, slotFromTime, slotFromTitle, normalizeSeenWeeks, withSeenWeek, SEEN_WEEKS_KEPT,
} from './weekEventMapping.js';

// Sun 6 – Sat 12 Dec 2026; "today" is Tue 8th.
const DAYS = ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'];
const TODAY = '2026-12-08';
const at = (date, h, m = 0) => {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(y, mo - 1, d, h, m).getTime();
};
const timed = (date, title, h, m = 0, source = 'Me') =>
  ({ key: `${title}|${at(date, h, m)}`, title, allDay: false, sortAt: at(date, h, m), source });
const allDay = (title, source = 'Me') =>
  ({ key: `${title}|allday`, title, allDay: true, sortAt: 0, source });

test('meal words and times pick the meal', () => {
  assert.equal(slotFromTitle('Brunch w/ Sam'), 'breakfast');
  assert.equal(slotFromTitle('Team lunch'), 'lunch');
  assert.equal(slotFromTitle('Dinner at Nobu'), 'dinner');
  assert.equal(slotFromTitle('Dentist'), null);
  assert.equal(slotFromTime(at(TODAY, 8), false), 'breakfast');
  assert.equal(slotFromTime(at(TODAY, 12, 15), true), 'lunch');
  assert.equal(slotFromTime(at(TODAY, 19), true), 'dinner');
  // A title with nothing about food only counts at the hours people eat.
  assert.equal(slotFromTime(at(TODAY, 10), true), null);
  assert.equal(slotFromTime(at(TODAY, 15, 30), true), null);
});

test('trips: a travel word, or an all-day event over two or more days', () => {
  const trip = allDay('Family visit');
  const byDate = {
    '2026-12-09': [trip, timed('2026-12-09', 'Flight to Denver', 7)],
    '2026-12-10': [trip, allDay('Mom birthday')],
  };
  const got = mappableEvents(byDate, DAYS, TODAY);
  assert.deepEqual(got.map(e => [e.title, e.kind, e.dates]), [
    ['Family visit', 'travel', ['2026-12-09', '2026-12-10']],
    ['Flight to Denver', 'travel', ['2026-12-09']],
  ]);
});

test('meals out: named meals, food words, Rally plans and lunch/dinner-time events', () => {
  const byDate = {
    '2026-12-08': [
      timed('2026-12-08', 'Standup', 10),
      timed('2026-12-08', 'Catch up with Jo', 18, 30),
      timed('2026-12-08', 'Sushi', 14, 30),
    ],
    '2026-12-09': [allDay('Pizza night'), allDay('Bowling', 'Rally'), timed('2026-12-09', 'Brunch', 11)],
  };
  const got = mappableEvents(byDate, DAYS, TODAY);
  assert.deepEqual(got.map(e => [e.title, e.kind, e.slot]), [
    ['Sushi', 'meal', 'lunch'],
    ['Catch up with Jo', 'meal', 'dinner'],
    ['Pizza night', 'meal', 'dinner'],
    ['Bowling', 'meal', 'dinner'],
    ['Brunch', 'meal', 'breakfast'],
  ]);
});

test('past days, election dates and the Prep Day workout calendar are left out', () => {
  const byDate = {
    '2026-12-07': [timed('2026-12-07', 'Dinner with Al', 19)],
    '2026-12-08': [allDay('Election day', 'Vote'), timed('2026-12-08', 'Legs', 18, 0, 'Prep Day')],
  };
  assert.deepEqual(mappableEvents(byDate, DAYS, TODAY), []);
});

test('holidays from Rally are always listed, once, with no best guess', () => {
  const byDate = {
    '2026-12-07': [allDay('Pearl Harbor Day', HOLIDAY_SOURCE)], // already past
    '2026-12-09': [allDay('Holiday Dinner Day', HOLIDAY_SOURCE), allDay('holiday dinner day ', 'Holidays in United States')],
    '2026-12-10': [timed('2026-12-10', 'Sushi', 19), allDay('Hanukkah', HOLIDAY_SOURCE)],
  };
  assert.deepEqual(mappableEvents(byDate, DAYS, TODAY).map(e => [e.title, e.kind, e.slot, e.dates]), [
    ['Holiday Dinner Day', 'holiday', null, ['2026-12-09']],
    ['Hanukkah', 'holiday', null, ['2026-12-10']],
    ['Sushi', 'meal', 'dinner', ['2026-12-10']],
  ]);
});

test('the seen-weeks list stays clean and bounded', () => {
  assert.deepEqual(normalizeSeenWeeks(null), []);
  assert.deepEqual(normalizeSeenWeeks(['2026-12-06', 'x', 4, '2026-11-29', '2026-12-06']), ['2026-11-29', '2026-12-06']);
  const seen = ['2026-11-29'];
  assert.deepEqual(withSeenWeek(seen, '2026-12-06'), ['2026-11-29', '2026-12-06']);
  assert.equal(withSeenWeek(seen, '2026-11-29'), seen);
  const many = Array.from({ length: 40 }, (_, i) => `2026-01-${String(i % 28 + 1).padStart(2, '0')}`);
  assert.ok(normalizeSeenWeeks([...many, '2027-01-03']).length <= SEEN_WEEKS_KEPT);
  assert.equal(normalizeSeenWeeks([...many, '2027-01-03']).at(-1), '2027-01-03');
});

test('the popup opens once per week here; after the phone, only for what is still unmapped', () => {
  const weekKey = '2026-12-27';
  const dinner = { dates: ['2026-12-29'], kind: 'meal', slot: 'dinner' };
  const trip = { dates: ['2026-12-30', '2026-12-31'], kind: 'travel', slot: null };
  const offer = over => shouldOfferMap({ weekKey, events: [dinner, trip], seenHere: [], seenAnywhere: [], dailyLog: {}, ...over });
  const mapped = {
    '2026-12-29': { eatingOutMeals: ['dinner'] },
    '2026-12-30': { travelDay: true, daySkipped: true },
    '2026-12-31': { travelDay: true, daySkipped: true },
  };
  assert.equal(offer(), true);
  assert.equal(offer({ events: [] }), false);
  const holiday = { dates: ['2027-01-01'], kind: 'holiday', slot: null };
  assert.equal(offer({ events: [holiday] }), true);
  assert.equal(offer({ events: [holiday], seenAnywhere: [weekKey] }), false);
  assert.equal(offer({ seenHere: [weekKey] }), false);
  assert.equal(offer({ seenAnywhere: [weekKey] }), true);
  assert.equal(offer({ seenAnywhere: [weekKey], dailyLog: mapped }), false);
  // Half a trip, or another meal that day, is not mapped.
  assert.equal(isEventMapped(trip, { '2026-12-30': { daySkipped: true } }), false);
  assert.equal(isEventMapped(dinner, { '2026-12-29': { eatingOutMeals: ['lunch'] } }), false);
});
