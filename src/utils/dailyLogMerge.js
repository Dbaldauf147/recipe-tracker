// Per-date helpers for the meal log (users/{uid}/data/dailyLog).
//
// The log is one big { 'YYYY-MM-DD': day } map saved as a single document, and
// more than one writer holds a copy of it: this tab's Track Meals page, the
// Week Plan's embedded grid, the Week Plan page itself, Special Meals, another
// browser, and the phone. Writing a whole copy back is how one writer's stale
// copy erased another's meals. So every write is reduced to the DATES the user
// actually changed, and only those dates are laid over the latest server copy —
// the same per-date merge the mobile app's flush uses (dailyLogStore.ts).

function sameDay(a, b) {
  if (a === b) return true;
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Dates whose day differs between two logs (added, changed, or removed). */
export function changedDates(prevLog, nextLog) {
  const prev = prevLog || {};
  const next = nextLog || {};
  const out = [];
  for (const d of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (!sameDay(prev[d], next[d])) out.push(d);
  }
  return out.sort();
}

/**
 * Copy of `base` with `dates` taken from `src`. A date `src` doesn't hold is
 * removed — removing a day is an edit too.
 */
export function overlayDates(base, src, dates) {
  const out = { ...(base || {}) };
  const from = src || {};
  for (const d of dates || []) {
    if (from[d] === undefined) delete out[d];
    else out[d] = from[d];
  }
  return out;
}

/**
 * What this browser's local copy should become after the server answers:
 * the server's day wherever it has one, this browser's day where the server
 * has none (never-synced history is not this function's to throw away), and
 * this browser's version of every date still waiting to be saved.
 */
export function refreshLocalFromRemote(local, remote, pendingDates) {
  const out = { ...(local || {}), ...(remote || {}) };
  return overlayDates(out, local, pendingDates);
}
