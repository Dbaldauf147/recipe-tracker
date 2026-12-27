// Pure helpers behind weightLogSync.js.
//
// Weigh-ins are stored as an array of { date, weight, unit? }, one per date.
// The save engine (dailyLogSyncCore.js) works on { date: value } maps, so these
// convert between the two.

export const WEIGHT_KEY = 'sunday-weight-log';
export const WEIGHT_PENDING_KEY = 'sunday-weight-log-pending';

/** Rows still being typed (no date or no weight yet) aren't weigh-ins: skipped. */
export function weightsToMap(rows) {
  const out = {};
  for (const e of Array.isArray(rows) ? rows : []) {
    if (e?.date && e.weight) out[e.date] = e;
  }
  return out;
}

/** Back to the stored array, oldest first. */
export function mapToWeights(map) {
  return Object.keys(map || {}).sort().map(d => map[d]).filter(Boolean);
}

/**
 * The server's weigh-ins with this browser's unsaved dates laid over them, for
 * when a server copy is about to replace the local one.
 */
export function overlayPendingWeights(remote, local, pendingDates) {
  if (!pendingDates?.length) return remote;
  const out = weightsToMap(remote);
  const mine = weightsToMap(local);
  for (const d of pendingDates) {
    if (mine[d]) out[d] = mine[d];
    else delete out[d];
  }
  return mapToWeights(out);
}

/**
 * What an open Weight page should show after the stored log changed: the stored
 * weigh-ins, plus any row the user is still filling in. Returns `shown` itself
 * when nothing differs, so React can skip the render.
 */
export function reloadShownWeights(shown, stored) {
  const have = weightsToMap(stored);
  const blank = shown.filter(e => !e.weight && !have[e.date]);
  const next = [...mapToWeights(have), ...blank].sort((a, b) => a.date.localeCompare(b.date));
  const same = JSON.stringify([...shown].sort((a, b) => a.date.localeCompare(b.date))) === JSON.stringify(next);
  return same ? shown : next;
}
