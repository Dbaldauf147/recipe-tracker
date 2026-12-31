// The Goals page: every weekly goal, how this week is going, and how often each
// one has been hit.
//
// The first eight rows (workouts, rest, sauna, meals tracked, veg, fruit) and
// both "how often" columns are the weekly summary email's WEEK GOALS table —
// see summarizeGoals / summarizeGoalTrend in lib/weeklySummary.js.
// Keep the two in step: for a finished week this page and the email must agree.
// Sleep, steps, protein per meal, fiber per meal and eating out aren't in the email.
//
// MIRRORED with the phone app's src/utils/goals.ts (PrepDay repo). Pure, so
// `npm test` can load it: no Firebase, no CSS modules.
import { WORKOUT_CATS, DEFAULT_WORKOUT_GOALS, addDays, countSaunaDays, isoDate, normalizeWorkoutGoals, parseDate, sundayOf, tallyWorkouts, weekDates, } from './weekGoals.js';
import { DEFAULT_SAUNA_GOAL, MAX_SAUNA_GOAL, normalizeSaunaGoal } from './saunaPlan.js';
import { MAIN_MEALS, mealStatsForDays, mealsTrackedGoalOf } from './mealsTracked.js';
import { produceAveragePerDay } from './produceServings.js';
import { CARDIO_GOALS } from './cardioGoals.js';
import { dailyCounts, lifeActuals, monthOfWeek, monthState } from './lifeGoals.js';

const days = { unit: ' days', unitOne: ' day' };

export const GOAL_DEFS = [
  { key: 'sleep', icon: '🛌', label: 'Sleep', per: 'Hours asleep a night, averaged over the week', unit: ' h/night', kind: 'min', step: 0.5, max: 12 },
  // Only shown once there are steps to count, and on the website only.
  { key: 'steps', icon: '👟', label: 'Steps', per: 'Steps a day, averaged over the week’s finished days. From Apple Health, or your Oura ring', needs: 'steps', unit: '', kind: 'min', step: 500, max: 50000 },
  ...WORKOUT_CATS.map((c) => ({
    key: c.key, icon: c.icon, label: c.label,
    per: c.key === 'rest' ? 'Days a week with no workout' : `Days a week with a ${c.label.toLowerCase()} workout`,
    ...days, kind: 'min', step: 1, max: 7,
  })),
  { key: 'sauna', icon: '🧖', label: 'Sauna', per: 'Days a week with a sauna', ...days, kind: 'min', step: 1, max: MAX_SAUNA_GOAL },
  { key: 'tracked', icon: '🍽️', label: 'Meals tracked', per: 'Share of the week’s main meals tracked', unit: '%', kind: 'min', step: 5, max: 100 },
  { key: 'veg', icon: '🥦', label: 'Veg', per: 'Servings a day, averaged over the week', unit: ' servings/day', kind: 'min', step: 1, max: 20 },
  { key: 'fruit', icon: '🍎', label: 'Fruit', per: 'Servings a day, averaged over the week', unit: ' servings/day', kind: 'min', step: 1, max: 20 },
  { key: 'proteinMeal', icon: '🍗', label: 'Protein per meal', per: 'Grams per breakfast, lunch and dinner, averaged over the week', unit: ' g', kind: 'min', step: 5, max: 100 },
  { key: 'fiberMeal', icon: '🌾', label: 'Fiber per meal', per: 'Grams per breakfast, lunch and dinner, averaged over the week', unit: ' g', kind: 'min', step: 1, max: 30 },
  // Only shown when the page passes `data.cardioMinutes`. The website only: the
  // phone app doesn't have these three.
  ...CARDIO_GOALS.map(g => ({
    key: g.goalKey, icon: g.icon, label: g.label, needs: 'cardioMinutes',
    per: 'Minutes a week in this heart rate range, from your Oura workouts. Strength, yoga and stretching aren’t counted',
    unit: ' min', kind: 'min', step: g.step, max: g.max,
  })),
  { key: 'eatingOut', icon: '🍔', label: 'Eating out', per: 'Stay under this many meals out a week', unit: ' meals', unitOne: ' meal', kind: 'max', under: true, step: 1, max: 21 },
];

/** User-doc fields the targets live in, besides `nutritionGoals`. The first two
 *  are shared with the Week Plan and the phone. */
export const GOAL_FIELDS = [
  'workoutWeeklyGoals', 'saunaGoal', 'sleepGoalHours', 'fiberPerMealGoal', 'eatingOutWeeklyMax',
  'cardioMinuteGoals', 'stepGoal',
];

/** 7 hours is the usual minimum advised for adults. */
export const DEFAULT_SLEEP_HOURS = 7;

export const DEFAULT_STEPS = 10000;

export const DEFAULT_EATING_OUT_MAX = 3;

const DEFAULT_PROTEIN_PER_MEAL = 30;

const DEFAULT_FIBER_PER_MEAL = 9;

/** A saved number ≥ 0, or null when there isn't one (0 is a real answer). */
function saved(v) {
  if (v == null || v === '')
    return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const round1 = (n) => Math.round(n * 10) / 10;

/** A daily goal split over the three main meals — what the weekly email's
 *  per-meal charts fall back to as well. */
function perMeal(daily) {
  const n = saved(daily);
  return n ? Math.round(n / MAIN_MEALS.length) : null;
}

export function goalTargets(fields, nutritionGoals) {
  const n = nutritionGoals || {};
  const workout = normalizeWorkoutGoals({
    ...DEFAULT_WORKOUT_GOALS, ...(fields?.workoutWeeklyGoals || {}),
  });
  return {
    ...workout,
    sauna: fields?.saunaGoal == null ? DEFAULT_SAUNA_GOAL : normalizeSaunaGoal(fields.saunaGoal),
    tracked: mealsTrackedGoalOf(n),
    veg: round1(saved(n.vegServings) ?? 5),
    fruit: round1(saved(n.fruitServings) ?? 2),
    sleep: saved(fields?.sleepGoalHours) ?? DEFAULT_SLEEP_HOURS,
    steps: saved(fields?.stepGoal) ?? DEFAULT_STEPS,
    proteinMeal: saved(n.proteinPerMeal) ?? perMeal(n.protein) ?? DEFAULT_PROTEIN_PER_MEAL,
    fiberMeal: saved(fields?.fiberPerMealGoal) ?? perMeal(n.fiber) ?? DEFAULT_FIBER_PER_MEAL,
    eatingOut: saved(fields?.eatingOutWeeklyMax) ?? DEFAULT_EATING_OUT_MAX,
    ...Object.fromEntries(CARDIO_GOALS.map(g => [g.goalKey, saved(fields?.cardioMinuteGoals?.[g.key]) ?? g.minutes])),
  };
}

/** Where a changed target is saved, and the whole value to write there. */
export function goalWrite(key, value, targets) {
  switch (key) {
    case 'weights':
    case 'cardio':
    case 'yoga':
    case 'rest':
      return {
        store: 'user', field: 'workoutWeeklyGoals',
        value: normalizeWorkoutGoals({ ...targets, [key]: value }),
      };
    case 'sauna': return { store: 'user', field: 'saunaGoal', value: normalizeSaunaGoal(value) };
    case 'sleep': return { store: 'user', field: 'sleepGoalHours', value };
    case 'steps': return { store: 'user', field: 'stepGoal', value };
    case 'fiberMeal': return { store: 'user', field: 'fiberPerMealGoal', value };
    case 'eatingOut': return { store: 'user', field: 'eatingOutWeeklyMax', value };
    case 'cardioLong':
    case 'cardioTempo':
    case 'cardioIntervals': {
      const next = { ...targets, [key]: value };
      return {
        store: 'user', field: 'cardioMinuteGoals',
        value: Object.fromEntries(CARDIO_GOALS.map(g => [g.key, next[g.goalKey]])),
      };
    }
    case 'tracked': return { store: 'nutrition', field: 'dailyMealsTrackedPct', value };
    case 'veg': return { store: 'nutrition', field: 'vegServings', value };
    case 'fruit': return { store: 'nutrition', field: 'fruitServings', value };
    case 'proteinMeal': return { store: 'nutrition', field: 'proteinPerMeal', value };
  }
}

/** Average hours over the nights that have a reading. Apple Health writes 0 for
 *  a night it knows nothing about, so 0 is missing, not a sleepless night. */
function sleepAverage(week, data) {
  const nights = [];
  for (const d of week) {
    const own = Number(data.dailyLog[d]?.sleep);
    const hours = own > 0 ? own : Number(data.wearableSleep?.[d]);
    if (hours > 0)
      nights.push(hours);
  }
  return nights.length ? round1(nights.reduce((a, b) => a + b, 0) / nights.length) : null;
}

/** Steps by day: Apple Health's, or the ring's where it has none. The phone
 *  writes 0 for a day it knows nothing about. Undefined when there are none. */
export function stepsByDay(dailyLog, ouraDaily) {
  const out = {};
  for (const source of [ouraDaily, dailyLog]) {
    for (const [date, d] of Object.entries(source || {})) {
      if (Number(d?.steps) > 0) out[date] = Math.round(Number(d.steps));
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** Average over the days with a count. Today is still adding up, so it's left out
 *  unless it's all there is. */
function stepsAverage(week, data) {
  const days = week.filter(d => data.steps?.[d]);
  const done = days.filter(d => d < data.todayKey);
  const use = done.length ? done : days;
  return use.length ? Math.round(use.reduce((sum, d) => sum + data.steps[d], 0) / use.length) : null;
}

/** Average protein and fiber per main meal. Two lunch items make one lunch, and
 *  snacks are left out. A meal with no protein figure is 0 g; one with no fiber
 *  figure is unknown and left out, because estimates often don't carry fiber. */
function perMealAverages(week, dailyLog) {
  const protein = [];
  const fiber = [];
  for (const d of week) {
    const day = dailyLog[d];
    if (!day || day.daySkipped)
      continue;
    const slots = new Map();
    for (const e of Array.isArray(day.entries) ? day.entries : []) {
      if (!e?.nutrition || !MAIN_MEALS.includes(e.mealSlot))
        continue;
      const row = slots.get(e.mealSlot) || { protein: 0, fiber: null };
      row.protein += Number(e.nutrition.protein) || 0;
      const f = saved(e.nutrition.fiber);
      if (f != null)
        row.fiber = (row.fiber || 0) + f;
      slots.set(e.mealSlot, row);
    }
    for (const m of slots.values()) {
      protein.push(m.protein);
      if (m.fiber != null)
        fiber.push(m.fiber);
    }
  }
  const avg = (xs) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  return { protein: avg(protein), fiber: avg(fiber) };
}

/** Minutes in each cardio range, null when the ring has nothing for these days. */
function cardioTotals(week, cardioMinutes) {
  const days = week.map(d => cardioMinutes?.[d]).filter(Boolean);
  return Object.fromEntries(CARDIO_GOALS.map(({ goalKey }) => [
    goalKey, days.length ? days.reduce((sum, d) => sum + d[goalKey], 0) : null,
  ]));
}

/** Each goal's figure for one Sun→Sat week; null = nothing recorded to judge. */
export function weekActuals(week, data) {
  if (data.life) return lifeActuals(week, data.life);
  const meals = mealStatsForDays(week, data.dailyLog);
  const produce = produceAveragePerDay(week, data.dailyLog, data.todayKey);
  const perMealAvg = perMealAverages(week, data.dailyLog);
  return {
    ...tallyWorkouts(week, data.workoutsByDate, data.todayKey),
    ...cardioTotals(week, data.cardioMinutes),
    sauna: countSaunaDays(week, data.saunaDates),
    tracked: meals.pct,
    veg: produce.veg,
    fruit: produce.fruit,
    sleep: sleepAverage(week, data),
    steps: stepsAverage(week, data),
    proteinMeal: perMealAvg.protein,
    fiberMeal: perMealAvg.fiber,
    // With no meals recorded at all, "0 meals out" would be a win nobody earned.
    eatingOut: meals.pct > 0 || meals.ateOut > 0 ? meals.ateOut : null,
  };
}

/** The highest count that still keeps a limit: 2 when the goal is under 3. Under 0
 *  can't be done, so 0 means none. */
const limitOf = (def, target) => (def.under && target > 0 ? target - 1 : target);

export function isMet(def, actual, target) {
  if (actual == null)
    return false;
  // Not limitOf: a month's 2.5 a week is still under 3.
  if (def.under && target > 0) return actual < target;
  return def.kind === 'max' ? actual <= target : actual >= target;
}

/** A target of 0 switches a goal off — except a limit, where 0 means none. */
export const isGoalOn = (def, target) => def.kind === 'max' || target > 0;

// ── Weeks ──────────────────────────────────────────────────────────────────
export const TREND_WEEKS = 12;

export const TREND_MONTHS = 12;

/** A week with nothing recorded is left out of the rates rather than counted as
 *  a miss — it would also score seven rest days. */
export function weekHasActivity(week, data) {
  if (data.life) return true; // lifeActuals decides, goal by goal
  return week.some(d => {
    const day = data.dailyLog[d];
    return !!day?.daySkipped
      || ['entries', 'skippedMeals', 'eatingOutMeals'].some(f => Array.isArray(day?.[f]) && day[f].length > 0)
      || data.workoutsByDate.has(d) || data.saunaDates.has(d) || data.weighInDates.has(d);
  });
}

/** `n` weeks ending with the one starting `start`, newest first. */
function weeksBack(start, n) {
  return Array.from({ length: n }, (_, i) => weekDates(addDays(start, -7 * i)));
}

/** Weeks that START inside the twelve months ending with this week, newest
 *  first (about 52). */
export function monthWeeks(start, months = TREND_MONTHS) {
  const end = addDays(start, 6);
  const lastDay = new Date(end.getFullYear(), end.getMonth() - months + 1, 0).getDate();
  const cutoff = isoDate(new Date(end.getFullYear(), end.getMonth() - months, Math.min(end.getDate(), lastDay) + 1));
  return weeksBack(start, Math.ceil((months * 31) / 7) + 1).filter(w => w[0] >= cutoff);
}

function goalPct(def, actual, target) {
  if (actual == null)
    return 0;
  if (def.kind === 'max')
    return isMet(def, actual, target) ? 100 : Math.round((limitOf(def, target) / actual) * 100);
  return Math.max(0, Math.min(100, Math.round((actual / target) * 100)));
}

/** A daily goal's row. Its rates count days, not weeks, up to and including this
 *  week, and in the running week it's met once today is done. */
function dailyRow(def, target, { start, week, running, data, history }) {
  const count = dates => dailyCounts(def, dates, data.life);
  const rate = weeks => {
    const { done, due } = count(weeks.flat());
    return due ? { met: done, weeks: due, pct: Math.round((done / due) * 100), enough: due >= MIN_GROUP_WEEKS * 7 } : null;
  };
  const daily = count(week);
  const all = daily.due + (daily.pending ? 1 : 0);
  const today = running ? count([data.todayKey]) : null;
  const allDone = daily.due > 0 && daily.done === daily.due && !daily.pending;
  return {
    def, target, onTrack: false, daily: { ...daily, today: today?.done > 0 },
    actual: daily.due ? Math.round((daily.done / daily.due) * 100) : null,
    met: allDone || today?.done > 0,
    pct: all ? Math.round((daily.done / all) * 100) : 0,
    weekRate: rate(weeksBack(start, TREND_WEEKS)),
    monthRate: rate(monthWeeks(start)),
    history,
  };
}

/** A monthly goal's row: the month this week counts toward, and rates and a trend
 *  that count months. The month still running counts once it's marked. */
function monthlyRow(def, target, { start, data }) {
  const current = parseDate(monthOfWeek(start, data.todayKey));
  const back = i => isoDate(new Date(current.getFullYear(), current.getMonth() - i, 1));
  const value = first => weekActuals([first], data)[def.key];
  const state = monthState(def, back(0), data.life);
  const skip = state === 'pending' ? 1 : 0;
  const rate = months => {
    const got = Array.from({ length: months }, (_, i) => value(back(i + skip))).filter(v => v != null);
    const met = got.filter(v => v > 0).length;
    return got.length ? { met, weeks: got.length, pct: Math.round((met / got.length) * 100) } : null;
  };
  const met = state === 'done';
  return {
    def, target, onTrack: false, met, actual: value(back(0)), pct: met ? 100 : 0,
    month: { state, first: back(0) },
    weekRate: rate(3), // twelve weeks
    monthRate: rate(TREND_MONTHS),
    history: Array.from({ length: 12 }, (_, i) => value(back(11 - i))),
  };
}

/**
 * Every goal for the week starting `weekStart`, least complete first.
 *
 * Every week is judged against today's targets; no history of old ones is kept.
 * The rates count finished weeks only, so while this week is running they end
 * with last week.
 */
export function summarizeGoals(weekStart, data, targets, allDefs = GOAL_DEFS) {
  const start = sundayOf(weekStart);
  const week = weekDates(start);
  const running = week[6] >= data.todayKey;
  const lastDone = running ? addDays(start, -7) : start;
  const cache = new Map();
  const actualsOf = (w) => {
    if (!cache.has(w[0]))
      cache.set(w[0], weekHasActivity(w, data) ? weekActuals(w, data) : null);
    return cache.get(w[0]);
  };
  const rate = (def, weeks) => {
    const got = weeks.map(w => actualsOf(w)?.[def.key]).filter((v) => v != null);
    if (!got.length)
      return null;
    const met = got.filter(v => isMet(def, v, targets[def.key])).length;
    return { met, weeks: got.length, pct: Math.round((met / got.length) * 100) };
  };
  const rateWeeks = weeksBack(lastDone, TREND_WEEKS);
  const rateMonths = monthWeeks(lastDone);
  const trend = weeksBack(start, TREND_WEEKS).reverse();
  const now = weekActuals(week, data);
  const defs = allDefs.filter(d => !d.needs || data[d.needs]);
  const rows = defs.filter(d => isGoalOn(d, targets[d.key])).map(def => {
    const target = targets[def.key];
    const history = trend.map(w => actualsOf(w)?.[def.key] ?? null);
    if (def.monthly) return monthlyRow(def, target, { start, data });
    if (def.byDay) return dailyRow(def, target, { start, week, running, data, history });
    const actual = now[def.key];
    const good = isMet(def, actual, target);
    const onTrack = good && running && def.kind === 'max';
    return {
      def, target, actual, onTrack,
      met: good && !onTrack,
      pct: goalPct(def, actual, target),
      weekRate: rate(def, rateWeeks),
      monthRate: rate(def, rateMonths),
      history,
    };
  });
  const order = (r) => (r ? r.pct : 101);
  rows.sort((a, b) => a.pct - b.pct
    || order(a.weekRate) - order(b.weekRate) || order(a.monthRate) - order(b.monthRate));
  return {
    rows, running,
    met: rows.filter(r => r.met).length,
    off: defs.filter(d => !isGoalOn(d, targets[d.key])),
  };
}

// ── Groups ─────────────────────────────────────────────────────────────────
/** Fewer finished weeks than this is too little to call a goal strong or weak. */
export const MIN_GROUP_WEEKS = 3;

/** By how often a goal was met in the past twelve months, at the percentages where
 *  the weekly email turns its figures green and amber. */
const GROUPS = [
  { key: 'weak', label: 'Weak', note: `met in less than 50% of the time in the past ${TREND_MONTHS} months`, has: r => r.pct < 50 },
  { key: 'stable', label: 'Stable', note: `met in 50–79% of the time in the past ${TREND_MONTHS} months`, has: r => r.pct >= 50 && r.pct < 80 },
  { key: 'strong', label: 'Strong', note: `met in at least 80% of the time in the past ${TREND_MONTHS} months`, has: r => r.pct >= 80 },
];
const TOO_NEW = { key: 'new', label: 'Too new to tell', note: `fewer than ${MIN_GROUP_WEEKS} finished weeks or months so far` };

/** summarizeGoals' rows in groups, weakest group first, keeping their order inside. Empty groups are left out. */
export function groupGoals(rows) {
  const groupOf = ({ monthRate }) => (!monthRate || !(monthRate.enough ?? monthRate.weeks >= MIN_GROUP_WEEKS)
    ? TOO_NEW : GROUPS.find(g => g.has(monthRate)));
  return [...GROUPS, TOO_NEW]
    .map(({ key, label, note }) => ({ key, label, note, rows: rows.filter(r => groupOf(r).key === key) }))
    .filter(g => g.rows.length > 0);
}

// ── Words ──────────────────────────────────────────────────────────────────
const num = (n) => round1(n).toLocaleString('en-US', { maximumFractionDigits: 1 });

/** A goal's figure with its sign, if it has one: "57%", "$1,250", "2.5". */
export function goalNumber(def, n) {
  if (def.unit === '$') return `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
  if (def.unit === '×') return n.toFixed(2);
  return `${num(n)}${def.unit === '%' ? '%' : ''}`;
}

/** "2 / 3 days", "57% / 50%", "— / 7 h/night", "2 / under 3 meals". */
export function goalValueText(def, actual, target) {
  const got = actual == null ? '—' : goalNumber(def, actual);
  const suffix = target === 1 && def.unitOne ? def.unitOne : def.unit;
  if (def.under && target > 0) return `${got} / under ${goalNumber(def, target)}${suffix}`;
  return `${got} / ${goalNumber(def, target)}${suffix === '%' || suffix === '$' ? '' : suffix}${def.kind === 'max' ? ' max' : ''}`;
}

/** A row's result: goalValueText, or days done out of days due for a daily goal. */
export function goalResultText(r) {
  if (r.month) return `${r.actual ?? (r.month.state === 'pending' ? 0 : '—')} / 1 in ${parseDate(r.month.first).toLocaleDateString('en-US', { month: 'long' })}`;
  if (!r.daily) return goalValueText(r.def, r.actual, r.target);
  const { done, due, pending } = r.daily;
  const all = due + (pending ? 1 : 0);
  return all ? `${done} / ${all} ${all === 1 ? 'day' : 'days'}` : '—';
}

const MONTH_STATUS = { done: '✓ met', missed: 'missed', skipped: 'skipped', off: 'not due', pending: 'not done yet', '': 'nothing logged' };

export function goalStatusText(r) {
  if (r.month) return MONTH_STATUS[r.month.state];
  if (r.daily) {
    if (r.daily.today) return '✓ done today';
    if (r.met) return '✓ met';
    if (r.daily.pending) return 'not done yet today';
    return r.daily.due ? `${r.daily.due - r.daily.done} missed` : 'nothing logged';
  }
  if (r.met)
    return '✓ met';
  if (r.onTrack)
    return 'on track';
  if (r.actual == null)
    return 'nothing logged';
  if (r.def.under)
    return `${goalNumber(r.def, r.actual - limitOf(r.def, r.target))} too many`;
  return r.def.kind === 'max'
    ? `${goalNumber(r.def, r.actual - r.target)} over`
    : `${goalNumber(r.def, r.target - r.actual)} to go`;
}

/** The week's start as a Date, from any day key in it. */
export const weekStartOf = (dateKey) => sundayOf(parseDate(dateKey));
