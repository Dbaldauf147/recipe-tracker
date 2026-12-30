// Saving the meal log: per-date pull-merge-push with a persisted retry queue.
// (The engine; dailyLogSync.js wires it to localStorage and Firestore.)
//
// Two ways meals used to vanish on the website:
//
//  1. Every save wrote the caller's WHOLE copy of the log over the server.
//     Several views hold their own copy (Track Meals, the Week Plan grid, the
//     Week Plan page's supplements, Special Meals) and none of them hears about
//     a meal logged on the phone after it loaded — so the next save from any
//     of them put the old week back, erasing those meals.
//  2. A save that failed (offline, a dropped request) was only logged to the
//     console. The next page load treats the server as authoritative and drops
//     local entries older than 30s, so the meal was deleted on reload.
//
// Now an edit records only the dates it changed, in localStorage as well as
// the log itself, and the flush re-reads the server, lays just those dates
// over it, and writes the result. A date leaves the queue only once a write
// containing it succeeded; until then it is retried and wins over the server
// on load. This is the same contract as the mobile app's dailyLogStore flush.

import { changedDates, overlayDates, refreshLocalFromRemote } from './dailyLogMerge.js';
import { DAILY_LOG_KEY } from './dailyLogLocal.js';

export { DAILY_LOG_KEY };
export const PENDING_KEY = 'sunday-daily-log-pending';

/** The server copy leaves out the per-ingredient nutrition breakdown (size). */
export function slimForServer(log) {
  const slim = {};
  for (const k of Object.keys(log || {}).sort()) {
    const day = log[k];
    if (!day) continue;
    slim[k] = {
      ...day,
      entries: (day.entries || []).map(e => {
        if (!e || typeof e !== 'object') return e;
        const { nutritionPerIngredient, ...rest } = e; // eslint-disable-line no-unused-vars
        return rest;
      }),
    };
  }
  return slim;
}

/**
 * @param {object} deps
 * @param {{getItem(k:string):string|null, setItem(k:string,v:string):void, removeItem(k:string):void}} deps.storage
 * @param {(uid:string) => Promise<object>} deps.load  server log; must THROW when unreadable
 * @param {(uid:string, log:object) => Promise<void>} deps.save
 * @param {(name:string) => void} [deps.notify]
 * @param {(fn:() => void, ms:number) => any} [deps.setTimer]
 * @param {(t:any) => void} [deps.clearTimer]
 * @param {(err:any) => void} [deps.onError]
 * @param {string} [deps.logKey]      where the log lives in storage
 * @param {string} [deps.pendingKey]  where its queue of unsaved dates lives
 * @param {(stored:any) => object} [deps.decode]  stored form → { date: value }
 * @param {(log:object) => any} [deps.encode]     and back
 * @param {{read:() => object, write:(log:object, keepDates:string[]) => void}} [deps.local]  used in place of storage/logKey for the log
 * @param {(log:object) => any} [deps.toServer]   the form `save` is given
 */
export function createDailyLogSync({ storage, load, save, notify = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {}, logKey = DAILY_LOG_KEY, pendingKey = PENDING_KEY, decode = v => v, encode = v => v, toServer = slimForServer, local: localCopy = null }) {
  function readJson(key, fallback) {
    try {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function readLocalLog() {
    if (localCopy) return localCopy.read();
    const v = decode(readJson(logKey, {}));
    return v && typeof v === 'object' ? v : {};
  }
  function writeLocalLog(log, unsaved) {
    if (localCopy) { localCopy.write(log, unsaved); return; }
    try { storage.setItem(logKey, JSON.stringify(encode(log))); } catch { /* quota: best-effort */ }
  }
  function pendingDates() {
    const v = readJson(pendingKey, []);
    return Array.isArray(v) ? v.filter(d => typeof d === 'string') : [];
  }
  function writePending(dates) {
    try {
      if (dates.length) storage.setItem(pendingKey, JSON.stringify([...new Set(dates)].sort()));
      else storage.removeItem(pendingKey);
    } catch { /* ignore */ }
  }

  // Bumped on every edit of a date, so a flush only clears the dates nobody
  // touched again while its write was in flight.
  const editVersion = new Map();
  let versionCounter = 0;
  let flushing = null;
  let again = false;
  let retryTimer = null;
  let retryDelay = 0;
  let lastUid = null;

  /**
   * Record an edit: `prevLog` is the copy the caller edited, `nextLog` the
   * result. Only the dates that differ are written — to this browser's copy
   * now, and to the server by the flush. Without `prevLog` every date in
   * `nextLog` counts as edited (the old whole-copy behaviour), so pass it.
   * Returns the dates recorded.
   */
  function record(prevLog, nextLog, uid) {
    const dates = prevLog ? changedDates(prevLog, nextLog) : Object.keys(nextLog || {});
    if (dates.length === 0) return dates;
    const unsaved = [...pendingDates(), ...dates];
    writeLocalLog(overlayDates(readLocalLog(), nextLog, dates), unsaved);
    writePending(unsaved);
    for (const d of dates) editVersion.set(d, ++versionCounter);
    // Deferred: callers run this inside a React state updater, where setting
    // another component's state is not allowed.
    setTimer(() => { notify('firestore-sync'); notify('daily-log-synced'); }, 0);
    if (uid) flush(uid);
    return dates;
  }

  function scheduleRetry(uid) {
    if (retryTimer) return;
    retryDelay = retryDelay ? Math.min(retryDelay * 2, 5 * 60_000) : 5_000;
    retryTimer = setTimer(() => { retryTimer = null; flush(uid); }, retryDelay);
  }

  /** Push every pending date. No-op on an empty queue; concurrent calls share one run. */
  function flush(uid) {
    if (!uid) return Promise.resolve();
    lastUid = uid;
    if (flushing) { again = true; return flushing; }
    if (retryTimer) { clearTimer(retryTimer); retryTimer = null; }

    // Not just a shortcut: with nothing to await, the run below would finish —
    // clearing `flushing` — before the assignment that sets it, and every later
    // flush would wait on a run that was already over.
    if (pendingDates().length === 0) return Promise.resolve();

    flushing = (async () => {
      try {
        do {
          again = false;
          const dates = pendingDates();
          if (dates.length === 0) break;
          const started = new Map(dates.map(d => [d, editVersion.get(d) || 0]));

          const remote = await load(uid);
          const merged = overlayDates(remote, readLocalLog(), dates);
          let serverNow = merged;
          try {
            await save(uid, toServer(merged));
          } catch (err) {
            if (err?.code !== 'data-guard-blocked') throw err;
            // The guard refused to empty a non-empty log and has told the
            // user. Retrying only repeats the refusal: drop these dates and
            // show what the server kept.
            serverNow = remote;
          }

          const still = pendingDates().filter(d => !started.has(d) || (editVersion.get(d) || 0) !== started.get(d));
          writePending(still);

          // Bring in what other devices saved, keeping anything still unsaved here.
          const local = readLocalLog();
          const refreshed = refreshLocalFromRemote(local, serverNow, still);
          if (changedDates(local, refreshed).length) {
            writeLocalLog(refreshed, still);
            notify('firestore-sync');
          }
          notify('daily-log-synced');
          retryDelay = 0;
        } while (again || pendingDates().length);
      } catch (err) {
        onError(err);
        notify('daily-log-save-failed');
        scheduleRetry(uid);
      } finally {
        flushing = null;
      }
    })();
    return flushing;
  }

  return {
    record,
    flush,
    pendingDates,
    /** Retry now (e.g. back online) for whoever saved last. */
    retryNow: () => (lastUid ? flush(lastUid) : Promise.resolve()),
  };
}
