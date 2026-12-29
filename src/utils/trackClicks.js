import { doc, setDoc } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { todayKey } from './localDate.js';
import { addClicks, clicksPatch, markSent, newCounter, unsentDays } from './clickStats.js';

// Counts the signed-in user's own clicks for Account Settings → Clicks per Day.
// Only a number per day is kept: not what was clicked, or where.
//
// The count lives in localStorage and is saved to Firestore in batches, so
// closing the tab or going offline only delays a save (see clickStats.js).
const storageKey = (uid) => `click-counter:${uid}`;
const memory = {}; // used when localStorage is full or blocked
let timer = null;

function read(uid) {
  if (memory[uid]) return memory[uid];
  try {
    const c = JSON.parse(localStorage.getItem(storageKey(uid)));
    if (c?.device && c.days) return c;
  } catch { /* start fresh */ }
  return newCounter(Math.random().toString(36).slice(2, 10));
}

function write(uid, counter) {
  try {
    localStorage.setItem(storageKey(uid), JSON.stringify(counter));
    delete memory[uid];
  } catch {
    memory[uid] = counter;
  }
}

let last = null;
function onClick(e) {
  // Script-made clicks (a download link, say) aren't the user's. Keyboard
  // "clicks" have detail 0.
  if (!e.isTrusted || e.detail === 0) return;
  // Clicking a label makes the browser click its checkbox too: one click, two
  // events, same spot and same moment. (A double click's second has detail 2.)
  if (last && e.timeStamp - last.t < 30 && e.detail === last.detail && e.clientX === last.x && e.clientY === last.y) return;
  last = { t: e.timeStamp, detail: e.detail, x: e.clientX, y: e.clientY };
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  write(uid, addClicks(read(uid), todayKey()));
  if (!timer) timer = setTimeout(flushClicks, 8000);
}

/** Save anything not yet in Firestore. A failed save is retried by the next. */
export async function flushClicks() {
  clearTimeout(timer);
  timer = null;
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const counter = read(uid);
  const unsent = unsentDays(counter);
  if (!unsent) return;
  try {
    await setDoc(doc(db, 'users', uid, 'data', 'clicks'), clicksPatch(counter, unsent, 'web'), { merge: true });
    const now = read(uid);
    // If storage was cleared meanwhile this is a new counter, with its own totals.
    if (now.device === counter.device) write(uid, markSent(now, unsent, todayKey()));
  } catch (err) {
    console.warn('click count save failed:', err);
  }
}

export function startClickTracking() {
  // Capture phase, so a handler that stops the click from bubbling still counts.
  window.addEventListener('click', onClick, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushClicks();
  });
}
