// Yearly biomarkers live in users/{uid}/data/biomarkers as { years: { YYYY: entry } }.
//
// Deliberately not a field on the user document: friends can read that whole
// document, and these are medical results. Everything under data/ that has no
// rule of its own is readable by its owner only.

import { doc, getDoc, setDoc, deleteField, FieldPath } from 'firebase/firestore';
import { db } from '../firebase';

// Only for an account with no uid (the /new-user preview, guests).
const LOCAL_KEY = 'sunday-biomarkers';

const ref = uid => doc(db, 'users', uid, 'data', 'biomarkers');

function readLocal() {
  try { return JSON.parse(localStorage.getItem(LOCAL_KEY)) || {}; } catch { return {}; }
}

/** Every logged year. Throws when it can't be read, so a failure never looks like "nothing logged". */
export async function loadBiomarkers(uid) {
  if (!uid) return readLocal();
  const snap = await getDoc(ref(uid));
  return snap.exists() ? snap.data().years || {} : {};
}

/** Replace one year, leaving the others as they are on the server. A null entry removes the year. */
export async function saveBiomarkerYear(uid, year, entry) {
  if (!uid) {
    const years = readLocal();
    if (entry) years[year] = entry;
    else delete years[year];
    localStorage.setItem(LOCAL_KEY, JSON.stringify(years));
    return;
  }
  await setDoc(
    ref(uid),
    { years: { [year]: entry || deleteField() }, updatedAt: new Date().toISOString() },
    { mergeFields: [new FieldPath('years', String(year)), 'updatedAt'] },
  );
}
