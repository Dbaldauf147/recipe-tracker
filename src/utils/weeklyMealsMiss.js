// The other half of the weekly "% of meals tracked reaches my goal" rule: what
// a week gets once it is OVER and never got there.
//
// The rule ticks ✓ as soon as the week reaches the goal. Without this, a week
// that fell short was left blank — indistinguishable from one nobody had looked
// at yet. A finished week is a settled answer, so it gets a No (✕) instead.
//
// Shared by the engine (api/run-habit-automations.js) and the Automatic tab, so
// the mark the control shows as the default is the one the engine writes.

import { mealStatsForDays, sundayWeekDates } from './mealsTracked.js';
import { cadenceCanon, isBadHabit, weeklyDueIn, EXCLUDED_STATUSES } from './habitOutstanding.js';

const MARKS = new Set(['exceeded', 'done', 'skipped', 'missed']);

/**
 * How many finished weeks back a ✕ can still turn into the rule's mark, for
 * meals logged late. Must stay inside the 60 days the live dailyLog keeps
 * (ARCHIVE_AFTER_DAYS) — an archived week would read as 0% tracked. The oldest
 * day looked at is 7 * 7 + 6 = 55 days ago.
 */
export const MEALS_LOOKBACK_WEEKS = 7;

/** Is this rule "% of meals tracked", measured over a weekly habit's week? */
export function isWeeklyMealsRule(rule, habit) {
  return rule?.source === 'prepday' && rule?.trigger === 'meals_tracked_goal'
    && cadenceCanon(habit?.cadence) === 'Weekly';
}

/**
 * The mark for a finished week that fell short. `elseMark` never set → 'missed';
 * '' (chosen as "nothing" on the Automatic tab) → '' = leave the week blank.
 */
export function weeklyMealsMissMark(rule) {
  if (rule?.elseMark === undefined) return 'missed';
  return MARKS.has(rule.elseMark) ? rule.elseMark : '';
}

/**
 * What the finished weeks' cells should hold.
 *
 * Only the week that just ended is judged as short; older weeks are revisited
 * solely to turn a mark this rule wrote into the ✓ late-logged meals earned.
 * A mark you set, and a cell you cleared, are never touched.
 *
 * @returns {{key: string, mark: string, pct: number, met: boolean, write: boolean}[]}
 *   `write: false` = the engine's own mark is already right (still reported so
 *   its on-hover reason stays accurate).
 */
export function weeklyMealsCells({ rule, habit, habitLog, habitLogAuto, dailyLog, goal, todayKey, weekKeyOf }) {
  if (!isWeeklyMealsRule(rule, habit) || isBadHabit(habit)) return [];
  const status = String(habit.status || '').trim();
  // Parked or not started: nothing was asked of it, so nothing was missed.
  if (status !== 'Automatically' && EXCLUDED_STATUSES.has(status)) return [];

  const metMark = MARKS.has(rule.mark) ? rule.mark : 'done';
  const missMark = weeklyMealsMissMark(rule);
  const [y, m, d] = todayKey.split('-').map(Number);
  const cells = [];
  for (let i = 1; i <= MEALS_LOOKBACK_WEEKS; i++) {
    const back = new Date(Date.UTC(y, m - 1, d - 7 * i)).toISOString().slice(0, 10);
    const days = sundayWeekDates(back);
    const key = weekKeyOf(days[0]);
    if (!weeklyDueIn(habit, key)) continue; // off week of an every-N-weeks habit
    const current = habitLog?.[key]?.[habit.id];
    const auto = habitLogAuto?.[key]?.[habit.id];
    if (current !== auto) continue;                 // yours, edited, or cleared
    if (current === undefined && i > 1) continue;   // old blank week: leave it
    const { pct } = mealStatsForDays(days, dailyLog);
    const met = pct >= goal;
    if (!met && i > 1) continue;
    const mark = met ? metMark : missMark;
    if (!mark) continue;
    cells.push({ key, mark, pct, met, write: current !== mark });
  }
  return cells;
}
