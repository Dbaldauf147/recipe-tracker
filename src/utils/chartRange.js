// Date ranges for the Week Plan's three charts.
//
// The charts sit under a fixed Sun→Sat table but used to offer only "the last N
// days", so most of the week above them never appeared. The 'week' range covers
// exactly the seven days the table shows — which includes days still to come,
// so those are split into their own series and drawn as planned, not eaten.

import { sundayWeekDates } from './mealsTracked.js';

export const WEEK_RANGE = 'week';

const PLAN_SUFFIX = '__plan';

/** The series holding a key's planned (future) values. */
export const planKey = key => `${key}${PLAN_SUFFIX}`;
export const isPlanKey = key => String(key).endsWith(PLAN_SUFFIX);
export const baseKey = key => String(key).replace(PLAN_SUFFIX, '');

function shift(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * The 'YYYY-MM-DD' keys a range covers, oldest first.
 * @param {number|'week'} range trailing day count ending today, or the week
 * @param {string} today
 * @param {string} [weekStart] any date in the week the table is showing
 */
export function chartRangeDates(range, today, weekStart) {
  if (range === WEEK_RANGE) return sundayWeekDates(weekStart || today);
  return Array.from({ length: range }, (_, i) => shift(today, i - range + 1));
}

/** Button text for the week range: the table can be paged to another week. */
export function weekRangeLabel(weekStart, today) {
  const days = sundayWeekDates(weekStart);
  if (days.includes(today)) return 'This week';
  const [, m, d] = days[0].split('-').map(Number);
  return `Week of ${m}/${d}`;
}

/**
 * Move each future row's values into its plan series. Today carries both, so
 * the dashed planned line starts where the solid logged one stops.
 * @param {Array<{dateStr: string}>} rows
 * @param {string[]} keys
 * @param {string} today
 */
export function splitPlanned(rows, keys, today) {
  if (!rows.some(r => r.dateStr > today)) return rows;
  return rows.map(r => {
    if (r.dateStr < today) return r;
    const out = { ...r };
    for (const k of keys) {
      out[planKey(k)] = r[k];
      if (r.dateStr > today) out[k] = null;
    }
    return out;
  });
}

/** One tooltip row per series: Area/Line, and today's logged/planned, repeat. */
export function uniqueSeries(payload) {
  const seen = new Set();
  return payload.filter(p => {
    const k = baseKey(p.dataKey);
    if (p.value == null || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
