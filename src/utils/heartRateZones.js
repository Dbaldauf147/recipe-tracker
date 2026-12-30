// Heart rate zones and trends for Oura workouts. Pure, so it can be tested.
//
// A workout's `heartRate.points` is [{ min, bpm }], one per minute the ring got
// a reading. Zones are worked out from those each time rather than stored, so
// changing your max heart rate re-does the past as well.

// Oura's own bands, as a share of max heart rate.
export const ZONES = [
  { zone: 0, from: 0, range: 'under 50%', color: '#86b6ef' },
  { zone: 1, from: 0.5, range: '50–59%', color: '#5598e7' },
  { zone: 2, from: 0.6, range: '60–69%', color: '#2a78d6' },
  { zone: 3, from: 0.7, range: '70–79%', color: '#1c5cab' },
  { zone: 4, from: 0.8, range: '80–89%', color: '#104281' },
  { zone: 5, from: 0.9, range: '90% and up', color: '#0b2a55' },
];

// A reading stands for the time until the next one, but no longer than this:
// past it, the ring lost the signal and nobody knows.
const MAX_GAP_MIN = 5;

export function isMaxHeartRate(v) {
  return Number.isInteger(v) && v >= 100 && v <= 240;
}

/** The usual estimate, 220 minus age. Null without a sensible age. */
export function estimateMaxHeartRate(age) {
  const a = Number(age);
  return a >= 10 && a <= 100 ? Math.round(220 - a) : null;
}

export function zoneOf(bpm, maxHr) {
  let zone = 0;
  for (const z of ZONES) if (bpm >= z.from * maxHr) zone = z.zone;
  return zone;
}

/** Each reading with the minutes it stands for. */
export function minutesAtEach(points) {
  return (points || []).map((p, i) => {
    const next = points[i + 1];
    return { bpm: p.bpm, minutes: next ? Math.min(next.min - p.min, MAX_GAP_MIN) : 1 };
  });
}

/** Minutes in zones 0 to 5, as an array of six. */
export function zoneMinutes(points, maxHr) {
  const out = [0, 0, 0, 0, 0, 0];
  for (const { bpm, minutes } of minutesAtEach(points)) out[zoneOf(bpm, maxHr)] += minutes;
  return out;
}

const withHeartRate = (workouts) => (workouts || []).filter(w => w.heartRate && w.date);

/** Kinds of workout that have heart rate, most frequent first. */
export function workoutKinds(workouts) {
  const counts = {};
  for (const w of withHeartRate(workouts)) counts[w.activity] = (counts[w.activity] || 0) + 1;
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
}

const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const sundayOf = (day) => addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
const nextMonth = (day) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
};

const average = (list) => (list.length ? Math.round(list.reduce((s, v) => s + v, 0) / list.length) : null);

/**
 * Trends up to `today` for one kind of workout ('' for all). `days` is how far
 * back to look, or null for everything.
 *
 * `workouts`  oldest first
 * `periods`   one per week, or per month past half a year. Those with no
 *             workouts are included, so a break shows as a gap.
 * `recent` / `before`  average bpm over the last 28 days and the 28 before.
 */
export function heartRateTrends(workouts, { kind = '', days = 90, today, maxHr }) {
  const matching = withHeartRate(workouts)
    .filter(w => (!kind || w.activity === kind) && w.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date) || (Date.parse(a.start) || 0) - (Date.parse(b.start) || 0));
  const from = days ? addDays(today, 1 - days) : matching[0]?.date || today;
  const list = matching.filter(w => w.date >= from);

  const monthly = Date.parse(today) - Date.parse(from) > 183 * 86400000;
  const startOf = (day) => (monthly ? `${day.slice(0, 7)}-01` : sundayOf(day));
  const periods = [];
  for (let p = startOf(from); p <= today; p = monthly ? nextMonth(p) : addDays(p, 7)) {
    const inside = list.filter(w => startOf(w.date) === p);
    const zones = [0, 0, 0, 0, 0, 0];
    if (maxHr) for (const w of inside) zoneMinutes(w.heartRate.points, maxHr).forEach((m, i) => { zones[i] += m; });
    periods.push({ start: p, count: inside.length, avg: average(inside.map(w => w.heartRate.avg)), zones });
  }

  const between = (a, b) => average(matching.filter(w => w.date >= a && w.date <= b).map(w => w.heartRate.avg));
  return {
    workouts: list,
    periods,
    monthly,
    recent: between(addDays(today, -27), today),
    before: between(addDays(today, -55), addDays(today, -28)),
  };
}
