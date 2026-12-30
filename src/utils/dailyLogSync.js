// Wires the meal-log save engine (dailyLogSyncCore.js — read it for why) to
// this browser's localStorage and Firestore.

import { loadDailyLogForMerge, saveDailyLogToFirestore } from './firestoreSync';
import { createDailyLogSync } from './dailyLogSyncCore.js';
import { readDailyLog, writeDailyLog } from './dailyLogLocal.js';
import { refreshLocalFromRemote } from './dailyLogMerge.js';

export { DAILY_LOG_KEY } from './dailyLogSyncCore.js';

const sync = createDailyLogSync({
  storage: typeof localStorage !== 'undefined' ? localStorage : { getItem: () => null, setItem() {}, removeItem() {} },
  local: { read: readDailyLog, write: writeDailyLog },
  load: loadDailyLogForMerge,
  save: saveDailyLogToFirestore,
  notify: (name) => { try { window.dispatchEvent(new Event(name)); } catch { /* not in a browser */ } },
  onError: (err) => console.error('Meal log save failed — will retry:', err),
});

/** Record an edit to the meal log (only the dates that differ from `prevLog` are saved). */
export function recordDailyLogEdit(prevLog, nextLog, user) {
  sync.record(prevLog, nextLog, user?.uid);
}

/** Push any dates still waiting to be saved. */
export function flushDailyLog(uid) {
  return sync.flush(uid);
}

/** Bring a just-loaded server log into this browser's copy, keeping unsaved edits. */
export function takeServerDailyLog(remote) {
  const unsaved = sync.pendingDates();
  writeDailyLog(refreshLocalFromRemote(readDailyLog(), remote, unsaved), unsaved);
}

/** Dates edited in this browser that no successful write has carried yet. */
export function pendingDailyLogDates() {
  return sync.pendingDates();
}

if (typeof window !== 'undefined') {
  // Coming back online is the moment a queued save can finally land.
  window.addEventListener('online', () => { sync.retryNow(); });
}
