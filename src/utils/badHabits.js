// Stats for a BAD habit — one you are trying not to do.
//
// The rest of the tracker measures how often you DID something, and a long run
// of marks is the win. Here it is the opposite: the marks are slips, and the
// number that matters is how long it has been since the last one. Nothing is
// ever "due", so there is no completion rate to compute and no streak of marks
// worth celebrating.
//
// Bad habits store their marks in the ordinary habitLog under ordinary day
// keys, so everything below reads the same structure the rest of the page does.

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The mark a slip is stored as. Deliberately one of the existing marks rather
 * than a new value: the grid, the history import and the sync layer all read
 * `habitLog[day][id]` and would have to learn a second vocabulary otherwise.
 * "Did it" is exactly what happened — only the colour is inverted.
 */
export const BAD_HABIT_MARK = 'done';

const pad2 = (n) => String(n).padStart(2, '0');

export function dayKeyOf(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Local-midnight Date for a "YYYY-MM-DD" key. Never UTC — day keys are local. */
export function dateOfDayKey(key) {
  const m = DAY_KEY_RE.test(key || '') ? key.split('-').map(Number) : null;
  return m ? new Date(m[0], m[1] - 1, m[2]) : null;
}

/** Whole days between two day keys, a → b. Negative if b is before a. */
export function daysBetween(aKey, bKey) {
  const a = dateOfDayKey(aKey);
  const b = dateOfDayKey(bKey);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

// ── "Didn't track" periods ───────────────────────────────────────────────────
//
// A stretch you weren't keeping the log at all — saved on the habit as
// `untracked: [{ from, to }]` (day keys, both ends inclusive). Those days are
// not clean days: they don't count toward clean-day totals, a streak can't run
// through them, and the calendar draws them as "not tracked". A slip logged
// inside one still counts — a slip is data whatever the period says.

/** Saved ranges made safe: valid keys, from ≤ to, sorted, overlaps merged. */
export function normalizeUntracked(ranges) {
  const ok = (Array.isArray(ranges) ? ranges : [])
    .filter(r => r && DAY_KEY_RE.test(r.from || '') && DAY_KEY_RE.test(r.to || ''))
    .map(r => (r.from <= r.to ? { from: r.from, to: r.to } : { from: r.to, to: r.from }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const out = [];
  for (const r of ok) {
    const last = out[out.length - 1];
    // Touching ranges (Mar 31 then Apr 1) merge too.
    if (last && daysBetween(last.to, r.from) <= 1) { if (r.to > last.to) last.to = r.to; }
    else out.push({ ...r });
  }
  return out;
}

/** Is this day inside a "didn't track" range? `ranges` should be normalized. */
export function isUntrackedDay(ranges, key) {
  for (const r of ranges || []) if (key >= r.from && key <= r.to) return true;
  return false;
}

/**
 * Every day key on which this habit actually happened, oldest first.
 *
 * Two filters, both load-bearing:
 *   • Day-shaped keys only. A stray weekly or monthly bucket in the same log
 *     would otherwise read as an occurrence and reset "days clean".
 *   • The slip mark only, not "any mark at all". Other machinery writes to
 *     these cells — a PTO range stamps Skip across a holiday — and counting
 *     those would turn a week away into a week of slips.
 */
export function occurrenceDays(habitId, habitLog) {
  const log = habitLog && typeof habitLog === 'object' ? habitLog : {};
  const out = [];
  for (const key in log) {
    if (!DAY_KEY_RE.test(key)) continue;
    if ((log[key] || {})[habitId] !== BAD_HABIT_MARK) continue;
    out.push(key);
  }
  // YYYY-MM-DD sorts chronologically as a plain string.
  return out.sort();
}

/**
 * Headline numbers for one bad habit.
 *
 * @returns {{
 *   total: number,        every slip ever logged
 *   thisWeek: number,     slips since Sunday
 *   thisMonth: number,    slips this calendar month
 *   last30: number,       slips in the last 30 days, today included
 *   lastKey: string|null, the most recent slip's day key
 *   daysClean: number|null,  days since the last slip; 0 if it happened today,
 *                            null if there has never been one
 *   loggedToday: boolean
 * }}
 */
export function badHabitStats(habitId, habitLog, today = new Date()) {
  const days = occurrenceDays(habitId, habitLog);
  const todayKey = dayKeyOf(today);
  const monthPrefix = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}`;

  // Sunday-anchored week, matching the week the rest of the page shows.
  const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay());
  const weekStartKey = dayKeyOf(weekStart);
  const from30 = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29);
  const from30Key = dayKeyOf(from30);

  let thisWeek = 0;
  let thisMonth = 0;
  let last30 = 0;
  for (const key of days) {
    if (key >= weekStartKey && key <= todayKey) thisWeek++;
    if (key.startsWith(monthPrefix)) thisMonth++;
    if (key >= from30Key && key <= todayKey) last30++;
  }

  const lastKey = days.length ? days[days.length - 1] : null;
  // A slip logged in the future (a mis-tap on a forward date) would otherwise
  // produce a negative "days clean", which reads as nonsense.
  const daysClean = lastKey ? Math.max(0, daysBetween(lastKey, todayKey) ?? 0) : null;

  return {
    total: days.length,
    thisWeek,
    thisMonth,
    last30,
    lastKey,
    daysClean,
    loggedToday: lastKey === todayKey,
  };
}

/**
 * The longest run of slip-free days ever, for the row on the Bad tab, and when
 * it was: `{ days, fromKey, toKey }` (both ends inclusive), or null when there
 * is nothing to measure yet (no slips and no start date).
 *
 * The run before the first slip counts from the habit's `startDate` when it has
 * one (without it there is no knowing when tracking began, so that stretch is
 * left out). The current run counts up to today, the same way "N days clean"
 * does, so `toKey === today` means the record is still going. On a tie the
 * most recent run wins.
 *
 * ⚠️ MIRRORED in the mobile app's src/utils/badHabitTrend.ts (badLongestStreak).
 */
export function badLongestStreak(habitId, habitLog, today = new Date(), startKey = null, untracked = []) {
  const runs = badStreakRuns(habitId, habitLog, today, startKey, untracked);
  if (runs === null) return null;
  return runs[0] || { days: 0, fromKey: null, toKey: null };
}

/**
 * The runner-up: the longest slip-free run other than the record, shown in
 * silver beside the gold one so the next-best stretch is visible too. Same
 * rules as badLongestStreak (start date, current run up to today, ties to the
 * most recent run); null when there isn't a second run yet.
 *
 * ⚠️ MIRRORED in the mobile app's src/utils/badHabitTrend.ts (badSecondStreak).
 */
export function badSecondStreak(habitId, habitLog, today = new Date(), startKey = null, untracked = []) {
  const runs = badStreakRuns(habitId, habitLog, today, startKey, untracked);
  return runs && runs[1] ? runs[1] : null;
}

/**
 * Every slip-free run, best first: longest, and on a tie the most recent.
 * null when there is nothing to measure yet (no slips and no start date).
 * A "didn't track" range ends a run: the days either side are separate runs.
 */
export function badStreakRuns(habitId, habitLog, today = new Date(), startKey = null, untracked = []) {
  const slips = occurrenceDays(habitId, habitLog);
  const todayKey = dayKeyOf(today);
  const start = dateOfDayKey(startKey) && startKey <= todayKey ? startKey : null;
  const shift = (key, n) => {
    const d = dateOfDayKey(key);
    return dayKeyOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  };
  const gaps = normalizeUntracked(untracked);
  // Cut each slip-free span around the untracked ranges inside it.
  const cut = (spans) => {
    const out = [];
    for (const [a, b] of spans) {
      let from = a;
      for (const g of gaps) {
        if (g.to < from || g.from > b) continue;
        if (g.from > from) out.push([from, shift(g.from, -1)]);
        from = shift(g.to, 1);
        if (from > b) break;
      }
      if (from <= b) out.push([from, b]);
    }
    return out
      .map(([fromKey, toKey]) => ({ days: daysBetween(fromKey, toKey) + 1, fromKey, toKey }))
      .sort((x, y) => (y.days - x.days) || (x.fromKey < y.fromKey ? 1 : -1));
  };
  if (!slips.length) return start ? cut([[start, todayKey]]) : null;
  const spans = [];
  // Slip-free days before the first slip: start through the day before it.
  if (start && start < slips[0]) spans.push([start, shift(slips[0], -1)]);
  for (let i = 1; i < slips.length; i++) {
    if (daysBetween(slips[i - 1], slips[i]) > 1) spans.push([shift(slips[i - 1], 1), shift(slips[i], -1)]);
  }
  const last = slips[slips.length - 1];
  if (last < todayKey) spans.push([shift(last, 1), todayKey]);
  return cut(spans);
}

/**
 * Is this day part of the record run? The Bad tab paints those days gold, so
 * the personal best is something you can see on the calendar and not only a
 * number under it. Slip days are never inside a run, so a gold day is always a
 * clean one.
 *
 * ⚠️ MIRRORED in the mobile app's src/utils/badHabitTrend.ts (inStreakRun, BAD_GOLD).
 */
export const BAD_GOLD = { background: '#fde68a', border: '#f59e0b', color: '#92400e' };
/** A "didn't track" day: grey and striped, so it never reads as clean. */
export const BAD_UNTRACKED = {
  background: 'repeating-linear-gradient(135deg, #f1f5f9 0 4px, #e2e8f0 4px 8px)',
  border: '#cbd5e1',
  color: '#94a3b8',
};
/** The second-best run: silver, with a dashed edge so it never reads as gold. */
export const BAD_SILVER = { background: '#e2e8f0', border: '#64748b', color: '#334155' };

export function inStreakRun(run, key) {
  return !!(run && run.fromKey && run.toKey && key >= run.fromKey && key <= run.toKey);
}

/**
 * How a clean day inside the record (gold) or runner-up (silver, dashed) run
 * looks — shared by every day grid on the Bad tab. null for an ordinary day.
 */
export function streakCellLook(record, second, key) {
  if (inStreakRun(record, key)) return { ...BAD_GOLD, borderStyle: 'solid', kind: 'record', title: ' — longest streak' };
  if (inStreakRun(second, key)) return { ...BAD_SILVER, borderStyle: 'dashed', kind: 'second', title: ' — 2nd best streak' };
  return null;
}

/** "Sep 3 – Sep 20", "Sep 3 – now" while it is still running; the year is added when it isn't this year's. */
export function streakRangeLabel(run, todayKey) {
  if (!run || !run.fromKey) return '';
  const thisYear = (todayKey || '').slice(0, 4);
  const fmt = (key) => {
    const d = dateOfDayKey(key);
    if (!d) return key;
    const opts = { month: 'short', day: 'numeric' };
    if (key.slice(0, 4) !== thisYear) opts.year = 'numeric';
    return d.toLocaleDateString('en-US', opts);
  };
  if (run.fromKey === run.toKey) return run.toKey === todayKey ? 'today' : fmt(run.fromKey);
  return `${fmt(run.fromKey)} – ${run.toKey === todayKey ? 'now' : fmt(run.toKey)}`;
}

/** The last `n` day keys ending today, oldest first — the strip on each row. */
export function recentDayKeys(n = 14, today = new Date()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(dayKeyOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)));
  }
  return out;
}

/** "9 days clean" / "logged today" / "no slips logged yet" */
export function cleanLabel(stats) {
  if (!stats || stats.daysClean === null) return 'no slips logged yet';
  if (stats.daysClean === 0) return 'logged today';
  if (stats.daysClean === 1) return '1 day clean';
  return `${stats.daysClean} days clean`;
}

// ── Chosen time window + trend ───────────────────────────────────────────────
//
// Clicking a bad habit opens a detail panel whose window you pick as "last N
// days / weeks / months / years" (or all time). The choice is saved on the
// habit itself as `badRange: { n, unit }`, so the phone shows the same window.
//
// ⚠️ MIRRORED in the mobile app's src/utils/badHabitTrend.ts — keep the bucket
// rules and labels identical so both charts draw the same bars.

export const BAD_RANGE_UNITS = ['days', 'weeks', 'months', 'years', 'all'];
export const DEFAULT_BAD_RANGE = { n: 3, unit: 'months' };
export const BAD_RANGE_PRESETS = [
  { n: 2, unit: 'weeks', label: '2W' },
  { n: 1, unit: 'months', label: '1M' },
  { n: 3, unit: 'months', label: '3M' },
  { n: 6, unit: 'months', label: '6M' },
  { n: 1, unit: 'years', label: '1Y' },
  { n: 1, unit: 'all', label: 'All' },
];
// The day grid in the detail panel shows every day only up to this span —
// past it, a year of 34px cells is a wall, and the chart says it better.
export const BAD_GRID_MAX_DAYS = 92;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A saved range made safe: whole n in 1–999 and a known unit, else the default. */
export function normalizeBadRange(r) {
  if (!BAD_RANGE_UNITS.includes(r?.unit)) return { ...DEFAULT_BAD_RANGE };
  if (r.unit === 'all') return { n: 1, unit: 'all' };
  const n = Math.round(Number(r.n));
  return { n: Number.isFinite(n) && n >= 1 ? Math.min(999, n) : 1, unit: r.unit };
}

/** "Last 3 months" / "Last day" / "All time" */
export function badRangeLabel(r) {
  const { n, unit } = normalizeBadRange(r);
  if (unit === 'all') return 'All time';
  const single = unit.slice(0, -1);
  return n === 1 ? `Last ${single}` : `Last ${n} ${unit}`;
}

/**
 * First day (local midnight) of the window, today included in it.
 * "Last 1 month" on 27 Oct starts 28 Sep; "last 2 weeks" is 14 days.
 * `all` starts at the first slip ever (or today if there is none).
 */
export function badRangeStart(r, today = new Date(), firstKey = null) {
  const { n, unit } = normalizeBadRange(r);
  const y = today.getFullYear(), m = today.getMonth(), d = today.getDate();
  if (unit === 'days') return new Date(y, m, d - (n - 1));
  if (unit === 'weeks') return new Date(y, m, d - (7 * n - 1));
  if (unit === 'months') return new Date(y, m - n, d + 1);
  if (unit === 'years') return new Date(y - n, m, d + 1);
  const first = dateOfDayKey(firstKey);
  return first && first < today ? first : new Date(y, m, d);
}

/** Bar size for a span: daily up to a month, weekly up to ~6 months, then monthly, then yearly. */
export function trendBucketUnit(spanDays) {
  if (spanDays <= 31) return 'day';
  if (spanDays <= 183) return 'week';
  if (spanDays <= 366 * 3) return 'month';
  return 'year';
}

function bucketStartOf(date, unit) {
  const y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
  if (unit === 'day') return new Date(y, m, d);
  if (unit === 'week') return new Date(y, m, d - date.getDay()); // Sunday
  if (unit === 'month') return new Date(y, m, 1);
  return new Date(y, 0, 1);
}

function nextBucket(date, unit) {
  const y = date.getFullYear(), m = date.getMonth(), d = date.getDate();
  if (unit === 'day') return new Date(y, m, d + 1);
  if (unit === 'week') return new Date(y, m, d + 7);
  if (unit === 'month') return new Date(y, m + 1, 1);
  return new Date(y + 1, 0, 1);
}

function bucketLabel(date, unit) {
  if (unit === 'year') return String(date.getFullYear());
  if (unit === 'month') return `${MONTHS[date.getMonth()]} '${String(date.getFullYear()).slice(2)}`;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/**
 * Everything the detail panel draws for one habit over the chosen window.
 *
 * Buckets are calendar-aligned (Sunday weeks, calendar months/years) so a bar
 * means the same thing whichever window you picked; the first and last bucket
 * are clipped to the window, and each carries `days` — how many of its days
 * fall inside — so a part-week isn't mistaken for a good week.
 *
 * Untracked days (see normalizeUntracked) are neither clean nor counted toward
 * the weekly average; each bucket carries `untracked`, how many of its days
 * were, and `tracked: false` when none of it was.
 *
 * @returns {{ range, startKey, endKey, spanDays, unit, total, cleanDays,
 *   untrackedDays, longestClean, perWeek,
 *   buckets: {key,label,days,count,untracked,tracked}[] }}
 */
export function badHabitTrend(habitId, habitLog, range, today = new Date(), untracked = []) {
  // `{ fromKey, bucket? }` is an exact window — the Bad tab's card chart, which
  // must start on the same day as the calendar beside it, however far back
  // (the saved "last N" range stops at 999). `bucket` caps the bar size.
  const exactFrom = dateOfDayKey(range?.fromKey);
  const r = exactFrom ? { n: 1, unit: 'all' } : normalizeBadRange(range);
  const all = occurrenceDays(habitId, habitLog);
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const start = exactFrom && exactFrom <= end ? exactFrom : badRangeStart(r, end, all[0] || null);
  const startKey = dayKeyOf(start);
  const endKey = dayKeyOf(end);
  const spanDays = daysBetween(startKey, endKey) + 1;
  const inRange = all.filter(k => k >= startKey && k <= endKey);
  const auto = trendBucketUnit(spanDays);
  const ORDER = ['day', 'week', 'month', 'year'];
  const unit = exactFrom && ORDER.includes(range.bucket) && ORDER.indexOf(range.bucket) < ORDER.indexOf(auto) ? range.bucket : auto;
  const gaps = normalizeUntracked(untracked);
  const slipSet = new Set(inRange);
  // Untracked days in [fromKey, untilKey] that hold no slip.
  const untrackedIn = (fromKey, untilKey) => {
    let n = 0;
    for (const g of gaps) {
      const a = g.from > fromKey ? g.from : fromKey;
      const b = g.to < untilKey ? g.to : untilKey;
      if (a > b) continue;
      n += daysBetween(a, b) + 1;
      for (const k of inRange) if (k >= a && k <= b) n--;
    }
    return n;
  };

  const buckets = [];
  for (let b = bucketStartOf(start, unit); b <= end; b = nextBucket(b, unit)) {
    const from = b < start ? start : b;
    const nb = nextBucket(b, unit);
    const to = new Date(nb.getFullYear(), nb.getMonth(), nb.getDate() - 1);
    const until = to > end ? end : to;
    const fromKey = dayKeyOf(from), untilKey = dayKeyOf(until);
    const days = daysBetween(fromKey, untilKey) + 1;
    const count = inRange.filter(k => k >= fromKey && k <= untilKey).length;
    const un = untrackedIn(fromKey, untilKey);
    buckets.push({
      key: dayKeyOf(b),
      label: bucketLabel(b, unit),
      days,
      count,
      untracked: un,
      tracked: un < days,
    });
  }

  // Longest run of slip-free, tracked days inside the window (edges count as runs).
  let longestClean = 0;
  let run = 0;
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const k = dayKeyOf(d);
    if (slipSet.has(k) || isUntrackedDay(gaps, k)) run = 0;
    else longestClean = Math.max(longestClean, ++run);
  }
  const untrackedDays = untrackedIn(startKey, endKey);
  const trackedDays = spanDays - untrackedDays;

  return {
    range: r,
    startKey,
    endKey,
    spanDays,
    unit,
    total: inRange.length,
    cleanDays: spanDays - inRange.length - untrackedDays,
    untrackedDays,
    longestClean,
    perWeek: trackedDays > 0 ? Math.round((inRange.length / trackedDays) * 7 * 10) / 10 : 0,
    buckets,
  };
}

/**
 * Least-squares straight line through the values, one fitted point per value
 * — the chart's optional trend line. Fewer than two values: no line (nulls).
 */
export function linearTrend(values) {
  const n = values.length;
  if (n < 2) return values.map(() => null);
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  values.forEach((y, x) => { sx += x; sy += y; sxy += x * y; sxx += x * x; });
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const icept = (sy - slope * sx) / n;
  return values.map((_, x) => Math.round((icept + slope * x) * 100) / 100);
}

/* ── The card's history picker and month layout ─────────────────────────
   How far back each bad habit's card reaches, picked once for the tab and
   remembered per browser. From BAD_MONTHLY_FROM_DAYS up the history is drawn
   as calendar months rather than one long strip of days.

   ⚠️ MIRRORS the phone's HabitsScreen.tsx (BAD_STRIP_CHOICES) and
   utils/badHabitTrend.ts (badHistoryMonths). Keep the choices and layout the same. */
export const BAD_STRIP_ALL = 0;
export const BAD_STRIP_CHOICES = [
  { days: 30, label: '30D' },
  { days: 60, label: '60D' },
  { days: 90, label: '90D' },
  { days: 182, label: '6M' },
  { days: 365, label: '1Y' },
  { days: 730, label: '2Y' },
  // 0 = "All": back to the earliest history any bad habit has (badHistoryAllDays).
  { days: BAD_STRIP_ALL, label: 'All' },
];
export const BAD_STRIP_DEFAULT_DAYS = 60;

/**
 * How many days "All" covers: from the earliest thing any of these habits has
 * — a slip, a start date, or a "didn't track" range — through today. Never
 * less than the month-view threshold, so "All" is always drawn as months.
 */
export function badHistoryAllDays(habits, habitLog, today = new Date()) {
  const todayKey = dayKeyOf(today);
  let first = todayKey;
  for (const h of habits || []) {
    const slips = occurrenceDays(h.id, habitLog);
    const candidates = [slips[0], h.startDate, ...normalizeUntracked(h.untracked).map(r => r.from)];
    for (const k of candidates) if (k && DAY_KEY_RE.test(k) && k < first) first = k;
  }
  return Math.max(BAD_MONTHLY_FROM_DAYS, daysBetween(first, todayKey) + 1);
}
export const BAD_MONTHLY_FROM_DAYS = 90;

/**
 * The window from startKey to endKey as calendar months, newest month first,
 * each as Sunday-first weeks of seven day keys. Days outside the window are
 * null, so the first and current months keep their weekday columns.
 */
export function badHistoryMonths(startKey, endKey) {
  const start = dateOfDayKey(startKey);
  const end = dateOfDayKey(endKey);
  if (!start || !end || start > end) return [];
  const out = [];
  for (let y = end.getFullYear(), m = end.getMonth();
    y > start.getFullYear() || (y === start.getFullYear() && m >= start.getMonth());
    m === 0 ? (y--, m = 11) : m--) {
    const first = new Date(y, m, 1);
    const count = new Date(y, m + 1, 0).getDate();
    const cells = Array(first.getDay()).fill(null);
    for (let d = 1; d <= count; d++) {
      const key = dayKeyOf(new Date(y, m, d));
      cells.push(key >= startKey && key <= endKey ? key : null);
    }
    while (cells.length % 7) cells.push(null);
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    out.push({ key: `${y}-${pad2(m + 1)}`, label: `${MONTHS[m]} ${y}`, weeks });
  }
  return out;
}
