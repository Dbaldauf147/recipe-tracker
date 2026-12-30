// Where the goals of every tab but Health live: users/{uid}/data/lifeGoals, or
// this browser when there's no account.
import { deleteField, doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { loadField } from './firestoreSync';
import { loadHabitLog, loadHabitLogAuto, saveHabitLogAutoCells, saveHabitLogCells } from './habitLogYears';
import { pendingCount, queueMark, readCache, replayQueue } from './habitOfflineStore';

const GUEST_KEY = 'sunday-life-goals';
const ref = uid => doc(db, 'users', uid, 'data', 'lifeGoals');

export async function loadLifeGoals(uid) {
  if (uid) return (await getDoc(ref(uid))).data() || {};
  try { return JSON.parse(localStorage.getItem(GUEST_KEY)) || {}; } catch { return {}; }
}

/** Your habits and their marks, with any not yet synced from this browser. */
export async function loadHabitMarks(uid) {
  const [habits, habitLog] = uid
    ? await Promise.all([loadField(uid, 'habits'), loadHabitLog(uid)])
    : [readCache()?.habits, readCache()?.habitLog];
  const all = replayQueue({ habits, habitLog: habitLog || {} });
  return { habits: Array.isArray(all.habits) ? all.habits : [], habitLog: all.habitLog || {} };
}

/** Instagram time by day, as the phone tracks it. */
export async function loadScreenDays(uid) {
  return uid ? (await getDoc(doc(db, 'users', uid, 'data', 'screenTime'))).data()?.days || {} : {};
}

/**
 * Mark a habit, or erase its mark with null. Rejects if it didn't save.
 *
 * Written straight to the server rather than left in the Habits page's queue,
 * which only that page keeps retrying.
 */
export async function saveHabitMark(uid, cell) {
  // An older change to this cell still waiting there would land on top of it.
  if (pendingCount() > 0) queueMark(uid, cell);
  if (cell.mark) {
    // As on the Habits page: a mark you make is no longer the automation's to revise.
    const auto = await loadHabitLogAuto(uid);
    if (auto?.[cell.key]?.[cell.habitId] !== undefined) await saveHabitLogAutoCells(uid, [{ ...cell, mark: null }]);
  }
  await saveHabitLogCells(uid, [cell]);
  window.dispatchEvent(new Event('habit-marked')); // the menu's count
}

/** `all` is the whole state after the change, which is what a guest saves. */
export async function saveLifeGoalList(uid, area, all) {
  if (!uid) return saveGuest(all);
  return setDoc(ref(uid), {
    goals: { [area]: all.goals[area] }, habitsPulled: { [area]: all.habitsPulled?.[area] || 0 },
  }, { merge: true });
}

/** Only the one day, so entries made on two devices don't replace each other. */
export async function saveLifeGoalLog(uid, id, date, all) {
  if (!uid) return saveGuest(all);
  return setDoc(ref(uid), { logs: { [id]: { [date]: all.logs[id][date] ?? deleteField() } } }, { merge: true });
}

function saveGuest(all) {
  localStorage.setItem(GUEST_KEY, JSON.stringify(all));
}
