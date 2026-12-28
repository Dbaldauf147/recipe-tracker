// The "quick map" popup on the Week Plan: the first time a week is opened,
// list just the events in it that look like a trip or a meal out, so each can
// be turned into a travel day or an eating-out meal in one tap.
//
// MIRRORED by the PrepDay app's src/utils/weekEventMapping.ts — same rules for
// which events are listed, same `weekEventMapSeen` user-doc field. The website
// also keeps `weekEventMapSeenWeb`, its own first visits: a week opened on the
// phone still gets its popup here while something in it is unmapped (see
// shouldOfferMap). Pure: runs under `npm test`.

export const MAP_MEAL_SLOTS = ['breakfast', 'lunch', 'dinner'];

/**
 * Input: per-date lists of { key, title, allDay, sortAt (start ms), source
 * (calendar name, 'Rally' or 'Vote') }.
 * Output rows: { key, title, source, allDay, sortAt, dates (this week, today
 * on), kind: 'travel' | 'meal', slot: 'breakfast' | 'lunch' | 'dinner' | null }.
 */

// Never offered: election dates, and the workouts the Prep Day sync writes
// into its own calendar (timed, so they'd otherwise pass for dinners).
const IGNORED_SOURCES = new Set(['vote', 'prep day']);

const TRAVEL_RE = /\b(flights?|fly(ing)?|airport|trip|travel(l?ing)?|vacation|holiday|hotel|airbnb|cruise|getaway|road ?trip|out of town|ooo|pto|camping)\b|✈|🛫|🛬|🏝|🧳/i;
const BREAKFAST_RE = /\b(breakfast|brunch)\b/i;
const LUNCH_RE = /\blunch\b/i;
const DINNER_RE = /\b(dinner|supper)\b/i;
const MEAL_RE = /\b(restaurant|reservation|resy|opentable|drinks|happy hour|bbq|barbe?cue|cookout|potluck|tasting|date night|eat(ing)? out|food|pizza|sushi|tacos?|steakhouse|bistro|grill|wings|burgers?|ramen|pho|brewery|winery)\b|🍽|🍔|🍕|🍣|🍷|🍻/i;

/** The meal a title names outright, if any. */
export function slotFromTitle(title) {
  if (BREAKFAST_RE.test(title)) return 'breakfast';
  if (LUNCH_RE.test(title)) return 'lunch';
  if (DINNER_RE.test(title)) return 'dinner';
  return null;
}

/**
 * The meal a start time falls in. `strict` (for an event whose title says
 * nothing about food) keeps to the hours people actually sit down to eat, so a
 * 10 AM meeting isn't offered as breakfast out.
 */
export function slotFromTime(ms, strict) {
  const d = new Date(ms);
  if (isNaN(d.getTime())) return null;
  const m = d.getHours() * 60 + d.getMinutes();
  if (strict) {
    if (m >= 11 * 60 + 30 && m <= 13 * 60 + 30) return 'lunch';
    if (m >= 17 * 60 + 30 && m <= 20 * 60 + 30) return 'dinner';
    return null;
  }
  if (m >= 5 * 60 && m < 10 * 60 + 30) return 'breakfast';
  if (m >= 10 * 60 + 30 && m < 15 * 60) return 'lunch';
  if (m >= 16 * 60 && m < 23 * 60) return 'dinner';
  return null;
}

/**
 * The events in `days` (today or later) worth a quick mapping, one row per
 * event even when it spans several days, in date order.
 *
 * A trip: a travel word in the title, or an all-day event over two or more
 * days. A meal: a meal or food word in the title, a Rally plan, or a timed
 * event that starts at lunch or dinner time. Everything else is left out.
 */
export function mappableEvents(byDate, days, todayKey) {
  const groups = new Map();
  for (const date of days) {
    if (date < todayKey) continue;
    for (const ev of byDate[date] || []) {
      if (!ev || !ev.title || IGNORED_SOURCES.has(String(ev.source || '').trim().toLowerCase())) continue;
      const g = groups.get(ev.key);
      if (g) { if (!g.dates.includes(date)) g.dates.push(date); }
      else groups.set(ev.key, { ev, dates: [date] });
    }
  }
  const out = [];
  for (const { ev, dates } of groups.values()) {
    const title = ev.title.trim();
    const base = {
      key: ev.key, title, source: ev.source || '', allDay: !!ev.allDay,
      sortAt: ev.allDay ? 0 : Number(ev.sortAt) || 0, dates,
    };
    if (TRAVEL_RE.test(title) || (ev.allDay && dates.length >= 2)) {
      out.push({ ...base, kind: 'travel', slot: null });
      continue;
    }
    const named = slotFromTitle(title);
    const foodish = !!named || MEAL_RE.test(title);
    const isRally = String(ev.source).toLowerCase() === 'rally';
    let slot = named;
    if (!slot && !ev.allDay) slot = slotFromTime(base.sortAt, !foodish && !isRally);
    if (!slot && (foodish || isRally)) slot = 'dinner';
    if (!slot) continue;
    out.push({ ...base, kind: 'meal', slot });
  }
  return out.sort((a, b) => (a.dates[0] === b.dates[0]
    ? (a.allDay === b.allDay ? a.sortAt - b.sortAt : a.allDay ? -1 : 1)
    : a.dates[0] < b.dates[0] ? -1 : 1));
}

/** Has this event been dealt with already: its trip marked, or its meal out? */
export function isEventMapped(ev, dailyLog) {
  const log = dailyLog || {};
  if (ev.dates.every(d => log[d]?.daySkipped)) return true;
  if (ev.dates.length !== 1) return false;
  const out = log[ev.dates[0]]?.eatingOutMeals;
  if (!Array.isArray(out)) return false;
  return ev.kind === 'meal' ? out.includes(ev.slot) : out.length > 0;
}

/**
 * Should the popup open by itself for this week? Once per week on the website.
 * If the phone already showed the week, only when that left something unmapped.
 */
export function shouldOfferMap({ weekKey, events, seenHere, seenAnywhere, dailyLog }) {
  if (events.length === 0 || seenHere.includes(weekKey)) return false;
  return !seenAnywhere.includes(weekKey) || events.some(ev => !isEventMapped(ev, dailyLog));
}

/** How many weeks of "already shown" are remembered. */
export const SEEN_WEEKS_KEPT = 26;

/** The seen-weeks list, cleaned: dates only, unique, newest last. */
export function normalizeSeenWeeks(raw) {
  if (!Array.isArray(raw)) return [];
  const set = new Set(raw.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)));
  return [...set].sort().slice(-SEEN_WEEKS_KEPT);
}

/** `seen` with `weekKey` added; the same array when it's already there. */
export function withSeenWeek(seen, weekKey) {
  if (seen.includes(weekKey)) return seen;
  return normalizeSeenWeeks([...seen, weekKey]);
}
