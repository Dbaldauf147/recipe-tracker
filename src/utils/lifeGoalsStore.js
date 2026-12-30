// Where the Relationships and Finance goals live: users/{uid}/data/lifeGoals, or
// this browser when there's no account.
import { deleteField, doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { loadField } from './firestoreSync';
import { loadHabitLog } from './habitLogYears';
import { readCache, replayQueue } from './habitOfflineStore';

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

/** `all` is the whole state after the change, which is what a guest saves. */
export async function saveLifeGoalList(uid, area, all) {
  if (!uid) return saveGuest(all);
  return setDoc(ref(uid), {
    goals: { [area]: all.goals[area] }, habitsPulled: { [area]: !!all.habitsPulled?.[area] },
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
