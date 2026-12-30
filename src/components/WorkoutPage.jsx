import { readDailyLog } from '../utils/dailyLogLocal';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { todayKey } from '../utils/localDate';
import { defaultGyms } from '../utils/gymDefaults';
import { subscribeWorkouts, writeWorkoutsMirror } from '../utils/workoutsSync';
import { createPortal, flushSync } from 'react-dom';
import { ComposedChart, Area, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, BarChart, Bar, ReferenceLine } from 'recharts';
import { doc, collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { saveField, loadField, saveWorkoutDraft, clearWorkoutDraft, loadPhoneWorkoutDraft, markPhoneDraftSavedOnWeb, newWorkoutId, withDailyLogArchive } from '../utils/firestoreSync';
import { rowsFromPhone, pickPhoneWorkout, withPhoneSessionSaved } from '../utils/phoneWorkout';
import { exportWorkoutHistoryToCSV } from '../utils/exportData';
import { parseSetValue, formatSeconds, computeSetStats } from '../utils/setValue';
import { ExerciseLibrary, effectiveMuscleGroup, videoSourceLabel } from './ExerciseLibrary';
import { AddExerciseModal } from './AddExerciseModal';
import { searchExercises, hasExactExercise, historyOnlyExercises } from '../utils/exerciseSearch';
import { EXERCISE_TYPES, DEFAULT_EXERCISE_TYPE, effectiveExerciseType, normalizeExerciseType, inferExerciseType } from '../utils/exerciseTypes';
import {
  entryBestE1rmLb, offsiteMarker, makeBodyweightLookupStrict, isBodyweightExercise,
} from '../utils/exerciseProgress';
import { cachedWhoopDaily, mergeWhoopDailyCache } from '../utils/whoopDaily';
import { loadWhoopHistory } from '../utils/whoopHistory';
import { loadOuraHistory, fetchOuraRecent } from '../utils/ouraClient';
import { StretchRoutines } from './StretchRoutines';
import { PrCelebration } from './PrCelebration';
import { SetPainPopover } from './SetPainPopover';
import { setPainFor, withSetPain } from '../utils/setPain';
import { isCardio } from '../utils/ouraLinks';
import { useOuraLinks } from '../hooks/useOuraLinks';
import { OuraLinkButton, OuraLinkPanel } from './OuraLink';
import { isWarmUpName as isWarmUp, withSetKind } from '../utils/setKind';
import { detectPersonalRecord, priorHistory } from '../utils/personalRecord';
import { galpinRateFor, withGalpinGoal, GALPIN_WEIGHT_PCT, GALPIN_VOLUME_PCT } from '../utils/galpinGoals';
import { applyDeloadToEntry, DELOAD_BG, DELOAD_BORDER, deloadDueFor, deloadRound, normalizeDeloadSettings, withoutDeload } from '../utils/deload';
import { DeloadTab } from './DeloadTab';
import {
  applyBodyweightToEntries, backfillBodyweightOnes, bodyweightLbForWeek, formatBodyweightLb,
  BODYWEIGHT_BACKFILL_FIELD,
} from '../utils/bodyweightLoad';
import {
  normalizeRoutine, buildCueSequence, isStretchWorkout, STRETCH_WORKOUT_SOURCE,
} from '../utils/stretchRoutine';
import {
  stretchSecondsByRegion, stretchEntriesByRegion, stretchGoalProgress, clampGoalMin,
  DEFAULT_STRETCH_GOAL_MIN,
} from '../utils/stretchGoal';
import {
  normalizeRomMeasurements, recordRomMeasurement, clearRomMeasurement,
} from '../utils/romMeasurements';
import {
  subscribeToSharedExercises, applySharedExerciseEdit, mergeExerciseLibraries,
} from '../utils/sharedExerciseLibrary';
import {
  normalizeTypePaused, isTypePaused as isPausedIn, typesInRotation,
  toggleTypePaused, withoutTypePause, pausedLast,
} from '../utils/workoutTypeRotation';
import { loadHabitLog, saveHabitLogCells } from '../utils/habitLogYears';
import { periodKey } from '../utils/habitOutstanding';
import { BodyHeatmap, nameToMuscles } from './BodyHeatmap';
import { stretchPoseMuscleNames } from '../utils/stretchMuscles';
import { ExerciseDemo, ExerciseMuscles } from './ExerciseDemo';
import ExerciseChart from './ExerciseChart';
import ExerciseProgressTracker from './ExerciseProgressTracker';
import RelativeStrength from './RelativeStrength';
import WeeklyOverload from './WeeklyOverload';
import styles from './WorkoutPage.module.css';
import { workoutCalendarCategory, CAL_ICON, CAL_LABEL } from '../utils/workoutCategory';
import { pastedImageFile } from '../utils/clipboardImage';
import { cycleEntrySet } from '../utils/setTapCycle';

const CHART_METRICS = {
  avgReps: { label: 'Avg Reps', field: 'avgReps' },
  totalReps: { label: 'Total Reps', field: 'totalReps' },
  maxReps: { label: 'Max Reps', field: 'maxReps' },
  weight: { label: 'Weight', field: 'totalWeight', isWeight: true },
  maxWeight: { label: 'Max Weight', field: 'maxWeight', isWeight: true },
  // The one number that moves when you add weight OR reps. Same Epley (and rep
  // cap) the Progress page classifies on, so a rising line here can't sit next
  // to a "Decreasing" verdict there.
  e1rm: { label: 'Est. 1RM', field: 'e1rm', isWeight: true },
  // Est. 1RM as a multiple of that day's bodyweight. NOT isWeight: the ratio is
  // unitless, so running it through the kg/lb conversion would be wrong. Only
  // offered when there are weigh-ins behind it — see metricEntries below.
  e1rmPerBw: { label: 'Strength ÷ bodyweight', field: 'e1rmPerBw' },
};

const NUM_CHART_SLOTS = 8;

const MUSCLE_GROUPS = ['Chest', 'Back', 'Legs', 'Shoulders', 'Biceps', 'Triceps', 'Abs', 'Forearms', 'Cardio', 'Yoga', 'Heat', 'Whole Body'];


const GYMS_KEY = 'sunday-workout-gyms';
// Deload settings: user-doc field shared with the phone + local paint cache.
const DELOAD_FIELD = 'deloadSettings';
const DELOAD_KEY = 'sunday-deload-settings';

/** The account's own list, or null when it has none (see defaultGyms). */
function loadGyms() {
  try {
    const v = JSON.parse(localStorage.getItem(GYMS_KEY));
    if (Array.isArray(v) && v.length > 0) {
      return v.map(g => (typeof g === 'string' ? g.trim() : '')).filter(Boolean);
    }
  } catch { /* fall through */ }
  return null;
}

function saveGyms(data, uid) {
  localStorage.setItem(GYMS_KEY, JSON.stringify(data));
  if (uid) saveField(uid, 'gyms', data);
}

// ── Workout weight unit (lb | kg) ────────────────────────────────────────
// Weights are ALWAYS stored canonically in pounds (lb); this preference only
// changes how they're displayed and entered. Synced to the user doc field
// `workoutWeightUnit` and shared with the mobile app.
const WEIGHT_UNIT_KEY = 'sunday-workout-weight-unit';
const LB_PER_KG = 2.2046226218; // 1 kg = 2.2046226218 lb

function loadWeightUnit() {
  try { return localStorage.getItem(WEIGHT_UNIT_KEY) === 'kg' ? 'kg' : 'lb'; } catch { return 'lb'; }
}

function saveWeightUnit(unit, uid) {
  try { localStorage.setItem(WEIGHT_UNIT_KEY, unit); } catch { /* ignore */ }
  if (uid) saveField(uid, 'workoutWeightUnit', unit);
}

// Round a number to at most 1 decimal, dropping a trailing .0.
function roundWeight(n) {
  const r = Math.round(n * 10) / 10;
  return r;
}

// Canonical lb value (number|string) → display number in `unit` (or null when blank/NaN).
function lbToUnitNum(lb, unit) {
  const n = typeof lb === 'number' ? lb : parseFloat(lb);
  if (!isFinite(n)) return null;
  return unit === 'kg' ? roundWeight(n / LB_PER_KG) : roundWeight(n);
}

// Canonical lb string → display string for an input value ('' stays '').
function lbToUnitStr(lbStr, unit) {
  if (lbStr === '' || lbStr == null) return '';
  const v = lbToUnitNum(lbStr, unit);
  return v == null ? '' : String(v);
}

// User-entered display string (in `unit`) → canonical lb string ('' stays '').
function unitToLbStr(inputStr, unit) {
  if (inputStr === '' || inputStr == null) return '';
  const n = parseFloat(inputStr);
  if (!isFinite(n)) return '';
  return unit === 'kg' ? String(Math.round(n * LB_PER_KG * 100) / 100) : String(roundWeight(n));
}

// Weight input that displays/edits in the active unit while persisting lb.
// Uses a focus buffer so decimal typing (e.g. "62.5" kg) isn't mangled by the
// lb round-trip. Mirrors WeightTextInput in the mobile app's workout screen —
// keep the two in sync.
function WeightInput({ valueLb, unit, onCommitLb, className, style, placeholder, title, onClick }) {
  const [buf, setBuf] = useState(null); // null => not focused, show derived value
  const shown = buf != null ? buf : lbToUnitStr(valueLb, unit);
  // Don't rewrite storage when the shown value still matches the canonical value
  // in the active unit. Without this, merely clicking into a kg field and out
  // again re-saved a rounded-back lb number — 132 lb displays as 59.9 kg, which
  // converts back to 132.06 lb — silently editing a weight the user never
  // touched and flagging the entry as changed.
  const isUnchanged = (text) => text === lbToUnitStr(valueLb, unit);
  // Commit on every keystroke rather than waiting for blur. Blur normally fires
  // first when you click a button in the DOM, but not when a focused input is
  // UNMOUNTED — which is exactly what the chart-edit popup does when it closes,
  // so a freshly typed weight could be dropped. `buf` still drives what's
  // displayed, so the field doesn't fight the user by re-rounding mid-typing.
  // (This is the web half of the mobile "weights don't save" fix.)
  const push = (text) => {
    setBuf(text);
    if (isUnchanged(text)) return;
    onCommitLb(unitToLbStr(text, unit));
  };
  return (
    <input
      className={className}
      style={style}
      type="text"
      inputMode="decimal"
      value={shown}
      title={title}
      placeholder={placeholder != null ? placeholder : unit}
      onClick={onClick}
      onFocus={() => setBuf(lbToUnitStr(valueLb, unit))}
      onChange={e => push(e.target.value)}
      onBlur={() => {
        // A blur with no buffer isn't an edit — committing '' here would WIPE the
        // stored weight.
        if (buf == null) return;
        if (!isUnchanged(buf)) onCommitLb(unitToLbStr(buf, unit));
        setBuf(null);
      }}
    />
  );
}

const DEFAULT_WORKOUT_TYPES = ['Push', 'Pull', 'Legs', 'Full Body', 'Yoga'];

// The workout a stretch routine files itself under when it hasn't picked one —
// what every routine did before the per-routine choice existed.
const STRETCH_DEFAULT_WORKOUT_TYPE = 'Yoga';

const LOG_COLUMN_DEFS = [
  { id: 'group', default: 100, min: 60 },
  { id: 'exercise', default: 220, min: 120 },
  { id: 'notes', default: 220, min: 120 },
  { id: 'time', default: 60, min: 40 },
  // Set columns hold the reps input plus the 16px ✓ completion toggle. min was
  // raised past the old 44px default on purpose: loadColWidths drops any saved
  // width below `min`, so previously-resized columns migrate up to the new
  // default instead of squeezing the toggle out.
  { id: 's1', default: 62, min: 50 },
  { id: 's2', default: 62, min: 50 },
  { id: 's3', default: 62, min: 50 },
  { id: 's4', default: 62, min: 50 },
  // Holds the weight input plus the ↕ per-set and BW body-weight toggles; min
  // raised with the BW button so a narrower saved width migrates up (see s1).
  { id: 'weight', default: 108, min: 100 },
  { id: 'per', default: 80, min: 64 },
  { id: 'total', default: 70, min: 50 },
  { id: 'remove', default: 32, min: 28 },
];
const COL_WIDTHS_KEY = 'sunday-workout-log-col-widths';
const DEFAULT_COL_WIDTHS = LOG_COLUMN_DEFS.reduce((acc, c) => { acc[c.id] = c.default; return acc; }, {});

// Saved widths are merged over the defaults rather than replacing them, so a
// column added after the user last resized still gets its default, and any
// saved width below the column's `min` is discarded (it migrates up instead of
// staying squeezed).
function loadWidthsFor(storageKey, defs) {
  const defaults = defs.reduce((acc, c) => { acc[c.id] = c.default; return acc; }, {});
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey)) || {};
    const merged = { ...defaults };
    for (const c of defs) {
      if (typeof saved[c.id] === 'number' && saved[c.id] >= c.min) {
        merged[c.id] = saved[c.id];
      }
    }
    return merged;
  } catch { return defaults; }
}

function loadColWidths() {
  return loadWidthsFor(COL_WIDTHS_KEY, LOG_COLUMN_DEFS);
}

// The History table renders one row per logged exercise, and every row is a
// spreadsheet line: ~19 native inputs/selects/buttons. That measures at ~5ms a
// row of browser layout — a decade-long log (13k+ rows) is minutes of work, and
// even a few hundred rows is over a second. So the table renders roughly a
// screenful and grows by the same amount as you scroll toward the bottom.
const HISTORY_ROW_PAGE = 60;

const EMPTY_OPTIONS = [];

/**
 * A <select> that keeps only its current value in the DOM until the user is
 * about to use it. The History table renders four of these per row, and at
 * ~43 <option> nodes a row they were over half of the whole page's DOM.
 * flushSync gets the real list rendered before the browser opens the native
 * popup, so the first click still shows every choice.
 */
function LazyOptionSelect({ value, options, placeholder, ...rest }) {
  const [expanded, setExpanded] = useState(false);
  const expand = () => { if (!expanded) flushSync(() => setExpanded(true)); };
  // Collapsed, the one selected value is all that has to be in the DOM. With
  // no value there's nothing to collapse to, so render the list as before.
  // Expanded, a value missing from the list is prepended — <option> matching
  // is case-sensitive, so a near-miss would otherwise render as blank.
  const list = expanded || !value
    ? (value && !options.includes(value) ? [value, ...options] : options)
    : [value];
  return (
    <select
      {...rest}
      value={value}
      onMouseDown={expand}
      onTouchStart={expand}
      onFocus={expand}
      onKeyDown={expand}
    >
      {placeholder != null && <option value="">{placeholder}</option>}
      {list.map(o => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

// History table columns. Unlike the Log table these are also hideable, so each
// def carries a label for the "Columns" menu. `cls` is the existing CSS class
// that supplies the cell's text alignment (widths now come from the colgroup).
const HISTORY_COLUMN_DEFS = [
  { id: 'select', label: 'Select', default: 34, min: 28, cls: 'logSelectCol' },
  { id: 'date', label: 'Date', default: 150, min: 90, cls: 'historyMetaCol' },
  { id: 'location', label: 'Location', default: 118, min: 70, cls: 'historyMetaCol' },
  { id: 'type', label: 'Type', default: 118, min: 70, cls: 'historyMetaCol' },
  { id: 'group', label: 'Group', default: 110, min: 60, cls: 'logGroupCol' },
  { id: 'exercise', label: 'Exercise', default: 200, min: 120, cls: 'logExerciseCol' },
  { id: 'notes', label: 'Notes', default: 200, min: 100, cls: 'logNotesCol' },
  { id: 's1', label: 'Set 1', default: 62, min: 50, cls: 'logSetCol' },
  { id: 's2', label: 'Set 2', default: 62, min: 50, cls: 'logSetCol' },
  { id: 's3', label: 'Set 3', default: 62, min: 50, cls: 'logSetCol' },
  { id: 's4', label: 'Set 4', default: 62, min: 50, cls: 'logSetCol' },
  { id: 'weight', label: 'Weight', default: 88, min: 64, cls: 'logWeightCol' },
  { id: 'per', label: 'Per leg/arm', default: 80, min: 64, cls: 'logPerCol' },
  { id: 'total', label: 'Total', default: 70, min: 50, cls: 'logTotalCol' },
  { id: 'remove', label: 'Delete', default: 32, min: 28, cls: 'logRemoveCol' },
];
const HISTORY_COL_WIDTHS_KEY = 'sunday-workout-history-col-widths';
const HISTORY_HIDDEN_COLS_KEY = 'sunday-workout-history-hidden-cols';

function loadHistoryColWidths() {
  return loadWidthsFor(HISTORY_COL_WIDTHS_KEY, HISTORY_COLUMN_DEFS);
}

function loadHistoryHiddenCols() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_HIDDEN_COLS_KEY));
    if (!Array.isArray(saved)) return [];
    // Drop ids from an older column set so a stale entry can't hide nothing
    // (or, worse, shift the colgroup out of step with the rendered cells).
    return saved.filter(id => HISTORY_COLUMN_DEFS.some(c => c.id === id));
  } catch { return []; }
}

function daysSince(dateStr) {
  if (!dateStr) return null;
  const ms = Date.now() - new Date(dateStr + 'T00:00:00').getTime();
  return Math.max(0, Math.floor(ms / 86400000));
}

const STORAGE_KEY = 'sunday-workout-log';
const LIBRARY_KEY = 'sunday-exercise-library';
const WORKOUT_TYPES_KEY = 'sunday-workout-types';

// Ensure every workout has a stable id. Legacy localStorage data + CSV
// imports may not. The diff-aware Firestore writer needs an id per
// workout to route writes/deletes to the correct subcollection doc.
function ensureWorkoutIds(workouts) {
  if (!Array.isArray(workouts)) return [];
  return workouts.map(w => (w?.id ? w : { ...w, id: newWorkoutId() }));
}

function loadWorkouts() {
  try { return ensureWorkoutIds(JSON.parse(localStorage.getItem(STORAGE_KEY)) || []); } catch { return []; }
}

/**
 * Mirror the workout log into localStorage — a CACHE, never the record.
 *
 * The log itself lives in Firestore (users/{uid}/workouts, one doc per
 * workout). Ten years of it has outgrown the 5 MiB per-origin quota: 3,590
 * workouts serialise to 3.3 MB of JSON, and browsers charge localStorage in
 * UTF-16, so it bills as roughly 6.6 MiB.
 *
 * This used to be a bare setItem as the FIRST statement of saveWorkouts. Once
 * the log crossed the quota every save threw QuotaExceededError on that line —
 * before the line that writes to Firestore, and before the "Workout saved!"
 * alert. React state had already been set, so the workout sat on screen looking
 * saved and was gone on the next reload, with no error and no confirmation
 * popup. That is the whole bug: a failing CACHE took the actual save down with
 * it, and the missing popup was the only visible symptom.
 *
 * So the cache degrades instead of throwing — the full list if it fits, else the
 * most recent N, else nothing. A missing cache costs a slower first paint; a
 * failed cloud write costs the workout.
 *
 * Storing a SHORT list here is safe: the delete half of the Firestore diff is
 * baselined on _lastSyncedWorkouts, which is in-memory and starts empty on every
 * page load, so a truncated cache produces upserts and never deletes. It cannot
 * turn into a mass deletion of history.
 */
function cacheWorkoutsLocally(data) {
  // One implementation, shared with the live subscription in workoutsSync —
  // two copies of the shrink rule would drift, and the failure mode of the
  // loser is a mirror that never refreshes.
  writeWorkoutsMirror(Array.isArray(data) ? data : []);
}

function saveWorkouts(data, uid) {
  cacheWorkoutsLocally(data);
  if (!uid) return;
  // Was fire-and-forget, so a rejected write looked exactly like a successful
  // one and the workout vanished on the next reload — the same failure mode
  // saveLibrary below was already fixed for. Surface it instead of losing it.
  saveField(uid, 'workoutLog', data).catch(err => {
    console.error('[saveWorkouts] cloud save failed:', err);
    alert(`Saved on this device, but syncing to the cloud failed: ${err?.message || err}. It will not show on your phone yet — try saving again.`);
  });
}

function loadLibrary() {
  try { return JSON.parse(localStorage.getItem(LIBRARY_KEY)) || []; } catch { return []; }
}

/**
 * The LEGACY per-account copy of the library.
 *
 * The list itself now lives in sharedData/exerciseLibrary and is written by
 * commitLibrary → applySharedExerciseEdit. This mirror is still written for two
 * reasons, both temporary:
 *
 *  1. The mobile app still merges an account's own rows in behind the shared
 *     ones, so nothing anybody already had disappears the day this ships — even
 *     if the /sharedData rule turns out not to be deployed yet.
 *  2. It is the rollback: revert the client and the list is still here.
 *
 * Both go away once the shared document is confirmed populated. See
 * PrepDay's docs/shared-exercise-library.md.
 */
function saveLibrary(data, uid) {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(data));
  if (uid) {
    saveField(uid, 'exerciseLibrary', data).catch(err => {
      // This used to be fire-and-forget, so a rejected write looked like the
      // exercise saved — it just vanished on the next reload. The likeliest
      // rejection is the 1 MiB per-document cap: exerciseLibrary shares the
      // user doc with habitLog, habits, ingredientsDb and the rest, and
      // Firestore refuses any write that would push the doc past the limit.
      const msg = String(err?.message || err);
      const sizeRelated = /too large|exceeds|maximum|INVALID_ARGUMENT|longer than/i.test(msg);
      alert(sizeRelated
        ? 'Could not save the exercise: your profile document has hit Firestore\'s 1 MB limit, '
          + 'so nothing new can be written to it. Check the storage banner — something needs to '
          + 'move out of the main profile before new exercises will stick.'
        : `Could not save the exercise: ${msg}`);
    });
  }
}

function loadWorkoutTypes() {
  try {
    const raw = localStorage.getItem(WORKOUT_TYPES_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) return arr.map(s => String(s)).filter(Boolean);
    }
  } catch { /* fall through */ }
  return [...DEFAULT_WORKOUT_TYPES];
}

function saveWorkoutTypes(data, uid) {
  localStorage.setItem(WORKOUT_TYPES_KEY, JSON.stringify(data));
  if (uid) saveField(uid, 'workoutTypes', data);
}

// Explicit category per workout type name, so the calendar buckets a type by
// the user's choice rather than guessing from the name. Shape:
// { [typeName]: 'weights' | 'cardio' | 'yoga' | 'pt' }. Synced to the user doc and
// shared with the mobile app via users/{uid}.workoutTypeCategories.
const WORKOUT_TYPE_CATEGORIES_KEY = 'sunday-workout-type-categories';
const WORKOUT_CATEGORIES = ['weights', 'cardio', 'yoga', 'pt'];

// Best-effort category from a type's name; used to seed the explicit category
// when a new type is added (the user can still override it). Delegates to the
// calendar's own classifier with no explicit map, so the seed and the bucket
// can't disagree.
function guessWorkoutCategory(name) {
  return workoutCalendarCategory({ workoutType: name || '' }, null);
}

function loadWorkoutTypeCategories() {
  try {
    const raw = localStorage.getItem(WORKOUT_TYPE_CATEGORIES_KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') return obj;
    }
  } catch { /* fall through */ }
  return {};
}

function saveWorkoutTypeCategories(map, uid) {
  localStorage.setItem(WORKOUT_TYPE_CATEGORIES_KEY, JSON.stringify(map));
  if (uid) saveField(uid, 'workoutTypeCategories', map);
}

// Paused workout types. Shape: { [typeName]: true } — an unpaused type has its
// key DELETED rather than set to false, so the map only ever lists the paused
// ones and `Object.keys(...).length` is the count.
//
// A pause is NOT a skip. A skip says "not today", moves the days-ago counter,
// and leaves the type in the rotation; a pause says "leave me out of the
// rotation entirely until I say otherwise" — an injury, a season, a gym you
// don't have access to this month. So it deliberately does not touch the
// days-ago counter: unpause and you are however overdue you actually are.
//
// Synced to users/{uid}.workoutTypePaused and honoured by the mobile app too.
const WORKOUT_TYPE_PAUSED_KEY = 'sunday-workout-type-paused';

function loadWorkoutTypePaused() {
  try {
    const raw = localStorage.getItem(WORKOUT_TYPE_PAUSED_KEY);
    if (raw) {
      return normalizeTypePaused(JSON.parse(raw));
    }
  } catch { /* fall through */ }
  return {};
}

function saveWorkoutTypePaused(map, uid) {
  localStorage.setItem(WORKOUT_TYPE_PAUSED_KEY, JSON.stringify(map));
  if (uid) saveField(uid, 'workoutTypePaused', map);
}

const SKIP_DATES_KEY = 'sunday-workout-type-skip-dates';

function loadSkipDates() {
  try {
    const raw = localStorage.getItem(SKIP_DATES_KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') return obj;
    }
  } catch { /* fall through */ }
  return {};
}

function saveSkipDates(map, uid) {
  localStorage.setItem(SKIP_DATES_KEY, JSON.stringify(map));
  if (uid) saveField(uid, 'workoutTypeSkipDates', map);
}

// Today's date key, built from LOCAL calendar parts.
//
// This was new Date().toISOString().slice(0, 10) — UTC. East of UTC that's
// harmless, but at UTC-4 every evening after 8pm rolled the tracker over to
// TOMORROW: the Log Workout header read 08/26 on the evening of the 25th, an
// evening session saved under the next day's date, and the "Nd ago" pills
// (which measure from the real local today) disagreed with the date on screen
// by one. The other toISOString() day-keys in this file are safe because they
// pin the time to local noon first; this one ran off the current time.
function todayStr() {
  return todayKey();
}

function formatDate(d) {
  if (!d) return '';
  const date = new Date(d + 'T00:00:00');
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function emptyEntry() {
  return { group: '', exercise: '', sets: ['', '', '', ''], perArm: false, weight: '', notes: '', time: '2:00' };
}

// Recompute derived fields from the user-editable fields. Used by both
// the Log Workout save path and the History inline-edit path so cell
// edits keep totalReps/maxReps/avgReps/totalSeconds/maxSeconds/
// totalWeight/maxWeight in sync. Rep stats sum only rep cells; time
// stats sum only time cells (30s, 2m, 1:30 — see utils/setValue).
function enrichEntry(e) {
  const { editedFields: _editedFields, ...rest } = e;
  const sets = Array.isArray(rest.sets) ? rest.sets : [];
  const stats = computeSetStats(sets);
  const { totalReps, maxReps, avgReps, totalSeconds, maxSeconds } = stats;

  // Compute representative weight + max for stats. When per-set mode is
  // on, derive `weight` from the first non-empty setWeights value so any
  // older clients (or this app's history-flat list views) still render a
  // sensible number; maxWeight reflects the heaviest single set × 2 if
  // per-arm.
  let representativeWeight = rest.weight;
  let perSetMax = 0;
  if (rest.useSetWeights && Array.isArray(rest.setWeights)) {
    const nums = rest.setWeights
      .map(v => parseFloat(v || ''))
      .filter(n => !isNaN(n));
    if (nums.length > 0) {
      perSetMax = Math.max(...nums);
      const firstNonEmpty = rest.setWeights.find(v => (v || '').toString().trim() !== '');
      if (firstNonEmpty != null) representativeWeight = firstNonEmpty;
    }
  }
  const baseWeight = rest.useSetWeights && perSetMax > 0
    ? perSetMax
    : (parseFloat(rest.weight) || 0);
  const totalWeight = rest.perArm ? baseWeight * 2 : baseWeight;

  return {
    ...rest,
    weight: representativeWeight,
    totalReps,
    maxReps,
    avgReps,
    totalSeconds,
    maxSeconds,
    totalWeight,
    maxWeight: totalWeight,
  };
}

const DEFAULT_LOG_ENTRY_COUNT = 8;

function blankEntries(n = DEFAULT_LOG_ENTRY_COUNT) {
  return Array.from({ length: n }, () => emptyEntry());
}

function padToMin(entries, min = DEFAULT_LOG_ENTRY_COUNT) {
  if (entries.length >= min) return entries;
  return [...entries, ...blankEntries(min - entries.length)];
}

// ---- CSV import ----------------------------------------------------------
// Splits one line of a tab- or comma-separated CSV. Returns array of cells.
function splitCsvLine(line, delim) {
  // Naive split — the source spreadsheet doesn't quote fields.
  return line.split(delim).map(s => s.trim());
}

function detectDelim(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const tabs = (firstLine.match(/\t/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  return tabs >= commas ? '\t' : ',';
}

function isJunkCell(v) {
  if (v == null) return true;
  const s = String(v).trim();
  return !s || /^#(N\/A|DIV\/0!|ERROR!|VALUE!|REF!|NAME\?|NULL!)/i.test(s);
}

function cleanInt(v) {
  if (isJunkCell(v)) return '';
  const n = parseFloat(String(v).trim());
  return isNaN(n) ? '' : String(n);
}

function cleanFloat(v) {
  if (isJunkCell(v)) return '';
  const n = parseFloat(String(v).trim());
  return isNaN(n) ? '' : n;
}

// Parse "M/D/YYYY" or "YYYY-MM-DD" → "YYYY-MM-DD"
function normalizeDate(s) {
  if (!s) return '';
  const t = String(s).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return '';
  let yyyy = m[3];
  if (yyyy.length === 2) yyyy = (parseInt(yyyy) >= 70 ? '19' : '20') + yyyy;
  const mm = String(parseInt(m[1])).padStart(2, '0');
  const dd = String(parseInt(m[2])).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

// Find a column index by trying any of several header aliases (case-insensitive,
// allows leading/trailing whitespace).
function findCol(headers, aliases) {
  const norm = headers.map(h => h.trim().toLowerCase());
  for (const alias of aliases) {
    const i = norm.indexOf(alias.toLowerCase());
    if (i >= 0) return i;
  }
  return -1;
}

// Robust split — handles quoted CSV fields (Google Sheets CSV export wraps
// any field containing a comma/quote/newline in double quotes and escapes
// embedded quotes by doubling them).
function splitCsvLineQuoted(line, delim) {
  if (delim !== ',') return splitCsvLine(line, delim);
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === delim) { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parse a workout CSV (the user's spreadsheet format) into the workoutLog
 * shape, plus a per-row cleaning report so the user can see exactly which
 * cells we sanitized and which rows we had to skip.
 */
const WORKOUT_TARGET_OPTIONS = [
  { value: 'ignore', label: 'Ignore' },
  { value: 'group', label: 'Group' },
  { value: 'exercise', label: 'Exercises' },
  { value: 'date', label: 'Date' },
  { value: 'gym', label: 'Gym' },
  { value: 'notes', label: 'Notes' },
  { value: 'rest', label: 'Rest Time' },
  { value: 'set1', label: 'Set 1' },
  { value: 'set2', label: 'Set 2' },
  { value: 'set3', label: 'Set 3' },
  { value: 'set4', label: 'Set 4' },
  { value: 'perSide', label: 'Per Arm/Leg' },
  { value: 'totalWt', label: 'Total Weight' },
  { value: 'workoutType', label: 'Workout Type' },
];

const WORKOUT_TARGET_BY_DISPLAY = {
  Group: 'group',
  Exercises: 'exercise',
  Date: 'date',
  Gym: 'gym',
  Notes: 'notes',
  'Rest Time': 'rest',
  'Set 1': 'set1',
  'Set 2': 'set2',
  'Set 3': 'set3',
  'Set 4': 'set4',
  'Per Arm/Leg': 'perSide',
  'Total Weight': 'totalWt',
  'Workout Type': 'workoutType',
};

function getCsvHeadersAndSample(text) {
  if (!text || !text.trim()) return { headers: [], sampleRow: [], delim: ',' };
  const delim = detectDelim(text);
  const cleaned = text.replace(/^﻿/, '');
  const lines = cleaned.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], sampleRow: [], delim };
  const headers = splitCsvLineQuoted(lines[0], delim);
  const sampleRow = lines.length > 1 ? splitCsvLineQuoted(lines[1], delim) : [];
  return { headers, sampleRow, delim };
}

function deriveColMapOverride(parsedColMap, ncols) {
  const result = {};
  for (let i = 0; i < ncols; i++) result[i] = 'ignore';
  for (const [display, idx] of Object.entries(parsedColMap || {})) {
    if (idx >= 0 && WORKOUT_TARGET_BY_DISPLAY[display]) {
      result[idx] = WORKOUT_TARGET_BY_DISPLAY[display];
    }
  }
  return result;
}

function parseWorkoutCsv(text, overrideMap = null, defaultGym = '') {
  const delim = detectDelim(text);
  // Strip BOM (Google Sheets CSV export sometimes prepends one).
  const cleaned = text.replace(/^﻿/, '');
  const lines = cleaned.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length === 0) return { workouts: [], skippedRows: [], cleanings: [], headers: [], colMap: {}, sampleRow: [], delim: delim };
  const headers = splitCsvLineQuoted(lines[0], delim);

  let colGroup, colExercise, colDate, colGym, colNotes, colRest, colSet1, colSet2, colSet3, colSet4, colPerSide, colTotalWt, colWorkoutType;

  if (overrideMap && Object.keys(overrideMap).length > 0) {
    colGroup = colExercise = colDate = colGym = colNotes = colRest = -1;
    colSet1 = colSet2 = colSet3 = colSet4 = colPerSide = colTotalWt = colWorkoutType = -1;
    for (const [idxStr, target] of Object.entries(overrideMap)) {
      const idx = Number(idxStr);
      if (target === 'group') colGroup = idx;
      else if (target === 'exercise') colExercise = idx;
      else if (target === 'date') colDate = idx;
      else if (target === 'gym') colGym = idx;
      else if (target === 'notes') colNotes = idx;
      else if (target === 'rest') colRest = idx;
      else if (target === 'set1') colSet1 = idx;
      else if (target === 'set2') colSet2 = idx;
      else if (target === 'set3') colSet3 = idx;
      else if (target === 'set4') colSet4 = idx;
      else if (target === 'perSide') colPerSide = idx;
      else if (target === 'totalWt') colTotalWt = idx;
      else if (target === 'workoutType') colWorkoutType = idx;
    }
  } else {
    colGroup        = findCol(headers, ['group']);
    colExercise     = findCol(headers, ['exercises', 'exercise']);
    colDate         = findCol(headers, ['date']);
    colGym          = findCol(headers, ['gym', 'location']);
    colNotes        = findCol(headers, ['notes', 'note']);
    colRest         = findCol(headers, ['rest time', 'rest', 'time']);
    colSet1         = findCol(headers, ['set 1', 'set1', 's1', 'reps 1', 'set1 reps']);
    colSet2         = findCol(headers, ['set 2', 'set2', 's2', 'reps 2', 'set2 reps']);
    colSet3         = findCol(headers, ['set 3', 'set3', 's3', 'reps 3', 'set3 reps']);
    colSet4         = findCol(headers, ['set 4', 'set4', 's4', 'reps 4', 'set4 reps']);
    colPerSide      = findCol(headers, ['per arm/leg', 'per arm', 'per side', 'weight per side']);
    colTotalWt      = findCol(headers, ['total weight', 'weight']);
    colWorkoutType  = findCol(headers, ['workout type', 'type']);

    // Positional fallback only on auto-detect: if Set 1–4 weren't matched by
    // name but the row has a known anchor on each side (Notes/Date on the
    // left, Per Arm/Leg or Total Weight on the right), infer by position.
    if (colSet1 < 0 || colSet2 < 0 || colSet3 < 0 || colSet4 < 0) {
      const leftAnchor = colNotes >= 0 ? colNotes : (colGym >= 0 ? colGym : colDate);
      const rightAnchor = colPerSide >= 0 ? colPerSide : (colTotalWt >= 0 ? colTotalWt : -1);
      if (leftAnchor >= 0 && rightAnchor > leftAnchor) {
        const gap = rightAnchor - leftAnchor - 1;
        if (gap === 5) {
          if (colRest < 0) colRest = leftAnchor + 1;
          if (colSet1 < 0) colSet1 = leftAnchor + 2;
          if (colSet2 < 0) colSet2 = leftAnchor + 3;
          if (colSet3 < 0) colSet3 = leftAnchor + 4;
          if (colSet4 < 0) colSet4 = leftAnchor + 5;
        } else if (gap === 4) {
          if (colSet1 < 0) colSet1 = leftAnchor + 1;
          if (colSet2 < 0) colSet2 = leftAnchor + 2;
          if (colSet3 < 0) colSet3 = leftAnchor + 3;
          if (colSet4 < 0) colSet4 = leftAnchor + 4;
        }
      }
    }
  }

  if (colDate < 0 || colExercise < 0) {
    throw new Error('CSV must have Date and Exercises columns mapped (use the column-mapping panel below).');
  }

  // Helper that records cleaned-cell details for the report.
  function cleanCell(raw, colName, type, fixes) {
    if (raw == null || raw === '') return '';
    const s = String(raw).trim();
    if (!s) return '';
    if (isJunkCell(s)) {
      fixes.push(`${colName}: removed "${s}"`);
      return '';
    }
    if (type === 'int' || type === 'float') {
      const n = parseFloat(s);
      if (isNaN(n)) {
        fixes.push(`${colName}: not a number "${s}"`);
        return '';
      }
      return type === 'int' ? String(n) : n;
    }
    return s;
  }

  const byDate = new Map();
  const skippedRows = [];
  const cleanings = []; // [{ lineNum, date, exercise, fixes: [...] }]

  for (let i = 1; i < lines.length; i++) {
    const lineNum = i + 1;
    const cells = splitCsvLineQuoted(lines[i], delim);
    const dateRaw = cells[colDate] || '';
    const date = normalizeDate(dateRaw);
    const exercise = (cells[colExercise] || '').trim();

    if (!date && !exercise) {
      skippedRows.push({ lineNum, reason: 'blank date and exercise', raw: lines[i] });
      continue;
    }
    if (!date) {
      skippedRows.push({ lineNum, reason: `bad date "${dateRaw}"`, raw: lines[i] });
      continue;
    }
    if (!exercise) {
      skippedRows.push({ lineNum, reason: 'missing exercise', raw: lines[i] });
      continue;
    }

    const fixes = [];
    const group = (cells[colGroup] || '').trim();
    if (!group) fixes.push('Group: blank');
    const gym = colGym >= 0 ? (cells[colGym] || '').trim() : '';
    const notes = colNotes >= 0 ? (cells[colNotes] || '').trim() : '';
    const time = colRest >= 0 ? (cells[colRest] || '').trim() || '2:00' : '2:00';

    const sets = [
      cleanCell(cells[colSet1], 'Set 1', 'int', fixes),
      cleanCell(cells[colSet2], 'Set 2', 'int', fixes),
      cleanCell(cells[colSet3], 'Set 3', 'int', fixes),
      cleanCell(cells[colSet4], 'Set 4', 'int', fixes),
    ];

    // The Per Arm/Leg column can be either a per-side numeric weight (old
    // Sheets format) or a Yes/No flag (this app's own export format).
    const perArmRaw = colPerSide >= 0 ? String(cells[colPerSide] ?? '').trim() : '';
    let perArmBool = null;
    let perSideNum = '';
    if (perArmRaw !== '') {
      if (/^(yes|true|y)$/i.test(perArmRaw)) perArmBool = true;
      else if (/^(no|false|n)$/i.test(perArmRaw)) perArmBool = false;
      else {
        const v = cleanCell(perArmRaw, 'Per Arm/Leg', 'float', fixes);
        if (v !== '') perSideNum = v;
      }
    }
    const totalWt = colTotalWt >= 0 ? cleanCell(cells[colTotalWt], 'Total Weight', 'float', fixes) : '';

    let weight = '';
    let perArm = false;
    if (perArmBool !== null) {
      perArm = perArmBool;
      weight = totalWt !== '' ? String(totalWt) : '';
    } else if (perSideNum !== '' && totalWt !== '') {
      perArm = Math.abs(perSideNum * 2 - totalWt) < 1;
      weight = String(perSideNum);
    } else if (perSideNum !== '') {
      weight = String(perSideNum);
      perArm = true;
    } else if (totalWt !== '') {
      weight = String(totalWt);
    }

    const workoutType = colWorkoutType >= 0 ? (cells[colWorkoutType] || '').trim() : '';

    const entry = { group, exercise, sets, perArm, weight, notes, time };
    if (fixes.length > 0) cleanings.push({ lineNum, date, exercise, fixes });

    if (!byDate.has(date)) byDate.set(date, { date, gym: gym || defaultGym, workoutType: '', entries: [] });
    const bucket = byDate.get(date);
    if (!bucket.gym && gym) bucket.gym = gym;
    if (!bucket.workoutType && workoutType) bucket.workoutType = workoutType;
    bucket.entries.push(entry);
  }

  const workouts = [];
  for (const w of byDate.values()) {
    const enriched = w.entries.map(e => {
      const { totalReps, maxReps, avgReps, totalSeconds, maxSeconds } = computeSetStats(e.sets);
      const wt = parseFloat(e.weight) || 0;
      const totalWeight = e.perArm ? wt * 2 : wt;
      return { ...e, totalReps, maxReps, avgReps, totalSeconds, maxSeconds, totalWeight, maxWeight: totalWeight };
    });
    workouts.push({ ...w, entries: enriched, savedAt: new Date().toISOString() });
  }
  // Diagnostic data so the UI can show which header maps to which index +
  // what's actually in that cell on the first data row.
  const sampleRow = lines.length > 1 ? splitCsvLineQuoted(lines[1], delim) : [];
  const colMap = {
    Group: colGroup,
    Exercises: colExercise,
    Date: colDate,
    Gym: colGym,
    Notes: colNotes,
    'Rest Time': colRest,
    'Set 1': colSet1,
    'Set 2': colSet2,
    'Set 3': colSet3,
    'Set 4': colSet4,
    'Per Arm/Leg': colPerSide,
    'Total Weight': colTotalWt,
    'Workout Type': colWorkoutType,
  };
  return { workouts, skippedRows, cleanings, headers, colMap, sampleRow, delim };
}

// Re-emit the parsed workouts as a cleaned CSV using the same column
// structure as the user's source sheet. They can paste this back over their
// spreadsheet to replace junk values with blanks.
function buildCleanedCsv(workouts) {
  const header = [
    'Group', 'Exercises', 'Date', 'Gym', 'Notes', 'Rest Time',
    'Set 1', 'Set 2', 'Set 3', 'Set 4', 'Per Arm/Leg', 'Total Weight',
    'Max Weight', 'Reps', 'Max Reps',
  ];
  const sortedDates = [...workouts].sort((a, b) => a.date.localeCompare(b.date));
  const rows = [header.join('\t')];
  for (const w of sortedDates) {
    // M/D/YYYY to match source sheet format.
    const [yyyy, mm, dd] = w.date.split('-');
    const dateOut = `${parseInt(mm)}/${parseInt(dd)}/${yyyy}`;
    for (const e of w.entries) {
      const perSide = parseFloat(e.weight) || '';
      const total = e.perArm ? perSide * 2 : perSide;
      rows.push([
        e.group || '',
        e.exercise || '',
        dateOut,
        w.gym || '',
        e.notes || '',
        e.time || '',
        e.sets[0] || '',
        e.sets[1] || '',
        e.sets[2] || '',
        e.sets[3] || '',
        perSide === '' ? '' : perSide,
        total === '' ? '' : total,
        e.maxWeight || '',
        e.avgReps || '',
        e.maxReps || '',
      ].join('\t'));
    }
  }
  return rows.join('\n');
}

// Reads daily step counts that the mobile app pulled from Apple Health
// and saved into the dailyLog subcollection. Pure read-only on the web —
// you set up HealthKit syncing in the iOS app.
function StepsTab({ user }) {
  const [stepsByDate, setStepsByDate] = useState({});
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState(30);

  useEffect(() => {
    if (!user?.uid) {
      setStepsByDate({});
      setLoading(false);
      return;
    }
    const ref = doc(db, 'users', user.uid, 'data', 'dailyLog');
    const unsub = onSnapshot(
      ref,
      async snap => {
        // Days older than 60 are in the monthly archive; the long ranges need them.
        const log = await withDailyLogArchive(user.uid, (snap.exists() && snap.data().log) || {});
        const map = {};
        for (const [date, day] of Object.entries(log)) {
          const s = (day || {}).steps;
          if (typeof s === 'number' && !isNaN(s)) map[date] = s;
        }
        setStepsByDate(map);
        setLoading(false);
      },
      err => { console.error('StepsTab subscription error:', err); setLoading(false); },
    );
    return () => unsub();
  }, [user?.uid]);

  const chartData = useMemo(() => {
    const out = [];
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    for (let i = range - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const iso = d.toISOString().slice(0, 10);
      const steps = stepsByDate[iso];
      out.push({
        date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        iso,
        steps: typeof steps === 'number' ? Math.round(steps) : null,
      });
    }
    return out;
  }, [stepsByDate, range]);

  const recentValues = chartData.map(d => d.steps).filter(s => s != null);
  const total = recentValues.reduce((a, b) => a + b, 0);
  const avg = recentValues.length ? Math.round(total / recentValues.length) : 0;
  const best = recentValues.length ? Math.max(...recentValues) : 0;
  const target = 10000;

  if (loading) {
    return <div className={styles.statsSection}><p style={{ color: 'var(--color-text-muted)' }}>Loading…</p></div>;
  }

  if (recentValues.length === 0) {
    return (
      <div className={styles.statsSection}>
        <h3 style={{ marginTop: 0 }}>Steps</h3>
        <p style={{ color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
          No step counts have synced yet. To start tracking:
        </p>
        <ol style={{ color: 'var(--color-text-muted)', lineHeight: 1.6, paddingLeft: '1.25rem' }}>
          <li>Open Prep Day on iPhone.</li>
          <li>Profile → enable <strong>Apple Health sync</strong>, allow Steps access.</li>
          <li>Open the Track Meals tab; the day's step count syncs in the background.</li>
        </ol>
        <p style={{ color: 'var(--color-text-muted)', fontStyle: 'italic' }}>
          Once it's enabled, this tab will show your trend.
        </p>
      </div>
    );
  }

  return (
    <div className={styles.statsSection}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h3 style={{ margin: 0 }}>Steps</h3>
        <div className={styles.tabs} style={{ marginBottom: 0 }}>
          {[7, 14, 30, 90, 365].map(r => (
            <button
              key={r}
              type="button"
              className={`${styles.tab} ${range === r ? styles.tabActive : ''}`}
              onClick={() => setRange(r)}
            >
              {r === 365 ? '1y' : `${r}d`}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.statCards} style={{ marginBottom: '1rem' }}>
        <div className={styles.statCard}>
          <div className={styles.statValue}>{avg.toLocaleString()}</div>
          <div className={styles.statLabel}>Daily average</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statValue}>{best.toLocaleString()}</div>
          <div className={styles.statLabel}>Best day</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statValue}>{total.toLocaleString()}</div>
          <div className={styles.statLabel}>Total · {recentValues.length}d</div>
        </div>
      </div>

      <div style={{ width: '100%', height: 320, background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '12px', padding: '1rem 0.5rem 0.75rem' }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartData} margin={{ top: 10, right: 12, left: -8, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={48} />
            <Tooltip
              formatter={(v) => [`${(v ?? 0).toLocaleString()} steps`, '']}
              labelStyle={{ fontWeight: 600 }}
              contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }}
            />
            <ReferenceLine
              y={target}
              stroke="#16a34a"
              strokeDasharray="6 3"
              strokeWidth={1.5}
              label={{ value: `${target.toLocaleString()}`, position: 'insideTopRight', fontSize: 10, fill: '#16a34a' }}
            />
            <Bar dataKey="steps" fill="#3B6B9C" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div style={{ marginTop: '1.25rem' }}>
        <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Recent days</h4>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {chartData.slice().reverse().filter(d => d.steps != null).slice(0, 14).map(d => (
            <div
              key={d.iso}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '0.5rem 0.75rem',
                background: 'var(--color-surface)',
                border: '1px solid var(--color-border)',
                borderRadius: 8,
                fontSize: '0.85rem',
              }}
            >
              <span style={{ color: 'var(--color-text)' }}>
                {new Date(d.iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
              </span>
              <span style={{ fontWeight: 700, color: d.steps >= target ? '#16a34a' : 'var(--color-text)' }}>
                {d.steps.toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// Whoop per-day metrics (sleep / recovery / strain / calories burned), for any
// chart that wants them.
//
// The order matters. The cached map paints first, then the full history
// document — every night ever fetched, including whatever the backfill pulled
// in — then a short refresh from Whoop so today is current.
//
// Asking /api/whoop/data for a long window here would be pointless: it is a
// rolling window that cannot reach further back than its `days`, so it can
// only ever return nights near today. Reaching further back is what
// users/{uid}/data/whoopDaily and api/whoop/backfill.js are for.
function useWhoopDaily(user) {
  const [whoopDaily, setWhoopDaily] = useState(cachedWhoopDaily);

  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;

    (async () => {
      const history = await loadWhoopHistory(user.uid);
      if (cancelled) return;
      if (Object.keys(history).length) setWhoopDaily(mergeWhoopDailyCache(history));

      try {
        const t = await user.getIdToken();
        const res = await fetch(`/api/whoop/data?uid=${encodeURIComponent(user.uid)}&t=${encodeURIComponent(t)}&days=14`);
        const json = await res.json().catch(() => ({}));
        if (cancelled || !json?.connected || !json.daily) return;
        setWhoopDaily(mergeWhoopDailyCache(json.daily));
      } catch { /* ignore — charts fall back to the history doc and the cache */ }
    })();

    return () => { cancelled = true; };
  }, [user?.uid]);

  return whoopDaily;
}

// The same for Oura: stored history first, then a refresh so today is current.
// The refresh is skipped when nothing is stored, which is everyone who has
// never connected a ring.
function useOuraDaily(user) {
  const [ouraDaily, setOuraDaily] = useState({});

  useEffect(() => {
    setOuraDaily({});
    if (!user?.uid) return;
    let cancelled = false;
    (async () => {
      try {
        const history = await loadOuraHistory(user.uid);
        if (cancelled || Object.keys(history).length === 0) return;
        setOuraDaily(history);
        const recent = await fetchOuraRecent(user, 3);
        if (!cancelled && recent.connected) setOuraDaily({ ...history, ...recent.daily });
      } catch (err) { console.warn('Oura data unavailable:', err.message); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid]);

  return ouraDaily;
}

// Reads daily sleep totals (in hours) that the mobile app pulled from
// Apple Health and saved into the dailyLog subcollection. Read-only on
// the web — the mobile tracker writes the snapshot whenever HealthKit
// returns a fresh sleep total for the active day.
function SleepTab({ user }) {
  const [sleepByDate, setSleepByDate] = useState({});
  const [breakdownByDate, setBreakdownByDate] = useState({});
  const [loading, setLoading] = useState(true);
  const [range, setRange] = useState(30);
  const [expandedDate, setExpandedDate] = useState(null);

  useEffect(() => {
    if (!user?.uid) {
      setSleepByDate({});
      setBreakdownByDate({});
      setLoading(false);
      return;
    }
    const ref = doc(db, 'users', user.uid, 'data', 'dailyLog');
    const unsub = onSnapshot(
      ref,
      async snap => {
        const log = await withDailyLogArchive(user.uid, (snap.exists() && snap.data().log) || {});
        const sleepMap = {};
        const breakdownMap = {};
        for (const [date, day] of Object.entries(log)) {
          const d = day || {};
          const s = d.sleep;
          if (typeof s === 'number' && !isNaN(s)) sleepMap[date] = s;
          if (d.sleepBreakdown && typeof d.sleepBreakdown === 'object') {
            breakdownMap[date] = d.sleepBreakdown;
          }
        }
        setSleepByDate(sleepMap);
        setBreakdownByDate(breakdownMap);
        setLoading(false);
      },
      err => { console.error('SleepTab subscription error:', err); setLoading(false); },
    );
    return () => unsub();
  }, [user?.uid]);

  // Whoop nightly totals — used to fill in nights Apple Health didn't sync.
  const whoopDaily = useWhoopDaily(user);

  const ouraDaily = useOuraDaily(user);

  // Apple Health is authoritative; Whoop, then Oura, fill any night it's
  // missing. The phone records 0 for a night Apple Health knows nothing about,
  // so for Oura a 0 counts as missing too.
  const sleepHoursByDate = useMemo(() => {
    const out = { ...sleepByDate };
    for (const [iso, wd] of Object.entries(whoopDaily)) {
      if (out[iso] == null && typeof wd?.sleepHours === 'number' && wd.sleepHours > 0) {
        out[iso] = wd.sleepHours;
      }
    }
    for (const [iso, od] of Object.entries(ouraDaily)) {
      if (!(out[iso] > 0) && od.sleepHours > 0) out[iso] = od.sleepHours;
    }
    return out;
  }, [sleepByDate, whoopDaily, ouraDaily]);
  const breakdownMerged = useMemo(() => {
    const out = { ...breakdownByDate };
    for (const [iso, wd] of Object.entries(whoopDaily)) {
      if (!out[iso] && wd?.sleepBreakdown) out[iso] = wd.sleepBreakdown;
    }
    // Follows the total above, so the stages always describe the same night.
    for (const [iso, od] of Object.entries(ouraDaily)) {
      const covered = sleepByDate[iso] > 0 || whoopDaily[iso]?.sleepHours > 0;
      if (!covered && od.sleepBreakdown) out[iso] = od.sleepBreakdown;
    }
    return out;
  }, [breakdownByDate, sleepByDate, whoopDaily, ouraDaily]);

  const chartData = useMemo(() => {
    const out = [];
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    for (let i = range - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const iso = d.toISOString().slice(0, 10);
      const hours = sleepHoursByDate[iso];
      out.push({
        date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        iso,
        hours: typeof hours === 'number' ? Math.round(hours * 10) / 10 : null,
      });
    }
    return out;
  }, [sleepHoursByDate, range]);

  const recentValues = chartData.map(d => d.hours).filter(s => s != null);
  const total = recentValues.reduce((a, b) => a + b, 0);
  const avg = recentValues.length ? Math.round((total / recentValues.length) * 10) / 10 : 0;
  const best = recentValues.length ? Math.max(...recentValues) : 0;
  const worst = recentValues.length ? Math.min(...recentValues) : 0;
  const target = 8;

  if (loading) {
    return <div className={styles.statsSection}><p style={{ color: 'var(--color-text-muted)' }}>Loading…</p></div>;
  }

  if (recentValues.length === 0) {
    return (
      <div className={styles.statsSection}>
        <h3 style={{ marginTop: 0 }}>Sleep</h3>
        <p style={{ color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
          No sleep data has synced yet. To start tracking:
        </p>
        <ol style={{ color: 'var(--color-text-muted)', lineHeight: 1.6, paddingLeft: '1.25rem' }}>
          <li>Make sure your iPhone or Apple Watch is recording sleep (or your sleep tracker writes to Apple Health).</li>
          <li>Open Prep Day on iPhone → Profile → enable <strong>Apple Health sync</strong> and grant Sleep Analysis access.</li>
          <li>Open the Track Meals tab; the last 30 days of sleep totals sync in the background.</li>
        </ol>
        <p style={{ color: 'var(--color-text-muted)', fontStyle: 'italic' }}>
          Once it's enabled, this tab will show your trend.
        </p>
      </div>
    );
  }

  return (
    <div className={styles.statsSection}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h3 style={{ margin: 0 }}>Sleep</h3>
        <div className={styles.tabs} style={{ marginBottom: 0 }}>
          {[7, 14, 30, 90, 365].map(r => (
            <button
              key={r}
              type="button"
              className={`${styles.tab} ${range === r ? styles.tabActive : ''}`}
              onClick={() => setRange(r)}
            >
              {r === 365 ? '1y' : `${r}d`}
            </button>
          ))}
        </div>
      </div>

      <div className={styles.statCards} style={{ marginBottom: '1rem' }}>
        <div className={styles.statCard}>
          <div className={styles.statValue}>{avg}h</div>
          <div className={styles.statLabel}>Daily average</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statValue}>{best}h</div>
          <div className={styles.statLabel}>Best night</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statValue}>{worst}h</div>
          <div className={styles.statLabel}>Worst night</div>
        </div>
      </div>

      <div style={{ width: '100%', height: 320, background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '12px', padding: '1rem 0.5rem 0.75rem' }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            margin={{ top: 10, right: 12, left: -8, bottom: 5 }}
            onClick={(e) => {
              const iso = e?.activePayload?.[0]?.payload?.iso;
              if (iso) setExpandedDate(prev => (prev === iso ? null : iso));
            }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={36} unit="h" />
            <Tooltip
              formatter={(v) => [`${v}h`, '']}
              labelStyle={{ fontWeight: 600 }}
              contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }}
            />
            <ReferenceLine
              y={target}
              stroke="#7c3aed"
              strokeDasharray="6 3"
              strokeWidth={1.5}
              label={{ value: `${target}h goal`, position: 'insideTopRight', fontSize: 10, fill: '#7c3aed' }}
            />
            <Bar dataKey="hours" fill="#8b5cf6" radius={[4, 4, 0, 0]} cursor="pointer" />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.4rem', fontStyle: 'italic' }}>
        Tap a bar — or any night below — to see REM, Core, Deep, and Awake.
      </p>

      {(() => {
        if (!expandedDate) return null;
        const breakdown = breakdownMerged[expandedDate] || {};
        const total = sleepHoursByDate[expandedDate];
        const stages = [
          { key: 'rem',   label: 'REM',   value: breakdown.remHours,   color: '#7c3aed' },
          { key: 'core',  label: 'Core',  value: breakdown.coreHours,  color: '#3b82f6' },
          { key: 'deep',  label: 'Deep',  value: breakdown.deepHours,  color: '#0e7490' },
          { key: 'awake', label: 'Awake', value: breakdown.awakeHours, color: '#9ca3af' },
        ].filter(s => typeof s.value === 'number' && s.value > 0);
        const stageTotal = stages.reduce((a, s) => a + s.value, 0);
        const inBed = breakdown.inBedHours;
        const asleepLegacy = breakdown.asleepLegacyHours;
        const awake = breakdown.awakeHours;
        const hasAnyDetail =
          stageTotal > 0 ||
          (typeof inBed === 'number' && inBed > 0) ||
          (typeof asleepLegacy === 'number' && asleepLegacy > 0) ||
          (typeof awake === 'number' && awake > 0);
        return (
          <div style={{
            marginTop: '0.75rem',
            padding: '0.85rem 1rem',
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 12,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <strong style={{ fontSize: '0.95rem' }}>
                {new Date(expandedDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}
              </strong>
              <span style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                {total != null ? `${total}h asleep` : ''}
              </span>
            </div>
            {stageTotal > 0 && (
              <div style={{ display: 'flex', height: 10, borderRadius: 5, overflow: 'hidden', marginTop: '0.6rem', marginBottom: '0.5rem' }}>
                {stages.map(s => (
                  <div key={s.key} title={`${s.label}: ${s.value}h`} style={{ flex: s.value, background: s.color }} />
                ))}
              </div>
            )}
            {hasAnyDetail ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.4rem 1rem', fontSize: '0.82rem', marginTop: stageTotal > 0 ? 0 : '0.5rem' }}>
                {stages.map(s => (
                  <div key={s.key} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--color-text-muted)' }}>
                      <span style={{ width: 10, height: 10, borderRadius: 2, background: s.color }} />
                      {s.label}
                    </span>
                    <span style={{ fontVariant: 'tabular-nums', fontWeight: 600 }}>{s.value}h</span>
                  </div>
                ))}
                {stageTotal === 0 && typeof asleepLegacy === 'number' && asleepLegacy > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--color-text-muted)' }}>
                      <span style={{ width: 10, height: 10, borderRadius: 2, background: '#8b5cf6' }} />
                      Asleep
                    </span>
                    <span style={{ fontVariant: 'tabular-nums', fontWeight: 600 }}>{Math.round(asleepLegacy * 10) / 10}h</span>
                  </div>
                )}
                {typeof inBed === 'number' && inBed > 0 && (
                  <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', paddingTop: 6, borderTop: '1px dashed var(--color-border)', color: 'var(--color-text-muted)' }}>
                    <span>In bed</span>
                    <span style={{ fontVariant: 'tabular-nums' }}>{Math.round(inBed * 10) / 10}h</span>
                  </div>
                )}
              </div>
            ) : (
              <p style={{ marginTop: '0.5rem', fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                Per-stage detail wasn't recorded for this night — only the total{total != null ? ` (${total}h)` : ''} synced.
                Apple Watch records REM/Core/Deep; older devices or third-party sleep apps may only log a single asleep total.
              </p>
            )}
            {stageTotal === 0 && !hasAnyDetail && (
              <p style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: 'var(--color-text-muted)', fontStyle: 'italic' }}>
                To get stage detail, wear an Apple Watch overnight (Sleep mode enabled in Settings → Sleep) and re-sync from the mobile app.
              </p>
            )}
          </div>
        );
      })()}

      <div style={{ marginTop: '1.25rem' }}>
        <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Recent nights</h4>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {chartData.slice().reverse().filter(d => d.hours != null).slice(0, 14).map(d => {
            const breakdown = breakdownMerged[d.iso] || null;
            const isOpen = expandedDate === d.iso;
            const stages = breakdown ? [
              { key: 'rem',   label: 'REM',   value: breakdown.remHours,   color: '#7c3aed' },
              { key: 'core',  label: 'Core',  value: breakdown.coreHours,  color: '#3b82f6' },
              { key: 'deep',  label: 'Deep',  value: breakdown.deepHours,  color: '#0e7490' },
              { key: 'awake', label: 'Awake', value: breakdown.awakeHours, color: '#9ca3af' },
            ].filter(s => typeof s.value === 'number' && s.value > 0) : [];
            const stageTotal = stages.reduce((a, s) => a + s.value, 0);
            const inBed = breakdown?.inBedHours;
            const asleepLegacy = breakdown?.asleepLegacyHours;
            const hasDetail = stages.length > 0 ||
              (typeof inBed === 'number' && inBed > 0) ||
              (typeof asleepLegacy === 'number' && asleepLegacy > 0);

            return (
              <div key={d.iso} style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 8, overflow: 'hidden' }}>
                <button
                  type="button"
                  onClick={() => setExpandedDate(isOpen ? null : d.iso)}
                  style={{
                    width: '100%',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '0.5rem 0.75rem',
                    fontSize: '0.85rem',
                    fontFamily: 'inherit',
                  }}
                >
                  <span style={{ color: 'var(--color-text)', textAlign: 'left' }}>
                    {new Date(d.iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
                    <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', marginLeft: 6 }}>
                      {isOpen ? '▾' : '▸'}
                    </span>
                  </span>
                  <span style={{ fontWeight: 700, color: d.hours >= target ? '#16a34a' : d.hours < 6 ? '#dc2626' : 'var(--color-text)' }}>
                    {d.hours}h
                  </span>
                </button>
                {isOpen && (
                  <div style={{ padding: '0 0.75rem 0.75rem', borderTop: '1px solid var(--color-border)' }}>
                    {stageTotal > 0 && (
                      <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', marginTop: '0.5rem', marginBottom: '0.5rem' }}>
                        {stages.map(s => (
                          <div key={s.key} title={`${s.label}: ${s.value}h`} style={{ flex: s.value, background: s.color }} />
                        ))}
                      </div>
                    )}
                    {hasDetail ? (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.4rem 1rem', fontSize: '0.78rem' }}>
                        {stages.map(s => (
                          <div key={s.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--color-text-muted)' }}>
                              <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />
                              {s.label}
                            </span>
                            <span style={{ fontVariant: 'tabular-nums', color: 'var(--color-text)', fontWeight: 600 }}>{s.value}h</span>
                          </div>
                        ))}
                        {stageTotal === 0 && typeof asleepLegacy === 'number' && asleepLegacy > 0 && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--color-text-muted)' }}>
                              <span style={{ width: 8, height: 8, borderRadius: 2, background: '#8b5cf6' }} />
                              Asleep
                            </span>
                            <span style={{ fontVariant: 'tabular-nums', color: 'var(--color-text)', fontWeight: 600 }}>{Math.round(asleepLegacy * 10) / 10}h</span>
                          </div>
                        )}
                        {typeof inBed === 'number' && inBed > 0 && (
                          <div style={{ display: 'flex', justifyContent: 'space-between', gridColumn: '1 / -1', paddingTop: 4, borderTop: '1px dashed var(--color-border)', color: 'var(--color-text-muted)' }}>
                            <span>In bed</span>
                            <span style={{ fontVariant: 'tabular-nums' }}>{Math.round(inBed * 10) / 10}h</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <p style={{ margin: '0.5rem 0 0', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                        No per-stage detail synced for this night — wear an Apple Watch with Sleep tracking to capture REM/Core/Deep.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const OVERVIEW_CORE_KEYS = ['calories', 'protein', 'carbs', 'fat'];
const OVERVIEW_MAIN_SLOTS = ['breakfast', 'lunch', 'dinner'];

// Bar charts shown at the top of the Overview tab. Pulls daily metrics
// (steps, sleep, meals tracked, % of daily targets, veg/fruit servings)
// from the dailyLog Firestore doc that the iOS app writes, and counts
// workouts directly from the in-memory workouts list. A single range
// selector drives every chart so the day axis stays aligned.
function OverviewBarCharts({ user, workouts }) {
  const [log, setLog] = useState(readDailyLog);
  const [range, setRange] = useState(30);

  useEffect(() => {
    if (!user?.uid) return;
    const ref = doc(db, 'users', user.uid, 'data', 'dailyLog');
    const unsub = onSnapshot(
      ref,
      snap => {
        const remote = (snap.exists() && snap.data().log) || {};
        setLog(prev => ({ ...prev, ...remote }));
      },
      err => { console.error('Overview subscription error:', err); },
    );
    return () => unsub();
  }, [user?.uid]);

  const goals = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('sunday-nutrition-goals') || 'null'); }
    catch { return null; }
  }, []);

  // Whoop per-day metrics (recovery / strain / calories burned), so these
  // charts populate without first visiting the Whoop page. Silently no-ops
  // when Whoop isn't connected.
  const whoopDaily = useWhoopDaily(user);
  const ouraDaily = useOuraDaily(user);

  // Workouts indexed by ISO date, counting one per day rather than per entry.
  const workoutDates = useMemo(() => {
    const set = new Set();
    for (const w of workouts || []) {
      if (w?.date) set.add(w.date);
    }
    return set;
  }, [workouts]);

  const rows = useMemo(() => {
    const out = [];
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    for (let i = range - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const iso = d.toISOString().slice(0, 10);
      const day = log[iso] || {};
      const entries = day.entries || [];
      const daySkipped = !!day.daySkipped;
      const skippedMeals = day.skippedMeals || [];

      const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

      // Whoop per-day metrics for this date, when available.
      const wd = whoopDaily[iso] || {};

      // Steps & sleep are direct numbers from HealthKit sync. Sleep falls back
      // to the Whoop nightly total when Apple Health hasn't synced this night,
      // so Whoop-only users still see a full week of sleep.
      // Oura fills in last, and over a 0 as well: that is what the phone
      // records for a day Apple Health knows nothing about.
      const od = ouraDaily[iso] || {};
      let steps = typeof day.steps === 'number' ? Math.round(day.steps) : null;
      if (!(steps > 0) && od.steps > 0) steps = od.steps;
      let sleep = typeof day.sleep === 'number' ? Math.round(day.sleep * 10) / 10 : null;
      if (sleep == null && typeof wd.sleepHours === 'number' && wd.sleepHours > 0) {
        sleep = wd.sleepHours;
      }
      if (!(sleep > 0) && od.sleepHours > 0) sleep = od.sleepHours;

      // Meals tracked: fraction of breakfast/lunch/dinner that were either
      // logged or explicitly skipped. Whole-day skip counts as 100%.
      let mealsPct = null;
      if (daySkipped) {
        mealsPct = 100;
      } else if (entries.length > 0 || skippedMeals.length > 0) {
        const accounted = new Set();
        for (const e of entries) {
          if (OVERVIEW_MAIN_SLOTS.includes(e.mealSlot)) accounted.add(e.mealSlot);
        }
        for (const s of skippedMeals) {
          if (OVERVIEW_MAIN_SLOTS.includes(s)) accounted.add(s);
        }
        mealsPct = Math.round((accounted.size / OVERVIEW_MAIN_SLOTS.length) * 100);
      }

      // % of daily targets: average of macro % toward goal (capped at 100)
      // across whatever core nutrients the user has goals set for.
      let targetPct = null;
      if (!daySkipped && goals && entries.length > 0) {
        const activeEntries = skippedMeals.length > 0
          ? entries.filter(e => !skippedMeals.includes(e.mealSlot))
          : entries;
        const skippedMain = skippedMeals.filter(s => OVERVIEW_MAIN_SLOTS.includes(s)).length;
        const activeFraction = Math.max(0, 1 - (skippedMain / 3));
        const totals = {};
        for (const k of OVERVIEW_CORE_KEYS) totals[k] = 0;
        for (const e of activeEntries) {
          for (const k of OVERVIEW_CORE_KEYS) totals[k] += e.nutrition?.[k] || 0;
        }
        const pcts = [];
        for (const k of OVERVIEW_CORE_KEYS) {
          const adj = (goals[k] || 0) * activeFraction;
          if (adj > 0) pcts.push(Math.min(100, (totals[k] / adj) * 100));
        }
        if (pcts.length > 0) {
          targetPct = Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length);
        }
      }

      // Vegetables / fruit servings — null when the day has no entries so
      // missed days don't read as a real zero.
      let veg = null;
      let fruit = null;
      if (!daySkipped && entries.length > 0) {
        const activeEntries = skippedMeals.length > 0
          ? entries.filter(e => !skippedMeals.includes(e.mealSlot))
          : entries;
        if (activeEntries.length > 0) {
          let v = 0;
          let f = 0;
          for (const e of activeEntries) {
            v += e.nutrition?.vegServings || 0;
            f += e.nutrition?.fruitServings || 0;
          }
          veg = Math.round(v * 10) / 10;
          fruit = Math.round(f * 10) / 10;
        }
      }

      // Whoop recovery / strain / calories for this day, when available.
      const recovery = typeof wd.recovery === 'number' ? Math.round(wd.recovery) : null;
      const strain = typeof wd.strain === 'number' ? Math.round(wd.strain * 10) / 10 : null;
      const whoopCalories = typeof wd.calories === 'number' && wd.calories > 0 ? Math.round(wd.calories) : null;

      out.push({
        date: label,
        iso,
        workouts: workoutDates.has(iso) ? 1 : 0,
        steps,
        sleep,
        mealsPct,
        targetPct,
        veg,
        fruit,
        recovery,
        strain,
        whoopCalories,
        readiness: od.readiness ?? null,
        ouraCalories: od.calories > 0 ? Math.round(od.calories) : null,
      });
    }
    return out;
  }, [log, range, workoutDates, goals, whoopDaily, ouraDaily]);

  const workoutTotal = rows.reduce((s, r) => s + r.workouts, 0);

  // Group daily workout flags into Mon-based weeks, retaining per-day status
  // so the calendar can render an × on each worked-out day and a goal-met
  // indicator above each week.
  const WORKOUT_WEEKLY_GOAL = 3;
  // Short ranges (a week or two) read better as one cell per day than as one
  // or two week columns, so drop to a day strip below this threshold.
  const showWorkoutDays = range <= 14;
  // ISO 8601 week number for a JS Date — used to label each calendar column.
  const isoWeekNumber = (d) => {
    const dt = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    return Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
  };
  // Per-day strip for short ranges: one cell per day in the selected window.
  const workoutDayStrip = useMemo(() => {
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const out = [];
    for (let i = range - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const iso = d.toISOString().slice(0, 10);
      out.push({
        iso,
        weekday: ['S', 'M', 'T', 'W', 'T', 'F', 'S'][d.getDay()],
        dayNum: d.getDate(),
        workedOut: workoutDates.has(iso),
      });
    }
    return out;
  }, [range, workoutDates]);
  // Week-column calendar, scaled to the selected range: the number of Mon-based
  // week columns grows with the range (≈ range/7 weeks, up to a year at 1y).
  const workoutCalendar = useMemo(() => {
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const todayIso = today.toISOString().slice(0, 10);
    const rangeStart = new Date(today);
    rangeStart.setDate(rangeStart.getDate() - (range - 1));
    const rangeStartIso = rangeStart.toISOString().slice(0, 10);
    // Start the grid on the Monday of the week containing the range's first day.
    const startD = new Date(rangeStart);
    startD.setDate(startD.getDate() - ((startD.getDay() + 6) % 7));
    const weeks = [];
    const cur = new Date(startD);
    while (cur <= today) {
      const days = [];
      let total = 0;
      for (let d = 0; d < 7; d++) {
        const dt = new Date(cur);
        dt.setDate(dt.getDate() + d);
        const iso = dt.toISOString().slice(0, 10);
        const within = iso >= rangeStartIso && iso <= todayIso;
        const workedOut = within && workoutDates.has(iso);
        if (workedOut) total += 1;
        days.push({ iso, workedOut, within });
      }
      weeks.push({
        weekStart: cur.toISOString().slice(0, 10),
        weekNumber: isoWeekNumber(cur),
        days,
        total,
      });
      cur.setDate(cur.getDate() + 7);
    }
    return weeks;
  }, [workoutDates, range]);
  const weeksHittingGoal = workoutCalendar.filter(w => w.total >= WORKOUT_WEEKLY_GOAL).length;
  const calendarWorkoutTotal = showWorkoutDays
    ? workoutDayStrip.filter(d => d.workedOut).length
    : workoutCalendar.reduce((s, w) => s + w.total, 0);
  const rangeLabel = range === 365 ? 'past year' : `last ${range} days`;
  const stepsAvg = (() => {
    const vals = rows.map(r => r.steps).filter(v => v != null);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  })();
  const sleepAvg = (() => {
    const vals = rows.map(r => r.sleep).filter(v => v != null);
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0;
  })();
  const mealsAvg = (() => {
    const vals = rows.map(r => r.mealsPct).filter(v => v != null);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  })();
  const targetAvg = (() => {
    const vals = rows.map(r => r.targetPct).filter(v => v != null);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  })();
  const recoveryAvg = (() => {
    const vals = rows.map(r => r.recovery).filter(v => v != null);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  })();
  const strainAvg = (() => {
    const vals = rows.map(r => r.strain).filter(v => v != null);
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0;
  })();
  const whoopCalAvg = (() => {
    const vals = rows.map(r => r.whoopCalories).filter(v => v != null);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;
  })();
  const hasWhoop = rows.some(r => r.recovery != null || r.strain != null || r.whoopCalories != null);
  const avgOf = (key) => {
    const vals = rows.map(r => r[key]).filter(v => v != null);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  };
  const readinessAvg = avgOf('readiness');
  const ouraCalAvg = avgOf('ouraCalories');

  const chartHeight = 200;
  const chartWrapStyle = {
    width: '100%',
    height: chartHeight,
    background: 'var(--color-surface)',
    border: '1px solid var(--color-border)',
    borderRadius: 12,
    padding: '0.75rem 0.5rem 0.5rem',
  };

  return (
    <div style={{ marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
        <h3 className={styles.statsHeading} style={{ margin: 0 }}>Daily metrics</h3>
        <div className={styles.tabs} style={{ marginBottom: 0 }}>
          {[7, 14, 30, 90, 365].map(r => (
            <button
              key={r}
              type="button"
              className={`${styles.tab} ${range === r ? styles.tabActive : ''}`}
              onClick={() => setRange(r)}
            >
              {r === 365 ? '1y' : `${r}d`}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '1rem' }}>
        <div>
          <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
            Workouts <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· {calendarWorkoutTotal} in {rangeLabel}{!showWorkoutDays && ` · ${weeksHittingGoal}/${workoutCalendar.length} weeks ≥${WORKOUT_WEEKLY_GOAL}`}</span>
          </div>
          <div style={{ ...chartWrapStyle, overflowX: 'auto', overflowY: 'hidden', padding: '0.7rem 0.6rem', display: showWorkoutDays ? 'flex' : 'block', alignItems: 'center' }}>
            {showWorkoutDays ? (
              <div style={{ display: 'inline-flex', gap: 6 }}>
                {workoutDayStrip.map(d => (
                  <div key={d.iso} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontSize: 9, color: '#9ca3af', fontWeight: 600 }}>{d.weekday}</span>
                    <div
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 5,
                        background: '#f3f4f6',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: d.workedOut ? '#3B6B9C' : 'transparent',
                        fontSize: 17,
                        fontWeight: 700,
                        lineHeight: 1,
                      }}
                      title={`${d.iso}${d.workedOut ? ' — workout' : ''}`}
                    >
                      ×
                    </div>
                    <span style={{ fontSize: 9, color: '#9ca3af' }}>{d.dayNum}</span>
                  </div>
                ))}
              </div>
            ) : (
            <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 3 }}>
              {/* Goal-met indicator per week column */}
              <div style={{ display: 'flex', gap: 2, marginLeft: 18 }}>
                {workoutCalendar.map(w => (
                  <div
                    key={`goal-${w.weekStart}`}
                    style={{
                      width: 14,
                      height: 3,
                      borderRadius: 2,
                      background: w.total >= WORKOUT_WEEKLY_GOAL ? '#16a34a' : '#e5e7eb',
                    }}
                    title={`Week of ${w.weekStart}: ${w.total} workout${w.total === 1 ? '' : 's'}${w.total >= WORKOUT_WEEKLY_GOAL ? ' — goal hit' : ''}`}
                  />
                ))}
              </div>
              {/* 7 day-of-week rows, Mon top */}
              {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((label, dayIdx) => (
                <div key={dayIdx} style={{ display: 'flex', gap: 2, alignItems: 'center' }}>
                  <span style={{ width: 16, fontSize: 9, color: '#9ca3af', fontWeight: 600, textAlign: 'right', paddingRight: 2 }}>
                    {label}
                  </span>
                  {workoutCalendar.map(w => {
                    const d = w.days[dayIdx];
                    return (
                      <div
                        key={`${w.weekStart}-${dayIdx}`}
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 3,
                          background: d.within ? '#f3f4f6' : 'transparent',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: d.workedOut ? '#3B6B9C' : 'transparent',
                          fontSize: 13,
                          fontWeight: 700,
                          lineHeight: 1,
                        }}
                        title={d.within ? `${d.iso}${d.workedOut ? ' — workout' : ''}` : ''}
                      >
                        ×
                      </div>
                    );
                  })}
                </div>
              ))}
              {/* ISO week number under each column */}
              <div style={{ display: 'flex', gap: 2, marginLeft: 18, marginTop: 2 }}>
                {workoutCalendar.map(w => (
                  <div
                    key={`weeknum-${w.weekStart}`}
                    style={{
                      width: 14,
                      fontSize: 8,
                      color: '#9ca3af',
                      textAlign: 'center',
                      fontWeight: 500,
                      lineHeight: 1.1,
                    }}
                    title={`ISO week ${w.weekNumber}, starting ${w.weekStart}`}
                  >
                    {w.weekNumber}
                  </div>
                ))}
              </div>
            </div>
            )}
          </div>
        </div>

        <div>
          <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
            Steps <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· avg {stepsAvg.toLocaleString()}</span>
          </div>
          <div style={chartWrapStyle}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={42} />
                <Tooltip formatter={(v) => [`${(v ?? 0).toLocaleString()} steps`, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                <ReferenceLine y={10000} stroke="#16a34a" strokeDasharray="5 3" strokeWidth={1.25} />
                <Bar dataKey="steps" fill="#16a34a" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div>
          <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
            Sleep <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· avg {sleepAvg}h</span>
          </div>
          <div style={chartWrapStyle}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} unit="h" axisLine={false} tickLine={false} width={32} />
                <Tooltip formatter={(v) => [`${v ?? 0}h`, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                <ReferenceLine y={8} stroke="#6366f1" strokeDasharray="5 3" strokeWidth={1.25} />
                <Bar dataKey="sleep" fill="#6366f1" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div>
          <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
            Meals tracked <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· avg {mealsAvg}%</span>
          </div>
          <div style={chartWrapStyle}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} unit="%" domain={[0, 100]} ticks={[0, 33, 67, 100]} axisLine={false} tickLine={false} width={36} />
                <Tooltip formatter={(v) => [v == null ? '—' : `${v}%`, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                <ReferenceLine y={100} stroke="#d1d5db" strokeDasharray="5 3" strokeWidth={1.25} />
                <Bar dataKey="mealsPct" fill="#c96442" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div>
          <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
            % of daily targets <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>
              · {goals ? `avg ${targetAvg}%` : 'set goals to enable'}
            </span>
          </div>
          <div style={chartWrapStyle}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} unit="%" domain={[0, 100]} ticks={[0, 50, 100]} axisLine={false} tickLine={false} width={36} />
                <Tooltip formatter={(v) => [v == null ? '—' : `${v}%`, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                <ReferenceLine y={100} stroke="#d1d5db" strokeDasharray="5 3" strokeWidth={1.25} />
                <Bar dataKey="targetPct" fill="#ec4899" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div>
          <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
            Vegetables &amp; fruit <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· servings/day</span>
          </div>
          <div style={chartWrapStyle}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={28} allowDecimals={false} />
                <Tooltip
                  formatter={(v, name) => [v == null ? '—' : `${v} servings`, name]}
                  contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }}
                />
                <Bar dataKey="veg" name="Vegetables" fill="#22c55e" radius={[3, 3, 0, 0]} />
                <Bar dataKey="fruit" name="Fruit" fill="#f59e0b" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {hasWhoop && (
          <>
            <div>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                Recovery <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· Whoop · avg {recoveryAvg}%</span>
              </div>
              <div style={chartWrapStyle}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rows} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} unit="%" domain={[0, 100]} ticks={[0, 33, 67, 100]} axisLine={false} tickLine={false} width={36} />
                    <Tooltip formatter={(v) => [v == null ? '—' : `${v}%`, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                    <ReferenceLine y={67} stroke="#16a34a" strokeDasharray="5 3" strokeWidth={1.25} />
                    <Bar dataKey="recovery" fill="#16a34a" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                Day strain <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· Whoop · avg {strainAvg}</span>
              </div>
              <div style={chartWrapStyle}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rows} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} domain={[0, 21]} ticks={[0, 7, 14, 21]} axisLine={false} tickLine={false} width={28} />
                    <Tooltip formatter={(v) => [v == null ? '—' : v, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                    <Bar dataKey="strain" fill="#0ea5e9" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div>
              <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                Calories burned <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· Whoop · avg {whoopCalAvg.toLocaleString()}</span>
              </div>
              <div style={chartWrapStyle}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rows} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={42} />
                    <Tooltip formatter={(v) => [v == null ? '—' : `${v.toLocaleString()} cal`, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                    <Bar dataKey="whoopCalories" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </>
        )}

        {readinessAvg != null && (
          <div>
            <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
              Readiness <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· Oura · avg {readinessAvg}</span>
            </div>
            <div style={chartWrapStyle}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} domain={[0, 100]} ticks={[0, 50, 70, 85, 100]} axisLine={false} tickLine={false} width={42} />
                  <Tooltip formatter={(v) => [v == null ? '—' : v, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                  <ReferenceLine y={85} stroke="#14b8a6" strokeDasharray="5 3" strokeWidth={1.25} />
                  <Bar dataKey="readiness" fill="#14b8a6" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {ouraCalAvg != null && (
          <div>
            <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.35rem' }}>
              Calories burned <span style={{ color: 'var(--color-text-muted)', fontWeight: 400 }}>· Oura · avg {ouraCalAvg.toLocaleString()}</span>
            </div>
            <div style={chartWrapStyle}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} axisLine={false} tickLine={false} width={42} />
                  <Tooltip formatter={(v) => [v == null ? '—' : `${v.toLocaleString()} cal`, '']} contentStyle={{ background: 'rgba(255,255,255,0.95)', border: '1px solid #e5e7eb', borderRadius: 8, fontSize: 12 }} />
                  <Bar dataKey="ouraCalories" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Custom exercise picker for the Log Workout table. A native <select> can't
// hold a button, which is why the in-row "+ Add new exercise" affordance has
// to live in a portal-rendered popover anchored to the trigger.
function ExerciseSelector({ value, options, disabled, muscleGroup, onChange, onAddNew, existingNames, className }) {
  const [open, setOpen] = useState(false);
  // The add form, opened from the menu's "+ Add new exercise".
  const [addOpen, setAddOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 });
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  function close() {
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return undefined;
    function updatePos() {
      const r = triggerRef.current?.getBoundingClientRect();
      if (r) setPos({ top: r.bottom + 2, left: r.left, width: Math.max(r.width, 220) });
    }
    updatePos();
    function onDocMouseDown(e) {
      if (menuRef.current?.contains(e.target)) return;
      if (triggerRef.current?.contains(e.target)) return;
      close();
    }
    function onScroll(e) {
      if (menuRef.current?.contains(e.target)) return;
      close();
    }
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', updatePos);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', updatePos);
    };
  }, [open]);


  const menu = (
    <div
      ref={menuRef}
      className={styles.exSelectMenu}
      style={{ top: pos.top, left: pos.left, minWidth: pos.width }}
    >
      <div className={styles.exSelectOptions}>
        {options.length === 0 ? (
          <div className={styles.exSelectEmpty}>
            No exercises in {muscleGroup || 'this group'} yet.
          </div>
        ) : (
          options.map(ex => (
            <button
              key={ex}
              type="button"
              className={`${styles.exSelectOption} ${ex === value ? styles.exSelectOptionActive : ''}`}
              onClick={() => { onChange(ex); close(); }}
            >{ex}</button>
          ))
        )}
      </div>
      <button
        type="button"
        className={styles.exSelectAddNew}
        disabled={!muscleGroup}
        onClick={() => { close(); setAddOpen(true); }}
        title={!muscleGroup ? 'Pick a muscle group first' : `Add a new exercise to ${muscleGroup}`}
      >+ Add new exercise</button>
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.logCell} ${styles.logExerciseSelect} ${styles.exSelectTrigger} ${className || ''}`}
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
      >
        <span className={styles.exSelectValue}>{value || '—'}</span>
        <span className={styles.exSelectCaret} aria-hidden="true">▾</span>
      </button>
      {open && createPortal(menu, document.body)}
      {addOpen && (
        <AddExerciseModal
          initial={{ muscleGroup }}
          lockMuscleGroup
          existingNames={existingNames}
          onSave={row => { onAddNew(row); }}
          onClose={() => setAddOpen(false)}
        />
      )}
    </>
  );
}

// Centered modal that picks (exerciseType, muscleGroup, exercise) in three
// steps. Step 1 is the discipline — Strength Training or Stretching. Step 2
// shows the muscle groups holding exercises of that discipline. Step 3 shows
// that group's exercises plus an inline "Add new" affordance. Confirming
// step 3 fires onPick with group + exercise so the row gets both atomically;
// the discipline itself isn't stored on the row, it lives on the exercise.
function GroupExercisePicker({
  initialGroup, initialType, exercisesForGroup, groupsForType,
  addExerciseToLibrary, existingNames, loggedOnly = [], onPick, onClose,
}) {
  // Reopening a row that already has an exercise resumes at step 3, exactly
  // like the old two-step picker did — the back buttons walk up from there.
  const [type, setType] = useState(initialGroup ? (initialType || DEFAULT_EXERCISE_TYPE) : '');
  const [group, setGroup] = useState(initialGroup || '');
  // True while the add form is open over the picker — it also keeps the
  // picker's Backspace shortcut from stepping back while you type in the form.
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  // The same, for adding from step 1's search, where no type or group has been
  // chosen yet: the form asks for both.
  const [addingAny, setAddingAny] = useState(false);

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'Backspace' && !adding && !addingAny && !query) {
        // Quick back-step up one level when nothing's typed.
        if (group) setGroup('');
        else if (type) setType('');
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [group, type, adding, addingAny, query, onClose]);

  const options = group ? exercisesForGroup(group, type) : [];
  const q = query.trim().toLowerCase();
  const filtered = q
    ? options.filter(o => o.toLowerCase().includes(q))
    : options;
  // On the muscle-group step the search runs across every group of this
  // discipline, so an exercise can be found by name without knowing where it
  // lives. Each hit carries its group, since picking it sets both.
  const groups = type && !group ? groupsForType(type) : [];
  const groupHits = q ? groups.filter(g => g.toLowerCase().includes(q)) : groups;
  // Step 1 searches everything: every type, every group. Picking a hit fills
  // in the row's group and exercise; the type lives on the exercise itself.
  const catalog = useMemo(() => {
    if (type) return [];
    return EXERCISE_TYPES.flatMap(t => groupsForType(t).flatMap(g => exercisesForGroup(g, t)
      .map(name => ({ name, group: g, exType: t }))));
  }, [type, groupsForType, exercisesForGroup]);
  const allHits = !type && q ? searchExercises(catalog, query) : [];
  // Exercises you've logged that the catalog doesn't offer — a pose typed into
  // a stretch routine, a CSV import, or one since retired, hidden or deleted.
  // Without these, something sitting right there in History searched as "No
  // exercises matching". Picking one puts it back in the Exercises table.
  const historyItems = useMemo(
    () => loggedOnly.map(h => ({ name: h.name, group: h.group, exType: '' })),
    [loggedOnly],
  );
  const historyHits = !type && q ? searchExercises(historyItems, query) : [];
  const allExact = !type && q
    ? hasExactExercise(catalog, query) || hasExactExercise(historyItems, query)
    : false;
  function pickFromHistory(h) {
    addExerciseToLibrary(h.name, h.group, '');
    onPick(h.group, h.name);
  }
  function saveNewAny(row) {
    const g = String(row.muscleGroup || '').trim();
    if (!g) return 'Pick a muscle group so the exercise lands in the picker.';
    if (addExerciseToLibrary(row.exercise, g, row.exerciseType, row)) onPick(g, row.exercise);
    return undefined;
  }

  const exerciseHits = q && !group
    ? groups.flatMap(g => exercisesForGroup(g, type)
      .filter(ex => ex.toLowerCase().includes(q))
      .map(ex => ({ group: g, exercise: ex })))
    : [];

  function pickExercise(name) {
    onPick(group, name);
  }

  function saveNew(row) {
    if (addExerciseToLibrary(row.exercise, group, type, row)) {
      onPick(group, row.exercise);
    }
  }

  const title = group
    ? `${group} — pick an exercise`
    : type
      ? `${type} — pick a muscle group`
      : 'What are you doing?';

  return createPortal(
    <div className={styles.pickerOverlay} onMouseDown={onClose}>
      <div className={styles.pickerModal} onMouseDown={e => e.stopPropagation()}>
        <div className={styles.pickerHeader}>
          {group ? (
            <button type="button" className={styles.pickerBack} onClick={() => { setGroup(''); setAdding(false); setQuery(''); }}>
              ← Groups
            </button>
          ) : type ? (
            <button type="button" className={styles.pickerBack} onClick={() => { setType(''); setAdding(false); setQuery(''); }}>
              ← Back
            </button>
          ) : <span />}
          <h3 className={styles.pickerTitle}>{title}</h3>
          <button type="button" className={styles.pickerClose} onClick={onClose} aria-label="Close">✕</button>
        </div>

        {!type ? (
          <>
            <input
              autoFocus
              type="text"
              className={styles.pickerSearch}
              placeholder="Search all exercises by name…"
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                // Enter takes the top hit, or adds the name when nothing matches.
                if (e.key !== 'Enter' || !q) return;
                e.preventDefault();
                if (allHits.length > 0) onPick(allHits[0].group, allHits[0].name);
                else if (historyHits.length > 0) pickFromHistory(historyHits[0]);
                else setAddingAny(true);
              }}
            />
            {!q ? (
              <>
                <div className={styles.pickerHint}>Or browse by type</div>
                <div className={styles.pickerGroupGrid}>
                  {EXERCISE_TYPES.map(t => (
                    <button
                      key={t}
                      type="button"
                      className={`${styles.pickerGroupBtn} ${styles.pickerTypeBtn}`}
                      onClick={() => { setType(t); setQuery(''); }}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div className={styles.pickerExerciseList}>
                {!allExact && (
                  <button type="button" className={styles.pickerAddNew} style={{ margin: '0 0 0.25rem' }} onClick={() => setAddingAny(true)}>
                    + Add “{query.trim()}” as a new exercise
                  </button>
                )}
                {allHits.length === 0 && historyHits.length === 0 ? (
                  <div className={styles.pickerEmpty}>No exercises matching "{query.trim()}".</div>
                ) : allHits.map(h => (
                  <button
                    key={`${h.group}|${h.exType}|${h.name}`}
                    type="button"
                    className={styles.pickerExerciseBtn}
                    onClick={() => onPick(h.group, h.name)}
                  >
                    {h.name}
                    <span className={styles.pickerExerciseGroup}>{h.group} · {h.exType}</span>
                  </button>
                ))}
                {historyHits.length > 0 && (
                  <>
                    <div className={styles.pickerHint}>From your history, not in your Exercises table</div>
                    {historyHits.map(h => (
                      <button
                        key={`history|${h.group}|${h.name}`}
                        type="button"
                        className={styles.pickerExerciseBtn}
                        title="Logs it and adds it back to your Exercises table"
                        onClick={() => pickFromHistory(h)}
                      >
                        {h.name}
                        <span className={styles.pickerExerciseGroup}>{h.group} · logged before</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
            {addingAny && (
              <AddExerciseModal
                initial={{ exercise: query.trim() }}
                muscleGroups={groupsForType('')}
                existingNames={existingNames}
                onSave={saveNewAny}
                onClose={() => setAddingAny(false)}
              />
            )}
          </>
        ) : !group ? (
          <>
            <input
              autoFocus
              type="text"
              className={styles.pickerSearch}
              placeholder={`Search ${type.toLowerCase()} exercises…`}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            {groupHits.length > 0 && (
              <div className={styles.pickerGroupGrid}>
                {groupHits.map(g => (
                  <button
                    key={g}
                    type="button"
                    className={styles.pickerGroupBtn}
                    onClick={() => { setGroup(g); setQuery(''); }}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}
            {q && (
              <div className={styles.pickerExerciseList}>
                {exerciseHits.length === 0 ? (
                  groupHits.length === 0 && (
                    <div className={styles.pickerEmpty}>
                      No {type.toLowerCase()} exercises matching "{query.trim()}" yet.
                    </div>
                  )
                ) : (
                  exerciseHits.map(({ group: g, exercise: ex }) => (
                    <button
                      key={`${g}|${ex}`}
                      type="button"
                      className={styles.pickerExerciseBtn}
                      onClick={() => onPick(g, ex)}
                    >
                      {ex}
                      <span className={styles.pickerExerciseGroup}>{g}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <input
              autoFocus
              type="text"
              className={styles.pickerSearch}
              placeholder={`Search ${group} exercises…`}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            <div className={styles.pickerExerciseList}>
              {filtered.length === 0 && !adding ? (
                <div className={styles.pickerEmpty}>
                  No {type.toLowerCase()} exercises {query ? `matching "${query}"` : `in ${group}`} yet.
                </div>
              ) : (
                filtered.map(ex => (
                  <button
                    key={ex}
                    type="button"
                    className={styles.pickerExerciseBtn}
                    onClick={() => pickExercise(ex)}
                  >
                    {ex}
                  </button>
                ))
              )}
            </div>
            <button type="button" className={styles.pickerAddNew} onClick={() => setAdding(true)}>
              + Add new {group} {type.toLowerCase()} exercise
            </button>
            {adding && (
              <AddExerciseModal
                initial={{ exercise: query, muscleGroup: group, exerciseType: type }}
                lockMuscleGroup
                lockType
                existingNames={existingNames}
                onSave={saveNew}
                onClose={() => setAdding(false)}
              />
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

// Classify a workout into a calendar bucket by its type name. Lives in
// utils/workoutCategory.js so the weekly-summary email (Node, which can't
// import a component file) buckets a workout identically; re-exported here
// because this module is where the rest of the app has always imported it.
export { workoutCalendarCategory, CAL_ICON };
const CAL_CATS = [
  { key: 'weights', icon: CAL_ICON.weights, label: 'Weights' },
  { key: 'cardio', icon: CAL_ICON.cardio, label: 'Cardio' },
  { key: 'yoga', icon: CAL_ICON.yoga, label: 'Yoga' },
  { key: 'pt', icon: CAL_ICON.pt, label: 'PT' },
  { key: 'rest', icon: CAL_ICON.rest, label: 'Rest' },
];
const CAL_GOALS_KEY = 'sunday-workout-weekly-goals';
const CAL_DEFAULT_GOALS = { weights: 3, cardio: 1, yoga: 1, pt: 0, rest: 2 };

// Month-grid calendar of training days, split into weights / cardio / yoga, with
// per-week goal progress and a REST DAY marker on days with no logged workout.
function WorkoutCalendarView({ workouts, user, typeCategories, stretchRoutineNames }) {
  const now = new Date();
  const [monthStart, setMonthStart] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1));
  // localStorage gives an instant value; Firestore (below) is the cross-device
  // source of truth so goals set on mobile show here and vice-versa.
  const [goals, setGoals] = useState(() => {
    try {
      const r = JSON.parse(localStorage.getItem(CAL_GOALS_KEY));
      if (r && typeof r === 'object') return { ...CAL_DEFAULT_GOALS, ...r };
    } catch { /* ignore */ }
    return CAL_DEFAULT_GOALS;
  });
  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    loadField(user.uid, 'workoutWeeklyGoals').then(remote => {
      if (cancelled || !remote || typeof remote !== 'object') return;
      const merged = { ...CAL_DEFAULT_GOALS, ...remote };
      setGoals(merged);
      try { localStorage.setItem(CAL_GOALS_KEY, JSON.stringify(merged)); } catch { /* ignore */ }
    }).catch(() => { /* keep local */ });
    return () => { cancelled = true; };
  }, [user?.uid]);
  function updateGoal(key, raw) {
    const n = Math.max(0, Math.min(7, parseInt(raw, 10) || 0));
    setGoals(prev => {
      const next = { ...prev, [key]: n };
      try { localStorage.setItem(CAL_GOALS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      if (user?.uid) saveField(user.uid, 'workoutWeeklyGoals', next).catch(() => { /* local kept */ });
      return next;
    });
  }

  // iso date -> { items: [{ label, category }] } over all workouts.
  //
  // Stretch sessions are left out: the player logs a finished routine as a
  // workout so it lands in History and Charts, but a stretch isn't a training
  // day here — it would show as a 🧘 chip and count toward the weekly yoga
  // goal. A day with nothing but stretching reads as a rest day, same as the
  // Week Plan's workout row. Stretching keeps its own per-region goal.
  const byDate = useMemo(() => {
    const m = {};
    for (const w of workouts || []) {
      if (!w?.date) continue;
      if (isStretchWorkout(w, stretchRoutineNames)) continue;
      const cat = workoutCalendarCategory(w, typeCategories);
      if (!m[w.date]) m[w.date] = { items: [] };
      const label = (w.workoutType || '').trim();
      const key = `${cat}|${label.toLowerCase()}`;
      if (!m[w.date].items.some(it => it._key === key)) {
        m[w.date].items.push({ _key: key, label, category: cat });
      }
      if (w.deload) m[w.date].deload = true;
    }
    return m;
  }, [workouts, typeCategories, stretchRoutineNames]);

  const year = monthStart.getFullYear();
  const month = monthStart.getMonth();
  const monthLabel = monthStart.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // Per-day category set; rest = no workout on a day that's already happened.
  const catsOn = (iso) => new Set((byDate[iso]?.items || []).map(it => it.category));
  const isRestDay = (iso) => !(byDate[iso]?.items?.length) && iso <= todayIso;

  // Tally weights/cardio/yoga/rest across a set of ISO dates.
  const tally = (isos) => {
    const out = { weights: 0, cardio: 0, yoga: 0, pt: 0, rest: 0 };
    for (const iso of isos) {
      if (byDate[iso]?.items?.length) {
        const cats = catsOn(iso);
        if (cats.has('weights')) out.weights += 1;
        if (cats.has('cardio')) out.cardio += 1;
        if (cats.has('yoga')) out.yoga += 1;
        if (cats.has('pt')) out.pt += 1;
      } else if (iso <= todayIso) {
        out.rest += 1;
      }
    }
    return out;
  };

  const monthCounts = useMemo(() => {
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const isos = [];
    for (let dd = 1; dd <= daysInMonth; dd++) isos.push(`${monthPrefix}${String(dd).padStart(2, '0')}`);
    return tally(isos);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byDate, monthPrefix, year, month, todayIso]);

  // Full weeks, plus one extra leading week so the previous month's last week
  // is always visible. Trailing days from the next month complete the final row.
  const weeks = useMemo(() => {
    const start = new Date(year, month, 1);
    start.setDate(start.getDate() - start.getDay() - 7);
    const lastOfMonth = new Date(year, month + 1, 0);
    const days = [];
    const cur = new Date(start);
    let guard = 0;
    while ((cur <= lastOfMonth || cur.getDay() !== 0) && guard < 49) {
      days.push(new Date(cur));
      cur.setDate(cur.getDate() + 1);
      guard += 1;
    }
    const out = [];
    for (let i = 0; i < days.length; i += 7) out.push(days.slice(i, i + 7));
    return out;
  }, [year, month]);

  return (
    <div style={{ marginBottom: '1.5rem' }}>
      {/* Header: month nav + month totals */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.6rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <button type="button" className={styles.tab} onClick={() => setMonthStart(new Date(year, month - 1, 1))} aria-label="Previous month">‹</button>
          <h3 className={styles.statsHeading} style={{ margin: 0, minWidth: 160, textAlign: 'center' }}>{monthLabel}</h3>
          <button type="button" className={styles.tab} onClick={() => setMonthStart(new Date(year, month + 1, 1))} aria-label="Next month">›</button>
          <button type="button" className={styles.tab} onClick={() => setMonthStart(new Date(now.getFullYear(), now.getMonth(), 1))}>Today</button>
        </div>
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
          {CAL_CATS.map(cat => (
            <span key={cat.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: '0.85rem' }}>
              <span style={{ fontSize: '1.05rem' }}>{cat.icon}</span> {cat.label}: {monthCounts[cat.key]}
            </span>
          ))}
        </div>
      </div>

      {/* Weekly goals editor */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem', padding: '0.5rem 0.6rem', background: 'var(--color-surface-alt)', borderRadius: 10 }}>
        <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Weekly goals</span>
        {CAL_CATS.map(cat => (
          <label key={cat.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.85rem', fontWeight: 600 }}>
            <span style={{ fontSize: '1.05rem' }}>{cat.icon}</span>
            <span style={{ color: 'var(--color-text-muted)' }}>{cat.label}</span>
            <input
              type="number"
              min={0}
              max={7}
              value={goals[cat.key]}
              onChange={e => updateGoal(cat.key, e.target.value)}
              style={{ width: 46, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)', fontWeight: 700, textAlign: 'center' }}
            />
            <span style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem' }}>/wk</span>
          </label>
        ))}
      </div>

      {/* Weekday headers + goals-column label */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6 }}>
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
            <div key={d} style={{ textAlign: 'center', fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{d}</div>
          ))}
        </div>
        <div style={{ width: 150, textAlign: 'center', fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Week goals</div>
      </div>

      {/* Day grid with per-week goal progress on the right */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {weeks.map((week, wi) => {
          const wk = tally(week.map(isoOf));
          return (
            <div key={wi} style={{ display: 'flex', gap: 6, alignItems: 'stretch' }}>
              <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6 }}>
                {week.map((d, di) => {
                  const iso = isoOf(d);
                  const inMonth = d.getMonth() === month;
                  const items = byDate[iso]?.items || [];
                  const isToday = iso === todayIso;
                  const rest = isRestDay(iso);
                  // Deload days get their own tint: a session saved as a deload,
                  // or (with nothing logged) a day inside a scheduled deload week.
                  // Deload sessions only — a round has no fixed days to tint.
                  const deloadDay = !!byDate[iso]?.deload;
                  return (
                    <div
                      key={di}
                      title={`${items.length ? `${iso} — ${items.map(it => it.label || it.category).join(', ')}` : (rest ? `${iso} — rest day` : iso)}${deloadDay ? ' (deload)' : ''}`}
                      style={{
                        position: 'relative',
                        minHeight: 74,
                        border: `1px solid ${isToday ? 'var(--color-accent)' : deloadDay ? DELOAD_BORDER : 'var(--color-border)'}`,
                        borderRadius: 8,
                        background: deloadDay ? DELOAD_BG : inMonth ? 'var(--color-surface)' : 'var(--color-surface-alt)',
                        opacity: inMonth ? 1 : 0.5,
                      }}
                    >
                      <span style={{ position: 'absolute', top: 4, left: 6, fontSize: '0.7rem', fontWeight: isToday ? 700 : 500, color: isToday ? 'var(--color-accent)' : 'var(--color-text-muted)' }}>{d.getDate()}</span>
                      <div style={{ height: '100%', minHeight: 74, display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 8, padding: '18px 4px 6px' }}>
                        {items.length > 0 ? (
                          items.map((it, ii) => (
                            <div key={ii} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, maxWidth: '100%' }}>
                              <span style={{ fontSize: '1.6rem', lineHeight: 1 }} title={it.category}>{CAL_ICON[it.category]}</span>
                              {it.label ? (
                                <span style={{ fontSize: '0.62rem', fontWeight: 600, color: 'var(--color-text)', textAlign: 'center', lineHeight: 1.1, wordBreak: 'break-word' }}>{it.label}</span>
                              ) : null}
                            </div>
                          ))
                        ) : rest ? (
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                            <span style={{ fontSize: '1.4rem', lineHeight: 1, opacity: 0.6 }}>{CAL_ICON.rest}</span>
                            <span style={{ fontSize: '0.56rem', fontWeight: 700, color: 'var(--color-text-muted)', letterSpacing: '0.04em' }}>REST DAY</span>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
              {/* Per-week goal progress (right side) */}
              <div style={{ width: 150, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 5, padding: '6px 8px', border: '1px solid var(--color-border)', borderRadius: 8, background: 'var(--color-surface-alt)' }}>
                {CAL_CATS.map(cat => {
                  const got = wk[cat.key];
                  const goal = goals[cat.key];
                  const met = goal > 0 && got >= goal;
                  return (
                    <span key={cat.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: '0.74rem', color: met ? '#16a34a' : 'var(--color-text-muted)' }}>
                      <span style={{ fontSize: '0.95rem' }}>{cat.icon}</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{got}{goal > 0 ? `/${goal}` : ''}</span>
                      {met ? <span>✓</span> : null}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.85rem' }}>
        {CAL_ICON.weights} weights · {CAL_ICON.cardio} cardio · {CAL_ICON.yoga} yoga · {CAL_ICON.pt} PT · {CAL_ICON.rest} rest. A day is categorized by its workout type
        (PT: PT/physio/rehab…; yoga: yoga/pilates/stretch…; cardio: run/cycle/swim/HIIT…; everything else is weights). Days with no logged workout up to today show
        <strong> REST DAY</strong>. Per-week progress (under each week) is Sunday–Saturday; faded days are from neighboring months.
      </p>
    </div>
  );
}

export function WorkoutPage({ onBack, user }) {
  const [workouts, setWorkouts] = useState(loadWorkouts);
  // True once the live subscription has delivered the cloud copy — the
  // one-time body-weight backfill below must not run on a stale local cache.
  const [workoutsFromCloud, setWorkoutsFromCloud] = useState(false);
  const [selectedDate, setSelectedDate] = useState(todayStr());

  // Weigh-ins, for the strength-to-bodyweight chart metric. Seeded from
  // localStorage (firestoreSync hydrates it there) and refreshed when a weigh-in
  // lands — the same pattern the Progress page uses for the same array.
  const [weightLog, setWeightLog] = useState(() => {
    try { const a = JSON.parse(localStorage.getItem('sunday-weight-log') || '[]'); return Array.isArray(a) ? a : []; }
    catch { return []; }
  });
  useEffect(() => {
    const reload = () => {
      try { const a = JSON.parse(localStorage.getItem('sunday-weight-log') || '[]'); setWeightLog(Array.isArray(a) ? a : []); }
      catch { /* keep what we have */ }
    };
    window.addEventListener('weight-logged', reload);
    window.addEventListener('firestore-sync', reload);
    return () => {
      window.removeEventListener('weight-logged', reload);
      window.removeEventListener('firestore-sync', reload);
    };
  }, []);
  const bodyweightAt = useMemo(() => makeBodyweightLookupStrict(weightLog), [weightLog]);

  // Long-open tabs drift: selectedDate is set once at mount, so a tab opened
  // yesterday and used today would save against yesterday's date. Refresh it
  // to today every time the tab regains focus, but only if the user hasn't
  // explicitly chosen a date for this session.
  const userPickedDateRef = useRef(false);
  useEffect(() => {
    function refreshIfStale() {
      if (document.hidden) return;
      if (userPickedDateRef.current) return;
      const today = todayStr();
      setSelectedDate(prev => (prev === today ? prev : today));
    }
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);
    refreshIfStale();
    return () => {
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('focus', refreshIfStale);
    };
  }, []);

  // Live-subscribe to the per-workout subcollection so workouts saved on
  // the mobile app appear here within a second. Each workout is its own
  // doc under users/{uid}/workouts/{id} (v2 schema — mirrors mobile).
  // Echoes from our own writes are skipped via JSON-equality so they
  // don't cause re-renders.
  useEffect(() => subscribeWorkouts(user?.uid, sorted => {
    // Echoes from our own writes are skipped via JSON-equality so they don't
    // cause re-renders. The mirror write lives in subscribeWorkouts now, so
    // every page reading it gets the same fresh copy.
    setWorkouts(prev => (JSON.stringify(sorted) === JSON.stringify(prev) ? prev : sorted));
    setWorkoutsFromCloud(true);
  }), [user?.uid]);
  const [savedGyms, setGymsState] = useState(loadGyms);
  const gyms = useMemo(() => savedGyms ?? defaultGyms(workouts), [savedGyms, workouts]);
  // Null until one is chosen: a new browser's workouts arrive after this renders.
  const [pickedGym, setGym] = useState(null);
  const gym = pickedGym ?? gyms[0] ?? '';
  const [weightUnit, setWeightUnitState] = useState(loadWeightUnit);
  const setWeightUnit = (unit) => {
    setWeightUnitState(unit);
    saveWeightUnit(unit, user?.uid);
  };
  useEffect(() => {
    const refresh = () => setWeightUnitState(loadWeightUnit());
    window.addEventListener('firestore-sync', refresh);
    return () => window.removeEventListener('firestore-sync', refresh);
  }, []);
  const [locationEditorOpen, setLocationEditorOpen] = useState(false);
  const [workoutType, setWorkoutType] = useState('');
  // Whether this session included a sauna. Mirrors the mobile app's per-workout
  // 🧖 toggle; persisted on the Workout (Workout.sauna) and counted by the Week
  // Plan's weekly sauna goal.
  const [sauna, setSauna] = useState(false);

  // ── Deload weeks (Deload tab) ──────────────────────────────────────────────
  // `deloadSettings` on the user doc, shared with the phone; localStorage is
  // only for instant paint. Re-read whenever the Deload tab opens.
  const [deloadSettings, setDeloadSettings] = useState(() => {
    try { return normalizeDeloadSettings(JSON.parse(localStorage.getItem(DELOAD_KEY) || 'null')); }
    catch { return normalizeDeloadSettings(null); }
  });
  // The Log tab's deload button: true = this session is a deload, false = it
  // isn't, null = whatever the deload round says for its type. Reset per date;
  // a saved session reopens with the choice it was saved with.
  const [deloadChoice, setDeloadChoice] = useState(null);
  // The rows as they were before the button turned them into deload numbers,
  // so turning it back off restores exactly what was there.
  const preDeloadEntriesRef = useRef(null);
  const [entries, setEntries] = useState(() => blankEntries());
  // "Use my body weight": rows flagged useBodyWeight carry the weigh-in for
  // this session's week in `weight` (utils/bodyweightLoad.js). Re-pointed
  // whenever a weigh-in lands or the date changes, so a refilled row always
  // shows your most recent body weight rather than last session's.
  const sessionBodyweightLb = useMemo(
    () => bodyweightLbForWeek(weightLog, selectedDate),
    [weightLog, selectedDate],
  );
  useEffect(() => {
    setEntries(prev => applyBodyweightToEntries(prev, sessionBodyweightLb));
  }, [entries, sessionBodyweightLb]);
  // Row index whose group/exercise picker modal is currently open.
  // null = closed. Set by + Add Exercise and by clicking an empty row.
  const [pickerIdx, setPickerIdx] = useState(null);
  // Exercise name whose "How to do it" demo modal is open (null = closed).
  const [demoName, setDemoName] = useState(null);
  // Which subtab of the exercise popup is showing, and which Log row opened it
  // (null when opened from somewhere with no row, e.g. a future call site) —
  // the Notes tab edits that row's note in place.
  const [demoTab, setDemoTab] = useState('notes');
  const [demoRowIdx, setDemoRowIdx] = useState(null);

  function openExerciseInfo(rowIdx, name) {
    setDemoRowIdx(rowIdx);
    setDemoName(name);
    setDemoTab('notes');
  }
  // From a History row: the same popup, on that day's heart rate.
  const [demoHrDate, setDemoHrDate] = useState(null);
  function openExerciseHeartRate(date, name) {
    setDemoRowIdx(null);
    setDemoName(name);
    setDemoTab('heart');
    setDemoHrDate(date);
  }
  function closeExerciseInfo() {
    setDemoHrDate(null);
    setDemoName(null);
    setDemoRowIdx(null);
  }
  const [viewMode, setViewMode] = useState('log'); // 'log' | 'history' | 'charts' | 'progress' | 'weekly' | 'relative' | 'deload' | 'body' | 'exercises' | 'steps' | 'sleep' | 'stats' (Overview)
  const deloadTabOpen = viewMode === 'deload';
  useEffect(() => {
    if (!user?.uid) return;
    let alive = true;
    loadField(user.uid, DELOAD_FIELD).then(v => {
      if (!alive || !v || typeof v !== 'object') return;
      const next = normalizeDeloadSettings(v);
      setDeloadSettings(next);
      try { localStorage.setItem(DELOAD_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    }).catch(() => {});
    return () => { alive = false; };
  }, [user?.uid, deloadTabOpen]); // re-read whenever the Deload tab opens
  const changeDeloadSettings = useCallback((next) => {
    setDeloadSettings(next);
    try { localStorage.setItem(DELOAD_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    if (user?.uid) saveField(user.uid, DELOAD_FIELD, next).catch(() => {});
  }, [user?.uid]);
  // The exercise list behind every picker on this page. It is SHARED: one
  // Firestore document (sharedData/exerciseLibrary) that every account reads
  // and writes, so an exercise anyone adds is an exercise everyone can pick.
  // What's on screen is that shared list merged with any row this account still
  // has only in its own legacy copy — see mergeExerciseLibraries.
  const [exerciseLibrary, setExerciseLibrary] = useState(loadLibrary);
  // The two halves of that merge, kept in refs rather than state: either one
  // arriving re-runs the merge, and neither is rendered on its own.
  const sharedLibraryRef = useRef([]);
  const personalLibraryRef = useRef(loadLibrary());
  // The last list we showed. Edits are published to the shared document as a
  // DIFF against this, not as a wholesale array write — every account writes
  // the same array field, so replacing it from a stale local copy would drop
  // whatever somebody else added in between.
  const libraryRef = useRef(exerciseLibrary);
  useEffect(() => { libraryRef.current = exerciseLibrary; }, [exerciseLibrary]);
  // Set when the shared document can't be read — in practice a
  // permission-denied because the /sharedData rule isn't deployed. Surfaced in
  // the Exercises tab: a silent fallback to the per-account list is
  // indistinguishable from the feature working, which is exactly how this went
  // unnoticed the first time.
  const [sharedLibraryError, setSharedLibraryError] = useState(null);

  // Recompute what's on screen from the shared list plus this account's
  // leftovers. Shared wins on a name collision — it's the copy everyone else is
  // looking at.
  const applyMergedLibrary = useCallback(() => {
    const merged = mergeExerciseLibraries(sharedLibraryRef.current, personalLibraryRef.current);
    setExerciseLibrary(prev => (JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged));
    try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(merged)); } catch { /* quota or disabled storage */ }
  }, []);

  // Mirror the mobile app: per-user custom exercises and hidden defaults
  // live on the user doc so the picker matches across web + iOS.
  const [customExercises, setCustomExercises] = useState([]);
  const [hiddenExercises, setHiddenExercises] = useState([]);
  // Guided stretch routines. Same user-doc field the mobile app reads and
  // writes (`stretchRoutines`), so a routine built here plays on the phone.
  const [stretchRoutines, setStretchRoutines] = useState([]);
  // Until the user doc comes back this list is [], which on screen is
  // indistinguishable from "no routines yet" — and loadField reads the WHOLE
  // user doc, so on a big account that window is long enough to save inside.
  // Saving there wrote the one new routine over everything already stored, and
  // then the read landed and replaced the list on screen: the routine you just
  // made vanished and the old ones came back. Hence both guards — the editor
  // stays shut until `stretchLoaded`, and a save marks the list dirty so a slow
  // read can't overwrite what you just did either.
  const [stretchLoaded, setStretchLoaded] = useState(false);
  const stretchDirty = useRef(false);
  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    setStretchLoaded(false);
    stretchDirty.current = false;
    loadField(user.uid, 'stretchRoutines').then(v => {
      if (cancelled) return;
      if (Array.isArray(v) && !stretchDirty.current) {
        setStretchRoutines(v.map(normalizeRoutine).filter(Boolean));
      }
      setStretchLoaded(true);
    }).catch(() => { if (!cancelled) setStretchLoaded(true); });
    return () => { cancelled = true; };
  }, [user?.uid]);
  const saveStretchRoutines = useCallback((next) => {
    stretchDirty.current = true;
    setStretchRoutines(next);
    if (!user?.uid) return;
    // Say so when the write fails. A routine that silently doesn't persist is
    // worse than an error — the list looks right until the next reload, which
    // is the whole reason this was hard to pin down.
    saveField(user.uid, 'stretchRoutines', next).catch(err => {
      console.error('[stretchRoutines] save failed', err);
      alert(`Couldn't save your stretch routines: ${err?.message || err}`);
    });
  }, [user?.uid]);
  // Routine names, for recognising stretch workouts logged before they carried
  // a `source` tag — the player writes the routine name into every entry's
  // notes. See isStretchWorkout.
  const stretchRoutineNames = useMemo(
    () => new Set(stretchRoutines.map(r => String(r?.name || '').trim().toLowerCase()).filter(Boolean)),
    [stretchRoutines],
  );
  const isStretchLog = useCallback(
    (w) => isStretchWorkout(w, stretchRoutineNames),
    [stretchRoutineNames],
  );
  // A deload ROUND (utils/deload): after the training block, the next session
  // of each deload type is a deload. Whether THIS session is one depends on
  // its type; the session being edited is left out, so re-saving a deload
  // doesn't see itself as that type's deload already done.
  const deloadEditingId = workouts.find(w => w.date === selectedDate && !isStretchLog(w))?.id;
  const deloadDueForType = (t) => deloadDueFor(deloadSettings, workouts, t, selectedDate, { excludeId: deloadEditingId });
  const deloadRoundOnDate = deloadRound(deloadSettings, workouts, selectedDate, { excludeId: deloadEditingId });
  const deloadRoundToday = deloadRound(deloadSettings, workouts, new Date());
  const deloadWeekOn = deloadDueForType(workoutType);
  const deloadActive = deloadChoice ?? deloadWeekOn;
  // Habits, for the "marks habit" link on a routine. Read-only here — the
  // Habits page owns editing them; this page only ever writes a habitLog cell.
  // Parked and never-started habits are left out of the picker: linking a
  // routine to one you've shelved would quietly resurrect it in the KPIs.
  const [habits, setHabits] = useState([]);
  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    loadField(user.uid, 'habits').then(v => {
      if (cancelled || !Array.isArray(v)) return;
      const parked = new Set(['on hold', 'abandoned', 'not started', 'havent started']);
      setHabits(
        v.filter(h => h?.id && String(h?.name || '').trim()
            && !parked.has(String(h?.status || '').trim().toLowerCase()))
          .map(h => ({ id: h.id, name: String(h.name).trim(), cadence: h.cadence }))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
      );
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [user?.uid]);
  // Per-muscle-group stretch goal, in minutes over a rolling window. Shared with
  // the phone via users/{uid}.stretchGoalMin.
  const [stretchGoalMin, setStretchGoalMin] = useState(DEFAULT_STRETCH_GOAL_MIN);
  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    loadField(user.uid, 'stretchGoalMin')
      .then(v => { if (!cancelled && v != null) setStretchGoalMin(clampGoalMin(v)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [user?.uid]);
  const goalSaveTimer = useRef(null);
  const updateStretchGoalMin = useCallback((raw) => {
    // Local-first so typing stays responsive; debounced because a number input
    // fires per keystroke.
    setStretchGoalMin(raw);
    if (!user?.uid) return;
    clearTimeout(goalSaveTimer.current);
    goalSaveTimer.current = setTimeout(() => {
      saveField(user.uid, 'stretchGoalMin', clampGoalMin(raw)).catch(() => {});
    }, 700);
  }, [user?.uid]);
  useEffect(() => () => clearTimeout(goalSaveTimer.current), []);

  // Range-of-motion measurements (users/{uid}.romMeasurements). Same shape of
  // hazard as stretchRoutines: every save is built from the current store, so a
  // save made before the read lands would write one measurement over all of
  // them, and the read landing afterwards would put the old ones back on
  // screen. Hence the same loaded flag + dirty ref.
  const [romMeasurements, setRomMeasurements] = useState(() => normalizeRomMeasurements(null));
  const [romLoaded, setRomLoaded] = useState(false);
  const romDirty = useRef(false);
  // The store as of the last write, so a save can build on it without a
  // functional setState — the new store has to be handed to saveField as well
  // as to React, and a state updater must stay pure.
  const romRef = useRef(romMeasurements);
  useEffect(() => {
    if (!user?.uid) return;
    let cancelled = false;
    setRomLoaded(false);
    romDirty.current = false;
    loadField(user.uid, 'romMeasurements').then(v => {
      if (cancelled) return;
      if (!romDirty.current) {
        const loaded = normalizeRomMeasurements(v);
        romRef.current = loaded;
        setRomMeasurements(loaded);
      }
      setRomLoaded(true);
    }).catch(() => { if (!cancelled) setRomLoaded(true); });
    return () => { cancelled = true; };
  }, [user?.uid]);
  // The dial commits on every arrow-key nudge and the number box on every blur,
  // so the write is debounced — otherwise holding an arrow key is one Firestore
  // write per degree. Local state stays immediate; only the network waits.
  const romSaveTimer = useRef(null);
  const romPending = useRef(false);
  const flushRom = useCallback(() => {
    clearTimeout(romSaveTimer.current);
    if (!romPending.current || !user?.uid) return;
    romPending.current = false;
    // Say so when the write fails. A measurement that silently doesn't persist
    // looks right until the next reload, and by then you've lost the reading.
    saveField(user.uid, 'romMeasurements', romRef.current).catch(err => {
      console.error('[romMeasurements] save failed', err);
      alert(`Couldn't save your range-of-motion measurement: ${err?.message || err}`);
    });
  }, [user?.uid]);
  const persistRom = useCallback((next) => {
    romDirty.current = true;
    romRef.current = next;
    setRomMeasurements(next);
    if (!user?.uid) return;
    romPending.current = true;
    clearTimeout(romSaveTimer.current);
    romSaveTimer.current = setTimeout(flushRom, 600);
  }, [user?.uid, flushRom]);
  // Leaving the page (or the tab) must not drop a debounced measurement.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushRom(); };
    document.addEventListener('visibilitychange', onHide);
    return () => { document.removeEventListener('visibilitychange', onHide); flushRom(); };
  }, [flushRom]);
  const saveRomMeasurement = useCallback((id, side, value) => {
    persistRom(recordRomMeasurement(romRef.current, id, side, value));
  }, [persistRom]);
  const clearRomMeasurementFor = useCallback((id, side) => {
    persistRom(clearRomMeasurement(romRef.current, id, side));
  }, [persistRom]);

  // Resolve the visible exercise list for a muscle group from the user's own
  // data only (so the web stays in sync with the mobile app):
  //   - user's exerciseLibrary entries (the Exercises table) in this group
  //   - user's customExercises (the mobile-only field) for this group
  //   - minus anything in hiddenExercises
  // No hardcoded defaults: an exercise the user hasn't added to their Exercises
  // table never appears in the picker. Deduped case-insensitively, sorted.
  // `exerciseType` (optional) narrows the list to one discipline — 'Strength
  // Training' or 'Stretching' — which is the step the picker asks about before
  // the muscle group. Omitted (the dropdowns elsewhere on the page) = no
  // filtering, so those keep showing the whole group.
  function computeExercisesForGroup(group, exerciseType) {
    const groupLc = group.toLowerCase();
    const wantType = normalizeExerciseType(exerciseType);
    const libraryForGroup = [];
    for (const item of exerciseLibrary || []) {
      if (item?.retired || !item?.exercise) continue;
      const mg = effectiveMuscleGroup(item);
      if (mg?.toLowerCase() !== groupLc) continue;
      if (wantType && effectiveExerciseType(item, mg) !== wantType) continue;
      libraryForGroup.push(item.exercise);
    }
    const custom = (customExercises || [])
      .filter(e => (e?.muscleGroup || '').toLowerCase() === groupLc)
      .filter(e => !wantType || effectiveExerciseType(e, e?.muscleGroup) === wantType)
      .map(e => e?.name)
      .filter(Boolean);
    const hiddenLc = new Set((hiddenExercises || []).map(n => String(n).toLowerCase()));
    const seen = new Set();
    const merged = [];
    for (const name of [...libraryForGroup, ...custom]) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (hiddenLc.has(key)) continue;
      merged.push(name);
    }
    merged.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    return merged;
  }

  // computeExercisesForGroup rescans the whole library and re-sorts on every
  // call, and the History table asks once per rendered row — so cache by
  // group+type and drop the cache whenever the library behind it changes.
  // Callers must treat the returned array as read-only.
  const exerciseOptionsCache = useMemo(
    () => new Map(),
    // Not read by the factory — these are the cache's invalidation trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [exerciseLibrary, customExercises, hiddenExercises],
  );
  function exercisesForGroup(group, exerciseType) {
    if (!group) return [];
    const key = `${group}::${exerciseType || ''}`;
    let cached = exerciseOptionsCache.get(key);
    if (!cached) {
      cached = computeExercisesForGroup(group, exerciseType);
      exerciseOptionsCache.set(key, cached);
    }
    return cached;
  }

  // Every group the pickers should offer: the built-in catalog plus whatever
  // groups the user's own exercises actually sit in. Libraries organised by
  // split (Push / Pull / Snack) aren't in MUSCLE_GROUPS, and without this those
  // exercises can't be reached from the log at all.
  // Names the add form treats as already taken: every exercise you can SEE.
  // Retired and hidden ones are left out on purpose — adding one of those
  // again is how you get it back (addExerciseToLibrary revives it).
  const visibleExerciseNames = useMemo(() => {
    const hiddenLc = new Set((hiddenExercises || []).map(n => String(n).toLowerCase()));
    const out = [];
    for (const e of exerciseLibrary || []) {
      const n = String(e?.exercise || '').trim();
      if (n && !e.retired && !hiddenLc.has(n.toLowerCase())) out.push(n);
    }
    for (const c of customExercises || []) {
      const n = String(c?.name || '').trim();
      if (n && !hiddenLc.has(n.toLowerCase())) out.push(n);
    }
    return out;
  }, [exerciseLibrary, customExercises, hiddenExercises]);

  // Logged exercises the picker's search can't otherwise reach (see
  // historyOnlyExercises). A row logged without a group borrows the library's
  // group for that name; one with neither is left out, since picking it
  // couldn't fill in the row's group.
  const loggedOnlyExercises = useMemo(
    () => historyOnlyExercises(workouts, visibleExerciseNames)
      .map(h => ({ ...h, group: h.group || muscleGroupForExercise(h.name) }))
      .filter(h => h.group),
    // muscleGroupForExercise reads exerciseLibrary / customExercises.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workouts, visibleExerciseNames, exerciseLibrary, customExercises],
  );

  const allMuscleGroups = useMemo(() => {
    const seen = new Set(MUSCLE_GROUPS.map(g => g.toLowerCase()));
    const extra = [];
    const fromData = [
      ...(exerciseLibrary || []).filter(i => !i?.retired && i?.exercise).map(i => effectiveMuscleGroup(i) || ''),
      ...(customExercises || []).map(e => e?.muscleGroup || ''),
    ];
    for (const raw of fromData) {
      const name = String(raw).trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      extra.push(name);
    }
    extra.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    return [...MUSCLE_GROUPS, ...extra];
  }, [exerciseLibrary, customExercises]);

  // Group order once a type is chosen: the ones already holding an exercise of
  // that type first, then the rest. Empty groups stay on the grid so a
  // brand-new one — an untouched Chest — can still be picked and filled.
  function groupsForType(exerciseType) {
    const wantType = normalizeExerciseType(exerciseType);
    if (!wantType) return allMuscleGroups;
    const filled = [];
    const empty = [];
    for (const g of allMuscleGroups) {
      (exercisesForGroup(g, wantType).length > 0 ? filled : empty).push(g);
    }
    return [...filled, ...empty];
  }

  // Muscle group an exercise belongs to, by name, from the user's own data.
  function muscleGroupForExercise(name) {
    const lower = String(name || '').trim().toLowerCase();
    if (!lower) return '';
    const row = (exerciseLibrary || []).find(
      e => e?.exercise && e.exercise.trim().toLowerCase() === lower,
    );
    if (row) return effectiveMuscleGroup(row) || '';
    const custom = (customExercises || []).find(
      e => e?.name && e.name.trim().toLowerCase() === lower,
    );
    return (custom?.muscleGroup || '').trim();
  }

  // Body-map ids for one stretch pose, for the routine editor's front/back map.
  // The library row's own Primary/Secondary columns win when filled; failing
  // that stretchPoseMuscleNames reads the pose name, then its region.
  function stretchPoseMuscles(name) {
    const lower = String(name || '').trim().toLowerCase();
    const row = lower
      ? (exerciseLibrary || []).find(e => e?.exercise && e.exercise.trim().toLowerCase() === lower)
      : null;
    const { names } = stretchPoseMuscleNames(name, {
      primary: row?.primaryMuscles,
      secondary: row?.secondaryMuscles,
      group: muscleGroupForExercise(name),
    });
    return names.flatMap(nameToMuscles);
  }

  // Every Stretching-tagged exercise, across all muscle groups — the pool the
  // routine builder offers. Same source as the picker's Stretching branch.
  function stretchExerciseNames() {
    const set = new Set();
    for (const g of allMuscleGroups) for (const n of exercisesForGroup(g, 'Stretching')) set.add(n);
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }

  // Is this exercise one of the user's Stretching-tagged ones? Shared by the
  // goal board and the body map's stretch lens so both agree on what counts.
  // Memoised: the body map calls this once per logged entry, so rebuilding the
  // set per call would walk the whole library thousands of times a render.
  const stretchNameSet = useMemo(
    () => new Set(stretchExerciseNames().map(n => n.toLowerCase())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [exerciseLibrary, customExercises],
  );
  const isStretchExercise = useCallback(
    (name) => stretchNameSet.has(String(name || '').trim().toLowerCase()),
    [stretchNameSet],
  );

  // Goal board rows — always the seven body regions, whatever is tagged.
  // `isStretch` keys off the exercise's resolved type, so a timed plank in the
  // same session doesn't inflate the Abdominals stretch total.
  function stretchGoalRows() {
    const secs = stretchSecondsByRegion(workouts, isStretchExercise);
    return stretchGoalProgress(secs, stretchGoalMin);
  }

  // The entries behind each row, so clicking a number can show what made it.
  function stretchGoalEntries() {
    return stretchEntriesByRegion(workouts, isStretchExercise);
  }

  // Mark the habit a routine is linked to, for the period the logged date falls
  // in. Returns a line to append to the confirmation, or '' when there's nothing
  // linked.
  //
  // Deliberately NOT an automation rule: the habit stays a MANUAL one, so it
  // still shows up in the needs-logging counts on days the stretching happened
  // away from the app, and a mark made here can be changed or erased by hand
  // without an engine refilling it. Only ever fills an EMPTY cell — a mark
  // already there (including one the user set by hand) always wins.
  async function markRoutineHabit(routine) {
    if (!routine?.habitId || !user?.uid) return '';
    const habit = habits.find(h => h.id === routine.habitId);
    if (!habit) return ''; // link points at a habit that's since been deleted
    const [y, m, d] = selectedDate.split('-').map(Number);
    const key = periodKey(habit.cadence, new Date(y, m - 1, d));
    const log = await loadHabitLog(user.uid);
    if (log?.[key]?.[habit.id]) return `\n\n“${habit.name}” was already logged for this period.`;
    // Just this cell — the read above is only for the already-logged check, and
    // writing the whole year back from it would drop anything recorded between
    // that read and this write.
    await saveHabitLogCells(user.uid, [{ key, habitId: habit.id, mark: 'done' }]);
    return `\n\n✓ Marked habit: ${habit.name}`;
  }

  // markRoutineHabit's result line, or an apology if the write failed — a
  // failed habit mark must never take the finished routine's log down with it.
  async function markRoutineHabitLine(routine) {
    try {
      return await markRoutineHabit(routine);
    } catch (err) {
      console.error('[stretch] habit mark failed', err);
      return '\n\nCouldn’t mark the linked habit — log it by hand on the Habits page.';
    }
  }

  // Log a finished routine as a workout on the selected date. Each pose becomes
  // an entry whose first set is its hold written as a duration ("40s") — a
  // shape parseSetValue already understands, so it feeds History, Charts and
  // the calendar sync with no special-casing.
  async function logStretchRoutine(routine, poseNames) {
    if (!poseNames || poseNames.length === 0) return;
    // A routine set to "Don't log" writes no workout at all — a quick desk
    // stretch doesn't have to count as a session. Its habit link still fires:
    // the two are independent choices on the routine.
    if (routine.logWorkout === false) {
      return 'Not logged as a workout — this routine is set to “Don’t log”.'
        + await markRoutineHabitLine(routine);
    }
    // One SET per hold, not one summed cell: a both-sides pose reads "45s 30s"
    // in History, which is the left and the right, and the goal board still
    // counts the whole 75s because totalSeconds sums the sets either way.
    const holdsByName = new Map();
    for (const cue of buildCueSequence(routine)) {
      if (cue.kind !== 'hold') continue;
      const prev = holdsByName.get(cue.stepName);
      if (prev) prev.push(cue.seconds);
      else holdsByName.set(cue.stepName, [cue.seconds]);
    }
    const newEntries = poseNames.map(name => {
      const holds = holdsByName.get(name) ?? [routine.holdSec];
      const sets = ['', '', '', ''];
      // Four set cells is what the table has; the rare overflow (the same pose
      // three-plus times, both sides) folds into the last one so no held time
      // is silently dropped from the goal board.
      holds.forEach((sec, i) => {
        const slot = Math.min(i, sets.length - 1);
        sets[slot] = i < sets.length ? `${sec}s` : `${Number(sets[slot].replace('s', '')) + sec}s`;
      });
      return enrichEntry({
        // The pose's OWN muscle group, not a blanket "Yoga" — that's what lets the
        // per-group stretch goal (and Charts, and History filters) tell a hamstring
        // session from a shoulder one. Yoga only as a last resort.
        group: muscleGroupForExercise(name) || 'Yoga',
        exercise: name,
        sets,
        setDone: sets.map(v => v !== ''),
        weight: '',
        perArm: false,
        notes: routine.name,
        time: '',
      });
    });
    // The routine's own workout type, so a yoga flow and a desk-stretch don't
    // pile into the same bucket. Unset falls back to Yoga, which is what every
    // routine did before the field existed.
    //
    // A type that has since been REMOVED from the list is KEPT, not rewritten.
    // removeWorkoutType leaves routines tagged with it, so the routine went on
    // logging to a type no pill shows and those sessions counted toward
    // nothing. The repair is to put the type back rather than to merge it into
    // the default: a stretch routine is not a yoga session, and filing one
    // under the other loses the distinction the two types exist to draw.
    // A routine still logging to a type is what keeps that type alive.
    const routineType = (routine.workoutType || '').trim();
    const workoutType = routineType || STRETCH_DEFAULT_WORKOUT_TYPE;
    if (routineType && !workoutTypes.includes(routineType)) {
      commitWorkoutTypes([...workoutTypes, routineType]);
    }
    const workout = {
      id: newWorkoutId(),
      date: selectedDate,
      gym,
      workoutType,
      entries: newEntries,
      // Marks this as the player's work, so the day's log editor leaves it
      // alone — it belongs in History, not in the rows you're still filling in.
      source: STRETCH_WORKOUT_SOURCE,
      savedAt: new Date().toISOString(),
    };
    const next = [...workouts, workout].sort((a, b) => b.date.localeCompare(a.date));
    commitWorkouts(next);

    const habitLine = await markRoutineHabitLine(routine);
    // Returned rather than alerted: the player logs automatically when the
    // routine ends, and an alert firing on its own at that moment would be an
    // interruption. The completion screen shows this instead.
    return `Logged ${newEntries.length} pose${newEntries.length === 1 ? '' : 's'}`
      + ` to your ${workoutType} workout.${habitLine}`;
  }

  // The discipline a logged exercise belongs to, resolved by name against the
  // user's own data. Used to reopen the picker on the right step when editing
  // a row that already has an exercise.
  function exerciseTypeForName(name) {
    const lower = String(name || '').trim().toLowerCase();
    if (!lower) return '';
    const row = (exerciseLibrary || []).find(
      e => e?.exercise && e.exercise.trim().toLowerCase() === lower,
    );
    if (row) return effectiveExerciseType(row, effectiveMuscleGroup(row));
    const custom = (customExercises || []).find(
      e => e?.name && e.name.trim().toLowerCase() === lower,
    );
    if (custom) return effectiveExerciseType(custom, custom.muscleGroup);
    return '';
  }

  // Live-subscribe to the SHARED library. An exercise anyone adds — from their
  // phone or from another browser — shows up in the pickers here without a
  // reload, which is the whole point of it being one document.
  useEffect(() => {
    if (!user?.uid) return;
    const unsub = subscribeToSharedExercises(
      rows => {
        sharedLibraryRef.current = rows;
        setSharedLibraryError(null);
        applyMergedLibrary();
      },
      err => setSharedLibraryError(err),
    );
    return () => unsub();
  }, [user?.uid, applyMergedLibrary]);

  // Publish an edit to the shared library and update what's on screen.
  //
  // Every path that changes the list goes through here, so there is one place
  // that knows an edit is now everyone's. The legacy per-account mirror is
  // still written alongside — see saveLibrary.
  const commitLibrary = useCallback((next) => {
    const prev = libraryRef.current || [];
    libraryRef.current = next;
    setExerciseLibrary(next);
    saveLibrary(next, user?.uid);
    applySharedExerciseEdit(prev, next).catch(err => {
      console.error('[sharedExercises] publish failed', err);
      setSharedLibraryError(err);
    });
  }, [user?.uid]);

  // Live-subscribe to the user doc for the per-account fields that are still
  // personal on purpose — customExercises, hiddenExercises — and for the legacy
  // exerciseLibrary copy that backs the merge above.
  useEffect(() => {
    if (!user?.uid) return;
    const ref = doc(db, 'users', user.uid);
    const unsub = onSnapshot(
      ref,
      snap => {
        const data = snap.exists() ? snap.data() : null;
        const remoteLibrary = Array.isArray(data?.exerciseLibrary) ? data.exerciseLibrary : [];
        const remoteCustom = Array.isArray(data?.customExercises) ? data.customExercises : [];
        // Only when it has something in it: an account whose rows have all been
        // published to the shared list has nothing left to contribute here, and
        // an empty read must not be able to drop rows off the screen.
        if (remoteLibrary.length > 0) {
          personalLibraryRef.current = remoteLibrary;
          applyMergedLibrary();
        }
        setCustomExercises(remoteCustom);
        setHiddenExercises(Array.isArray(data?.hiddenExercises) ? data.hiddenExercises : []);

        // Backfill: the mobile app historically only wrote `customExercises`.
        // Promote any custom entries that aren't already in `exerciseLibrary`
        // so the Exercises tab (which only renders `exerciseLibrary`) shows
        // them. After this write the next snapshot will find no missing
        // entries, so no infinite loop.
        if (remoteCustom.length > 0) {
          const haveLc = new Set(
            remoteLibrary
              .map(e => (e?.exercise || '').trim().toLowerCase())
              .filter(Boolean),
          );
          const missing = remoteCustom.filter(c => {
            const n = String(c?.name || '').trim().toLowerCase();
            return n && !haveLc.has(n);
          });
          if (missing.length > 0) {
            const promoted = missing.map(c => ({
              exercise: c.name,
              primaryMuscles: '',
              secondaryMuscles: '',
              group: '',
              muscleGroup: c.muscleGroup || '',
              thisWeek: 0,
              lastWeek: 0,
              alternative: '',
              top: false,
              nickname: '',
              retired: false,
              videos: [],
              addedAt: new Date().toISOString(),
            }));
            const merged = [...promoted, ...remoteLibrary];
            personalLibraryRef.current = merged;
            applyMergedLibrary();
            saveField(user.uid, 'exerciseLibrary', merged).catch(err => {
              console.warn('exerciseLibrary backfill from customExercises failed:', err);
            });
            // Publish them to everyone too. These are real exercises this
            // account is using, and the one-shot all-accounts merge only ever
            // ran once — without this, an account that gained a custom exercise
            // after that merge would keep it to itself forever. Names already in
            // the shared list diff to nothing, so this is a no-op on repeat.
            const sharedNow = sharedLibraryRef.current || [];
            applySharedExerciseEdit(sharedNow, [...promoted, ...sharedNow]).catch(err => {
              console.warn('[sharedExercises] custom-exercise backfill failed', err);
            });
          }
        }
      },
      err => { console.error('Exercise library live sync error:', err); },
    );
    return () => unsub();
    // applyMergedLibrary is a stable useCallback([]), so listing it can't
    // re-subscribe — it's here to keep the lint rule honest.
  }, [user?.uid, applyMergedLibrary]);

  // User's exercises grouped by their assigned muscle group. This is the
  // source of truth for the Log Workout exercise dropdown — pick a muscle
  // group, see only the exercises you've put in that group.
  const exercisesByMuscleGroup = useMemo(() => {
    const map = {};
    for (const item of exerciseLibrary || []) {
      if (item?.retired) continue;
      if (!item?.exercise) continue;
      const mg = effectiveMuscleGroup(item);
      if (!mg) continue;
      if (!map[mg]) map[mg] = [];
      if (!map[mg].includes(item.exercise)) map[mg].push(item.exercise);
    }
    for (const mg of Object.keys(map)) map[mg].sort((a, b) => a.localeCompare(b));
    return map;
  }, [exerciseLibrary]);
  const [workoutTypes, setWorkoutTypes] = useState(loadWorkoutTypes);
  const [workoutTypeCategories, setWorkoutTypeCategories] = useState(loadWorkoutTypeCategories);
  const [workoutTypePaused, setWorkoutTypePaused] = useState(loadWorkoutTypePaused);
  const isTypePaused = useCallback((t) => isPausedIn(workoutTypePaused, t), [workoutTypePaused]);
  const [typeSkipDates, setTypeSkipDates] = useState(loadSkipDates);
  // ✎ Edit opens the workout-types popup: order them, set each one's category,
  // skip or remove it. `typeDrag` is the name being dragged inside it.
  const [editingTypes, setEditingTypes] = useState(false);
  const [typeDrag, setTypeDrag] = useState(null);
  const [addingType, setAddingType] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [historyGroup, setHistoryGroup] = useState('');
  const [historyStartDate, setHistoryStartDate] = useState('');
  const [historyEndDate, setHistoryEndDate] = useState('');
  const [historyGym, setHistoryGym] = useState('');
  const [historyExercise, setHistoryExercise] = useState('');
  // Per-column search boxes in the History table header (compose with the
  // filter-row dropdowns above via AND).
  const [historyColSearch, setHistoryColSearch] = useState({ date: '', location: '', type: '', group: '', exercise: '', notes: '', weight: '' });
  // How many History rows are currently rendered — see HISTORY_ROW_PAGE.
  const [historyRowLimit, setHistoryRowLimit] = useState(HISTORY_ROW_PAGE);
  // Sits just below the last rendered row; when it scrolls into view there are
  // more rows to show. Rendered only while some are still held back, so once
  // the list is exhausted the observer below has nothing to watch.
  const historySentinelRef = useRef(null);
  const [selectedRows, setSelectedRows] = useState(() => new Set());
  const [bulkWeightInput, setBulkWeightInput] = useState('');
  const [bulkNotesInput, setBulkNotesInput] = useState('');
  const [bulkRenameInput, setBulkRenameInput] = useState('');
  const [chartSlots, setChartSlots] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('sunday-chart-slots') || 'null');
      if (Array.isArray(saved)) {
        // The pickers stopped OFFERING stretches, which says nothing about the
        // ones already saved in a slot — those were restored from here on every
        // load and kept charting. Dropped on the way in.
        return Array.from({ length: NUM_CHART_SLOTS }, (_, i) => {
          const row = saved[i];
          if (!row || inferExerciseType(row.exercise, row.group) === 'Stretching') {
            return { group: '', exercise: '' };
          }
          return row;
        });
      }
    } catch {}
    return Array.from({ length: NUM_CHART_SLOTS }, () => ({ group: '', exercise: '' }));
  });
  const [chartLeftMetric, setChartLeftMetric] = useState('avgReps');
  const [chartRightMetric, setChartRightMetric] = useState('weight');
  // Dr. Galpin's goals: dashed +3%/wk weight and +10%/wk volume lines over
  // every chart. Remembered per browser.
  const [galpinGoals, setGalpinGoals] = useState(() => {
    try { return localStorage.getItem('sunday-chart-galpin-goals') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('sunday-chart-galpin-goals', galpinGoals ? '1' : '0'); } catch { /* private mode */ }
  }, [galpinGoals]);
  const [chartView, setChartView] = useState('custom'); // 'custom' or a group name like 'Push'
  // Charts page exercise search — add any logged exercise's chart by name.
  const [chartSearchInput, setChartSearchInput] = useState('');
  const [searchedChartExercises, setSearchedChartExercises] = useState([]);
  // When a data point on a per-exercise chart is clicked, holds { date, exercise }
  // so the inline editor popup can edit that historical session.
  const [chartEdit, setChartEdit] = useState(null);
  // In a group view ("All Legs"), 'each' charts every exercise separately,
  // 'combined' charts one series summing reps + weight across the group.
  const [chartGroupMode, setChartGroupModeState] = useState(() => {
    try {
      const v = localStorage.getItem('sunday-chart-group-mode');
      if (v === 'each' || v === 'combined') return v;
    } catch {}
    return 'each';
  });
  function setChartGroupMode(next) {
    setChartGroupModeState(next);
    try { localStorage.setItem('sunday-chart-group-mode', next); } catch {}
  }

  function setSlot(idx, patch) {
    setChartSlots(prev => {
      const next = prev.map((s, i) => i === idx ? { ...s, ...patch } : s);
      try { localStorage.setItem('sunday-chart-slots', JSON.stringify(next)); } catch {}
      return next;
    });
  }
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importPreview, setImportPreview] = useState(null);
  const [importError, setImportError] = useState('');
  const [userColMap, setUserColMap] = useState(null);
  const [importMode, setImportMode] = useState('merge');
  const [logImageProcessing, setLogImageProcessing] = useState(false);
  const [logImageError, setLogImageError] = useState('');
  const [logImageInfo, setLogImageInfo] = useState('');
  const [phoneLoading, setPhoneLoading] = useState(false);
  // Set while the table holds a session loaded from the phone:
  //   workoutId   the saved workout it came from (null = unfinished on the phone)
  //   lastEditAt  the phone's edit stamp, to tell it once this is saved here
  const phoneSessionRef = useRef(null);
  const logImageFileRef = useRef(null);

  const [colWidths, setColWidths] = useState(loadColWidths);
  useEffect(() => {
    try { localStorage.setItem(COL_WIDTHS_KEY, JSON.stringify(colWidths)); } catch {}
  }, [colWidths]);
  const colResizeRef = useRef(null);

  // Drag-to-resize is shared by the Log and History tables — the drag captures
  // which def list / width setter it belongs to so both can use one ref.
  function startColResize(colId, e, defs, widths, setWidths) {
    e.preventDefault();
    e.stopPropagation();
    const def = defs.find(c => c.id === colId);
    colResizeRef.current = {
      colId,
      startX: e.clientX,
      startWidth: widths[colId],
      minWidth: def?.min || 30,
      setWidths,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.classList.add(styles.colResizing);
  }
  function onColResizeMove(e) {
    const s = colResizeRef.current;
    if (!s) return;
    const next = Math.max(s.minWidth, s.startWidth + (e.clientX - s.startX));
    s.setWidths(prev => prev[s.colId] === next ? prev : ({ ...prev, [s.colId]: next }));
  }
  function onColResizeEnd(e) {
    if (!colResizeRef.current) return;
    colResizeRef.current = null;
    e.currentTarget.classList.remove(styles.colResizing);
  }
  function renderResizer(colId, defs, widths, setWidths) {
    return (
      <span
        className={styles.colResizer}
        onPointerDown={ev => startColResize(colId, ev, defs, widths, setWidths)}
        onPointerMove={onColResizeMove}
        onPointerUp={onColResizeEnd}
        onPointerCancel={onColResizeEnd}
      />
    );
  }
  function renderColResizer(colId) {
    return renderResizer(colId, LOG_COLUMN_DEFS, colWidths, setColWidths);
  }
  const logTableWidth = LOG_COLUMN_DEFS.reduce((s, c) => s + (colWidths[c.id] || 0), 0);

  // ---- History table columns: resizable + hideable -----------------------
  const [historyColWidths, setHistoryColWidths] = useState(loadHistoryColWidths);
  useEffect(() => {
    try { localStorage.setItem(HISTORY_COL_WIDTHS_KEY, JSON.stringify(historyColWidths)); } catch {}
  }, [historyColWidths]);
  const [historyHiddenCols, setHistoryHiddenCols] = useState(loadHistoryHiddenCols);
  useEffect(() => {
    try { localStorage.setItem(HISTORY_HIDDEN_COLS_KEY, JSON.stringify(historyHiddenCols)); } catch {}
  }, [historyHiddenCols]);
  const [historyColMenuOpen, setHistoryColMenuOpen] = useState(false);
  const historyColMenuRef = useRef(null);

  useEffect(() => {
    if (!historyColMenuOpen) return undefined;
    function onDocMouseDown(ev) {
      if (historyColMenuRef.current?.contains(ev.target)) return;
      setHistoryColMenuOpen(false);
    }
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [historyColMenuOpen]);

  const hiddenHistoryColSet = useMemo(() => new Set(historyHiddenCols), [historyHiddenCols]);
  const historyColVisible = id => !hiddenHistoryColSet.has(id);
  const visibleHistoryCols = HISTORY_COLUMN_DEFS.filter(c => historyColVisible(c.id));
  const historyTableWidth = visibleHistoryCols.reduce((s, c) => s + (historyColWidths[c.id] || 0), 0);
  function toggleHistoryCol(id) {
    setHistoryHiddenCols(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  }
  function renderHistoryColResizer(colId) {
    return renderResizer(colId, HISTORY_COLUMN_DEFS, historyColWidths, setHistoryColWidths);
  }
  // The divider between the workout-level meta columns and the exercise
  // columns rides on whichever meta column is still visible last.
  const lastVisibleMetaCol = ['date', 'location', 'type'].filter(id => historyColVisible(id)).slice(-1)[0];
  function metaCellBorder(id) {
    return id === lastVisibleMetaCol ? { borderRight: '1px solid var(--color-border)' } : undefined;
  }
  // A hidden column still has to skip its <th>/<td>, so every history cell is
  // wrapped in this rather than relying on CSS display:none (which would leave
  // the colgroup and the cells out of step).
  function historyTh(id, content, extraProps = {}) {
    if (!historyColVisible(id)) return null;
    const def = HISTORY_COLUMN_DEFS.find(c => c.id === id);
    const { className, ...rest } = extraProps;
    return (
      <th key={id} className={className || styles[def.cls]} {...rest}>
        {content}
        {renderHistoryColResizer(id)}
      </th>
    );
  }

  // Fill the table with the workout on the phone: the unfinished one if there
  // is one, else the newest already saved for this date.
  async function handleLoadFromPhone() {
    if (!user?.uid || phoneLoading) return;
    setLogImageError('');
    setLogImageInfo('');
    setPhoneLoading(true);
    try {
      const draft = await loadPhoneWorkoutDraft(user.uid);
      const found = pickPhoneWorkout({ draft, workouts, date: selectedDate, isStretch: isStretchLog });
      if (found.kind === 'none') {
        setLogImageError(`No workout from your phone for ${formatDate(selectedDate)}.`);
        return;
      }
      if (found.kind === 'otherDate') {
        setLogImageError(`The workout on your phone is for ${formatDate(found.date)}. Change the date above to load it.`);
        return;
      }
      if (entries.some(e => e.exercise)
        && !window.confirm('Replace the exercises in the table with the workout from your phone?')) return;
      const { session } = found;
      const rows = rowsFromPhone(session.entries);
      phoneSessionRef.current = found.kind === 'draft'
        ? { workoutId: null, lastEditAt: session.lastEditAt }
        : { workoutId: session.id };
      if (session.gym) setGym(session.gym);
      setWorkoutType(session.workoutType || '');
      setSauna(!!session.sauna);
      setDeloadChoice(!!session.deload);
      preDeloadEntriesRef.current = null;
      setEntries(padToMin(rows));
      const count = `${rows.length} exercise${rows.length === 1 ? '' : 's'}`;
      setLogImageInfo(found.kind === 'draft'
        ? `Loaded ${count} from your phone — review then click Save Workout.`
        : `Loaded ${count} already saved for ${formatDate(selectedDate)}. Saving updates that workout.`);
    } catch (err) {
      console.error('[phoneWorkout] load failed', err);
      setLogImageError(`Couldn't load the workout from your phone: ${err?.message || err}`);
    } finally {
      setPhoneLoading(false);
    }
  }

  async function handleLogImage(blob) {
    if (!blob) return;
    setLogImageError('');
    setLogImageInfo('');
    setLogImageProcessing(true);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
      const res = await fetch('/api/parse-workout-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Server error ${res.status}`);
      }
      const data = await res.json();
      const incoming = (data.entries || []).filter(e => e.exercise || e.group);
      if (incoming.length === 0) {
        throw new Error("Couldn't read any exercises from that image — try a clearer screenshot.");
      }
      // Fill empty rows from the top first; if the table is full or there
      // are leftover incoming rows, append them to the end.
      setEntries(prev => {
        const next = [...prev];
        let pos = 0;
        for (const e of incoming) {
          while (pos < next.length && (next[pos].exercise || next[pos].group)) pos++;
          if (pos < next.length) {
            next[pos] = e;
            pos++;
          } else {
            next.push(e);
          }
        }
        return padToMin(next);
      });
      setLogImageInfo(`Imported ${incoming.length} exercise${incoming.length === 1 ? '' : 's'} — review then click Save Workout.`);
    } catch (err) {
      setLogImageError(err.message || 'Failed to read image');
    } finally {
      setLogImageProcessing(false);
    }
  }

  function handleParseImport() {
    setImportError('');
    try {
      const result = parseWorkoutCsv(importText, userColMap, gyms[0]);
      if (result.workouts.length === 0) {
        setImportError('No valid rows found. Make sure Date and Exercises are mapped to columns with data.');
        // Even on no rows, keep headers visible so user can fix mapping.
        if (!userColMap) {
          const { headers } = getCsvHeadersAndSample(importText);
          if (headers.length > 0) {
            setUserColMap(deriveColMapOverride(result.colMap, headers.length));
          }
        }
        setImportPreview(result.headers && result.headers.length > 0 ? result : null);
        return;
      }
      setImportPreview(result);
      if (!userColMap) {
        setUserColMap(deriveColMapOverride(result.colMap, result.headers.length));
      }
    } catch (err) {
      setImportError(err.message || 'Parse failed');
      // Try to extract headers anyway so the mapping panel can render.
      const { headers, sampleRow } = getCsvHeadersAndSample(importText);
      if (headers.length > 0) {
        setImportPreview({ workouts: [], skippedRows: [], cleanings: [], headers, colMap: {}, sampleRow });
        if (!userColMap) {
          const blank = {};
          for (let i = 0; i < headers.length; i++) blank[i] = 'ignore';
          setUserColMap(blank);
        }
      }
    }
  }

  function changeColumnMapping(idx, target) {
    const next = { ...(userColMap || {}) };
    // If target is a non-ignore value, clear any other column already mapped
    // to it (each target except 'ignore' should have at most one source).
    if (target !== 'ignore') {
      for (const [k, v] of Object.entries(next)) {
        if (v === target && Number(k) !== idx) next[k] = 'ignore';
      }
    }
    next[idx] = target;
    setUserColMap(next);
    setImportError('');
    try {
      const result = parseWorkoutCsv(importText, next, gyms[0]);
      if (result.workouts.length === 0) {
        setImportError('No valid rows with current mapping. Check that Date and Exercises point to columns with data.');
      }
      setImportPreview(result);
    } catch (err) {
      setImportError(err.message || 'Parse failed');
      const { headers, sampleRow } = getCsvHeadersAndSample(importText);
      setImportPreview({ workouts: [], skippedRows: [], cleanings: [], headers, colMap: {}, sampleRow });
    }
  }

  function handleConfirmImport() {
    if (!importPreview || importPreview.workouts.length === 0) return;
    let next;
    if (importMode === 'replace') {
      const existingDays = workouts.length;
      if (existingDays > 0 && !window.confirm(
        `This will REPLACE all ${existingDays} existing workout day${existingDays === 1 ? '' : 's'} with ${importPreview.workouts.length} day${importPreview.workouts.length === 1 ? '' : 's'} from the CSV. This can't be undone. Continue?`
      )) return;
      next = ensureWorkoutIds([...importPreview.workouts]).sort((a, b) => b.date.localeCompare(a.date));
    } else {
      const importedDates = new Set(importPreview.workouts.map(w => w.date));
      next = ensureWorkoutIds([
        ...importPreview.workouts,
        ...workouts.filter(w => !importedDates.has(w.date)),
      ]).sort((a, b) => b.date.localeCompare(a.date));
    }
    setWorkouts(next);
    saveWorkouts(next, user?.uid);
    clearSelectedRows();
    setShowImport(false);
    setImportText('');
    setImportPreview(null);
    setImportError('');
    setUserColMap(null);
    setImportMode('merge');
    const verb = importMode === 'replace' ? 'Replaced workout history with' : 'Imported';
    alert(`${verb} ${importPreview.workouts.length} workout day${importPreview.workouts.length === 1 ? '' : 's'}.`);
  }

  /**
   * Force-push the current localStorage workouts to Firestore. Useful if
   * the user imported / saved while signed-out, or the auto-write silently
   * skipped (so the mobile app's `users/{uid}.workoutLog` is empty even
   * though localStorage has all the data).
   */
  async function handlePushToCloud() {
    if (!user?.uid) {
      alert('You must be signed in to push workouts to the cloud.');
      return;
    }
    try {
      await saveField(user.uid, 'workoutLog', workouts);
      alert(`Pushed ${workouts.length} workout day${workouts.length === 1 ? '' : 's'} to Firestore. The mobile app should see them after a sync.`);
    } catch (err) {
      console.error('Push to cloud error:', err);
      alert(`Push failed: ${err.message || err}`);
    }
  }

  function handleDownloadCleaned() {
    if (!importPreview) return;
    const csv = buildCleanedCsv(importPreview.workouts);
    const blob = new Blob([csv], { type: 'text/tab-separated-values' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workouts-cleaned-${new Date().toISOString().slice(0, 10)}.tsv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // Load today's workout if it exists. Stretch sessions are skipped: the player
  // logs them complete, so they belong in History rather than reopening as rows
  // to edit — and treating one as "the workout for this date" would make Save
  // reuse its id and overwrite the poses.
  useEffect(() => {
    phoneSessionRef.current = null;
    const existing = workouts.find(w => w.date === selectedDate && !isStretchLog(w));
    if (existing) {
      setGym(existing.gym || null);
      setWorkoutType(existing.workoutType || '');
      setSauna(!!existing.sauna);
      // A saved session reopens as what it was saved as.
      setDeloadChoice(!!existing.deload);
      preDeloadEntriesRef.current = null;
      setEntries(padToMin(existing.entries.length > 0 ? existing.entries : []));
    } else {
      setEntries(blankEntries());
      setWorkoutType('');
      setSauna(false);
      setDeloadChoice(null);
      preDeloadEntriesRef.current = null;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  // Listen for clipboard image paste while on the Log tab so the user can
  // hit Cmd/Ctrl-V right after taking a screenshot without first clicking
  // into the dropzone.
  //
  // pastedImageFile ignores a spreadsheet paste: Excel/Sheets attach a picture
  // of the copied cells next to the text, so a plain item scan would send a
  // column of reps pasted into a set cell off to the screenshot parser.
  useEffect(() => {
    if (viewMode !== 'log') return;
    function onPaste(e) {
      const blob = pastedImageFile(e);
      if (!blob) return;
      e.preventDefault();
      handleLogImage(blob);
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  function updateEntry(idx, field, value) {
    setEntries(prev => prev.map((e, i) => i === idx
      ? { ...e, [field]: value, editedFields: { ...e.editedFields, [field]: true } }
      : e));
  }

  // Find the most recent prior log of the given exercise at the given gym
  // location. Returns null if none.
  function lastLogForExerciseAt(exerciseName, gymName) {
    if (!exerciseName) return null;
    const key = exerciseName.trim().toLowerCase();
    const history = exerciseHistoryByName[key] || [];
    // Latest NORMAL session (deload numbers never become the starting point),
    // falling back to a deload one when that's all there is.
    let best = null;
    let bestDeload = null;
    for (const h of history) {
      if (h.gym !== gymName) continue;
      if (h.deload) {
        if (!bestDeload || (h.date || '').localeCompare(bestDeload.date || '') > 0) bestDeload = h;
      } else if (!best || (h.date || '').localeCompare(best.date || '') > 0) best = h;
    }
    return best || bestDeload;
  }

  // Refill an entry's value-fields (weight/sets/time/perArm/notes) from the
  // last log of its exercise at the given location. If there's no history at
  // that location, clears the value-fields. Auto-filled fields are stripped
  // from editedFields so they don't show the manual-edit highlight.
  function applyLastFromLocation(entry, gymName) {
    const next = { ...entry };
    const found = entry.exercise ? lastLogForExerciseAt(entry.exercise, gymName) : null;
    // Deload week: lighter weight, fewer sets (utils/deload).
    const last = found && deloadActive ? applyDeloadToEntry(found, deloadSettings) : found;
    if (last) {
      next.notes = last.notes != null ? String(last.notes) : '';
      next.weight = last.weight != null ? String(last.weight) : '';
      next.time = last.time ? String(last.time) : '2:00';
      next.perArm = !!last.perArm;
      next.sets = Array.isArray(last.sets)
        ? last.sets.slice(0, 4).map(s => (s == null ? '' : String(s)))
        : ['', '', '', ''];
      while (next.sets.length < 4) next.sets.push('');
    } else {
      next.notes = '';
      next.weight = '';
      next.time = '2:00';
      next.perArm = false;
      next.sets = ['', '', '', ''];
    }
    const ef = { ...next.editedFields };
    delete ef.notes; delete ef.weight; delete ef.time; delete ef.perArm;
    delete ef.set0; delete ef.set1; delete ef.set2; delete ef.set3;
    next.editedFields = ef;
    return next;
  }

  // Pick exercise + carry forward weight/sets/notes/etc. from the *most recent*
  // logged workout for that exercise at the currently selected location.
  // Auto-filled fields are NOT marked as edited so the highlight stays
  // reserved for values the user typed by hand.
  function pickExercise(idx, exerciseName) {
    setEntries(prev => prev.map((e, i) => {
      if (i !== idx) return e;
      const withExercise = { ...e, exercise: exerciseName, editedFields: { ...e.editedFields, exercise: true } };
      return applyLastFromLocation(withExercise, gym);
    }));
  }

  // Creates a new exercise in the library, tagged to `muscleGroup` so it
  // shows up in that group's dropdown on the very next render. `exerciseType`
  // (Strength Training / Stretching) is stored too when the caller knows it,
  // so a stretch added from the Stretching branch of the picker stays there.
  // `details` is the add form's full row (muscles, videos, alternative…); the
  // name, group and type arguments still win, as the caller's context.
  function addExerciseToLibrary(name, muscleGroup, exerciseType, details = null) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    const dup = (exerciseLibrary || []).find(
      e => e?.exercise && e.exercise.trim().toLowerCase() === lower
    );
    if (dup) {
      // A retired or hidden row is invisible in the picker, so refusing the add
      // left no way to get the exercise back — it just looked like adding was
      // broken. Bring it back instead of blocking.
      const isHidden = (hiddenExercises || []).some(n => String(n).toLowerCase() === lower);
      if (dup.retired || isHidden) {
        if (dup.retired) {
          const revived = (exerciseLibrary || []).map(e =>
            e === dup ? { ...e, retired: false, muscleGroup: e.muscleGroup || muscleGroup || '' } : e);
          commitLibrary(revived);
        }
        if (isHidden) {
          const nextHidden = (hiddenExercises || []).filter(n => String(n).toLowerCase() !== lower);
          setHiddenExercises(nextHidden);
          if (user?.uid) saveField(user.uid, 'hiddenExercises', nextHidden).catch(() => {});
        }
        return true;
      }
      alert(`"${dup.exercise}" already exists in your exercises.`);
      return false;
    }
    const type = normalizeExerciseType(exerciseType || details?.exerciseType);
    const newEx = {
      ...(details || {}),
      exercise: trimmed,
      primaryMuscles: details?.primaryMuscles || '',
      secondaryMuscles: details?.secondaryMuscles || '',
      group: '',
      muscleGroup: muscleGroup || details?.muscleGroup || '',
      exerciseType: type,
      thisWeek: 0,
      lastWeek: 0,
      alternative: details?.alternative || '',
      top: !!details?.top,
      nickname: details?.nickname || '',
      retired: false,
      videos: Array.isArray(details?.videos) ? details.videos : [],
      addedAt: new Date().toISOString(),
    };
    const next = [newEx, ...(exerciseLibrary || [])];
    commitLibrary(next);
    // Also mirror to customExercises so the mobile picker (which reads that
    // field rather than exerciseLibrary) shows the new exercise immediately.
    if (muscleGroup && user?.uid) {
      const customNext = [...(customExercises || [])];
      const dupCustom = customNext.some(
        e => e?.name && e.name.trim().toLowerCase() === lower
      );
      if (!dupCustom) {
        customNext.push({ name: trimmed, muscleGroup, ...(type ? { exerciseType: type } : {}) });
        setCustomExercises(customNext);
        saveField(user.uid, 'customExercises', customNext).catch(() => {});
      }
    }
    return true;
  }

  // Switching the location refills every row that has an exercise selected
  // with the last values from that location.
  function handleGymChange(newGym) {
    setGym(newGym);
    setEntries(prev => prev.map(e => (e.exercise ? applyLastFromLocation(e, newGym) : e)));
  }

  // ---- Locations CRUD ----------------------------------------------------
  function commitGyms(next) {
    setGymsState(next);
    saveGyms(next, user?.uid);
  }

  function renameGym(oldName, newName) {
    if (!newName || newName === oldName) return;
    if (gyms.includes(newName)) {
      alert(`A location named "${newName}" already exists.`);
      return;
    }
    commitGyms(gyms.map(g => (g === oldName ? newName : g)));
    // Bulk-rename existing workouts so location-aware history lookups keep
    // matching after the rename.
    const touchesWorkouts = workouts.some(w => w.gym === oldName);
    if (touchesWorkouts) {
      const nextWorkouts = workouts.map(w => (w.gym === oldName ? { ...w, gym: newName } : w));
      setWorkouts(nextWorkouts);
      saveWorkouts(nextWorkouts, user?.uid);
    }
    if (gym === oldName) setGym(newName);
  }

  function deleteGym(name) {
    if (gyms.length <= 1) {
      alert('Keep at least one location.');
      return;
    }
    if (!window.confirm(`Delete "${name}"? Existing workouts logged here keep the label but it won't appear in the dropdown.`)) {
      return;
    }
    const nextGyms = gyms.filter(g => g !== name);
    commitGyms(nextGyms);
    if (gym === name) setGym(nextGyms[0]);
  }

  function addGym() {
    const base = 'New location';
    let candidate = base;
    let n = 1;
    while (gyms.includes(candidate)) { n += 1; candidate = `${base} ${n}`; }
    commitGyms([...gyms, candidate]);
  }

  function updateSet(entryIdx, setIdx, value) {
    setEntries(prev => prev.map((e, i) => {
      if (i !== entryIdx) return e;
      const sets = [...e.sets];
      sets[setIdx] = value;
      return { ...e, sets, editedFields: { ...e.editedFields, [`set${setIdx}`]: true } };
    }));
  }

  // Per-set pain (utils/setPain.js), from the ! button's popover. `target` is
  // { entryIdx } on the log table or { wkey, originalIdx } on History.
  const [painPopover, setPainPopover] = useState(null);
  // Cardio exercise ↔ Oura workout, on the exercise popup's Heart rate tab.
  const ouraLinks = useOuraLinks(user);
  const ouraLinkButton = (date, entry) => (ouraLinks.enabled && isCardio(entry) ? (
    <OuraLinkButton
      exercise={entry.exercise}
      linked={!!ouraLinks.linkFor(date, entry.exercise)}
      onClick={() => openExerciseHeartRate(date, entry.exercise)}
    />
  ) : null);
  function setSetPain(target, setIdx, pain) {
    if (target.wkey == null) {
      setEntries(prev => prev.map((e, i) => (i === target.entryIdx ? withSetPain(e, setIdx, pain) : e)));
      return;
    }
    const next = workouts.map(w => {
      if (workoutKey(w) !== target.wkey) return w;
      const entries = w.entries.map((e, i) => (i === target.originalIdx ? enrichEntry(withSetPain(e, setIdx, pain)) : e));
      return { ...w, entries };
    });
    commitWorkouts(next);
  }
  // Warm-up / to-failure marks and compound / isolation tags, set from the
  // Huberman tab (utils/setKind.js, utils/exerciseMechanic.js).
  function setWorkoutSetKind(wkey, entryIdx, setIdx, kind) {
    const target = workouts.find(w => workoutKey(w) === wkey);
    const name = target?.entries?.[entryIdx]?.exercise;
    if (!name) return;
    commitWorkouts(workouts.map(w => (w !== target ? w : {
      ...w, entries: w.entries.map((e, i) => (i === entryIdx ? withSetKind(e, setIdx, kind) : e)),
    })));
    // The Log tab may hold this same session open; without the mark there too,
    // saving it again would drop it.
    if (target.date === selectedDate) {
      setEntries(prev => {
        const at = prev.findIndex(e => e.exercise === name);
        return prev.map((e, i) => (i === at ? withSetKind(e, setIdx, kind) : e));
      });
    }
  }
  function setExerciseMechanic(name, muscleGroup, mechanic) {
    const lower = name.trim().toLowerCase();
    const matches = e => String(e?.exercise || '').trim().toLowerCase() === lower;
    const lib = exerciseLibrary || [];
    commitLibrary(lib.some(matches)
      ? lib.map(e => (matches(e) ? { ...e, mechanic } : e))
      : [{ exercise: name.trim(), muscleGroup, mechanic, videos: [], addedAt: new Date().toISOString() }, ...lib]);
  }
  function setCellClass(done, pain, started = false) {
    const base = done ? styles.logSetCellDone : started ? styles.logSetCellStarted : styles.logSetCell;
    return pain ? `${base} ${styles.logSetCellPain}` : base;
  }
  function painButton(target, setIdx, pain, exercise) {
    const open = painPopover && painPopover.setIdx === setIdx
      && painPopover.target.entryIdx === target.entryIdx
      && painPopover.target.wkey === target.wkey
      && painPopover.target.originalIdx === target.originalIdx;
    return (
      <button
        type="button"
        className={`${styles.setPainBtn} ${pain ? styles.setPainBtnOn : ''}`}
        onClick={ev => {
          ev.stopPropagation();
          setPainPopover(open ? null : { anchorEl: ev.currentTarget, target, setIdx, exercise });
        }}
        aria-label={`Pain on set ${setIdx + 1}`}
        title={pain ? `Pain${pain.note ? `: ${pain.note}` : ''} — click to edit` : 'Felt pain on this set?'}
      >!</button>
    );
  }

  // Click a set cell (or its checkmark) to step it blank → yellow → green →
  // blank (utils/setTapCycle): yellow = on this set now, green = done, so you
  // can glance at the row and see what's left mid workout. Green persists with
  // the workout as `setDone`; yellow (`setStarted`) is stripped on save.
  function toggleSetDone(entryIdx, setIdx) {
    setEntries(prev => prev.map((e, i) => {
      if (i !== entryIdx) return e;
      const next = cycleEntrySet(e, setIdx);
      // Greening the LAST set of a row is the moment the lift is finished, so
      // it's the moment to check for a record. `workouts` is history only — the
      // session being logged isn't in it yet — so there's nothing to exclude.
      if (next.setDone[setIdx]) maybeCelebratePr(next);
      return next;
    }));
  }

  // A PR fires once per exercise per session, and again only if you go HIGHER
  // — otherwise un-ticking and re-ticking the same set would set off fireworks
  // every time. Cleared when a new session starts.
  const celebratedPrRef = useRef({});
  const [prRecord, setPrRecord] = useState(null);
  function maybeCelebratePr(entry) {
    if (deloadActive) return; // a deload set is light on purpose — never a PR
    const { isPr, e1rmLb, gainLb } = detectPersonalRecord(entry, priorHistory(workouts, selectedDate));
    if (!isPr) return;
    const key = String(entry.exercise || '').trim().toLowerCase();
    if (celebratedPrRef.current[key] >= e1rmLb) return;
    celebratedPrRef.current[key] = e1rmLb;
    setPrRecord({
      exercise: String(entry.exercise || '').trim(),
      // Shown in the unit the user reads everywhere else; the maths is lb.
      e1rmLb: weightUnit === 'kg' ? e1rmLb / 2.2046226218 : e1rmLb,
      gainLb: weightUnit === 'kg' ? gainLb / 2.2046226218 : gainLb,
      unit: weightUnit,
    });
  }

  function updateSetWeight(entryIdx, setIdx, value) {
    setEntries(prev => prev.map((e, i) => {
      if (i !== entryIdx) return e;
      const setWeights = Array.isArray(e.setWeights) ? [...e.setWeights] : ['', '', '', ''];
      while (setWeights.length < 4) setWeights.push('');
      setWeights[setIdx] = value;
      return { ...e, setWeights, editedFields: { ...e.editedFields, [`setWeight${setIdx}`]: true } };
    }));
  }

  function setEntryUseBodyWeight(entryIdx, on) {
    if (on && !(sessionBodyweightLb > 0)) {
      alert('Log a body weight first (Nutrition → Weight) — there is no weigh-in to use yet.');
      return;
    }
    setEntries(prev => prev.map((e, i) => {
      if (i !== entryIdx) return e;
      const editedFields = { ...e.editedFields, weight: true };
      if (on) {
        const next = { ...e, useBodyWeight: true, useSetWeights: false, weight: formatBodyweightLb(sessionBodyweightLb), editedFields };
        delete next.setWeights;
        return next;
      }
      const next = { ...e, editedFields };
      delete next.useBodyWeight;
      delete next.bodyweightBackfill;
      return next;
    }));
  }

  function setEntryUseSetWeights(entryIdx, on) {
    setEntries(prev => prev.map((e, i) => {
      if (i !== entryIdx) return e;
      if (on) {
        const seed = e.weight || '';
        const setWeights = [seed, seed, seed, seed];
        return { ...e, useSetWeights: true, setWeights, editedFields: { ...e.editedFields, weight: true } };
      } else {
        const next = { ...e, useSetWeights: false };
        delete next.setWeights;
        return next;
      }
    }));
  }

  function addEntry() {
    setEntries(prev => {
      const next = [...prev, emptyEntry()];
      // Open the muscle-group picker on the row we just added so the user
      // doesn't have to click again to start filling it.
      setPickerIdx(next.length - 1);
      return next;
    });
  }

  function removeEntry(idx) {
    setEntries(prev => prev.filter((_, i) => i !== idx));
  }

  // The 🧖 Sauna pill IS the sauna log — no separate button. Turning it on
  // records a sauna for the selected day; turning it off removes it. Feeds the
  // Week Plan's weekly sauna goal. When mid-logging a real workout (exercises
  // entered) we only flip the flag and let Save write it onto that workout, so
  // we never strand a separate sauna-only day.
  function toggleSauna() {
    const next = !sauna;
    setSauna(next);
    userPickedDateRef.current = false;
    if (entries.some(e => e.group && e.exercise)) return; // Save persists it.
    const existingForDate = workouts.find(w => w.date === selectedDate && !isStretchLog(w));
    if (next) {
      // Flag the existing workout that day (keep its exercises), else create a
      // sauna-only day.
      const workout = existingForDate
        ? { ...existingForDate, sauna: true, savedAt: new Date().toISOString() }
        : { id: newWorkoutId(), date: selectedDate, gym, workoutType, entries: [], sauna: true, savedAt: new Date().toISOString() };
      const nextList = [workout, ...workouts.filter(w => w.date !== selectedDate || isStretchLog(w))].sort((a, b) => b.date.localeCompare(a.date));
      setWorkouts(nextList);
      saveWorkouts(nextList, user?.uid);
    } else if (existingForDate?.sauna) {
      // Un-log: drop a sauna-only day, or clear the flag on a day that also has
      // exercises.
      const withoutDate = workouts.filter(w => w.date !== selectedDate || isStretchLog(w));
      let nextList;
      if ((existingForDate.entries || []).length > 0) {
        const { sauna: _s, ...rest } = existingForDate;
        nextList = [{ ...rest, savedAt: new Date().toISOString() }, ...withoutDate];
      } else {
        nextList = withoutDate;
      }
      nextList = nextList.sort((a, b) => b.date.localeCompare(a.date));
      setWorkouts(nextList);
      saveWorkouts(nextList, user?.uid);
    }
  }

  function saveWorkout() {
    const validEntries = entries.filter(e => e.group && e.exercise);
    // Nothing to log unless there's at least one exercise OR the sauna toggle
    // is on — a sauna-only day is a valid log.
    if (validEntries.length === 0 && !sauna) return;

    // Only log exercises the user actually marked complete (green cells).
    // Un-completed rows are treated as "planned but skipped today" — they
    // stay out of history but are remembered in suggestedEntries so this
    // type keeps suggesting them next time (until the user removes the row).
    // Fallback: if NOTHING is green this session, log everything as before —
    // the green feature isn't in use, so don't silently drop the workout.
    // In a session from the phone a yellow (started) set counts too, as it does
    // when the phone saves: a set you began is a set you did.
    const phoneSession = phoneSessionRef.current;
    const hasGreen = e => (Array.isArray(e.setDone) && e.setDone.some(Boolean))
      || (!!phoneSession && Array.isArray(e.setStarted) && e.setStarted.some(Boolean));
    const anyGreen = validEntries.some(hasGreen);
    const loggedEntries = anyGreen ? validEntries.filter(hasGreen) : validEntries;

    // Yellow (started) is live-logging state only — never saved.
    const enriched = applyBodyweightToEntries(loggedEntries, sessionBodyweightLb)
      .map(e => {
        const { setStarted: _st, ...rest } = e;
        return enrichEntry(rest);
      });

    // Preserve the existing workout id for this date so the per-day
    // Firestore writer updates that doc in place rather than treating it
    // as a brand-new workout + orphaning the old one.
    const existingForDate = workouts.find(w => w.date === selectedDate && !isStretchLog(w));
    const workout = {
      // A session from the phone is its own workout, not an edit of whatever
      // else was logged that day.
      id: (phoneSession ? phoneSession.workoutId : existingForDate?.id) || newWorkoutId(),
      date: selectedDate,
      gym,
      workoutType,
      entries: enriched,
      savedAt: new Date().toISOString(),
      ...(sauna ? { sauna: true } : {}),
      // Kept out of 1RM progress + PRs (utils/deload), and ticks its type off
      // the deload round. A reopened session starts from its saved flag, so an
      // edit keeps it unless the deload button is turned off.
      ...(deloadActive ? { deload: true } : {}),
    };
    // When un-completed exercises were dropped from the log, stash the full
    // ordered template (logged + skipped) so fillFromLast/lastByType keep
    // suggesting the skipped ones. Strip UI-only + green flags.
    if (anyGreen && loggedEntries.length < validEntries.length) {
      workout.suggestedEntries = validEntries.map(e => {
        const { editedFields: _ef, setDone: _sd, setStarted: _st, setPain: _sp, setKind: _sk, ...rest } = e;
        return rest;
      });
    }
    const next = phoneSession
      ? withPhoneSessionSaved(workouts, workout)
      : [workout, ...workouts.filter(w => w.date !== selectedDate || isStretchLog(w))].sort((a, b) => b.date.localeCompare(a.date));
    setWorkouts(next);
    saveWorkouts(next, user?.uid);
    if (phoneSession) {
      // Saving again edits this same workout.
      phoneSessionRef.current = { workoutId: workout.id };
      if (user?.uid && phoneSession.lastEditAt) {
        markPhoneDraftSavedOnWeb(user.uid, { date: selectedDate, lastEditAt: phoneSession.lastEditAt })
          .catch(err => console.warn('[phoneWorkout] could not tell the phone it was saved', err));
      }
    }
    // Clear the in-progress draft so mobile stops showing the unsaved version.
    if (user?.uid) clearWorkoutDraft(user.uid).catch(() => {});
    // After a save, allow auto-refresh to pull the date back to today on the
    // next visibility change — the user is unlikely to want to keep logging
    // against a past date once they've committed one.
    userPickedDateRef.current = false;
    alert(validEntries.length === 0 ? 'Sauna day logged! 🧖' : 'Workout saved!');
  }

  // Auto-save the in-progress draft to Firestore so other devices (mobile)
  // can see what's being typed live. Debounced so we don't fire on every
  // keystroke. Only meaningful if at least one entry has a group+exercise.
  const draftDebounceRef = useRef(null);
  useEffect(() => {
    if (!user?.uid) return;
    clearTimeout(draftDebounceRef.current);
    draftDebounceRef.current = setTimeout(() => {
      const meaningful = entries
        .filter(e => e.group && e.exercise)
        .map(e => {
          const rest = { ...e };
          delete rest.editedFields;
          return rest;
        });
      if (meaningful.length === 0) return;
      saveWorkoutDraft(user.uid, {
        date: selectedDate,
        gym,
        workoutType,
        sauna: !!sauna,
        entries: meaningful,
      }).catch(() => {});
    }, 800);
    return () => clearTimeout(draftDebounceRef.current);
  }, [user?.uid, selectedDate, gym, workoutType, sauna, entries]);

  // Inline edits on the History tab. Each handler mutates the workouts
  // array, re-enriches the touched entry, and persists to localStorage +
  // Firestore. Deleting the last entry of a workout removes the whole
  // workout day.
  function commitWorkouts(next) {
    setWorkouts(next);
    saveWorkouts(next, user?.uid);
  }

  // One-time history fix: the weight of 1 that stood in for "body weight"
  // becomes the weigh-in for the week it was logged (bodyweightLoad.js).
  // Runs once per account — the stamp lives on the user doc, shared with the
  // mobile app, so whichever app gets there first does it. Waits for the cloud
  // copy of the workouts, and for at least one weigh-in to fill from; with
  // none it leaves the stamp unset and tries again next time.
  const backfillStartedRef = useRef(false);
  useEffect(() => {
    const uid = user?.uid;
    if (!uid || !workoutsFromCloud || backfillStartedRef.current) return;
    if (!weightLog.some(e => Number(e?.weight) > 0)) return;
    backfillStartedRef.current = true;
    (async () => {
      const done = await loadField(uid, BODYWEIGHT_BACKFILL_FIELD);
      if (done) return;
      const { changed, entries: count } = backfillBodyweightOnes(workouts, weightLog);
      if (changed.length > 0) {
        const byId = new Map(changed.map(w => [w.id || w.date, w]));
        const next = workouts.map(w => byId.get(w.id || w.date) || w);
        setWorkouts(next);
        cacheWorkoutsLocally(next);
        await saveField(uid, 'workoutLog', next);
      }
      await saveField(uid, BODYWEIGHT_BACKFILL_FIELD, { at: new Date().toISOString(), entries: count, workouts: changed.length });
    })().catch(err => {
      console.error('[bodyweight backfill] failed', err);
      backfillStartedRef.current = false;
    });
  }, [user?.uid, workoutsFromCloud, workouts, weightLog]);
  // Stable per-workout key. Multiple workouts can share a date, so edits must
  // target the specific workout by its id (falling back to date for any legacy
  // row that predates ids) — matching by date alone would touch every workout
  // on that day and collide React keys, making edits appear to do nothing.
  function workoutKey(w) { return w.id || w.date; }

  function updateHistoryField(wkey, originalIdx, field, value) {
    const next = workouts.map(w => {
      if (workoutKey(w) !== wkey) return w;
      const entries = w.entries.map((e, i) => {
        if (i !== originalIdx) return e;
        const updated = { ...e, [field]: value };
        if (field === 'group') updated.exercise = ''; // exercise list depends on group
        return enrichEntry(updated);
      });
      return { ...w, entries };
    });
    commitWorkouts(next);
  }
  function updateHistorySetField(wkey, originalIdx, setIdx, value) {
    const next = workouts.map(w => {
      if (workoutKey(w) !== wkey) return w;
      const entries = w.entries.map((e, i) => {
        if (i !== originalIdx) return e;
        const sets = Array.isArray(e.sets) ? [...e.sets] : ['', '', '', ''];
        while (sets.length < 4) sets.push('');
        sets[setIdx] = value;
        return enrichEntry({ ...e, sets });
      });
      return { ...w, entries };
    });
    commitWorkouts(next);
  }

  // Toggle a past workout's green (completed) set. The log table has had this
  // since the feature shipped; History could only display the flag, so a set
  // forgotten mid-workout could never be marked done after the fact.
  function toggleHistorySetDone(wkey, originalIdx, setIdx) {
    const next = workouts.map(w => {
      if (workoutKey(w) !== wkey) return w;
      const entries = w.entries.map((e, i) => {
        if (i !== originalIdx) return e;
        const setDone = Array.isArray(e.setDone) ? [...e.setDone] : [false, false, false, false];
        while (setDone.length < 4) setDone.push(false);
        setDone[setIdx] = !setDone[setIdx];
        return enrichEntry({ ...e, setDone });
      });
      return { ...w, entries };
    });
    commitWorkouts(next);
  }

  function updateHistorySetWeight(wkey, originalIdx, setIdx, value) {
    const next = workouts.map(w => {
      if (workoutKey(w) !== wkey) return w;
      const entries = w.entries.map((e, i) => {
        if (i !== originalIdx) return e;
        const setWeights = Array.isArray(e.setWeights) ? [...e.setWeights] : ['', '', '', ''];
        while (setWeights.length < 4) setWeights.push('');
        setWeights[setIdx] = value;
        return enrichEntry({ ...e, setWeights });
      });
      return { ...w, entries };
    });
    commitWorkouts(next);
  }

  function setHistoryUseSetWeights(wkey, originalIdx, on) {
    const next = workouts.map(w => {
      if (workoutKey(w) !== wkey) return w;
      const entries = w.entries.map((e, i) => {
        if (i !== originalIdx) return e;
        if (on) {
          const seed = e.weight || '';
          return enrichEntry({ ...e, useSetWeights: true, setWeights: [seed, seed, seed, seed] });
        } else {
          const stripped = { ...e, useSetWeights: false };
          delete stripped.setWeights;
          return enrichEntry(stripped);
        }
      });
      return { ...w, entries };
    });
    commitWorkouts(next);
  }
  function deleteHistoryEntry(wkey, originalIdx) {
    const next = workouts
      .map(w => workoutKey(w) === wkey ? { ...w, entries: w.entries.filter((_, i) => i !== originalIdx) } : w)
      // Keep a day that still has exercises OR is a logged sauna day.
      .filter(w => w.entries.length > 0 || w.sauna);
    commitWorkouts(next);
  }
  function deleteHistoryDay(wkey) {
    const target = workouts.find(w => workoutKey(w) === wkey);
    if (!window.confirm(`Delete the entire ${target?.date || ''} workout? This can't be undone.`)) return;
    commitWorkouts(workouts.filter(w => workoutKey(w) !== wkey));
  }
  function setHistoryWorkoutType(wkey, type) {
    commitWorkouts(workouts.map(w => workoutKey(w) === wkey ? { ...w, workoutType: type } : w));
  }
  function setHistoryGymForDate(wkey, newGym) {
    if (!newGym) return;
    commitWorkouts(workouts.map(w => workoutKey(w) === wkey ? { ...w, gym: newGym } : w));
  }

  // ---- Bulk-edit helpers (History tab) ----------------------------------
  // Rows are identified by the workout's key (id), not date — multiple
  // workouts can share a date, so a date-based key would collide.
  function rowKey(wkey, idx) { return `${wkey}::${idx}`; }
  function parseRowKey(k) {
    const sep = k.indexOf('::');
    return { wkey: k.slice(0, sep), idx: parseInt(k.slice(sep + 2), 10) };
  }
  function toggleRowSelected(wkey, idx) {
    setSelectedRows(prev => {
      const next = new Set(prev);
      const k = rowKey(wkey, idx);
      if (next.has(k)) next.delete(k); else next.add(k);
      return next;
    });
  }
  function clearSelectedRows() { setSelectedRows(new Set()); }
  function setVisibleRowsSelected(visibleKeys, select) {
    setSelectedRows(prev => {
      const next = new Set(prev);
      if (select) visibleKeys.forEach(k => next.add(k));
      else visibleKeys.forEach(k => next.delete(k));
      return next;
    });
  }
  // Group selection by workout key so we touch each workout only once.
  function selectionByKey() {
    const byKey = new Map();
    for (const k of selectedRows) {
      const { wkey, idx } = parseRowKey(k);
      if (!byKey.has(wkey)) byKey.set(wkey, new Set());
      byKey.get(wkey).add(idx);
    }
    return byKey;
  }
  function bulkUpdateField(field, value) {
    if (selectedRows.size === 0) return;
    const byKey = selectionByKey();
    const next = workouts.map(w => {
      const idxSet = byKey.get(workoutKey(w));
      if (!idxSet) return w;
      const entries = w.entries.map((e, i) => {
        if (!idxSet.has(i)) return e;
        const updated = { ...e, [field]: value };
        if (field === 'group') updated.exercise = '';
        return enrichEntry(updated);
      });
      return { ...w, entries };
    });
    commitWorkouts(next);
  }
  // Rename the exercise(s) in the selected rows to `newNameRaw` EVERYWHERE:
  // every logged workout entry with that name (not just the selected rows), the
  // exercise library, and the customExercises mirror (deduping any collision the
  // rename creates). Multiple distinct selected exercises all collapse to the
  // new name (a merge).
  // Rename every exercise whose lowercased name is in `oldSet` to `newName`,
  // across all three places a name lives. Shared by the History bulk-rename bar
  // and the Exercise Library name cell so both propagate identically. Callers
  // own their own guards/confirm; this just applies the change.
  function applyExerciseRename(oldSet, newName) {
    // 1) Every matching workout entry across ALL workouts.
    const nextWorkouts = workouts.map(w => {
      let changed = false;
      const entries = w.entries.map(e => {
        if (e.exercise && oldSet.has(e.exercise.trim().toLowerCase())) { changed = true; return enrichEntry({ ...e, exercise: newName }); }
        return e;
      });

      // 1b) The saved suggestion template holds its OWN copy of these names,
      // and fillFromLast prefers it over `entries` — so skipping it here is
      // what made a renamed exercise come back under its old name on the next
      // workout of that type. Deduped after renaming: it's only a suggestion
      // list, and merging two names into one would otherwise prefill the same
      // exercise twice.
      let suggestedEntries = w.suggestedEntries;
      if (Array.isArray(suggestedEntries)) {
        let sChanged = false;
        const renamed = suggestedEntries.map(e => {
          if (e?.exercise && oldSet.has(e.exercise.trim().toLowerCase())) { sChanged = true; return { ...e, exercise: newName }; }
          return e;
        });
        if (sChanged) {
          const seen = new Set();
          suggestedEntries = renamed.filter(e => {
            const k = (e?.exercise || '').trim().toLowerCase();
            if (!k) return true;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
          changed = true;
        }
      }

      return changed ? { ...w, entries, ...(Array.isArray(w.suggestedEntries) ? { suggestedEntries } : {}) } : w;
    });
    commitWorkouts(nextWorkouts);

    // 2) Exercise library — rename, dropping any duplicate the rename produces.
    const libSeen = new Set();
    const nextLib = [];
    for (const it of (exerciseLibrary || [])) {
      const name = (it?.exercise || '').trim();
      const renamed = name && oldSet.has(name.toLowerCase()) ? { ...it, exercise: newName } : it;
      const k = (renamed.exercise || '').trim().toLowerCase();
      if (k && libSeen.has(k)) continue;
      if (k) libSeen.add(k);
      nextLib.push(renamed);
    }
    commitLibrary(nextLib);

    // 3) customExercises mirror (mobile picker reads this) — same rename + dedupe.
    const custSeen = new Set();
    const nextCustom = [];
    for (const c of (customExercises || [])) {
      const name = (c?.name || '').trim();
      const renamed = name && oldSet.has(name.toLowerCase()) ? { ...c, name: newName } : c;
      const k = (renamed.name || '').trim().toLowerCase();
      if (k && custSeen.has(k)) continue;
      if (k) custSeen.add(k);
      nextCustom.push(renamed);
    }
    setCustomExercises(nextCustom);
    if (user?.uid) saveField(user.uid, 'customExercises', nextCustom).catch(() => {});
  }

  // Editing the name cell in the Exercise Library table renames that exercise
  // EVERYWHERE (logged workouts + library + customExercises), so History /
  // Charts / Progress — which read names off `workouts` — follow along instead
  // of stranding the old name on all past entries. Returns false when the user
  // backs out, so the cell can revert to the old name.
  function renameExerciseFromLibrary(oldNameRaw, newNameRaw) {
    const from = (oldNameRaw || '').trim();
    const to = (newNameRaw || '').trim();
    if (!from || !to || from === to) return false;
    // Lowercased match, but NOT the bulk bar's "same name is a no-op" drop — a
    // case-only fix ("bench press" → "Bench Press") is a real rename here.
    const oldSet = new Set([from.toLowerCase()]);

    // How much history this rewrites, and whether it merges into an existing
    // exercise — both worth stating before doing something undoable.
    let affected = 0;
    for (const w of workouts) {
      for (const e of (w.entries || [])) {
        if (e.exercise && e.exercise.trim().toLowerCase() === from.toLowerCase()) affected++;
      }
    }
    const collides = (exerciseLibrary || []).some(it => {
      const n = (it?.exercise || '').trim().toLowerCase();
      return n && n === to.toLowerCase() && n !== from.toLowerCase();
    });

    // Nothing logged and no merge → a plain relabel; don't nag.
    if (affected > 0 || collides) {
      const parts = [`Rename "${from}" to "${to}" everywhere?`];
      if (affected > 0) parts.push(`This updates ${affected} logged workout ${affected === 1 ? 'entry' : 'entries'}.`);
      if (collides) parts.push(`"${to}" already exists — the two will be merged into one.`);
      parts.push("This can't be undone.");
      if (!window.confirm(parts.join('\n\n'))) return false;
    }

    applyExerciseRename(oldSet, to);
    return true;
  }

  function bulkRenameExercise(newNameRaw) {
    const newName = (newNameRaw || '').trim();
    if (!newName || selectedRows.size === 0) return;
    const byKey = selectionByKey();
    const oldSet = new Set();
    for (const w of workouts) {
      const idxSet = byKey.get(workoutKey(w));
      if (!idxSet) continue;
      w.entries.forEach((e, i) => { if (idxSet.has(i) && e.exercise) oldSet.add(e.exercise.trim().toLowerCase()); });
    }
    oldSet.delete(newName.toLowerCase()); // renaming to the same name is a no-op
    if (oldSet.size === 0) { setBulkRenameInput(''); clearSelectedRows(); return; }

    const n = oldSet.size;
    if (!window.confirm(`Rename ${n === 1 ? 'this exercise' : `these ${n} exercises`} to "${newName}" everywhere — in all logged workouts and your exercise library? This can't be undone.`)) return;

    applyExerciseRename(oldSet, newName);

    setBulkRenameInput('');
    clearSelectedRows();
  }
  function bulkSetGym(newGym) {
    if (!newGym || selectedRows.size === 0) return;
    const keys = new Set();
    for (const k of selectedRows) keys.add(parseRowKey(k).wkey);
    commitWorkouts(workouts.map(w => keys.has(workoutKey(w)) ? { ...w, gym: newGym } : w));
  }
  function bulkDeleteSelected() {
    if (selectedRows.size === 0) return;
    const n = selectedRows.size;
    if (!window.confirm(`Delete ${n} exercise${n === 1 ? '' : 's'}? This can't be undone.`)) return;
    const byKey = selectionByKey();
    const next = workouts
      .map(w => {
        const idxSet = byKey.get(workoutKey(w));
        if (!idxSet) return w;
        return { ...w, entries: w.entries.filter((_, i) => !idxSet.has(i)) };
      })
      // Keep a day that still has exercises OR is a logged sauna day.
      .filter(w => w.entries.length > 0 || w.sauna);
    commitWorkouts(next);
    clearSelectedRows();
  }
  function setHistoryDate(wkey, newDate) {
    if (!newDate) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return;
    // Multiple workouts can share a date, so just move this one — no merge.
    commitWorkouts(workouts.map(w => workoutKey(w) === wkey ? { ...w, date: newDate } : w));
  }

  // Stats
  // Most recent saved workout for each tagged type. Lets us suggest the
  // type that's been longest since done and auto-fill from the last
  // instance for a quick starting point.
  const lastByType = useMemo(() => {
    const m = {};
    for (const w of workouts) {
      if (!w.workoutType) continue;
      if (!m[w.workoutType] || w.date > m[w.workoutType].date) {
        m[w.workoutType] = w;
      }
    }
    return m;
  }, [workouts]);

  // The same, narrowed to the location currently selected.
  //
  // Weights and machine notes are gym-specific — the notes column is full of
  // "2 seat 4 clips back at the 1 setting" and "7 height or chest" — so a Push
  // refilled from a different building hands you settings for equipment you
  // can't reach, and a plate count that may be the wrong lift entirely.
  //
  // Deliberately SEPARATE from lastByType rather than replacing it: that one
  // still drives the pills' "9d ago" and the ⭐ suggestion, and those answer
  // "what am I overdue for" — a question about your body, not the building. A
  // Push done Tuesday at another gym still means you did Push on Tuesday.
  const lastByTypeAtGym = useMemo(() => {
    const here = (gym || '').trim().toLowerCase();
    const m = {};
    if (!here) return m;
    for (const w of workouts) {
      if (!w.workoutType) continue;
      if ((w.gym || '').trim().toLowerCase() !== here) continue;
      if (!m[w.workoutType] || w.date > m[w.workoutType].date) {
        m[w.workoutType] = w;
      }
    }
    return m;
  }, [workouts, gym]);

  /**
   * Which saved workout a refill should copy: this location's most recent one
   * of that type, falling back to any location when you've never done the type
   * here. The fallback matters on a first visit to a new gym — last week's
   * numbers from somewhere else beat an empty table as a starting point, and
   * the refill button says where they came from.
   */
  function lastSourceForType(t) {
    return lastByTypeAtGym[t] || lastByType[t] || null;
  }

  // Effective last-activity date per type — the newer of an actual saved
  // workout and a manual "skip" recorded by the user. wasSkipped lets the
  // pill differentiate when the most recent activity is a skip vs a real
  // session. Mirror of the mobile app's effectiveLastByType.
  const effectiveLastByType = useMemo(() => {
    const m = {};
    for (const t of workoutTypes) {
      const workoutDate = lastByType[t]?.date || '';
      const skipDate = typeSkipDates?.[t] || '';
      if (skipDate && skipDate > workoutDate) {
        m[t] = { date: skipDate, wasSkipped: true };
      } else if (workoutDate) {
        m[t] = { date: workoutDate, wasSkipped: false };
      }
    }
    return m;
  }, [lastByType, typeSkipDates, workoutTypes]);

  const suggestedType = useMemo(() => {
    // A paused type is out of the rotation, so it can never be what's up next —
    // however overdue it looks. Pause everything and there is simply no ⭐,
    // which is the honest answer rather than starring the least-paused thing.
    const inRotation = typesInRotation(workoutTypes, workoutTypePaused);
    if (inRotation.length === 0) return '';
    let suggested = inRotation[0];
    let suggestedDate = effectiveLastByType[suggested]?.date || '';
    for (const t of inRotation) {
      const d = effectiveLastByType[t]?.date || '';
      if (!d) return t; // never done yet — suggest immediately
      if (suggestedDate && d < suggestedDate) {
        suggested = t;
        suggestedDate = d;
      }
    }
    return suggested;
  }, [effectiveLastByType, workoutTypes, workoutTypePaused]);

  // Long-press / right-click on a workout-type pill (normal mode) brings
  // up a Skip confirm. Mirrors the mobile onLongPress behavior so users
  // don't have to flip into Edit mode just to skip.
  const pillLongPressTimerRef = useRef(null);
  const pillLongPressFiredRef = useRef(false);
  function startPillLongPress(t) {
    pillLongPressFiredRef.current = false;
    if (pillLongPressTimerRef.current) clearTimeout(pillLongPressTimerRef.current);
    pillLongPressTimerRef.current = setTimeout(() => {
      pillLongPressFiredRef.current = true;
      promptSkipWorkoutType(t);
    }, 500);
  }
  function cancelPillLongPress() {
    if (pillLongPressTimerRef.current) {
      clearTimeout(pillLongPressTimerRef.current);
      pillLongPressTimerRef.current = null;
    }
  }
  function promptSkipWorkoutType(t) {
    if (window.confirm(`Skip "${t}" for today? Resets the "days ago" counter without logging a workout.`)) {
      skipWorkoutType(t);
    }
  }

  function skipWorkoutType(t) {
    const today = todayStr();
    const next = { ...typeSkipDates, [t]: today };
    setTypeSkipDates(next);
    saveSkipDates(next, user?.uid);
  }

  // --- Workout-type list edits (all from the ✎ Edit popup) ---
  // The pill row renders `workoutTypes` in array order, so ordering the list IS
  // ordering the row. Order is otherwise only a tie-break for the ⭐ suggestion,
  // which ranks by how overdue each type is.
  function commitWorkoutTypes(next) {
    setWorkoutTypes(next);
    saveWorkoutTypes(next, user?.uid);
  }

  /** Move a type to a new position in the row. Out-of-range indexes no-op. */
  function moveWorkoutType(from, to) {
    if (from === to || from < 0 || to < 0 || from >= workoutTypes.length || to >= workoutTypes.length) return;
    const next = [...workoutTypes];
    next.splice(to, 0, next.splice(from, 1)[0]);
    commitWorkoutTypes(next);
  }

  function removeWorkoutType(t) {
    if (workoutTypes.length <= 1) {
      window.alert('Keep at least one workout type. Add a new one before removing this.');
      return;
    }
    if (!window.confirm(`Remove "${t}"? Past workouts tagged "${t}" stay tagged.`)) return;
    commitWorkoutTypes(workoutTypes.filter(x => x !== t));
    if (workoutTypeCategories[t]) {
      const nextCats = { ...workoutTypeCategories };
      delete nextCats[t];
      setWorkoutTypeCategories(nextCats);
      saveWorkoutTypeCategories(nextCats, user?.uid);
    }
    // Otherwise re-adding a type you had paused brings the pause back with it.
    if (workoutTypePaused[t]) {
      const nextPaused = withoutTypePause(workoutTypePaused, t);
      setWorkoutTypePaused(nextPaused);
      saveWorkoutTypePaused(nextPaused, user?.uid);
    }
    if (workoutType === t) setWorkoutType('');
  }

  /**
   * Pause / resume a type — take it out of the rotation, or put it back.
   *
   * Unpausing DELETES the key rather than writing false, so the stored map only
   * ever lists what's actually paused. Nothing else is touched: the days-ago
   * counter keeps running while paused, so resuming tells you the truth about
   * how long it's been rather than pretending you just did it.
   */
  function toggleWorkoutTypePause(t) {
    const next = toggleTypePaused(workoutTypePaused, t);
    setWorkoutTypePaused(next);
    saveWorkoutTypePaused(next, user?.uid);
  }

  /** Cycle a type through weights → cardio → yoga (what it counts as on the calendar). */
  function cycleWorkoutTypeCategory(t) {
    const cat = workoutTypeCategories[t] || guessWorkoutCategory(t);
    const nextCat = WORKOUT_CATEGORIES[(WORKOUT_CATEGORIES.indexOf(cat) + 1) % WORKOUT_CATEGORIES.length];
    const nextCats = { ...workoutTypeCategories, [t]: nextCat };
    setWorkoutTypeCategories(nextCats);
    saveWorkoutTypeCategories(nextCats, user?.uid);
  }

  /**
   * How long since a workout type was last done — "today", "3d ago", "never",
   * with "(skipped)" when the most recent thing was a skip rather than a real
   * session. Shared by the pill row and the ✎ Edit popup so the two can't drift.
   */
  function sinceLabelForType(t) {
    const effective = effectiveLastByType[t];
    if (!effective) return 'never';
    const days = daysSince(effective.date);
    if (days === 0) return effective.wasSkipped ? 'skipped today' : 'today';
    return `${days}d ago${effective.wasSkipped ? ' (skipped)' : ''}`;
  }

  /**
   * The pill row, ordered longest-since-done first.
   *
   * Answers "what am I overdue for?" left to right, which is what the row is
   * for. A type never done sorts ahead of everything — it's the most overdue
   * thing there is, not the least. Ties keep the user's configured order, so
   * the row doesn't reshuffle arbitrarily between equal types.
   *
   * Paused types sort BEHIND every active one regardless of how overdue they
   * look — the row answers "what am I overdue for", and something you have
   * deliberately taken out of the rotation is not an answer to that. They stay
   * in the row (greyed) rather than vanishing, so you can still log one on a
   * whim and so the pause is visible where you'd notice it.
   *
   * Deliberately a VIEW: `workoutTypes` itself keeps its configured order for
   * the ✎ Edit popup (which reorders it) and every type <select>.
   */
  const typesBySince = useMemo(() => {
    const sinceDays = (t) => {
      const effective = effectiveLastByType[t];
      if (!effective) return Infinity; // never done — most overdue
      return daysSince(effective.date);
    };
    return workoutTypes
      .map((t, i) => ({ t, i, d: sinceDays(t) }))
      .sort((a, b) => pausedLast(workoutTypePaused)(a.t, b.t) || (b.d - a.d) || (a.i - b.i))
      .map(x => x.t);
  }, [workoutTypes, effectiveLastByType, workoutTypePaused]);

  function addWorkoutType(name) {
    const trimmed = (name || '').trim();
    if (!trimmed || workoutTypes.some(x => x.toLowerCase() === trimmed.toLowerCase())) return;
    commitWorkoutTypes([...workoutTypes, trimmed]);
    // Seed an explicit category (best-effort guess from the name); editable via
    // the category button in the popup.
    const nextCats = { ...workoutTypeCategories, [trimmed]: guessWorkoutCategory(trimmed) };
    setWorkoutTypeCategories(nextCats);
    saveWorkoutTypeCategories(nextCats, user?.uid);
  }

  // Every exercise name the app still knows about — the library, the mobile
  // mirror, and anything actually logged. A suggestion naming something outside
  // this set is a leftover from a rename or a deletion.
  const knownExerciseNames = useMemo(() => {
    const s = new Set();
    for (const it of exerciseLibrary || []) {
      const n = (it?.exercise || '').trim().toLowerCase();
      if (n) s.add(n);
    }
    for (const c of customExercises || []) {
      const n = (c?.name || '').trim().toLowerCase();
      if (n) s.add(n);
    }
    for (const w of workouts || []) {
      for (const e of w?.entries || []) {
        const n = (e?.exercise || '').trim().toLowerCase();
        if (n) s.add(n);
      }
    }
    return s;
  }, [exerciseLibrary, customExercises, workouts]);

  // A workout's suggestion template, with names the app no longer knows
  // anywhere dropped, and any logged exercise the drop left unrepresented added
  // back at the end.
  //
  // This repairs templates saved before renames rewrote them. The old name
  // survives in nothing but this list, so suggesting it resurrects an exercise
  // that doesn't exist — but plain dropping would lose the exercise instead of
  // renaming it, so the logged (already-renamed) row is restored in its place.
  // Unknown-name matching is checked against logged entries too, so a legacy
  // exercise never added to the library still suggests.
  function repairSuggested(w) {
    const kept = (w.suggestedEntries || []).filter(e => {
      const n = (e?.exercise || '').trim().toLowerCase();
      return !n || knownExerciseNames.has(n);
    });
    if (kept.length === (w.suggestedEntries || []).length) return kept;  // nothing stale
    const have = new Set(kept.map(e => (e?.exercise || '').trim().toLowerCase()).filter(Boolean));
    const restored = (w.entries || []).filter(e => {
      const n = (e?.exercise || '').trim().toLowerCase();
      return n && !have.has(n);
    });
    return kept.concat(restored);
  }

  /**
   * lastSourceForType, skipping deload sessions so a refill starts from your
   * normal numbers. Falls back when every session of the type was a deload.
   */
  function normalSourceForType(t) {
    const here = (gym || '').trim().toLowerCase();
    let atGym = null;
    let any = null;
    for (const w of withoutDeload(workouts)) {
      if (w.workoutType !== t) continue;
      if (!any || w.date > any.date) any = w;
      if (here && (w.gym || '').trim().toLowerCase() === here && (!atGym || w.date > atGym.date)) atGym = w;
    }
    return atGym || any || lastSourceForType(t);
  }

  function fillFromLast(t, deloadOn = deloadChoice ?? deloadDueForType(t)) {
    const last = normalSourceForType(t);
    if (!last) return;
    // Prefer suggestedEntries (full logged+skipped template) so exercises the
    // user skipped last time — not logged to history — still get suggested.
    const source = (last.suggestedEntries && last.suggestedEntries.length)
      ? repairSuggested(last)
      : last.entries;
    const fill = (source || []).map(e => ({
      group: e.group || '',
      exercise: e.exercise || '',
      sets: Array.isArray(e.sets) ? e.sets.map(s => (s == null ? '' : String(s))) : ['', '', '', ''],
      perArm: !!e.perArm,
      weight: e.weight != null ? String(e.weight) : '',
      notes: e.notes || '',
      time: e.time || '2:00',
    })).map(e => (deloadOn ? applyDeloadToEntry(e, deloadSettings) : e));
    while (fill.length < 4) fill[fill.length] = undefined; // no-op padding marker
    setEntries(padToMin(fill.filter(Boolean)));
  }

  // The Log tab's deload button. On: the rows on screen become their deload
  // version. Off: back to what they were — or, when the deload numbers came
  // from the prefill, a fresh fill from the last normal session.
  function toggleDeload() {
    const on = !deloadActive;
    setDeloadChoice(on);
    if (on) {
      preDeloadEntriesRef.current = entries;
      setEntries(entries.map(e => (e.exercise ? applyDeloadToEntry(e, deloadSettings) : e)));
      return;
    }
    const before = preDeloadEntriesRef.current;
    preDeloadEntriesRef.current = null;
    if (before) setEntries(before);
    else if (workoutType && lastSourceForType(workoutType)) fillFromLast(workoutType, false);
  }

  // The table is being refilled from history, so it no longer holds the phone's
  // rows: saving it must not tell the phone its session was saved. The rest of
  // phoneSessionRef stays, so the save still leaves the day's others alone.
  function forgetPhoneRows() {
    if (phoneSessionRef.current) phoneSessionRef.current = { workoutId: phoneSessionRef.current.workoutId };
  }

  function handleTypeClick(t) {
    if (workoutType === t) return;
    setWorkoutType(t);
    forgetPhoneRows();
    preDeloadEntriesRef.current = null;
    // The table reflects the selected type: refill from that type's
    // last workout, or clear to a blank slate if it's never been done.
    if (lastSourceForType(t)) {
      fillFromLast(t);
    } else {
      setEntries(blankEntries());
    }
  }

  const exerciseHistory = useMemo(() => {
    const map = {};
    for (const w of workouts) {
      for (const e of w.entries || []) {
        const key = `${e.group}|${e.exercise}`;
        if (!map[key]) map[key] = [];
        map[key].push({ date: w.date, ...e });
      }
    }
    return map;
  }, [workouts]);

  // Same data keyed by exercise name only (case-insensitive). Lets Charts
  // look up history by exercise regardless of which muscle group it was
  // logged under — the saved workouts use anatomy groups (Chest/Back) while
  // the imported library uses movement patterns (Push/Pull).
  const exerciseHistoryByName = useMemo(() => {
    const map = {};
    for (const w of workouts) {
      for (const e of w.entries || []) {
        if (!e.exercise) continue;
        const key = e.exercise.trim().toLowerCase();
        if (!map[key]) map[key] = [];
        // Spread the entry first so `gym` from the workout (not the entry, which
        // doesn't normally carry one) is the source of truth for location.
        map[key].push({ ...e, date: w.date, gym: w.gym, ...(w.deload ? { deload: true } : {}) });
      }
    }
    return map;
  }, [workouts]);

  // Stretches are kept off the Charts page. There's no load to trend on one, so
  // its chart is a flat line that only crowds out the lifts you're actually
  // trying to read — and stretching already has the routines and the per-group
  // stretch goal of its own. Reuses the memoised isStretchExercise the goal
  // board and the body map's stretch lens already share, so all three agree on
  // what counts as a stretch.

  // Every exercise name that appears in a logged workout (original casing),
  // for the Charts page search box.
  const allExerciseNames = useMemo(() => {
    const set = new Set();
    for (const w of workouts) for (const e of w.entries || []) if (e.exercise && !isStretchExercise(e.exercise)) set.add(e.exercise.trim());
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [workouts, isStretchExercise]);

  // Dropdown options derived from actual logged workouts so the user only
  // sees gyms/exercises they've actually used. Exercise list narrows to the
  // selected group when one is active.
  const historyGyms = useMemo(() => {
    const set = new Set();
    for (const w of workouts) if (w.gym) set.add(w.gym);
    return Array.from(set).sort();
  }, [workouts]);

  const historyExercises = useMemo(() => {
    const set = new Set();
    for (const w of workouts) {
      for (const e of w.entries || []) {
        if (!e.exercise) continue;
        if (historyGroup && e.group !== historyGroup) continue;
        set.add(e.exercise);
      }
    }
    return Array.from(set).sort();
  }, [workouts, historyGroup]);

  // Drop the exercise filter only when an active GROUP filter no longer
  // contains the selected exercise. Earlier this keyed off `historyExercises`,
  // which is rebuilt on every `workouts` change — so a background Firestore
  // sync would wipe a freshly-picked exercise and silently un-filter the table.
  // Guarding on `historyGroup` means picking an exercise with no group set can
  // never be auto-cleared.
  useEffect(() => {
    if (!historyExercise || !historyGroup) return;
    const belongs = workouts.some(w =>
      (w.entries || []).some(e => e.exercise === historyExercise && e.group === historyGroup),
    );
    if (!belongs) setHistoryExercise('');
  }, [historyExercise, historyGroup, workouts]);

  const filteredHistory = useMemo(() => {
    return workouts.filter(w => {
      if (historyStartDate && w.date < historyStartDate) return false;
      if (historyEndDate && w.date > historyEndDate) return false;
      if (historyGym && !(w.gym || '').toLowerCase().includes(historyGym.toLowerCase())) return false;
      const entries = w.entries || [];
      if (historyGroup && !entries.some(e => e.group === historyGroup)) return false;
      if (historyExercise && !entries.some(e => e.exercise === historyExercise)) return false;
      return true;
    });
  }, [workouts, historyStartDate, historyEndDate, historyGym, historyGroup, historyExercise]);

  const hasActiveHistoryFilters = !!(historyGroup || historyStartDate || historyEndDate || historyGym || historyExercise || Object.values(historyColSearch).some(v => v));
  // A filter change is a different result set — show the window from the top.
  useEffect(() => {
    setHistoryRowLimit(HISTORY_ROW_PAGE);
  }, [historyStartDate, historyEndDate, historyGym, historyGroup, historyExercise, historyColSearch]);

  // Grow the window as the sentinel comes into view. Re-observing on every
  // change is deliberate: the observer fires on attach when the target is
  // already visible, so one short screenful chains into the next until the
  // sentinel is pushed below the fold (or unmounts, the list being exhausted).
  useEffect(() => {
    const el = historySentinelRef.current;
    if (viewMode !== 'history' || !el) return;
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setHistoryRowLimit(n => n + HISTORY_ROW_PAGE);
    }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [viewMode, historyRowLimit]);
  function exportHistory() {
    const rows = [];
    for (const w of filteredHistory) {
      for (const e of (w.entries || [])) {
        if (historyGroup && e.group !== historyGroup) continue;
        if (historyExercise && e.exercise !== historyExercise) continue;
        rows.push({
          date: w.date,
          workoutType: w.workoutType || '',
          gym: w.gym || '',
          group: e.group || '',
          exercise: e.exercise || '',
          notes: e.notes || '',
          sets: Array.isArray(e.sets) ? e.sets : [],
          weight: e.weight,
          perArm: !!e.perArm,
          time: e.time || '',
        });
      }
    }
    if (rows.length === 0) {
      window.alert('Nothing to export — adjust the filters or log a workout first.');
      return;
    }
    exportWorkoutHistoryToCSV(rows);
  }
  function clearHistoryFilters() {
    setHistoryGroup('');
    setHistoryStartDate('');
    setHistoryEndDate('');
    setHistoryGym('');
    setHistoryExercise('');
    setHistoryColSearch({ date: '', location: '', type: '', group: '', exercise: '', notes: '', weight: '' });
  }

  // Library-driven groupings for the Charts picker. Falls back to the
  // groups present in the saved workouts when the library is empty so the
  // tab still works before the user imports their exercise list.
  const libraryByGroup = useMemo(() => {
    const map = {};
    for (const item of exerciseLibrary || []) {
      if (!item?.exercise) continue;
      if (item.retired) continue;
      if (effectiveExerciseType(item, effectiveMuscleGroup(item)) === 'Stretching') continue;
      const g = item.group || 'Other';
      if (!map[g]) map[g] = [];
      map[g].push(item.exercise);
    }
    for (const g of Object.keys(map)) {
      map[g] = Array.from(new Set(map[g])).sort();
    }
    return map;
  }, [exerciseLibrary]);

  // Build the list of muscle groups + exercises that actually appear in the
  // saved workouts. Used as a fallback when no library is imported yet.
  const groupsWithHistory = useMemo(() => {
    const map = {};
    for (const key of Object.keys(exerciseHistory)) {
      const [g, ex] = key.split('|');
      if (!g || !ex) continue;
      if (isStretchExercise(ex)) continue;
      if (!map[g]) map[g] = new Set();
      map[g].add(ex);
    }
    const out = {};
    for (const g of Object.keys(map)) if (map[g].size > 0) out[g] = Array.from(map[g]).sort();
    return out;
  }, [exerciseHistory, isStretchExercise]);

  // The picker prefers the imported library (richer + the user's preferred
  // taxonomy); falls back to whatever groups appear in the saved workouts.
  const chartGroupSource = useMemo(() => {
    return Object.keys(libraryByGroup).length > 0 ? libraryByGroup : groupsWithHistory;
  }, [libraryByGroup, groupsWithHistory]);

  // Build a single exercise's time series. Looks up by name (not group)
  // so a Push-grouped library entry still finds Chest-grouped history.
  function buildChartData(exerciseName) {
    if (!exerciseName) return [];
    const history = exerciseHistoryByName[exerciseName.trim().toLowerCase()] || [];
    // One afternoon on a hotel cable stack isn't a dip in your strength, it's a
    // different machine. So a location this lift has only seen once or twice
    // is plotted as a grey dot and kept out of the trend line: the session stays
    // visibly on the record without dragging the line down. Same rule the
    // Progress tab applies to its verdict.
    const offsiteOf = offsiteMarker(history);
    // Pull-ups and dips already carry bodyweight IN the load, so dividing by it
    // again gives a near-constant line that reads as a plateau rather than as
    // an inapplicable question. Mirrors the mobile guard in buildExerciseSeries.
    const isBw = isBodyweightExercise(exerciseName);
    return [...history]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(h => ({
        date: h.date,
        // Deload sessions are greyed + out of the trend, like away ones.
        offsite: (h.deload ? 'Deload' : offsiteOf(h.gym)) || undefined,
        avgReps: Number(h.avgReps) || 0,
        totalReps: Number(h.totalReps) || 0,
        maxReps: Number(h.maxReps) || 0,
        totalWeight: Number(h.totalWeight) || 0,
        maxWeight: Number(h.maxWeight) || 0,
        // Recomputed from the sets rather than read off a stored field: the
        // per-session best needs each set's own weight and reps, and nothing
        // persists that.
        e1rm: entryBestE1rmLb(h),
        e1rmPerBw: (() => {
          if (isBw) return 0;
          const e1 = entryBestE1rmLb(h);
          const bw = bodyweightAt(h.date);
          return e1 > 0 && bw > 0 ? Math.round((e1 / bw) * 100) / 100 : 0;
        })(),
      }));
  }

  // Least-squares trend on the right series. An away session (`offsite`) keeps
  // its x position but stays out of the fit — plotted, not counted.
  function withTrend(data, rightField) {
    if (data.length < 2) return data;
    let n = 0, sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i].offsite) continue;
      const y = data[i][rightField];
      n++;
      sumX += i;
      sumY += y;
      sumXY += i * y;
      sumXX += i * i;
    }
    if (n < 2) return data;
    const denom = n * sumXX - sumX * sumX;
    if (denom === 0) return data;
    const slope = (n * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / n;
    return data.map((d, i) => ({ ...d, trend: intercept + slope * i }));
  }

  // Grey dot, normal size, on an away session; nothing on a normal one (the
  // areas already draw the line).
  function awayDot(p) {
    const k = `${p.dataKey}-${p.index}`;
    if (!p.payload?.offsite || p.cx == null || p.cy == null) return <g key={k} />;
    return <circle key={k} cx={p.cx} cy={p.cy} r={3} fill="#9ca3af" stroke="none" />;
  }

  // On each page load, default the chart slots to the most-recently-logged
  // exercises so the dashboard reflects current training. Walks workouts
  // newest-first and picks unique exercises in last-seen order. Fires once
  // per mount, the first time workouts arrive (handles the Firestore-sync
  // race where workouts is empty on the initial render). After that, any
  // user customization within the session sticks. Reloading the page resets
  // to the latest defaults again — that's the requested behavior.
  const chartDefaultsAppliedRef = useRef(false);
  useEffect(() => {
    if (chartDefaultsAppliedRef.current) return;
    if (!workouts || workouts.length === 0) return;
    const sortedWorkouts = [...workouts].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const seen = new Set();
    const ordered = [];
    for (const w of sortedWorkouts) {
      for (const e of w.entries || []) {
        if (!e.exercise || isWarmUp(e.exercise)) continue;
        const k = e.exercise.trim().toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        ordered.push({ exercise: e.exercise, group: e.group || '' });
        if (ordered.length >= NUM_CHART_SLOTS) break;
      }
      if (ordered.length >= NUM_CHART_SLOTS) break;
    }
    if (ordered.length === 0) return;
    chartDefaultsAppliedRef.current = true;
    const libByExercise = {};
    for (const item of exerciseLibrary || []) {
      if (item?.exercise) libByExercise[item.exercise.trim().toLowerCase()] = item.group || '';
    }
    const next = Array.from({ length: NUM_CHART_SLOTS }, (_, i) => {
      const it = ordered[i];
      if (!it) return { group: '', exercise: '' };
      const libGroup = libByExercise[it.exercise.trim().toLowerCase()];
      return { group: libGroup || it.group || '', exercise: it.exercise };
    });
    setChartSlots(next);
    try { localStorage.setItem('sunday-chart-slots', JSON.stringify(next)); } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workouts, exerciseLibrary]);

  const stats = useMemo(() => {
    const last30 = workouts.filter(w => {
      const diff = (Date.now() - new Date(w.date).getTime()) / (1000 * 60 * 60 * 24);
      return diff <= 30;
    });
    return { totalWorkouts: last30.length };
  }, [workouts]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>Workout Tracker</h1>
        <button
          className={styles.backBtn}
          style={{ marginLeft: 'auto' }}
          onClick={() => setShowImport(true)}
          title="Import historical workouts from a CSV"
        >
          Import CSV
        </button>
      </div>

      <div className={styles.tabs}>
        {['log', 'calendar', 'history', 'charts', 'progress', 'weekly', 'relative', 'deload', 'stretch', 'body', 'exercises', 'steps', 'sleep', 'stats'].map(tab => (
          <button key={tab} className={`${styles.tab} ${viewMode === tab ? styles.tabActive : ''}`} onClick={() => setViewMode(tab)}>
            {tab === 'log' ? 'Log Workout'
              : tab === 'history' ? 'History'
              : tab === 'calendar' ? 'Calendar'
              : tab === 'charts' ? 'Charts'
              : tab === 'progress' ? 'Progress'
              : tab === 'weekly' ? 'Huberman'
              : tab === 'relative' ? 'vs Bodyweight'
              : tab === 'deload' ? (deloadRoundToday.phase === 'round' ? '🔻 Deload' : 'Deload')
              : tab === 'stretch' ? 'Stretch'
              : tab === 'body' ? 'Body Map'
              : tab === 'exercises' ? 'Exercises'
              : tab === 'steps' ? 'Steps'
              : tab === 'sleep' ? 'Sleep'
              : 'Overview'}
          </button>
        ))}
      </div>

      {viewMode === 'log' && (
        <div className={`${styles.logSection} ${deloadActive ? styles.logSectionDeload : ''}`.trim()}>
          {/* Deload: on when the round says so for this type, or by the button. */}
          {deloadActive ? (
            <div className={styles.deloadBanner}>
              <span>
                {`🔻 ${workoutType ? `${workoutType} deload` : 'Deload workout'} — weights at ${deloadSettings.weightPct}%, ${deloadSettings.setCut ? `${deloadSettings.setCut} fewer set${deloadSettings.setCut === 1 ? '' : 's'}, ` : ''}${deloadSettings.repCutPct ? `${100 - deloadSettings.repCutPct}% of usual reps` : 'same reps'}. Not counted toward 1RM progress.`}
              </span>
              <button type="button" className={styles.deloadBannerBtn} onClick={toggleDeload}>
                {deloadWeekOn ? 'Log normally' : 'Undo deload'}
              </button>
            </div>
          ) : (
            <div className={`${styles.deloadBanner} ${styles.deloadBannerOff}`}>
              <span>
                {deloadWeekOn
                  ? `Deload round — this ${workoutType} session is logged normally.`
                  : deloadRoundOnDate.phase === 'round'
                    ? `🔻 Deload round — still to do: ${deloadRoundOnDate.pending.join(', ')}. Pick one of those and it’s logged as a deload.`
                    : `Lighter day? Make this a deload — weights at ${deloadSettings.weightPct}%, ${deloadSettings.setCut ? `${deloadSettings.setCut} fewer set${deloadSettings.setCut === 1 ? '' : 's'}, ` : ''}${deloadSettings.repCutPct ? `${100 - deloadSettings.repCutPct}% of usual reps` : 'same reps'}.`}
              </span>
              <button type="button" className={styles.deloadBannerBtn} onClick={toggleDeload}>
                {deloadWeekOn ? 'Use deload' : '🔻 Make this a deload'}
              </button>
            </div>
          )}
          <div className={styles.dateRow}>
            <input type="date" className={styles.dateInput} value={selectedDate} onChange={e => { userPickedDateRef.current = true; setSelectedDate(e.target.value); }} />
            <select className={styles.gymSelect} value={gym} onChange={e => handleGymChange(e.target.value)}>
              {gyms.map(g => <option key={g} value={g}>{g}</option>)}
              {gym && !gyms.includes(gym) && <option value={gym}>{gym}</option>}
            </select>
            <button
              type="button"
              className={styles.gymManageBtn}
              onClick={() => setLocationEditorOpen(o => !o)}
              title="Manage locations"
              aria-label="Manage locations"
              aria-expanded={locationEditorOpen}
            >
              ✎
            </button>
          </div>

          {locationEditorOpen && (
            <div className={styles.gymEditor}>
              <div className={styles.gymEditorTitle}>Locations</div>
              {gyms.map((g) => (
                <div key={g} className={styles.gymEditorRow}>
                  <input
                    type="text"
                    defaultValue={g}
                    className={styles.gymEditorInput}
                    onBlur={(e) => {
                      const next = e.target.value.trim();
                      if (!next || next === g) { e.target.value = g; return; }
                      renameGym(g, next);
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
                  />
                  <button
                    type="button"
                    className={styles.gymEditorDelBtn}
                    onClick={() => deleteGym(g)}
                    title={`Delete "${g}"`}
                    aria-label={`Delete ${g}`}
                    disabled={gyms.length <= 1}
                  >
                    ×
                  </button>
                </div>
              ))}
              <button type="button" className={styles.gymEditorAddBtn} onClick={addGym}>
                + Add location
              </button>
            </div>
          )}

          <div className={styles.workoutTypeRow}>
            <span className={styles.workoutTypeLabel}>Workout type:</span>
            {typesBySince.map(t => {
              const isSuggested = t === suggestedType && !workoutType;
              const isActive = workoutType === t;
              const isPaused = isTypePaused(t);
              const lastReal = lastByType[t];
              // A paused pill says "paused", not "23d ago" — the days-ago
              // figure is a nudge, and nudging you about something you took out
              // of the rotation on purpose is the noise this is meant to stop.
              const subLabel = isPaused ? 'paused' : sinceLabelForType(t);
              return (
                <button
                  key={t}
                  className={`${styles.workoutTypePill} ${isActive ? styles.workoutTypePillActive : ''} ${isSuggested ? styles.workoutTypePillSuggested : ''} ${isPaused ? styles.workoutTypePillPaused : ''}`}
                  onClick={() => {
                    if (pillLongPressFiredRef.current) {
                      pillLongPressFiredRef.current = false;
                      return; // long-press already prompted; don't also load the type
                    }
                    handleTypeClick(t);
                  }}
                  onMouseDown={() => startPillLongPress(t)}
                  onMouseUp={cancelPillLongPress}
                  onMouseLeave={cancelPillLongPress}
                  onTouchStart={() => startPillLongPress(t)}
                  onTouchEnd={cancelPillLongPress}
                  onTouchCancel={cancelPillLongPress}
                  onContextMenu={(e) => { e.preventDefault(); cancelPillLongPress(); promptSkipWorkoutType(t); }}
                  title={[
                    isPaused ? `${t} is paused — it won't be suggested or sorted as overdue. Resume it in ✎ Edit.` : '',
                    lastReal
                      ? `Last ${t}: ${daysSince(lastReal.date)} day${daysSince(lastReal.date) === 1 ? '' : 's'} ago (${formatDate(lastReal.date)})`
                      : `Never done ${t}`,
                    'Long-press / right-click to skip today',
                  ].filter(Boolean).join(' · ')}
                  type="button"
                >
                  <span className={styles.workoutTypePillName}>
                    {isPaused ? '⏸ ' : isSuggested ? '⭐ ' : ''}{t}
                  </span>
                  <span className={styles.workoutTypePillSub}>
                    {subLabel}
                  </span>
                </button>
              );
            })}

            {addingType ? (
              <input
                autoFocus
                className={styles.workoutTypeInput}
                type="text"
                placeholder="New type name"
                value={newTypeName}
                onChange={e => setNewTypeName(e.target.value)}
                onBlur={() => {
                  addWorkoutType(newTypeName);
                  setNewTypeName('');
                  setAddingType(false);
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  } else if (e.key === 'Escape') {
                    setNewTypeName('');
                    setAddingType(false);
                  }
                }}
              />
            ) : (
              <button
                className={styles.workoutTypeAddBtn}
                onClick={() => setAddingType(true)}
                type="button"
                title="Add a new workout type"
              >
                + Add
              </button>
            )}
            <button
              className={`${styles.workoutTypeEditBtn} ${editingTypes ? styles.workoutTypeEditBtnActive : ''}`}
              onClick={() => setEditingTypes(true)}
              type="button"
              title="Order, categorise, skip or remove your workout types"
            >
              ✎ Edit
            </button>

            {workoutType && (() => {
              const src = lastSourceForType(workoutType);
              if (!src) return null;
              const elsewhere =
                (src.gym || '').trim().toLowerCase() !== (gym || '').trim().toLowerCase();
              return (
                <button
                  className={styles.workoutTypeRefill}
                  onClick={() => { forgetPhoneRows(); fillFromLast(workoutType); }}
                  type="button"
                  title={elsewhere
                    ? `No ${workoutType} logged at ${gym || 'this location'} yet — this refills from ${formatDate(src.date)}${src.gym ? ` at ${src.gym}` : ''}, so the weights and machine notes may not match here.`
                    : `Replace the table with your ${workoutType} at ${gym} on ${formatDate(src.date)}`}
                >
                  ↻ Refill from last {workoutType}
                  {elsewhere && src.gym ? ` (${src.gym})` : ''}
                </button>
              );
            })()}
          </div>

          {workoutType && (() => {
            const src = lastSourceForType(workoutType);
            if (!src) return null;
            const elsewhere =
              (src.gym || '').trim().toLowerCase() !== (gym || '').trim().toLowerCase();
            return (
              <div className={`${styles.fillSourceLine} ${elsewhere ? styles.fillSourceLineWarn : ''}`}>
                {elsewhere
                  ? `No ${workoutType} at ${gym || 'this location'} yet — filled from ${formatDate(src.date)}${src.gym ? ` at ${src.gym}` : ''}`
                  : `Filled from your ${workoutType} at ${gym} · ${formatDate(src.date)}`}
              </div>
            );
          })()}

          {/* Sauna toggle — record whether this session included a sauna. Mirrors
              the mobile app's 🧖 toggle; feeds the Week Plan's weekly sauna goal. */}
          <div className={styles.saunaRow}>
            <button
              type="button"
              className={`${styles.saunaToggle} ${sauna ? styles.saunaToggleActive : ''}`}
              onClick={toggleSauna}
              aria-pressed={sauna}
              title="Log a sauna for this day (tap again to remove)"
            >
              🧖 Sauna{sauna ? '  ✓' : ''}
            </button>
            {user?.uid && (
              <button
                type="button"
                className={styles.phoneLoadBtn}
                onClick={handleLoadFromPhone}
                disabled={phoneLoading}
                title="Fill the table with the workout you logged on your phone for this date"
              >
                {phoneLoading ? 'Loading…' : '📱 Load from phone'}
              </button>
            )}
          </div>

          <input
            ref={logImageFileRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={e => {
              const file = e.target.files?.[0];
              if (file) handleLogImage(file);
              e.target.value = '';
            }}
          />
          <div
            className={styles.logImageDrop}
            onClick={() => !logImageProcessing && logImageFileRef.current?.click()}
            onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add(styles.logImageDropActive); }}
            onDragLeave={e => e.currentTarget.classList.remove(styles.logImageDropActive)}
            onDrop={e => {
              e.preventDefault();
              e.currentTarget.classList.remove(styles.logImageDropActive);
              if (logImageProcessing) return;
              const file = e.dataTransfer.files?.[0];
              if (file?.type?.startsWith('image/')) handleLogImage(file);
            }}
          >
            {logImageProcessing ? (
              <span>🧠 Reading workout from image…</span>
            ) : (
              <span>📸 Paste a workout screenshot (Cmd/Ctrl-V), drop an image here, or click to browse — we&apos;ll fill the table for you.</span>
            )}
          </div>
          {logImageError && <div className={styles.logImageError}>{logImageError}</div>}
          {logImageInfo && <div className={styles.logImageInfo}>{logImageInfo}</div>}

          <div className={styles.logTableWrap}>
            <table
              className={styles.logTable}
              style={{ width: logTableWidth, minWidth: 0, tableLayout: 'fixed' }}
            >
              <colgroup>
                {LOG_COLUMN_DEFS.map(c => (
                  <col key={c.id} style={{ width: colWidths[c.id] }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th className={styles.logGroupCol}>Group{renderColResizer('group')}</th>
                  <th className={styles.logExerciseCol}>Exercise{renderColResizer('exercise')}</th>
                  <th className={styles.logNotesCol}>Notes{renderColResizer('notes')}</th>
                  <th className={styles.logTimeCol}>Time{renderColResizer('time')}</th>
                  <th className={styles.logSetCol}>S1{renderColResizer('s1')}</th>
                  <th className={styles.logSetCol}>S2{renderColResizer('s2')}</th>
                  <th className={styles.logSetCol}>S3{renderColResizer('s3')}</th>
                  <th className={styles.logSetCol}>S4{renderColResizer('s4')}</th>
                  <th className={styles.logWeightCol}>Weight ({weightUnit}){renderColResizer('weight')}</th>
                  <th className={styles.logPerCol} title="Weight is per leg/arm (totals double)">Per leg/arm{renderColResizer('per')}</th>
                  <th className={styles.logTotalCol}>Total{renderColResizer('total')}</th>
                  <th className={styles.logRemoveCol}>{renderColResizer('remove')}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry, i) => {
                  let baseW = parseFloat(entry.weight) || 0;
                  if (entry.useSetWeights && Array.isArray(entry.setWeights)) {
                    const nums = entry.setWeights.map(v => parseFloat(v || '')).filter(n => !isNaN(n));
                    if (nums.length > 0) baseW = Math.max(...nums);
                  }
                  const total = entry.perArm ? baseW * 2 : baseW;
                  const ed = entry.editedFields || {};
                  const editedCls = (field) => ed[field] ? styles.manuallyEdited : '';
                  // Empty row: render a single clickable placeholder that opens
                  // the muscle-group picker. Saves the user from hunting the
                  // group select + exercise select on a brand-new row.
                  if (!entry.group && !entry.exercise) {
                    // 11 = group + exercise + notes + time + 4 sets + weight + per + total
                    return (
                      <tr key={i} className={styles.emptyEntryRow}>
                        <td colSpan={11} className={styles.emptyEntryCell}>
                          <button
                            type="button"
                            className={styles.emptyEntryBtn}
                            onClick={() => setPickerIdx(i)}
                          >
                            + Click to add an exercise
                          </button>
                        </td>
                        <td className={styles.logRemoveCell}>
                          {entries.length > 1 && (
                            <button className={styles.logRemoveBtn} onClick={() => removeEntry(i)} title="Remove row">×</button>
                          )}
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={i}>
                      <td>
                        <select className={`${styles.logCell} ${styles.logGroupSelect} ${editedCls('group')}`} value={entry.group} onChange={e => { updateEntry(i, 'group', e.target.value); pickExercise(i, ''); }}>
                          <option value="">—</option>
                          {allMuscleGroups.map(g => <option key={g} value={g}>{g}</option>)}
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <ExerciseSelector
                              value={entry.exercise}
                              options={exercisesForGroup(entry.group)}
                              disabled={!entry.group}
                              muscleGroup={entry.group}
                              className={editedCls('exercise')}
                              onChange={(name) => pickExercise(i, name)}
                              existingNames={visibleExerciseNames}
                              onAddNew={(row) => {
                                if (addExerciseToLibrary(row.exercise, entry.group, row.exerciseType, row)) {
                                  pickExercise(i, row.exercise);
                                }
                              }}
                            />
                          </div>
                          {entry.exercise && (
                            <button
                              type="button"
                              title="Notes, videos, muscles & charts"
                              onClick={() => openExerciseInfo(i, entry.exercise)}
                              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-accent)', fontSize: '1.05rem', lineHeight: 1, padding: '0 2px', flexShrink: 0 }}
                            >
                              ⓘ
                            </button>
                          )}
                        </div>
                      </td>
                      <td>
                        <input className={`${styles.logCell} ${editedCls('notes')}`} type="text" value={entry.notes} onChange={e => updateEntry(i, 'notes', e.target.value)} placeholder="" />
                      </td>
                      <td>
                        <input className={`${styles.logCell} ${styles.logTimeInput} ${editedCls('time')}`} type="text" value={entry.time} onChange={e => updateEntry(i, 'time', e.target.value)} placeholder="2:00" />
                      </td>
                      {/* Always the four S1–S4 cells the header has. A row
                          logged on the phone carries five sets, and mapping
                          entry.sets drew a fifth cell that pushed weight,
                          per-leg, total and ✕ one column right of the
                          header. A fifth value stays in entry.sets and is
                          saved untouched; History shows four the same way. */}
                      {[0, 1, 2, 3].map(si => {
                        const s = (entry.sets || [])[si] ?? '';
                        const done = !!(entry.setDone || [])[si];
                        const started = !done && !!(entry.setStarted || [])[si];
                        const pain = setPainFor(entry, si);
                        const tip = done ? 'Click to clear this set' : started ? 'Click to mark this set complete' : 'Click to start this set';
                        return (
                          <td
                            key={si}
                            className={setCellClass(done, pain, started)}
                            onClick={() => toggleSetDone(i, si)}
                            title={tip}
                          >
                            {/* The reps input fills the cell, so the <td> click
                                above is only reachable via a sliver of padding.
                                This button is the real target; the input keeps
                                swallowing clicks so typing still works. */}
                            <div className={styles.logSetCellInner}>
                              <input
                                className={`${styles.logCell} ${styles.logSetInput} ${editedCls(`set${si}`)}`}
                                type="text"
                                inputMode="text"
                                value={s}
                                onChange={e => updateSet(i, si, e.target.value)}
                                onClick={e => e.stopPropagation()}
                                title="Reps (12), seconds (30s), minutes (2m), hours (1h), or m:ss (1:30)"
                              />
                              <button
                                type="button"
                                className={`${styles.setDoneBtn} ${done ? styles.setDoneBtnOn : started ? styles.setDoneBtnStarted : ''}`}
                                onClick={e => { e.stopPropagation(); toggleSetDone(i, si); }}
                                aria-pressed={done ? true : started ? 'mixed' : false}
                                aria-label={`Set ${si + 1} complete`}
                                title={tip}
                              >✓</button>
                              {painButton({ entryIdx: i }, si, pain, entry.exercise)}
                            </div>
                            {entry.useSetWeights && (
                              <WeightInput
                                className={`${styles.logCell} ${styles.logSetWeightInput} ${editedCls(`setWeight${si}`)}`}
                                valueLb={(entry.setWeights || [])[si] ?? ''}
                                unit={weightUnit}
                                onCommitLb={v => updateSetWeight(i, si, v)}
                                onClick={e => e.stopPropagation()}
                                title={`Set ${si + 1} weight`}
                              />
                            )}
                          </td>
                        );
                      })}
                      <td>
                        {entry.useSetWeights ? (
                          <button
                            type="button"
                            className={`${styles.logCell} ${styles.logWeightInput} ${styles.perSetBadge}`}
                            onClick={() => setEntryUseSetWeights(i, false)}
                            title="Switch back to a single weight for all sets"
                          >
                            PER SET
                          </button>
                        ) : (
                          entry.useBodyWeight ? (
                            <button
                              type="button"
                              className={`${styles.logCell} ${styles.logWeightInput} ${styles.perSetBadge}`}
                              onClick={() => setEntryUseBodyWeight(i, false)}
                              title="Uses your most recent body weight. Click to type a weight instead."
                            >
                              BW {entry.weight ? lbToUnitNum(entry.weight, weightUnit) : '—'}
                            </button>
                          ) : (
                          <span className={styles.weightCellWrap}>
                            <WeightInput className={`${styles.logCell} ${styles.logWeightInput} ${editedCls('weight')}`} valueLb={entry.weight} unit={weightUnit} onCommitLb={v => updateEntry(i, 'weight', v)} placeholder="" />
                            <button
                              type="button"
                              className={styles.perSetToggleBtn}
                              onClick={() => setEntryUseSetWeights(i, true)}
                              title="Use a different weight per set"
                            >↕</button>
                            <button
                              type="button"
                              className={`${styles.perSetToggleBtn} ${styles.bodyWeightToggleBtn}`}
                              onClick={() => setEntryUseBodyWeight(i, true)}
                              title="Use my body weight — always your most recent weigh-in"
                            >BW</button>
                          </span>
                          )
                        )}
                      </td>
                      <td className={`${styles.logPerCell} ${editedCls('perArm')}`}>
                        <input type="checkbox" checked={entry.perArm} onChange={e => updateEntry(i, 'perArm', e.target.checked)} title="Per arm/leg — total doubles the weight" />
                      </td>
                      <td className={styles.logTotalCell}>{total > 0 ? lbToUnitNum(total, weightUnit) : ''}</td>
                      <td className={styles.logRemoveCell}>
                        {entries.length > 1 && (
                          <button className={styles.logRemoveBtn} onClick={() => removeEntry(i)} title="Remove row">×</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className={styles.actions}>
            <button className={styles.addExerciseBtn} onClick={addEntry}>+ Add Exercise</button>
            <button className={styles.saveBtn} onClick={saveWorkout}>Save Workout</button>
          </div>

          {pickerIdx != null && entries[pickerIdx] && (
            <GroupExercisePicker
              initialGroup={entries[pickerIdx].group}
              initialType={exerciseTypeForName(entries[pickerIdx].exercise)}
              exercisesForGroup={exercisesForGroup}
              groupsForType={groupsForType}
              addExerciseToLibrary={addExerciseToLibrary}
              existingNames={visibleExerciseNames}
              loggedOnly={loggedOnlyExercises}
              onPick={(group, exercise) => {
                setEntries(prev => prev.map((e, i) => i === pickerIdx
                  ? enrichEntry({ ...e, group, exercise })
                  : e,
                ));
                setPickerIdx(null);
              }}
              onClose={() => {
                // If the user bailed without picking and the row is still
                // empty, drop it so we don't litter the table with blanks —
                // but only if there are other rows to keep.
                setEntries(prev => {
                  const target = prev[pickerIdx];
                  if (target && !target.group && !target.exercise && prev.length > 1) {
                    return prev.filter((_, i) => i !== pickerIdx);
                  }
                  return prev;
                });
                setPickerIdx(null);
              }}
            />
          )}
        </div>
      )}

      {viewMode === 'history' && (
        <div className={styles.historySection}>
          <div className={styles.filterRow}>
            <input
              type="date"
              className={styles.dateInput}
              value={historyStartDate}
              onChange={e => setHistoryStartDate(e.target.value)}
              aria-label="Start date"
            />
            <span className={styles.dateSep}>–</span>
            <input
              type="date"
              className={styles.dateInput}
              value={historyEndDate}
              onChange={e => setHistoryEndDate(e.target.value)}
              aria-label="End date"
            />
            <input
              type="text"
              list="historyGymOptions"
              className={styles.groupSelect}
              placeholder="All Locations"
              value={historyGym}
              onChange={e => setHistoryGym(e.target.value)}
              aria-label="Filter by location"
            />
            <datalist id="historyGymOptions">
              {historyGyms.map(g => <option key={g} value={g} />)}
            </datalist>
            <select className={styles.groupSelect} value={historyGroup} onChange={e => setHistoryGroup(e.target.value)}>
              <option value="">All Groups</option>
              {allMuscleGroups.map(g => <option key={g} value={g}>{g}</option>)}
            </select>
            <select className={styles.groupSelect} value={historyExercise} onChange={e => setHistoryExercise(e.target.value)}>
              <option value="">All Exercises</option>
              {historyExercises.map(ex => <option key={ex} value={ex}>{ex}</option>)}
            </select>
            {hasActiveHistoryFilters && (
              <button className={styles.clearBtn} onClick={clearHistoryFilters}>Clear</button>
            )}
            <button
              className={styles.clearBtn}
              onClick={exportHistory}
              title="Download a .csv file (opens in Excel) of the currently filtered history"
            >Export</button>
            <div className={styles.colMenuWrap} ref={historyColMenuRef}>
              <button
                className={styles.clearBtn}
                onClick={() => setHistoryColMenuOpen(o => !o)}
                title="Choose which columns to show — drag a column's right edge to resize it"
                type="button"
              >
                Columns{historyHiddenCols.length > 0 ? ` (${visibleHistoryCols.length}/${HISTORY_COLUMN_DEFS.length})` : ''} ▾
              </button>
              {historyColMenuOpen && (
                <div className={styles.colMenu}>
                  <div className={styles.colMenuHint}>Drag a column&apos;s right edge to resize it.</div>
                  {HISTORY_COLUMN_DEFS.map(c => (
                    <label key={c.id} className={styles.colMenuItem}>
                      <input
                        type="checkbox"
                        checked={historyColVisible(c.id)}
                        onChange={() => toggleHistoryCol(c.id)}
                      />
                      <span>{c.label}</span>
                    </label>
                  ))}
                  <div className={styles.colMenuActions}>
                    <button type="button" className={styles.colMenuBtn} onClick={() => setHistoryHiddenCols([])}>Show all</button>
                    <button
                      type="button"
                      className={styles.colMenuBtn}
                      onClick={() => setHistoryColWidths(
                        HISTORY_COLUMN_DEFS.reduce((acc, c) => { acc[c.id] = c.default; return acc; }, {}),
                      )}
                    >Reset widths</button>
                  </div>
                </div>
              )}
            </div>
            <span className={styles.historyCount}>{filteredHistory.length} workouts</span>
          </div>
          {filteredHistory.length === 0 ? (
            <div className={styles.empty}>No workouts logged yet</div>
          ) : (() => {
            // Flatten workouts → one row per exercise, preserving the
            // original entry index inside w.entries so inline-edit
            // handlers can mutate the right slot even when the visible
            // list is filtered by group.
            const cs = historyColSearch;
            const colInc = (val, term) => !term || String(val ?? '').toLowerCase().includes(term.trim().toLowerCase());
            const flatRows = [];
            for (const w of filteredHistory) {
              // Workout-level column searches (date/location/type).
              if (!colInc(w.date, cs.date) || !colInc(w.gym, cs.location) || !colInc(w.workoutType, cs.type)) continue;
              const visible = (w.entries || [])
                .map((e, originalIdx) => ({ e, originalIdx }))
                .filter(({ e }) =>
                  (!historyGroup || e.group === historyGroup) &&
                  (!historyExercise || e.exercise === historyExercise) &&
                  // Entry-level column searches (weight matched on the displayed unit).
                  colInc(e.group, cs.group) &&
                  colInc(e.exercise, cs.exercise) &&
                  colInc(e.notes, cs.notes) &&
                  colInc(lbToUnitStr(e.weight, weightUnit), cs.weight)
                );
              visible.forEach(({ e, originalIdx }, idx) => {
                flatRows.push({ w, e, originalIdx, isFirstOfDay: idx === 0, dayCount: visible.length });
              });
              // A sauna-only day has no exercise rows — surface it as a single
              // "🧖 Sauna day" row so it's visible + deletable. Skip when an
              // entry-level filter is active (it has no exercises to match).
              const entryFilterActive = historyGroup || historyExercise || cs.group || cs.exercise || cs.notes || cs.weight;
              if (visible.length === 0 && w.sauna && !entryFilterActive) {
                flatRows.push({ w, e: null, originalIdx: -1, isFirstOfDay: true, dayCount: 1, saunaOnly: true });
              }
            }
            // Only the window is rendered. Export and the "N workouts" count
            // still cover the whole filtered set — this caps DOM, not data.
            const shownRows = flatRows.slice(0, historyRowLimit);
            const moreRows = flatRows.length - shownRows.length;
            const visibleKeys = shownRows.map(({ w, originalIdx }) => rowKey(workoutKey(w), originalIdx));
            const visibleSelectedCount = visibleKeys.reduce((n, k) => n + (selectedRows.has(k) ? 1 : 0), 0);
            const allVisibleSelected = visibleKeys.length > 0 && visibleSelectedCount === visibleKeys.length;
            const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;
            return (
              <div className={styles.logTableWrap}>
                {selectedRows.size > 0 && (
                  <div className={styles.bulkBar}>
                    <span className={styles.bulkCount}>{selectedRows.size} selected</span>
                    <select
                      className={styles.bulkSelect}
                      value=""
                      onChange={ev => { if (ev.target.value) bulkUpdateField('group', ev.target.value); }}
                    >
                      <option value="">Set group…</option>
                      {allMuscleGroups.map(g => <option key={g} value={g}>{g}</option>)}
                    </select>
                    <select
                      className={styles.bulkSelect}
                      value=""
                      onChange={ev => { if (ev.target.value) bulkUpdateField('exercise', ev.target.value); }}
                    >
                      <option value="">Set exercise…</option>
                      {(() => {
                        // Aggregate every group's visible list (defaults + customs - hidden)
                        // so bulk-edit choices match the mobile picker exactly.
                        const all = new Set();
                        for (const g of allMuscleGroups) {
                          for (const ex of exercisesForGroup(g)) all.add(ex);
                        }
                        return Array.from(all)
                          .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
                          .map(ex => <option key={ex} value={ex}>{ex}</option>);
                      })()}
                    </select>
                    <input
                      type="text"
                      className={styles.bulkInput}
                      placeholder="Rename exercise to…"
                      value={bulkRenameInput}
                      onChange={ev => setBulkRenameInput(ev.target.value)}
                      onKeyDown={ev => { if (ev.key === 'Enter' && bulkRenameInput.trim()) bulkRenameExercise(bulkRenameInput); }}
                      title="Rename the selected exercise everywhere: all logged workouts + your exercise library"
                    />
                    <button
                      className={styles.bulkApplyBtn}
                      disabled={!bulkRenameInput.trim()}
                      onClick={() => bulkRenameExercise(bulkRenameInput)}
                      title="Rename everywhere"
                    >Rename</button>
                    <select
                      className={styles.bulkSelect}
                      value=""
                      onChange={ev => { if (ev.target.value) bulkSetGym(ev.target.value); }}
                    >
                      <option value="">Set location…</option>
                      {gyms.map(g => <option key={g} value={g}>{g}</option>)}
                    </select>
                    <input
                      type="number"
                      className={styles.bulkInput}
                      placeholder={`Weight (${weightUnit})`}
                      value={bulkWeightInput}
                      onChange={ev => setBulkWeightInput(ev.target.value)}
                      onKeyDown={ev => {
                        if (ev.key === 'Enter' && bulkWeightInput !== '') {
                          bulkUpdateField('weight', unitToLbStr(bulkWeightInput, weightUnit));
                          setBulkWeightInput('');
                        }
                      }}
                    />
                    <button
                      className={styles.bulkApplyBtn}
                      disabled={bulkWeightInput === ''}
                      onClick={() => { bulkUpdateField('weight', unitToLbStr(bulkWeightInput, weightUnit)); setBulkWeightInput(''); }}
                    >Apply weight</button>
                    <input
                      type="text"
                      className={styles.bulkInput}
                      placeholder="Notes"
                      value={bulkNotesInput}
                      onChange={ev => setBulkNotesInput(ev.target.value)}
                      onKeyDown={ev => {
                        if (ev.key === 'Enter') {
                          bulkUpdateField('notes', bulkNotesInput);
                          setBulkNotesInput('');
                        }
                      }}
                    />
                    <button
                      className={styles.bulkApplyBtn}
                      onClick={() => { bulkUpdateField('notes', bulkNotesInput); setBulkNotesInput(''); }}
                    >Apply notes</button>
                    <button className={styles.bulkPerBtn} onClick={() => bulkUpdateField('perArm', true)} title="Mark as per arm/leg">Per arm/leg ✓</button>
                    <button className={styles.bulkPerBtn} onClick={() => bulkUpdateField('perArm', false)} title="Unmark per arm/leg">Per arm/leg ✗</button>
                    <button className={styles.bulkDeleteBtn} onClick={bulkDeleteSelected}>Delete</button>
                    <button className={styles.bulkClearBtn} onClick={clearSelectedRows}>Clear</button>
                  </div>
                )}
                <table
                  className={styles.logTable}
                  style={{ width: historyTableWidth, minWidth: 0, tableLayout: 'fixed' }}
                >
                  <colgroup>
                    {visibleHistoryCols.map(c => (
                      <col key={c.id} style={{ width: historyColWidths[c.id] }} />
                    ))}
                  </colgroup>
                  <thead>
                    <tr>
                      {historyTh('select', (
                        <input
                          type="checkbox"
                          aria-label="Select all visible"
                          checked={allVisibleSelected}
                          ref={el => { if (el) el.indeterminate = someVisibleSelected; }}
                          onChange={() => setVisibleRowsSelected(visibleKeys, !allVisibleSelected)}
                        />
                      ))}
                      {historyTh('date', 'Date')}
                      {historyTh('location', 'Location')}
                      {historyTh('type', 'Type')}
                      {historyTh('group', 'Group')}
                      {historyTh('exercise', 'Exercise')}
                      {historyTh('notes', 'Notes')}
                      {historyTh('s1', 'S1', { title: 'Set 1 reps' })}
                      {historyTh('s2', 'S2')}
                      {historyTh('s3', 'S3')}
                      {historyTh('s4', 'S4')}
                      {historyTh('weight', `Weight (${weightUnit})`)}
                      {historyTh('per', 'Per leg/arm', { title: 'Per leg/arm' })}
                      {historyTh('total', 'Total')}
                      {historyTh('remove', '')}
                    </tr>
                    <tr className={styles.historySearchRow}>
                      {HISTORY_COLUMN_DEFS.filter(c => historyColVisible(c.id)).map(c => {
                        const searchable = ['date', 'location', 'type', 'group', 'exercise', 'notes', 'weight'].includes(c.id);
                        return (
                          <th key={c.id} className={styles[c.cls]}>
                            {searchable && (
                              <input
                                type="text"
                                className={styles.historySearchInput}
                                placeholder="Search…"
                                value={historyColSearch[c.id]}
                                onChange={ev => setHistoryColSearch(s => ({ ...s, [c.id]: ev.target.value }))}
                                aria-label={`Search ${c.id}`}
                              />
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {shownRows.map(({ w, e, originalIdx, isFirstOfDay, dayCount, saunaOnly }, ri) => {
                      // Sauna-only day: one compact row, no exercise cells.
                      if (saunaOnly) {
                        const wk = workoutKey(w);
                        // The filler cell has to span exactly the visible
                        // exercise columns, or a hidden column shifts the row.
                        const saunaSpan = visibleHistoryCols
                          .filter(c => !['select', 'date', 'location', 'type'].includes(c.id)).length;
                        return (
                          <tr key={`${wk}-sauna`} className={styles.historyRowDayStart}>
                            {historyColVisible('select') && <td className={styles.logSelectCell} />}
                            {historyColVisible('date') && (
                              <td className={styles.historyMetaCell} style={metaCellBorder('date')}>
                                <input
                                  type="date"
                                  className={styles.historyDateInput}
                                  value={w.date}
                                  onChange={ev => setHistoryDate(wk, ev.target.value)}
                                  title="Edit date"
                                />
                                <button
                                  className={styles.historyDeleteDayBtn}
                                  onClick={() => deleteHistoryDay(wk)}
                                  title={`Delete the ${w.date} sauna day`}
                                  type="button"
                                >Delete day</button>
                              </td>
                            )}
                            {historyColVisible('location') && (
                              <td className={styles.historyMetaCell} style={metaCellBorder('location')}>
                                <select
                                  className={styles.historyGymSelect}
                                  style={{ marginTop: 0 }}
                                  value={w.gym || ''}
                                  onChange={ev => setHistoryGymForDate(wk, ev.target.value)}
                                  title="Edit location"
                                >
                                  {w.gym && !gyms.includes(w.gym) && <option value={w.gym}>{w.gym}</option>}
                                  {gyms.map(g => <option key={g} value={g}>{g}</option>)}
                                </select>
                              </td>
                            )}
                            {historyColVisible('type') && (
                              <td className={styles.historyMetaCell} style={metaCellBorder('type')}>
                                <select
                                  className={styles.historyTypeSelect}
                                  style={{ marginTop: 0 }}
                                  value={w.workoutType || ''}
                                  onChange={ev => setHistoryWorkoutType(wk, ev.target.value)}
                                  title="Tag this workout's type"
                                >
                                  <option value="">No type</option>
                                  {workoutTypes.map(t => <option key={t} value={t}>{t}</option>)}
                                </select>
                              </td>
                            )}
                            {saunaSpan > 0 && (
                              <td colSpan={saunaSpan} className={styles.saunaOnlyCell}>🧖 Sauna day</td>
                            )}
                          </tr>
                        );
                      }
                      const setsArr = Array.isArray(e.sets) ? e.sets : (e.sets ? Object.values(e.sets) : []);
                      const setVals = [0, 1, 2, 3].map(si => {
                        const v = setsArr[si];
                        return v == null ? '' : String(v);
                      });
                      const setWeightsArr = Array.isArray(e.setWeights) ? e.setWeights : [];
                      const setWeightVals = [0, 1, 2, 3].map(si => {
                        const v = setWeightsArr[si];
                        return v == null ? '' : String(v);
                      });
                      let baseWt = parseFloat(e.weight) || 0;
                      if (e.useSetWeights && setWeightsArr.length > 0) {
                        const nums = setWeightsArr.map(v => parseFloat(v || '')).filter(n => !isNaN(n));
                        if (nums.length > 0) baseWt = Math.max(...nums);
                      }
                      const total = e.perArm ? baseWt * 2 : baseWt;
                      const wk = workoutKey(w);
                      const rk = rowKey(wk, originalIdx);
                      const isSelected = selectedRows.has(rk);
                      return (
                        <tr
                          key={`${wk}-${originalIdx}`}
                          className={`${isFirstOfDay ? styles.historyRowDayStart : ''} ${w.deload ? styles.historyRowDeload : ''} ${isSelected ? styles.historyRowSelected : ''}`.replace(/\s+/g, ' ').trim() || undefined}
                        >
                          {historyColVisible('select') && (
                            <td className={styles.logSelectCell}>
                              <input
                                type="checkbox"
                                aria-label="Select row"
                                checked={isSelected}
                                onChange={() => toggleRowSelected(wk, originalIdx)}
                              />
                            </td>
                          )}
                          {/* Date / Location / Type repeat on every exercise row
                              (each edits THIS workout). Delete shows once per
                              workout block to avoid clutter. */}
                          {historyColVisible('date') && (
                            <td className={styles.historyMetaCell} style={metaCellBorder('date')}>
                              <input
                                type="date"
                                className={styles.historyDateInput}
                                value={w.date}
                                onChange={ev => setHistoryDate(wk, ev.target.value)}
                                title="Edit date"
                              />
                              {isFirstOfDay && w.sauna && (
                                <span className={styles.historySaunaBadge} title="Sauna logged this day">🧖</span>
                              )}
                              {isFirstOfDay && (
                                <button
                                  className={styles.historyDeleteDayBtn}
                                  onClick={() => deleteHistoryDay(wk)}
                                  title={`Delete the ${w.date} workout`}
                                  type="button"
                                >Delete day</button>
                              )}
                            </td>
                          )}
                          {historyColVisible('location') && (
                            <td className={styles.historyMetaCell} style={metaCellBorder('location')}>
                              <LazyOptionSelect
                                className={styles.historyGymSelect}
                                style={{ marginTop: 0 }}
                                value={w.gym || ''}
                                options={gyms}
                                onChange={ev => setHistoryGymForDate(wk, ev.target.value)}
                                title="Edit location"
                              />
                            </td>
                          )}
                          {historyColVisible('type') && (
                            <td className={styles.historyMetaCell} style={metaCellBorder('type')}>
                              <LazyOptionSelect
                                className={styles.historyTypeSelect}
                                style={{ marginTop: 0 }}
                                value={w.workoutType || ''}
                                options={workoutTypes}
                                placeholder="No type"
                                onChange={ev => setHistoryWorkoutType(wk, ev.target.value)}
                                title="Tag this workout's type"
                              />
                            </td>
                          )}
                          {historyColVisible('group') && (
                            <td>
                              <LazyOptionSelect
                                className={`${styles.logCell} ${styles.logGroupSelect}`}
                                value={e.group || ''}
                                options={allMuscleGroups}
                                placeholder="—"
                                onChange={ev => updateHistoryField(wk, originalIdx, 'group', ev.target.value)}
                              />
                            </td>
                          )}
                          {historyColVisible('exercise') && (
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <LazyOptionSelect
                                  className={`${styles.logCell} ${styles.logExerciseSelect}`}
                                  style={{ flex: 1, minWidth: 0 }}
                                  value={e.exercise || ''}
                                  options={e.group ? exercisesForGroup(e.group) : EMPTY_OPTIONS}
                                  placeholder="—"
                                  onChange={ev => updateHistoryField(wk, originalIdx, 'exercise', ev.target.value)}
                                  disabled={!e.group}
                                />
                                {ouraLinkButton(w.date, e)}
                              </div>
                            </td>
                          )}
                          {historyColVisible('notes') && (
                            <td>
                              <input
                                className={styles.logCell}
                                type="text"
                                value={e.notes || ''}
                                onChange={ev => updateHistoryField(wk, originalIdx, 'notes', ev.target.value)}
                              />
                            </td>
                          )}
                          {setVals.map((reps, si) => {
                            if (!historyColVisible(`s${si + 1}`)) return null;
                            const done = !!(e.setDone || [])[si];
                            const pain = setPainFor(e, si);
                            return (
                              <td
                                key={si}
                                className={setCellClass(done, pain)}
                                onClick={() => toggleHistorySetDone(wk, originalIdx, si)}
                                title={done ? 'Click to un-mark this set' : 'Click to mark this set complete'}
                              >
                                <div className={styles.logSetCellInner}>
                                  <input
                                    className={`${styles.logCell} ${styles.logSetInput}`}
                                    type="text"
                                    inputMode="text"
                                    value={reps}
                                    onChange={ev => updateHistorySetField(wk, originalIdx, si, ev.target.value)}
                                    onClick={ev => ev.stopPropagation()}
                                    title="Reps (12), seconds (30s), minutes (2m), hours (1h), or m:ss (1:30)"
                                  />
                                  <button
                                    type="button"
                                    className={`${styles.setDoneBtn} ${done ? styles.setDoneBtnOn : ''}`}
                                    onClick={ev => { ev.stopPropagation(); toggleHistorySetDone(wk, originalIdx, si); }}
                                    aria-pressed={done}
                                    aria-label={`Set ${si + 1} complete`}
                                    title={done ? 'Mark this set not done' : 'Mark this set complete'}
                                  >✓</button>
                                  {painButton({ wkey: wk, originalIdx }, si, pain, e.exercise)}
                                </div>
                                {e.useSetWeights && (
                                  <WeightInput
                                    className={`${styles.logCell} ${styles.logSetWeightInput}`}
                                    valueLb={setWeightVals[si]}
                                    unit={weightUnit}
                                    onCommitLb={v => updateHistorySetWeight(wk, originalIdx, si, v)}
                                    onClick={ev => ev.stopPropagation()}
                                    title={`Set ${si + 1} weight`}
                                  />
                                )}
                              </td>
                            );
                          })}
                          {historyColVisible('weight') && (
                            <td>
                              {e.useSetWeights ? (
                                <button
                                  type="button"
                                  className={`${styles.logCell} ${styles.logWeightInput} ${styles.perSetBadge}`}
                                  onClick={() => setHistoryUseSetWeights(wk, originalIdx, false)}
                                  title="Switch back to a single weight for all sets"
                                >
                                  PER SET
                                </button>
                              ) : (
                                <span className={styles.weightCellWrap}>
                                  <WeightInput
                                    className={`${styles.logCell} ${styles.logWeightInput}`}
                                    valueLb={e.weight ?? ''}
                                    unit={weightUnit}
                                    onCommitLb={v => updateHistoryField(wk, originalIdx, 'weight', v)}
                                    placeholder=""
                                  />
                                  <button
                                    type="button"
                                    className={styles.perSetToggleBtn}
                                    onClick={() => setHistoryUseSetWeights(wk, originalIdx, true)}
                                    title="Use a different weight per set"
                                  >↕</button>
                                </span>
                              )}
                            </td>
                          )}
                          {historyColVisible('per') && (
                            <td className={styles.logPerCell}>
                              <input
                                type="checkbox"
                                checked={!!e.perArm}
                                onChange={ev => updateHistoryField(wk, originalIdx, 'perArm', ev.target.checked)}
                                title="Per arm/leg — total doubles the weight"
                              />
                            </td>
                          )}
                          {historyColVisible('total') && (
                            <td className={styles.logTotalCell}>{total > 0 ? lbToUnitNum(total, weightUnit) : ''}</td>
                          )}
                          {historyColVisible('remove') && (
                            <td className={styles.logRemoveCell}>
                              <button
                                className={styles.logRemoveBtn}
                                onClick={() => deleteHistoryEntry(wk, originalIdx)}
                                title="Delete this exercise"
                                type="button"
                              >×</button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {moreRows > 0 && (
                  <div className={styles.historyMore} ref={historySentinelRef}>
                    <span className={styles.historyMoreCount}>
                      Showing {shownRows.length.toLocaleString()} of {flatRows.length.toLocaleString()} rows
                    </span>
                    <button
                      type="button"
                      className={styles.clearBtn}
                      onClick={() => setHistoryRowLimit(n => n + HISTORY_ROW_PAGE)}
                    >Show {Math.min(HISTORY_ROW_PAGE, moreRows).toLocaleString()} more</button>
                    <button
                      type="button"
                      className={styles.clearBtn}
                      onClick={() => setHistoryRowLimit(flatRows.length)}
                      title="Renders every matching row — slow on a long log"
                    >Show all {flatRows.length.toLocaleString()}</button>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {viewMode === 'calendar' && (
        <WorkoutCalendarView workouts={workouts} user={user} typeCategories={workoutTypeCategories} stretchRoutineNames={stretchRoutineNames} />
      )}

      {viewMode === 'charts' && (() => {
        const groupNames = Object.keys(chartGroupSource).sort();
        const usingLibrary = Object.keys(libraryByGroup).length > 0;
        const leftMeta = CHART_METRICS[chartLeftMetric];
        const rightMeta = CHART_METRICS[chartRightMetric];
        const fmtDelta = (v, pct) => `${v > 0 ? '+' : ''}${v.toFixed(1)} (${pct === 0 ? '0%' : `${pct > 0 ? '+' : ''}${(pct * 100).toFixed(0)}%`})`;

        // Renders title + chart + summary for a single exercise. Returns
        // an empty-state element if the exercise has too little history.
        function renderChartContent(exercise, precomputedData) {
          if (!exercise) return <div className={styles.chartCardEmpty}>Pick a group + exercise</div>;
          const data = precomputedData || buildChartData(exercise);
          if (data.length === 0) return <div className={styles.chartCardEmpty}>No sessions logged for {exercise}</div>;
          if (data.length < 2) return <div className={styles.chartCardEmpty}>Need 2+ sessions to chart {exercise}</div>;
          // Goal lines only for metrics a Galpin goal applies to (weight → +3%,
          // total reps → +10%); the same metric on both axes gets one line.
          const leftRate = galpinGoals ? galpinRateFor(leftMeta.field) : null;
          const rightRate = galpinGoals && rightMeta.field !== leftMeta.field ? galpinRateFor(rightMeta.field) : null;
          let dataT = withTrend(data, rightMeta.field);
          if (leftRate != null) dataT = withGalpinGoal(dataT, leftMeta.field, leftRate, 'goalL');
          if (rightRate != null) dataT = withGalpinGoal(dataT, rightMeta.field, rightRate, 'goalR');
          const goalColor = rate => (rate === GALPIN_WEIGHT_PCT ? '#16a34a' : '#db2777');
          const goalText = (meta, rate, v) => `Galpin goal (+${Math.round(rate * 100)}%/wk): ${meta.isWeight ? lbToUnitNum(v, weightUnit) : v}`;
          // The first→last summary reads the sessions the trend counts. An away
          // day is still plotted, but opening or closing on one would report a
          // swing the chart itself marks as not comparable.
          const counted = data.filter(d => !d.offsite);
          const ends = counted.length >= 2 ? counted : data;
          const first = ends[0];
          const last = ends[ends.length - 1];
          const ld = last[leftMeta.field] - first[leftMeta.field];
          const rd = last[rightMeta.field] - first[rightMeta.field];
          const lPct = first[leftMeta.field] ? ld / first[leftMeta.field] : 0;
          const rPct = first[rightMeta.field] ? rd / first[rightMeta.field] : 0;
          // When the series spans more than one calendar year, label the x-axis
          // with the 2-digit year at each year boundary instead of month/day
          // (which repeats every year and is ambiguous across years).
          const chartYears = [...new Set(data.map(p => (p.date || '').slice(0, 4)).filter(Boolean))];
          const multiYear = chartYears.length > 1;
          const yearTicks = multiYear
            ? (() => {
                const seen = new Set();
                const ticks = [];
                for (const p of data) {
                  const y = (p.date || '').slice(0, 4);
                  if (y && !seen.has(y)) { seen.add(y); ticks.push(p.date); }
                }
                return ticks;
              })()
            : undefined;
          // Name the places behind the grey dots, so a marked session explains
          // itself rather than looking like a rendering glitch.
          const awayNames = [...new Set(data.filter(d => d.offsite).map(d => d.offsite))];
          return (
            <>
              <div className={styles.chartCardTitle}>{exercise}</div>
              {awayNames.length > 0 && (
                <div
                  className={styles.chartCardNote}
                  title="A location you've only trained this lift at once or twice uses different equipment, so its weights aren't comparable. Those sessions are shown as grey dots and left out of the trend line."
                >
                  <span style={{ display: 'inline-block', width: 6, height: 6, background: '#9ca3af', borderRadius: '50%', marginRight: 4, verticalAlign: '-1px' }} />
                  {awayNames.join(', ')} · different location, not in the trend
                </div>
              )}
              <div className={styles.chartCardChart}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={dataT}
                    margin={{ top: 12, right: 36, left: 4, bottom: 8 }}
                    onClick={e => {
                      const d = e?.activePayload?.[0]?.payload?.date;
                      if (d) setChartEdit({ date: d, exercise });
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 11, fill: '#6b7280' }}
                      ticks={multiYear ? yearTicks : undefined}
                      tickFormatter={d => {
                        if (!d) return '';
                        const [y, m, dd] = d.split('-');
                        if (multiYear) return `'${y.slice(2)}`;
                        return `${parseInt(m)}/${parseInt(dd)}`;
                      }}
                      minTickGap={28}
                      height={24}
                    />
                    <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#dc2626' }} axisLine={false} tickLine={false} width={36} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#3B6B9C' }} axisLine={false} tickLine={false} width={36} />
                    <Tooltip content={({ active, payload, label }) => {
                      if (!active || !payload?.length) return null;
                      const d = payload[0].payload;
                      return (
                        <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 6, padding: '0.5rem 0.7rem', fontSize: '0.82rem', boxShadow: '0 2px 8px rgba(0,0,0,0.1)' }}>
                          <div style={{ fontWeight: 700, marginBottom: 2 }}>{formatDate(label)}</div>
                          <div style={{ color: '#dc2626' }}>{leftMeta.label}{leftMeta.isWeight ? ` (${weightUnit})` : ''}: {leftMeta.isWeight ? lbToUnitNum(d[leftMeta.field], weightUnit) : d[leftMeta.field]}</div>
                          <div style={{ color: '#3B6B9C' }}>{rightMeta.label}{rightMeta.isWeight ? ` (${weightUnit})` : ''}: {rightMeta.isWeight ? lbToUnitNum(d[rightMeta.field], weightUnit) : d[rightMeta.field]}</div>
                          {leftRate != null && d.goalL != null && <div style={{ color: goalColor(leftRate) }}>{goalText(leftMeta, leftRate, d.goalL)}</div>}
                          {rightRate != null && d.goalR != null && <div style={{ color: goalColor(rightRate) }}>{goalText(rightMeta, rightRate, d.goalR)}</div>}
                          {d.offsite && <div style={{ color: '#6b7280', fontWeight: 600, marginTop: 2 }}>At {d.offsite}, not in the trend</div>}
                        </div>
                      );
                    }} />
                    <Area yAxisId="left" type="stepAfter" dataKey={leftMeta.field} stroke="#dc2626" strokeWidth={2} fill="#fca5a5" fillOpacity={0.45} dot={awayDot} activeDot={{ r: 4 }} isAnimationActive={false} />
                    <Area yAxisId="right" type="stepAfter" dataKey={rightMeta.field} stroke="#3B6B9C" strokeWidth={2} fill="#bfdbfe" fillOpacity={0.45} dot={awayDot} activeDot={{ r: 4 }} isAnimationActive={false} />
                    <Line yAxisId="right" type="linear" dataKey="trend" stroke="#3B6B9C" strokeWidth={1.25} strokeOpacity={0.6} strokeDasharray="4 3" dot={false} activeDot={false} legendType="none" isAnimationActive={false} />
                    {leftRate != null && <Line yAxisId="left" type="stepAfter" dataKey="goalL" stroke={goalColor(leftRate)} strokeWidth={2} strokeDasharray="7 4" dot={false} activeDot={false} connectNulls={false} legendType="none" isAnimationActive={false} />}
                    {rightRate != null && <Line yAxisId="right" type="stepAfter" dataKey="goalR" stroke={goalColor(rightRate)} strokeWidth={2} strokeDasharray="7 4" dot={false} activeDot={false} connectNulls={false} legendType="none" isAnimationActive={false} />}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className={styles.chartCardSummary}>
                <span className={styles.chartCardSessions}>{data.length} sessions</span>
                <span style={{ color: '#dc2626' }}>{leftMeta.isWeight ? lbToUnitNum(first[leftMeta.field], weightUnit) : first[leftMeta.field]}→{leftMeta.isWeight ? lbToUnitNum(last[leftMeta.field], weightUnit) : last[leftMeta.field]}{ld !== 0 ? ` ${fmtDelta(leftMeta.isWeight ? lbToUnitNum(ld, weightUnit) : ld, lPct)}` : ''}</span>
                <span style={{ color: '#3B6B9C' }}>{rightMeta.isWeight ? lbToUnitNum(first[rightMeta.field], weightUnit) : first[rightMeta.field]}→{rightMeta.isWeight ? lbToUnitNum(last[rightMeta.field], weightUnit) : last[rightMeta.field]}{rd !== 0 ? ` ${fmtDelta(rightMeta.isWeight ? lbToUnitNum(rd, weightUnit) : rd, rPct)}` : ''}</span>
              </div>
            </>
          );
        }

        // Build the list of exercises to render in group view: every
        // library entry in the chosen group that has ≥1 session, sorted
        // by session count so the busiest exercises render first.
        const groupViewExercises = chartView !== 'custom'
          ? (chartGroupSource[chartView] || [])
              .filter(ex => !isWarmUp(ex))
              .map(ex => ({ exercise: ex, count: (exerciseHistoryByName[ex.trim().toLowerCase()] || []).length }))
              .filter(x => x.count >= 1)
              .sort((a, b) => b.count - a.count)
          : [];

        // Aggregate every exercise in a group into one series, bucketed by
        // session date. Reps + weight are summed across exercises (total reps
        // / total working load that day), maxes take the group max, and
        // avgReps is averaged across contributing exercises.
        function buildAggregateChartData(group) {
          const exercises = (chartGroupSource[group] || []).filter(ex => !isWarmUp(ex));
          const byDate = {};
          for (const ex of exercises) {
            const history = exerciseHistoryByName[ex.trim().toLowerCase()] || [];
            // Per exercise, for the same reason the single-lift chart does it:
            // a one-off location is judged against that lift's own history, so
            // rolling a group up can't launder a hotel session into looking normal.
            const offsiteOf = offsiteMarker(history);
            for (const h of history) {
              const d = h.date;
              if (!byDate[d]) {
                byDate[d] = { totalReps: 0, totalWeight: 0, maxReps: 0, maxWeight: 0, avgRepsSum: 0, avgRepsCount: 0, away: '', home: false };
              }
              const b = byDate[d];
              const away = h.deload ? 'Deload' : offsiteOf(h.gym);
              if (away) { if (!b.away) b.away = away; } else b.home = true;
              const ar = Number(h.avgReps) || 0;
              b.totalReps += Number(h.totalReps) || 0;
              b.totalWeight += Number(h.totalWeight) || 0;
              b.maxReps = Math.max(b.maxReps, Number(h.maxReps) || 0);
              b.maxWeight = Math.max(b.maxWeight, Number(h.maxWeight) || 0);
              if (ar > 0) { b.avgRepsSum += ar; b.avgRepsCount += 1; }
            }
          }
          return Object.keys(byDate)
            .sort((a, b) => a.localeCompare(b))
            .map(date => {
              const b = byDate[date];
              return {
                date,
                avgReps: b.avgRepsCount ? Math.round((b.avgRepsSum / b.avgRepsCount) * 10) / 10 : 0,
                totalReps: b.totalReps,
                maxReps: b.maxReps,
                totalWeight: b.totalWeight,
                maxWeight: b.maxWeight,
                // Only a day that was ENTIRELY somewhere else is marked.
                offsite: !b.home && b.away ? b.away : undefined,
              };
            });
        }

        // For the "Fill 8 with most recent" buttons: ranks each library
        // exercise in the chosen group by the most recent log date.
        function fillSlotsFromGroup(group) {
          const exercises = chartGroupSource[group] || [];
          const ranked = exercises
            .filter(ex => !isWarmUp(ex))
            .map(ex => {
              const history = exerciseHistoryByName[ex.trim().toLowerCase()] || [];
              let lastDate = '';
              for (const h of history) if (h.date > lastDate) lastDate = h.date;
              return { exercise: ex, lastDate };
            })
            .filter(x => x.lastDate)
            .sort((a, b) => b.lastDate.localeCompare(a.lastDate));
          const next = Array.from({ length: NUM_CHART_SLOTS }, (_, i) => {
            const it = ranked[i];
            return it ? { group, exercise: it.exercise } : { group: '', exercise: '' };
          });
          setChartSlots(next);
          try { localStorage.setItem('sunday-chart-slots', JSON.stringify(next)); } catch {}
        }

        // Add a searched exercise's chart. Snap to the real (case-correct) name
        // if it matches a logged exercise; ignore blanks/duplicates.
        function addSearchedExercise(val) {
          const v = (val || '').trim();
          if (!v) return;
          const match = allExerciseNames.find(n => n.toLowerCase() === v.toLowerCase()) || v;
          setSearchedChartExercises(prev =>
            prev.some(x => x.toLowerCase() === match.toLowerCase()) ? prev : [...prev, match]);
          setChartSearchInput('');
        }

        // Strength ÷ bodyweight only means something with weigh-ins behind it.
        // With none, every point would be zero, so it isn't offered at all.
        const metricEntries = Object.entries(CHART_METRICS)
          .filter(([k]) => k !== 'e1rmPerBw' || weightLog.length > 0);

        return (
          <div className={styles.chartsSection}>
            <div className={styles.chartFilterRow}>
              <label className={styles.chartMetricLabel}>
                <span style={{ color: '#dc2626' }}>● Left axis</span>
                <select
                  className={styles.chartMetricSelect}
                  value={chartLeftMetric}
                  onChange={e => setChartLeftMetric(e.target.value)}
                >
                  {metricEntries.map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
                </select>
              </label>
              <label className={styles.chartMetricLabel}>
                <span style={{ color: '#3B6B9C' }}>● Right axis</span>
                <select
                  className={styles.chartMetricSelect}
                  value={chartRightMetric}
                  onChange={e => setChartRightMetric(e.target.value)}
                >
                  {metricEntries.map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
                </select>
              </label>
              <span className={styles.chartHint}>
                {groupNames.length === 0
                  ? 'Import your library or log workouts to populate charts.'
                  : `${usingLibrary ? 'Groups come from your library.' : ''}`}
              </span>
            </div>

            {/* Search any logged exercise by name and pin its chart. */}
            <div className={styles.chartSearchRow}>
              <input
                type="text"
                list="chartExerciseOptions"
                className={styles.chartSearchInput}
                placeholder="🔍 Search an exercise to chart…"
                value={chartSearchInput}
                onChange={e => setChartSearchInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addSearchedExercise(chartSearchInput); } }}
                aria-label="Search an exercise to chart"
              />
              <datalist id="chartExerciseOptions">
                {allExerciseNames.map(n => <option key={n} value={n} />)}
              </datalist>
              <button
                className={styles.chartAddBtn}
                onClick={() => addSearchedExercise(chartSearchInput)}
                disabled={!chartSearchInput.trim()}
              >Add chart</button>
            </div>
            {searchedChartExercises.length > 0 && (
              <div className={styles.chartGrid}>
                {searchedChartExercises.map(ex => (
                  <div key={ex} className={styles.chartCard}>
                    <button
                      className={styles.chartCardRemove}
                      title={`Remove ${ex}`}
                      aria-label={`Remove ${ex}`}
                      onClick={() => setSearchedChartExercises(prev => prev.filter(x => x !== ex))}
                    >×</button>
                    {renderChartContent(ex)}
                  </div>
                ))}
              </div>
            )}

            <div className={styles.chartViewRow}>
              <span className={styles.chartViewLabel}>View:</span>
              <button
                className={`${styles.chartViewBtn} ${chartView === 'custom' ? styles.chartViewBtnActive : ''}`}
                onClick={() => setChartView('custom')}
              >My {NUM_CHART_SLOTS}</button>
              {groupNames.length > 0 && (
                <button
                  className={`${styles.chartViewBtn} ${chartView === 'combined' ? styles.chartViewBtnActive : ''}`}
                  onClick={() => setChartView('combined')}
                >Combined</button>
              )}
              {groupNames.map(g => (
                <button
                  key={g}
                  className={`${styles.chartViewBtn} ${chartView === g ? styles.chartViewBtnActive : ''}`}
                  onClick={() => setChartView(g)}
                >All {g}</button>
              ))}
            </div>

            {chartView === 'custom' && groupNames.length > 0 && (
              <div className={styles.chartViewRow}>
                <span className={styles.chartViewLabel}>Fill {NUM_CHART_SLOTS} with most recent:</span>
                {groupNames.map(g => (
                  <button
                    key={g}
                    className={styles.chartViewBtn}
                    onClick={() => fillSlotsFromGroup(g)}
                  >{g}</button>
                ))}
              </div>
            )}

            {chartView === 'combined' ? (() => {
              // One aggregate ("All <group>") chart per group, side by side —
              // Legs / Push / Pull / etc. each summed across their exercises.
              const combinedGroups = groupNames
                .map(g => ({ group: g, data: buildAggregateChartData(g) }))
                .filter(({ data }) => data.length >= 2);
              if (combinedGroups.length === 0) {
                return <div className={styles.empty}>No groups with 2+ logged sessions to chart yet.</div>;
              }
              return (
                <div className={styles.chartGrid}>
                  {combinedGroups.map(({ group, data }) => (
                    <div key={group} className={styles.chartCard}>
                      {renderChartContent(`All ${group}`, data)}
                      <div className={styles.chartHint}>
                        Reps + weight summed across {(chartGroupSource[group] || []).filter(ex => !isWarmUp(ex)).length} {group} exercises per session.
                      </div>
                    </div>
                  ))}
                </div>
              );
            })() : chartView === 'custom' ? (
              <div className={styles.chartGrid}>
                {chartSlots.map((raw, idx) => {
                  // Last line of defence, and the one that catches a stretch
                  // tagged only in the library: the hydration check above runs
                  // before exerciseLibrary is loaded, so all it can do there is
                  // guess from the name. isStretchExercise resolves against the
                  // real tags, so a stretch clears its card as soon as the
                  // library lands rather than waiting for the next reload.
                  const slot = isStretchExercise(raw.exercise) ? { group: '', exercise: '' } : raw;
                  const exerciseOptions = slot.group ? (chartGroupSource[slot.group] || []) : [];
                  return (
                    <div key={idx} className={styles.chartCard}>
                      <div className={styles.chartCardSelectors}>
                        <select
                          className={styles.chartCardSelect}
                          value={slot.group}
                          onChange={e => setSlot(idx, { group: e.target.value, exercise: '' })}
                        >
                          <option value="">Group</option>
                          {groupNames.map(g => <option key={g} value={g}>{g}</option>)}
                        </select>
                        <select
                          className={styles.chartCardSelect}
                          value={slot.exercise}
                          onChange={e => setSlot(idx, { exercise: e.target.value })}
                          disabled={!slot.group}
                        >
                          <option value="">Exercise</option>
                          {exerciseOptions.filter(ex => !isWarmUp(ex)).map(ex => {
                            const n = (exerciseHistoryByName[ex.trim().toLowerCase()] || []).length;
                            return <option key={ex} value={ex}>{ex}{n > 0 ? ` (${n})` : ''}</option>;
                          })}
                        </select>
                      </div>
                      {renderChartContent(slot.exercise)}
                    </div>
                  );
                })}
              </div>
            ) : groupViewExercises.length === 0 ? (
              <div className={styles.empty}>
                No <strong>{chartView}</strong> exercises with logged sessions yet.
              </div>
            ) : (
              <>
                <div className={styles.chartViewRow}>
                  <span className={styles.chartViewLabel}>Show:</span>
                  <button
                    className={`${styles.chartViewBtn} ${chartGroupMode === 'each' ? styles.chartViewBtnActive : ''}`}
                    onClick={() => setChartGroupMode('each')}
                  >By exercise</button>
                  <button
                    className={`${styles.chartViewBtn} ${chartGroupMode === 'combined' ? styles.chartViewBtnActive : ''}`}
                    onClick={() => setChartGroupMode('combined')}
                  >Combined</button>
                </div>
                {chartGroupMode === 'combined' ? (
                  <div className={styles.chartGrid}>
                    <div className={styles.chartCard}>
                      {renderChartContent(`All ${chartView}`, buildAggregateChartData(chartView))}
                      <div className={styles.chartHint}>
                        Reps + weight summed across {groupViewExercises.length} {chartView} exercises per session.
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className={styles.chartGrid}>
                    {groupViewExercises.map(({ exercise }) => (
                      <div key={exercise} className={styles.chartCard}>
                        {renderChartContent(exercise)}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* Dr. Galpin's goals: overlay the weekly targets on every chart. */}
            <div className={styles.galpinRow}>
              <button
                type="button"
                className={`${styles.chartViewBtn} ${galpinGoals ? styles.chartViewBtnActive : ''}`}
                aria-pressed={galpinGoals}
                onClick={() => setGalpinGoals(v => !v)}
              >
                {galpinGoals ? "Hide Dr. Galpin's goals" : "Show Dr. Galpin's goals"}
              </button>
              <span className={styles.galpinNote}>
                Dashed goal lines: <span style={{ color: '#16a34a', fontWeight: 600 }}>weight +{GALPIN_WEIGHT_PCT * 100}% / week</span>
                {' '}(Weight, Max Weight, Est. 1RM) and <span style={{ color: '#db2777', fontWeight: 600 }}>volume +{GALPIN_VOLUME_PCT * 100}% / week</span>
                {' '}(Total Reps), each from your best in the last week you trained. Pick those metrics on an axis to see them.
              </span>
            </div>
          </div>
        );
      })()}

      {viewMode === 'body' && (
        <BodyHeatmap
          workouts={workouts}
          exerciseLibrary={exerciseLibrary}
          isStretch={isStretchExercise}
        />
      )}

      {viewMode === 'exercises' && (
        <ExerciseLibrary
          library={exerciseLibrary}
          sharedError={sharedLibraryError}
          onRenameExercise={renameExerciseFromLibrary}
          onChange={(next) => {
            // Diff to detect deletions so we can also drop the matching
            // customExercises entry — otherwise the snapshot backfill
            // (which promotes customExercises into exerciseLibrary) would
            // immediately resurrect anything the user just removed here.
            const nextNames = new Set(
              (next || [])
                .map(e => (e?.exercise || '').trim().toLowerCase())
                .filter(Boolean),
            );
            const removed = new Set(
              (exerciseLibrary || [])
                .map(e => (e?.exercise || '').trim().toLowerCase())
                .filter(n => n && !nextNames.has(n)),
            );
            commitLibrary(next);
            if (removed.size > 0 && user?.uid) {
              const trimmedCustom = (customExercises || []).filter(c => {
                const n = String(c?.name || '').trim().toLowerCase();
                return !(n && removed.has(n));
              });
              if (trimmedCustom.length !== (customExercises || []).length) {
                setCustomExercises(trimmedCustom);
                saveField(user.uid, 'customExercises', trimmedCustom).catch(() => {});
              }
            }
          }}
        />
      )}

      {viewMode === 'steps' && (
        <StepsTab user={user} />
      )}

      {viewMode === 'sleep' && (
        <SleepTab user={user} />
      )}

      {viewMode === 'progress' && (
        <ExerciseProgressTracker workouts={workouts} weightUnit={weightUnit} exerciseLibrary={exerciseLibrary} user={user} />
      )}

      {viewMode === 'weekly' && (
        <WeeklyOverload workouts={workouts} exerciseLibrary={exerciseLibrary} onSetKind={setWorkoutSetKind} onSetMechanic={setExerciseMechanic} />
      )}

      {viewMode === 'relative' && (
        <RelativeStrength workouts={workouts} weightUnit={weightUnit} exerciseLibrary={exerciseLibrary} />
      )}

      {viewMode === 'deload' && (
        <DeloadTab settings={deloadSettings} onChange={changeDeloadSettings} weightUnit={weightUnit} workouts={workouts} workoutTypes={workoutTypes} />
      )}

      {viewMode === 'stretch' && (
        <StretchRoutines
          routines={stretchRoutines}
          loading={!stretchLoaded}
          onChange={saveStretchRoutines}
          stretchOptions={stretchExerciseNames()}
          onLogRoutine={logStretchRoutine}
          goalRows={stretchGoalRows()}
          goalEntries={stretchGoalEntries()}
          goalMin={stretchGoalMin}
          onGoalMinChange={updateStretchGoalMin}
          romMeasurements={romMeasurements}
          romLoading={!romLoaded}
          onRomSave={saveRomMeasurement}
          onRomClear={clearRomMeasurementFor}
          workoutTypes={workoutTypes}
          habits={habits}
          defaultWorkoutType={STRETCH_DEFAULT_WORKOUT_TYPE}
          poseMuscles={stretchPoseMuscles}
        />
      )}

      {viewMode === 'stats' && (
        <div className={styles.statsSection}>
          <div className={styles.statCards}>
            <div className={styles.statCard}>
              <div className={styles.statValue}>{stats.totalWorkouts}</div>
              <div className={styles.statLabel}>Workouts (30d)</div>
            </div>
            <div className={styles.statCard}>
              <div className={styles.statValue}>{workouts.length}</div>
              <div className={styles.statLabel}>Total Workouts</div>
            </div>
          </div>

          <OverviewBarCharts user={user} workouts={workouts} />
        </div>
      )}

      {showImport && (
        <div
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 200, padding: '1rem',
          }}
          onClick={() => setShowImport(false)}
        >
          <div
            style={{
              background: 'var(--color-surface)', borderRadius: 12, padding: '1.25rem',
              width: '100%', maxWidth: 720, maxHeight: '85vh', overflow: 'auto',
              boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Import Workout CSV</h2>
              <button
                style={{ background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', color: 'var(--color-text-muted)' }}
                onClick={() => setShowImport(false)}
              >×</button>
            </div>
            <p style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', marginBottom: '0.75rem', lineHeight: 1.5 }}>
              Upload a <code>.csv</code> / <code>.tsv</code> file or paste below. Columns are auto-detected
              and adjustable in the mapping panel — recognized targets: <code style={{ fontSize: '0.78rem' }}>Date, Exercises, Group, Gym/Location, Notes, Rest Time, Set 1–4, Per Arm/Leg (number or Yes/No), Total Weight, Workout Type</code>.
              Choose <strong>Merge</strong> or <strong>Replace</strong> below.
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
              <label
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                  padding: '0.45rem 0.8rem', borderRadius: 8, cursor: 'pointer',
                  background: 'var(--color-accent)', color: '#fff', fontWeight: 600,
                  fontSize: '0.85rem',
                }}
              >
                Choose file…
                <input
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                  style={{ display: 'none' }}
                  onChange={e => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = ev => {
                      const text = String(ev.target?.result || '');
                      setImportText(text);
                      setImportPreview(null);
                      setImportError('');
                      setUserColMap(null);
                      // Auto-parse so user sees preview + mapping immediately.
                      try {
                        const result = parseWorkoutCsv(text, null, gyms[0]);
                        const ncols = (result.headers || []).length;
                        if (ncols > 0) {
                          setImportPreview(result);
                          setUserColMap(deriveColMapOverride(result.colMap, ncols));
                        }
                      } catch (err) {
                        setImportError(err.message || 'Parse failed');
                        const { headers, sampleRow } = getCsvHeadersAndSample(text);
                        if (headers.length > 0) {
                          setImportPreview({ workouts: [], skippedRows: [], cleanings: [], headers, colMap: {}, sampleRow });
                          const blank = {};
                          for (let i = 0; i < headers.length; i++) blank[i] = 'ignore';
                          setUserColMap(blank);
                        }
                      }
                    };
                    reader.onerror = () => setImportError('Could not read the file');
                    reader.readAsText(file);
                    // Allow re-uploading the same file.
                    e.target.value = '';
                  }}
                />
              </label>
              <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                or paste below ↓
              </span>
            </div>
            <textarea
              style={{
                width: '100%', minHeight: 180, padding: '0.6rem', borderRadius: 8,
                border: '1px solid var(--color-border)', fontFamily: 'monospace', fontSize: '0.78rem',
                background: 'var(--color-surface-alt)', resize: 'vertical', color: 'var(--color-text)',
              }}
              placeholder="Or paste your CSV/TSV content here..."
              value={importText}
              onChange={e => {
                setImportText(e.target.value);
                setImportPreview(null);
                setImportError('');
                setUserColMap(null);
              }}
            />
            {importError && (
              <div style={{ background: '#FEE2E2', color: '#991B1B', padding: '0.5rem 0.75rem', borderRadius: 6, marginTop: '0.5rem', fontSize: '0.82rem' }}>
                {importError}
              </div>
            )}
            <fieldset style={{
              marginTop: '0.75rem',
              border: '1px solid var(--color-border)',
              borderRadius: 8,
              padding: '0.5rem 0.85rem 0.6rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.35rem',
            }}>
              <legend style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', padding: '0 0.35rem' }}>
                Import mode
              </legend>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="importMode"
                  value="merge"
                  checked={importMode === 'merge'}
                  onChange={() => setImportMode('merge')}
                  style={{ marginTop: '0.18rem' }}
                />
                <span>
                  <strong>Merge by date</strong>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '0.78rem' }}>
                    Replace only the workout days that appear in the CSV. Other days stay.
                  </span>
                </span>
              </label>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="importMode"
                  value="replace"
                  checked={importMode === 'replace'}
                  onChange={() => setImportMode('replace')}
                  style={{ marginTop: '0.18rem' }}
                />
                <span>
                  <strong style={{ color: '#991B1B' }}>Replace all history</strong>
                  <span style={{ color: 'var(--color-text-muted)', display: 'block', fontSize: '0.78rem' }}>
                    Delete every existing workout and replace with the CSV. Can&apos;t be undone.
                  </span>
                </span>
              </label>
            </fieldset>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button
                className={styles.saveBtn}
                onClick={handleParseImport}
                disabled={!importText.trim()}
                style={{ flex: 1 }}
              >
                Parse & Preview
              </button>
              {importPreview && (
                <button
                  className={styles.saveBtn}
                  onClick={handleConfirmImport}
                  disabled={importPreview.workouts.length === 0}
                  style={{
                    flex: 1,
                    background: importPreview.workouts.length === 0
                      ? '#9ca3af'
                      : (importMode === 'replace' ? '#dc2626' : '#16a34a'),
                  }}
                  title={importMode === 'replace' ? 'Replace ALL workout history with the CSV' : 'Merge by date — only days in the CSV are replaced'}
                >
                  {importMode === 'replace' ? 'Replace all' : 'Import'} {importPreview.workouts.length} workout{importPreview.workouts.length === 1 ? '' : 's'}
                </button>
              )}
            </div>
            {importPreview && userColMap && importPreview.headers && importPreview.headers.length > 0 && (
              <div style={{
                marginTop: '1rem',
                padding: '0.75rem 0.85rem',
                border: '1px solid var(--color-border)',
                borderRadius: 8,
                background: 'var(--color-surface-alt)',
              }}>
                <div style={{
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: 'var(--color-text-muted)',
                  marginBottom: '0.5rem',
                }}>
                  Column mapping
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {importPreview.headers.map((h, i) => {
                    const sample = (importPreview.sampleRow || [])[i] || '';
                    return (
                      <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                        <span style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          color: 'var(--color-text-muted)',
                          background: 'var(--color-surface)',
                          padding: '0.2rem 0.45rem',
                          borderRadius: 6,
                          border: '1px solid var(--color-border)',
                          flexShrink: 0,
                          minWidth: 38,
                          textAlign: 'center',
                        }}>
                          {i + 1}
                        </span>
                        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                          <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--color-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {h || <em style={{ color: 'var(--color-text-muted)' }}>(no header)</em>}
                          </span>
                          {sample && (
                            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={sample}>
                              e.g. {sample}
                            </span>
                          )}
                        </div>
                        <select
                          value={userColMap[i] || 'ignore'}
                          onChange={e => changeColumnMapping(i, e.target.value)}
                          style={{
                            padding: '0.35rem 0.5rem',
                            border: '1px solid var(--color-border)',
                            borderRadius: 6,
                            fontSize: '0.85rem',
                            background: 'var(--color-surface)',
                            color: 'var(--color-text)',
                            cursor: 'pointer',
                            minWidth: 130,
                          }}
                        >
                          {WORKOUT_TARGET_OPTIONS.map(opt => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.5rem', lineHeight: 1.4 }}>
                  Date and Exercises are required. Changing a mapping re-parses the preview below.
                </div>
              </div>
            )}
            {importPreview && importPreview.workouts.length > 0 && (() => {
              const totalExercises = importPreview.workouts.reduce((s, w) => s + w.entries.length, 0);
              const cleanedRowKeys = new Set(importPreview.cleanings.map(c => `${c.date}|${c.exercise}|${c.lineNum}`));
              return (
                <div style={{ marginTop: '1rem' }}>
                  <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', marginBottom: '0.5rem' }}>
                    <strong>{importPreview.workouts.length}</strong> day{importPreview.workouts.length === 1 ? '' : 's'},{' '}
                    <strong>{totalExercises}</strong> exercises ·{' '}
                    <span style={{ color: '#92400E' }}>{importPreview.cleanings.length} row{importPreview.cleanings.length === 1 ? '' : 's'} cleaned</span> ·{' '}
                    <span style={{ color: '#991B1B' }}>{importPreview.skippedRows.length} skipped</span>
                  </div>

                  <button
                    className={styles.saveBtn}
                    onClick={handleDownloadCleaned}
                    style={{ background: '#0ea5e9', marginBottom: '0.75rem', width: '100%' }}
                  >
                    Download Cleaned CSV (TSV) — paste back into your sheet
                  </button>

                  <details style={{ marginBottom: '0.75rem', background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: 6, padding: '0.5rem 0.6rem' }}>
                    <summary style={{ cursor: 'pointer', fontWeight: 600, color: '#1E3A8A', fontSize: '0.84rem' }}>
                      Column mapping (delim: {importPreview.delim === '\t' ? 'TAB' : importPreview.delim || '?'}) — verify Set 1–4 read the right values
                    </summary>
                    <table style={{ width: '100%', fontSize: '0.78rem', marginTop: '0.4rem', borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ color: '#1E3A8A' }}>
                          <th style={{ textAlign: 'left', padding: '0.3rem 0.4rem' }}>Field</th>
                          <th style={{ textAlign: 'right', padding: '0.3rem 0.4rem' }}>Col #</th>
                          <th style={{ textAlign: 'left', padding: '0.3rem 0.4rem' }}>Header at that index</th>
                          <th style={{ textAlign: 'left', padding: '0.3rem 0.4rem' }}>First-row value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(importPreview.colMap).map(([field, idx]) => {
                          const headerVal = idx >= 0 ? (importPreview.headers[idx] ?? '') : '';
                          const sampleVal = idx >= 0 ? (importPreview.sampleRow[idx] ?? '') : '';
                          const notFound = idx < 0;
                          return (
                            <tr key={field} style={{ borderTop: '1px solid #BFDBFE', background: notFound ? '#FEE2E2' : undefined }}>
                              <td style={{ padding: '0.25rem 0.4rem', fontWeight: 600 }}>{field}</td>
                              <td style={{ padding: '0.25rem 0.4rem', textAlign: 'right' }}>{idx >= 0 ? idx : 'NOT FOUND'}</td>
                              <td style={{ padding: '0.25rem 0.4rem', fontFamily: 'monospace', color: '#1E3A8A' }}>{String(headerVal)}</td>
                              <td style={{ padding: '0.25rem 0.4rem', fontFamily: 'monospace' }}>{String(sampleVal) || <span style={{ color: '#999' }}>(empty)</span>}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <div style={{ fontSize: '0.72rem', color: '#1E3A8A', marginTop: '0.4rem', fontStyle: 'italic' }}>
                      First data row had {importPreview.sampleRow.length} cells. If "First-row value" for Set 1–4 looks wrong (e.g. shows "2:00" instead of a number), your spreadsheet has an extra column the parser doesn't know about.
                    </div>
                    <div style={{ marginTop: '0.6rem', fontSize: '0.74rem', color: '#1E3A8A' }}>
                      <strong>All headers in your file (showing index : header → first-row value):</strong>
                      <div style={{ marginTop: '0.3rem', fontFamily: 'monospace', fontSize: '0.72rem', background: '#fff', padding: '0.4rem', borderRadius: 4, maxHeight: 160, overflow: 'auto' }}>
                        {importPreview.headers.map((h, i) => (
                          <div key={i}>
                            <strong>{i}:</strong> "{h}" → "{importPreview.sampleRow[i] ?? ''}"
                          </div>
                        ))}
                      </div>
                    </div>
                  </details>

                  {importPreview.cleanings.length > 0 && (
                    <details style={{ marginBottom: '0.75rem', background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 6, padding: '0.5rem 0.6rem' }}>
                      <summary style={{ cursor: 'pointer', fontWeight: 600, color: '#92400E', fontSize: '0.84rem' }}>
                        {importPreview.cleanings.length} row{importPreview.cleanings.length === 1 ? '' : 's'} had cleanups
                      </summary>
                      <div style={{ maxHeight: 180, overflow: 'auto', marginTop: '0.4rem', fontSize: '0.78rem', color: '#78350F' }}>
                        {importPreview.cleanings.map((c, i) => (
                          <div key={i} style={{ marginBottom: '0.3rem' }}>
                            <strong>L{c.lineNum} · {c.date} · {c.exercise}</strong>: {c.fixes.join('; ')}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  {importPreview.skippedRows.length > 0 && (
                    <details style={{ marginBottom: '0.75rem', background: '#FEE2E2', border: '1px solid #FCA5A5', borderRadius: 6, padding: '0.5rem 0.6rem' }}>
                      <summary style={{ cursor: 'pointer', fontWeight: 600, color: '#991B1B', fontSize: '0.84rem' }}>
                        {importPreview.skippedRows.length} row{importPreview.skippedRows.length === 1 ? '' : 's'} skipped (couldn't import)
                      </summary>
                      <div style={{ maxHeight: 180, overflow: 'auto', marginTop: '0.4rem', fontSize: '0.78rem', color: '#7F1D1D' }}>
                        {importPreview.skippedRows.map((s, i) => (
                          <div key={i} style={{ marginBottom: '0.3rem' }}>
                            <strong>L{s.lineNum}</strong> ({s.reason}): <code style={{ fontSize: '0.74rem', whiteSpace: 'nowrap' }}>{s.raw.slice(0, 120)}{s.raw.length > 120 ? '…' : ''}</code>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--color-border-light)', borderRadius: 6 }}>
                    <table style={{ width: '100%', fontSize: '0.78rem', borderCollapse: 'collapse' }}>
                      <thead style={{ background: 'var(--color-surface-alt)', position: 'sticky', top: 0 }}>
                        <tr>
                          <th style={{ textAlign: 'left', padding: '0.4rem' }}>Date</th>
                          <th style={{ textAlign: 'left', padding: '0.4rem' }}>Group</th>
                          <th style={{ textAlign: 'left', padding: '0.4rem' }}>Exercise</th>
                          <th style={{ textAlign: 'right', padding: '0.4rem' }}>Sets (reps)</th>
                          <th style={{ textAlign: 'right', padding: '0.4rem' }}>Wt</th>
                        </tr>
                      </thead>
                      <tbody>
                        {importPreview.workouts.flatMap(w =>
                          w.entries.map((e, i) => {
                            // Find a matching cleaning entry for this row to highlight it.
                            const wasCleaned = importPreview.cleanings.some(
                              c => c.date === w.date && c.exercise === e.exercise,
                            );
                            return (
                              <tr key={`${w.date}-${i}`} style={{ borderTop: '1px solid var(--color-border-light)', background: wasCleaned ? '#FEF3C7' : undefined }}>
                                <td style={{ padding: '0.35rem 0.4rem', whiteSpace: 'nowrap' }}>{w.date}</td>
                                <td style={{ padding: '0.35rem 0.4rem' }}>{e.group}</td>
                                <td style={{ padding: '0.35rem 0.4rem' }}>{e.exercise}{wasCleaned && <span title="cleaned" style={{ marginLeft: 4, color: '#92400E' }}>⚠</span>}</td>
                                <td style={{ padding: '0.35rem 0.4rem', textAlign: 'right' }}>{e.sets.filter(s => s !== '').join(', ')}</td>
                                <td style={{ padding: '0.35rem 0.4rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                  {e.weight ? `${e.weight}${e.perArm ? ' ×2' : ''}` : '—'}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Workout types popup (✎ Edit). The pill row is rendered straight from
          `workoutTypes`, so dragging a row here — or nudging it with ↑/↓, which
          also works on a touchscreen and with a keyboard — reorders the row
          itself. Category / Skip / Remove moved in here too, so the row stays a
          row of buttons instead of turning into a control panel in edit mode. */}
      {editingTypes && (() => {
        const close = () => { setEditingTypes(false); setTypeDrag(null); };
        const rowBtn = {
          border: '1px solid var(--color-border, #e2e8f0)', background: 'var(--color-surface, #fff)',
          borderRadius: 6, padding: '0.2rem 0.45rem', fontSize: '0.75rem', cursor: 'pointer', lineHeight: 1.3,
        };
        return (
          <div onClick={close} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            <div onClick={e => e.stopPropagation()} style={{ background: 'var(--color-surface, #fff)', borderRadius: 12, padding: '1.1rem 1.2rem', width: 'min(440px, 94vw)', maxHeight: '90vh', overflow: 'auto', boxShadow: '0 10px 40px rgba(0,0,0,0.25)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4 }}>
                <div style={{ fontWeight: 700, fontSize: '1rem' }}>Workout types</div>
                <button onClick={close} type="button" style={{ background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', lineHeight: 1 }}>&times;</button>
              </div>
              <p style={{ margin: '0 0 0.85rem', fontSize: '0.78rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>
                Drag a type, or use ↑ ↓, to set the order they appear in. The ⭐ suggestion still goes by
                whichever is most overdue — this is the order of the row.
              </p>
              <p style={{ margin: '-0.5rem 0 0.85rem', fontSize: '0.78rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>
                <strong>⏸ Pause</strong> takes a type out of the rotation until you resume it: no ⭐, and it
                sits greyed at the end of the row instead of looking overdue. <strong>⏭ Skip</strong> is the
                other one — it just means &ldquo;not today&rdquo; and resets the days-ago counter.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {workoutTypes.map((t, idx) => {
                  const cat = workoutTypeCategories[t] || guessWorkoutCategory(t);
                  const dragging = typeDrag === t;
                  const paused = isTypePaused(t);
                  return (
                    <div
                      key={t}
                      draggable
                      onDragStart={() => setTypeDrag(t)}
                      onDragEnd={() => setTypeDrag(null)}
                      onDragOver={e => { if (typeDrag) e.preventDefault(); }}
                      onDrop={e => {
                        e.preventDefault();
                        if (typeDrag) moveWorkoutType(workoutTypes.indexOf(typeDrag), idx);
                        setTypeDrag(null);
                      }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 8, padding: '0.4rem 0.5rem',
                        border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 8,
                        background: dragging ? 'var(--color-bg-alt, #f1f5f9)' : 'transparent',
                        opacity: dragging ? 0.6 : 1, cursor: 'grab',
                      }}
                    >
                      <span title="Drag to reorder" style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem' }}>⠿</span>
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                        <span style={{ display: 'block', fontSize: '0.86rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: paused ? 0.55 : 1 }}>
                          {paused && '⏸ '}{t}
                        </span>
                        {/* Same "days since" the pill row shows, so ordering the
                            list doesn't mean guessing which one you're overdue for.
                            A paused row keeps its figure — unlike the pill, which
                            hides it: here you're deciding whether to resume, and
                            "paused · 23d ago" is exactly what that turns on. */}
                        <span style={{ display: 'block', fontSize: '0.7rem', color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
                          {paused ? `paused · ${sinceLabelForType(t)}` : sinceLabelForType(t)}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => moveWorkoutType(idx, idx - 1)}
                        disabled={idx === 0}
                        title="Move up"
                        style={{ ...rowBtn, opacity: idx === 0 ? 0.35 : 1, cursor: idx === 0 ? 'default' : 'pointer' }}
                      >↑</button>
                      <button
                        type="button"
                        onClick={() => moveWorkoutType(idx, idx + 1)}
                        disabled={idx === workoutTypes.length - 1}
                        title="Move down"
                        style={{ ...rowBtn, opacity: idx === workoutTypes.length - 1 ? 0.35 : 1, cursor: idx === workoutTypes.length - 1 ? 'default' : 'pointer' }}
                      >↓</button>
                      <button
                        type="button"
                        onClick={() => cycleWorkoutTypeCategory(t)}
                        title={`Counts on the calendar as ${CAL_LABEL[cat] || cat} — click to change`}
                        style={rowBtn}
                      >{CAL_ICON[cat]} {CAL_LABEL[cat] || cat}</button>
                      <button
                        type="button"
                        onClick={() => toggleWorkoutTypePause(t)}
                        title={paused
                          ? `Resume ${t} — put it back in the rotation`
                          : `Pause ${t} — keep it out of the ⭐ suggestion and off the overdue end of the row until you resume it`}
                        aria-pressed={paused}
                        style={{ ...rowBtn, ...(paused ? { borderColor: '#d97706', color: '#d97706', fontWeight: 700 } : {}) }}
                      >{paused ? '▶' : '⏸'}</button>
                      <button
                        type="button"
                        onClick={() => skipWorkoutType(t)}
                        title={`Skip ${t} today — resets the days-ago counter without logging a workout`}
                        style={rowBtn}
                      >⏭</button>
                      <button
                        type="button"
                        onClick={() => removeWorkoutType(t)}
                        title={`Remove "${t}" from your workout types`}
                        style={{ ...rowBtn, color: '#dc2626' }}
                      >×</button>
                    </div>
                  );
                })}
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: '0.9rem' }}>
                <input
                  type="text"
                  value={newTypeName}
                  onChange={e => setNewTypeName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { addWorkoutType(newTypeName); setNewTypeName(''); }
                    else if (e.key === 'Escape') close();
                  }}
                  placeholder="Add a workout type…"
                  style={{ flex: 1, minWidth: 0, padding: '0.4rem 0.55rem', borderRadius: 8, border: '1px solid var(--color-border, #e2e8f0)', fontSize: '0.85rem', background: 'var(--color-surface, #fff)' }}
                />
                <button
                  type="button"
                  onClick={() => { addWorkoutType(newTypeName); setNewTypeName(''); }}
                  disabled={!newTypeName.trim()}
                  style={{ ...rowBtn, padding: '0.4rem 0.8rem', fontWeight: 700, opacity: newTypeName.trim() ? 1 : 0.45 }}
                >Add</button>
              </div>

              <button
                type="button"
                onClick={close}
                style={{ marginTop: '0.9rem', width: '100%', padding: '0.5rem', borderRadius: 8, border: 'none', background: 'var(--color-accent, #3B6B9C)', color: '#fff', fontSize: '0.88rem', fontWeight: 700, cursor: 'pointer' }}
              >Done</button>
            </div>
          </div>
        );
      })()}

      {chartEdit && (() => {
        const exLower = (chartEdit.exercise || '').trim().toLowerCase();
        const w = workouts.find(wk => wk.date === chartEdit.date && (wk.entries || []).some(en => (en.exercise || '').trim().toLowerCase() === exLower));
        const idx = w ? w.entries.findIndex(en => (en.exercise || '').trim().toLowerCase() === exLower) : -1;
        const entry = idx >= 0 ? w.entries[idx] : null;
        const close = () => setChartEdit(null);
        if (!entry) return null;
        const sets = Array.isArray(entry.sets) ? entry.sets : ['', '', '', '', ''];
        const fieldStyle = { border: '1px solid var(--color-border)', borderRadius: 6, fontSize: '0.9rem' };
        const labelStyle = { fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 };
        return (
          <div onClick={close} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 12, padding: '1.1rem 1.2rem', width: 'min(420px, 92vw)', maxHeight: '90vh', overflow: 'auto', boxShadow: '0 10px 40px rgba(0,0,0,0.25)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '1rem' }}>{entry.exercise}</div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{formatDate(chartEdit.date)}{w.gym ? ` · ${w.gym}` : ''}</div>
                </div>
                <button onClick={close} style={{ background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', lineHeight: 1 }}>&times;</button>
              </div>

              <div style={labelStyle}>Sets (reps or time)</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
                {sets.slice(0, 5).map((s, si) => (
                  <input
                    key={si}
                    value={s || ''}
                    onChange={e => updateHistorySetField(chartEdit.date, idx, si, e.target.value)}
                    placeholder={`#${si + 1}`}
                    style={{ ...fieldStyle, width: 52, padding: '6px', textAlign: 'center' }}
                  />
                ))}
              </div>

              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 14, marginBottom: 16 }}>
                <div>
                  <div style={labelStyle}>Weight ({weightUnit})</div>
                  <WeightInput
                    valueLb={entry.weight || ''}
                    unit={weightUnit}
                    onCommitLb={v => updateHistoryField(chartEdit.date, idx, 'weight', v)}
                    placeholder=""
                    style={{ ...fieldStyle, width: 90, padding: '6px 8px' }}
                  />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', cursor: 'pointer', paddingBottom: 6 }}>
                  <input type="checkbox" checked={!!entry.perArm} onChange={e => updateHistoryField(chartEdit.date, idx, 'perArm', e.target.checked)} />
                  Per arm (×2)
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <button
                  onClick={() => { if (window.confirm('Delete this exercise from the workout?')) { deleteHistoryEntry(chartEdit.date, idx); close(); } }}
                  style={{ background: 'none', border: '1px solid #fca5a5', color: '#b91c1c', borderRadius: 8, padding: '8px 14px', fontWeight: 600, cursor: 'pointer' }}
                >Delete</button>
                <button
                  onClick={close}
                  style={{ background: 'var(--color-accent)', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 20px', fontWeight: 700, cursor: 'pointer' }}
                >Done</button>
              </div>
            </div>
          </div>
        );
      })()}

      {demoName && (() => {
        const lower = demoName.trim().toLowerCase();
        const libRow = (exerciseLibrary || []).find(
          e => e?.exercise && e.exercise.trim().toLowerCase() === lower,
        );
        const videos = (libRow?.videos || []).filter(Boolean);
        const row = demoRowIdx == null ? null : entries[demoRowIdx];
        // Only the row the popup was opened from can be edited here; if the
        // exercise was renamed out from under us mid-popup, don't write to it.
        const editableRow = row && row.exercise === demoName ? row : null;

        // Every note ever written against this exercise, newest first, so the
        // Notes tab is a running log rather than just today's box.
        const pastNotes = [];
        for (const w of workouts || []) {
          for (const e of w?.entries || []) {
            if (!e?.notes || !e.notes.trim()) continue;
            if (String(e.exercise || '').trim().toLowerCase() !== lower) continue;
            pastNotes.push({ date: w.date, note: e.notes.trim() });
          }
        }
        pastNotes.sort((a, b) => String(b.date).localeCompare(String(a.date)));

        // Heart rate tab: cardio only, with Oura connected.
        const showHeart = ouraLinks.enabled && (demoHrDate ? true : isCardio(editableRow));
        const heartDate = demoHrDate || selectedDate;
        const heartDates = !showHeart ? [] : [...new Set([
          heartDate,
          ...(workouts || [])
            .filter(w => w?.date && (w.entries || []).some(e => String(e?.exercise || '').trim().toLowerCase() === lower))
            .map(w => w.date),
        ])].sort().reverse();

        const TABS = [
          ['notes', `Notes${pastNotes.length ? ` (${pastNotes.length})` : ''}`],
          ['videos', `Videos${videos.length ? ` (${videos.length})` : ''}`],
          ['muscles', 'Muscles'],
          ['charts', 'Charts'],
          ...(showHeart ? [['heart', 'Heart rate']] : []),
        ];

        return (
          <div
            onClick={closeExerciseInfo}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '1rem' }}
          >
            <div
              onClick={e => e.stopPropagation()}
              style={{ background: '#fff', borderRadius: 12, padding: '1.1rem 1.2rem', width: 'min(520px, 94vw)', maxHeight: '90vh', overflow: 'auto', boxShadow: '0 10px 40px rgba(0,0,0,0.25)' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10, gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: '1rem' }}>{demoName}</div>
                <button onClick={closeExerciseInfo} style={{ background: 'none', border: 'none', fontSize: '1.4rem', cursor: 'pointer', lineHeight: 1 }}>&times;</button>
              </div>

              <div className={styles.tabs} style={{ marginBottom: 12, flexWrap: 'wrap' }}>
                {TABS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`${styles.tab} ${demoTab === key ? styles.tabActive : ''}`}
                    onClick={() => setDemoTab(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {demoTab === 'notes' && (
                <div>
                  {editableRow ? (
                    <div style={{ marginBottom: pastNotes.length ? 14 : 0 }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>
                        TODAY’S NOTE
                      </div>
                      <textarea
                        value={editableRow.notes || ''}
                        onChange={e => updateEntry(demoRowIdx, 'notes', e.target.value)}
                        rows={3}
                        placeholder="How did it feel? Cues, tweaks, setup…"
                        style={{ width: '100%', boxSizing: 'border-box', padding: '0.5rem 0.65rem', border: '1px solid var(--color-border)', borderRadius: 8, fontFamily: 'inherit', fontSize: '0.88rem', resize: 'vertical' }}
                      />
                    </div>
                  ) : null}

                  <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6 }}>
                    PAST NOTES
                  </div>
                  {pastNotes.length === 0 ? (
                    <div style={{ color: 'var(--color-text-muted)', fontStyle: 'italic', fontSize: '0.88rem' }}>
                      No notes logged for {demoName} yet.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {pastNotes.map((n, i) => (
                        <div key={`${n.date}-${i}`} style={{ borderLeft: '3px solid var(--color-border)', paddingLeft: 10 }}>
                          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>{formatDate(n.date)}</div>
                          <div style={{ fontSize: '0.88rem', lineHeight: 1.45, whiteSpace: 'pre-wrap' }}>{n.note}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {demoTab === 'videos' && (
                <div>
                  {videos.length === 0 ? (
                    <div style={{ color: 'var(--color-text-muted)', fontStyle: 'italic', fontSize: '0.88rem', marginBottom: 14 }}>
                      No saved videos. Paste Instagram/YouTube links into this exercise’s Videos column on the Exercises tab.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 }}>
                      {videos.map((url, vi) => (
                        <a
                          key={vi}
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={url}
                          style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--color-border)', borderRadius: 8, padding: '0.45rem 0.6rem', textDecoration: 'none', color: 'var(--color-text)', fontSize: '0.85rem' }}
                        >
                          <span style={{ background: 'var(--color-accent)', color: '#fff', borderRadius: 6, padding: '2px 7px', fontSize: 11, fontWeight: 700, flexShrink: 0 }}>
                            {videoSourceLabel(url)}
                          </span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{url}</span>
                        </a>
                      ))}
                    </div>
                  )}

                  <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6 }}>
                    FORM DEMO
                  </div>
                  <ExerciseDemo name={demoName} showMuscleMap={false} showMuscles={false} />
                </div>
              )}

              {demoTab === 'muscles' && (
                <ExerciseMuscles
                  name={demoName}
                  fallbackPrimary={libRow?.primaryMuscles}
                  fallbackSecondary={libRow?.secondaryMuscles}
                />
              )}

              {demoTab === 'heart' && showHeart && (
                <OuraLinkPanel
                  user={user}
                  exercise={demoName}
                  dates={heartDates}
                  initialDate={heartDate}
                  links={ouraLinks}
                />
              )}

              {demoTab === 'charts' && (
                <ExerciseChart workouts={workouts} exercise={demoName} weightUnit={weightUnit} height={260} />
              )}
            </div>
          </div>
        );
      })()}

      {/* Nothing to click, takes itself away — see PrCelebration. */}
      <PrCelebration record={prRecord} onDone={() => setPrRecord(null)} />
      {painPopover && (() => {
        const { target, setIdx } = painPopover;
        const entry = target.wkey == null
          ? entries[target.entryIdx]
          : workouts.find(w => workoutKey(w) === target.wkey)?.entries?.[target.originalIdx];
        if (!entry) return null;
        return (
          <SetPainPopover
            key={`${target.wkey ?? 'log'}-${target.originalIdx ?? target.entryIdx}-${setIdx}`}
            anchorEl={painPopover.anchorEl}
            title={`${painPopover.exercise || 'Exercise'} — Set ${setIdx + 1}`}
            pain={setPainFor(entry, setIdx)}
            onChange={p => setSetPain(target, setIdx, p)}
            onClose={() => setPainPopover(null)}
          />
        );
      })()}
    </div>
  );
}
