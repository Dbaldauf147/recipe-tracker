import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEvent, applyThreshold, minutesSinceMidnight, cleanApp, cleanTz, dateKeyIn, shiftDateKey, summarizeScreenTime, summarizeUsageWeek, renderScreenTimeEmail,
  fmtMinutes, MAX_SESSION_SECONDS,
} from '../../lib/screenTime.js';

// Screen time logged by Shortcuts automations (api/screen-time.js). Lives in
// lib/ beside the other server code; tested from here because `npm test` only
// globs src/**/*.test.js.

const ET = 'America/New_York';
const at = (iso) => Date.parse(iso);

test('open starts the clock; close credits the gap to the day it started', () => {
  const opened = applyEvent(undefined, 'open', at('2026-12-19T15:00:00Z'), ET);
  assert.deepEqual(opened, { openAt: at('2026-12-19T15:00:00Z'), credit: null });

  const closed = applyEvent(opened.openAt, 'close', at('2026-12-19T15:12:30Z'), ET);
  assert.deepEqual(closed, { openAt: null, credit: { dateKey: '2026-12-19', seconds: 750 } });
});

test('a session across midnight counts toward the day it began, in the given zone', () => {
  // 23:50 ET on the 19th is 04:50Z on the 20th.
  const r = applyEvent(at('2026-12-20T04:50:00Z'), 'close', at('2026-12-20T05:20:00Z'), ET);
  assert.equal(r.credit.dateKey, '2026-12-19');
  assert.equal(r.credit.seconds, 1800);
});

test('close with no open, a negative gap or an implausibly long one credits nothing', () => {
  const now = at('2026-12-19T15:00:00Z');
  assert.deepEqual(applyEvent(undefined, 'close', now, ET), { openAt: null, credit: null });
  assert.deepEqual(applyEvent(null, 'close', now, ET), { openAt: null, credit: null });
  assert.deepEqual(applyEvent(now + 1000, 'close', now, ET), { openAt: null, credit: null });
  assert.deepEqual(applyEvent(now - (MAX_SESSION_SECONDS + 1) * 1000, 'close', now, ET), { openAt: null, credit: null });
  assert.equal(applyEvent(now - MAX_SESSION_SECONDS * 1000, 'close', now, ET).credit.seconds, MAX_SESSION_SECONDS);
});

test('unknown events throw', () => {
  assert.throws(() => applyEvent(undefined, 'pause', 0, ET));
});

test('app and zone are sanitised', () => {
  assert.equal(cleanApp(undefined), 'instagram');
  assert.equal(cleanApp(' TikTok '), 'tiktok');
  assert.equal(cleanApp('a.b'), null);
  assert.equal(cleanApp('x'.repeat(33)), null);
  assert.equal(cleanTz('America/Los_Angeles'), 'America/Los_Angeles');
  assert.equal(cleanTz('Not/AZone'), ET);
  assert.equal(cleanTz(''), ET);
});

test('date keys', () => {
  assert.equal(dateKeyIn(at('2026-12-20T03:00:00Z'), ET), '2026-12-19');
  assert.equal(shiftDateKey('2026-03-01', 1), '2026-02-28');
  assert.equal(shiftDateKey('2026-12-31', -1), '2027-01-01');
});

test('averages only count days since tracking began', () => {
  // Tracking started 3 days ago; the empty week before must not drag the average down.
  const days = {
    '2026-12-17': { instagram: 30 * 60 },
    '2026-12-18': { instagram: 60 * 60 },
    '2026-12-19': { instagram: 45 * 60 },
  };
  const s = summarizeScreenTime(days, '2026-12-19');
  assert.equal(s.today, 45);
  assert.equal(s.yesterday, 60);
  assert.equal(s.avg7, 45);
  assert.equal(s.prevAvg7, null);
  assert.equal(s.change7, null);
  assert.equal(s.trackedSince, '2026-12-17');
  assert.equal(s.last14.length, 14);
  assert.equal(s.last14[13].date, '2026-12-19');
  assert.equal(s.last14[0].minutes, null);
  assert.equal(s.last14[11].minutes, 30);
});

test('a tracked day with no use counts as zero, and the week-over-week change is reported', () => {
  const days = {};
  for (let i = 0; i < 14; i++) {
    // prior week 60 min/day, this week 30 min/day, except one day off entirely
    const k = shiftDateKey('2026-12-19', i);
    if (i === 2) continue;
    days[k] = { instagram: (i < 7 ? 35 : 60) * 60 };
  }
  const s = summarizeScreenTime(days, '2026-12-19');
  assert.equal(s.avg7, 30); // 6 × 35 + 0 = 210 / 7
  assert.equal(s.prevAvg7, 60);
  assert.equal(s.change7, -50);
  assert.equal(s.last14[11].minutes, 0);
});

test('other apps in the same doc are ignored', () => {
  const s = summarizeScreenTime({ '2026-12-19': { tiktok: 600, instagram: 120 } }, '2026-12-19');
  assert.equal(s.today, 2);
  assert.equal(summarizeScreenTime({ '2026-12-19': { tiktok: 600 } }, '2026-12-19', 'tiktok').today, 10);
});

test('no data at all', () => {
  const s = summarizeScreenTime({}, '2026-12-19');
  assert.equal(s.today, 0);
  assert.equal(s.avg7, null);
  assert.equal(s.trackedSince, null);
  assert.ok(s.last14.every(d => d.minutes === null));
});

test('formatting and email', () => {
  assert.equal(fmtMinutes(40), '40m');
  assert.equal(fmtMinutes(95), '1h 35m');
  assert.equal(fmtMinutes(null), '—');

  const days = {};
  for (let i = 0; i < 14; i++) days[shiftDateKey('2026-12-19', i)] = { instagram: (i < 7 ? 30 : 60) * 60 };
  const mail = renderScreenTimeEmail(summarizeScreenTime(days, '2026-12-19'));
  assert.equal(mail.subject, 'Instagram: 30m today · 7-day avg 30m');
  assert.match(mail.text, /50% less than the week before \(1h 00m\/day\)/);
  assert.match(mail.text, /Last 14 days:/);
  assert.match(mail.html, /Last 14 days/);
  assert.doesNotMatch(mail.html, /undefined|NaN/);
});

test('threshold marks set the day total with max(), never add', () => {
  const now = at('2026-12-19T20:00:00Z'); // 15:00 ET → 900 minutes since midnight
  assert.deepEqual(applyThreshold(undefined, 30, now, ET), { dateKey: '2026-12-19', seconds: 1800 });
  assert.deepEqual(applyThreshold(1800, '35', now, ET), { dateKey: '2026-12-19', seconds: 2100 });
  // Re-sent or out-of-order mark: nothing to change.
  assert.equal(applyThreshold(2100, 30, now, ET), null);
  assert.equal(applyThreshold(2100, 35, now, ET), null);
});

test('threshold marks claiming more time than the day has had are dropped', () => {
  // 00:03 ET: a 60-minute mark is yesterday's (or iOS firing early).
  const justAfterMidnight = at('2026-12-19T05:03:00Z');
  assert.equal(applyThreshold(undefined, 60, justAfterMidnight, ET), null);
  assert.deepEqual(applyThreshold(undefined, 3, justAfterMidnight, ET), { dateKey: '2026-12-19', seconds: 180 });
  assert.equal(minutesSinceMidnight(justAfterMidnight, ET), 3);
});

test('threshold minutes must be a sane whole number', () => {
  const now = at('2026-12-19T20:00:00Z');
  for (const bad of [0, -5, 2.5, 'abc', undefined, 1441]) {
    assert.equal(applyThreshold(undefined, bad, now, ET), null, String(bad));
  }
});

const WEEK = Array.from({ length: 7 }, (_, i) => shiftDateKey('2026-12-20', -i)); // Sun Dec 20 – Sat Dec 26

test('the week against the 90 days before it, weekday by weekday', () => {
  const days = { '2026-12-21': { instagram: 3600 } };
  // 100 days back: Sundays 70m, other days 10m; beyond 90 days, huge.
  for (let i = 1; i <= 100; i++) {
    days[shiftDateKey('2026-12-20', i)] = { instagram: i > 90 ? 60000 : i % 7 === 0 ? 4200 : 600 };
  }
  const u = summarizeUsageWeek(days, WEEK);
  assert.deepEqual([u.byWeekday, u.historyDays, u.total], [true, 90, 60]);
  assert.deepEqual(u.days.map(d => Math.round(d.usual)), [70, 10, 10, 10, 10, 10, 10]);
  assert.deepEqual(u.days.map(d => d.minutes), [0, 60, 0, 0, 0, 0, 0]);
});

test('little or no history: a flat average so far, then no line at all', () => {
  const some = summarizeUsageWeek({ '2026-12-17': { instagram: 1800 }, '2026-12-18': { instagram: 3600 } }, WEEK);
  assert.deepEqual([some.byWeekday, some.historyDays, some.usualPerDay], [false, 3, 30]); // the 19th is a 0
  assert.ok(some.days.every(d => d.usual === 30));
  const first = summarizeUsageWeek({ '2026-12-22': { instagram: 1800 } }, WEEK);
  assert.equal(first.usualPerDay, null);
  assert.deepEqual(first.days.map(d => d.minutes), [null, null, 30, 0, 0, 0, 0]);
  assert.equal(first.perDay, 6);
  assert.equal(summarizeUsageWeek({}, WEEK), null);
  assert.equal(summarizeUsageWeek({ '2026-12-27': { instagram: 60 } }, WEEK), null); // began after the week
});
