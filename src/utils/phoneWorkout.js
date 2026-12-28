// "Load from phone" on the Log Workout tab.
//
// The phone publishes its unfinished session to users/{uid}/data/phoneWorkoutDraft
// (PrepDay's src/utils/phoneWorkoutDraft.ts builds it — keep the shapes in step).
// It is a separate document from data/workoutDraft on purpose: that one is the
// website's own draft, rewritten every time this page opens.

const text = (v) => (v == null ? '' : String(v));

/** Rows from the phone, in the shape the Log table edits. */
export function rowsFromPhone(entries) {
  return (entries || [])
    .filter(e => e?.group || e?.exercise)
    .map(e => {
      const sets = (Array.isArray(e.sets) ? e.sets : []).map(text);
      while (sets.length < 4) sets.push('');
      return {
        ...e,
        group: text(e.group),
        exercise: text(e.exercise),
        sets,
        perArm: !!e.perArm,
        weight: text(e.weight),
        notes: text(e.notes),
        time: e.time || '2:00',
      };
    });
}

/**
 * What the button should load for `date`:
 *   { kind: 'draft', session }      the unfinished session on the phone
 *   { kind: 'saved', session }      nothing unfinished; the day's newest saved workout
 *   { kind: 'otherDate', date }     the phone's unfinished session is for another day
 *   { kind: 'none' }
 */
export function pickPhoneWorkout({ draft, workouts, date, isStretch = () => false }) {
  const live = draft && !draft.cleared && rowsFromPhone(draft.entries).length > 0 ? draft : null;
  if (live && live.date === date) return { kind: 'draft', session: live };
  const saved = (workouts || [])
    .filter(w => w.date === date && !isStretch(w) && (w.entries || []).length > 0)
    .sort((a, b) => text(b.savedAt).localeCompare(text(a.savedAt)))[0];
  if (saved) return { kind: 'saved', session: saved };
  if (live) return { kind: 'otherDate', date: live.date };
  return { kind: 'none' };
}

/**
 * The log after saving a session that came from the phone. Unlike the ordinary
 * Save, which keeps one workout per day, this replaces only the workout with
 * the same id: the phone allows several a day, and the others must survive.
 * A sauna-only card is folded in when the session carries the sauna itself.
 */
export function withPhoneSessionSaved(workouts, workout) {
  const rest = (workouts || []).filter(w => {
    if (w.id === workout.id) return false;
    const saunaOnly = w.date === workout.date && w.sauna && (w.entries || []).length === 0;
    return !(workout.sauna && saunaOnly);
  });
  return [workout, ...rest].sort((a, b) => b.date.localeCompare(a.date));
}
