// The three kinds of cardio on the Goals page, after Andrew Huberman's advice.
//
// `from`/`to` are shares of max heart rate. Each is a row in the goals table:
// minutes a week at that heart rate, counted from Oura workouts. `minutes` is
// the goal until you set one: the low end of `duration`, so one session.
import { minutesAtEach } from './heartRateZones.js';
import { ouraWorkoutsOn } from './ouraLinks.js';

export const CARDIO_GOALS = [
  {
    key: 'long', goalKey: 'cardioLong', label: 'Zone 2 cardio', icon: '🥾', minutes: 45, step: 5, max: 300,
    title: 'Long, low intensity',
    tag: 'Zone 2',
    duration: '45–75 min',
    from: 0.6,
    to: 0.7,
    feel: 'Nose-breathing pace; you can hold a conversation',
    why: 'Improves stroke volume (blood pumped per beat) and mitochondrial efficiency.',
    examples: 'Brisk walking, rucking or weighted hike, jogging, cycling, swimming',
  },
  {
    key: 'tempo', goalKey: 'cardioTempo', label: 'Tempo cardio', icon: '💓', minutes: 25, step: 5, max: 300,
    title: 'Moderate intensity',
    tag: 'Tempo',
    duration: '25–35 min',
    from: 0.75,
    to: 0.85,
    feel: 'Breathing hard; talking is difficult',
    why: 'Builds sustained cardiovascular stamina and lactate clearance.',
    examples: 'Faster-paced run, rowing, stair climber, steady cycling',
  },
  {
    key: 'intervals', goalKey: 'cardioIntervals', label: 'HIIT cardio', icon: '⚡', minutes: 6, step: 1, max: 60,
    title: 'High-intensity intervals',
    tag: 'HIIT / VO₂ max',
    duration: '6–17 min',
    durationNote: 'total work and rest',
    from: 0.9,
    to: 0.95,
    feel: 'All-out sprint effort',
    why: 'Maximizes VO₂ max and peak cardiac output.',
    examples: '8–12 rounds of 20–30 seconds all-out with 10 seconds rest, on an Assault bike, rower or uphill sprints',
  },
];

export const CARDIO_NOTES = [
  { label: 'Weekly total', only: 'long', text: 'Alongside one dedicated Zone 2 workout, 150–200 total minutes of Zone 2 movement a week, through daily brisk walks and active errands.' },
  { label: 'Recovery', text: 'Do cardio on non-lifting days, and leave at least 48 hours between heavy lower-body lifting and high-intensity sprints.' },
];

export const percentRange = (g) => `${Math.round(g.from * 100)}–${Math.round(g.to * 100)}%`;

/** "111–130 bpm", or null when max heart rate isn't known. */
export function bpmRange(g, maxHr) {
  return maxHr ? `${Math.round(g.from * maxHr)}–${Math.round(g.to * maxHr)} bpm` : null;
}

/** "110–128 bpm", or the share of max when that isn't known. */
export const cardioRange = (g, maxHr) => bpmRange(g, maxHr) || `${percentRange(g)} of max heart rate`;

/** Which goal a heart rate counts toward, or null between the ranges. Matches
 *  the bpm shown on the page, ends included. Going above the top range is still
 *  a hard interval. */
export function cardioGoalAt(bpm, maxHr) {
  const g = CARDIO_GOALS.findLast(x => bpm >= Math.round(x.from * maxHr));
  if (!g) return null;
  return g.key === 'intervals' || bpm <= Math.round(g.to * maxHr) ? g.goalKey : null;
}

// Oura records these as workouts too, and they aren't cardio.
const NOT_CARDIO = /strength|weight ?(lift|train)|yoga|pilates|stretch|meditat|sauna/i;

const isCounted = (w) => !!w.heartRate && !NOT_CARDIO.test(w.activity || '');
const noMinutes = () => Object.fromEntries(CARDIO_GOALS.map(g => [g.goalKey, 0]));

/** One workout's minutes toward each goal, whether or not its kind counts. */
function workoutMinutes(w, maxHr) {
  const out = noMinutes();
  for (const { bpm, minutes } of minutesAtEach(w.heartRate?.points)) {
    const key = cardioGoalAt(bpm, maxHr);
    if (key) out[key] += minutes;
  }
  return out;
}

/** One day's workouts, earliest first, each with the minutes it added to a goal.
 *  The minutes add up to that day in cardioMinutesByDay. `skipped` is why a
 *  workout doesn't count: 'kind' (strength, yoga…) or 'noHeartRate'. */
export function cardioWorkoutsOn(workouts, date, goalKey, maxHr) {
  return ouraWorkoutsOn(workouts, date).map(workout => ({
    workout,
    minutes: isCounted(workout) && maxHr ? workoutMinutes(workout, maxHr)[goalKey] : 0,
    skipped: isCounted(workout) ? null : NOT_CARDIO.test(workout.activity || '') ? 'kind' : 'noHeartRate',
  }));
}

/**
 * { 'YYYY-MM-DD': { cardioLong, cardioTempo, cardioIntervals } } in minutes.
 *
 * A day the ring has data for but no cardio is zeros. A day it has none for, or
 * from before the first stored workout, is left out: unknown, not a miss.
 */
export function cardioMinutesByDay(workouts, ringDays, maxHr) {
  const out = {};
  if (!maxHr) return out;
  const list = (workouts || []).filter(w => w?.date);
  const first = list.reduce((min, w) => (w.date < min ? w.date : min), '9999');
  for (const d of ringDays || []) if (d >= first) out[d] = noMinutes();
  for (const w of list) {
    const day = (out[w.date] ||= noMinutes());
    if (!isCounted(w)) continue;
    for (const [key, minutes] of Object.entries(workoutMinutes(w, maxHr))) day[key] += minutes;
  }
  return out;
}
