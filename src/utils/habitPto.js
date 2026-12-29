// PTO mode: date ranges over which every due habit is stamped `skipped`.
//
// Deliberately reuses the existing `skipped` mark instead of adding a fifth
// state. Every surface that nags — the nav badge, the yesterday banner, the
// mobile red dot, the reminder push — nags about an EMPTY cell, so filling the
// cell with a real mark makes all of them go quiet without any of them needing
// to know PTO exists. Streaks and stats inherit whatever `skipped` already
// means, which is the answer the user would expect anyway.
//
// ⚠️ MIRRORS PrepDay/src/utils/habitPto.ts — keep the two in sync.

import {
  periodKey, cadenceCanon, dayKey, tracksDate, habitWeekDays, weeklyDueIn,
  EXCLUDED_STATUSES, autoTrackedIds, isBadHabit,
} from './habitOutstanding.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const WD_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// A typo in a hand-edited date shouldn't spin the day loop for a decade.
const MAX_RANGE_DAYS = 400;

/** Parse "YYYY-MM-DD" as a LOCAL midnight Date — habit day keys are local. */
export function parseDayKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/**
 * Well-formed ranges, oldest first. Tolerates reversed start/end and drops junk
 * rows, so a bad hand edit or a half-written row from another device can't take
 * the page down.
 */
export function normalizePtoRanges(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    if (!r) continue;
    let start = String(r.start || '').trim();
    let end = String(r.end || '').trim();
    if (!DAY_RE.test(start) || !DAY_RE.test(end)) continue;
    if (end < start) { const t = start; start = end; end = t; }
    out.push({
      id: String(r.id || `${start}_${end}`),
      start,
      end,
      label: String(r.label || '').trim(),
    });
  }
  out.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  return out;
}

/** Well-formed ignored Rally day keys (`habitPtoIgnored`), sorted, no repeats. */
export function normalizePtoIgnored(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(k => typeof k === 'string' && DAY_RE.test(k)))].sort();
}

/** Every day key a range covers, future days included. */
export function ptoRangeDays(range) {
  const out = [];
  for (let k = range.start, i = 0; k <= range.end && i <= MAX_RANGE_DAYS; i++, k = shiftDay(k, 1)) out.push(k);
  return out;
}

/** `range` with the ignored days cut out: itself, the pieces left, or nothing. */
function withoutDays(range, ignored) {
  const out = [];
  let start = range.start;
  const add = (end) => {
    // Later pieces need their own id; the first keeps the range's.
    if (start <= end) out.push({ ...range, id: out.length ? `${range.id}_${start}` : range.id, start, end });
  };
  for (const k of ignored) {
    if (k < range.start || k > range.end) continue;
    add(shiftDay(k, -1));
    start = shiftDay(k, 1);
  }
  add(range.end);
  return out;
}

/**
 * The ranges PTO mode actually runs on: the ones booked here (`habitPto`) plus
 * the ones synced from the Rally PTO page (`habitPtoRally`, written hourly by
 * api/sync-rally-pto.js). Rally rows carry `source: 'rally'`: they're changed in
 * Rally, and a Remove here would just come back on the next sync. `ignored`
 * (`habitPtoIgnored`) is the way to say no to them from this side — Rally days
 * listed there are not PTO. Mirrors the mobile effectivePtoRanges.
 */
export function effectivePtoRanges(manual, rally, ignored = []) {
  const off = normalizePtoIgnored(ignored);
  const out = [
    ...normalizePtoRanges(manual),
    ...normalizePtoRanges(rally).flatMap(r => withoutDays(r, off)).map(r => ({ ...r, source: 'rally' })),
  ];
  out.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  return out;
}

/** Same ranges, ignoring order — so the sync only writes on a real change. */
export function samePtoRanges(a, b) {
  const key = rs => normalizePtoRanges(rs).map(r => `${r.start}|${r.end}|${r.label}`).join(';');
  return key(a) === key(b);
}

/** Is this day key inside any range? */
export function isPtoDay(ranges, key) {
  return normalizePtoRanges(ranges).some(r => key >= r.start && key <= r.end);
}

/** The range covering today, or null. Drives the "PTO is on" banner. */
export function activePtoRange(ranges, now = new Date()) {
  const today = dayKey(now);
  return normalizePtoRanges(ranges).find(r => today >= r.start && today <= r.end) || null;
}

/**
 * Every day key covered by a range, up to and including today.
 *
 * Future days are deliberately NOT stamped: a mark is a record of what
 * happened, and pre-filling tomorrow would also mean a cancelled trip left
 * false history behind. Days already past ARE stamped, which is what makes a
 * range set after the fact — or a week away with the phone untouched —
 * backfill on the next open.
 */
export function ptoDayKeys(ranges, now = new Date()) {
  const todayKey = dayKey(now);
  const days = new Set();
  for (const r of normalizePtoRanges(ranges)) {
    if (r.start > todayKey) continue;
    const last = r.end < todayKey ? r.end : todayKey;
    const d = parseDayKey(r.start);
    for (let i = 0; i <= MAX_RANGE_DAYS; i++) {
      const k = dayKey(d);
      if (k > last) break;
      days.add(k);
      d.setDate(d.getDate() + 1);
    }
  }
  return [...days].sort();
}

/** First and last day key of the period `date` falls in, for a cadence. */
function periodBounds(cadence, date) {
  const c = cadenceCanon(cadence);
  if (c === 'Weekly') {
    // Sunday-anchored, matching HabitsPage's week key.
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay());
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    return { start: dayKey(start), end: dayKey(end) };
  }
  if (c === 'Monthly') {
    return {
      start: dayKey(new Date(date.getFullYear(), date.getMonth(), 1)),
      end: dayKey(new Date(date.getFullYear(), date.getMonth() + 1, 0)),
    };
  }
  if (c === 'Annually') {
    return {
      start: dayKey(new Date(date.getFullYear(), 0, 1)),
      end: dayKey(new Date(date.getFullYear(), 11, 31)),
    };
  }
  return { start: dayKey(date), end: dayKey(date) };
}

/**
 * The days in `date`'s period on which a non-daily habit is actually due.
 * A Weekly habit pinned to specific weekdays is due only on those; anything
 * else is due for the whole period.
 */
function dueDaysInPeriod(h, date) {
  const { start, end } = periodBounds(h.cadence, date);
  const pinned = habitWeekDays(h);
  const days = [];
  const d = parseDayKey(start);
  for (let i = 0; i <= MAX_RANGE_DAYS; i++) {
    const k = dayKey(d);
    if (k > end) break;
    if (!pinned || pinned.some(n => WD_NAMES.indexOf(String(n).toLowerCase()) === d.getDay())) {
      days.push(k);
    }
    d.setDate(d.getDate() + 1);
  }
  return days;
}

/**
 * The cells a PTO range should stamp `skipped`, as [{ key, habitId }, …].
 *
 * Never overwrites an existing mark — anything you logged yourself on a PTO day
 * stands — and never touches:
 *   • parked / not-started / manually-"Automatically" habits (EXCLUDED_STATUSES)
 *   • habits an enabled automation rule fills in; the engine owns those cells
 *     and would only fight us for them
 *
 * Cadence rule: a Daily habit is stamped on each PTO day it's actually tracked
 * (its trackDays). A non-daily habit is stamped only when PTO covers EVERY day
 * of the period it's due on — the pinned weekdays for a pinned Weekly habit,
 * the whole period otherwise. Without that, one day away would write off a
 * whole month, and a fortnight's holiday would write off the year.
 */
/**
 * The mark PTO writes for this habit. Normally 'skipped' — you were away — but
 * a habit with `ptoDone` is one that being away COMPLETES (e.g. "Weekend habit
 * early completion": a day off is the weekend come early), so it logs 'done'.
 * Mirrors the mobile ptoMarkFor.
 */
export function ptoMarkFor(h) {
  return h && h.ptoDone === true ? 'done' : 'skipped';
}

/**
 * Is this habit linked to the phone's PTO-day morning notification
 * (`ptoNotify`)? A ptoDone habit is excluded — PTO already logs it Done — as
 * are bad and parked habits. Mirrors the mobile ptoNotifyEligible.
 */
export function ptoNotifyEligible(h) {
  if (!h || h.ptoNotify !== true || h.ptoDone === true) return false;
  if (isBadHabit(h)) return false;
  const status = (h.status || '').trim();
  return !(EXCLUDED_STATUSES.has(status) && status !== 'Automatically');
}

/** Habits the PTO-notification picker lists, by name: not bad, not parked. */
export function ptoNotifyCandidates(habits) {
  if (!Array.isArray(habits)) return [];
  return habits
    .filter(h => {
      if (!h || !h.id || isBadHabit(h)) return false;
      const status = (h.status || '').trim();
      return !(EXCLUDED_STATUSES.has(status) && status !== 'Automatically');
    })
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

// Each cell carries `mark`: 'skipped', or 'done' for a ptoDone habit.
//
// A habit linked to the PTO-day notification keeps TODAY open: the point of the
// reminder is that you may still do it, so its cell isn't stamped Skip until
// the day is over (the next pass after midnight fills it).
export function ptoCellsToStamp(habits, habitLog, automations, ranges, now = new Date()) {
  if (!Array.isArray(habits) || habits.length === 0) return [];
  const days = ptoDayKeys(ranges, now);
  if (days.length === 0) return [];
  const daySet = new Set(days);
  const log = habitLog && typeof habitLog === 'object' ? habitLog : {};
  const autoIds = autoTrackedIds(automations);
  const marked = (key, id) => (log[key] || {})[id] !== undefined;
  const todayKey = dayKey(now);

  const cells = [];
  const seen = new Set();
  const push = (key, habitId, mark) => {
    const k = `${key} ${habitId}`;
    if (seen.has(k) || marked(key, habitId)) return;
    seen.add(k);
    cells.push({ key, habitId, mark });
  };

  for (const h of habits) {
    if (!h || !h.id) continue;
    // A bad habit is never due, so a holiday cannot excuse it — stamping Skip
    // across a PTO range would fill its strip with cells that read as slips.
    if (isBadHabit(h)) continue;
    const mark = ptoMarkFor(h);
    const status = (h.status || '').trim();
    // A ptoDone habit is completed BY the day off, so nothing an automation
    // could find out changes the answer — it's stamped even when automatic.
    // Parked habits (on hold, abandoned, not started) still sit it out.
    if (EXCLUDED_STATUSES.has(status) && !(mark === 'done' && status === 'Automatically')) continue;
    if (autoIds.has(h.id) && mark !== 'done') continue;
    const holdToday = ptoNotifyEligible(h);

    if (cadenceCanon(h.cadence) === 'Daily') {
      for (const key of days) {
        if (mark === 'done') {
          // Every PTO day, off-days included — a weekday off is exactly when
          // "the weekend came early". The explicit mark beats the derived
          // off-day Skip, so the cell reads Done.
          push(key, h.id, mark);
          continue;
        }
        if (holdToday && key >= todayKey) continue;   // today stays open
        const date = parseDayKey(key);
        if (!tracksDate(h, date)) continue;      // off-day → wasn't due
        push(key, h.id, mark);
      }
      continue;
    }

    // Non-daily: one candidate period per PTO day, deduped by period key.
    const periodsChecked = new Set();
    for (const key of days) {
      const date = parseDayKey(key);
      const pk = periodKey(h.cadence, date);
      if (periodsChecked.has(pk)) continue;
      periodsChecked.add(pk);
      if (!weeklyDueIn(h, pk)) continue;              // off week of an every-N-weeks habit
      const due = dueDaysInPeriod(h, date);
      if (due.length === 0) continue;
      if (!due.every(d => daySet.has(d))) continue;   // period only partly away
      if (holdToday && due.some(d => d >= todayKey)) continue; // a due day is still running
      push(pk, h.id, mark);
    }
  }
  return cells;
}

/**
 * The cells whose resting state is a PTO Skip, as a Set of `key|habitId`: blank
 * one and PTO marks it Skip again. Clicking has to start from there (see
 * nextMarkInCycle).
 *
 * Every PTO day counts for a Daily habit, including the ones ptoCellsToStamp
 * leaves alone — off-days show a derived Skip, and the phone stamps automatic
 * habits the website doesn't. A ptoDone habit rests on Done, so it is left out.
 */
export function ptoSkipCells(habits, automations, ranges, now = new Date()) {
  const out = new Set();
  const days = ptoDayKeys(ranges, now);
  if (!Array.isArray(habits) || days.length === 0) return out;
  for (const h of habits) {
    if (!h || !h.id || isBadHabit(h) || ptoMarkFor(h) !== 'skipped') continue;
    if (cadenceCanon(h.cadence) === 'Daily') for (const key of days) out.add(`${key}|${h.id}`);
  }
  for (const c of ptoCellsToStamp(habits, {}, automations, ranges, now)) {
    if (c.mark === 'skipped') out.add(`${c.key}|${c.habitId}`);
  }
  return out;
}

/** Every day key of the month `date` falls in. */
export function dayKeysOfMonth(date) {
  const count = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return Array.from({ length: count }, (_, i) => dayKey(new Date(date.getFullYear(), date.getMonth(), i + 1)));
}

function shiftDay(key, n) {
  const d = parseDayKey(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

/**
 * Turn one day on or off in the ranges booked here; `newId` is used if that
 * creates a range.
 *
 * Off trims the range holding the day, or splits it in two, keeping the label.
 * On grows a range it touches, joining the two either side when they are the
 * same trip (same label), so clicking out a week leaves one range, not seven.
 */
export function togglePtoDay(ranges, key, newId) {
  const list = normalizePtoRanges(ranges);
  const out = [];
  if (isPtoDay(list, key)) {
    for (const r of list) {
      if (key < r.start || key > r.end) { out.push(r); continue; }
      const before = r.start < key;
      if (before) out.push({ ...r, end: shiftDay(key, -1) });
      if (r.end > key) out.push({ ...r, id: before ? `${r.id}_${newId}` : r.id, start: shiftDay(key, 1) });
    }
    return normalizePtoRanges(out);
  }
  const prev = list.find(r => r.end === shiftDay(key, -1));
  const next = list.find(r => r.start === shiftDay(key, 1));
  if (prev && next && prev.label === next.label) {
    return normalizePtoRanges(list.filter(r => r !== next).map(r => (r === prev ? { ...r, end: next.end } : r)));
  }
  if (prev) return normalizePtoRanges(list.map(r => (r === prev ? { ...r, end: key } : r)));
  if (next) return normalizePtoRanges(list.map(r => (r === next ? { ...r, start: key } : r)));
  return normalizePtoRanges([...list, { id: newId, start: key, end: key, label: '' }]);
}

/**
 * Turn one calendar day on or off, whichever source it comes from. A day booked
 * here is added to or taken off `manual`; a Rally day can't be edited here, so
 * turning it off records it in `ignored` and turning it back on forgets that.
 * A day both sources cover goes off in both, so one press always does it.
 */
export function pressPtoDay(
  { manual, rally, ignored },
  key,
  newId,
) {
  const booked = normalizePtoRanges(manual);
  const off = normalizePtoIgnored(ignored);
  const fromRally = isPtoDay(rally, key);
  if (isPtoDay(effectivePtoRanges(booked, rally, off), key)) {
    return {
      manual: isPtoDay(booked, key) ? togglePtoDay(booked, key, newId) : booked,
      ignored: fromRally ? normalizePtoIgnored([...off, key]) : off,
    };
  }
  if (fromRally) return { manual: booked, ignored: off.filter(k => k !== key) };
  return { manual: togglePtoDay(booked, key, newId), ignored: off };
}

/** `ignored` with every day of a Rally range added, or taken back out. */
export function setPtoRangeIgnored(
  ignored,
  range,
  ignore,
) {
  const off = normalizePtoIgnored(ignored);
  if (ignore) return normalizePtoIgnored([...off, ...ptoRangeDays(range)]);
  return off.filter(k => k < range.start || k > range.end);
}

/**
 * Marks PTO left on days that `after` no longer covers, as erase-able cells.
 *
 * The log doesn't record who wrote a mark, so one logged by hand looks the
 * same. A Skip on a day that was PTO is cleared regardless; a Done, or a mark on
 * an automatic habit (which the engine may have written), the page asks about.
 */
export function ptoLeftoverCells(habits, habitLog, automations, before, after, now = new Date()) {
  const still = new Set(ptoCellsToStamp(habits, {}, automations, after, now).map(c => `${c.key}|${c.habitId}`));
  return ptoCellsToStamp(habits, {}, automations, before, now)
    .filter(c => !still.has(`${c.key}|${c.habitId}`) && (habitLog?.[c.key] || {})[c.habitId] === c.mark);
}

// How far inside the Rally feed's look-back a day must be before its absence
// counts as "removed". Rally joins Friday to Monday across the weekend, so when
// the Friday ages out of the feed its Saturday and Sunday go with it.
const FEED_EDGE_DAYS = 4;

/**
 * The Skips to erase when a Rally sync replaces `before` with `after`.
 *
 * The feed only reaches back to `from`, so days leave it by getting old as well
 * as by being taken off PTO. Only the second kind may clear anything: everything
 * near or before the edge is left out of both sides.
 *
 * Skips the automation engine wrote (`habitLogAuto`) stay: it reads a cell it
 * marked that is now blank as your erase, and never fills it again.
 */
export function rallyLeftoverSkips(
  { habits, habitLog, habitLogAuto, automations, manual, ignored, before, after, from },
  now = new Date(),
) {
  const edge = shiftDay(from, FEED_EDGE_DAYS);
  const recent = rs => effectivePtoRanges(manual, rs, ignored)
    .filter(r => r.end >= edge)
    .map(r => (r.start < edge ? { ...r, start: edge } : r));
  return ptoLeftoverCells(habits, habitLog, automations, recent(before), recent(after), now)
    .filter(c => c.mark === 'skipped' && (habitLogAuto?.[c.key] || {})[c.habitId] !== 'skipped');
}
