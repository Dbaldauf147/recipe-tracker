// The Goals page's Health tab. Click a goal to change it or see its weeks, months
// and days. The figures all come from utils/goals.js; the phone app has the same
// page (GoalsScreen.tsx).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readDailyLog } from '../utils/dailyLogLocal';
import { takeServerDailyLog } from '../utils/dailyLogSync';
import { loadDailyLogForMerge, loadFields, saveField } from '../utils/firestoreSync';
import { loadWorkoutsMirror, subscribeWorkouts } from '../utils/workoutsSync';
import { cachedWhoopDaily } from '../utils/whoopDaily';
import { loadWhoopHistory } from '../utils/whoopHistory';
import { fetchOuraRecent, loadOuraHistory, loadOuraWorkouts } from '../utils/ouraClient';
import { buildWorkoutsByDate, isoDate, saunaDatesOf } from '../utils/weekGoals';
import {
  GOAL_DEFS, GOAL_FIELDS, TREND_MONTHS, TREND_WEEKS,
  goalNumber, goalTargets, goalWrite, stepsByDay, summarizeGoals,
} from '../utils/goals';
import { CARDIO_GOALS, cardioMinutesByDay, cardioRange } from '../utils/cardioGoals';
import { mergeOuraWorkouts } from '../utils/ouraLinks';
import { useMaxHeartRate } from '../hooks/useMaxHeartRate';
import { CardioDay } from './CardioDay';
import { CardioGoalInfo } from './CardioGoalInfo';
import { GoalHistory } from './GoalHistory';
import { GoalsTable } from './GoalsTable';
import styles from './WeeklyGoalsPage.module.css';

const NUTRITION_KEY = 'sunday-nutrition-goals';
const WORKOUT_GOALS_KEY = 'sunday-workout-weekly-goals';
const CACHE_KEY = 'sunday-goals-page-fields';
function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

/** What this browser holds; the live workouts replace the mirror when they land. */
function readLocal() {
  const weights = readJson('sunday-weight-log', []);
  return {
    dailyLog: readDailyLog(),
    nutritionGoals: readJson(NUTRITION_KEY, {}),
    weighInDates: new Set((Array.isArray(weights) ? weights : []).map(e => e?.date)),
  };
}

function sleepByDay(...sources) {
  const out = {};
  for (const daily of sources) {
    for (const [date, d] of Object.entries(daily || {})) {
      if (Number(d?.sleepHours) > 0) out[date] = Number(d.sleepHours);
    }
  }
  return out;
}

export function HealthGoals({ user, weekStart, showCardio }) {
  const uid = user?.uid;
  const [local, setLocal] = useState(readLocal);
  const [workouts, setWorkouts] = useState(loadWorkoutsMirror);
  const [fields, setFields] = useState(() => ({
    workoutWeeklyGoals: readJson(WORKOUT_GOALS_KEY, undefined),
    workoutTypeCategories: readJson('sunday-workout-type-categories', {}),
    ...readJson(CACHE_KEY, {}),
  }));
  // The four workout goals save as one object, so they can't be edited until the
  // saved ones have arrived: a change on top of the defaults would replace the
  // other three. Without an account there is nothing to wait for.
  const [load, setLoad] = useState(uid ? 'loading' : 'ready');
  // This browser's copy of the meals can be behind, or empty when storage is
  // full, so the meal goals wait for the server's.
  const [mealsLoad, setMealsLoad] = useState(uid ? 'loading' : 'ready');
  const [saveFailed, setSaveFailed] = useState(false);
  const [wearableSleep, setWearableSleep] = useState(() => sleepByDay(cachedWhoopDaily()));
  const [ouraDaily, setOuraDaily] = useState({});
  const [ring, setRing] = useState({ days: [], workouts: [] });
  const maxHr = useMaxHeartRate(user);
  const [openKey, setOpenKey] = useState(null);

  useEffect(() => {
    const refresh = () => setLocal(readLocal());
    const events = ['firestore-sync', 'storage', 'goals-updated'];
    events.forEach(e => window.addEventListener(e, refresh));
    return () => events.forEach(e => window.removeEventListener(e, refresh));
  }, []);

  useEffect(() => subscribeWorkouts(uid, setWorkouts), [uid]);

  useEffect(() => {
    if (!uid) return undefined;
    let cancelled = false;
    loadFields(uid, [...GOAL_FIELDS, 'workoutTypeCategories', 'stretchRoutines']).then(remote => {
      if (cancelled) return;
      setFields(remote);
      setLoad('ready');
      writeJson(CACHE_KEY, remote);
    }).catch(err => {
      console.warn('Could not load goals', err);
      if (!cancelled) setLoad('failed');
    });
    loadDailyLogForMerge(uid).then(remote => {
      if (cancelled) return;
      takeServerDailyLog(remote);
      setLocal(readLocal());
      setMealsLoad('ready');
    }).catch(err => {
      console.warn('Could not load meals', err);
      if (!cancelled) setMealsLoad('failed');
    });
    // Whoop over Oura where both have a night, as on the Sleep tab.
    Promise.all([loadOuraHistory(uid).catch(() => ({})), loadWhoopHistory(uid)]).then(([oura, whoop]) => {
      if (cancelled) return;
      setWearableSleep(sleepByDay(oura, cachedWhoopDaily(), whoop));
      setOuraDaily(oura);
    });
    return () => { cancelled = true; };
  }, [uid]);

  // Cardio minutes: what's stored, then the last few days straight from Oura so
  // today's workout is in.
  useEffect(() => {
    if (!uid || !showCardio) return undefined;
    let cancelled = false;
    (async () => {
      const [daily, workouts] = await Promise.all([loadOuraHistory(uid), loadOuraWorkouts(uid)]);
      const days = Object.keys(daily);
      if (cancelled || !days.length) return;
      setRing({ days, workouts });
      const recent = await fetchOuraRecent(user, 3, { heartRate: true });
      if (cancelled || !recent.connected) return;
      setRing({
        days: [...new Set([...days, ...Object.keys(recent.daily || {})])],
        workouts: mergeOuraWorkouts(workouts, recent.workouts),
      });
    })().catch(err => console.warn('Oura workouts unavailable:', err.message));
    return () => { cancelled = true; };
  }, [uid, user, showCardio]);
  const cardioMinutes = useMemo(
    () => (showCardio ? cardioMinutesByDay(ring.workouts, ring.days, maxHr.value) : undefined),
    [showCardio, ring, maxHr.value],
  );

  const targets = useMemo(() => goalTargets(fields, local.nutritionGoals), [fields, local.nutritionGoals]);
  // Quick clicks on + each build on the last, before a re-render.
  const fieldsRef = useRef(fields);
  useEffect(() => { fieldsRef.current = fields; }, [fields]);

  const changeGoal = useCallback((key, value) => {
    const nutrition = readJson(NUTRITION_KEY, {});
    const w = goalWrite(key, value, goalTargets(fieldsRef.current, nutrition));
    let saved = w.value;
    let field = w.field;
    if (w.store === 'nutrition') {
      field = 'nutritionGoals';
      saved = { ...nutrition, [w.field]: w.value };
      writeJson(NUTRITION_KEY, saved);
      window.dispatchEvent(new Event('goals-updated'));
    } else {
      const next = { ...fieldsRef.current, [field]: saved };
      fieldsRef.current = next;
      setFields(next);
      writeJson(CACHE_KEY, next);
      if (field === 'workoutWeeklyGoals') writeJson(WORKOUT_GOALS_KEY, saved); // the Week Plan's copy
    }
    if (!uid) return;
    saveField(uid, field, saved).then(() => setSaveFailed(false)).catch(err => {
      console.warn(`Failed to save ${field}`, err);
      setSaveFailed(true);
    });
  }, [uid]);

  const todayKey = isoDate(new Date());
  const data = useMemo(() => {
    const routines = Array.isArray(fields.stretchRoutines) ? fields.stretchRoutines : [];
    const stretchNames = new Set(routines.map(r => String(r?.name || '').trim().toLowerCase()).filter(Boolean));
    return {
      dailyLog: local.dailyLog,
      weighInDates: local.weighInDates,
      workoutsByDate: buildWorkoutsByDate(workouts, fields.workoutTypeCategories, stretchNames),
      saunaDates: saunaDatesOf(workouts),
      wearableSleep,
      steps: stepsByDay(local.dailyLog, ouraDaily),
      cardioMinutes,
      todayKey,
    };
  }, [local, workouts, fields.stretchRoutines, fields.workoutTypeCategories, wearableSleep, ouraDaily, cardioMinutes, todayKey]);
  const summary = useMemo(() => summarizeGoals(weekStart, data, targets), [weekStart, data, targets]);

  function renderEditor(def, row) {
    const target = targets[def.key];
    const locked = load !== 'ready' && goalWrite(def.key, 0, targets).store === 'user';
    const step = dir => {
      // From an in-between figure (48 g, stepping by 5) go to the next round one.
      const n = target / def.step;
      const next = (dir > 0 ? Math.floor(n + 1e-9) + 1 : Math.ceil(n - 1e-9) - 1) * def.step;
      changeGoal(def.key, Math.min(def.max, Math.max(0, next)));
    };
    return (
      <div className={styles.editor}>
        <div className={styles.stepper}>
          <button type="button" onClick={() => step(-1)} disabled={locked || target <= 0} aria-label={`Lower the ${def.label} goal`}>−</button>
          <output aria-label={`${def.label} goal`}>{goalNumber(def, target)}</output>
          <button type="button" onClick={() => step(1)} disabled={locked || target >= def.max} aria-label={`Raise the ${def.label} goal`}>+</button>
        </div>
        <p className={styles.editorHint}>
          {def.per}. {locked
            ? 'Your saved goals haven’t loaded yet, so this can’t be changed right now.'
            : `Saves as you go.${def.kind === 'min' ? ' Set it to 0 to turn it off.' : ''}`}
        </p>
        <CardioGoalInfo goalKey={def.key} maxHr={maxHr} />
        {row && (
          <GoalHistory
            def={def}
            target={target}
            weekStart={weekStart}
            data={data}
            renderDay={def.needs === 'cardioMinutes'
              ? date => <CardioDay date={date} goalKey={def.key} workouts={ring.workouts} maxHr={maxHr.value} />
              : undefined}
          />
        )}
      </div>
    );
  }

  const openOff = summary.off.find(d => d.key === openKey);

  return (
    <>
      <p className={styles.headline}>
        <strong>{summary.met} of {summary.rows.length}</strong> goals met{summary.running ? ' so far' : ''}
      </p>
      {load === 'failed' && <p className={styles.notice}>Couldn’t load your saved goals, so some of these may be out of date. Check your connection and reload.</p>}
      {mealsLoad === 'loading' && <p className={styles.loadingNote} role="status">Loading your meals…</p>}
      {mealsLoad === 'failed' && <p className={styles.notice}>Couldn’t load your meals, so the food goals may be wrong. Check your connection and reload.</p>}
      {saveFailed && <p className={styles.notice} role="alert">Your last change didn’t save. Check your connection and set it again.</p>}

      <GoalsTable
        rows={summary.rows}
        weekStart={weekStart}
        openKey={openKey}
        setOpenKey={setOpenKey}
        renderEditor={renderEditor}
        note={def => def.needs === 'cardioMinutes' && cardioRange(CARDIO_GOALS.find(g => g.goalKey === def.key), maxHr.value)}
      />

      {summary.off.length > 0 && (
        <div className={styles.off}>
          <span>Turned off:</span>
          {summary.off.map(d => (
            <button key={d.key} type="button" onClick={() => setOpenKey(openKey === d.key ? null : d.key)} aria-expanded={openKey === d.key}>
              {d.icon} {d.label}
            </button>
          ))}
          {openOff && renderEditor(GOAL_DEFS.find(d => d.key === openOff.key), null)}
        </div>
      )}

      <p className={styles.footnote}>
        Click a goal to change it or see past results by week, month and day. The percentages are how many finished weeks met it in the past {TREND_WEEKS} weeks
        and {TREND_MONTHS} months, judged against today’s goal and leaving out weeks with nothing logged for it. The
        line is the past {TREND_WEEKS} weeks; the dashes are the goal.
      </p>
    </>
  );
}
