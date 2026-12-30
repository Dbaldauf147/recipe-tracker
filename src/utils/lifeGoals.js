// The Goals page's Relationships and Finance tabs. Nothing in the app records
// these, so they're logged by hand: a tick for a day, or dollars on a day. From
// there they go through goals.js like the Health goals, for the same table,
// rates and history.
//
// Saved as { goals: { [area]: [goal] }, logs: { [goalId]: { 'YYYY-MM-DD': n } } }.
import { isoDate, parseDate, sundayOf } from './weekGoals.js';

export const GOAL_AREAS = [
  { key: 'health', label: 'Health' },
  { key: 'relationships', label: 'Relationships' },
  { key: 'finance', label: 'Finance' },
];

/** What a goal can count. */
export const LIFE_TYPES = {
  days: { label: 'Days a week', unit: ' days', unitOne: ' day', kind: 'min', step: 1, max: 7, target: 1 },
  save: { label: 'Dollars a week, at least', unit: '$', kind: 'min', step: 25, max: 100000, target: 100 },
  limit: { label: 'Dollars a week, at most', unit: '$', kind: 'max', step: 25, max: 100000, target: 100 },
};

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
};

export function lifeGoalList(saved, area) {
  const list = saved?.goals?.[area];
  return (Array.isArray(list) ? list : STARTER_GOALS[area]).filter(g => g?.id && LIFE_TYPES[g.type]);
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
 */
export function lifeGoals(saved, area, todayKey) {
  const list = lifeGoalList(saved, area);
  const logs = Object.fromEntries(list.map(g => [g.id, saved?.logs?.[g.id] || {}]));
  const earliest = days => days.filter(Boolean).sort()[0];
  const tabStart = earliest(Object.values(logs).flatMap(Object.keys));
  const defs = list.map(g => {
    const { unit, unitOne, kind, step, max } = LIFE_TYPES[g.type];
    const start = earliest([g.since || tabStart, ...Object.keys(logs[g.id])]);
    return {
      key: g.id, icon: g.icon || '🎯', label: g.name, per: g.note || LIFE_TYPES[g.type].label,
      unit, unitOne, kind, step, max,
      since: start ? isoDate(sundayOf(parseDate(start))) : null,
    };
  });
  return {
    defs,
    data: { life: { defs, logs }, todayKey },
    targets: Object.fromEntries(list.map(g => [g.id, Number(g.target) || 0])),
  };
}

/** Each goal's total over `dates`; null where there's nothing to judge. */
export function lifeActuals(dates, { defs, logs }) {
  // Nothing entered in the tab at all isn't proof of having spent nothing.
  const used = Object.values(logs).some(days => dates.some(d => days[d] > 0));
  return Object.fromEntries(defs.map(def => {
    if (!def.since || dates[dates.length - 1] < def.since) return [def.key, null];
    if (def.kind === 'max' && !used) return [def.key, null];
    const total = dates.reduce((sum, d) => sum + (Number(logs[def.key][d]) || 0), 0);
    return [def.key, Math.round(total * 100) / 100];
  }));
}
