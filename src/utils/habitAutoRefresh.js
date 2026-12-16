// The automatic-habit refresh rotation.
//
// One "Automatically" habit at a time is pulled off the Auto Review list and
// put back on the Current tab as "Refreshing" — logged in the routines again —
// for REFRESH_DAYS calendar days, then returned to Automatically. The habit
// that has gone longest without a refresh is always the next one out.
//
// Fields on the habit (all 'YYYY-MM-DD'):
//   autoSince          when it last landed on Auto Review
//   autoSinceHow       'marked' (you set it Automatically) or 'refreshed'
//                      (it came back from the Current tab)
//   autoRefreshedAt    the last time it came back from a refresh
//   refreshStartedAt   set ONLY while it's out on the Current tab; this is
//                      what marks it as the rotation's habit rather than one
//                      you set to Refreshing by hand
//
// Placement you set on Auto Review ("↑ Make next" / "+ Wave 2"), the same
// shape as the Not Started queue's nextUp / wave2 / startOrder but separate
// fields, so the two queues never tread on each other. All three are dropped
// when the habit leaves Automatically (including going out to refresh), so it
// comes back unplaced, at the back of the line:
//   refreshNext        true → it's #1, the next to go out
//   refreshWave2       true → Wave 2, lined up right after the next one
//   refreshOrder       its place in the line (a number)
//
// And one you set to keep it out of the rotation altogether (it stays
// Automatically, listed under "No refresh needed" at the bottom of Auto Review):
//   noRefresh          true → never picked for a refresh
import { isBadHabit } from './habitOutstanding.js';

export const AUTO_STATUS = 'Automatically';
export const REFRESH_STATUS = 'Refreshing';
export const REFRESH_DAYS = 60;

const status = h => (h?.status || '').trim();

function dateOf(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(key || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function keyOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Is this habit out on the Current tab because the rotation put it there? */
export function isRefreshRotation(h) {
  return status(h) === REFRESH_STATUS && !!(h?.refreshStartedAt || '').trim();
}

/** 'YYYY-MM-DD' the rotation sends it back to Automatically, or ''. */
export function refreshReturnKey(h) {
  const start = dateOf(h?.refreshStartedAt);
  if (!start) return '';
  start.setDate(start.getDate() + REFRESH_DAYS);
  return keyOf(start);
}

const PLACEMENT_FIELDS = ['refreshNext', 'refreshWave2', 'refreshOrder'];

/** The habit without its Auto Review placement (same object if it had none). */
export function withoutRefreshPlacement(h) {
  if (!PLACEMENT_FIELDS.some(f => f in (h || {}))) return h;
  const out = { ...h };
  for (const f of PLACEMENT_FIELDS) delete out[f];
  return out;
}

/** In Auto Review's Wave 2 — lined up to refresh right after the next one? */
export function isRefreshWave2(h) {
  return !!h?.refreshWave2 && !h?.refreshNext;
}

// 0 = made next, 1 = Wave 2, 2 = Later.
const placementGroup = h => (h.refreshNext ? 0 : isRefreshWave2(h) ? 1 : 2);
function refreshOrderOf(h) {
  const n = parseFloat(h?.refreshOrder);
  return Number.isFinite(n) ? n : Infinity;
}

/**
 * Every Automatically habit still waiting for a refresh, in the order the
 * rotation will send them out — index 0 is the next one. The one you made
 * next, then Wave 2, then the rest; within each, the order you put them in,
 * then never-dated ones (they predate this tracking, so they're the longest
 * overdue), then oldest `autoSince`. One that only landed on Auto Review today is left out,
 * so a lone automatic habit doesn't bounce straight back out the day it
 * returns; bad habits and ones marked "No refresh needed" never rotate.
 */
export function refreshQueue(habits, todayKey) {
  return (habits || [])
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => status(h) === AUTO_STATUS && !isBadHabit(h) && !h.noRefresh && (h.autoSince || '') !== todayKey)
    .sort((a, b) =>
      placementGroup(a.h) - placementGroup(b.h)
      || refreshOrderOf(a.h) - refreshOrderOf(b.h)
      || (a.h.autoSince || '').localeCompare(b.h.autoSince || '')
      || (a.h.autoPromotedAt || '').localeCompare(b.h.autoPromotedAt || '')
      || a.i - b.i)
    .map(({ h }) => h);
}

/** Next Automatically habit in line for a refresh (refreshQueue's #1), or null. */
export function nextRefreshCandidate(habits, todayKey) {
  return refreshQueue(habits, todayKey)[0] || null;
}

/**
 * The queue's ids after "+ Wave 2" / "− Wave 2" on `id`: it goes to the seam
 * between Wave 2 and Later (the end of Wave 2 when added, the top of Later
 * when taken out — the same spot). The current #1 stays #1. Null when `id`
 * isn't in the queue or is #1.
 */
export function refreshWave2Seam(queue, id) {
  const ids = (queue || []).map(h => h.id);
  if (ids.indexOf(id) <= 0) return null;
  const [first, ...rest] = queue.filter(h => h.id !== id);
  const wave = rest.filter(isRefreshWave2).map(h => h.id);
  const later = rest.filter(h => !isRefreshWave2(h)).map(h => h.id);
  return [first.id, ...wave, id, ...later];
}

/**
 * Save a placement on Auto Review: each habit in `orderedIds` gets its index
 * as `refreshOrder`; #1 is pinned as `refreshNext` (so a Wave 2 change never
 * jumps a habit ahead of it); those in `wave2Ids` (other than #1) get
 * `refreshWave2`. Habits not in `orderedIds` are left alone.
 */
export function placeRefreshQueue(habits, orderedIds, wave2Ids) {
  const pos = new Map(orderedIds.map((id, i) => [id, i]));
  const wave = new Set(wave2Ids);
  return (habits || []).map(h => {
    if (!pos.has(h.id)) return h;
    const i = pos.get(h.id);
    const row = { ...withoutRefreshPlacement(h), refreshOrder: i };
    if (i === 0) row.refreshNext = true;
    else if (wave.has(h.id)) row.refreshWave2 = true;
    return row;
  });
}

/**
 * 'YYYY-MM-DD' each habit in `queue` is expected to go out refreshing, if
 * nothing is changed by hand: the next one leaves when the habit out now comes
 * back (or today, when none is out), and each after it REFRESH_DAYS later.
 */
export function projectedRefreshStarts(habits, queue, todayKey) {
  const out = (habits || []).find(isRefreshRotation);
  const base = dateOf((out && refreshReturnKey(out)) || todayKey);
  if (!base) return (queue || []).map(() => '');
  return (queue || []).map((_, k) => {
    const d = new Date(base);
    d.setDate(d.getDate() + k * REFRESH_DAYS);
    return keyOf(d);
  });
}

/**
 * Advance the rotation to `todayKey`. Returns the SAME array when there's
 * nothing to do, so it's safe to run from an effect that watches `habits`.
 *   1. a rotation habit that has done its REFRESH_DAYS goes back to Automatically
 *      (stamped with today as its refreshed date);
 *   2. if no rotation habit is out, the next candidate goes to Refreshing.
 */
export function advanceAutoRefresh(habits, todayKey) {
  if (!Array.isArray(habits) || habits.length === 0) return habits;
  let changed = false;
  let next = habits.map(h => {
    // A marker left on a habit whose status was changed somewhere that doesn't
    // run stampAutoStatusChanges (the phone) — it's not out refreshing any more.
    if (status(h) !== REFRESH_STATUS && (h.refreshStartedAt || '').trim()) {
      changed = true;
      const clean = { ...h };
      delete clean.refreshStartedAt;
      return clean;
    }
    if (!isRefreshRotation(h) || refreshReturnKey(h) > todayKey) return h;
    changed = true;
    const back = { ...h, status: AUTO_STATUS, autoSince: todayKey, autoSinceHow: 'refreshed', autoRefreshedAt: todayKey };
    delete back.refreshStartedAt;
    return back;
  });
  if (!next.some(isRefreshRotation)) {
    const pick = nextRefreshCandidate(next, todayKey);
    if (pick) {
      changed = true;
      next = next.map(h => (h.id === pick.id ? { ...withoutRefreshPlacement(h), status: REFRESH_STATUS, refreshStartedAt: todayKey } : h));
    }
  }
  return changed ? next : habits;
}

/**
 * Stamp status changes made by hand (or by any write) between `prev` and
 * `next`:
 *   • moved INTO Automatically → autoSince = today, how = 'marked'
 *     (left alone if the same write already set autoSince itself);
 *   • moved INTO Refreshing → refreshingSince = today (any route in: a status
 *     menu or the rotation), for "Refreshing since …" in the habit popup.
 *     The phone's habitAlertStore stamps the same field;
 *   • the rotation habit moved off Refreshing by hand → it's no longer the
 *     rotation's, so its marker goes and the next one can go out.
 * New habits (not in `prev`, e.g. an import) aren't stamped: the date they
 * really went automatic is unknown.
 */
export function stampAutoStatusChanges(prev, next, todayKey) {
  if (!Array.isArray(prev) || !Array.isArray(next)) return next;
  const before = new Map(prev.map(h => [h.id, h]));
  let changed = false;
  const out = next.map(h => {
    const was = before.get(h.id);
    if (!was || status(was) === status(h)) return h;
    let patched = h;
    if (status(h) === AUTO_STATUS && (h.autoSince || '') === (was.autoSince || '')) {
      patched = { ...patched, autoSince: todayKey, autoSinceHow: 'marked' };
    }
    if (status(h) === REFRESH_STATUS && (h.refreshingSince || '') === (was.refreshingSince || '')) {
      patched = { ...patched, refreshingSince: todayKey };
    }
    if (status(h) !== REFRESH_STATUS && (patched.refreshStartedAt || '').trim()) {
      patched = { ...patched };
      delete patched.refreshStartedAt;
    }
    // Left Automatically → its place in the refresh line goes with it.
    if (status(was) === AUTO_STATUS && status(h) !== AUTO_STATUS) {
      patched = withoutRefreshPlacement(patched);
    }
    if (patched !== h) changed = true;
    return patched;
  });
  return changed ? out : next;
}

/**
 * "Refresh now" on Auto Review: send `id` out to Refreshing today, starting a
 * full REFRESH_DAYS rotation refresh, and bring whichever habit the rotation
 * already has out straight back to Automatically (stamped refreshed today,
 * the same as a normal return) — still one out at a time. Hand-set
 * Refreshing habits are left alone. Returns the SAME array when `id` isn't an
 * Automatically habit.
 */
export function refreshNow(habits, id, todayKey) {
  if (!Array.isArray(habits)) return habits;
  const pick = habits.find(h => h.id === id);
  if (!pick || status(pick) !== AUTO_STATUS) return habits;
  return habits.map(h => {
    if (h.id === id) return { ...withoutRefreshPlacement(h), status: REFRESH_STATUS, refreshStartedAt: todayKey };
    if (!isRefreshRotation(h)) return h;
    const back = { ...h, status: AUTO_STATUS, autoSince: todayKey, autoSinceHow: 'refreshed', autoRefreshedAt: todayKey };
    delete back.refreshStartedAt;
    return back;
  });
}
