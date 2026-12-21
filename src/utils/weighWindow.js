// Weekly weigh-in window, shared by the Weight page (WeightTracker.jsx) and the
// reminder cron (api/send-meal-prompt.js), and mirrored in the PrepDay app's
// src/utils/weighSchedule.ts.
//
// On a weekly weigh day, a weigh-in still counts if it's later than the
// previous scheduled weigh day (plus whole skipped weeks for every-N-weeks).
// So weighing in early — Sunday for a Monday weigh day — covers Monday, while
// a Monday + Thursday schedule still asks on Thursday. The old rule,
// `days >= repeatEvery * 7 - 6`, only meant "logged within the last day?".
//
// `isWeighDayBack(i)` answers "was the day i days before today a scheduled
// weigh day?" — callers keep their own date representation.
// Returns the minimum age, in days, of the last weigh-in for today to be due.
export function weekWeighWindowDays(isWeighDayBack, repeatEvery = 1) {
  let gap = 7;
  for (let i = 1; i <= 7; i++) {
    if (isWeighDayBack(i)) { gap = i; break; }
  }
  return gap + 7 * (Math.max(1, Number(repeatEvery) || 1) - 1);
}
