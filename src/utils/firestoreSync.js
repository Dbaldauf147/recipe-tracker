import { doc, getDoc, getDocFromServer, setDoc, addDoc, deleteDoc, updateDoc, deleteField, FieldPath, collection, query, where, getDocs, arrayUnion, arrayRemove, increment, onSnapshot, writeBatch, runTransaction } from 'firebase/firestore';
import { WEIGHT_KEY, WEIGHT_PENDING_KEY, overlayPendingWeights } from './weightLogCore.js';
import { db, auth } from '../firebase';
import { writeWorkoutsMirror } from './workoutsMirror';
import { activeUsersIn } from '../../lib/adminGrowth.js';
import { ARCHIVE_COLLECTION, isMonthKey, parseArchiveDoc, flattenArchive, mergeArchiveUnder, omitArchivedDays } from './dailyLogArchive.js';
import { parseQuantity } from './parseQuantity.js';
import { mealsMissingFrom, applyMissingMeals, describeMissingMeals } from './dailyLogMerge.js';
import { IS_NEW_USER_PREVIEW } from './newUserPreview.js';
import { cleanSubScores, sanitizeSubItemLists } from './ratingSubItems.js';

// ── Data-safety layer (mirrors the mobile app) ──────────────────────────────
// Every full-document overwrite of a big "blob" doc (dailyLog, recipes) goes
// through safeOverwriteDoc, which (1) refuses to erase a non-empty doc with an
// empty write and (2) snapshots the current good state to
// users/{uid}/dataSnapshots before any write that would shrink it.
const SNAPSHOT_KEEP = 20;

function countDailyLogEntries(log) {
  if (!log || typeof log !== 'object') return 0;
  let n = 0;
  for (const d of Object.keys(log)) n += Array.isArray(log[d]?.entries) ? log[d].entries.length : 0;
  return n;
}

// Exported for habitLogYears.js, which owns its own guarded writes but should
// land its snapshots in the same place as everything else. (The dependency only
// goes that way — nothing here imports habitLogYears, so there's no cycle.)
export async function writeDataSnapshot(uid, type, data, count) {
  return writeSnapshot(uid, type, data, count);
}

async function writeSnapshot(uid, type, data, count) {
  try {
    const col = collection(db, 'users', uid, 'dataSnapshots');
    await addDoc(col, { type, count, savedAt: new Date().toISOString(), data });
    const snap = await getDocs(query(col, where('type', '==', type)));
    const docs = snap.docs.sort((a, b) => (b.data().savedAt || '').localeCompare(a.data().savedAt || ''));
    for (let i = SNAPSHOT_KEEP; i < docs.length; i++) await deleteDoc(docs[i].ref);
  } catch (err) {
    console.warn('[dataSnapshot] failed', type, err);
  }
}

// Fire-and-forget owner alert when a guard blocks a destructive write.
export function alertGuardBlock(field, prevCount) {
  try {
    fetch('/api/alert-data-guard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field, prevCount, platform: 'web', uid: auth.currentUser?.uid || '' }),
    }).catch(() => {});
  } catch { /* ignore */ }
}

async function safeOverwriteDoc({ uid, type, ref, field, value, count, extract, allowEmpty = false }) {
  const newCount = count(value);
  let prevVal = null;
  let prevCount = 0;
  try {
    const prev = await getDoc(ref);
    if (prev.exists()) { prevVal = extract(prev.data()); prevCount = count(prevVal); }
  } catch { /* unreadable → fall through to normal write */ }

  if (prevCount > 0 && newCount === 0 && !allowEmpty) {
    const msg = `[${type}] blocked overwrite: would erase ${prevCount} items with an empty write`;
    console.error(msg);
    alertGuardBlock(type, prevCount);
    const err = new Error(msg);
    err.code = 'data-guard-blocked';
    err.field = type;
    err.prevCount = prevCount;
    throw err;
  }
  // Snapshot before ANY shrink, an allowed emptying included — a permitted
  // delete is still worth being able to undo.
  if (prevVal != null && prevCount > 0 && newCount < prevCount) {
    await writeSnapshot(uid, type, prevVal, prevCount);
  }
  await setDoc(ref, { [field]: value }, { merge: false });
}

/**
 * Weekly-plan ids whose local add/remove the server hasn't echoed back yet.
 *
 * hydrateLocalStorage runs on EVERY user-doc snapshot and overwrites the
 * `sunday-weekly-plan` key, and App.jsx re-reads it on the `firestore-sync`
 * event. A snapshot generated before a save landed but delivered after it
 * therefore put a just-removed meal straight back. The window is wide because
 * `weeklyPlan` is a GUARDED_FIELD: every save does a getDoc round-trip, plus a
 * shrink snapshot (a removal always shrinks), before its setDoc.
 *
 * Same guard as the mobile app's pendingPlanOps: force the local intent over
 * the remote array until the remote agrees, then stop forcing. In-memory only
 * — it covers a few seconds of round-trip, and an op surviving a reload could
 * hide a meal added on another device.
 */
const pendingWeeklyPlanOps = new Map();

/** Record what a weekly-plan write changed, so snapshots can't undo it. */
export function noteWeeklyPlanChange(prevPlan, nextPlan) {
  const before = new Set(Array.isArray(prevPlan) ? prevPlan : []);
  const after = new Set(Array.isArray(nextPlan) ? nextPlan : []);
  for (const id of after) if (!before.has(id)) pendingWeeklyPlanOps.set(id, 'add');
  for (const id of before) if (!after.has(id)) pendingWeeklyPlanOps.set(id, 'remove');
}

/** Drop the guard so a deliberate reset (sign-out) isn't fought by it. */
export function resetWeeklyPlanOps() {
  pendingWeeklyPlanOps.clear();
}

function reconcileWeeklyPlan(remoteVal) {
  if (pendingWeeklyPlanOps.size === 0) return remoteVal;
  const remote = Array.isArray(remoteVal) ? remoteVal : [];
  const remoteSet = new Set(remote);
  // An op retires the moment the remote agrees with it — that snapshot IS the
  // confirmation, and holding past it would override a later change made
  // elsewhere.
  for (const [id, op] of [...pendingWeeklyPlanOps]) {
    if (remoteSet.has(id) === (op === 'add')) pendingWeeklyPlanOps.delete(id);
  }
  if (pendingWeeklyPlanOps.size === 0) return remoteVal;
  const next = remote.filter(id => pendingWeeklyPlanOps.get(id) !== 'remove');
  for (const [id, op] of pendingWeeklyPlanOps) {
    if (op === 'add' && !next.includes(id)) next.push(id);
  }
  return next;
}

// Important user-doc array/object fields that get the snapshot-on-shrink guard.
const GUARDED_FIELDS = new Set([
  'weightLog', 'weeklyPlan', 'weeklyServings', 'planHistory', 'habits',
  // Habit tracking: habitLog is the irreplaceable daily ✓/✕ history and
  // habitAutomations are user-authored rules — both snapshot on shrink.
  'habitLog', 'habitAutomations',
  'groceryCategories', 'groceryItemSections', 'shopLinks', 'restaurants',
  'eatingOutVotes', 'eatingOutOrder', 'customGridWidgets', 'keyIngredients',
  'ingredientsDb', 'catLayout', 'hiddenCategories', 'friends',
  'weekMealPlan', 'weekWorkoutPlan',
  // One row per week, appended forever and impossible to re-derive once the
  // week has passed (see recipeStageHistory.js).
  'recipeStageHistory', 'habitStatusHistory',
]);
// Fields where going from many → 0 in one write is always a bug (block it).
// (weeklyPlan is intentionally NOT here — "clear week" legitimately empties it.)
// habitLog: there's no "clear all marks" feature, so many → 0 is always a bug.
const NEVER_EMPTY_FIELDS = new Set(['weightLog', 'habits', 'ingredientsDb', 'habitLog']);

function itemCount(v) {
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === 'object') return Object.keys(v).length;
  return v == null ? 0 : 1;
}

// Guarded setter for a single user-doc field: snapshots before any shrink and
// blocks emptying the never-empty fields. Non-container or unguarded fields
// write straight through.
async function guardUserField(uid, field, value) {
  const ref = doc(db, 'users', uid);
  const isContainer = Array.isArray(value) || (value && typeof value === 'object');
  if (!GUARDED_FIELDS.has(field) || !isContainer) {
    await setDoc(ref, { [field]: value }, { merge: true });
    return;
  }
  const newCount = itemCount(value);
  let prev;
  let prevCount = 0;
  try { const s = await getDoc(ref); if (s.exists()) { prev = s.data()[field]; prevCount = itemCount(prev); } } catch { /* unreadable */ }
  if (prevCount > 0 && newCount === 0 && NEVER_EMPTY_FIELDS.has(field)) {
    const msg = `[${field}] blocked overwrite: would erase ${prevCount} items with an empty write`;
    console.error(msg);
    alertGuardBlock(field, prevCount);
    // Typed so a retry queue knows repeating this write is pointless.
    throw Object.assign(new Error(msg), { code: 'data-guard-blocked', field, prevCount });
  }
  if (prev != null && prevCount > 0 && newCount < prevCount) await writeSnapshot(uid, field, prev, prevCount);
  await setDoc(ref, { [field]: value }, { merge: true });
}

/**
 * Save a single field to the user's Firestore document.
 * Merges so other fields are not overwritten.
 */
/**
 * Save daily log to a separate Firestore document to avoid 1MB user doc limit.
 */
/**
 * Entry count of the last dailyLog this TAB loaded or successfully saved.
 *
 * The web has no per-date merge to prove that an empty write is deliberate the
 * way the mobile flush can, so it proves it differently: if this tab watched
 * the log hold N>0 entries and it is now 0, the user emptied it while looking
 * at it. Deleting your last meal is legitimate, and refusing it left the page
 * showing the entry gone while the server still had it.
 *
 * A tab that never saw a non-empty log — a failed or still-pending load — can
 * never satisfy this, so the case the guard exists for stays blocked.
 */
let seenDailyLogCount = null;

/** Record a dailyLog we know to be real (loaded from, or written to, the server). */
export function noteDailyLogCount(log) {
  const n = countDailyLogEntries(log);
  if (n > 0) seenDailyLogCount = n;
}

// ── Monthly archive (see dailyLogArchive.js) ────────────────────────────────
// Days older than 60 days live in users/{uid}/dailyLogArchive/{YYYY-MM}, filed
// there by the daily backup cron. Archive months only change once a day, so
// one read serves every load in a ten-minute window.
const ARCHIVE_TTL_MS = 10 * 60 * 1000;
let archiveCache = null; // { uid, at, promise → flat day map }
// Last archive that actually loaded, for synchronous readers (the storage banner).
let lastArchive = null;

/** Every archived day, flat. Rejects if the archive can't be read. */
export function loadDailyLogArchive(uid, { fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && archiveCache && archiveCache.uid === uid && now - archiveCache.at < ARCHIVE_TTL_MS) {
    return archiveCache.promise;
  }
  const promise = getDocs(collection(db, 'users', uid, ARCHIVE_COLLECTION)).then(snaps => {
    const byMonth = {};
    snaps.forEach(d => { if (isMonthKey(d.id)) byMonth[d.id] = parseArchiveDoc(d.data()); });
    const flat = flattenArchive(byMonth);
    lastArchive = flat;
    return flat;
  });
  archiveCache = { uid, at: now, promise };
  promise.catch(() => { if (archiveCache?.promise === promise) archiveCache = null; });
  return promise;
}

/** Live log with the archive underneath — what every chart and list shows. */
export async function withDailyLogArchive(uid, live) {
  try { return mergeArchiveUnder(await loadDailyLogArchive(uid), live); }
  catch { return live; }
}

export async function saveDailyLogToFirestore(uid, log) {
  try {
    const ref = doc(db, 'users', uid, 'data', 'dailyLog');
    // Callers hand over the full history (live ∪ archive). Leave out every day
    // the archive already holds unchanged, or each save would drag the whole
    // history back into the live doc. No archive readable → write it all, as
    // before; the next sweep files it again.
    let archive = null;
    try { archive = await loadDailyLogArchive(uid); } catch { /* write everything */ }
    const value = omitArchivedDays(log, archive);
    await safeOverwriteDoc({
      uid, type: 'dailyLog', ref, field: 'log', value,
      count: countDailyLogEntries,
      extract: (data) => data?.log || {},
      // Empty because every meal is archived is not the empty-stale-copy case
      // the guard exists for.
      allowEmpty: countDailyLogEntries(value) === 0
        && (countDailyLogEntries(log) > 0 || seenDailyLogCount > 0),
    });
    noteDailyLogCount(log);
  } catch (err) {
    console.error('saveDailyLogToFirestore:', err);
    throw err;
  }
}

/**
 * The server's weigh-ins, for merging an edit into. Straight from the server
 * and THROWS when it can't be reached: merging into a stale cached copy would
 * drop whatever another device logged since.
 */
export async function loadWeightLogForMerge(uid) {
  const snap = await getDocFromServer(doc(db, 'users', uid));
  return (snap.exists() && snap.data().weightLog) || [];
}

/**
 * The server's dailyLog (archive merged underneath), for a pull-merge-push.
 * Unlike loadDailyLogFromFirestore this THROWS when it can't read: the caller
 * lays its edited dates over the result and writes it back, so an empty map
 * standing in for "couldn't load" would erase every other day.
 */
export async function loadDailyLogForMerge(uid) {
  const ref = doc(db, 'users', uid, 'data', 'dailyLog');
  const [snap, archive] = await Promise.all([getDoc(ref), loadDailyLogArchive(uid)]);
  let live = {};
  if (snap.exists()) {
    live = snap.data().log || {};
  } else {
    // Legacy accounts kept the log on the user doc; carry it into the merge.
    const userSnap = await getDoc(doc(db, 'users', uid));
    if (userSnap.exists() && userSnap.data().dailyLog) live = userSnap.data().dailyLog;
  }
  const log = mergeArchiveUnder(archive, live);
  noteDailyLogCount(log);
  return log;
}

/**
 * Load daily log from the separate Firestore document.
 */
export async function loadDailyLogFromFirestore(uid) {
  if (!uid) return {};
  try {
    const ref = doc(db, 'users', uid, 'data', 'dailyLog');
    const [snap, archive] = await Promise.all([getDoc(ref), loadDailyLogArchive(uid)]);
    if (snap.exists()) {
      // Older days are in the monthly archive. An unreadable archive fails the
      // whole load (→ {} below, which callers already treat as "couldn't
      // load") instead of returning a log that looks like history vanished.
      const log = mergeArchiveUnder(archive, snap.data().log || {});
      // This tab has now SEEN the real log, which is what lets a later
      // delete-everything write be recognised as deliberate.
      noteDailyLogCount(log);
      return log;
    }
    // Fallback: check main user doc for legacy data
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDoc(userRef);
    if (userSnap.exists() && userSnap.data().dailyLog) {
      const legacyLog = userSnap.data().dailyLog;
      // Migrate: save to new location and remove from user doc
      await setDoc(ref, { log: legacyLog });
      await setDoc(userRef, { dailyLog: null }, { merge: true });
      return legacyLog;
    }
    return {};
  } catch (err) {
    console.error('loadDailyLogFromFirestore:', err);
    return {};
  }
}

// ── Daily-log recovery (merge restore) ───────────────────────────────────────
// The plain "Restore from file" overwrites the whole dailyLog. That's wrong
// when you've logged new meals SINCE a partial loss — those would be wiped.
// These helpers merge a recovery point into the live log, adding ONLY the
// days that are currently missing or empty. A day that already has entries is
// never touched, so anything logged after the loss is preserved.

function dayEntryCount(day) {
  return Array.isArray(day?.entries) ? day.entries.length : 0;
}

/** List dailyLog recovery points (daily server backups + app snapshots), newest first. */
export async function listDailyLogRecoveryPoints(uid) {
  const out = [];
  try {
    const snaps = await getDocs(query(collection(db, 'users', uid, 'backups'), where('type', '==', 'dailyLog')));
    snaps.forEach(d => {
      const x = d.data();
      out.push({ id: d.id, source: 'backup', count: x.count || 0, savedAt: x.savedAt || x.date || '', date: x.date || (x.savedAt || '').slice(0, 10) });
    });
  } catch { /* none */ }
  try {
    const snaps = await getDocs(query(collection(db, 'users', uid, 'dataSnapshots'), where('type', '==', 'dailyLog')));
    snaps.forEach(d => {
      const x = d.data();
      out.push({ id: d.id, source: 'snapshot', count: x.count || 0, savedAt: x.savedAt || '', date: (x.savedAt || '').slice(0, 10) });
    });
  } catch { /* none */ }
  return out.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}

async function readRecoveryLog(uid, point) {
  const ref = doc(db, 'users', uid, point.source === 'snapshot' ? 'dataSnapshots' : 'backups', point.id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('Recovery point not found');
  const data = snap.data().data;
  if (!data || typeof data !== 'object') throw new Error('Recovery point has no daily-log data');
  return data;
}

// Normalize whatever JSON shape a backup file/source has into a flat
// { 'YYYY-MM-DD': { entries: [...] } } log map.
export function normalizeDailyLog(raw) {
  let log = raw;
  if (raw && typeof raw === 'object') {
    if (raw.data?.dailyLog) log = raw.data.dailyLog;
    else if (raw.dailyLog) log = raw.dailyLog;
    else if (raw.log) log = raw.log;
    else if (raw.data && Object.keys(raw.data).some(k => /^\d{4}-\d{2}-\d{2}$/.test(k))) log = raw.data;
  }
  if (!log || typeof log !== 'object') return {};
  const out = {};
  for (const k of Object.keys(log)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(k)) out[k] = log[k];
  }
  return out;
}

/**
 * Non-destructive preview of merging a backup log map into the live log:
 * which meals the backup has that the live log is missing — whole days that
 * are gone AND meals missing from days that still have others (a stale-copy
 * save replaced whole days, so losses are usually partial). Nothing is written.
 */
export async function previewDailyLogMergeMap(uid, backupLog) {
  // The merge-safe loader throws when it can't read, rather than returning {}
  // — a preview against an empty "current" log would offer to restore
  // everything, and the apply would then write the backup over newer meals.
  const currentLog = await loadDailyLogForMerge(uid);
  const missing = mealsMissingFrom(currentLog, backupLog);
  return {
    addedDates: missing.dates,
    addedEntries: missing.entryCount,
    details: describeMissingMeals(missing),
    currentDays: Object.keys(currentLog).filter(d => dayEntryCount(currentLog[d]) > 0).length,
    backupDays: Object.keys(backupLog || {}).filter(d => dayEntryCount(backupLog[d]) > 0).length,
  };
}

/**
 * Merge a backup log map into the live daily log: puts back meals the backup
 * has and the live log doesn't. Never removes or changes a meal that's there
 * now, so anything logged after the loss survives. Returns how much was added.
 */
export async function mergeRestoreDailyLogMap(uid, backupLog) {
  const currentLog = await loadDailyLogForMerge(uid);
  const missing = mealsMissingFrom(currentLog, backupLog);
  const merged = applyMissingMeals(currentLog, backupLog, missing);
  if (missing.entryCount > 0) await saveDailyLogToFirestore(uid, merged);
  return { addedDays: missing.dates.length, addedEntries: missing.entryCount, totalDays: Object.keys(merged).length };
}

/** Preview a merge from a stored Firestore recovery point (backup/snapshot). */
export async function previewDailyLogMerge(uid, point) {
  const backupLog = await readRecoveryLog(uid, point);
  return previewDailyLogMergeMap(uid, backupLog);
}

/** Merge a stored Firestore recovery point into the live log. */
export async function mergeRestoreDailyLog(uid, point) {
  const backupLog = await readRecoveryLog(uid, point);
  return mergeRestoreDailyLogMap(uid, backupLog);
}

export async function saveField(uid, field, value) {
  if (!uid) return; // the /new-user preview's account: local only
  // Large fields go to separate subcollection docs to avoid the 1 MB user
  // doc limit. New ones added here as we hit the cap.
  if (field === 'recipes') {
    return saveRecipesToFirestore(uid, value);
  }
  if (field === 'workoutLog') {
    // v2: route to per-workout subcollection. Diff-aware: only upserts
    // workouts whose payload changed, only deletes ones that disappeared.
    return saveWorkoutLogToFirestore(uid, value);
  }
  return guardUserField(uid, field, value);
}

// Per-cell auto-tracking status ("why a habit was / wasn't auto-recorded"),
// written by the run-habit-automations cron to users/{uid}/data/habitAutoStatus.
// Shape: { [periodKey]: { [habitId]: { reason, source, trigger, day, at } } }.
export async function loadHabitAutoStatus(uid) {
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'data', 'habitAutoStatus'));
    return snap.exists() ? (snap.data().status || {}) : {};
  } catch {
    return {};
  }
}

/**
 * Append Meal History entries for finished weeks, atomically.
 *
 * `buildEntries(history, doneWeeks)` gets the LIVE planHistory and the list of
 * weeks already auto-processed (`planHistoryAutoWeeks`) and returns the
 * entries to add. Run in a transaction so two tabs or devices can't both add
 * the same week, and so a stale local copy of planHistory can never be
 * written back over the real one — this only ever appends.
 *
 * Returns the new planHistory, or null when nothing was added.
 */
export async function appendAutoWeekHistory(uid, buildEntries) {
  const ref = doc(db, 'users', uid);
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return null;
    const data = snap.data() || {};
    const history = Array.isArray(data.planHistory) ? data.planHistory : [];
    const doneWeeks = Array.isArray(data.planHistoryAutoWeeks) ? data.planHistoryAutoWeeks : [];
    const add = buildEntries(history, doneWeeks) || [];
    if (add.length === 0) return null;
    const next = [...history, ...add];
    tx.update(ref, {
      planHistory: next,
      planHistoryAutoWeeks: [...doneWeeks, ...add.map(e => e.weekStart)],
    });
    return next;
  });
}

// Shopping-list auto-save (utils/shoppingListAutoSave.js): read the live
// planHistory + shoppingListSince and write both back in one transaction, so a
// stale local copy can never overwrite history saved from another device.
// `build(history, since)` → { history: next | null, since }.
export async function runShoppingListAutoSave(uid, build) {
  const ref = doc(db, 'users', uid);
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return null;
    const data = snap.data() || {};
    const history = Array.isArray(data.planHistory) ? data.planHistory : [];
    const since = data.shoppingListSince && typeof data.shoppingListSince === 'object' ? data.shoppingListSince : {};
    const out = build(history, since);
    if (!out) return null;
    const update = {};
    if (out.history) update.planHistory = out.history;
    if (JSON.stringify(out.since) !== JSON.stringify(since)) update.shoppingListSince = out.since;
    if (Object.keys(update).length) tx.update(ref, update);
    return out.history || null;
  });
}

// Read a single top-level field off the user doc. Returns undefined when the
// doc or field is missing. Used for small synced prefs (e.g. weekly goals).
export async function loadField(uid, field) {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    return snap.exists() ? snap.data()?.[field] : undefined;
  } catch {
    return undefined;
  }
}

/** Several user-doc fields in one read. Unlike loadField it throws when the read
 *  fails, for callers that mustn't mistake that for "nothing saved". */
export async function loadFields(uid, fields) {
  const snap = await getDoc(doc(db, 'users', uid));
  const data = snap.exists() ? snap.data() : {};
  return Object.fromEntries(fields.map(f => [f, data[f]]));
}

// ── Workout v2: per-day subcollection ───────────────────────────────────
// Storage: users/{uid}/workouts/{id} → one doc per workout. Mirrors the
// mobile app's schema in PrepDay/src/services/firestoreSync.ts so the same
// per-user collection is the source of truth on both clients.
//
// Schema flag at users/{uid}/data/workoutSchema.version === 'v2' marks the
// per-day migration as done; until then, loadWorkoutLogFromFirestore reads
// from legacy v1 (users/{uid}/data/workoutLog.workouts[]) or v0
// (users/{uid}.workoutLog[]) and fans out into the subcollection.

/** Generate a stable workout id. crypto.randomUUID where available;
 *  entropy-from-Math.random fallback otherwise. */
export function newWorkoutId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {}
  return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 6)}`;
}

async function getWorkoutSchemaVersion(uid) {
  try {
    const ref = doc(db, 'users', uid, 'data', 'workoutSchema');
    const snap = await getDoc(ref);
    return snap.exists() ? (snap.data().version || null) : null;
  } catch {
    return null;
  }
}

async function setWorkoutSchemaVersion(uid, version) {
  const ref = doc(db, 'users', uid, 'data', 'workoutSchema');
  await setDoc(ref, { version, migratedAt: new Date().toISOString() }, { merge: true });
}

/** Upsert one workout doc. workout.id required (call newWorkoutId() when
 *  minting). Re-saving with the same id replaces that workout in place. */
export async function saveWorkoutDay(uid, workout) {
  if (!workout?.id) throw new Error('saveWorkoutDay: workout.id required');
  const ref = doc(db, 'users', uid, 'workouts', workout.id);
  await setDoc(ref, workout, { merge: false });
}

export async function deleteWorkoutDay(uid, id) {
  if (!id) return;
  const ref = doc(db, 'users', uid, 'workouts', id);
  await deleteDoc(ref);
}

/** Batched per-workout writer. Firestore writeBatch caps at 500 ops; chunk
 *  at 450 for headroom. */
export async function batchSaveWorkoutDays(uid, workouts) {
  if (!Array.isArray(workouts) || workouts.length === 0) return;
  for (let i = 0; i < workouts.length; i += 450) {
    const chunk = workouts.slice(i, i + 450);
    const batch = writeBatch(db);
    for (const w of chunk) {
      if (!w?.id) continue;
      const ref = doc(db, 'users', uid, 'workouts', w.id);
      batch.set(ref, w);
    }
    await batch.commit();
  }
}

async function batchDeleteWorkoutDays(uid, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  for (let i = 0; i < ids.length; i += 450) {
    const chunk = ids.slice(i, i + 450);
    const batch = writeBatch(db);
    for (const id of chunk) {
      if (!id) continue;
      const ref = doc(db, 'users', uid, 'workouts', id);
      batch.delete(ref);
    }
    await batch.commit();
  }
}

async function loadAllWorkoutsFromSubcollection(uid) {
  const colRef = collection(db, 'users', uid, 'workouts');
  const snap = await getDocs(colRef);
  const out = [];
  snap.forEach(d => out.push(d.data()));
  return out.sort((a, b) =>
    (b.date || '').localeCompare(a.date || '') ||
    (a.savedAt || '').localeCompare(b.savedAt || '')
  );
}

/** Compare prev vs next workout arrays (by id) and apply only the deltas
 *  to Firestore. Skips workouts whose JSON payload is unchanged — typical
 *  saves touch one row in one entry, so this collapses to ~1 write. */
async function syncWorkoutsDiffToFirestore(uid, prev, next) {
  const prevById = new Map((prev || []).filter(w => w?.id).map(w => [w.id, w]));
  const nextById = new Map((next || []).filter(w => w?.id).map(w => [w.id, w]));
  const upserts = [];
  for (const [id, w] of nextById) {
    const before = prevById.get(id);
    if (!before) { upserts.push(w); continue; }
    if (JSON.stringify(before) !== JSON.stringify(w)) upserts.push(w);
  }
  const deletes = [];
  for (const id of prevById.keys()) {
    if (!nextById.has(id)) deletes.push(id);
  }
  if (upserts.length > 0) await batchSaveWorkoutDays(uid, upserts);
  if (deletes.length > 0) await batchDeleteWorkoutDays(uid, deletes);
}

/** In-memory snapshot of the last workouts array we synced to Firestore
 *  for each uid. Lets saveWorkoutLogToFirestore compute a diff without the
 *  caller threading prev through every commit site. */
const _lastSyncedWorkouts = new Map();

/**
 * Tell the diff cache what the remote actually holds right now.
 *
 * The cache used to be written only by our own saves and by the initial
 * load, while the live subscription that feeds every page lives in
 * workoutsSync.js and never touched it. Any remote change we didn't make —
 * an edit from the phone, or one of our own writes losing a race — left the
 * cache claiming a value the server no longer had. From then on
 * saveWorkoutLogToFirestore diffed against that phantom, found "no change",
 * and skipped the write: the edit vanished on the next snapshot and RE-DOING
 * it did nothing, because the retry matched the phantom too.
 *
 * The subscription sees the real remote state, so it is the right thing to
 * seed this from. Worst case it seeds a stale snapshot, which only ever
 * causes a redundant re-write — the safe direction to fail in.
 */
export function noteWorkoutsSynced(uid, workouts) {
  if (uid && Array.isArray(workouts)) _lastSyncedWorkouts.set(uid, workouts);
}

/** v2 single-doc-shaped writer kept for back-compat with callers that pass
 *  the full array. Computes the diff against the last in-memory snapshot
 *  and writes only the deltas to the per-workout subcollection. */
export async function saveWorkoutLogToFirestore(uid, workouts) {
  if (!Array.isArray(workouts) || workouts.length === 0) {
    // Safety: refuse to nuke a healthy remote with an empty payload —
    // same data-loss kill path the legacy writer guarded against on
    // 2026-05-04 (stray hydrate-with-[] from a transient empty load).
    try {
      const colRef = collection(db, 'users', uid, 'workouts');
      const snap = await getDocs(colRef);
      if (snap.size > 0) {
        console.warn(
          `[saveWorkoutLogToFirestore] About to write ${Array.isArray(workouts) ? workouts.length : 'non-array'} workouts; remote subcollection has ${snap.size}. Refusing to overwrite. uid=${uid}`,
        );
        return;
      }
    } catch (err) {
      console.error('[saveWorkoutLogToFirestore] safety pre-read failed:', err);
      return;
    }
    _lastSyncedWorkouts.set(uid, []);
    return;
  }
  // Mint ids for any rows that don't have one yet (legacy data being
  // saved for the first time via the new code path).
  const withIds = workouts.map(w => (w?.id ? w : { ...w, id: newWorkoutId() }));
  const prev = _lastSyncedWorkouts.get(uid) || [];
  await syncWorkoutsDiffToFirestore(uid, prev, withIds);
  _lastSyncedWorkouts.set(uid, withIds);
}

/** Load the workout log. v2-aware: checks the schema flag and either reads
 *  the per-workout subcollection directly or runs the one-time migration
 *  first.
 *
 *  Migration sources (priority order):
 *    1. users/{uid}/data/workoutLog (legacy v1 — single doc)
 *    2. users/{uid}.workoutLog       (legacy v0 — field on main user doc)
 *
 *  Legacy workouts get UUIDs minted before the fan-out to subcollection
 *  docs. Idempotent: re-running the migration finds the schema flag and
 *  just reads from the subcollection.
 *
 *  Returns the workouts array, or null on hard error. */
export async function loadWorkoutLogFromFirestore(uid) {
  try {
    const schemaVersion = await getWorkoutSchemaVersion(uid);
    if (schemaVersion === 'v2') {
      const next = await loadAllWorkoutsFromSubcollection(uid);
      _lastSyncedWorkouts.set(uid, next);
      return next.length > 0 ? next : null;
    }

    let legacy = [];
    try {
      const legacyDocRef = doc(db, 'users', uid, 'data', 'workoutLog');
      const snap = await getDoc(legacyDocRef);
      if (snap.exists() && Array.isArray(snap.data().workouts)) {
        legacy = snap.data().workouts;
      }
    } catch {}
    if (legacy.length === 0) {
      try {
        const userRef = doc(db, 'users', uid);
        const snap = await getDoc(userRef);
        if (snap.exists() && Array.isArray(snap.data().workoutLog)) {
          legacy = snap.data().workoutLog;
        }
      } catch {}
    }

    const withIds = legacy.map(w => (w?.id ? w : { ...w, id: newWorkoutId() }));
    if (withIds.length > 0) {
      await batchSaveWorkoutDays(uid, withIds);
    }
    await setWorkoutSchemaVersion(uid, 'v2');
    // Drop the legacy data so the storage-banner stops counting it. Best
    // effort: a partial cleanup still leaves the subcollection as truth.
    try {
      await setDoc(doc(db, 'users', uid, 'data', 'workoutLog'), { workouts: [] }, { merge: false });
    } catch (err) {
      console.warn('[loadWorkoutLogFromFirestore] could not clear legacy v1 doc:', err);
    }
    try {
      await updateDoc(doc(db, 'users', uid), { workoutLog: null });
    } catch (err) {
      // Field may not exist on doc — ignore.
    }
    const fresh = await loadAllWorkoutsFromSubcollection(uid);
    _lastSyncedWorkouts.set(uid, fresh);
    return fresh.length > 0 ? fresh : null;
  } catch (err) {
    console.error('loadWorkoutLogFromFirestore:', err);
    return null;
  }
}

// ── Workout draft (in-progress, unsaved) — synced web → mobile ──────────

/** Save the current in-progress workout so other devices can see it live. */
export async function saveWorkoutDraft(uid, draft) {
  const ref = doc(db, 'users', uid, 'data', 'workoutDraft');
  await setDoc(ref, {
    ...draft,
    updatedAt: new Date().toISOString(),
  }, { merge: false });
}

/** Clear the draft (called when the workout is saved or the user resets). */
export async function clearWorkoutDraft(uid) {
  const ref = doc(db, 'users', uid, 'data', 'workoutDraft');
  try {
    await setDoc(ref, { cleared: true, updatedAt: new Date().toISOString() }, { merge: false });
  } catch {
    // Non-critical if it fails.
  }
}

/** One-shot read of the current draft. */
export async function loadWorkoutDraft(uid) {
  try {
    const ref = doc(db, 'users', uid, 'data', 'workoutDraft');
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data();
    if (data?.cleared) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * The phone's unfinished workout, or null when there isn't one. Unlike
 * loadWorkoutDraft this throws when the read fails, so the "Load from phone"
 * button can say so instead of claiming there was nothing to load.
 */
export async function loadPhoneWorkoutDraft(uid) {
  const snap = await getDoc(doc(db, 'users', uid, 'data', 'phoneWorkoutDraft'));
  const data = snap.exists() ? snap.data() : null;
  return data && !data.cleared ? data : null;
}

/**
 * Tell the phone its session was saved here, so it drops its own copy instead
 * of auto-saving the same workout again an hour later. Skipped when the phone
 * has moved on since the load: those edits are not in what was saved.
 */
export async function markPhoneDraftSavedOnWeb(uid, { date, lastEditAt }) {
  const current = await loadPhoneWorkoutDraft(uid);
  if (!current || current.date !== date || current.lastEditAt !== lastEditAt) return;
  await setDoc(doc(db, 'users', uid, 'data', 'phoneWorkoutDraft'), {
    cleared: true,
    savedOnWeb: { date, lastEditAt },
    updatedAt: new Date().toISOString(),
  }, { merge: false });
}

/** Subscribe to the draft for real-time updates from other devices. */
export function subscribeToWorkoutDraft(uid, onChange) {
  const ref = doc(db, 'users', uid, 'data', 'workoutDraft');
  return onSnapshot(ref, snap => {
    if (!snap.exists()) { onChange(null); return; }
    const data = snap.data();
    if (data?.cleared) { onChange(null); return; }
    onChange(data || null);
  });
}

/**
 * Save recipes to a separate Firestore document to avoid 1MB user doc limit.
 */
export async function saveRecipesToFirestore(uid, recipes) {
  const ref = doc(db, 'users', uid, 'data', 'recipes');
  await safeOverwriteDoc({
    uid, type: 'recipes', ref, field: 'recipes', value: Array.isArray(recipes) ? recipes : [],
    count: (v) => (Array.isArray(v) ? v.length : 0),
    extract: (data) => data?.recipes || [],
  });
}

/**
 * Save a timestamped backup of recipes to Firestore.
 * Keeps one backup per day (overwrites same-day backups).
 */
export async function backupRecipes(uid, recipes) {
  if (!recipes || recipes.length === 0) return;
  const today = new Date().toISOString().slice(0, 10);
  const ref = doc(db, 'users', uid, 'backups', `recipes-${today}`);
  await setDoc(ref, {
    recipes,
    date: today,
    count: recipes.length,
    timestamp: new Date().toISOString(),
  }, { merge: false });
}

// Prefixes that identify app-owned data in localStorage. Any key starting
// with one of these is automatically captured by backups — no list to
// maintain. New features that follow the naming convention are protected
// for free. Update this array (rather than per-feature lists elsewhere)
// only if you adopt a new prefix.
export const APP_STORAGE_PREFIXES = ['sunday-', 'recipe-tracker-', 'prep-day-'];

// Internal localStorage keys that don't represent user-owned data and
// shouldn't be in backups (mostly sync markers / one-shot migration flags).
const BACKUP_EXCLUDE = new Set([
  'sunday-current-uid',
  'sunday-post-onboarding',
  'sunday-pending-shared-recipe',
  'sunday-recipe-source-seen',
  'sunday-weight-cleanup-v2',
  'sunday-weight-cleanup-v3',
  'sunday-weight-setup-done',
  'migration-key-ingredients-v1',
  'migration-size-variants-v2',
]);

// Local-only computed CACHES. These are rebuilt on demand and are NEVER
// written to any Firestore doc, so they must not (a) count against the
// per-document storage estimate that drives the storage banner, nor (b) bloat
// backups. `sunday-nutrition-cache` in particular can reach hundreds of KB and
// was falsely tripping the "main profile at 76%" warning even though it never
// leaves the browser. Exact keys + prefixes (exercise-demo caches are keyed by
// exercise name, e.g. `sunday-exercise-demo-v1:seated cable row`).
const LOCAL_ONLY_CACHE_KEYS = new Set([
  'sunday-nutrition-cache',
  'sunday-nutrition-cache-version',
  // The Habits page's offline mirror (habitOfflineStore). Re-fetched on any
  // successful load, and the habit log alone can run to hundreds of KB — the
  // UNSYNCED half lives in `sunday-habit-offline-queue`, which is NOT listed
  // here because it's the only copy of that work.
  'sunday-habit-offline-cache',
]);
const LOCAL_ONLY_CACHE_PREFIXES = ['sunday-exercise-demo-v1:'];
function isLocalOnlyCache(key) {
  return LOCAL_ONLY_CACHE_KEYS.has(key)
    || LOCAL_ONLY_CACHE_PREFIXES.some(p => key.startsWith(p));
}

function snapshotAllAppLocalStorage() {
  const data = {};
  if (typeof localStorage === 'undefined') return data;
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    if (BACKUP_EXCLUDE.has(key)) continue;
    if (key.startsWith('sunday-backup-full-')) continue; // throttle markers
    if (!APP_STORAGE_PREFIXES.some(p => key.startsWith(p))) continue;
    if (isLocalOnlyCache(key)) continue; // derived caches rebuild on demand
    const raw = localStorage.getItem(key);
    if (raw == null) continue;
    try {
      data[key] = JSON.parse(raw);
    } catch {
      data[key] = raw;
    }
  }
  return data;
}

// Maps a localStorage key to the Firestore doc it ends up in. Anything not
// listed lives inline on the main user doc and is bound by its 1 MB limit.
const KEY_TO_DOC = {
  'recipe-tracker-recipes': 'recipes',
  'sunday-daily-log': 'dailyLog',
  'sunday-workout-draft': 'workoutDraft',
  // 'sunday-workout-log' intentionally excluded: workouts are stored as
  // one Firestore doc per workout (users/{uid}/workouts/{id}), so the
  // localStorage array doesn't correspond to any single Firestore doc and
  // counting it against the 1 MB per-doc cap would mislead the banner.
};

/**
 * Estimate how many bytes each Firestore doc would weigh based on what we have
 * in localStorage. Used to drive the storage warning banner.
 * Returns { docs: { user, recipes, dailyLog, workoutDraft }, total }.
 * Sizes are upper bounds — actual Firestore serialization may be smaller, but
 * the figures are accurate enough for a soft per-doc cap warning.
 */
export function computeStorageBreakdown() {
  const docs = { user: 0, recipes: 0, dailyLog: 0, workoutDraft: 0 };
  if (typeof localStorage === 'undefined') return { docs, total: 0 };
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    if (BACKUP_EXCLUDE.has(key)) continue;
    if (key.startsWith('sunday-backup-full-')) continue;
    if (!APP_STORAGE_PREFIXES.some(p => key.startsWith(p))) continue;
    // workoutLog lives in a subcollection now — skip rather than fold its
    // size into the main user doc (would falsely trip the per-doc warning).
    if (key === 'sunday-workout-log') continue;
    // Local-only recompute caches never reach any Firestore doc — counting
    // them here falsely inflates the per-document usage warning.
    if (isLocalOnlyCache(key)) continue;
    let raw = localStorage.getItem(key) || '';
    const docName = KEY_TO_DOC[key] || 'user';
    // The browser keeps the whole meal history, but archived days don't live
    // in the dailyLog doc any more — count only what a save would send there.
    if (docName === 'dailyLog' && lastArchive && Object.keys(lastArchive).length > 0) {
      try { raw = JSON.stringify(omitArchivedDays(JSON.parse(raw), lastArchive)); } catch { /* count it all */ }
    }
    docs[docName] += raw.length;
  }
  const total = Object.values(docs).reduce((a, b) => a + b, 0);
  return { docs, total };
}

/**
 * Persist the latest storage estimate on the user doc so other sessions /
 * devices see consistent data and we don't recompute on every render.
 */
export async function saveStorageEstimate(uid) {
  if (!uid) return null;
  const breakdown = computeStorageBreakdown();
  try {
    await updateDoc(doc(db, 'users', uid), {
      storageEstimate: { ...breakdown, asOf: new Date().toISOString() },
    });
  } catch (err) {
    console.warn('saveStorageEstimate failed:', err);
  }
  return breakdown;
}

// Pack { key: value } pairs into chunks whose serialized JSON stays under the
// Firestore 1 MB per-doc limit. Target 700 KB per chunk to leave headroom for
// metadata fields, base64 escaping, and Firestore wire overhead.
function packIntoChunks(snapshot, targetBytes = 700 * 1024) {
  const chunks = [];
  let current = {};
  let currentSize = 2; // for "{}"
  for (const key of Object.keys(snapshot)) {
    const piece = JSON.stringify({ [key]: snapshot[key] });
    const pieceSize = piece.length;
    if (currentSize + pieceSize > targetBytes && Object.keys(current).length > 0) {
      chunks.push(current);
      current = {};
      currentSize = 2;
    }
    current[key] = snapshot[key];
    currentSize += pieceSize;
  }
  if (Object.keys(current).length > 0) chunks.push(current);
  return chunks;
}

/**
 * Save a daily snapshot of *all* app-owned data — every localStorage key
 * matching APP_STORAGE_PREFIXES.
 *
 * Layout (v3): manifest at `users/{uid}/backups/full-YYYY-MM-DD` with
 *   { date, timestamp, keyCount, chunkCount, chunkIds, version: 3 }
 * and N chunk docs at `users/{uid}/backups/full-YYYY-MM-DD-c{N}` each holding
 *   { data: { key: value, ... }, parentId, chunkIndex }
 * This sidesteps Firestore's 1 MB per-doc limit which silently killed v2 once
 * users accumulated enough recipes/history.
 *
 * Backward compatible: v2 manifests (single inline `data` field) still read.
 */
export async function backupAllUserData(uid) {
  if (!uid) return;
  const today = new Date().toISOString().slice(0, 10);
  const snapshot = snapshotAllAppLocalStorage();
  const manifestRef = doc(db, 'users', uid, 'backups', `full-${today}`);
  try {
    // Clean up any chunks from an earlier same-day backup so we don't leak
    // orphans when the new snapshot needs fewer chunks than the previous one.
    try {
      const existing = await getDoc(manifestRef);
      if (existing.exists()) {
        const ids = existing.data().chunkIds;
        if (Array.isArray(ids)) {
          await Promise.all(ids.map(id =>
            deleteDoc(doc(db, 'users', uid, 'backups', id)).catch(() => {})
          ));
        }
      }
    } catch { /* best-effort cleanup */ }

    const chunks = packIntoChunks(snapshot);
    const chunkIds = chunks.map((_, i) => `full-${today}-c${i}`);

    await Promise.all(chunks.map((chunk, i) =>
      setDoc(doc(db, 'users', uid, 'backups', chunkIds[i]), {
        data: chunk,
        parentId: `full-${today}`,
        chunkIndex: i,
      }, { merge: false })
    ));

    await setDoc(manifestRef, {
      date: today,
      timestamp: new Date().toISOString(),
      keyCount: Object.keys(snapshot).length,
      chunkCount: chunks.length,
      chunkIds,
      version: 3,
    }, { merge: false });

    // Refresh the per-user storage estimate so the warning banner reflects
    // current data size. Best-effort — failure here shouldn't fail the backup.
    saveStorageEstimate(uid).catch(() => {});
  } catch (err) {
    // Don't break the app if the backup write fails — user-facing operations
    // shouldn't error because of a background safety mechanism.
    console.error('backupAllUserData write failed:', err);
  }
}

/**
 * List every full-snapshot backup we have for this user, with key counts so
 * the user can pick which one to restore from. Returns newest-first.
 *
 * Two kinds of backups can live here:
 *   - full-YYYY-MM-DD  → client-side snapshot of localStorage (key/value map)
 *   - full-server-YYYY-MM-DD → Cloud Function snapshot of users/{uid} doc
 */
export async function listFullBackups(uid) {
  const colRef = collection(db, 'users', uid, 'backups');
  const snap = await getDocs(colRef);
  const out = [];
  snap.forEach(d => {
    const id = d.id;
    if (!id.startsWith('full-')) return; // skip 'recipes-*' and others
    if (/^full-.*-c\d+$/.test(id)) return; // skip v3 chunk docs
    const data = d.data();
    // v3 manifests don't carry inline data — counts unknown without chunk fetch
    if (data.version === 3) {
      out.push({
        id,
        date: data.date || id.replace(/^full-/, ''),
        source: 'client',
        chunkCount: data.chunkCount || 0,
        keyCount: data.keyCount || 0,
      });
      return;
    }
    const inner = data.data || data;
    const planHistory = inner['sunday-plan-history'] || inner.planHistory;
    const weightLog = inner['sunday-weight-log'] || inner.weightLog;
    out.push({
      id,
      date: data.date || id.replace(/^full-(server-)?/, ''),
      source: data.source || (id.startsWith('full-server-') ? 'scheduled-fn' : 'client'),
      planHistoryCount: Array.isArray(planHistory) ? planHistory.length : 0,
      weightLogCount: Array.isArray(weightLog) ? weightLog.length : 0,
    });
  });
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Restore a single field from a full-snapshot backup. Writes back to both
 * Firestore (main user doc) and localStorage so the UI picks it up on next
 * render. Returns the restored array.
 */
/**
 * Pull one stored value out of a full snapshot, trying each of `keys` in turn.
 *
 * Handles all three backup layouts — v3 (a manifest plus chunk docs), v2
 * (everything inline under `data`), and the legacy server-side doc — so
 * callers that only want to READ a snapshot don't each reimplement the walk.
 * Returns null when the backup doesn't hold any of the keys.
 */
export async function readBackupValue(uid, backupId, keys) {
  const snap = await getDoc(doc(db, 'users', uid, 'backups', backupId));
  if (!snap.exists()) throw new Error('Backup not found');
  const data = snap.data();

  // v3 manifest: scan chunk docs.
  if (data.version === 3 && Array.isArray(data.chunkIds)) {
    for (const chunkId of data.chunkIds) {
      const chunkSnap = await getDoc(doc(db, 'users', uid, 'backups', chunkId));
      if (!chunkSnap.exists()) continue;
      const inner = chunkSnap.data().data || {};
      for (const k of keys) {
        if (inner[k] != null) return inner[k];
      }
    }
    return null;
  }

  // v2 inline backup or legacy server-side doc.
  const inner = data.data || data;
  for (const k of keys) {
    if (inner[k] != null) return inner[k];
  }
  return null;
}

export async function restoreFieldFromBackup(uid, backupId, field) {
  // Map our field name → both possible storage keys.
  const FIELD_KEYS = {
    planHistory: ['sunday-plan-history', 'planHistory'],
    weightLog: ['sunday-weight-log', 'weightLog'],
    weeklyPlan: ['sunday-weekly-plan', 'weeklyPlan'],
    weeklyServings: ['sunday-weekly-servings', 'weeklyServings'],
    weekMealPlan: ['sunday-week-meal-plan', 'weekMealPlan'],
    weekWorkoutPlan: ['sunday-week-workout-plan', 'weekWorkoutPlan'],
    workoutLog: ['sunday-workout-log', 'workoutLog'],
    groceryStaples: ['sunday-grocery-staples', 'groceryStaples'],
    pantrySpices: ['sunday-pantry-spices', 'pantrySpices'],
    pantrySauces: ['sunday-pantry-sauces', 'pantrySauces'],
    pantrySnacks: ['sunday-pantry-snacks', 'pantrySnacks'],
    pantryFruit: ['sunday-pantry-fruit', 'pantryFruit'],
    recipeStageHistory: ['sunday-recipe-stage-history', 'recipeStageHistory'],
  };
  const keys = FIELD_KEYS[field] || [field];
  const value = await readBackupValue(uid, backupId, keys);

  if (value == null) throw new Error(`Backup has no ${field}`);
  // Persist back. saveField writes to Firestore main doc; localStorage
  // makes the change immediately visible to the current page.
  await saveField(uid, field, value);
  const localKey = keys.find(k => k.startsWith('sunday-')) || `sunday-${field}`;
  localStorage.setItem(localKey, JSON.stringify(value));
  return Array.isArray(value) ? value.length : 1;
}

/**
 * List available recipe backups (returns array of { date, count, timestamp }).
 */
export async function listRecipeBackups(uid) {
  const colRef = collection(db, 'users', uid, 'backups');
  const snap = await getDocs(colRef);
  const backups = [];
  snap.forEach(d => {
    const data = d.data();
    if (d.id.startsWith('recipes-')) {
      backups.push({ id: d.id, date: data.date, count: data.count, timestamp: data.timestamp });
    }
  });
  return backups.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Restore recipes from a specific backup.
 */
export async function restoreRecipeBackup(uid, backupId) {
  const ref = doc(db, 'users', uid, 'backups', backupId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('Backup not found');
  return snap.data().recipes || [];
}

/**
 * The Eating Out list, in users/{uid}/data/eatingOut rather than as a field on
 * the user document — 150KB that every spot edit rewrote whole, on a doc
 * friends can read in full. Reads fall back to the legacy `restaurants` field;
 * writes go to the subdoc and clear the field.
 */
export async function loadRestaurants(uid) {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'data', 'eatingOut'));
    if (snap.exists()) {
      const rows = snap.data().restaurants;
      if (Array.isArray(rows) && rows.length > 0) return rows;
    }
  } catch { /* not readable / not migrated → fall through */ }
  try {
    const legacy = await loadUserData(uid);
    return Array.isArray(legacy?.restaurants) ? legacy.restaurants : null;
  } catch {
    return null;
  }
}

/** Live Eating Out list for one owner (mine or a friend's who shared). */
export function subscribeRestaurants(uid, onChange) {
  if (!uid) return () => {};
  return onSnapshot(
    doc(db, 'users', uid, 'data', 'eatingOut'),
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      const rows = snap.exists() ? snap.data().restaurants : null;
      onChange(Array.isArray(rows) ? rows : []);
    },
    (err) => console.error('subscribeRestaurants:', err),
  );
}

/**
 * Live visits logged from Wealth Architect: `{ [externalId]: visit }`.
 * Owner-only (the rules' catch-all), so only ever call it with your own uid —
 * what you spent at a spot isn't part of the list you share. See
 * src/utils/spotVisits.js.
 */
export function subscribeSpotVisits(uid, onChange) {
  if (!uid) return () => {};
  return onSnapshot(
    doc(db, 'users', uid, 'data', 'eatingOutVisits'),
    (snap) => onChange((snap.exists() && snap.data()?.visits) || {}),
    (err) => console.error('subscribeSpotVisits:', err),
  );
}

/**
 * Write one spot into an eating-out list — your own, or a friend's list that
 * they've shared with you.
 *
 * A TRANSACTION that re-reads the array and touches only the named spot, never
 * a wholesale save. The whole list is one array field, so pushing a client's
 * full copy would erase everything the other person changed since it loaded.
 * With 400+ spots and two people editing, that's the difference between losing
 * one simultaneous edit of the same spot and losing the entire list.
 *
 * Deliberately skips safeOverwriteDoc's snapshot: that writes the owner's
 * dataSnapshots, which a friend can't write. The transaction is the protection.
 *
 * ⚠️ MIRRORS PrepDay/src/services/firestoreSync.ts `saveSpotForOwner`.
 */
export async function saveSpotForOwner(ownerUid, spot, actor, opts) {
  if (!ownerUid || !spot?.id) return;
  const ref = doc(db, 'users', ownerUid, 'data', 'eatingOut');
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const rows = (snap.exists() && Array.isArray(snap.data()?.restaurants))
      ? snap.data().restaurants
      : [];
    let next;
    if (opts?.remove) {
      next = rows.filter(r => r?.id !== spot.id);
    } else {
      // Attribution only when someone else's hand is on it — the owner editing
      // their own spot isn't "edited by".
      const stamped = (actor?.uid && actor.uid !== ownerUid)
        ? { ...spot, editedBy: actor.uid, editedByName: actor.name || '', editedAt: new Date().toISOString() }
        : spot;
      const i = rows.findIndex(r => r?.id === spot.id);
      next = i >= 0 ? rows.map((r, n) => (n === i ? stamped : r)) : [...rows, stamped];
    }
    tx.set(ref, { restaurants: next }, { merge: true });
  });
}

export async function saveRestaurants(uid, rows) {
  if (!uid) return;
  const value = Array.isArray(rows) ? rows : [];
  await safeOverwriteDoc({
    uid, type: 'restaurants', ref: doc(db, 'users', uid, 'data', 'eatingOut'),
    field: 'restaurants', value,
    count: (v) => (Array.isArray(v) ? v.length : 0),
    extract: (data) => data?.restaurants || [],
  });
  try {
    const userSnap = await getDoc(doc(db, 'users', uid));
    if (userSnap.exists() && userSnap.data().restaurants !== undefined) {
      await updateDoc(doc(db, 'users', uid), { restaurants: deleteField() });
    }
  } catch { /* non-critical: the subdoc write already landed */ }
}

/**
 * Small shared defaults published by the admin account (currently the recipe
 * grid's default layout), in users/{uid}/data/appDefaults. They used to be
 * fields on the admin's user document, which is why every signed-in client had
 * to be allowed to read that whole document.
 */
export async function loadAppDefaults(uid) {
  if (!uid) return null;
  try {
    if (IS_NEW_USER_PREVIEW) {
      // Not signed in, so the rules refuse the doc; the API hands over the same fields.
      const res = await fetch('/api/new-user-defaults');
      return res.ok ? await res.json() : null;
    }
    const snap = await getDoc(doc(db, 'users', uid, 'data', 'appDefaults'));
    return snap.exists() ? snap.data() : null;
  } catch {
    return null; // not readable / not published yet — caller falls back
  }
}

export async function saveAppDefault(uid, key, value) {
  if (!uid || !key) return;
  try {
    await setDoc(doc(db, 'users', uid, 'data', 'appDefaults'), { [key]: value }, { merge: true });
  } catch (err) {
    console.error('saveAppDefault:', err);
  }
}

/**
 * The shared ingredient database, in users/{uid}/data/ingredients rather than
 * as a field on the user document. It's a single ~270KB array that every edit
 * rewrites whole, and on the admin's account it was the reason every signed-in
 * client had to be allowed to read that entire document.
 *
 * Reads fall back to the legacy `ingredientsDb` field so a client that runs
 * before the migration (or against an account that hasn't been copied) still
 * finds the data. Writes go to the subdoc only, and clear the legacy field in
 * the same breath so the user doc actually gets smaller.
 */
export async function loadIngredientsDb(uid) {
  if (!uid) return null;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'data', 'ingredients'));
    if (snap.exists()) {
      const rows = snap.data().ingredients;
      if (Array.isArray(rows) && rows.length > 0) return rows;
    }
  } catch (err) {
    console.error('loadIngredientsDb:', err);
  }
  try {
    const legacy = await loadUserData(uid);
    return Array.isArray(legacy?.ingredientsDb) ? legacy.ingredientsDb : null;
  } catch {
    return null;
  }
}

export async function saveIngredientsDb(uid, rows) {
  if (!uid) return;
  const value = Array.isArray(rows) ? rows : [];
  const ref = doc(db, 'users', uid, 'data', 'ingredients');
  // Same shrink guard the field had as a GUARDED_FIELD: an empty write over a
  // populated DB is blocked, a smaller one snapshots first.
  await safeOverwriteDoc({
    uid, type: 'ingredientsDb', ref, field: 'ingredients', value,
    count: (v) => (Array.isArray(v) ? v.length : 0),
    extract: (data) => data?.ingredients || [],
  });
  // Drop the old copy — otherwise the user doc keeps carrying 270KB of it.
  try {
    const userSnap = await getDoc(doc(db, 'users', uid));
    if (userSnap.exists() && userSnap.data().ingredientsDb !== undefined) {
      await updateDoc(doc(db, 'users', uid), { ingredientsDb: deleteField() });
    }
  } catch { /* non-critical: the subdoc write already succeeded */ }
}

/**
 * Load recipes from the separate subcollection doc, with fallback to main user doc.
 */
export async function loadRecipesFromFirestore(uid) {
  try {
    const ref = doc(db, 'users', uid, 'data', 'recipes');
    const snap = await getDoc(ref);
    if (snap.exists()) return snap.data().recipes || [];
    return null; // not migrated yet — caller should check main user doc
  } catch (err) {
    console.error('loadRecipesFromFirestore:', err);
    return null;
  }
}

/**
 * Load the entire user document from Firestore.
 * Recipes are loaded from subcollection if available, with migration from main doc.
 */
export async function loadUserData(uid, { strict = false } = {}) {
  if (!uid) return null; // as above: no account to read
  try {
    const ref = doc(db, 'users', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data();

    // Load recipes from subcollection (or migrate from main doc)
    const subRecipes = await loadRecipesFromFirestore(uid);
    if (subRecipes !== null) {
      data.recipes = subRecipes;
    } else if (data.recipes && data.recipes.length > 0) {
      // Migrate: move recipes to subcollection and remove from main doc
      try {
        await saveRecipesToFirestore(uid, data.recipes);
        await setDoc(ref, { recipes: [] }, { merge: true });
      } catch (migErr) {
        console.error('Recipe migration error:', migErr);
      }
    }

    // Load workoutLog from the v2 per-workout subcollection. The loader
    // handles legacy v1 (data/workoutLog) and legacy v0 (workoutLog field
    // on the user doc) migrations internally, gated on the workoutSchema
    // flag, so we don't need a fallback path here. data.workoutLog from
    // the snapshot above could be stale legacy data — overwrite either
    // way to keep callers reading the canonical subcollection result.
    const subWorkouts = await loadWorkoutLogFromFirestore(uid);
    data.workoutLog = subWorkouts || [];

    return data;
  } catch (err) {
    console.error('Firestore loadUserData:', err);
    // `strict` callers need "the read failed" told apart from "there is no
    // such user". The sign-in path is one: it reads a null as a first-ever
    // sign-in and pushes localStorage UP to Firestore, which on a failed read
    // would overwrite a real account with whatever this one device holds.
    if (strict) throw err;
    return null;
  }
}

/**
 * Migrate current localStorage data up to Firestore (first-time sign-in).
 */
export async function migrateToFirestore(uid) {
  const data = {};

  // Save recipes to subcollection instead of main doc
  try {
    const recipes = localStorage.getItem('recipe-tracker-recipes');
    if (recipes) {
      await saveRecipesToFirestore(uid, JSON.parse(recipes));
    }
  } catch {}

  try {
    const plan = localStorage.getItem('sunday-weekly-plan');
    if (plan) data.weeklyPlan = JSON.parse(plan);
  } catch {}

  try {
    const history = localStorage.getItem('sunday-plan-history');
    if (history) data.planHistory = JSON.parse(history);
  } catch {}

  try {
    const stageHistory = localStorage.getItem('sunday-recipe-stage-history');
    if (stageHistory) data.recipeStageHistory = JSON.parse(stageHistory);
  } catch {}

  try {
    const staples = localStorage.getItem('sunday-grocery-staples');
    if (staples) data.groceryStaples = JSON.parse(staples);
  } catch {}

  try {
    const spices = localStorage.getItem('sunday-pantry-spices');
    if (spices) data.pantrySpices = JSON.parse(spices);
  } catch {}

  try {
    const sauces = localStorage.getItem('sunday-pantry-sauces');
    if (sauces) data.pantrySauces = JSON.parse(sauces);
  } catch {}

  try {
    const snacks = localStorage.getItem('sunday-pantry-snacks');
    if (snacks) data.pantrySnacks = JSON.parse(snacks);
  } catch {}

  try {
    const fruit = localStorage.getItem('sunday-pantry-fruit');
    if (fruit) data.pantryFruit = JSON.parse(fruit);
  } catch {}

  try {
    const extras = localStorage.getItem('sunday-shop-extras');
    if (extras) data.shopExtras = JSON.parse(extras);
  } catch {}

  try {
    const storeLists = localStorage.getItem('sunday-store-lists');
    if (storeLists) data.storeLists = JSON.parse(storeLists);
  } catch {}

  try {
    const selection = localStorage.getItem('sunday-shopping-selection');
    if (selection) data.shoppingSelection = JSON.parse(selection);
  } catch {}

  try {
    const weeklyServings = localStorage.getItem('sunday-weekly-servings');
    if (weeklyServings) data.weeklyServings = JSON.parse(weeklyServings);
  } catch {}

  try {
    const weekMealPlan = localStorage.getItem('sunday-week-meal-plan');
    if (weekMealPlan) data.weekMealPlan = JSON.parse(weekMealPlan);
  } catch {}

  try {
    const weekWorkoutPlan = localStorage.getItem('sunday-week-workout-plan');
    if (weekWorkoutPlan) data.weekWorkoutPlan = JSON.parse(weekWorkoutPlan);
  } catch {}

  try {
    const keyIngs = localStorage.getItem('sunday-key-ingredients');
    if (keyIngs) data.keyIngredients = JSON.parse(keyIngs);
  } catch {}

  try {
    const nutritionGoals = localStorage.getItem('sunday-nutrition-goals');
    if (nutritionGoals) data.nutritionGoals = JSON.parse(nutritionGoals);
  } catch {}

  try {
    const mealGoals = localStorage.getItem('sunday-meal-goals');
    if (mealGoals) data.mealGoals = JSON.parse(mealGoals);
  } catch {}

  try {
    const mealChartColors = localStorage.getItem('sunday-meal-chart-colors');
    if (mealChartColors) data.mealChartColors = JSON.parse(mealChartColors);
  } catch {}

  try {
    const stageColors = localStorage.getItem('sunday-recipe-stage-colors');
    if (stageColors) data.recipeStageColors = JSON.parse(stageColors);
  } catch {}

  try {
    const statusChartPrefs = localStorage.getItem('sunday-habit-status-chart-prefs');
    if (statusChartPrefs) data.habitStatusChartPrefs = JSON.parse(statusChartPrefs);
  } catch {}

  try {
    const bodyStats = localStorage.getItem('sunday-body-stats');
    if (bodyStats) data.bodyStats = JSON.parse(bodyStats);
  } catch {}

  try {
    const dailyLog = localStorage.getItem('sunday-daily-log');
    if (dailyLog) data.dailyLog = JSON.parse(dailyLog);
  } catch {}

  try {
    const weightLog = localStorage.getItem('sunday-weight-log');
    if (weightLog) data.weightLog = JSON.parse(weightLog);
  } catch {}

  try {
    const workoutLog = localStorage.getItem('sunday-workout-log');
    if (workoutLog) data.workoutLog = JSON.parse(workoutLog);
  } catch {}

  try {
    const exerciseLibrary = localStorage.getItem('sunday-exercise-library');
    if (exerciseLibrary) data.exerciseLibrary = JSON.parse(exerciseLibrary);
  } catch {}

  try {
    const gyms = localStorage.getItem('sunday-workout-gyms');
    if (gyms) data.gyms = JSON.parse(gyms);
  } catch {}

  try {
    const wu = localStorage.getItem('sunday-workout-weight-unit');
    if (wu === 'lb' || wu === 'kg') data.workoutWeightUnit = wu;
  } catch {}

  try {
    const reminderSettings = localStorage.getItem('sunday-reminder-settings');
    if (reminderSettings) data.reminderSettings = JSON.parse(reminderSettings);
  } catch {}

  try {
    const shoppingChecked = localStorage.getItem('sunday-shopping-checked');
    if (shoppingChecked) data.shoppingChecked = JSON.parse(shoppingChecked);
    const staplesChecked = localStorage.getItem('sunday-staples-checked');
    if (staplesChecked) data.staplesChecked = JSON.parse(staplesChecked);
  } catch {}

  try {
    const catLayout = localStorage.getItem('sunday-cat-layout');
    if (catLayout) data.catLayout = JSON.parse(catLayout);
  } catch {}

  try {
    const customGridWidgets = localStorage.getItem(`sunday-custom-grid-widgets-${uid}`) || localStorage.getItem('sunday-custom-grid-widgets');
    if (customGridWidgets) data.customGridWidgets = JSON.parse(customGridWidgets);
  } catch {}

  // mealImages are stored in their own collection, not in the user doc

  if (Object.keys(data).length === 0) return;

  try {
    const ref = doc(db, 'users', uid);
    await setDoc(ref, data, { merge: true });
  } catch (err) {
    console.error('Firestore migrateToFirestore:', err);
  }
}

/**
 * Load Firestore data into localStorage so the app can read it normally.
 * Always writes every key (using empty defaults) so stale data is overwritten.
 */
/**
 * Merge two recipe arrays by ID. For each recipe, keep the version
 * with the newer updatedAt timestamp. Recipes that exist in only
 * one array are included as-is.
 */
// Collect the set of recipe ids that have been deleted (on this or any other
// device). Source of truth is the synced `deletedRecipeIds` list; we also fold in
// ids from the local id-list and the object graveyard for backward-compat with
// deletions made before deletedRecipeIds existed.
function collectTombstonedIds(userData) {
  const ids = new Set();
  try {
    const localIds = JSON.parse(localStorage.getItem('recipe-tracker-deleted-ids') || '[]');
    if (Array.isArray(localIds)) for (const id of localIds) if (id) ids.add(id);
  } catch { /* ignore */ }
  try {
    const localDel = JSON.parse(localStorage.getItem('recipe-tracker-deleted') || '[]');
    if (Array.isArray(localDel)) for (const d of localDel) if (d && d.id) ids.add(d.id);
  } catch { /* ignore */ }
  if (userData) {
    if (Array.isArray(userData.deletedRecipeIds)) for (const id of userData.deletedRecipeIds) if (id) ids.add(id);
    if (Array.isArray(userData.deletedRecipes)) for (const d of userData.deletedRecipes) if (d && d.id) ids.add(d.id);
  }
  return ids;
}

function mergeRecipeArrays(localRecipes, remoteRecipes, deletedIds = new Set()) {
  const localMap = new Map();
  for (const r of localRecipes) if (r.id) localMap.set(r.id, r);

  const remoteMap = new Map();
  for (const r of remoteRecipes) if (r.id) remoteMap.set(r.id, r);

  const merged = new Map();

  // Process all remote recipes
  for (const [id, remote] of remoteMap) {
    if (deletedIds.has(id)) continue; // deleted on some device — never resurrect
    const local = localMap.get(id);
    if (!local) {
      // Remote-only: only include if we haven't recently edited locally
      // (otherwise it's a recipe we just deleted)
      if (!window.__recipesLocalEdit) {
        merged.set(id, remote);
      }
    } else {
      // Exists on both — keep the newer one
      const localTime = local.updatedAt || local.createdAt || '';
      const remoteTime = remote.updatedAt || remote.createdAt || '';
      merged.set(id, localTime > remoteTime ? local : remote);
    }
  }

  // Add recipes that only exist locally (newly added on this device)
  for (const [id, local] of localMap) {
    if (deletedIds.has(id)) continue; // deleted — don't re-add from a stale local copy
    if (!merged.has(id)) {
      merged.set(id, local);
    }
  }

  // Deduplicate by title — if two recipes have the same title but different IDs,
  // keep the one with more data (ingredients/instructions) or newer updatedAt
  const byTitle = new Map();
  for (const r of merged.values()) {
    const key = (r.title || '').toLowerCase().trim();
    if (!key) continue;
    if (byTitle.has(key)) {
      const existing = byTitle.get(key);
      const existingScore = (existing.ingredients || []).length + (existing.instructions ? 1 : 0);
      const newScore = (r.ingredients || []).length + (r.instructions ? 1 : 0);
      if (newScore > existingScore || (newScore === existingScore && (r.updatedAt || '') > (existing.updatedAt || ''))) {
        merged.delete(existing.id);
        byTitle.set(key, r);
      } else {
        merged.delete(r.id);
      }
    } else {
      byTitle.set(key, r);
    }
  }

  // Final guard: never return a tombstoned recipe, whatever path added it.
  return Array.from(merged.values()).filter(r => !deletedIds.has(r.id));
}

export function hydrateLocalStorage(userData, uid) {
  if (!userData) return;

  // Union-hydrate the synced deletion tombstones BEFORE merging recipes, so this
  // device learns about deletes made elsewhere and never re-adds them. Union (not
  // overwrite) so a local tombstone that hasn't synced yet isn't dropped; if the
  // union grew, push it back so other devices converge too.
  try {
    const localIds = JSON.parse(localStorage.getItem('recipe-tracker-deleted-ids') || '[]');
    const remoteIds = Array.isArray(userData.deletedRecipeIds) ? userData.deletedRecipeIds : [];
    const union = Array.from(new Set([...(Array.isArray(localIds) ? localIds : []), ...remoteIds]));
    localStorage.setItem('recipe-tracker-deleted-ids', JSON.stringify(union));
    if (union.length !== remoteIds.length) {
      const user = auth.currentUser;
      if (user) saveField(user.uid, 'deletedRecipeIds', union).catch(() => {});
    }
  } catch { /* ignore */ }

  // Merge recipes by ID instead of overwriting, so edits on different
  // devices to different recipes don't clobber each other.
  if (!window.__recipesLocalEdit) {
    const remoteRecipes = userData.recipes || [];
    try {
      const tombstoned = collectTombstonedIds(userData);
      const localRecipes = JSON.parse(localStorage.getItem('recipe-tracker-recipes') || '[]');
      const merged = mergeRecipeArrays(localRecipes, remoteRecipes, tombstoned);
      localStorage.setItem('recipe-tracker-recipes', JSON.stringify(merged));

      // If merge result differs from remote, push merged version back
      if (merged.length !== remoteRecipes.length || merged.some((r, i) => r.id !== remoteRecipes[i]?.id || r.updatedAt !== remoteRecipes[i]?.updatedAt)) {
        const user = auth.currentUser;
        if (user) {
          saveRecipesToFirestore(user.uid, merged).catch(() => {});
        }
      }
    } catch {
      // The fallback writes the SAME key that just failed, so when the cause is
      // a full quota (rather than a bad merge) this throws again — and this one
      // is outside any try, so it escaped hydrateLocalStorage entirely and took
      // the whole sign-in handler with it. Guarded: losing the local recipe
      // cache is survivable, since Firestore still has every recipe.
      try {
        localStorage.setItem('recipe-tracker-recipes', JSON.stringify(remoteRecipes));
      } catch (err) {
        console.error('Could not cache recipes locally (quota?):', err);
      }
    }
  }
  // Don't let a remote-empty value wipe a populated local one. Same
  // defense as the workoutLog guard further down — if the remote is
  // empty/missing and we already have local data, keep local.
  function hydrateArrayWithDefense(localKey, remoteVal, label) {
    const remoteIsEmpty = remoteVal == null || (Array.isArray(remoteVal) && remoteVal.length === 0);
    if (remoteIsEmpty) {
      try {
        const existingRaw = localStorage.getItem(localKey);
        const existingArr = existingRaw ? JSON.parse(existingRaw) : null;
        if (Array.isArray(existingArr) && existingArr.length > 0) {
          console.warn(`[loadUserData] Remote ${label} empty; preserving ${existingArr.length} local entries.`);
          return; // skip overwrite
        }
      } catch { /* fall through */ }
    }
    localStorage.setItem(localKey, JSON.stringify(remoteVal || []));
  }
  function hydrateObjectWithDefense(localKey, remoteVal, label) {
    const remoteIsEmpty = remoteVal == null || (typeof remoteVal === 'object' && Object.keys(remoteVal).length === 0);
    if (remoteIsEmpty) {
      try {
        const existingRaw = localStorage.getItem(localKey);
        const existingObj = existingRaw ? JSON.parse(existingRaw) : null;
        if (existingObj && typeof existingObj === 'object' && Object.keys(existingObj).length > 0) {
          console.warn(`[loadUserData] Remote ${label} empty; preserving local.`);
          return;
        }
      } catch { /* fall through */ }
    }
    localStorage.setItem(localKey, JSON.stringify(remoteVal || {}));
  }

  hydrateArrayWithDefense('sunday-weekly-plan', reconcileWeeklyPlan(userData.weeklyPlan), 'weeklyPlan');
  hydrateArrayWithDefense('sunday-plan-history', userData.planHistory, 'planHistory');
  hydrateArrayWithDefense('sunday-recipe-stage-history', userData.recipeStageHistory, 'recipeStageHistory');
  hydrateArrayWithDefense('recipe-tracker-deleted', userData.deletedRecipes, 'deletedRecipes');
  hydrateArrayWithDefense('sunday-grocery-staples', userData.groceryStaples, 'groceryStaples');
  hydrateArrayWithDefense('sunday-pantry-spices', userData.pantrySpices, 'pantrySpices');
  hydrateArrayWithDefense('sunday-pantry-sauces', userData.pantrySauces, 'pantrySauces');
  hydrateArrayWithDefense('sunday-pantry-snacks', userData.pantrySnacks, 'pantrySnacks');
  hydrateArrayWithDefense('sunday-pantry-fruit', userData.pantryFruit, 'pantryFruit');
  localStorage.setItem('sunday-shop-extras', JSON.stringify(userData.shopExtras || []));
  localStorage.setItem('sunday-shop-links', JSON.stringify(userData.shopLinks || {}));
  localStorage.setItem('sunday-shopping-selection', JSON.stringify(userData.shoppingSelection || []));
  hydrateArrayWithDefense('sunday-shopping-lists', userData.shoppingLists, 'shoppingLists');
  hydrateArrayWithDefense('sunday-store-lists', userData.storeLists, 'storeLists');
  hydrateObjectWithDefense('sunday-weekly-servings', userData.weeklyServings, 'weeklyServings');
  hydrateObjectWithDefense('sunday-week-meal-plan', userData.weekMealPlan, 'weekMealPlan');
  hydrateObjectWithDefense('sunday-week-workout-plan', userData.weekWorkoutPlan, 'weekWorkoutPlan');

  if (userData.keyIngredients) {
    localStorage.setItem('sunday-key-ingredients', JSON.stringify(userData.keyIngredients));
  }

  if (userData.nutritionGoals) {
    localStorage.setItem('sunday-nutrition-goals', JSON.stringify(userData.nutritionGoals));
  }

  if (userData.mealGoals) {
    localStorage.setItem('sunday-meal-goals', JSON.stringify(userData.mealGoals));
  }

  if (userData.mealChartColors) {
    localStorage.setItem('sunday-meal-chart-colors', JSON.stringify(userData.mealChartColors));
  }

  if (userData.recipeStageColors) {
    localStorage.setItem('sunday-recipe-stage-colors', JSON.stringify(userData.recipeStageColors));
  }

  if (userData.habitStatusChartPrefs) {
    localStorage.setItem('sunday-habit-status-chart-prefs', JSON.stringify(userData.habitStatusChartPrefs));
  }

  if (userData.bodyStats) {
    localStorage.setItem('sunday-body-stats', JSON.stringify(userData.bodyStats));
  }

  // Whoop: per-day rollup (calories/strain/recovery/sleep) written by the
  // server's /api/whoop/data fetch, plus the calorie-budget opt-in flag.
  //
  // MERGE, don't replace. This field is only a trailing 120-day slice of the
  // full map in users/{uid}/data/whoopDaily — overwriting the cache with it
  // would throw away every backfilled night the Progress charts had cached.
  if (userData.whoopDaily) {
    try {
      const cached = JSON.parse(localStorage.getItem('sunday-whoop-daily') || '{}') || {};
      localStorage.setItem('sunday-whoop-daily', JSON.stringify({ ...cached, ...userData.whoopDaily }));
    } catch {
      localStorage.setItem('sunday-whoop-daily', JSON.stringify(userData.whoopDaily));
    }
  }
  if (userData.whoopAddCaloriesToBudget !== undefined) {
    localStorage.setItem('sunday-whoop-budget', JSON.stringify(!!userData.whoopAddCaloriesToBudget));
  }

  // Daily log is now in a separate subcollection doc — do NOT hydrate from main user doc.
  // Load from subcollection instead (handled by loadDailyLogFromFirestore).

  if (userData.userGoals) {
    localStorage.setItem('sunday-user-goals', JSON.stringify(userData.userGoals));
  }

  if (userData.userDiet) {
    localStorage.setItem('sunday-user-diet', JSON.stringify(userData.userDiet));
  }

  if (userData.userLocation) {
    localStorage.setItem('sunday-user-location', userData.userLocation);
  }

  if (userData.weightLog !== undefined) {
    // Weigh-ins this browser hasn't managed to save yet win over the server's.
    let remoteWeights = userData.weightLog;
    try {
      const pending = JSON.parse(localStorage.getItem(WEIGHT_PENDING_KEY) || '[]');
      const local = JSON.parse(localStorage.getItem(WEIGHT_KEY) || '[]');
      remoteWeights = overlayPendingWeights(remoteWeights, local, pending);
    } catch { /* unreadable queue: take the server's */ }
    hydrateArrayWithDefense(WEIGHT_KEY, remoteWeights, 'weightLog');
  }

  if (userData.workoutLog) {
    // Don't let a remote-empty wipe a populated local log. If localStorage
    // already has workouts and the remote is empty, keep local — same
    // defense as the mobile workoutStore.hydrate guard.
    let nextLog = userData.workoutLog;
    if (Array.isArray(nextLog) && nextLog.length === 0) {
      try {
        const existingRaw = localStorage.getItem('sunday-workout-log');
        const existingArr = existingRaw ? JSON.parse(existingRaw) : null;
        if (Array.isArray(existingArr) && existingArr.length > 0) {
          console.warn(
            `[loadUserData] Remote workoutLog empty; preserving ${existingArr.length} local workouts.`,
          );
          nextLog = null;
        }
      } catch { /* fall through */ }
    }
    if (nextLog) {
      // Degrade to a recent window rather than throwing: a log past the quota
      // used to blow up here, in the MIDDLE of hydration, so every field after
      // this one silently never landed.
      writeWorkoutsMirror(nextLog);
    }
  }

  if (userData.exerciseLibrary) {
    localStorage.setItem('sunday-exercise-library', JSON.stringify(userData.exerciseLibrary));
  }

  if (Array.isArray(userData.workoutTypes) && userData.workoutTypes.length > 0) {
    localStorage.setItem('sunday-workout-types', JSON.stringify(userData.workoutTypes));
  }

  if (userData.workoutTypeSkipDates && typeof userData.workoutTypeSkipDates === 'object') {
    localStorage.setItem('sunday-workout-type-skip-dates', JSON.stringify(userData.workoutTypeSkipDates));
  }

  if (userData.workoutTypeCategories && typeof userData.workoutTypeCategories === 'object') {
    localStorage.setItem('sunday-workout-type-categories', JSON.stringify(userData.workoutTypeCategories));
  }

  // Written even when empty, unlike the maps above: an empty object is the
  // meaningful state "nothing is paused any more". Skipping it would leave a
  // stale pause in localStorage after the last type was resumed elsewhere.
  if (userData.workoutTypePaused && typeof userData.workoutTypePaused === 'object') {
    localStorage.setItem('sunday-workout-type-paused', JSON.stringify(userData.workoutTypePaused));
  }

  // Workout tab gating: anyone with this flag set on their user doc sees
  // the Workout nav entry. baldaufdan@gmail.com always sees it.
  if (userData.workoutEnabled) {
    localStorage.setItem('sunday-workout-enabled', 'true');
  } else {
    localStorage.removeItem('sunday-workout-enabled');
  }

  if (userData.workoutWeightUnit === 'lb' || userData.workoutWeightUnit === 'kg') {
    localStorage.setItem('sunday-workout-weight-unit', userData.workoutWeightUnit);
  }
  if (Array.isArray(userData.gyms)) {
    localStorage.setItem('sunday-workout-gyms', JSON.stringify(userData.gyms));
  }

  if (userData.reminderSettings) {
    localStorage.setItem('sunday-reminder-settings', JSON.stringify(userData.reminderSettings));
  }

  if (userData.shoppingChecked) {
    localStorage.setItem('sunday-shopping-checked', JSON.stringify(userData.shoppingChecked));
  }

  if (userData.staplesChecked) {
    localStorage.setItem('sunday-staples-checked', JSON.stringify(userData.staplesChecked));
  }

  if (userData.catLayout) {
    localStorage.setItem('sunday-cat-layout', JSON.stringify(userData.catLayout));
  }

  if (userData.hiddenCategories) {
    localStorage.setItem('sunday-hidden-categories', JSON.stringify(userData.hiddenCategories));
  }

  if (userData.customGridWidgets) {
    const cwKey = uid ? `sunday-custom-grid-widgets-${uid}` : 'sunday-custom-grid-widgets';
    localStorage.setItem(cwKey, JSON.stringify(userData.customGridWidgets));
  }

  // mealImages are stored in separate Firestore docs (mealImages/{uid}/images/{recipeId})
  // and synced via syncMealImages() — not part of the user document anymore.
}

/**
 * Subscribe to a handful of user-document FIELDS.
 *
 * subscribeToUserData below hands back the whole document (and attaches a
 * second listener for recipes), which is far more than a page watching three
 * small fields wants to re-render on. This delivers only the named fields, and
 * only when one of them actually changed — a habits page shouldn't repaint
 * because a weigh-in landed.
 *
 * Writes from THIS tab are skipped (`hasPendingWrites`): the page already
 * applied them optimistically, and echoing them back mid-flight is how a
 * half-written value flickers on screen.
 */
export function subscribeToUserFields(uid, fields, onChange) {
  if (!uid || !Array.isArray(fields) || fields.length === 0) return () => {};
  let last = null;
  return onSnapshot(doc(db, 'users', uid), (snap) => {
    if (!snap.exists() || snap.metadata.hasPendingWrites) return;
    const data = snap.data() || {};
    const picked = {};
    for (const f of fields) picked[f] = data[f];
    // Cheap equality: these are small, JSON-safe fields, and the alternative is
    // repainting the page on every unrelated user-doc write.
    const stamp = JSON.stringify(picked);
    if (stamp === last) return;
    last = stamp;
    onChange(picked);
  }, (err) => { console.error('Firestore user-fields subscription error:', err); });
}

/**
 * Subscribe to real-time updates on the user document.
 * Calls onChange(data) whenever the document changes on the server.
 * Returns an unsubscribe function.
 */
export function subscribeToUserData(uid, onChange) {
  const userRef = doc(db, 'users', uid);
  const recipesRef = doc(db, 'users', uid, 'data', 'recipes');

  // Track latest data from both docs
  let userData = null;
  let subRecipes = null;
  let hasSubRecipes = false;

  function emit() {
    if (!userData) return;
    const merged = { ...userData };
    if (hasSubRecipes) merged.recipes = subRecipes || [];
    onChange(merged);
  }

  const unsub1 = onSnapshot(userRef, (snap) => {
    if (!snap.exists()) return;
    // Always keep the LOCAL view (server + this tab's pending writes), but only
    // emit once it has settled. Firestore doesn't re-fire when our own write is
    // acked unchanged, so caching only settled snapshots left userData stuck
    // before this tab's own edits — and every recipes-doc emit below then
    // re-hydrated that stale copy over localStorage, reverting e.g. a Snacks
    // item's season months moments after they were picked.
    userData = snap.data();
    if (!snap.metadata.hasPendingWrites) emit();
  }, (err) => { console.error('Firestore user subscription error:', err); });

  const unsub2 = onSnapshot(recipesRef, (snap) => {
    if (!snap.metadata.hasPendingWrites) {
      if (snap.exists()) {
        subRecipes = snap.data().recipes || [];
        hasSubRecipes = true;
      }
      emit();
    }
  }, (err) => { console.error('Firestore recipes subscription error:', err); });

  return () => { unsub1(); unsub2(); };
}

/**
 * Keep this user's lookup-index rows current: userEmails/{email} always, and
 * usernames/{username} when they have claimed one.
 *
 * These rows are how someone finds a friend without reading or querying
 * /users. They carry the display name and email so a search resolves in one
 * document read and never touches the target's user document.
 *
 * Fire-and-forget on sign-in: a failure here costs discoverability until the
 * next launch, and must never block the app from loading.
 */
export async function syncUserLookupIndexes(uid, { email, username, displayName } = {}) {
  const lowerEmail = (email || '').toLowerCase().trim();
  const lowerName = (username || '').toLowerCase().trim();
  const row = { uid, displayName: displayName || '', username: lowerName };
  const writes = [];
  if (lowerEmail) {
    writes.push(setDoc(doc(db, 'userEmails', lowerEmail), { ...row, email: lowerEmail }, { merge: true }));
  }
  if (lowerName) {
    writes.push(setDoc(doc(db, 'usernames', lowerName), { ...row, email: lowerEmail }, { merge: true }));
  }
  await Promise.all(writes);
}

/* ── Friend-related functions ── */

/**
 * Claim a unique username. Writes to both users/{uid} and usernames/{username}.
 * Throws if the username is already taken.
 */
export async function setUsername(uid, username) {
  const lower = username.toLowerCase();
  const usernameRef = doc(db, 'usernames', lower);
  const snap = await getDoc(usernameRef);
  if (snap.exists()) throw new Error('Username already taken');
  await setDoc(usernameRef, { uid });
  await setDoc(doc(db, 'users', uid), { username: lower }, { merge: true });
}

/**
 * Swap a user from `oldUsername` to `newUsername` atomically. Frees the old
 * `usernames/{oldLower}` doc, claims the new one, and updates the user record.
 * Throws if the new name is already taken by someone else.
 */
export async function changeUsername(uid, oldUsername, newUsername) {
  const newLower = newUsername.toLowerCase();
  const oldLower = (oldUsername || '').toLowerCase();
  if (newLower === oldLower) return; // no-op
  const newRef = doc(db, 'usernames', newLower);
  const existing = await getDoc(newRef);
  if (existing.exists() && existing.data().uid !== uid) {
    throw new Error('Username already taken');
  }
  const batch = writeBatch(db);
  if (oldLower) batch.delete(doc(db, 'usernames', oldLower));
  batch.set(newRef, { uid });
  batch.set(doc(db, 'users', uid), { username: newLower }, { merge: true });
  await batch.commit();
}

/**
 * Look up a user by exact username. Returns { uid, username, email, displayName }
 * or null.
 *
 * Reads ONLY the index document. It used to follow up with a read of
 * users/{foundUid} for the email and display name, which is a read of a
 * stranger's document — exactly what the Firestore rules now refuse. The index
 * carries those two fields itself instead, refreshed on every sign-in.
 */
export async function searchByUsername(username) {
  const lower = username.toLowerCase();
  const snap = await getDoc(doc(db, 'usernames', lower));
  if (!snap.exists()) return null;
  const d = snap.data() || {};
  return {
    uid: d.uid,
    username: lower,
    email: d.email || null,
    displayName: d.displayName || null,
  };
}

/**
 * Look up a user by email address. Returns { uid, username, email, displayName }
 * or null.
 *
 * Reads the userEmails/{email} index. This used to be
 * `query(users, where('email','==',x))` — a query over every user document,
 * which only worked because the rules let any signed-in user list /users. The
 * index is written on sign-in, so a user who has not signed in since this
 * shipped is not findable by email until they do.
 */
export async function searchByEmail(email) {
  const lower = (email || '').toLowerCase().trim();
  if (!lower) return null;
  const snap = await getDoc(doc(db, 'userEmails', lower));
  if (!snap.exists()) return null;
  const d = snap.data() || {};
  if (!d.uid) return null;
  return {
    uid: d.uid,
    username: d.username || '',
    email: lower,
    displayName: d.displayName || '',
  };
}

// searchByName is GONE. It fetched EVERY user document and substring-matched
// displayName in the browser, which meant handing the client everyone's data to
// answer "is there a Dan?". There is no rule that makes that safe, and no index
// that makes a substring search work. Friend search is by username or email,
// both of which resolve through a single index document.

/**
 * Send a friend request from one user to another.
 *
 * Guards enforced here at the data layer (not just in the UI) so no entry
 * point or stale deploy can create anonymous/duplicate requests:
 *  - requires a non-empty fromUsername, so the recipient never sees "@A user"
 *  - dedupes: if a pending request from→to already exists, it's a no-op
 *
 * Returns true when a new request was created, false when an identical
 * pending request already existed (so callers can skip the email).
 */
export async function sendFriendRequest(fromUid, toUid, fromUsername, message) {
  const username = (fromUsername || '').trim();
  if (!username) {
    throw new Error('Set a username before sending friend requests so your friend knows who it is from.');
  }

  // Don't pile up duplicate pending requests to the same person.
  const existing = await getDocs(query(
    collection(db, 'friendRequests'),
    where('from', '==', fromUid),
    where('to', '==', toUid),
    where('status', '==', 'pending'),
  ));
  if (!existing.empty) return false;

  const data = {
    from: fromUid,
    to: toUid,
    fromUsername: username,
    status: 'pending',
  };
  if (message) data.message = message;
  await addDoc(collection(db, 'friendRequests'), data);
  return true;
}

/**
 * Get all pending friend requests addressed to a user.
 */
export async function getPendingRequests(uid) {
  const q = query(
    collection(db, 'friendRequests'),
    where('to', '==', uid),
    where('status', '==', 'pending'),
  );
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * Get all pending friend requests sent by a user (outgoing).
 */
export async function getSentRequests(uid) {
  const q = query(
    collection(db, 'friendRequests'),
    where('from', '==', uid),
    where('status', '==', 'pending'),
  );
  const snap = await getDocs(q);
  const results = [];
  for (const d of snap.docs) {
    const data = d.data();
    let toUsername = null;
    let toDisplayName = null;
    try {
      const userSnap = await getDoc(doc(db, 'users', data.to));
      if (userSnap.exists()) {
        toUsername = userSnap.data().username || null;
        toDisplayName = userSnap.data().displayName || null;
      }
    } catch {}
    results.push({ id: d.id, ...data, toUsername, toDisplayName });
  }
  return results;
}

/**
 * Cancel a sent friend request by deleting it.
 */
export async function cancelFriendRequest(requestId) {
  await deleteDoc(doc(db, 'friendRequests', requestId));
}

/**
 * Accept a friend request: delete the request doc and add each uid to the other's friends array.
 */
export async function acceptFriendRequest(requestId, fromUid, toUid) {
  await deleteDoc(doc(db, 'friendRequests', requestId));
  await updateDoc(doc(db, 'users', fromUid), { friends: arrayUnion(toUid) });
  await updateDoc(doc(db, 'users', toUid), { friends: arrayUnion(fromUid) });
}

/**
 * Decline a friend request by deleting it.
 */
export async function declineFriendRequest(requestId) {
  await deleteDoc(doc(db, 'friendRequests', requestId));
}

/**
 * Remove a friend from both users' friends arrays.
 */
export async function removeFriend(uid, friendUid) {
  await updateDoc(doc(db, 'users', uid), { friends: arrayRemove(friendUid) });
  await updateDoc(doc(db, 'users', friendUid), { friends: arrayRemove(uid) });
}

// Friends as the server lets us see them. Another person's user document isn't
// readable from here, because it holds far more than friends should see; see
// lib/friendView.js. Throws when the request fails, so "couldn't load" is never
// mistaken for "no friends".
async function fetchFriendViews(friendUid) {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in to see your friends');
  const params = new URLSearchParams({ uid: user.uid });
  if (friendUid) params.set('friend', friendUid);
  const res = await fetch(`/api/friends?${params}`, {
    headers: { Authorization: `Bearer ${await user.getIdToken()}` },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(json.friends)) throw new Error(json.error || 'Could not load friends');
  return json.friends;
}

// One friend. Throws if they aren't one, or no longer are.
async function fetchFriendView(friendUid) {
  const [view] = await fetchFriendViews(friendUid);
  if (!view) throw new Error('Not friends with this account');
  return view;
}

/**
 * Load a user's friends list with username + displayName for each.
 */
export async function loadFriends(uid) {
  const userSnap = await getDoc(doc(db, 'users', uid));
  if (!userSnap.exists()) return [];
  const userData = userSnap.data();
  if (!(userData.friends || []).length) return [];
  const mySharedAccess = userData.sharedAccess || [];
  const mySharedShopping = userData.sharedShoppingWith || [];
  const mySharedEatingOut = userData.sharedEatingOutWith || [];
  return (await fetchFriendViews()).map(view => ({
    uid: view.uid,
    username: view.username,
    displayName: view.displayName,
    email: view.email,
    hasGrantedAccess: view.hasGrantedAccess, // they shared with me
    iGrantedAccess: mySharedAccess.includes(view.uid), // I shared with them
    hasSharedShoppingWithMe: view.hasSharedShoppingWithMe,
    iSharedShopping: mySharedShopping.includes(view.uid),
    hasSharedEatingOutWithMe: view.hasSharedEatingOutWithMe,
    iSharedEatingOut: mySharedEatingOut.includes(view.uid),
    // How this friend has ranked MY restaurants — per-category top-3.
    // Shape: { [category]: [r1, r2, r3] }. Legacy `[r1, r2, r3]` is
    // bucketed under `__all` for backward compat.
    votesOnMyEatingOutByCategory: (() => {
      // Unified: a friend's ranking is a full ordered list per category in
      // `eatingOutVotes` (legacy `eatingOutOrder` merged for back-compat).
      // We surface the top 3 for the medal chips on my cards.
      const merged = {};
      const addFrom = (raw) => {
        if (Array.isArray(raw)) {
          const ids = raw.filter(x => typeof x === 'string');
          if (ids.length && !merged.__all) merged.__all = ids;
        } else if (raw && typeof raw === 'object') {
          for (const [cat, arr] of Object.entries(raw)) {
            if (Array.isArray(arr) && !merged[cat]) {
              const ids = arr.filter(x => typeof x === 'string');
              if (ids.length) merged[cat] = ids;
            }
          }
        }
      };
      addFrom(view.votesOnMine); // votes win
      addFrom(view.orderOnMine); // legacy order fills gaps
      const out = {};
      for (const [cat, ids] of Object.entries(merged)) {
        const t = ids.slice(0, 3);
        while (t.length < 3) t.push(null);
        if (t.some(x => x != null)) out[cat] = t;
      }
      return out;
    })(),
  }));
}

// Legacy votes were stored as `{ [ownerUid]: [r1,r2,r3] }`. New shape is
// `{ [ownerUid]: { [category]: [r1,r2,r3] } }`. Reading auto-migrates the
// old shape under a synthetic `__all` category so prior picks aren't lost.
export const LEGACY_VOTE_CATEGORY = '__all';

// Unified ranking model: each (ownerUid, category) holds a FULL dense ordered
// list of restaurant ids — the table ▲▼ controls the whole order and the
// 🥇🥈🥉 medals are simply its top 3. Legacy top-3 arrays (which used null
// slots) collapse cleanly to a dense ordered list here.
function normalizeVotesMap(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [ownerUid, v] of Object.entries(raw)) {
    if (Array.isArray(v)) {
      const ids = v.filter(x => typeof x === 'string'); // drop null slots, keep order
      if (ids.length) out[ownerUid] = { [LEGACY_VOTE_CATEGORY]: ids };
    } else if (v && typeof v === 'object') {
      const byCat = {};
      for (const [cat, arr] of Object.entries(v)) {
        if (!Array.isArray(arr)) continue;
        const ids = arr.filter(x => typeof x === 'string');
        if (ids.length) byCat[cat] = ids;
      }
      if (Object.keys(byCat).length > 0) out[ownerUid] = byCat;
    }
  }
  return out;
}

// Fold the legacy separate `eatingOutOrder` field into a votes map (votes win
// per key) so rankings made in the Table view before unification still show.
function mergeOrderInto(votes, orderMap) {
  for (const [owner, byKey] of Object.entries(orderMap || {})) {
    votes[owner] = { ...byKey, ...(votes[owner] || {}) };
  }
  return votes;
}

/**
 * Read my own eating-out votes — `{ [ownerUid]: { [category]: [r1,r2,r3] } }`.
 * Used to populate the rank picker on shared lists and to drive the Next
 * Spots dashboard. Auto-migrates legacy `{ ownerUid: [...] }` shape.
 */
export async function loadMyEatingOutVotes(uid) {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return {};
    const data = snap.data();
    return mergeOrderInto(normalizeVotesMap(data.eatingOutVotes), normalizeOrderMap(data.eatingOutOrder));
  } catch {
    return {};
  }
}

/**
 * Set my medal rank (1, 2, 3, or null to clear) for a restaurant within a
 * (ownerUid, category) bucket — the medals are the top 3 of the unified full
 * order. "Set rank N" moves the spot to position N (others shift down); null
 * removes it from the ranking. Operates on the same dense ordered list the
 * Table view ▲▼ arrows reorder, so the two stay in lockstep.
 */
export async function setEatingOutVote(uid, ownerUid, category, restaurantId, rank) {
  const ref = doc(db, 'users', uid);
  const snap = await getDoc(ref);
  const data = snap.exists() ? snap.data() : {};
  const allVotes = mergeOrderInto(normalizeVotesMap(data.eatingOutVotes), normalizeOrderMap(data.eatingOutOrder));
  const byCat = { ...(allVotes[ownerUid] || {}) };
  let list = Array.isArray(byCat[category]) ? byCat[category].filter(id => id !== restaurantId) : [];
  if (rank === 1 || rank === 2 || rank === 3) {
    const idx = Math.min(rank - 1, list.length);
    list = [...list.slice(0, idx), restaurantId, ...list.slice(idx)];
  }
  if (list.length === 0) delete byCat[category];
  else byCat[category] = list;
  if (Object.keys(byCat).length === 0) delete allVotes[ownerUid];
  else allVotes[ownerUid] = byCat;
  await updateDoc(ref, { eatingOutVotes: allVotes });
}

// ── Eating-out manual ORDER (Table view ▲▼ ranking) ─────────────────────────
// The full ranking now lives in the unified `eatingOutVotes` field (the medals
// are its top 3). `normalizeOrderMap` still reads the legacy `eatingOutOrder`
// field for one-time migration of rankings made before unification.
function normalizeOrderMap(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [owner, byKey] of Object.entries(raw)) {
    if (!byKey || typeof byKey !== 'object') continue;
    const m = {};
    for (const [k, arr] of Object.entries(byKey)) {
      if (Array.isArray(arr)) {
        const ids = arr.filter(x => typeof x === 'string');
        if (ids.length) m[k] = ids;
      }
    }
    if (Object.keys(m).length) out[owner] = m;
  }
  return out;
}

/**
 * Persist the full ordered id list for one (ownerUid, dimensionKey) bucket —
 * the Table view ▲▼ reorder. Writes the unified `eatingOutVotes` field so the
 * List/mobile medals (top 3) reflect the same order.
 */
export async function saveEatingOutOrder(uid, ownerUid, key, ids) {
  const ref = doc(db, 'users', uid);
  const snap = await getDoc(ref);
  const data = snap.exists() ? snap.data() : {};
  const all = mergeOrderInto(normalizeVotesMap(data.eatingOutVotes), normalizeOrderMap(data.eatingOutOrder));
  const byKey = { ...(all[ownerUid] || {}) };
  const clean = (Array.isArray(ids) ? ids : []).filter(x => typeof x === 'string');
  if (clean.length > 0) byKey[key] = clean;
  else delete byKey[key];
  if (Object.keys(byKey).length === 0) delete all[ownerUid];
  else all[ownerUid] = byKey;
  await updateDoc(ref, { eatingOutVotes: all });
}

/**
 * Write a `restaurants` array onto any user's doc — used for the shared
 * Eating Out list where viewers (anyone in `sharedEatingOutWith`) can also
 * edit. Firestore rules must allow this; otherwise the write will reject.
 */
export async function saveOwnerRestaurants(ownerUid, restaurants) {
  if (!ownerUid) throw new Error('saveOwnerRestaurants: ownerUid required');
  await saveRestaurants(ownerUid, restaurants);
}

/* ── Shared per-spot comments ────────────────────────────────────────────────
 * A top-level `eatingOutComments` collection both the spot's owner and anyone
 * they've shared their Eating Out list with can read AND write — so friends can
 * discuss a place regardless of who added it. A spot `id` is only unique within
 * one owner's list, so every comment is keyed by the (ownerUid, spotId) PAIR.
 *
 * Requires Firestore rules that allow authenticated users to read/write
 * `eatingOutComments` docs (see the rules block shared with the app owner).
 * Each doc: { ownerUid, spotId, authorUid, authorUsername, text, createdAt }.
 */
export function subscribeSpotComments(ownerUid, spotId, cb) {
  if (!ownerUid || !spotId) { cb([]); return () => {}; }
  const q = query(
    collection(db, 'eatingOutComments'),
    where('ownerUid', '==', ownerUid),
    where('spotId', '==', spotId),
  );
  return onSnapshot(
    q,
    snap => {
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      // Oldest first (chat order). createdAt is an ISO string.
      list.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      cb(list);
    },
    () => cb([]), // rules not yet in place / offline — fail soft to empty
  );
}

export async function addSpotComment(ownerUid, spotId, { authorUid, authorUsername, text }) {
  const clean = (text || '').trim();
  if (!ownerUid || !spotId || !authorUid || !clean) return;
  await addDoc(collection(db, 'eatingOutComments'), {
    ownerUid,
    spotId,
    authorUid,
    authorUsername: authorUsername || '',
    text: clean.slice(0, 2000),
    createdAt: new Date().toISOString(),
  });
}

export async function deleteSpotComment(commentId) {
  if (!commentId) return;
  await deleteDoc(doc(db, 'eatingOutComments', commentId));
}

/* ---- Collaborative per-place ratings ------------------------------------
 * A top-level `eatingOutRatings` collection, same model as `eatingOutComments`:
 * both a spot's owner and anyone they've shared their Eating Out list with can
 * read every rating and write their OWN. Each place is keyed by the
 * (ownerUid, spotId) pair; each voter has exactly ONE doc per place, at the
 * deterministic id `${ownerUid}__${spotId}__${authorUid}`, so re-submitting
 * updates that voter's scores in place and can never touch anyone else's.
 *
 * Requires Firestore rules allowing authed users to read `eatingOutRatings`
 * and to create/update/delete only docs whose `authorUid` is their own uid
 * (see the rules block shared with the app owner).
 * Each doc: { ownerUid, spotId, authorUid, authorUsername,
 *             scores: { food, service, atmosphere, price }, updatedAt }.
 */
/**
 * A photo uploaded for an eating-out spot, stored at
 * `users/{ownerUid}/eatingOutImages/{spotId}` as a `dataUrl` — a sibling of
 * mealImages, kept off the user doc so the restaurants field stays well under
 * Firestore's 1 MB cap. The mobile app writes these; the website reads them so
 * a photo added on your phone shows up here too. Friends may read (rules), so
 * photos travel with a shared list.
 */
export async function loadSpotImage(ownerUid, spotId) {
  if (!ownerUid || !spotId) return null;
  try {
    const snap = await getDoc(doc(db, 'users', ownerUid, 'eatingOutImages', spotId));
    if (!snap.exists()) return null;
    const url = snap.data()?.dataUrl;
    return typeof url === 'string' && url ? url : null;
  } catch {
    return null; // no access / offline — just show no photo
  }
}

/** Save (or replace) a spot's photo. `dataUrl` must already be compressed —
 *  callers run the file through compressImage (canvas, ≤800px JPEG) first. */
export async function saveSpotImage(uid, spotId, dataUrl) {
  if (!uid || !spotId || !dataUrl) return;
  await setDoc(doc(db, 'users', uid, 'eatingOutImages', spotId), { dataUrl }, { merge: true });
}

/** Remove a spot's uploaded photo. */
export async function deleteSpotImage(uid, spotId) {
  if (!uid || !spotId) return;
  await deleteDoc(doc(db, 'users', uid, 'eatingOutImages', spotId));
}

/**
 * Extra photos for a spot beyond the first.
 *
 * A spot's photos live in the same `eatingOutImages` collection, one document
 * each: the COVER keeps the doc id `{spotId}` it always had — so every older
 * build, the list card and the map callout go on finding it with loadSpotImage
 * — and the rest are `{spotId}__2`, `{spotId}__3`, … The ordered list of ids is
 * stored on the SPOT record (`photos`), not discovered by querying, because the
 * rule for this collection grants `get` but not `list` to someone you shared
 * the list with: a friend can fetch a photo it can name, and the spot they can
 * already read is what names them.
 */
export function spotPhotoDocId(spotId, index) {
  return index <= 0 ? String(spotId) : `${spotId}__${index + 1}`;
}

/** One photo document, by its id. */
export async function loadSpotImageAt(ownerUid, docId) {
  if (!ownerUid || !docId) return null;
  try {
    const snap = await getDoc(doc(db, 'users', ownerUid, 'eatingOutImages', docId));
    if (!snap.exists()) return null;
    const url = snap.data()?.dataUrl;
    return typeof url === 'string' && url ? url : null;
  } catch {
    return null; // no access / offline — just show no photo
  }
}

/** Save (or replace) one photo document. `dataUrl` must already be compressed. */
export async function saveSpotImageAt(uid, docId, dataUrl) {
  if (!uid || !docId || !dataUrl) return;
  await setDoc(doc(db, 'users', uid, 'eatingOutImages', docId), { dataUrl }, { merge: true });
}

/** Delete one photo document. */
export async function deleteSpotImageAt(uid, docId) {
  if (!uid || !docId) return;
  await deleteDoc(doc(db, 'users', uid, 'eatingOutImages', docId));
}

function ratingDocId(ownerUid, spotId, authorUid) {
  return `${ownerUid}__${spotId}__${authorUid}`;
}

// Live per-spot ratings (all voters) — for the place's detail/edit view.
export function subscribeSpotRatings(ownerUid, spotId, cb) {
  if (!ownerUid || !spotId) { cb([]); return () => {}; }
  const q = query(
    collection(db, 'eatingOutRatings'),
    where('ownerUid', '==', ownerUid),
    where('spotId', '==', spotId),
  );
  return onSnapshot(
    q,
    snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
    () => cb([]), // rules not yet in place / offline — fail soft to empty
  );
}

// Live ratings for every visible owner's spots — for the compact card badges.
// Returns a map keyed by `${ownerUid}__${spotId}` → array of rating docs.
// Firestore `in` takes up to 30 values, so owners are chunked and merged.
export function subscribeEatingOutRatings(ownerUids, cb) {
  const owners = [...new Set((ownerUids || []).filter(Boolean))];
  if (owners.length === 0) { cb({}); return () => {}; }
  const chunks = [];
  for (let i = 0; i < owners.length; i += 30) chunks.push(owners.slice(i, i + 30));
  const byChunk = chunks.map(() => []);
  const emit = () => {
    const map = {};
    for (const docs of byChunk) {
      for (const d of docs) {
        const key = `${d.ownerUid}__${d.spotId}`;
        (map[key] = map[key] || []).push(d);
      }
    }
    cb(map);
  };
  const unsubs = chunks.map((chunk, i) => onSnapshot(
    query(collection(db, 'eatingOutRatings'), where('ownerUid', 'in', chunk)),
    snap => { byChunk[i] = snap.docs.map(d => ({ id: d.id, ...d.data() })); emit(); },
    () => { byChunk[i] = []; emit(); },
  ));
  return () => unsubs.forEach(u => u && u());
}

// Upsert the current user's scores for a place. `scores` is a map of
// category → (1–5 | null). When every category is empty the doc is removed.
//
// Any category key is stored, not a fixed four: categories are per bucket
// (Coffee, Music & Crowd, ones you add yourself), and this used to keep only
// food/service/atmosphere/price — so a rating on any other row vanished on
// save. Matches the phone app's writer. A key the caller omits is left alone
// by the merge.
//
// `subScores` ({ [category]: { [subItem]: 1–5 } }, see utils/ratingSubItems.js)
// is optional. When given it REPLACES the stored map, so a cleared sub-item is
// really gone; when omitted, whatever is stored stays.
export async function setEatingOutRating(ownerUid, spotId, { authorUid, authorUsername, scores, subScores }) {
  if (!ownerUid || !spotId || !authorUid) return;
  const clean = {};
  for (const [k, v] of Object.entries(scores || {})) {
    if (!k) continue;
    clean[k] = (typeof v === 'number' && v >= 1 && v <= 5) ? Math.round(v) : null;
  }
  const ref = doc(db, 'eatingOutRatings', ratingDocId(ownerUid, spotId, authorUid));
  if (Object.values(clean).every(v => v == null)) { await deleteDoc(ref); return; }
  const data = {
    ownerUid,
    spotId,
    authorUid,
    authorUsername: authorUsername || '',
    scores: clean,
    updatedAt: new Date().toISOString(),
  };
  if (subScores === undefined) {
    await setDoc(ref, data, { merge: true });
    return;
  }
  // mergeFields rather than merge: naming `subScores` replaces that whole map,
  // while each score is still merged key by key.
  await setDoc(ref, { ...data, subScores: cleanSubScores(subScores) }, {
    mergeFields: [
      'ownerUid', 'spotId', 'authorUid', 'authorUsername', 'updatedAt', 'subScores',
      ...Object.keys(clean).map(k => new FieldPath('scores', k)),
    ],
  });
}

/**
 * Save my standard rating sub-items (utils/ratingSubItems.js).
 *
 * updateDoc, not saveField: saveField merges, and a merge of a map only adds
 * and overwrites keys — so taking the last item out of a category, which drops
 * that category's key, left the old list in Firestore and brought it back on
 * the next load. updateDoc replaces the whole field.
 */
export async function saveRatingSubItemLists(uid, lists) {
  if (!uid) return;
  await updateDoc(doc(db, 'users', uid), { eatingOutRatingSubItems: sanitizeSubItemLists(lists) });
}

export async function deleteEatingOutRating(ownerUid, spotId, authorUid) {
  if (!ownerUid || !spotId || !authorUid) return;
  await deleteDoc(doc(db, 'eatingOutRatings', ratingDocId(ownerUid, spotId, authorUid)));
}

/**
 * Save the Eating Out master vocabulary lists (the curated Cuisines and
 * Categories a user manages from the ⚙ Settings panel). These seed the
 * autocomplete + sidebar; free-text tags on individual spots still work, so
 * this is a soft source of truth, not an enforced allow-list.
 */
export async function saveOwnerEatingOutLists(ownerUid, { cuisines, categories }) {
  if (!ownerUid) throw new Error('saveOwnerEatingOutLists: ownerUid required');
  const ref = doc(db, 'users', ownerUid);
  await setDoc(
    ref,
    {
      eatingOutCuisines: Array.isArray(cuisines) ? cuisines : [],
      eatingOutCategories: Array.isArray(categories) ? categories : [],
    },
    { merge: true },
  );
}

/**
 * Toggle sharing all recipes with a friend.
 * When enabled, the friend can browse all your recipes.
 */
export async function toggleRecipeAccess(uid, friendUid, grant) {
  const ref = doc(db, 'users', uid);
  if (grant) {
    await updateDoc(ref, { sharedAccess: arrayUnion(friendUid) });
  } else {
    await updateDoc(ref, { sharedAccess: arrayRemove(friendUid) });
  }
}

/**
 * Toggle sharing the current weekly shopping list (planned meals) with a friend.
 * When enabled, the friend can see your weeklyPlan recipes on their Shopping List page.
 */
export async function toggleShoppingShare(uid, friendUid, grant) {
  const ref = doc(db, 'users', uid);
  if (grant) {
    await updateDoc(ref, { sharedShoppingWith: arrayUnion(friendUid) });
  } else {
    await updateDoc(ref, { sharedShoppingWith: arrayRemove(friendUid) });
  }
}

/**
 * Toggle sharing your Eating Out list (restaurants) with a friend.
 * When enabled, the friend can see your restaurants read-only on their
 * Eating Out page.
 */
export async function toggleEatingOutShare(uid, friendUid, grant) {
  const ref = doc(db, 'users', uid);
  if (grant) {
    await updateDoc(ref, { sharedEatingOutWith: arrayUnion(friendUid) });
  } else {
    await updateDoc(ref, { sharedEatingOutWith: arrayRemove(friendUid) });
  }
}

/**
 * Read a friend's Eating Out (restaurants) list. Returns {} when the
 * friend hasn't shared with us — Firestore rules will block the read.
 */
export async function loadFriendEatingOut(friendUid) {
  try {
    // The list is in their data/eatingOut doc (readable when they've shared it
    // with me); the username comes with the friends list.
    const rows = await loadRestaurants(friendUid);
    let username = '';
    try {
      const view = await fetchFriendView(friendUid);
      username = view.username || view.displayName;
    } catch { /* username is cosmetic */ }
    return { restaurants: Array.isArray(rows) ? rows : [], username };
  } catch {
    return { restaurants: [], username: '' };
  }
}

/**
 * Load a friend's weekly meal plan as a list of { id, title, servings } so the
 * recipient can render the shared shopping list. Best-effort recipe-title join:
 * if the friend hasn't also shared their recipes, titles fall back to a placeholder.
 */
export async function loadFriendShoppingList(friendUid) {
  const data = await fetchFriendView(friendUid);
  const weeklyPlan = data.weeklyPlan || []; // absent unless they share it
  const weeklyServings = data.weeklyServings || {};
  let recipes = [];
  try {
    const r = await loadFriendRecipes(friendUid);
    recipes = r.recipes || [];
  } catch { /* recipe titles unavailable; fall back below */ }
  const recipeById = new Map(recipes.map(r => [r.id, r]));
  const meals = weeklyPlan.map(id => {
    const r = recipeById.get(id);
    if (!r) {
      return { id, title: '(recipe unavailable)', servings: weeklyServings[id] ?? 1, category: '', ingredients: [] };
    }
    return {
      ...r,
      id,
      servings: weeklyServings[id] ?? r.servings ?? 1,
    };
  });
  return {
    username: data.username || data.displayName || '',
    meals,
    weeklyServings,
  };
}

/**
 * Look up a single recipe by id from a friend who has granted access.
 * Returns null if the recipe is gone or the read isn't permitted.
 */
export async function loadFriendRecipeById(friendUid, recipeId) {
  try {
    const r = await loadFriendRecipes(friendUid);
    return (r.recipes || []).find(x => x.id === recipeId) || null;
  } catch {
    return null;
  }
}

/**
 * Load recipes from a friend who has granted access.
 * Reads from the recipes subcollection (where active recipes live after migration),
 * falling back to the legacy main-doc field for un-migrated users. Throws when
 * they aren't a friend, so callers keep what they had rather than an empty list.
 */
export async function loadFriendRecipes(friendUid) {
  const [data, subRecipes] = await Promise.all([fetchFriendView(friendUid), loadRecipesFromFirestore(friendUid)]);
  const recipes = subRecipes !== null ? subRecipes : (data.legacyRecipes || []);
  return {
    recipes,
    username: data.username || data.displayName || '',
  };
}

/**
 * Get the username for a given uid.
 */
export async function getUsername(uid) {
  const snap = await getDoc(doc(db, 'users', uid));
  if (!snap.exists()) return null;
  return snap.data().username || null;
}

/* ── Recipe sharing functions ── */

// Mirror of mobile's RECIPE_MEASUREMENT_TO_GRAMS table — keep in sync.
const SHARE_MEAS_TO_GRAMS = {
  g: 1, grams: 1, gram: 1, gm: 1,
  oz: 28.35, ounce: 28.35, ounces: 28.35,
  cup: 140, cups: 140,
  tbsp: 15, tablespoon: 15, tablespoons: 15,
  tsp: 5, teaspoon: 5, teaspoons: 5,
  ml: 1, milliliter: 1, milliliters: 1, millilitre: 1,
  lb: 453.6, lbs: 453.6, pound: 453.6, pounds: 453.6,
  kg: 1000, kilogram: 1000, kilograms: 1000,
  piece: 100, pieces: 100, whole: 100, medium: 150, large: 200, small: 80,
  clove: 5, cloves: 5, slice: 30, slices: 30, can: 400, bunch: 50,
  pinch: 0.5, dash: 0.5, handful: 30,
};

const SHARE_NUTRIENT_FIELDS = [
  'calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar',
  'saturatedFat', 'addedSugar', 'sodium', 'potassium',
  'calcium', 'iron', 'magnesium', 'zinc', 'vitaminB12', 'vitaminC',
  'leucine', 'omega3',
];

function computeShareIngredientNutrition(row, qty, measurement) {
  const gPer100 = parseFloat(row?.grams) || 100;
  const measGrams = SHARE_MEAS_TO_GRAMS[(measurement || '').toLowerCase()] || gPer100;
  const totalGrams = qty * measGrams;
  const scale = totalGrams / 100;
  const result = {};
  for (const f of SHARE_NUTRIENT_FIELDS) {
    const val = parseFloat(row?.[f]);
    if (!isNaN(val)) result[f] = val * scale;
  }
  return result;
}

/**
 * Embed per-ingredient nutrition + a per-serving macros snapshot, computed
 * against the sender's ingredient DB. Self-contains the recipe so a
 * recipient with an empty / mismatched ingredient DB still sees correct
 * macros when logging the meal.
 */
function enrichRecipeForShare(recipe, ingredientsDB) {
  const cleanRecipe = JSON.parse(JSON.stringify(recipe));
  const recipeServings = parseFloat(cleanRecipe?.servings) || 1;
  const totals = {};
  const enrichedIngredients = [];
  let any = false;
  for (const ing of cleanRecipe?.ingredients || []) {
    const dbRow = (ingredientsDB || []).find(
      i => (i.ingredient || '').toLowerCase().trim() === (ing.ingredient || '').toLowerCase().trim(),
    );
    if (dbRow) {
      const qty = parseQuantity(ing.quantity) || 1;
      const ingNutrition = computeShareIngredientNutrition(dbRow, qty, ing.measurement || 'g');
      enrichedIngredients.push({ ...ing, nutrition: ingNutrition });
      for (const [k, v] of Object.entries(ingNutrition)) {
        if (typeof v === 'number') totals[k] = (totals[k] || 0) + v;
      }
      any = true;
    } else {
      enrichedIngredients.push(ing);
    }
  }
  if (any) {
    cleanRecipe.ingredients = enrichedIngredients;
    const macrosPerServing = {};
    for (const [k, v] of Object.entries(totals)) {
      macrosPerServing[k] = v / recipeServings;
    }
    cleanRecipe.macrosPerServing = macrosPerServing;
  }
  return cleanRecipe;
}

/**
 * Share a recipe with a friend. Creates a doc in sharedRecipes collection.
 * Recipe is enriched with per-ingredient nutrition and a per-serving macros
 * snapshot so it stays accurate for recipients regardless of their own
 * ingredient DB state.
 */
export async function shareRecipe(fromUid, toUid, fromUsername, recipe) {
  let ingredientsDB = [];
  try {
    // Lazy import to avoid bundler tangling at module-init time.
    const { loadIngredients } = await import('./ingredientsStore.js');
    ingredientsDB = loadIngredients() || [];
  } catch {}
  const enriched = enrichRecipeForShare(recipe, ingredientsDB);
  await addDoc(collection(db, 'sharedRecipes'), {
    from: fromUid,
    to: toUid,
    fromUsername,
    recipe: enriched,
    sharedAt: new Date().toISOString(),
  });
}

/**
 * Get all pending shared recipes addressed to a user.
 */
export async function getPendingSharedRecipes(uid) {
  const q = query(collection(db, 'sharedRecipes'), where('to', '==', uid));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * Accept a shared recipe by deleting the share doc.
 */
export async function acceptSharedRecipe(docId) {
  await deleteDoc(doc(db, 'sharedRecipes', docId));
}

/**
 * Decline a shared recipe by deleting the share doc.
 */
export async function declineSharedRecipe(docId) {
  await deleteDoc(doc(db, 'sharedRecipes', docId));
}

/* ── Share a logged meal with a friend ── */

// Map current hour-of-day to a meal slot. Mirrors DailyTrackerPage's
// categoryToSlot for the "no category hint" case so an accepted share
// lands in a sensible slot for the recipient's local time.
function slotForCurrentHour() {
  const h = new Date().getHours();
  if (h < 11) return 'breakfast';
  if (h < 15) return 'lunch';
  if (h < 21) return 'dinner';
  return 'snack';
}

// Strip the original entry of fields that only make sense for the sender
// (sender's id, sender's mealSlot/timestamp) and keep the nutrition
// snapshot so recipients see correct macros even if their ingredient DB
// differs. The recipient gets a fresh id, timestamp, and slot at accept
// time.
function snapshotMealForShare(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const {
    id: _id,
    timestamp: _ts,
    mealSlot: _ms,
    ...rest
  } = entry;
  return JSON.parse(JSON.stringify(rest));
}

/**
 * Share a logged meal entry with a friend. Writes to sharedMeals/{docId}.
 * Works for any entry type (recipe / custom_meal / ingredient) — on accept
 * the recipient gets it as a custom_meal copy with the nutrition snapshot
 * baked in.
 */
export async function shareMeal(fromUid, toUid, fromUsername, mealEntry) {
  const snapshot = snapshotMealForShare(mealEntry);
  if (!snapshot) throw new Error('shareMeal: no meal entry provided');
  await addDoc(collection(db, 'sharedMeals'), {
    from: fromUid,
    to: toUid,
    fromUsername,
    meal: snapshot,
    sharedAt: new Date().toISOString(),
  });
}

/**
 * Get all pending shared meals addressed to a user.
 */
export async function getPendingSharedMeals(uid) {
  const q = query(collection(db, 'sharedMeals'), where('to', '==', uid));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * Accept a shared meal: append a custom_meal entry to the recipient's
 * dailyLog for today (in their local tz), then delete the share doc.
 * Returns the dateKey (YYYY-MM-DD) it was added to.
 */
export async function acceptSharedMeal(docId, meal, recipientUid) {
  const today = (() => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  })();
  const entry = {
    ...meal,
    id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    type: 'custom_meal',
    mealSlot: slotForCurrentHour(),
    timestamp: new Date().toISOString(),
  };
  const log = (await loadDailyLogFromFirestore(recipientUid)) || {};
  const day = log[today] || { entries: [] };
  const nextDay = { ...day, entries: [...(day.entries || []), entry] };
  const nextLog = { ...log, [today]: nextDay };
  await saveDailyLogToFirestore(recipientUid, nextLog);
  await deleteDoc(doc(db, 'sharedMeals', docId));
  return today;
}

/**
 * Decline a shared meal by deleting the share doc.
 */
export async function declineSharedMeal(docId) {
  await deleteDoc(doc(db, 'sharedMeals', docId));
}

/* ── Share-via-link functions ── */

/**
 * Create a shareable link for a recipe. Writes to sharedLinks/{token}.
 * Returns the random 10-char token.
 */
export async function createShareLink(uid, recipe, createdByName = '') {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (let i = 0; i < 10; i++) token += chars[Math.floor(Math.random() * chars.length)];
  const cleanRecipe = JSON.parse(JSON.stringify(recipe));
  await setDoc(doc(db, 'sharedLinks', token), {
    recipe: cleanRecipe,
    createdBy: uid,
    // Stored at share time rather than looked up later: the recipient is a
    // stranger with no permission to read the sharer's profile, and "Dan shared
    // a recipe with you" is most of what makes the page make sense.
    createdByName: String(createdByName || '').trim(),
    createdAt: new Date().toISOString(),
  });
  return token;
}

/**
 * Load a shared recipe by token. Returns { recipe, sharedByName } — or null
 * when the link is dead.
 *
 * The name is returned BESIDE the recipe rather than on it: the recipe object
 * is exactly what gets written into the recipient's own library when they save
 * it, and a "sharedByName" riding along would be saved with it and then show up
 * on their copy forever.
 *
 * Tries the public /api/shared-recipe endpoint first so unauthenticated
 * external users can open a shared link. Falls back to a direct Firestore
 * read for signed-in users (or if the API call fails).
 */
export async function loadSharedRecipe(token) {
  try {
    const res = await fetch(`/api/shared-recipe?token=${encodeURIComponent(token)}`);
    if (res.ok) {
      const data = await res.json();
      if (data?.recipe) return { recipe: data.recipe, sharedByName: data.createdByName || '' };
    } else if (res.status === 404) {
      return null;
    }
    // Other errors (500, network): fall through to direct read
  } catch {
    // Network/etc. — fall through to direct read
  }
  try {
    const snap = await getDoc(doc(db, 'sharedLinks', token));
    if (!snap.exists()) return null;
    const d = snap.data();
    return { recipe: d.recipe, sharedByName: d.createdByName || '' };
  } catch {
    return null;
  }
}

/**
 * A restaurant shared from the Eating Out page (the app writes it): returns
 * { spot, sharedByName }, or null when the link is dead or isn't a spot.
 * sharedLinks/{token} is world-readable by `get`, so this works signed out.
 */
export async function loadSharedSpot(token) {
  const snap = await getDoc(doc(db, 'sharedLinks', token));
  if (!snap.exists()) return null;
  const d = snap.data();
  if (!d?.spot || typeof d.spot !== 'object') return null;
  return { spot: d.spot, sharedByName: String(d.createdByName || '').trim() };
}

/* ── Air fryer: one public link to your table ── */

// Where the token lives once it exists. Kept on the user doc rather than
// generated fresh each time, because the whole point is a link you can put in
// the family group chat once — a second press must hand back the SAME url, or
// every link you've ever sent quietly stops being the one you're looking at.
const AIR_FRYER_TOKEN_FIELD = 'airFryerShareToken';

/**
 * The public link to your air fryer table, creating it on first use.
 * Returns the token.
 *
 * The doc holds a POINTER — `{ kind, createdBy }` and nothing else. The table
 * is read off your user doc by /api/air-fryer-share at open time, so the link
 * is always current and there is no "publish" step to forget. It also means
 * revoking is a single delete rather than chasing copies.
 */
export async function createAirFryerShareLink(uid, createdByName = '') {
  const existing = await loadField(uid, AIR_FRYER_TOKEN_FIELD);
  if (typeof existing === 'string' && /^[A-Za-z0-9]{6,32}$/.test(existing)) {
    // Re-assert the pointer doc: cheap, and it heals a token whose doc was
    // deleted (revoked on another device, or a failed write) instead of
    // handing back a link that 404s.
    await setDoc(doc(db, 'sharedLinks', existing), {
      kind: 'air-fryer',
      createdBy: uid,
      createdByName: String(createdByName || '').trim(),
      createdAt: new Date().toISOString(),
    }, { merge: true });
    return existing;
  }

  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  for (let i = 0; i < 10; i++) token += chars[Math.floor(Math.random() * chars.length)];
  await setDoc(doc(db, 'sharedLinks', token), {
    kind: 'air-fryer',
    createdBy: uid,
    createdByName: String(createdByName || '').trim(),
    createdAt: new Date().toISOString(),
  });
  await saveField(uid, AIR_FRYER_TOKEN_FIELD, token);
  return token;
}

/** The existing token, or '' when the table has never been shared. */
export async function getAirFryerShareToken(uid) {
  const existing = await loadField(uid, AIR_FRYER_TOKEN_FIELD);
  return typeof existing === 'string' && /^[A-Za-z0-9]{6,32}$/.test(existing) ? existing : '';
}

/**
 * Kill the link. Deletes the pointer doc first — that's what makes every copy
 * of the url stop working — and only then forgets the token, so a failure
 * mid-way leaves a token we can still revoke rather than an orphan doc serving
 * your table with nothing pointing at it.
 */
export async function revokeAirFryerShareLink(uid) {
  const token = await getAirFryerShareToken(uid);
  if (token) {
    try { await deleteDoc(doc(db, 'sharedLinks', token)); } catch {}
  }
  await saveField(uid, AIR_FRYER_TOKEN_FIELD, '');
}

/**
 * Load a shared air fryer table by token, for a visitor who is not signed in.
 *
 * Always through the API: the reader has no Firestore permission on the
 * owner's user doc, and shouldn't — the endpoint is what limits a public link
 * to the air-fryer fields.
 */
export async function loadSharedAirFryer(token) {
  if (!token) return null;
  const res = await fetch(`/api/air-fryer-share?token=${encodeURIComponent(token)}`);
  // 400 = a malformed token: to the visitor that's the same dead link as 404.
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`air-fryer-share ${res.status}`);
  return res.json();
}

/* ── Cookbook: one public link to all your recipes ── */

// Same design as the air fryer link above: one stable token kept on the user
// doc (a second press hands back the SAME url), and a pointer doc in
// sharedLinks that /api/cookbook-share follows to read your recipes live.
const COOKBOOK_TOKEN_FIELD = 'cookbookShareToken';
const isToken = t => typeof t === 'string' && /^[A-Za-z0-9]{6,32}$/.test(t);

/** The public link to your cookbook, creating it on first use. Returns the token. */
export async function createCookbookShareLink(uid, createdByName = '') {
  const existing = await loadField(uid, COOKBOOK_TOKEN_FIELD);
  const pointer = {
    kind: 'cookbook',
    createdBy: uid,
    createdByName: String(createdByName || '').trim(),
    createdAt: new Date().toISOString(),
  };
  if (isToken(existing)) {
    // Re-assert the pointer: heals a token whose doc was deleted elsewhere.
    await setDoc(doc(db, 'sharedLinks', existing), pointer, { merge: true });
    return existing;
  }
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let token = '';
  for (const b of bytes) token += chars[b % chars.length];
  await setDoc(doc(db, 'sharedLinks', token), pointer);
  await saveField(uid, COOKBOOK_TOKEN_FIELD, token);
  return token;
}

/** The existing token, or '' when the cookbook has never been shared. */
export async function getCookbookShareToken(uid) {
  const existing = await loadField(uid, COOKBOOK_TOKEN_FIELD);
  return isToken(existing) ? existing : '';
}

/** Kill the link: pointer doc first (that's what stops every copy), then the token. */
export async function revokeCookbookShareLink(uid) {
  const token = await getCookbookShareToken(uid);
  if (token) {
    try { await deleteDoc(doc(db, 'sharedLinks', token)); } catch {}
  }
  await saveField(uid, COOKBOOK_TOKEN_FIELD, '');
}

/** Load a shared cookbook by token, for a visitor who is not signed in. */
export async function loadSharedCookbook(token) {
  if (!token) return null;
  const res = await fetch(`/api/cookbook-share?token=${encodeURIComponent(token)}`);
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`cookbook-share ${res.status}`);
  return res.json();
}

/* ── Login tracking ── */

/**
 * Record a login event: increment loginCount, set lastLogin timestamp.
 */
export async function recordLogin(uid) {
  try {
    const ref = doc(db, 'users', uid);
    await setDoc(ref, {
      loginCount: increment(1),
      lastLogin: new Date().toISOString(),
    }, { merge: true });
  } catch (err) {
    console.error('recordLogin:', err);
  }
}

/* ── Admin: load all users ── */

/**
 * Load all user documents from Firestore (admin only).
 */
export async function loadAllUsers() {
  const snap = await getDocs(collection(db, 'users'));
  const users = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
  // Recipes live in the users/{uid}/data/recipes subcollection now, so the main
  // doc's `recipes` field is empty ([]) for every migrated user — which made the
  // admin dashboard report 0 recipes. Backfill each user's recipes from the
  // subcollection (parallel; falls back to any legacy inline array) so counts,
  // source breakdowns and cleanup logic are accurate again.
  await Promise.all(users.map(async (u) => {
    try {
      const rSnap = await getDoc(doc(db, 'users', u.uid, 'data', 'recipes'));
      const sub = rSnap.exists() ? (rSnap.data().recipes || []) : null;
      if (Array.isArray(sub) && sub.length > 0) u.recipes = sub;
    } catch { /* keep any inline recipes */ }
  }));
  return users;
}

/**
 * Daily snapshots of the admin users table, newest first (admin only).
 *
 * These are recorded, not derived: login counters and recipe counts have no
 * per-day history anywhere, so a day that wasn't captured is simply missing.
 * See api/snapshot-admin-metrics.js.
 *
 * Returns EVERY snapshot. There used to be a `limitDays = 120` slice here,
 * which cost nothing to remove because the query already read the whole
 * collection and then threw most of it away — the growth chart was capped at
 * four months by a filter applied after the download. Days past the cron's
 * detail window have no `users[]`, so they cost ~150 bytes each.
 */
export async function loadAdminSnapshots() {
  const snap = await getDocs(collection(db, 'adminSnapshots'));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.date || b.id).localeCompare(String(a.date || a.id)));
}

/**
 * Write today's snapshot from the browser — the "Snapshot now" button, and how
 * the history gets its first row instead of waiting for tomorrow's cron.
 * `users` is the admin table's already-loaded rows.
 */
export async function saveAdminSnapshot(date, users) {
  const rows = (users || []).map(u => ({
    uid: u.uid,
    email: u.email || '',
    displayName: u.displayName || '',
    recipeCount: (u.recipes || []).length,
    loginCount: u.loginCount || 0,
    lastLogin: u.lastLogin || '',
    mobileLoginCount: u.mobileLoginCount || 0,
    mobileLastLogin: u.mobileLastLogin || '',
    // `expoPushTokens` only — mirrors hasAppInstalled in AdminDashboard.
    appInstalled: Array.isArray(u.expoPushTokens) && u.expoPushTokens.length > 0,
  }));
  const totals = {
    users: rows.length,
    appInstalls: rows.filter(r => r.appInstalled).length,
    recipes: rows.reduce((n, r) => n + r.recipeCount, 0),
    webLogins: rows.reduce((n, r) => n + r.loginCount, 0),
    appLogins: rows.reduce((n, r) => n + r.mobileLoginCount, 0),
  };
  const takenAt = new Date().toISOString();
  // Stored rather than derived on read, so it survives the day being compacted
  // years from now — see compactOldDetail in api/snapshot-admin-metrics.js.
  const active = activeUsersIn({ users: rows, takenAt, date });
  if (Number.isFinite(active)) totals.activeUsers = active;

  await setDoc(doc(db, 'adminSnapshots', date), {
    date, takenAt, source: 'manual', totals, users: rows,
  });
  return totals;
}

/**
 * Delete a user document from Firestore (admin cleanup).
 */
export async function deleteUserDoc(uid) {
  await deleteDoc(doc(db, 'users', uid));
}

/**
 * Save recipes for a new user setup (admin flow).
 * Stores recipes under pendingSetups/{normalizedEmail}.
 */
export async function savePendingSetup(email, recipes) {
  const key = email.toLowerCase().trim();
  const ref = doc(db, 'pendingSetups', key);
  await setDoc(ref, { recipes, createdAt: new Date().toISOString() });
}

/**
 * Load and consume pending setup for a user by email.
 * Returns recipes array or null. Deletes the doc after loading.
 */
export async function loadPendingSetup(email) {
  const key = email.toLowerCase().trim();
  const ref = doc(db, 'pendingSetups', key);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  const data = snap.data();
  await deleteDoc(ref);
  return data.recipes || [];
}
