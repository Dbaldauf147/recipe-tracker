// Per-habit checklist — a list of items to tick off each period (e.g. every
// room on a "Deep Clean"). Ticking the last item marks the habit done for the
// period; un-ticking one takes a 'done' back off.
//
// ⚠️ Mirrored with PrepDay/src/utils/habitChecklist.ts — change both.
//
// Stored on the habit itself (the `habits` user-doc field):
//   checklist:     Array<{ id, text, habitId? }>  — items, in display order.
//                  `habitId` links the item to ANOTHER habit, both ways:
//                  ticking it marks that habit 'done' for its own current
//                  period, un-ticking takes a 'done' back off
//                  (linkedMarkAction); and the item reads as ticked whenever
//                  that habit is done/exceeded for its current period, however
//                  it got there (the `linkedDone` lookup below).
//   checklistDone: { period, ids: string[] }      — what's ticked for ONE period
// `period` is the period key the page reads/writes the habit's mark under for
// the current period. When it isn't the current key nothing is ticked — the
// list resets each period on its own, with no cleanup write. Ids no longer in
// `checklist` are ignored.
//
// Pure: no React, no Firebase.
//
// `linkedDone` (optional, everywhere it appears) is (habitId) => true / false
// when that habit exists, undefined when it doesn't — see linkedDoneLookup.
// A linked item whose habit exists takes its tick from that; anything else
// (unlinked, or linked to a deleted habit) uses the stored tick.

/** The habit's items, dropping anything malformed. */
export function checklistItems(habit) {
  const list = habit?.checklist;
  if (!Array.isArray(list)) return [];
  return list.filter(it => it && typeof it.id === 'string' && it.id && typeof it.text === 'string');
}

/** True when the habit has at least one checklist item. */
export function hasChecklist(habit) {
  return checklistItems(habit).length > 0;
}

/** Ids stored as ticked for `periodKey`, restricted to items still on the list. */
function storedTicks(habit, periodKey) {
  const done = habit?.checklistDone;
  if (!done || done.period !== periodKey || !Array.isArray(done.ids)) return new Set();
  return new Set(done.ids);
}

/** Ids ticked for `periodKey`, restricted to items still on the list, in list order. */
export function tickedIds(habit, periodKey, linkedDone) {
  const set = storedTicks(habit, periodKey);
  return checklistItems(habit).filter((it) => {
    const linked = it.habitId && linkedDone ? linkedDone(it.habitId) : undefined;
    return linked === undefined ? set.has(it.id) : linked;
  }).map(it => it.id);
}

/** { done, total } for `periodKey`. */
export function checklistProgress(habit, periodKey, linkedDone) {
  return { done: tickedIds(habit, periodKey, linkedDone).length, total: checklistItems(habit).length };
}

/** A non-empty checklist with every current item ticked for `periodKey`. */
export function isComplete(habit, periodKey, linkedDone) {
  const { done, total } = checklistProgress(habit, periodKey, linkedDone);
  return total > 0 && done === total;
}

/**
 * The `linkedDone` lookup from the habit list and the log: a habit counts as
 * done when its mark for ITS current period (periodKeyOf(habit)) is 'done' or
 * 'exceeded'. Undefined for a habit that isn't on the list.
 */
export function linkedDoneLookup(habits, habitLog, periodKeyOf) {
  const byId = new Map((habits || []).filter(Boolean).map(h => [h.id, h]));
  return (habitId) => {
    const h = byId.get(habitId);
    if (!h) return undefined;
    const m = habitLog?.[periodKeyOf(h)]?.[h.id];
    return m === 'done' || m === 'exceeded';
  };
}

/** The new `checklistDone` after ticking / un-ticking `itemId` in `periodKey`. */
export function toggleItem(habit, itemId, periodKey) {
  const ids = tickedIds(habit, periodKey);
  const next = ids.includes(itemId)
    ? ids.filter(id => id !== itemId)
    : (checklistItems(habit).some(it => it.id === itemId) ? [...ids, itemId] : ids);
  return { period: periodKey, ids: next };
}

/**
 * The new `checklistDone` with `itemId` stored as ticked (`on`) or not for
 * `periodKey`. Unlike toggleItem it says which way, since a linked item's
 * stored tick can differ from what it shows.
 */
export function setTick(habit, itemId, periodKey, on) {
  const kept = [...storedTicks(habit, periodKey)].filter(id => id !== itemId && checklistItems(habit).some(it => it.id === id));
  const ok = checklistItems(habit).some(it => it.id === itemId);
  return { period: periodKey, ids: on && ok ? [...kept, itemId] : kept };
}

function randomId() {
  return 'ci-' + Math.random().toString(36).slice(2, 10);
}

/** A new item, or null for blank text. */
export function newChecklistItem(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  return { id: randomId(), text: t };
}

/** The new `checklist` with `text` appended (unchanged when blank). */
export function addItem(habit, text) {
  const items = checklistItems(habit);
  const item = newChecklistItem(text);
  return item ? [...items, item] : items;
}

/** The new `checklist` with one item's text replaced. */
export function renameItem(habit, itemId, text) {
  return checklistItems(habit).map(it => (it.id === itemId ? { ...it, text: String(text ?? '') } : it));
}

/**
 * Patch for removing an item: the new `checklist`, plus `checklistDone` pruned
 * of it when the stored period is the current one (so the tick doesn't linger).
 */
export function removeItem(habit, itemId, periodKey) {
  const checklist = checklistItems(habit).filter(it => it.id !== itemId);
  const patch = { checklist };
  const done = habit?.checklistDone;
  if (done && done.period === periodKey && Array.isArray(done.ids)) {
    patch.checklistDone = { period: periodKey, ids: done.ids.filter(id => id !== itemId && checklist.some(it => it.id === id)) };
  }
  return patch;
}

/**
 * What a checklist change should do to the period's mark, given the habit
 * AFTER the change and the cell's current mark.
 *   change: 'tick' | 'untick' | 'remove' | 'add' | 'rename'
 * Returns 'done' (set Did it), 'clear' (erase the mark) or null (leave it).
 * Bad habits are never touched — their 'done' means a slip.
 */
export function markActionAfter(habitAfter, periodKey, currentMark, change, linkedDone) {
  // Same test as habitOutstanding.isBadHabit (kept inline so this stays standalone).
  if ((habitAfter?.habitType || '').trim().toLowerCase() === 'bad') return null;
  if (change === 'untick') return currentMark === 'done' ? 'clear' : null;
  if (change === 'tick' || change === 'remove') {
    if (!isComplete(habitAfter, periodKey, linkedDone)) return null;
    return currentMark === 'done' || currentMark === 'exceeded' ? null : 'done';
  }
  return null;
}

// ---- Linked items (item.habitId) ----

/** A new item linked to `linked`, labelled with its name. */
export function newLinkedItem(linked) {
  return { id: randomId(), text: String(linked?.name ?? '').trim() || 'Habit', habitId: linked.id };
}

/** The new `checklist` with an item linked to `linked` appended (unchanged if already linked). */
export function addLinkedItem(habit, linked) {
  const items = checklistItems(habit);
  if (!linked?.id || linked.id === habit?.id || items.some(it => it.habitId === linked.id)) return items;
  return [...items, newLinkedItem(linked)];
}

/** Habits `habit`'s checklist can link to: not itself, not already linked, named, not bad (never auto-marked). */
export function linkCandidates(habits, habit) {
  const taken = new Set(checklistItems(habit).map(it => it.habitId).filter(Boolean));
  return (habits || []).filter(h => h && h.id !== habit?.id && !taken.has(h.id) && String(h.name ?? '').trim()
    && (h.habitType || '').trim().toLowerCase() !== 'bad');
}

/**
 * What ticking (`ticked` true) or un-ticking a linked item does to the LINKED
 * habit's current-period mark: 'done', 'clear' or null (leave it). Bad habits
 * are never auto-marked.
 */
export function linkedMarkAction(linked, currentMark, ticked) {
  if (!linked) return null;
  if ((linked.habitType || '').trim().toLowerCase() === 'bad') return null;
  if (ticked) return currentMark === 'done' || currentMark === 'exceeded' ? null : 'done';
  return currentMark === 'done' ? 'clear' : null;
}

/** The new `checklist` with item `itemId` linked to `linkedId` (or unlinked, for a falsy id). */
export function linkItem(habit, itemId, linkedId, linkedName) {
  return checklistItems(habit).map((it) => {
    if (it.id !== itemId) return it;
    if (!linkedId) {
      const { habitId: _drop, ...rest } = it;
      return rest;
    }
    // Keep a text the item already has; a blank one takes the habit's name.
    return { ...it, habitId: linkedId, text: it.text.trim() ? it.text : String(linkedName ?? '').trim() || 'Habit' };
  });
}

/**
 * Habits item `itemId` can be linked to: as linkCandidates, except the habit
 * this item is already linked to stays available. Names that match the item's
 * text come first, so "Chair stretch" offers "Chair stretches" at the top.
 */
export function itemLinkCandidates(habits, habit, itemId) {
  const item = checklistItems(habit).find(it => it.id === itemId);
  const others = { ...habit, checklist: checklistItems(habit).filter(it => it.id !== itemId) };
  const words = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2).map(w => w.replace(/(es|s)$/, ''));
  const mine = new Set(words(item?.text));
  const score = (h) => words(h.name).filter(w => mine.has(w)).length;
  return linkCandidates(habits, others)
    .map(h => ({ h, sc: score(h) }))
    .sort((a, b) => b.sc - a.sc || String(a.h.name).localeCompare(String(b.h.name)))
    .map(x => x.h);
}

/**
 * Checklist habits that a linked habit has just finished: every item ticked
 * (linked ones read through `linkedDone`), at least one of them linked, the
 * habit due now and not bad, and its current period still unmarked. Returns
 * [{ habitId, key }] to mark 'done'. Once marked they drop out, so running it
 * again finds nothing — safe to run on every change to the log.
 *   periodKeyOf(habit) → the habit's current period key
 *   dueNow(habit)      → whether that period is one it has to log
 */
export function checklistsCompletedByLinks(habits, habitLog, { periodKeyOf, dueNow, linkedDone }) {
  const out = [];
  for (const h of habits || []) {
    if (!h || (h.habitType || '').trim().toLowerCase() === 'bad') continue;
    const items = checklistItems(h);
    if (!items.some(it => it.habitId)) continue;
    const key = periodKeyOf(h);
    if (habitLog?.[key]?.[h.id]) continue;
    if (!dueNow(h)) continue;
    if (isComplete(h, key, linkedDone)) out.push({ habitId: h.id, key });
  }
  return out;
}
