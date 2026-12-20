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

// ── Recovery: which meals a backup has that the live log lacks ──────────────

function entryKey(e) {
  if (e && e.id != null) return `id:${e.id}`;
  return `sig:${JSON.stringify([e?.mealSlot, e?.type, e?.recipeId, e?.recipeName, e?.ingredientName, e?.timestamp])}`;
}

function entryName(e) {
  return e?.recipeName || e?.ingredientName || e?.name || 'Unnamed meal';
}

/**
 * The meals `backup` holds that `current` doesn't, per date. A meal counts as
 * present when an entry with the same id is on that day. Days missing from the
 * live log come back whole (skips and notes included); on a day that still has
 * meals only the missing entries are added, and auto-suggested entries are left
 * out there because the planner rebuilds those with fresh ids.
 *
 * Returns { byDate: { date: { whole, entries } }, dates, entryCount }.
 */
export function mealsMissingFrom(current, backup) {
  const byDate = {};
  let entryCount = 0;
  for (const date of Object.keys(backup || {}).sort()) {
    const bDay = backup[date];
    const bEntries = Array.isArray(bDay?.entries) ? bDay.entries.filter(Boolean) : [];
    if (bEntries.length === 0) continue;
    const cDay = (current || {})[date];
    const cEntries = Array.isArray(cDay?.entries) ? cDay.entries.filter(Boolean) : [];
    if (cEntries.length === 0) {
      byDate[date] = { whole: true, entries: bEntries };
      entryCount += bEntries.length;
      continue;
    }
    const have = new Set(cEntries.map(entryKey));
    const missing = bEntries.filter(e => !e.autoSuggested && !have.has(entryKey(e)));
    if (missing.length) {
      byDate[date] = { whole: false, entries: missing };
      entryCount += missing.length;
    }
  }
  return { byDate, dates: Object.keys(byDate), entryCount };
}

/** `current` with the meals from mealsMissingFrom() put back. Never removes anything. */
export function applyMissingMeals(current, backup, missing) {
  const out = { ...(current || {}) };
  for (const date of missing.dates) {
    const m = missing.byDate[date];
    const cDay = out[date];
    if (m.whole) {
      out[date] = cDay ? { ...backup[date], ...cDay, entries: m.entries } : backup[date];
    } else {
      out[date] = { ...cDay, entries: [...(cDay.entries || []), ...m.entries] };
    }
  }
  return out;
}

/** Short per-day description of what a restore would add, for the preview. */
export function describeMissingMeals(missing) {
  return missing.dates.map(date => ({
    date,
    whole: missing.byDate[date].whole,
    names: missing.byDate[date].entries.map(entryName),
  }));
}
