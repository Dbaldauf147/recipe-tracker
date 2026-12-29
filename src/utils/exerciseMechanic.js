// Compound (several joints) or isolation (one joint) — decides how long to
// rest. Stored per exercise as `mechanic` on the shared exercise library rows;
// a row without one falls back to a guess from the name.

export const MECHANICS = ['Compound', 'Isolation'];

// Isolation is tested first: "leg press calf raise" and "Pallof press" are
// isolation work despite containing a compound's name.
const ISOLATION_RE = /curl|extension|raise|\bfl(y|ies|yes)\b|flye|pec deck|kick ?back|push ?downs?\b|press ?downs?\b|crunch|plank|dead ?bug|dragon flag|heel tap|toe touch|side bend|wood ?chop|pallof|halo|russian twist|sit[- ]?up|ab wheel|calf|calves|abduct|adduct|shrug|pull ?over|straight[- ]arm|face pull|skull ?crush|seated tricep/i;
const COMPOUND_RE = /squat|dead ?lift|\brdls?\b|lunge|step[- ]?up|press|bench|push[- ]?up|pull[- ]?up|chin[- ]?up|pull[- ]?down|\bdips?\b|\brows?\b|t[- ]bar|thrust|glute bridge|good morning|clean\b|snatch|swing/i;

/** Coerce a stored value to one of MECHANICS, or ''. */
export function normalizeMechanic(value) {
  const s = String(value || '').trim().toLowerCase();
  return MECHANICS.find(m => m.toLowerCase() === s) || '';
}

/** Best guess from the name, or '' when the name doesn't say. */
export function inferMechanic(name) {
  const s = String(name || '');
  if (ISOLATION_RE.test(s)) return 'Isolation';
  if (COMPOUND_RE.test(s)) return 'Compound';
  return '';
}

/** The saved tag, else the guess, else ''. */
export function effectiveMechanic(row, name) {
  return normalizeMechanic(row?.mechanic) || inferMechanic(name ?? row?.exercise);
}
