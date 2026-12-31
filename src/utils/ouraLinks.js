// Which Oura workout a logged cardio exercise was. Pure helpers.
//
// Kept as its own map, users/{uid}/data/ouraLinks { links: { key: ouraId } },
// rather than on the logged exercise: a link then saves the moment it's made
// (the Log tab's rows only save with the button), isn't carried into the next
// session by the prefill, and can't be dropped by a save from the phone.

/** One exercise on one day, whatever its capitals or spacing. */
export function ouraLinkKey(date, exercise) {
  const name = String(exercise || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return date && name ? `${date}|${name}` : null;
}

export const isCardio = (entry) => !!entry?.exercise && String(entry.group || '').trim().toLowerCase() === 'cardio';

/** That day's Oura workouts, earliest first. */
export function ouraWorkoutsOn(workouts, date) {
  return (workouts || [])
    .filter(w => w.date === date)
    .sort((a, b) => (Date.parse(a.start) || 0) - (Date.parse(b.start) || 0));
}

const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** "7:05 AM · 32 min · 210 cal · 118 bpm avg" */
export function describeOuraWorkout(w) {
  const mins = Math.round((Date.parse(w.end) - Date.parse(w.start)) / 60000);
  return [
    w.start && fmtTime(w.start),
    mins > 0 && `${mins} min`,
    w.calories != null && `${w.calories} cal`,
    w.heartRate ? `${w.heartRate.avg} bpm avg` : 'no heart rate',
  ].filter(Boolean).join(' · ');
}

/** `fresh` over `old`, by id. Heart rate already known isn't lost to a miss. */
export function mergeOuraWorkouts(old, fresh) {
  const byId = new Map((old || []).map(w => [w.id, w]));
  for (const w of fresh || []) byId.set(w.id, w.heartRate ? w : { ...w, heartRate: byId.get(w.id)?.heartRate || null });
  return [...byId.values()];
}

export const MAX_FETCH_DAYS = 90;

/**
 * How many days back to ask Oura for so `date` is included, or 0 when there is
 * no need: it's older than Oura is asked for here, in the future, or it's
 * already stored and old enough not to change.
 */
export function daysToFetch(date, today, alreadyHave) {
  const ago = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
  if (!(ago >= 0) || ago + 2 > MAX_FETCH_DAYS || (alreadyHave && ago > 2)) return 0;
  return ago + 2;
}
