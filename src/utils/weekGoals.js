// Counting a week's workouts, rest days and saunas: shared by the Week Plan and
// the Goals page, so a goal can't read met on one and missed on the other.
//
// Weeks are Sunday to Saturday, and dates are local 'YYYY-MM-DD' keys.

import { workoutCalendarCategory } from './workoutCategory.js';
import { isStretchWorkout } from './stretchRoutine.js';

// Workout categories mirror the Workout page calendar view (CAL_CATS).
export const WORKOUT_CATS = [
  { key: 'weights', icon: '🏋️', label: 'Weights' },
  { key: 'cardio', icon: '🏃', label: 'Cardio' },
  { key: 'yoga', icon: '🧘', label: 'Yoga' },
  { key: 'rest', icon: '😴', label: 'Rest' },
];
export const DEFAULT_WORKOUT_GOALS = { weights: 3, cardio: 1, yoga: 1, rest: 2 };

// Goals drive the day suggestions now, so a junk value can't be waved through:
// coerce to whole days in 0..7 and fall back to the default per category.
export function normalizeWorkoutGoals(goals) {
  const out = { ...DEFAULT_WORKOUT_GOALS };
  for (const k of Object.keys(out)) {
    const n = Math.round(Number(goals?.[k]));
    if (Number.isFinite(n)) out[k] = Math.min(7, Math.max(0, n));
  }
  return out;
}

export function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(d, n) {
  const next = new Date(d);
  next.setDate(next.getDate() + n);
  return next;
}

// Sunday that starts the week containing `d`. The Prepare table is Sun-anchored,
// so week navigation tracks this (not Monday) to stay aligned across all weeks.
export function sundayOf(d) {
  const s = addDays(d, -d.getDay()); // getDay() 0 = Sunday
  s.setHours(0, 0, 0, 0);
  return s;
}

export function parseDate(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** The seven date keys of the week starting `weekStart`. */
export function weekDates(weekStart) {
  return Array.from({ length: 7 }, (_, i) => isoDate(addDays(weekStart, i)));
}

/** Days with each workout category; rest = workout-free days up to today. */
export function tallyWorkouts(days, workoutsByDate, todayKey) {
  const out = { weights: 0, cardio: 0, yoga: 0, rest: 0 };
  for (const date of days) {
    const items = workoutsByDate.get(date);
    if (items && items.length) {
      const cats = new Set(items.map(it => it.category));
      if (cats.has('weights')) out.weights += 1;
      if (cats.has('cardio')) out.cardio += 1;
      if (cats.has('yoga')) out.yoga += 1;
    } else if (date <= todayKey) {
      out.rest += 1;
    }
  }
  return out;
}

export function countSaunaDays(days, saunaDates) {
  let n = 0;
  for (const d of days) if (saunaDates.has(d)) n += 1;
  return n;
}

/** Dates with a sauna logged (Workout.sauna). */
export function saunaDatesOf(workouts) {
  return new Set((workouts || []).filter(w => w?.sauna && w.date).map(w => w.date));
}

// Aggregate logged workouts into date -> [{ label, category }], mirroring the
// Workout page calendar's byDate so the Week Plan shows recorded days the same way.
// A stretch session isn't a workout day here: the player logs a finished
// routine as a workout (so it lands in History and Charts), but the Prepare
// table's workout row is about what you trained. Showing "🧘 Stretch" there
// reads as a logged workout AND makes the day count as already-trained, which
// suppresses the day's suggestion. Skipped in both — the cell falls through to
// the planned dropdown. `stretchRoutineNames` catches sessions logged before
// the `source` tag existed (see isStretchWorkout).
export function buildWorkoutsByDate(workouts, typeCategories, stretchRoutineNames) {
  const m = new Map();
  for (const w of workouts || []) {
    if (!w?.date) continue;
    if (isStretchWorkout(w, stretchRoutineNames)) continue;
    // A sauna-only day (logged sauna with no exercises and no workout type) is a
    // placeholder that just carries the `sauna` flag — the 🧖 chip renders it from
    // saunaDates. It isn't a strength session, so skip it here; otherwise
    // workoutCalendarCategory would default the typeless record to "weights" and
    // the cell would show a phantom "🏋️ Weights".
    const hasEntries = Array.isArray(w.entries) && w.entries.length > 0;
    const hasType = (w.workoutType || '').trim().length > 0;
    if (!hasEntries && !hasType) continue;
    const cat = workoutCalendarCategory(w, typeCategories);
    const label = (w.workoutType || '').trim();
    const key = `${cat}|${label.toLowerCase()}`;
    if (!m.has(w.date)) m.set(w.date, []);
    const items = m.get(w.date);
    if (!items.some(it => it._key === key)) items.push({ _key: key, label, category: cat });
  }
  return m;
}
