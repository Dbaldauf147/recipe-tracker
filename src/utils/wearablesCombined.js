// Whoop and Oura side by side, one record per day. Pure, so it can be tested
// without either account.
//
// Days are named after the morning you woke up. Oura already does that; Whoop's
// own `date` is the day you fell asleep, so its records are placed by the
// `wakeDate` that lib/whoop.js works out. Matching on `date` would compare one
// night on the ring with a different night on the band.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const hours = (min) => (isNum(min) ? min / 60 : undefined);

/**
 * Every number either device gives us. `whoop` and `oura` name the field on a
 * day's record. Where both are set the two measure the same thing and are
 * averaged, unless `average: false`: the scores are each company's own formula,
 * so a mean of them would mean nothing.
 */
export const METRICS = [
  { key: 'recovery', group: 'Recovery', label: 'Recovery / readiness', whoop: 'recovery', oura: 'readiness', average: false },
  { key: 'hrv', group: 'Recovery', label: 'HRV', unit: 'ms', whoop: 'hrv', oura: 'hrv' },
  { key: 'rhr', group: 'Recovery', label: 'Resting heart rate', unit: 'bpm', whoop: 'rhr', oura: 'restingHeartRate' },
  { key: 'resp', group: 'Recovery', label: 'Breaths per minute', digits: 1, whoop: 'resp', oura: 'respiratoryRate' },
  { key: 'spo2', group: 'Recovery', label: 'Blood oxygen', unit: '%', digits: 1, whoop: 'spo2' },
  { key: 'skinTemp', group: 'Recovery', label: 'Skin temperature', unit: '°C', digits: 1, whoop: 'skinTemp' },
  { key: 'tempDev', group: 'Recovery', label: 'Temperature vs. your normal', unit: '°C', digits: 1, signed: true, oura: 'temperatureDeviation' },

  { key: 'sleep', group: 'Sleep', label: 'Time asleep', format: 'hours', whoop: 'sleepHours', oura: 'sleepHours' },
  { key: 'sleepScore', group: 'Sleep', label: 'Sleep performance / score', whoop: 'sleepPerformance', oura: 'sleepScore', average: false },
  { key: 'deep', group: 'Sleep', label: 'Deep', format: 'hours', whoop: 'deepHours', oura: 'deepHours' },
  { key: 'rem', group: 'Sleep', label: 'REM', format: 'hours', whoop: 'remHours', oura: 'remHours' },
  { key: 'light', group: 'Sleep', label: 'Light', format: 'hours', whoop: 'lightHours', oura: 'coreHours' },
  { key: 'awake', group: 'Sleep', label: 'Awake in bed', format: 'hours', whoop: 'awakeHours', oura: 'awakeHours' },
  { key: 'inBed', group: 'Sleep', label: 'Time in bed', format: 'hours', whoop: 'inBedHours', oura: 'inBedHours' },
  { key: 'efficiency', group: 'Sleep', label: 'Sleep efficiency', unit: '%', whoop: 'efficiency', oura: 'sleepEfficiency' },
  { key: 'consistency', group: 'Sleep', label: 'Sleep consistency', unit: '%', whoop: 'consistency' },

  { key: 'calories', group: 'Activity', label: 'Calories burned', whoop: 'calories', oura: 'calories' },
  { key: 'activeCalories', group: 'Activity', label: 'Active calories', oura: 'activeCalories' },
  { key: 'strain', group: 'Activity', label: 'Day strain', digits: 1, whoop: 'strain' },
  { key: 'steps', group: 'Activity', label: 'Steps', oura: 'steps' },
  { key: 'activityScore', group: 'Activity', label: 'Activity score', oura: 'activityScore' },
  { key: 'avgHr', group: 'Activity', label: 'Average heart rate', unit: 'bpm', whoop: 'avgHr' },
  { key: 'maxHr', group: 'Activity', label: 'Max heart rate', unit: 'bpm', whoop: 'maxHr' },
];

export const METRIC = Object.fromEntries(METRICS.map(m => [m.key, m]));

/** Whoop's separate lists → { [wake day]: flat record }. */
export function whoopByWakeDay({ cycles, recovery, sleep } = {}) {
  const days = {};
  const put = (day, values) => {
    if (!day) return;
    for (const [k, v] of Object.entries(values)) if (isNum(v)) (days[day] ||= {})[k] = v;
  };
  // Oldest first, so if two cycles land on one day the later one stands.
  const inOrder = (list) => [...(list || [])].sort((a, b) => String(a.start || a.createdAt).localeCompare(String(b.start || b.createdAt)));

  for (const c of inOrder(cycles)) {
    // Whoop sends 0 for a cycle it hasn't scored.
    put(c.wakeDate, { strain: c.strain, calories: c.calories || undefined, avgHr: c.avgHeartRate, maxHr: c.maxHeartRate });
  }
  for (const r of inOrder(recovery)) {
    put(r.wakeDate, { recovery: r.recoveryScore, hrv: r.hrv, rhr: r.restingHeartRate, spo2: r.spo2, skinTemp: r.skinTempC });
  }
  // The night is the longest sleep of the day; the rest are naps.
  const nights = {};
  for (const s of sleep || []) {
    if (s.wakeDate && s.durationMin > (nights[s.wakeDate]?.durationMin || 0)) nights[s.wakeDate] = s;
  }
  for (const [day, s] of Object.entries(nights)) {
    put(day, {
      sleepHours: hours(s.durationMin), inBedHours: hours(s.inBedMin),
      remHours: hours(s.remMin), deepHours: hours(s.deepMin),
      lightHours: hours(Math.max(0, s.durationMin - s.remMin - s.deepMin)),
      awakeHours: hours(Math.max(0, s.inBedMin - s.durationMin)),
      sleepPerformance: s.performance, consistency: s.consistency,
      efficiency: s.efficiency, resp: s.respiratoryRate,
    });
  }
  return days;
}

/** { [day]: { whoop: {...}, oura: {...} } }, either side missing if it has nothing. */
export function combineDays(whoop, ouraDaily) {
  const days = {};
  for (const [day, rec] of Object.entries(whoopByWakeDay(whoop))) (days[day] ||= {}).whoop = rec;
  for (const [day, { sleepBreakdown, ...rest }] of Object.entries(ouraDaily || {})) {
    (days[day] ||= {}).oura = { ...rest, ...sleepBreakdown };
  }
  return days;
}

/** One metric on one day: { whoop, oura, combined }, null where there's nothing. */
export function readMetric(day, metric) {
  const pick = (src) => {
    const v = metric[src] && day?.[src]?.[metric[src]];
    return isNum(v) ? v : null;
  };
  const whoop = pick('whoop');
  const oura = pick('oura');
  if (metric.average === false) return { whoop, oura, combined: null };
  const both = whoop != null && oura != null;
  return { whoop, oura, combined: both ? (whoop + oura) / 2 : whoop ?? oura };
}

export function formatMetric(value, { format, digits = 0, unit, signed } = {}) {
  if (value == null) return '—';
  if (format === 'hours') {
    const min = Math.round(value * 60);
    return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
  }
  const text = value.toLocaleString('en-US', {
    minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: signed ? 'exceptZero' : 'auto',
  });
  if (!unit) return text;
  return unit === '%' ? `${text}%` : `${text} ${unit}`;
}

/** The newest day with a night on it: an hour of steps shouldn't be the headline. */
export function newestDay(days) {
  const keys = Object.keys(days).sort();
  const slept = keys.filter(d => ['sleep', 'recovery'].some(k => {
    const r = readMetric(days[d], METRIC[k]);
    return r.whoop != null || r.oura != null;
  }));
  return slept.pop() || keys.pop() || null;
}

const HALF = 0.5;

/**
 * Both workout lists as one, newest first. A session both devices recorded
 * becomes a single row: they overlap for at least half of the shorter one, and
 * each is used once, best overlap first.
 */
export function combineWorkouts(whoopList, ouraList) {
  const span = (w) => [Date.parse(w.start), Date.parse(w.end)];
  const pairs = [];
  (whoopList || []).forEach((w, i) => (ouraList || []).forEach((o, j) => {
    const [ws, we] = span(w);
    const [os, oe] = span(o);
    const overlap = Math.min(we, oe) - Math.max(ws, os);
    if (overlap > 0 && overlap >= HALF * Math.min(we - ws, oe - os)) pairs.push({ i, j, overlap });
  }));
  pairs.sort((a, b) => b.overlap - a.overlap);
  const ouraFor = new Map();
  const used = new Set();
  for (const { i, j } of pairs) {
    if (ouraFor.has(i) || used.has(j)) continue;
    ouraFor.set(i, ouraList[j]);
    used.add(j);
  }

  // Whoop calls anything it can't name "activity".
  const vague = (name) => !name || /^(activity|workout|other)$/i.test(name);
  const row = (w, o) => {
    const cals = [w?.calories, o?.calories].filter(c => isNum(c) && c > 0);
    const whoopName = w && String(w.sportName).replace(/[_-]+/g, ' ');
    return {
      id: `${w?.id ?? ''}|${o?.id ?? ''}`,
      name: (vague(whoopName) && !vague(o?.name) ? o.name : whoopName || o?.name) || 'Workout',
      date: w?.date || o?.date,
      at: Date.parse(w?.start || o?.start) || 0,
      sources: [w && 'Whoop', o && 'Oura'].filter(Boolean),
      strain: isNum(w?.strain) ? w.strain : null,
      intensity: o?.intensity || null,
      calories: cals.length ? Math.round(cals.reduce((a, b) => a + b, 0) / cals.length) : null,
    };
  };
  return [
    ...(whoopList || []).map((w, i) => row(w, ouraFor.get(i))),
    ...(ouraList || []).filter((_, j) => !used.has(j)).map(o => row(null, o)),
  ].sort((a, b) => b.at - a.at);
}
