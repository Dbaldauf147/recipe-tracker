// Turning raw Oura API v2 records into the per-day rollup Prep Day stores.
//
// Pure, so it can be tested without a ring, a token or Firestore. Used on the
// server by lib/oura.js.
//
// Every Oura record carries a `day`, already in the wearer's own timezone. A
// night belongs to the day you WAKE UP, which is also how the mobile app files
// Apple Health sleep, so the two line up without any date arithmetic here.

const toHours = (sec) => Math.round(((sec || 0) / 3600) * 10) / 10;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Only finite numbers get through. A null written over yesterday's real score
// would erase it, because the store merges field by field.
function put(target, key, value) {
  if (isNum(value)) target[key] = value;
}

// The day's main sleep: the longest one, so a nap never replaces the night.
// 'deleted' and 'rest' are periods the wearer removed or said weren't sleep.
export function mainSleepByDay(sleepRaw) {
  const out = {};
  for (const s of sleepRaw || []) {
    if (!s?.day || s.type === 'deleted' || s.type === 'rest') continue;
    if (!(s.total_sleep_duration > 0)) continue;
    if (!out[s.day] || s.total_sleep_duration > out[s.day].total_sleep_duration) out[s.day] = s;
  }
  return out;
}

export function rollupOuraDaily({ sleep, dailySleep, readiness, activity }) {
  const daily = {};
  const on = (day) => (daily[day] ||= {});

  for (const [day, s] of Object.entries(mainSleepByDay(sleep))) {
    const d = on(day);
    d.sleepHours = toHours(s.total_sleep_duration);
    // Same keys the Sleep tab reads for Apple Health and Whoop. Oura's "light"
    // is what Apple calls "core".
    d.sleepBreakdown = {
      remHours: toHours(s.rem_sleep_duration),
      deepHours: toHours(s.deep_sleep_duration),
      coreHours: toHours(s.light_sleep_duration),
      awakeHours: toHours(s.awake_time),
      inBedHours: toHours(s.time_in_bed),
    };
    put(d, 'hrv', s.average_hrv);
    put(d, 'restingHeartRate', s.lowest_heart_rate);
    put(d, 'sleepEfficiency', s.efficiency);
    put(d, 'respiratoryRate', s.average_breath);
  }
  for (const r of dailySleep || []) {
    if (r?.day) put(on(r.day), 'sleepScore', r.score);
  }
  for (const r of readiness || []) {
    if (!r?.day) continue;
    put(on(r.day), 'readiness', r.score);
    put(on(r.day), 'temperatureDeviation', r.temperature_deviation);
  }
  for (const a of activity || []) {
    if (!a?.day) continue;
    const d = on(a.day);
    put(d, 'activityScore', a.score);
    put(d, 'steps', a.steps);
    put(d, 'calories', a.total_calories);
    put(d, 'activeCalories', a.active_calories);
  }

  for (const day of Object.keys(daily)) {
    if (Object.keys(daily[day]).length === 0) delete daily[day];
  }
  return daily;
}

const readable = (activity) => String(activity || 'workout').replace(/_/g, ' ');

export function normalizeOuraWorkouts(workoutsRaw) {
  return (workoutsRaw || []).map(w => ({
    id: w.id,
    date: w.day || null,
    start: w.start_datetime || null,
    end: w.end_datetime || null,
    name: w.label || readable(w.activity),
    // The kind of workout, whatever its label, for comparing like with like.
    activity: readable(w.activity),
    intensity: w.intensity || null,
    calories: isNum(w.calories) ? Math.round(w.calories) : null,
  }));
}

// How many workouts the Oura page lists.
export const RECENT_WORKOUTS = 6;

export function latestWorkouts(workouts) {
  return [...(workouts || [])]
    .sort((a, b) => (Date.parse(b.start) || 0) - (Date.parse(a.start) || 0))
    .slice(0, RECENT_WORKOUTS);
}

// One workout's heart rate from raw { timestamp, bpm } readings, or null when
// the ring caught nothing.
//
// Readings come unevenly: every few seconds in a burst, then minutes apart. So
// they are averaged per minute first, or one dense burst would outweigh the
// rest of the workout. `max` is the highest single reading.
export function summarizeHeartRate(readings, start, end) {
  const from = Date.parse(start);
  const to = Date.parse(end);
  const minutes = new Map();
  let max = 0;
  for (const r of readings || []) {
    const t = Date.parse(r?.timestamp);
    if (!isNum(r?.bpm) || r.bpm <= 0 || !(t >= from && t <= to)) continue;
    const min = Math.floor((t - from) / 60000);
    const m = minutes.get(min) || { sum: 0, n: 0 };
    m.sum += r.bpm;
    m.n += 1;
    minutes.set(min, m);
    max = Math.max(max, r.bpm);
  }
  if (minutes.size === 0) return null;
  const perMinute = [...minutes].sort((a, b) => a[0] - b[0]).map(([min, m]) => ({ min, bpm: m.sum / m.n }));
  return {
    avg: Math.round(perMinute.reduce((s, p) => s + p.bpm, 0) / perMinute.length),
    max: Math.round(max),
    points: perMinute.map(p => ({ min: p.min, bpm: Math.round(p.bpm) })),
  };
}

// ── Stored workouts ──────────────────────────────────────────────────────
// users/{uid}/ouraWorkouts/{year} holds { workouts: { id: record } }. The
// minute-by-minute readings are one string ("0:110,1:112"): as numbers they
// would use up the document's index entries within months.

export function encodeStoredWorkout({ heartRate, ...w }, checkedAt) {
  return {
    ...w,
    checkedAt,
    hrAvg: heartRate?.avg ?? null,
    hrMax: heartRate?.max ?? null,
    hrMinutes: heartRate ? heartRate.points.map(p => `${p.min}:${p.bpm}`).join(',') : '',
  };
}

export function decodeStoredWorkout({ checkedAt, hrAvg, hrMax, hrMinutes, ...w }) { // eslint-disable-line no-unused-vars
  return {
    ...w,
    heartRate: hrMinutes ? {
      avg: hrAvg,
      max: hrMax,
      points: hrMinutes.split(',').map(s => {
        const [min, bpm] = s.split(':').map(Number);
        return { min, bpm };
      }),
    } : null,
  };
}

// Whether a stored workout's heart rate is final. The ring can take a day or
// two to upload, so a workout is looked up again until then.
const SETTLE_MS = 2 * 86400000;
export function isSettled(stored) {
  return !!stored && stored.checkedAt > (Date.parse(stored.end) || 0) + SETTLE_MS;
}

// { '2026': { '2026-01-01': {...} }, ... } — history is stored one document
// per year, see lib/oura.js.
export function groupByYear(daily) {
  const years = {};
  for (const [day, value] of Object.entries(daily || {})) {
    (years[day.slice(0, 4)] ||= {})[day] = value;
  }
  return years;
}

export function shiftDay(day, delta) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
