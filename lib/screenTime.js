// App screen time logged from iOS Shortcuts automations.
//
// iOS gives no app (and no Shortcut) access to the Screen Time numbers, so the
// time is measured instead: a personal automation fires "Instagram opened" and
// "Instagram closed", each one a single Get Contents of URL to
// /api/screen-time. The server remembers when the app opened and, on close,
// credits the gap to that day. Keeping the clock here means each automation is
// one action with nothing saved on the phone.
//
// Stored as users/{uid}/data/screenTime:
//   { open: { instagram: <ms> }, days: { 'YYYY-MM-DD': { instagram: <seconds> } } }
// The PrepDay app reads the same doc for the stats in Preferences.

export const DEFAULT_APP = 'instagram';
export const DEFAULT_TZ = 'America/New_York';
/**
 * A session longer than this is a missed "closed" event (phone died, no
 * signal when the automation ran), not four hours of scrolling. Dropping it
 * costs one session; crediting it would wreck that day's number.
 */
export const MAX_SESSION_SECONDS = 4 * 60 * 60;

const APP_RE = /^[a-z0-9_-]{1,32}$/;

/** The app key to log under, or null when it isn't a plain short slug. */
export function cleanApp(raw) {
  const app = String(raw ?? DEFAULT_APP).trim().toLowerCase() || DEFAULT_APP;
  return APP_RE.test(app) ? app : null;
}

/** An IANA zone the runtime knows, else the default. */
export function cleanTz(raw) {
  const tz = String(raw || '').trim();
  if (!tz) return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

/** 'YYYY-MM-DD' for the instant `ms` on the wall clock of `tz`. */
export function dateKeyIn(ms, tz = DEFAULT_TZ) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(ms)).map(p => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** The date key `n` days before `key` (calendar arithmetic, no time zone). */
export function shiftDateKey(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d - n));
  return t.toISOString().slice(0, 10);
}

/**
 * Apply one open/close event to the stored doc.
 *
 * Returns `{ openAt, credit }`: the new open timestamp for this app (null to
 * clear it) and, on a valid close, `{ dateKey, seconds }` to add. The session
 * counts toward the day it STARTED on, so a 23:50–00:20 session is one entry,
 * not two halves.
 *
 * - open: starts the clock. An earlier open with no close is overwritten —
 *   its length is unknowable, so it is not guessed at.
 * - close with no open, or an implausible gap: nothing is credited.
 */
export function applyEvent(prevOpenAt, event, nowMs, tz = DEFAULT_TZ) {
  if (event === 'open') return { openAt: nowMs, credit: null };
  if (event !== 'close') throw new Error(`Unknown event: ${event}`);
  if (typeof prevOpenAt !== 'number' || !Number.isFinite(prevOpenAt)) {
    return { openAt: null, credit: null };
  }
  const seconds = Math.round((nowMs - prevOpenAt) / 1000);
  if (seconds <= 0 || seconds > MAX_SESSION_SECONDS) return { openAt: null, credit: null };
  return { openAt: null, credit: { dateKey: dateKeyIn(prevOpenAt, tz), seconds } };
}

/** Minutes elapsed since local midnight in `tz` at instant `ms`. */
export function minutesSinceMidnight(ms, tz = DEFAULT_TZ) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(ms)).map(p => [p.type, p.value]),
  );
  return (Number(parts.hour) % 24) * 60 + Number(parts.minute) + Number(parts.second) / 60;
}

/**
 * A Screen Time usage mark from the PrepDay app's DeviceActivity monitor:
 * "Instagram has now been used for `minutes` minutes today". iOS fires one
 * event per mark (5, 10, 15 …), each a cumulative total for the day.
 *
 * Returns `{ dateKey, seconds }` to store as the day's total, or null to
 * ignore. Stored with max(), never added: a mark re-sent or arriving out of
 * order can't inflate the day, and a later mark covers a missed one.
 *
 * A mark claiming more minutes than have passed since local midnight is
 * dropped. That is iOS firing thresholds early (a known DeviceActivity bug
 * around interval start), or yesterday's last mark arriving just after
 * midnight — either way it isn't today's usage.
 */
export function applyThreshold(prevSeconds, minutes, nowMs, tz = DEFAULT_TZ) {
  const m = Number(minutes);
  if (!Number.isInteger(m) || m <= 0 || m > 24 * 60) return null;
  if (m > minutesSinceMidnight(nowMs, tz) + 1) return null;
  const seconds = m * 60;
  const prev = typeof prevSeconds === 'number' && Number.isFinite(prevSeconds) ? prevSeconds : 0;
  if (seconds <= prev) return null;
  return { dateKey: dateKeyIn(nowMs, tz), seconds };
}

function minutesOn(days, key, app) {
  const s = days?.[key]?.[app];
  return typeof s === 'number' && s > 0 ? s / 60 : 0;
}

/**
 * Today's number and the trend around it.
 *
 * Averages run over the days since tracking began, not a flat 7 or 30: in the
 * first week a day without data is "not tracked yet", and counting it as zero
 * would show a falling trend that is just the setup date.
 */
export function summarizeScreenTime(days, todayKey, app = DEFAULT_APP) {
  const tracked = Object.keys(days || {}).filter(k => minutesOn(days, k, app) > 0).sort();
  const firstKey = tracked[0] || null;
  const inRange = (key) => firstKey !== null && key >= firstKey && key <= todayKey;

  const avg = (from, count) => {
    const keys = [];
    for (let i = from; i < from + count; i++) {
      const k = shiftDateKey(todayKey, i);
      if (inRange(k)) keys.push(k);
    }
    if (!keys.length) return null;
    return Math.round(keys.reduce((s, k) => s + minutesOn(days, k, app), 0) / keys.length);
  };

  const last14 = [];
  for (let i = 13; i >= 0; i--) {
    const k = shiftDateKey(todayKey, i);
    last14.push({ date: k, minutes: inRange(k) ? Math.round(minutesOn(days, k, app)) : null });
  }

  const avg7 = avg(0, 7);
  const prevAvg7 = avg(7, 7);
  return {
    app,
    today: Math.round(minutesOn(days, todayKey, app)),
    yesterday: inRange(shiftDateKey(todayKey, 1)) ? Math.round(minutesOn(days, shiftDateKey(todayKey, 1), app)) : null,
    avg7,
    prevAvg7,
    avg30: avg(0, 30),
    change7: avg7 !== null && prevAvg7 ? Math.round(((avg7 - prevAvg7) / prevAvg7) * 100) : null,
    last14,
    trackedSince: firstKey,
  };
}

/** How far back the weekly email's history line looks. */
export const HISTORY_DAYS = 90;
/** Fewer tracked days than this can't say what a usual Tuesday looks like. */
const MIN_WEEKDAY_HISTORY = 14;

/**
 * One finished week against the 90 days before it, for the weekly email.
 * `weekDays` is its seven date keys, Sunday first.
 *
 * `usual` is the line's value for each day: the average for that same weekday
 * over the 90 days, or, until there are two weeks of history, the plain average
 * of the days so far (`byWeekday` says which). The week itself is left out of
 * its own comparison. As above, a day before tracking began is null (unknown),
 * and one after it with nothing logged is 0.
 *
 * Null when nothing had been tracked by the end of the week.
 */
export function summarizeUsageWeek(days, weekDays, app = DEFAULT_APP) {
  const firstKey = Object.keys(days || {}).filter(k => minutesOn(days, k, app) > 0).sort()[0];
  if (!firstKey || firstKey > weekDays[6]) return null;
  const mean = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

  const history = []; // { slot: index of the matching weekday, minutes }
  for (let i = 1; i <= HISTORY_DAYS; i++) {
    const key = shiftDateKey(weekDays[0], i);
    if (key < firstKey) break;
    history.push({ slot: 6 - ((i - 1) % 7), minutes: minutesOn(days, key, app) });
  }
  const byWeekday = history.length >= MIN_WEEKDAY_HISTORY;
  const usualPerDay = mean(history.map(h => h.minutes));
  const rows = weekDays.map((date, slot) => ({
    date,
    minutes: date >= firstKey ? minutesOn(days, date, app) : null,
    usual: byWeekday ? mean(history.filter(h => h.slot === slot).map(h => h.minutes)) : usualPerDay,
  }));
  return {
    app, days: rows, byWeekday, historyDays: history.length, usualPerDay,
    perDay: mean(rows.filter(d => d.minutes !== null).map(d => d.minutes)),
    total: rows.reduce((sum, d) => sum + (d.minutes || 0), 0),
  };
}

/** 95 → "1h 35m", 40 → "40m". */
export function fmtMinutes(min) {
  if (min === null || min === undefined) return '—';
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

const appLabel = (app) => app.charAt(0).toUpperCase() + app.slice(1);
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const shortDay = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
};

function trendLine(s) {
  if (s.change7 === null) return null;
  if (s.change7 === 0) return 'Same as the week before';
  return `${Math.abs(s.change7)}% ${s.change7 < 0 ? 'less' : 'more'} than the week before (${fmtMinutes(s.prevAvg7)}/day)`;
}

/** The daily email: subject, plain text and an HTML body (bars as table cells). */
export function renderScreenTimeEmail(s) {
  const label = appLabel(s.app);
  const subject = `${label}: ${fmtMinutes(s.today)} today · 7-day avg ${fmtMinutes(s.avg7)}`;
  const trend = trendLine(s);

  const textRows = s.last14
    .filter(d => d.minutes !== null)
    .map(d => `${shortDay(d.date)}  ${fmtMinutes(d.minutes)}`);
  const text = [
    `${label} today: ${fmtMinutes(s.today)}`,
    `Yesterday: ${fmtMinutes(s.yesterday)}`,
    `7-day average: ${fmtMinutes(s.avg7)}/day`,
    trend,
    `30-day average: ${fmtMinutes(s.avg30)}/day`,
    '',
    'Last 14 days:',
    ...textRows,
  ].filter(l => l !== null).join('\n');

  const max = Math.max(1, ...s.last14.map(d => d.minutes || 0));
  const bars = s.last14.map(d => {
    const w = d.minutes ? Math.max(2, Math.round((d.minutes / max) * 100)) : 0;
    return `<tr>
      <td style="padding:3px 8px 3px 0;font-size:13px;color:#555;white-space:nowrap;">${esc(shortDay(d.date))}</td>
      <td style="padding:3px 0;width:100%;">${w ? `<div style="background:#c13584;height:14px;border-radius:3px;width:${w}%;"></div>` : ''}</td>
      <td style="padding:3px 0 3px 8px;font-size:13px;color:#222;text-align:right;white-space:nowrap;">${d.minutes === null ? '—' : esc(fmtMinutes(d.minutes))}</td>
    </tr>`;
  }).join('');

  const stat = (k, v) => `<td style="padding:8px;text-align:center;"><div style="font-size:12px;color:#777;">${esc(k)}</div><div style="font-size:20px;font-weight:700;color:#222;">${esc(v)}</div></td>`;
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;color:#222;">
    <h2 style="margin:0 0 4px;">${esc(label)} screen time</h2>
    <p style="margin:0 0 12px;color:#777;font-size:13px;">Logged by your Shortcuts automations${s.trackedSince ? ` since ${esc(s.trackedSince)}` : ''}.</p>
    <table role="presentation" style="width:100%;border-collapse:collapse;background:#f7f7f7;border-radius:8px;"><tr>
      ${stat('Today', fmtMinutes(s.today))}${stat('7-day avg', fmtMinutes(s.avg7))}${stat('30-day avg', fmtMinutes(s.avg30))}
    </tr></table>
    ${trend ? `<p style="margin:12px 0;font-size:14px;">${esc(trend)}</p>` : ''}
    <h3 style="margin:16px 0 6px;font-size:15px;">Last 14 days</h3>
    <table role="presentation" style="width:100%;border-collapse:collapse;">${bars}</table>
  </div>`;

  return { subject, text, html };
}
