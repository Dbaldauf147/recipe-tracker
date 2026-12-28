// The weekly "% of meals" rule — the Week Plan habit. It asks whether the week
// AHEAD is planned, not whether the week you're in was logged: the habit is
// done once enough main meals are planned for the seven days after the day it
// is due (due Sunday → Monday to Sunday; due Saturday → Sunday to Saturday).
//
// A finished week that never got there is a settled answer, so it gets a No (✕)
// rather than a blank that looks like nobody checked.
//
// Shared by the engine (api/run-habit-automations.js) and the Automatic tab, so
// the mark the control shows as the default is the one the engine writes.

import { MAIN_MEALS, accountedMeals, mealStatsForDays, sundayWeekDates } from './mealsTracked.js';
import { cadenceCanon, habitWeekDays, isBadHabit, weeklyDueIn, EXCLUDED_STATUSES } from './habitOutstanding.js';

const MARKS = new Set(['exceeded', 'done', 'skipped', 'missed']);
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** % of the coming week's main meals to plan, when the rule sets no number. */
export const DEFAULT_MEALS_PLANNED_PCT = 50;

/** Is this the "% of meals" rule on a weekly habit, i.e. about planning ahead? */
export function isWeeklyMealsRule(rule, habit) {
  return rule?.source === 'prepday' && rule?.trigger === 'meals_tracked_goal'
    && cadenceCanon(habit?.cadence) === 'Weekly';
}

/** The % the rule asks for: its own number, or 50. */
export function mealsPlannedGoal(rule) {
  const n = Number(rule?.threshold);
  return n > 0 ? Math.min(100, n) : DEFAULT_MEALS_PLANNED_PCT;
}

/**
 * The mark for a finished week that fell short. `elseMark` never set → 'missed';
 * '' (chosen as "nothing" on the Automatic tab) → '' = leave the week blank.
 */
export function weeklyMealsMissMark(rule) {
  if (rule?.elseMark === undefined) return 'missed';
  return MARKS.has(rule.elseMark) ? rule.elseMark : '';
}

const shift = (dateKey, n) => {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/**
 * The seven days a habit's week is planning for: those after its due day in the
 * Sun–Sat week starting `sunday`. No due day set → the week's last, Saturday.
 */
export function plannedWindow(habit, sunday) {
  const idxs = (habitWeekDays(habit) || [])
    .map(d => DAY_NAMES.indexOf(String(d).trim().toLowerCase())).filter(n => n >= 0);
  const due = shift(sunday, idxs.length ? Math.max(...idxs) : 6);
  return Array.from({ length: 7 }, (_, i) => shift(due, i + 1));
}

/**
 * What the cells for this week and the one that just ended should hold.
 *
 * Only days from today on count as planned. A meal on a day already gone was
 * logged, and logging your way through a week must not pass for planning it —
 * the week is still measured against all 21 meals.
 *
 * That count only falls once the days being planned have begun, so a ✓ stays
 * put from then on. Before that it is exact, and this week's ✓ is taken back
 * (`mark: ''`) if the plan isn't there. A mark you set, and a cell you
 * cleared, are never touched.
 *
 * @returns {{key: string, mark: string, pct: number, met: boolean, write: boolean, days: string[]}[]}
 *   `mark` is '' when the week is still open; `write: false` = nothing to change
 *   (still reported, so the on-hover reason stays accurate).
 */
export function weeklyMealsCells({ rule, habit, habitLog, habitLogAuto, dailyLog, todayKey, weekKeyOf }) {
  if (!isWeeklyMealsRule(rule, habit) || isBadHabit(habit)) return [];
  const status = String(habit.status || '').trim();
  // Parked or not started: nothing was asked of it, so nothing was missed.
  if (status !== 'Automatically' && EXCLUDED_STATUSES.has(status)) return [];

  const goal = mealsPlannedGoal(rule);
  const metMark = MARKS.has(rule.mark) ? rule.mark : 'done';
  const thisSunday = sundayWeekDates(todayKey)[0];
  const cells = [];
  for (const over of [false, true]) {
    const sunday = over ? shift(thisSunday, -7) : thisSunday;
    const key = weekKeyOf(sunday);
    if (!weeklyDueIn(habit, key)) continue; // off week of an every-N-weeks habit
    const current = habitLog?.[key]?.[habit.id];
    if (current !== habitLogAuto?.[key]?.[habit.id]) continue; // yours, edited, or cleared
    const days = plannedWindow(habit, sunday);
    const ahead = Object.fromEntries(days.filter(d => d >= todayKey).map(d => [d, dailyLog?.[d]]));
    const { pct } = mealStatsForDays(days, ahead);
    const met = pct >= goal;
    if (current === metMark && !met && (over || days[0] < todayKey)) continue; // earned earlier
    const mark = met ? metMark : over ? weeklyMealsMissMark(rule) : '';
    if (over && !mark) continue;
    cells.push({ key, mark, pct, met, write: (current || '') !== mark, days });
  }
  return cells;
}

const slotPct = (n) => Math.round((n / (7 * MAIN_MEALS.length)) * 100);

/**
 * What the habit popup draws for one of its weeks: the two Sun–Sat weeks the
 * due day and its seven days fall in, each day's meals, and how complete those
 * seven days are. `back` steps to earlier due weeks (0 = the current one).
 *
 * `pct` is every meal in the seven days; `countedPct` leaves out days already
 * gone, which is what the rule judges (see weeklyMealsCells). `needed` is
 * how many more meals would earn the ✓, and `possible` whether enough open
 * meals are left to do it.
 */
export function plannedWeekView({ rule, habit, dailyLog, todayKey, weekKeyOf, back = 0 }) {
  let sunday = sundayWeekDates(todayKey)[0];
  for (let left = back, i = 0; i < 60; i++, sunday = shift(sunday, -7)) {
    if (weeklyDueIn(habit, weekKeyOf(sunday)) && left-- === 0) break;
  }
  const days = plannedWindow(habit, sunday);
  const goal = mealsPlannedGoal(rule);
  let filled = 0;
  let counted = 0;
  let open = 0;
  const cells = Array.from({ length: 14 }, (_, i) => {
    const date = shift(sunday, i);
    const inWindow = days.includes(date);
    const past = date < todayKey;
    const meals = inWindow ? accountedMeals(dailyLog?.[date]) : [];
    filled += meals.length;
    if (inWindow && !past) { counted += meals.length; open += MAIN_MEALS.length - meals.length; }
    return { date, inWindow, past, isDue: shift(date, 1) === days[0], isToday: date === todayKey, meals };
  });
  let needed = 0;
  while (slotPct(counted + needed) < goal) needed += 1;
  return {
    key: weekKeyOf(sunday), days, cells, goal, filled, total: 7 * MAIN_MEALS.length,
    pct: slotPct(filled), countedPct: slotPct(counted), needed, possible: needed <= open,
  };
}
