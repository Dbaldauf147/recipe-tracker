// Reading back the events the calendar cron (api/sync-workout-calendar.js)
// already wrote. The cron imports these directly, so this is the only copy.
//
// Anything missed here is recreated on every sync, so the listing has to cover
// the whole window: the full last day in Eastern time, and every result page.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * UTC timeMin/timeMax for listing Eastern days listStart..windowEnd inclusive.
 *
 * Eastern midnight is 04:00Z or 05:00Z the NEXT day, so a bound of 23:59Z on the
 * last day hides its evening (from 7pm in winter). This overshoots to noon UTC
 * instead of working out the offset; indexSyncedEvents drops the excess.
 */
export function eventListBounds(listStart, windowEnd) {
  const next = new Date(Date.parse(`${windowEnd}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  return { timeMin: `${listStart}T00:00:00Z`, timeMax: `${next}T12:00:00Z` };
}

/** Every item across all pages. `fetchPage(pageToken)` returns one page. */
export async function collectPages(fetchPage) {
  const items = [];
  let pageToken = '';
  do {
    const page = await fetchPage(pageToken);
    items.push(...(page?.items || []));
    pageToken = page?.nextPageToken || '';
  } while (pageToken);
  return items;
}

/**
 * Key events by `date|kind`, keeping one per key and returning the rest as
 * `duplicates` to delete. The oldest wins, so the survivor is the same each run.
 * Events after windowEnd aren't ours to reconcile yet and are ignored.
 */
export function indexSyncedEvents(items, { windowEnd, kindOf }) {
  const existing = new Map();
  const duplicates = [];
  const age = (ev) => `${ev.created || ''}|${ev.id || ''}`;
  const sorted = [...(items || [])].sort((a, b) => (age(a) < age(b) ? -1 : age(a) > age(b) ? 1 : 0));
  for (const ev of sorted) {
    const date = ev.start?.date || (ev.start?.dateTime || '').slice(0, 10);
    if (!date || date > windowEnd) continue;
    const key = `${date}|${kindOf(ev, date)}`;
    if (existing.has(key)) duplicates.push(ev);
    else existing.set(key, ev);
  }
  return { existing, duplicates };
}
