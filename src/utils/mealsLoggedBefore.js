/**
 * Whether a meal was logged (or skipped on purpose) on any day before today.
 *
 * The red "you haven't logged" banner waits for this: on someone's first day
 * there's nothing they've fallen behind on.
 */
export function mealsLoggedBefore(dailyLog, today) {
  return Object.entries(dailyLog || {}).some(([date, day]) => date < today && !!day
    && (day.entries?.length > 0 || day.skippedMeals?.length > 0 || !!day.daySkipped));
}
