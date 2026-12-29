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

export function normalizeOuraWorkouts(workoutsRaw) {
  return (workoutsRaw || []).map(w => ({
    id: w.id,
    date: w.day,
    start: w.start_datetime,
    end: w.end_datetime,
    name: w.label || String(w.activity || 'workout').replace(/_/g, ' '),
    intensity: w.intensity || null,
    calories: isNum(w.calories) ? Math.round(w.calories) : null,
  }));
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
