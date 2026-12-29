// Huberman tab, per session: how recent workouts compare with the targets.
//
//   Sets     3 working sets per exercise
//   Warm-up  each exercise warmed up (a set marked warm-up, or a "Warm up"
//            row logged in the session, which covers everything in it)
//   Rest     2:00 for isolation, 3:00 for compound
//   Failure  every working set taken to failure
//   Muscle   4–9 working sets per muscle group in the session
//
// Each check is true (met), false (missed) or null (the log doesn't say), and
// nulls are never counted as misses. Rest is the rest time SET on the exercise:
// neither app records how long you actually waited.
//
// Pure logic — tested in huberman.test.js, drawn by components/HubermanSessions.jsx.

import { parseSetValue } from './setValue.js';
import { effectiveExerciseType, inferExerciseType } from './exerciseTypes.js';
import { effectiveMechanic, normalizeMechanic } from './exerciseMechanic.js';
import { isWarmUpName, setKindFor } from './setKind.js';
import { MUSCLE_GROUPS, filledSetIndices, muscleKeysFromText, workingSetIndices } from './weeklyOverload.js';

export const SETS_PER_EXERCISE = 3;
export const REST_SECONDS = { Isolation: 120, Compound: 180 };
export const SESSION_MIN_SETS = 4;
export const SESSION_MAX_SETS = 9;
export const DEFAULT_SESSIONS = 10;

const NON_LIFTING_GROUP_RE = /^\s*(cardio|yoga|heat)\s*$/i;

/** Seconds in an entry's rest field; a bare number is seconds. 0 = not set. */
export function restSecondsOf(time) {
  const p = parseSetValue(time);
  return p.kind === 'time' ? p.seconds : p.kind === 'reps' ? Math.round(p.reps) : 0;
}

/** Total sets for one muscle in one session → 'under' | 'ok' | 'over'. */
export function sessionBand(sets) {
  if (sets < SESSION_MIN_SETS) return 'under';
  return sets > SESSION_MAX_SETS ? 'over' : 'ok';
}

/** The last `limit` lifting sessions, newest first. */
export function analyzeSessions(workouts, { exerciseLibrary = [], limit = DEFAULT_SESSIONS } = {}) {
  const libByName = new Map();
  for (const row of exerciseLibrary || []) {
    const n = String(row?.exercise || '').trim().toLowerCase();
    if (n) libByName.set(n, row);
  }
  const labelOf = new Map(MUSCLE_GROUPS.map(g => [g.key, g.label]));
  const newest = [...(workouts || [])]
    .filter(w => w?.date)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  const sessions = [];
  for (const w of newest) {
    if (sessions.length >= limit) break;
    const entries = w.entries || [];
    const sessionWarmUp = entries.some(e => isWarmUpName(e?.exercise));
    const muscles = new Map();
    const exercises = [];

    entries.forEach((e, entryIdx) => {
      const name = String(e?.exercise || '').trim();
      if (!name || isWarmUpName(name)) return;
      const lib = libByName.get(name.toLowerCase());
      const group = e.group || lib?.muscleGroup || lib?.group || '';
      if (NON_LIFTING_GROUP_RE.test(group)) return;
      const type = lib ? effectiveExerciseType(lib, group) : inferExerciseType(name, group);
      if (type === 'Stretching') return;
      const filled = filledSetIndices(e);
      if (filled.length === 0) return;

      const working = workingSetIndices(e).length;
      const sets = filled.map(i => ({ idx: i, value: String(e.sets[i]), kind: setKindFor(e, i) }));
      const failure = sets.filter(s => s.kind === 'failure').length;
      const warmSets = sets.filter(s => s.kind === 'warmup').length;
      const mechanic = effectiveMechanic(lib, name);
      const rest = restSecondsOf(e.time);
      const restTarget = REST_SECONDS[mechanic] || null;

      let keys = muscleKeysFromText(lib?.primaryMuscles);
      if (keys.length === 0) keys = muscleKeysFromText(group);
      for (const k of keys) muscles.set(k, (muscles.get(k) || 0) + working);

      exercises.push({
        name, group, entryIdx, sets, working, failure, mechanic, rest, restTarget,
        mechanicSaved: normalizeMechanic(lib?.mechanic),
        warmUp: warmSets > 0 ? 'set' : sessionWarmUp ? 'session' : '',
        checks: {
          sets: working >= SETS_PER_EXERCISE,
          warmup: warmSets > 0 || sessionWarmUp ? true : null,
          rest: restTarget && rest ? rest >= restTarget : null,
          failure: failure === 0 ? null : failure >= working,
        },
      });
    });

    if (exercises.length === 0) continue;
    sessions.push({
      key: w.id || w.date,
      date: w.date,
      workoutType: w.workoutType || '',
      deload: !!w.deload,
      exercises,
      muscles: MUSCLE_GROUPS.filter(g => muscles.get(g.key) > 0).map(g => ({
        key: g.key, label: labelOf.get(g.key), sets: muscles.get(g.key), band: sessionBand(muscles.get(g.key)),
      })),
    });
  }
  return sessions;
}

/**
 * Met / judged / unknown per target across `sessions`. Deload sessions are
 * lighter on purpose, so they're shown but never scored.
 */
export function summarizeSessions(sessions) {
  const out = {};
  for (const k of ['sets', 'warmup', 'rest', 'failure', 'muscle']) out[k] = { met: 0, judged: 0, unknown: 0 };
  const tally = (k, v) => {
    if (v == null) { out[k].unknown++; return; }
    out[k].judged++;
    if (v) out[k].met++;
  };
  for (const s of sessions) {
    if (s.deload) continue;
    for (const ex of s.exercises) for (const k of Object.keys(ex.checks)) tally(k, ex.checks[k]);
    for (const m of s.muscles) tally('muscle', m.band === 'ok');
  }
  return out;
}
