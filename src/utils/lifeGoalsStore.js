// Where the Relationships and Finance goals live: users/{uid}/data/lifeGoals, or
// this browser when there's no account.
import { deleteField, doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';

const GUEST_KEY = 'sunday-life-goals';
const ref = uid => doc(db, 'users', uid, 'data', 'lifeGoals');

export async function loadLifeGoals(uid) {
  if (uid) return (await getDoc(ref(uid))).data() || {};
  try { return JSON.parse(localStorage.getItem(GUEST_KEY)) || {}; } catch { return {}; }
}

/** `all` is the whole state after the change, which is what a guest saves. */
export async function saveLifeGoalList(uid, area, all) {
  if (!uid) return saveGuest(all);
  return setDoc(ref(uid), { goals: { [area]: all.goals[area] } }, { merge: true });
}

/** Only the one day, so entries made on two devices don't replace each other. */
export async function saveLifeGoalLog(uid, id, date, all) {
  if (!uid) return saveGuest(all);
  return setDoc(ref(uid), { logs: { [id]: { [date]: all.logs[id][date] ?? deleteField() } } }, { merge: true });
}

function saveGuest(all) {
  localStorage.setItem(GUEST_KEY, JSON.stringify(all));
}
