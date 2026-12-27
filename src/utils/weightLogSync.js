// Saving weigh-ins: only the dates you changed, merged over the latest server
// copy, with a persisted retry queue. Same engine as the meal log — see
// dailyLogSyncCore.js for why a whole-copy save loses other devices' entries.

import { loadWeightLogForMerge, saveField } from './firestoreSync';
import { createDailyLogSync } from './dailyLogSyncCore.js';
import { WEIGHT_KEY, WEIGHT_PENDING_KEY, weightsToMap, mapToWeights } from './weightLogCore.js';

const sync = createDailyLogSync({
  logKey: WEIGHT_KEY,
  pendingKey: WEIGHT_PENDING_KEY,
  decode: weightsToMap,
  encode: mapToWeights,
  toServer: mapToWeights,
  storage: typeof localStorage !== 'undefined' ? localStorage : { getItem: () => null, setItem() {}, removeItem() {} },
  load: async (uid) => weightsToMap(await loadWeightLogForMerge(uid)),
  save: (uid, log) => saveField(uid, 'weightLog', log),
  // The engine's one "something changed" event, under the name weight views use.
  notify: (name) => {
    if (name === 'daily-log-synced') window.dispatchEvent(new Event('weight-logged'));
  },
  onError: (err) => console.error('Weight log save failed — will retry:', err),
});

/** Record an edit: only dates that differ between the two arrays are saved. */
export function recordWeightLogEdit(prevRows, nextRows, user) {
  sync.record(weightsToMap(prevRows), weightsToMap(nextRows), user.uid);
}

/** Push any weigh-ins still waiting to be saved. */
export function flushWeightLog(uid) {
  return sync.flush(uid);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { sync.retryNow(); });
}
