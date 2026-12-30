// Goals on the Goals page (any tab but Health) that follow a habit: its marks on
// the Habits page are the log, so nothing is ticked twice.
import { cadenceCanon, habitWeekDays, isBadHabit, tracksDate, weekKeyStart, weeklyDueIn } from './habitOutstanding.js';
import { addDays, isoDate } from './weekGoals.js';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Habits that show up in a tab by themselves, for anyone who has them.
 *  `replaces` is the starter goal that asks the same thing. */
const PULLED = {
  relationships: [
    { match: /^daily reach[ -]?out$/i, icon: '💌', replaces: 'reach-out' },
    { match: /\bnext week(['’]?s)? plans?\b/i, icon: '🗓️' },
  ],
  personal: [{ match: /\bmeditat/i, icon: '🧘' }],
};

/** Only these can be judged week by week. */
export const canBeGoal = (h) => !!h?.id && !!String(h.name || '').trim() && !isBadHabit(h)
  && ['Daily', 'Weekly'].includes(cadenceCanon(h.cadence)) && h.status !== 'Abandoned';

/** A habit as a goal: a daily one on every day it's tracked, a weekly one once. */
export function habitGoal(h, icon = '✅') {
  const weekly = cadenceCanon(h.cadence) === 'Weekly';
  return {
    id: `habit-${h.id}`, habitId: h.id, icon, name: String(h.name).trim(),
    type: weekly ? 'times' : 'days',
    target: weekly ? 1 : [0, 1, 2, 3, 4, 5, 6].filter(i => tracksDate(h, new Date(2026, 0, 4 + i))).length,
    note: habitNote(weekly),
  };
}

export const habitNote = (weekly) => (weekly
  ? 'Follows your weekly habit, and shows on the day it’s due. Marking it here or on the Habits page is the same thing'
  : 'Days you marked this habit done. Marking it here or on the Habits page is the same thing');

/** `habitLog` with one cell set, or erased when `mark` is null. */
export function withMark(habitLog, { key, habitId, mark }) {
  const bucket = { ...habitLog?.[key] };
  if (mark) bucket[habitId] = mark;
  else delete bucket[habitId];
  return { ...habitLog, [key]: bucket };
}

export const isDoneMark = (mark) => mark === 'done' || mark === 'exceeded';

/** `list` with the tab's own habits added. `logs` are the hand-made entries: a
 *  starter goal that has some is kept beside the habit. */
export function withPulledHabits(list, area, habits, logs) {
  let out = list;
  for (const { match, icon, replaces } of PULLED[area] || []) {
    for (const h of habits.filter(x => canBeGoal(x) && match.test(String(x.name).trim()))) {
      if (out.some(g => g.habitId === h.id)) continue;
      const at = out.findIndex(g => g.id === replaces && !Object.keys(logs?.[g.id] || {}).length);
      out = at < 0 ? [...out, habitGoal(h, icon)] : out.map((g, i) => (i === at ? habitGoal(h, icon) : g));
    }
  }
  return out;
}

/**
 * A habit's marks by day: `days` it was done, days `skipped`, days `missed`, and
 * its first mark. A weekly mark belongs to no day, so it goes on the day the
 * habit is due (Saturday if none is set), or today if that hasn't come yet.
 */
export function habitDays(habit, habitLog, todayKey) {
  const out = { days: {}, skipped: {}, missed: {}, since: null };
  if (!habit) return out;
  const weekly = cadenceCanon(habit.cadence) === 'Weekly';
  const due = Math.max(-1, ...(habitWeekDays(habit) || []).map(d => WEEKDAYS.indexOf(d)));
  const dayInWeek = sunday => {
    const day = isoDate(addDays(sunday, due < 0 ? 6 : due));
    return day > todayKey ? todayKey : day;
  };
  for (const [key, marks] of Object.entries(habitLog || {})) {
    const mark = marks?.[habit.id];
    if (!mark) continue;
    const sunday = weekly ? weekKeyStart(key) : null;
    if (weekly ? !sunday : !/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const first = weekly ? isoDate(sunday) : key;
    if (first > todayKey) continue;
    const day = weekly ? dayInWeek(sunday) : key;
    if (isDoneMark(mark)) out.days[day] = 1;
    else (mark === 'skipped' ? out.skipped : out.missed)[day] = true;
    if (!out.since || first < out.since) out.since = first;
  }
  return out;
}

/** The weeks an every-N-weeks habit isn't due in. */
export const isOffWeek = (habit, weekKey) => cadenceCanon(habit?.cadence) === 'Weekly' && !weeklyDueIn(habit, weekKey);
