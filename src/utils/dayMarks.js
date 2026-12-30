// Marking a dailyLog day as travel.
//
// `travelDay` goes ON TOP OF `daySkipped`, which every reader already treats as
// "not tracked"; `travelDay` only says why. Flags are written as false, never
// removed, so un-skipping the day here un-marks it in the PrepDay app too.
//
// Travelling also means eating out: all three main meals are marked, and
// whatever was logged or planned in them is taken off the day. It is kept in
// `travelPrev`, so un-marking the day puts it back. Snacks stay where they are.
//
// MIRRORED by the PrepDay app's src/utils/dayMarks.ts. Keep the two in step.

import { MAIN_MEALS } from './mealsTracked.js';

/** A travel day that has since been un-skipped is no longer one. */
export function isTravelDay(day) {
  return !!day?.travelDay && !!day?.daySkipped;
}

const list = (v) => (Array.isArray(v) ? v : []);

/** `first` then `second`, minus any entry of `second` already in `first`. */
function joinEntries(first, second) {
  const ids = new Set(first.map(e => e?.id).filter(Boolean));
  return [...first, ...second.filter(e => !ids.has(e?.id))];
}

/** Returns the same log when nothing changes. */
export function setTravelDay(log, dateStr, on) {
  const day = log[dateStr] || { entries: [] };
  if (on === isTravelDay(day)) return log;
  const entries = list(day.entries);
  const prev = day.travelPrev;
  if (on) {
    const isMeal = (e) => MAIN_MEALS.includes(e?.mealSlot);
    return {
      ...log,
      [dateStr]: {
        ...day,
        daySkipped: true,
        travelDay: true,
        entries: entries.filter(e => !isMeal(e)),
        eatingOutMeals: [...MAIN_MEALS],
        skippedMeals: list(day.skippedMeals).filter(s => !MAIN_MEALS.includes(s)),
        // A `travelPrev` still here is from a day un-skipped without being
        // un-marked: its meals were never put back, so they are carried along.
        travelPrev: {
          entries: joinEntries(list(prev?.entries), entries.filter(isMeal)),
          eatingOutMeals: list(prev ? prev.eatingOutMeals : day.eatingOutMeals),
          skippedMeals: list(prev ? prev.skippedMeals : day.skippedMeals),
        },
      },
    };
  }
  return {
    ...log,
    [dateStr]: {
      ...day,
      daySkipped: false,
      travelDay: false,
      // No `travelPrev`: marked before travel meant eating out. Nothing to undo.
      ...(prev ? {
        entries: joinEntries(list(prev.entries), entries),
        eatingOutMeals: list(prev.eatingOutMeals),
        skippedMeals: list(prev.skippedMeals),
        travelPrev: null,
      } : {}),
    },
  };
}
