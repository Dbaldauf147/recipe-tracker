// The Goals page's history for one goal: twelve weeks or twelve months, and the days
// inside any one of them. Every figure goes through weekActuals, so a week here
// always reads the same as that week in the table.
import { isMet, weekActuals, weekHasActivity } from './goals.js';
import { addDays, isoDate, parseDate, sundayOf, weekDates } from './weekGoals.js';

export const PERIOD_COUNT = 12;

/** Goals that tick once per day (weights, rest, sauna…): a day is yes or no. */
export const isDayCount = (def) => def.unit === ' days' || def.unit === ' times';

/** Goals that add up over the week, so a month has to be scaled to compare. */
export const addsUp = (def) => !def.monthly && (isDayCount(def) || def.unit === ' min' || def.unit === '$' || def.key === 'eatingOut');

function monthDates(year, month) {
  const n = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: n }, (_, i) => isoDate(new Date(year, month, i + 1)));
}

/** Days that count: already here, in a week with something logged, and since the
 *  goal began if it has a start. */
function countedDays(def, dates, data) {
  const active = new Map();
  return dates.filter(d => {
    if (d > data.todayKey) return false;
    if ('since' in def && !(d >= def.since && def.since)) return false;
    const start = sundayOf(parseDate(d));
    const key = isoDate(start);
    if (!active.has(key)) active.set(key, weekHasActivity(weekDates(start), data));
    return active.get(key);
  });
}

/** A month against a weekly goal: averages are over its days, and goals that add
 *  up become a per-week average. Under a week in, the total stands as it is. */
function monthValue(def, dates, data) {
  const counted = countedDays(def, dates, data);
  if (!counted.length) return null;
  const v = weekActuals(counted, data)[def.key];
  if (v == null || !addsUp(def)) return v;
  return Math.round((v / Math.max(1, counted.length / 7)) * 10) / 10;
}

/** The twelve weeks or months ending with the week starting `weekStart`, oldest
 *  first. `value` is null when nothing was logged. */
export function goalPeriods(def, view, weekStart, data) {
  const start = sundayOf(weekStart);
  const back = Array.from({ length: PERIOD_COUNT }, (_, i) => PERIOD_COUNT - 1 - i);
  if (view === 'week') {
    return back.map(i => {
      const dates = weekDates(addDays(start, -7 * i));
      const value = weekHasActivity(dates, data) ? weekActuals(dates, data)[def.key] : null;
      return { key: dates[0], dates, value };
    });
  }
  // This week can run into a month that hasn't begun.
  const lastKey = isoDate(addDays(start, 6));
  const end = parseDate(lastKey > data.todayKey ? data.todayKey : lastKey);
  return back.map(i => {
    const first = new Date(end.getFullYear(), end.getMonth() - i, 1);
    const dates = monthDates(first.getFullYear(), first.getMonth());
    return { key: dates[0], dates, value: monthValue(def, dates, data) };
  });
}

/** The four weeks of days ending with the week starting `weekStart`. */
export const recentDays = (weekStart) => [3, 2, 1, 0].flatMap(i => weekDates(addDays(sundayOf(weekStart), -7 * i)));

/** One entry per day. `good` is whether the day by itself reached the goal; a
 *  weekly limit (meals out) can't be judged on one day, so it stays null. A limit
 *  per day (`daily`) can. */
export function goalDays(def, dates, target, data) {
  const counted = new Set(countedDays(def, dates, data));
  return dates.map(date => {
    const value = counted.has(date) ? weekActuals([date], data)[def.key] : null;
    let good = null;
    if (value != null && (def.kind !== 'max' || def.daily)) good = isDayCount(def) ? value > 0 : isMet(def, value, target);
    return { date, value, good, future: date > data.todayKey };
  });
}
