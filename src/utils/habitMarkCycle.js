// What a plain CLICK on a habit cell does: walk the marks in order, then wrap
// back to empty. Pressing and HOLDING opens the full menu instead (see
// HoldButton in HabitsPage.jsx).
//
// Deliberately NOT MARK_ORDER, which is best→worst for display. The first click
// should land on the answer given most often — "Did it", not "Above & Beyond".
//
// Wrapping to empty at the end is the important part: it means a mis-click is
// always a few more clicks away from undone, never trapped in the cycle with no
// way back to a blank cell.

export const CYCLE_ORDER = ['done', 'exceeded', 'skipped', 'missed'];

// On a PTO day an empty cell doesn't stay empty: PTO fills it with Skip. So Skip
// is where that cell STARTS, and the walk has to begin after it. With the normal
// order, a click on the Skip gave No, the next gave blank, PTO turned blank back
// into Skip — and "Did it" and "Above & Beyond" could never be reached.
export const PTO_CYCLE_ORDER = ['skipped', 'done', 'exceeded', 'missed'];

/**
 * The mark a cell should take when clicked.
 * @param {string|null|undefined} current the mark stored on the cell now
 * @param {boolean} [ptoSkip] true when this cell reads Skip once blank:
 *   PTO fills it, or it's an untracked day
 * @returns {string|null} the next mark, or null to erase
 */
export function nextMarkInCycle(current, ptoSkip = false) {
  if (ptoSkip) {
    const at = PTO_CYCLE_ORDER.indexOf(current || 'skipped');
    // Past the end → erase, which reads as Skip again.
    return at === PTO_CYCLE_ORDER.length - 1 ? null : PTO_CYCLE_ORDER[Math.max(at, 0) + 1];
  }
  const i = CYCLE_ORDER.indexOf(current || '');
  if (i === -1) return CYCLE_ORDER[0];           // empty (or unknown) → start
  if (i === CYCLE_ORDER.length - 1) return null; // past the end → back to empty
  return CYCLE_ORDER[i + 1];
}
