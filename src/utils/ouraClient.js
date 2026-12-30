// The browser's side of the Oura integration: calls to api/oura/* and reads of
// the stored history, users/{uid}/ouraDaily/{year} and ouraWorkouts/{year}.

import { collection, getDocs, doc, getDoc, setDoc, deleteField } from 'firebase/firestore';
import { db } from '../firebase';
import { decodeStoredWorkout } from './ouraRollup';

async function call(user, path, { method = 'GET', params = {} } = {}) {
  const qs = new URLSearchParams({ uid: user.uid, ...params });
  const res = await fetch(`/api/oura/${path}?${qs}`, {
    method,
    headers: { Authorization: `Bearer ${await user.getIdToken()}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

export const fetchOuraRecent = (user, days, { heartRate = false } = {}) =>
  call(user, 'data', { params: { days, ...(heartRate ? { heartRate: 1 } : {}) } });
export const startOuraConnect = (user) => call(user, 'start', { method: 'POST' });
export const disconnectOura = (user) => call(user, 'disconnect', { method: 'POST' });

// Every stored day, as one { 'YYYY-MM-DD': rollup } map.
export async function loadOuraHistory(uid) {
  const snap = await getDocs(collection(db, 'users', uid, 'ouraDaily'));
  return Object.assign({}, ...snap.docs.map(d => d.data().daily || {}));
}

// Every stored workout, with its heart rate.
export async function loadOuraWorkouts(uid) {
  const snap = await getDocs(collection(db, 'users', uid, 'ouraWorkouts'));
  return snap.docs.flatMap(d => Object.values(d.data().workouts || {})).map(decodeStoredWorkout);
}

// Logged cardio → Oura workout, see ouraLinks.js.
const linksRef = (uid) => doc(db, 'users', uid, 'data', 'ouraLinks');

export async function loadOuraLinks(uid) {
  return (await getDoc(linksRef(uid))).data()?.links || {};
}

// A null id removes the link.
export function saveOuraLink(uid, key, ouraId) {
  return setDoc(linksRef(uid), { links: { [key]: ouraId || deleteField() } }, { merge: true });
}

// Repeats api/oura/backfill.js until it says it's done: the days, then the
// workouts. `onProgress` gets the date reached so far. Bounded, so a server bug
// can't loop forever.
export async function runOuraBackfill(user, onProgress) {
  for (const what of [{}, { what: 'workouts' }]) {
    let params = what;
    for (let i = 0; i < 400; i++) {
      const json = await call(user, 'backfill', { params });
      if (!json.connected) throw new Error('Oura is not connected');
      if (json.done) break;
      onProgress?.(json.nextBefore, what.what);
      params = { ...what, before: json.nextBefore, empty: json.empty };
    }
  }
}
