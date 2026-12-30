// The Goals page's Relationships, Finance and Personal Development tabs. Nothing in the app records
// these, so they're logged by hand: a tick for a day, or dollars on a day. From
// there they go through goals.js like the Health goals, for the same table,
// rates and history.
//
// Two kinds are the exception. A goal with a `habitId` reads that habit's marks
// (habitGoals.js), and a `screen` goal reads the Instagram time the phone tracks
// (lib/screenTime.js), averaged per day.
//
// A 'days' goal with `daily: true` is judged a day at a time instead of by the
// week. Its figure is the share of days done, so its target is 100%.
//
// Saved as { goals: { [area]: [goal] }, logs: { [goalId]: { 'YYYY-MM-DD': n } },
// habitsPulled: { [area]: n } }. The last says the goals that add themselves to the
// tab are already in the saved list, so one you removed stays removed.
import { habitDays, habitNote, isOffWeek, withPulledHabits } from './habitGoals.js';
import { monthlyDueIn, periodKey, tracksDate } from './habitOutstanding.js';
import { addDays, isoDate, parseDate, sundayOf } from './weekGoals.js';

export const GOAL_AREAS = [
  { key: 'health', label: 'Health' },
  { key: 'relationships', label: 'Relationships' },
  { key: 'finance', label: 'Finance' },
  { key: 'personal', label: 'Personal Development' },
  { key: 'work', label: 'Work', ownerOnly: true },
];

/** What a goal can count. */
export const LIFE_TYPES = {
  days: { label: 'Days a week', unit: ' days', unitOne: ' day', kind: 'min', step: 1, max: 7, target: 1 },
  times: { label: 'Times a week', unit: ' times', unitOne: ' time', kind: 'min', step: 1, max: 1, target: 1 },
  monthly: { label: 'Times a month', unit: ' times', unitOne: ' time', kind: 'min', step: 1, max: 1, target: 1 },
  save: { label: 'Dollars a week, at least', unit: '$', kind: 'min', step: 25, max: 100000, target: 100 },
  limit: { label: 'Dollars a week, at most', unit: '$', kind: 'max', step: 25, max: 100000, target: 100 },
  screen: { label: 'Minutes a day, at most', unit: ' min/day', kind: 'max', step: 5, max: 600, target: 30 },
};

/** Raise a tab's number when a goal starts adding itself there, or anyone who has
 *  already changed that tab never gets it. `true` is an old 1. */
const PULL_VERSION = { personal: 2, relationships: 2 };
export const pullVersion = (area) => PULL_VERSION[area] || 1;
const hasPulled = (saved, area) => Number(saved?.habitsPulled?.[area] || 0) >= pullVersion(area);

/** The Instagram time goal, for anyone whose phone tracks it. */
export const SCREEN_GOAL = {
  id: 'instagram-time', icon: '📱', name: 'Instagram time', type: 'screen', target: 30,
  note: 'The most minutes a day you want on Instagram, averaged over the week. Counted by the phone app, as in Settings → Instagram Usage',
};
export const hasScreenTime = (screenDays) => Object.values(screenDays || {}).some(d => d?.instagram > 0);

/** What each tab starts with, until you change it. */
export const STARTER_GOALS = {
  relationships: [
    { id: 'date-night', icon: '💑', name: 'Date night', type: 'days', target: 1, note: 'Planned time together, just the two of you' },
    { id: 'phone-free', icon: '📵', name: 'Phone-free time', type: 'days', target: 3, note: 'Days with undivided time with someone you love' },
    { id: 'see-friends', icon: '👯', name: 'See friends', type: 'days', target: 1, note: 'Days you spent time with a friend' },
    { id: 'call-family', icon: '📞', name: 'Call family', type: 'days', target: 1, note: 'Days you called or visited family' },
    { id: 'reach-out', icon: '💌', name: 'Reach out', type: 'days', target: 1, note: 'Days you messaged someone you haven’t talked to lately' },
  ],
  finance: [
    { id: 'save-money', icon: '🏦', name: 'Money saved', type: 'save', target: 100, note: 'What you put into savings or investments' },
    { id: 'extras', icon: '🛍️', name: 'Spending on extras', type: 'limit', target: 100, note: 'The most you want to spend on things you don’t need' },
    { id: 'no-spend', icon: '🚫', name: 'No-spend days', type: 'days', target: 2, note: 'Days you bought nothing beyond bills and groceries' },
    { id: 'money-check', icon: '🧾', name: 'Money check-in', type: 'days', target: 1, note: 'Days you looked over your accounts and spending' },
  ],
  personal: [
    { id: 'read', icon: '📚', name: 'Read', type: 'days', target: 3, note: 'Days you read a book, even a few pages' },
    { id: 'learn', icon: '🧠', name: 'Learn something', type: 'days', target: 2, note: 'Days you spent time on a course, a language or a new skill' },
    { id: 'project', icon: '🎨', name: 'Personal project', type: 'days', target: 1, note: 'Days you worked on a project or hobby of your own' },
    { id: 'journal', icon: '✍️', name: 'Journal', type: 'days', target: 2, note: 'Days you wrote down what’s on your mind' },
    { id: 'week-review', icon: '🧭', name: 'Weekly review', type: 'days', target: 1, note: 'Days you looked back on your week and planned the next one' },
  ],
};

/** Judged a day at a time. */
export const isDaily = (g) => g.type === 'days' && !!g.daily;

export function lifeGoalList(saved, area, habits = [], screenDays = null) {
  const list = saved?.goals?.[area];
  const goals = (Array.isArray(list) ? list : STARTER_GOALS[area]).filter(g => g?.id && LIFE_TYPES[g.type]);
  if (hasPulled(saved, area)) return goals;
  const out = withPulledHabits(goals, area, habits, saved?.logs, Number(saved?.habitsPulled?.[area] || 0));
  return area === 'personal' && hasScreenTime(screenDays) && !out.some(g => g.type === 'screen') ? [...out, SCREEN_GOAL] : out;
}

/** A typed target or amount as a number the goal can use, or null. */
export function lifeNumber(text, max = LIFE_TYPES.save.max) {
  const clean = String(text ?? '').replace(/[$,\s]/g, '');
  const n = Number(clean);
  return clean !== '' && Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n * 100) / 100) : null;
}

/** One day's figure changed; 0 clears it. */
export function withLog(saved, id, date, value) {
  const days = { ...saved?.logs?.[id] };
  if (value > 0) days[date] = value;
  else delete days[date];
  return { ...saved, logs: { ...saved?.logs, [id]: days } };
}

/**
 * One tab as goals.js takes it: { defs, data, targets }.
 *
 * Each def's `since` is the Sunday it starts counting: when it was added, or for
 * a starter goal when the tab was first used, or its own first entry if earlier.
 * From then on a week with no entry is a miss. Null: never used, nothing to judge.
 * A goal that follows a habit counts from the habit's first mark.
 */
export function lifeGoals(saved, area, todayKey, { habits = [], habitLog = {}, screenDays = null } = {}) {
  const list = lifeGoalList(saved, area, habits, screenDays);
  const minutes = Object.fromEntries(Object.entries(screenDays || {})
    .filter(([d, apps]) => apps?.instagram > 0 && d <= todayKey).map(([d, apps]) => [d, apps.instagram / 60]));
  const habitOf = g => habits.find(h => h.id === g.habitId);
  const marks = Object.fromEntries(list.filter(g => g.habitId).map(g => [g.id, habitDays(habitOf(g), habitLog, todayKey)]));
  const logs = Object.fromEntries(list.map(g => [g.id, g.type === 'screen' ? minutes : marks[g.id]?.days || saved?.logs?.[g.id] || {}]));
  const earliest = days => days.filter(Boolean).sort()[0];
  const byHand = g => !g.habitId && g.type !== 'screen';
  // A habit's history says nothing about when you began logging the others.
  const tabStart = earliest(list.filter(byHand).flatMap(g => Object.keys(logs[g.id])));
  const defs = list.map(g => {
    const { unit, unitOne, kind, step, max } = LIFE_TYPES[g.type];
    const first = earliest(Object.keys(logs[g.id]));
    const start = g.habitId ? marks[g.id].since : byHand(g) ? earliest([g.since || tabStart, first]) : first;
    const byDay = isDaily(g);
    return {
      ...(byDay ? { byDay, start: start || null } : {}),
      ...(g.type === 'monthly' ? { monthly: true, start: start || null } : {}),
      key: g.id, icon: g.icon || '🎯', label: g.name, per: (g.habitId ? habitNote(g.type) : g.note) || LIFE_TYPES[g.type].label,
      unit: byDay ? '%' : unit, unitOne: byDay ? undefined : unitOne, kind, step, max, habit: g.habitId ? habitOf(g) : undefined, marks: marks[g.id],
      daily: g.type === 'screen' ? { from: first, to: todayKey } : undefined,
      since: start ? isoDate(sundayOf(parseDate(start))) : null,
    };
  });
  return {
    defs,
    data: { life: { defs, logs, todayKey }, todayKey },
    targets: Object.fromEntries(list.map(g => [g.id, isDaily(g) ? 100 : Number(g.target) || 0])),
  };
}

/**
 * A daily goal over `dates`: days `done`, days `due` that are settled, and
 * whether today is still `pending`. A day the habit was skipped or isn't tracked
 * on isn't due, and today isn't a miss until it's over.
 */
export function dailyCounts(def, dates, { logs, todayKey }) {
  const out = { done: 0, due: 0, pending: false };
  for (const d of dates) {
    if (!def.start || d < def.start || d > todayKey) continue;
    if (logs[def.key][d] > 0) { out.done++; out.due++; continue; }
    const missed = def.marks?.missed[d];
    if (!missed && (def.marks?.skipped[d] || (def.habit && !tracksDate(def.habit, parseDate(d))))) continue;
    if (d === todayKey && !missed) out.pending = true;
    else out.due++;
  }
  return out;
}

/** The month a week counts toward, as its 1st: the one it ends in, or today's while
 *  it's running. */
export function monthOfWeek(weekStart, todayKey) {
  const end = isoDate(addDays(sundayOf(weekStart), 6));
  return `${(end < todayKey ? end : todayKey).slice(0, 7)}-01`;
}

/**
 * How one month went for a goal that follows a monthly habit. `first` is its 1st.
 * '' is a month that doesn't count: before the habit's first mark, or not here yet.
 * This month isn't a miss until it's over.
 */
export function monthState(def, first, { logs, todayKey }) {
  if (!def.start || first > todayKey) return '';
  if (logs[def.key][first] > 0) return 'done';
  if (def.marks?.missed[first]) return 'missed';
  if (def.marks?.skipped[first]) return 'skipped';
  if (def.habit && !monthlyDueIn(def.habit, first.slice(0, 7))) return 'off';
  if (first.slice(0, 7) === todayKey.slice(0, 7)) return 'pending';
  return first < def.start ? '' : 'missed';
}

/** Months done among those that start on these dates; null if none is settled. */
function monthsDone(def, dates, life) {
  const states = dates.filter(d => d.endsWith('-01')).map(d => monthState(def, d, life)).filter(s => s === 'done' || s === 'missed');
  return states.length ? states.filter(s => s === 'done').length : null;
}

/** A habit that was only skipped on these dates, or wasn't due, isn't a miss. */
function habitExcused({ marks, habit }, dates) {
  if (dates.some(d => marks.missed[d])) return false;
  return dates.some(d => marks.skipped[d]) || dates.every(d => isOffWeek(habit, periodKey('Weekly', parseDate(d))));
}

/** Minutes a day over the days tracked, a day with none counting as 0. A whole week
 *  with none is more likely tracking that was off. */
function perDay({ from, to }, dates, minutes) {
  const days = dates.filter(d => d >= from && d <= to);
  if (!days.length || (dates.length >= 7 && !days.some(d => minutes[d] > 0))) return null;
  return Math.round(days.reduce((sum, d) => sum + (minutes[d] || 0), 0) / days.length);
}

/** Each goal's total over `dates`; null where there's nothing to judge. */
export function lifeActuals(dates, life) {
  const { defs, logs } = life;
  // Nothing entered in the tab at all isn't proof of having spent nothing.
  const used = defs.some(def => !def.marks && !def.daily && dates.some(d => logs[def.key][d] > 0));
  return Object.fromEntries(defs.map(def => {
    if (def.byDay) {
      const { done, due } = dailyCounts(def, dates, life);
      return [def.key, due ? Math.round((done / due) * 100) : null];
    }
    if (def.monthly) return [def.key, monthsDone(def, dates, life)];
    if (!def.since || dates[dates.length - 1] < def.since) return [def.key, null];
    if (def.daily) return [def.key, perDay(def.daily, dates, logs[def.key])];
    // Work goals arrive already counted; a week without a count is unknown, not 0.
    if (def.counted && !dates.some(d => d in logs[def.key])) return [def.key, null];
    if (def.kind === 'max' && !used) return [def.key, null];
    const total = dates.reduce((sum, d) => sum + (Number(logs[def.key][d]) || 0), 0);
    if (def.marks && !total && habitExcused(def, dates)) return [def.key, null];
    return [def.key, Math.round(total * 100) / 100];
  }));
}
