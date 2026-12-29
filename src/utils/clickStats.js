// Clicks per day: the counting and the maths, with no browser or Firestore in it.
//
// The website and the phone app share users/{uid}/data/clicks:
//   { days: { 'YYYY-MM-DD': { web: { <device>: n }, app: { <device>: n } } } }
// Each device writes only its own running total for the day, never an increment,
// so a write that is retried or repeated can't count the same clicks twice.
// Mirrored in PrepDay src/utils/clickStats.ts — keep the two in step.
//
// A device's own record is { device, days: { <date>: { n, sent } } }, where
// `sent` is the last total Firestore confirmed.

export function newCounter(device) {
  return { device, days: {} };
}

export function addClicks(counter, date, count = 1) {
  const day = counter.days[date] || { n: 0, sent: 0 };
  return { ...counter, days: { ...counter.days, [date]: { ...day, n: day.n + count } } };
}

/** { date: total } for the days Firestore hasn't confirmed; null when none. */
export function unsentDays(counter) {
  const out = {};
  for (const [date, d] of Object.entries(counter.days)) if (d.n !== d.sent) out[date] = d.n;
  return Object.keys(out).length ? out : null;
}

/** Note what was confirmed, and forget finished days that are fully saved. */
export function markSent(counter, sent, today) {
  const days = {};
  for (const [date, d] of Object.entries(counter.days)) {
    const next = date in sent ? { ...d, sent: Math.max(d.sent, sent[date]) } : d;
    if (date >= today || next.n !== next.sent) days[date] = next;
  }
  return { ...counter, days };
}

/** The document to merge into data/clicks. `source` is 'web' or 'app'. */
export function clicksPatch(counter, unsent, source) {
  const days = {};
  for (const [date, n] of Object.entries(unsent)) days[date] = { [source]: { [counter.device]: n } };
  return { days };
}

/** The date key `n` days before `key`. */
export function shiftDateKey(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

const sum = (byDevice) => Object.values(byDevice || {})
  .reduce((s, n) => s + (typeof n === 'number' && n > 0 ? n : 0), 0);

/**
 * Averages run over the days since counting began; earlier days are "not
 * counted yet", not zero. `last14` is oldest first, with total null before then.
 */
export function summarizeClicks(days, todayKey) {
  const on = (date) => {
    const web = sum(days?.[date]?.web);
    const app = sum(days?.[date]?.app);
    return { date, web, app, total: web + app };
  };
  const first = Object.keys(days || {}).filter(k => on(k).total > 0).sort()[0] || null;
  const inRange = (k) => first !== null && k >= first;
  const avg = (count) => {
    const keys = [];
    for (let i = 0; i < count; i++) keys.push(shiftDateKey(todayKey, i));
    const counted = keys.filter(inRange);
    return counted.length ? Math.round(counted.reduce((s, k) => s + on(k).total, 0) / counted.length) : null;
  };
  const last14 = [];
  for (let i = 13; i >= 0; i--) {
    const d = on(shiftDateKey(todayKey, i));
    last14.push(inRange(d.date) ? d : { ...d, total: null });
  }
  return { today: on(todayKey).total, avg7: avg(7), avg30: avg(30), last14, trackedSince: first };
}
