// What a logged set WAS: a warm-up, a working set, or a working set taken to
// failure. Marked from the Huberman tab and stored on the workout entry as
// `setKind`, an array aligned with `sets` ('' = plain working set). An entry
// with nothing marked carries no field at all.

export const SET_KINDS = ['', 'failure', 'warmup'];

/** A "Warm up" row logged as its own exercise. */
export function isWarmUpName(name) {
  return /^\s*warm[-\s]?ups?\s*$/i.test(name || '');
}

export function setKindFor(entry, set) {
  const k = Array.isArray(entry?.setKind) ? entry.setKind[set] : '';
  return SET_KINDS.includes(k) ? k : '';
}

/** Next kind when a set is clicked: working → to failure → warm-up → working. */
export function nextSetKind(kind) {
  return SET_KINDS[(SET_KINDS.indexOf(kind) + 1) % SET_KINDS.length];
}

/** The entry with set `set` marked as `kind`. */
export function withSetKind(entry, set, kind) {
  const len = Math.max(set + 1, entry.sets?.length || 0, entry.setKind?.length || 0);
  // Filled, never sparse: Firestore rejects undefined array elements.
  const kinds = Array.from({ length: len }, (_, i) => (i === set ? kind : setKindFor(entry, i)));
  const next = { ...entry };
  if (kinds.some(Boolean)) next.setKind = kinds;
  else delete next.setKind;
  return next;
}
