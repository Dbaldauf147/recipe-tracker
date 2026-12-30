// Goals on the Goals page (any tab but Health) that follow a habit: its marks on
// the Habits page are the log, so nothing is ticked twice.
import { cadenceCanon, habitWeekDays, isBadHabit, tracksDate, weekKeyStart, weeklyDueIn } from './habitOutstanding.js';
import { addDays, isoDate } from './weekGoals.js';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Habits that show up in a tab by themselves, for anyone who has them.
 *  `replaces` is the starter goal that asks the same thing. `version` is the tab's
 *  PULL_VERSION (lifeGoals.js) that brought it in, if not the first. */
const PULLED = {
  relationships: [
    { match: /^daily reach[ -]?out$/i, icon: '💌', replaces: 'reach-out' },
    { match: /\bnext week(['’]?s)? plans?\b/i, icon: '🗓️' },
    { match: /\brelationship check[ -]?in\b/i, icon: '💞', version: 2 },
  ],
  personal: [{ match: /\bmeditat/i, icon: '🧘', version: 2 }],
};

/** An annual habit has nothing to show here for most of a year. */
export const canBeGoal = (h) => !!h?.id && !!String(h.name || '').trim() && !isBadHabit(h)
  && ['Daily', 'Weekly', 'Monthly'].includes(cadenceCanon(h.cadence)) && h.status !== 'Abandoned';

const PERIOD_TYPES = { Weekly: 'times', Monthly: 'monthly' };

/** A habit as a goal: a daily one on every day it's tracked, a weekly or monthly one once. */
export function habitGoal(h, icon = '✅') {
  const type = PERIOD_TYPES[cadenceCanon(h.cadence)] || 'days';
  return {
    id: `habit-${h.id}`, habitId: h.id, icon, name: String(h.name).trim(),
    type,
    target: type !== 'days' ? 1 : [0, 1, 2, 3, 4, 5, 6].filter(i => tracksDate(h, new Date(2026, 0, 4 + i))).length,
    note: habitNote(type),
  };
}

const NOTES = {
  days: 'Days you marked this habit done',
  times: 'Follows your weekly habit, and shows on the day it’s due',
  monthly: 'Follows your monthly habit, and shows on the 1st of its month',
};
export const habitNote = (type) => `${NOTES[type]}. Marking it here or on the Habits page is the same thing`;

/** `habitLog` with one cell set, or erased when `mark` is null. */
export function withMark(habitLog, { key, habitId, mark }) {
  const bucket = { ...habitLog?.[key] };
  if (mark) bucket[habitId] = mark;
  else delete bucket[habitId];
  return { ...habitLog, [key]: bucket };
}

export const isDoneMark = (mark) => mark === 'done' || mark === 'exceeded';

/** `list` with the tab's own habits added. `logs` are the hand-made entries: a
 *  starter goal that has some is kept beside the habit. `had` is the version the
 *  tab was last saved at: what came in by then and isn't there was removed. */
export function withPulledHabits(list, area, habits, logs, had = 0) {
  let out = list;
  for (const { match, icon, replaces, version = 1 } of PULLED[area] || []) {
    if (version <= had) continue;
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
 * habit is due (Saturday if none is set), or today if that hasn't come yet. A
 * monthly one goes on the 1st.
 */
export function habitDays(habit, habitLog, todayKey) {
  const out = { days: {}, skipped: {}, missed: {}, since: null };
  if (!habit) return out;
  const weekly = cadenceCanon(habit.cadence) === 'Weekly';
  const monthly = cadenceCanon(habit.cadence) === 'Monthly';
  const due = Math.max(-1, ...(habitWeekDays(habit) || []).map(d => WEEKDAYS.indexOf(d)));
  const dayInWeek = sunday => {
    const day = isoDate(addDays(sunday, due < 0 ? 6 : due));
    return day > todayKey ? todayKey : day;
  };
  for (const [logKey, marks] of Object.entries(habitLog || {})) {
    const mark = marks?.[habit.id];
    if (!mark || (monthly && !/^\d{4}-\d{2}$/.test(logKey))) continue;
    const key = monthly ? `${logKey}-01` : logKey;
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
