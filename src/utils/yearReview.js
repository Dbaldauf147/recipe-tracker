// The year in review: Prep Day's own year, and Sudoku Coach's (whose API hands
// over the raw games). Rally, Wealth Architect and the Gratitude Journal count
// their own years behind their own /api/year-review.
//
// Pure: no Firestore, no network, no DOM. api/year-review.js does the reading.

import { mealStatsForDay, MAIN_MEALS } from './mealsTracked.js';
import { parseSetValue } from './setValue.js';
import { setWeightLb } from './exerciseProgress.js';
import { isStretchWorkout } from './stretchRoutine.js';
import { workoutCalendarCategory } from './workoutCategory.js';
import { yearOfPeriodKey } from './habitLogKeys.js';

const TOP = 5;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const HIT = new Set(['done', 'exceeded']);
// What Sudoku Coach files a move under when no technique explains it.
const NOT_TECHNIQUES = new Set(['Advanced', 'Forced', 'Mistake']);

const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Eastern YYYY-MM-DD of a moment. */
export const etDay = d => ET.format(d);

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const dowOf = day => new Date(`${day}T00:00:00Z`).getUTCDay();
const monthOf = day => Number(day.slice(5, 7)) - 1;
const emptyMonths = () => Array(12).fill(0);
const round1 = n => Math.round(n * 10) / 10;
const lastDayOf = (year, today) => (today < `${year}-12-31` ? today : `${year}-12-31`);
const inYear = (day, year, last) => DAY_RE.test(String(day || '')) && day >= `${year}-01-01` && day <= last;

/** In January the year worth reviewing is the one that just ended. */
export function defaultYear(today) {
  const year = Number(today.slice(0, 4));
  return today.slice(5, 7) === '01' ? year - 1 : year;
}

/** The longest run of consecutive days in a set: { days, start, end } or null. */
export function longestRun(days) {
  let best = null;
  let start = '';
  let prev = '';
  let run = 0;
  for (const d of [...new Set(days)].sort()) {
    if (prev && addDays(prev, 1) === d) run += 1;
    else { run = 1; start = d; }
    prev = d;
    if (!best || run > best.days) best = { days: run, start, end: d };
  }
  return best;
}

function top(counts, limit = TOP) {
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
}
function bump(counts, name, by = 1) {
  const clean = String(name || '').trim();
  if (!clean) return;
  const key = clean.toLowerCase();
  const row = counts.get(key) || { name: clean, count: 0 };
  row.count += by;
  counts.set(key, row);
}

// An entry in a slot the user skipped was planned, not eaten.
const slotOf = e => (MAIN_MEALS.includes(e.mealSlot) ? e.mealSlot : 'snack');
function eatenEntries(day) {
  if (!day || day.daySkipped) return [];
  const skipped = Array.isArray(day.skippedMeals) ? day.skippedMeals : [];
  return (Array.isArray(day.entries) ? day.entries : []).filter(e => e && !skipped.includes(slotOf(e)));
}

function mealsYear(dailyLog, year, last) {
  const days = Object.keys(dailyLog || {}).filter(d => inYear(d, year, last)).sort();
  const months = emptyMonths();
  const foods = new Map();
  const restaurants = new Map();
  let meals = 0;
  let daysLogged = 0;
  let tracked = 0;
  let ateOut = 0;
  let veg = 0;
  let fruit = 0;
  let protein = 0;
  let proteinDays = 0;
  let first = null;
  for (const d of days) {
    const stats = mealStatsForDay(dailyLog[d]);
    if (!first && stats.tracked > 0) first = d;
    tracked += stats.tracked;
    ateOut += stats.ateOut;
    const entries = eatenEntries(dailyLog[d]);
    if (!entries.length) continue;
    if (!first) first = d;
    daysLogged += 1;
    meals += entries.length;
    months[monthOf(d)] += entries.length;
    let dayProtein = 0;
    let priced = false;
    for (const e of entries) {
      veg += e.nutrition?.vegServings || 0;
      fruit += e.nutrition?.fruitServings || 0;
      if (e.nutrition) { priced = true; dayProtein += e.nutrition.protein || 0; }
      // Eating out is logged as "Place" or "Place — dish".
      if (e.eatingOut) bump(restaurants, String(e.recipeName || '').split(' — ')[0]);
      else if (e.recipeName) bump(foods, e.recipeName);
    }
    if (priced) { proteinDays += 1; protein += dayProtein; }
  }
  // Out of every main meal since the first one logged, so a year that began in
  // June isn't marked down for the spring.
  const slots = first ? (daysBetween(first, last) + 1) * MAIN_MEALS.length : 0;
  return {
    meals,
    daysLogged,
    firstDay: first,
    trackedPct: slots ? Math.round((tracked / slots) * 100) : null,
    ateOut,
    veg: Math.round(veg),
    fruit: Math.round(fruit),
    proteinPerDay: proteinDays ? Math.round(protein / proteinDays) : null,
    months,
    topMeals: top(foods),
    topRestaurants: top(restaurants),
  };
}

function workoutsYear(workouts, { categories, routineNames, year, last }) {
  const sessions = new Map(); // day → category of its first real workout
  const stretchDays = new Set();
  const saunas = new Set();
  const lifts = new Map();
  const months = emptyMonths();
  let sets = 0;
  let volume = 0;
  let heaviest = null;
  for (const w of Array.isArray(workouts) ? workouts : []) {
    if (!inYear(w?.date, year, last)) continue;
    if (w.sauna) saunas.add(w.date);
    const stretch = isStretchWorkout(w, routineNames);
    let did = 0;
    for (const entry of Array.isArray(w.entries) ? w.entries : []) {
      const cells = Array.isArray(entry?.sets) ? entry.sets : [];
      let entrySets = 0;
      cells.forEach((cell, i) => {
        const p = parseSetValue(cell);
        if (!((p.kind === 'reps' && p.reps > 0) || (p.kind === 'time' && p.seconds > 0))) return;
        entrySets += 1;
        if (p.kind !== 'reps') return;
        const lb = setWeightLb(entry, i);
        volume += lb * p.reps;
        // The weight as written, not doubled for a dumbbell in each hand.
        const shown = entry.perArm ? lb / 2 : lb;
        if (shown > 0 && (!heaviest || shown > heaviest.weight)) {
          heaviest = { name: String(entry.exercise || '').trim() || 'Unnamed', weight: shown, reps: p.reps, date: w.date, perArm: !!entry.perArm };
        }
      });
      did += entrySets;
      if (!stretch && entrySets) { sets += entrySets; bump(lifts, entry.exercise, entrySets); }
    }
    if (!did) continue;
    if (stretch) stretchDays.add(w.date);
    else if (!sessions.has(w.date)) sessions.set(w.date, workoutCalendarCategory(w, categories));
  }
  const kinds = { weights: 0, cardio: 0, yoga: 0, pt: 0 };
  for (const [day, kind] of sessions) { months[monthOf(day)] += 1; kinds[kind] += 1; }
  return {
    days: sessions.size,
    kinds,
    sets,
    volume: Math.round(volume),
    stretchDays: stretchDays.size,
    saunas: saunas.size,
    heaviest,
    months,
    topExercises: top(lifts),
  };
}

function weightYear(weightLog, year, last) {
  const rows = (Array.isArray(weightLog) ? weightLog : [])
    .filter(e => inYear(e?.date, year, last) && Number(e.weight) > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) return null;
  const first = rows[0];
  const end = rows[rows.length - 1];
  return {
    weighIns: rows.length,
    first: Number(first.weight), firstDate: first.date,
    last: Number(end.weight), lastDate: end.date,
    change: rows.length > 1 ? round1(Number(end.weight) - Number(first.weight)) : null,
  };
}

// The longest run of a daily habit's own days. A skip holds the run without
// adding to it; a miss or a blank ends it.
function habitRun(habit, log, year, last) {
  const track = Array.isArray(habit.trackDays) && habit.trackDays.length ? habit.trackDays : [0, 1, 2, 3, 4, 5, 6];
  let best = 0;
  let run = 0;
  for (let d = `${year}-01-01`; d <= last; d = addDays(d, 1)) {
    if (!track.includes(dowOf(d))) continue;
    const mark = log[d]?.[habit.id];
    if (HIT.has(mark)) { run += 1; if (run > best) best = run; }
    else if (mark !== 'skipped') run = 0;
  }
  return best;
}

function habitsYear(habits, habitLog, year, last) {
  const log = habitLog || {};
  // A bad habit is logged when it happens, so its marks aren't wins.
  const list = (Array.isArray(habits) ? habits : [])
    .filter(h => h && String(h.name || '').trim() && String(h.habitType || '').trim().toLowerCase() !== 'bad');
  const tally = new Map(list.map(h => [h.id, { name: String(h.name).trim(), count: 0, missed: 0 }]));
  for (const key of Object.keys(log)) {
    if (String(yearOfPeriodKey(key)) !== String(year) || (DAY_RE.test(key) && key > last)) continue;
    for (const [id, mark] of Object.entries(log[key] || {})) {
      const row = tally.get(id);
      if (!row) continue;
      if (HIT.has(mark)) row.count += 1;
      else if (mark === 'missed') row.missed += 1;
    }
  }
  const rows = [...tally.values()].filter(r => r.count || r.missed);
  const count = rows.reduce((s, r) => s + r.count, 0);
  const missed = rows.reduce((s, r) => s + r.missed, 0);
  let streak = null;
  for (const h of list) {
    if (String(h.cadence || 'daily').trim().toLowerCase() !== 'daily') continue;
    const days = habitRun(h, log, year, last);
    if (days > 1 && (!streak || days > streak.days)) streak = { name: String(h.name).trim(), days };
  }
  return {
    count,
    rate: count + missed ? Math.round((count / (count + missed)) * 100) : null,
    habits: rows.length,
    streak,
    top: rows.filter(r => r.count).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, TOP).map(({ name, count: n }) => ({ name, count: n })),
  };
}

/** @param today  Eastern YYYY-MM-DD: nothing planned past it is counted. */
export function prepDayYear({ dailyLog, workouts, weightLog, habits, habitLog, categories, stretchRoutines, year, today }) {
  const last = lastDayOf(year, today);
  const routineNames = new Set((Array.isArray(stretchRoutines) ? stretchRoutines : [])
    .map(r => String(r?.name || '').trim().toLowerCase()).filter(Boolean));
  return {
    meals: mealsYear(dailyLog, year, last),
    workouts: workoutsYear(workouts, { categories, routineNames, year, last }),
    weight: weightYear(weightLog, year, last),
    habits: habitsYear(habits, habitLog, year, last),
  };
}

/** A year of Sudoku Coach from its finished (`stats`) and `abandoned` games. */
export function sudokuYear({ stats, abandoned, year, today }) {
  const last = lastDayOf(year, today);
  const dayOf = g => {
    const at = Number(g?.finishedAt || g?.startedAt);
    return at > 0 ? etDay(new Date(at)) : '';
  };
  const games = (Array.isArray(stats) ? stats : []).filter(g => inYear(dayOf(g), year, last));
  const solved = games.filter(g => g.solved);
  const months = emptyMonths();
  const byDifficulty = new Map();
  const techniques = new Map();
  let ms = 0;
  let hints = 0;
  let noMistakes = 0;
  for (const g of games) {
    ms += Number(g.totalMs) || 0;
    hints += Number(g.hints) || 0;
  }
  for (const g of solved) {
    months[monthOf(dayOf(g))] += 1;
    if (!g.errors) noMistakes += 1;
    const name = String(g.difficulty || 'Unrated');
    const row = byDifficulty.get(name) || { name, count: 0, bestMs: null, timed: 0, totalMs: 0 };
    row.count += 1;
    const t = Number(g.totalMs);
    if (t > 0) { row.timed += 1; row.totalMs += t; if (row.bestMs == null || t < row.bestMs) row.bestMs = t; }
    byDifficulty.set(name, row);
    for (const m of Array.isArray(g.moves) ? g.moves : []) if (m?.correct && m.tech && !NOT_TECHNIQUES.has(m.tech)) bump(techniques, m.tech);
  }
  return {
    solved: solved.length,
    played: games.length,
    // null, not 0, when that list couldn't be read.
    abandoned: Array.isArray(abandoned) ? abandoned.filter(g => {
      const at = Number(g?.abandonedAt || g?.startedAt);
      return at > 0 && inYear(etDay(new Date(at)), year, last);
    }).length : null,
    minutes: Math.round(ms / 60000),
    hints,
    noMistakes,
    months,
    streak: longestRun(solved.map(dayOf)),
    byDifficulty: [...byDifficulty.values()]
      .map(({ timed, totalMs, ...r }) => ({ ...r, avgMs: timed ? Math.round(totalMs / timed) : null }))
      .sort((a, b) => b.count - a.count),
    topTechniques: top(techniques),
  };
}
