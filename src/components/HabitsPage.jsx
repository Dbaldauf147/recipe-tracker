import { Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { auth } from '../firebase';
import { loadField, loadHabitAutoStatus, subscribeToUserFields } from '../utils/firestoreSync';
import { DAILY_ROUTINES, routineType, routineRank, groupByRoutine } from '../utils/habitRoutineRank';
import {
  loadHabitLog, loadHabitLogAuto, subscribeToHabitLog, subscribeToHabitLogAuto,
} from '../utils/habitLogYears';
import { HABIT_FIELDS, seedHabits, makeHabitId } from '../data/habitsSeed';
import { CALENDAR_DAYS, calendarCounts, habitCalendar } from '../utils/habitCalendar';
import { AUTO_PROMOTE_DAYS, AUTO_PROMOTE_PCT, autoPromoteNumbers, autoPromoteEta, autoPromoteAnswerExpired } from '../utils/habitAutoPromote';
import { yesterdayDate, yesterdayDayKey, yesterdayUnloggedHabits, isBadHabit, habitMonthEvery, monthlyDueIn, habitPeriodKey, habitDueNow, habitWeekEvery, weeklyDueIn, weekKeyStart } from '../utils/habitOutstanding';
import { normalizePtoRanges, ptoCellsToStamp, activePtoRange, ptoNotifyCandidates, effectivePtoRanges, ptoSkipCells, pressPtoDay, ptoLeftoverCells, normalizePtoIgnored, ptoRangeDays, setPtoRangeIgnored } from '../utils/habitPto';
import { PtoCalendar } from './PtoCalendar';
import { WeekPlanHabitCalendar } from './WeekPlanHabitCalendar';
import { isWeeklyMealsRule, weeklyMealsMissMark } from '../utils/weeklyMealsMiss';
import { nextMarkInCycle } from '../utils/habitMarkCycle';
import { cueFields, cuesOf } from '../utils/habitCues';
import styles from './HabitsPage.module.css';
import { HabitStatusHistory } from './HabitStatusHistory';
import { HabitStatusList } from './HabitStatusList';
import { StatusSelect } from './HabitStatusSelect';
import { HabitStatusContext } from './habitStatusContext';
import { effectiveStatusOptions, sanitizeStatusOptions, habitsByStatus, renameStatusOnHabits } from '../utils/habitStatusOptions';
import { canonStatus, habitsWithStatus } from '../utils/habitStatusHistory';
import { REFRESH_DAYS, advanceAutoRefresh, refreshNow, stampAutoStatusChanges, isRefreshRotation, refreshReturnKey, refreshQueue, projectedRefreshStarts, isRefreshWave2, refreshWave2Seam, placeRefreshQueue } from '../utils/habitAutoRefresh';
import { startQueue, dropInQueue, missingSetup, moveToNext, isWave2, wave2Seam } from '../utils/habitStartQueue';
import {
  badHabitStats, badLongestStreak, badSecondStreak, badHabitTrend, streakCellLook, BAD_SILVER, BAD_GOLD, streakRangeLabel, recentDayKeys, cleanLabel, dayKeyOf, dateOfDayKey,
  BAD_STRIP_CHOICES, BAD_STRIP_DEFAULT_DAYS, BAD_STRIP_ALL, badHistoryAllDays, BAD_MONTHLY_FROM_DAYS, badHistoryMonths, BAD_HABIT_MARK,
  BAD_UNTRACKED, normalizeUntracked, isUntrackedDay,
} from '../utils/badHabits';
import { BadHabitDetail, BadHistoryImport, BadTrendChart } from './BadHabitDetail';
import {
  checklistItems, hasChecklist, tickedIds, checklistProgress, addItem, renameItem, removeItem, markActionAfter,
  addLinkedItem, linkCandidates, linkedMarkAction,
  linkedDoneLookup, itemLinkCandidates, linkItem, setTick, checklistsCompletedByLinks,
} from '../utils/habitChecklist';

// (habitId) => whether that habit is done for its current period, for the
// checklist items linked to it (utils/habitChecklist linkedDoneLookup). Given
// by HabitsPage; anything rendered outside it sees no links.
const LinkedDoneContext = createContext(undefined);
import {
  readCache as readHabitCache, cacheRemote, replayQueue, reconcileMarks,
  queueFieldWrite, queueMark, queueMarks,
  flush as flushHabitQueue, startAutoFlush,
  subscribe as subscribeHabitSync, pendingCount, failedCount, isFlushing, lastSyncedAt, discardFailed,
} from '../utils/habitOfflineStore';

// "2h ago" for the sync strip. Coarse on purpose — it answers "recently or
// not", and it only re-renders when the page does.
function syncRelTime(iso) {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

// Personal habit tracker (Atomic Habits: Cue → Craving → Response → Reward).
// Gated to baldaufdan@gmail.com in App.jsx. Data lives on the user doc under
// `habits`. Four sub-tabs: KPI (stats), Routines (grouped), Daily Routine
// (ordered daily checklist), Habits (the full editable table + paste import).

const SUB_TABS = [
  { id: 'kpi', label: 'KPI' },
  { id: 'routines', label: 'Routines' },
  { id: 'current', label: 'Current' },
  { id: 'charts', label: 'Charts' },
  { id: 'automatic', label: 'Automatic' },
  { id: 'autoreview', label: 'Auto Review' },
  { id: 'history', label: 'History' },
  { id: 'onhold', label: 'On Hold' },
  { id: 'notstarted', label: 'Not Started' },
  // Bad habits sit in their own tab: they are logged only when they happen, so
  // they must never appear beside habits that are asking to be logged.
  { id: 'bad', label: 'Bad Habits' },
  { id: 'habits', label: 'Habits' },
];
// "On Hold" habits are paused — hidden from the Routines/Daily lists and parked
// in their own tab, so they don't clutter the active routines.
const ON_HOLD_STATUS = 'On Hold';
// Statuses hidden from the Routines + Daily Routine lists. On Hold has its own
// tab; Abandoned is managed in the main Habits table. Mirrors the mobile app.
const PARKED_STATUSES = [ON_HOLD_STATUS, 'Abandoned'];

/**
 * Does this habit belong in a list you TICK — Routines and Daily Routine?
 *
 * Parked ones have their own tab, not-yet-started ones haven't begun, and an
 * "Automatically" habit is recorded by a rule: asking you to mark it by hand is
 * asking you to do the engine's job, and it's the one row on the page where a
 * blank cell doesn't mean you owe anything. They stay in History and on the
 * Automatic tab, which is where their record actually lives.
 *
 * The badge counts already drew this exact line; the lists didn't, which is how
 * a habit could sit in Routines all day without ever being counted as due.
 * One predicate now, so the number and the list can't disagree.
 */
const NOT_IN_LOGGING_LISTS = [...PARKED_STATUSES, 'Not Started', 'Havent Started', 'Automatically'];
function isLoggableHabit(h) {
  return !NOT_IN_LOGGING_LISTS.includes((h?.status || '').trim());
}

// "What I'm focused on" statuses, gathered on the Current tab. All three are
// ordinary active habits everywhere else — in the routines, logged, counted.
//   Current     a habit you are actively building right now
//   Refreshing  one you had, let slip, and are re-establishing
//   Must Track  never goes on autopilot, so it's never offered Automatically
const CURRENT_STATUS = 'Current';
const REFRESHING_STATUS = 'Refreshing';
const MUST_TRACK_STATUS = 'Must Track';
const FOCUS_STATUSES = [
  { status: CURRENT_STATUS, title: 'Working on now', blurb: 'Habits you are actively building.' },
  { status: REFRESHING_STATUS, title: 'Refreshing' },
  { status: MUST_TRACK_STATUS, title: 'Must continually be tracked', blurb: 'These never go on autopilot — they stay on your list for good.' },
];
const STATUS_OPTIONS = [CURRENT_STATUS, REFRESHING_STATUS, MUST_TRACK_STATUS, 'Automatically', 'Most Days', 'Some Days', 'Rarely', 'On Hold', 'Not Started', 'Abandoned'];
// Where a habit lands when you say it's no longer running on autopilot. "Most
// Days" rather than blank: it stopped being automatic, it didn't stop existing.
const DEMOTED_FROM_AUTOMATIC_STATUS = 'Most Days';

// A habit whose whole job is running the review, e.g. a monthly "Habit Review".
// Opening it goes straight to the automatic check-in instead of the usual edit
// popup — the point of the habit is the review, not its own settings (which are
// still one click away inside).
//
// Matched loosely (any name with both words, in either order, plus a bare
// "review") rather than against a fixed list: "Monthly Habit Review", "Review
// habits 📋" and "Habit review" should all behave the same, and an exact-match
// list silently does nothing when the name is one word off.
/**
 * Sync status as a chip in the header row, not a strip above the page.
 *
 * It says nothing about connectivity — the page cannot see that — only whether
 * every edit made in this browser has been confirmed by the server.
 *
 * The point of the chip is that it NEVER MOVES ANYTHING. It renders in all four
 * states including "everything is synced", at a fixed width, inside a row that
 * already exists. The strip it replaces was mounted and unmounted as edits
 * queued and flushed, which stepped the whole page down and back up under the
 * pointer — the one thing a background status indicator must not do.
 *
 * Detail and actions move into a popover, so the resting state can stay small
 * enough to ignore while the failure state is still one click from a fix.
 *
 * ⚠ The phone has the equivalent strip (habitAlertStore) and is untouched — the
 * jump this fixes is a web layout problem, not a shared one.
 */
function SyncChip({ state, onFlush, onDiscard }) {
  const [open, setOpen] = useState(false);
  const busy = state.flushing;
  const failed = state.failed > 0;
  const pending = state.pending > 0;

  const look = failed
    ? { icon: '⚠', text: String(state.failed), color: '#b91c1c', bg: '#fef2f2', border: '#fecaca' }
    : busy
      ? { icon: '⏳', text: '', color: '#b45309', bg: '#fffbeb', border: '#fde68a' }
      : pending
        ? { icon: '☁', text: String(state.pending), color: '#b45309', bg: '#fffbeb', border: '#fde68a' }
        : { icon: '✓', text: '', color: '#64748b', bg: 'transparent', border: 'var(--color-border, #e2e8f0)' };

  const summary = failed
    ? `${state.failed} change${state.failed === 1 ? '' : 's'} couldn’t be saved`
    : busy
      ? 'Syncing…'
      : pending
        ? `${state.pending} change${state.pending === 1 ? '' : 's'} saved in this browser, not synced yet`
        : `All changes synced${syncRelTime(state.syncedAt) ? ` · ${syncRelTime(state.syncedAt)}` : ''}`;

  return (
    <span style={{ position: 'relative', flexShrink: 0 }}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        title={summary}
        aria-label={`Sync status: ${summary}`}
        aria-expanded={open}
        style={{
          // A fixed minimum width so the chip does not change size as the
          // number of queued edits changes — that would nudge the buttons
          // beside it, which is the same bug one axis over.
          minWidth: 40, height: 28, padding: '0 8px',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
          borderRadius: 999, cursor: 'pointer', fontFamily: 'inherit',
          fontSize: '0.78rem', fontWeight: 700, lineHeight: 1,
          color: look.color, background: look.bg, border: `1px solid ${look.border}`,
        }}
      >
        <span aria-hidden="true">{look.icon}</span>
        {look.text && <span style={{ fontVariantNumeric: 'tabular-nums' }}>{look.text}</span>}
      </button>

      {open && (
        <>
          {/* Full-screen catcher so a click anywhere dismisses, without the
              popover itself needing to know what it is sitting in front of. */}
          <div
            onClick={() => setOpen(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 40 }}
          />
          <div
            role="dialog"
            aria-label="Sync status"
            style={{
              position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 41,
              width: 260, padding: '0.7rem 0.8rem', textAlign: 'left',
              background: 'var(--color-surface, #fff)',
              border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10,
              boxShadow: '0 10px 30px rgba(0,0,0,0.14)',
            }}
          >
            <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-text)', lineHeight: 1.45 }}>
              {summary}
            </div>
            <p style={{ margin: '0.35rem 0 0', fontSize: '0.72rem', lineHeight: 1.45, color: 'var(--color-text-muted, #64748b)' }}>
              Everything you log is saved in this browser first, then pushed. Nothing is lost while this is counting.
            </p>
            {(pending || failed) && (
              <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.6rem', flexWrap: 'wrap' }}>
                {!busy && pending && (
                  <button onClick={() => { onFlush(); setOpen(false); }} style={ghostBtn}>Sync now</button>
                )}
                {failed && (
                  <button
                    onClick={() => { onDiscard(); setOpen(false); }}
                    title="Stop retrying these and forget them"
                    style={ghostBtn}
                  >
                    Discard {state.failed}
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </span>
  );
}

function isReviewHabit(h) {
  const name = (h?.name || '').trim().toLowerCase();
  if (!name) return false;
  if (name === 'review') return true;
  return name.includes('review') && name.includes('habit');
}
// The monthly check-ins. Each one takes a bucket of habits you AREN'T logging
// day to day — running on autopilot, paused, or never started — and asks once a
// month whether that's still true. Identical mechanics across the three:
//   • `confirmField` holds 'YYYY-MM', so every box resets when the month turns
//   • `revisitField` holds the month a ⚑ was raised, and does NOT reset
//   • `actionStatus` is the way out of the bucket, taken one habit at a time
// The ids double as tab ids, so a kind shows up as a tab and a badge for free.
const REVIEW_KINDS = [
  {
    id: 'autoreview',
    matches: h => (h?.status || '').trim() === 'Automatically',
    confirmField: 'autoConfirmedMonth',
    revisitField: 'autoRevisitMonth',
    completedField: 'autoReviewCompletedMonth',
    // false → no monthly check-in for this bucket: no confirm boxes, no red
    // badge, never holds up a review habit. On Hold is the one (2026-11).
    monthly: true,
    // Names a review habit for THIS bucket, e.g. "Review Automatic Habits".
    reviewName: /\bautomatic|\bauto\b/,
    heading: 'Monthly automatic check-in',
    instructions: 'Once a month, go through each one: tick the box if it’s still running on autopilot, or “Not any more” to put it back in your routines. The boxes reset at the start of every month.',
    confirmTitle: 'Confirm still automatic',
    confirmVerb: 'to confirm',
    actionLabel: 'Not any more',
    actionStatus: DEMOTED_FROM_AUTOMATIC_STATUS,
    actionPrompt: name => `“${name}” is no longer automatic?\n\nIt moves back to “${DEMOTED_FROM_AUTOMATIC_STATUS}” and starts showing in your routines to log again.`,
    empty: 'No automatic habits yet. Set a habit’s status to “Automatically” and it will show up here for a monthly check-in.',
    showStatusSelect: false,
  },
  {
    id: 'onhold',
    matches: h => (h?.status || '').trim() === ON_HOLD_STATUS,
    confirmField: 'onHoldConfirmedMonth',
    revisitField: 'onHoldRevisitMonth',
    completedField: 'onHoldReviewCompletedMonth',
    // Parked habits stay parked until you bring one back — no monthly re-ask.
    monthly: false,
    reviewName: /on[\s-]?hold/,
    heading: 'On hold',
    instructions: 'Habits you’ve paused. They stay here until you click “Resume” to bring one back.',
    confirmTitle: 'Confirm it stays on hold',
    confirmVerb: 'to confirm',
    actionLabel: 'Resume',
    actionStatus: 'Not Started',
    actionPrompt: name => `Take “${name}” off hold?\n\nIt returns as “Not Started” and stops being parked here.`,
    empty: 'No habits on hold. Set a habit’s status to “On Hold” to park it here.',
    showStatusSelect: true,
  },
  {
    id: 'notstarted',
    matches: h => ['not started', 'havent started', 'haven’t started', "haven't started"]
      .includes((h?.status || '').trim().toLowerCase()),
    confirmField: 'notStartedConfirmedMonth',
    revisitField: 'notStartedRevisitMonth',
    completedField: 'notStartedReviewCompletedMonth',
    // No monthly re-ask (2026-11): the queue says what's next; "Start it" when
    // you're ready. The missing-setup nudge on #1 is separate and stays.
    monthly: false,
    reviewName: /not[\s-]?started|have?n.?t[\s-]?started/,
    heading: 'Not started',
    instructions: 'Habits lined up to start, in order — #1 is next. Click “Start it” to make one a Current habit you’re working on now.',
    confirmTitle: 'Confirm it’s still for later',
    confirmVerb: 'to confirm',
    actionLabel: 'Start it',
    // Starting a habit means working on it now — the Current tab's "Working on
    // now" group — not dropping it into the routines as Most Days.
    actionStatus: CURRENT_STATUS,
    actionPrompt: name => `Start “${name}” now?\n\nIt moves to “${CURRENT_STATUS}” — on the Current tab and in your routines to log.`,
    empty: 'Nothing waiting to start. Set a habit’s status to “Not Started” and it will show up here.',
    showStatusSelect: true,
  },
];

// Which bucket a review habit is FOR, read off its name: "Review On Hold
// Habits" is the on-hold check-in's habit, "Review Not Started Habits" the
// not-started one. Each then completes when ITS OWN subtab is confirmed,
// instead of every review habit waiting for all three.
//
// A review habit naming no bucket ("Monthly Habit Review") is the overall one
// and still waits for all of them — returns null for that case.
function reviewKindFor(h) {
  const name = (h?.name || '').trim().toLowerCase();
  if (!name) return null;
  // On-hold / not-started are checked before automatic: those names are the
  // specific ones, and 'auto' is the loosest pattern of the three.
  return REVIEW_KINDS.find(k => k.id === 'onhold' && k.reviewName.test(name))
    || REVIEW_KINDS.find(k => k.id === 'notstarted' && k.reviewName.test(name))
    || REVIEW_KINDS.find(k => k.id === 'autoreview' && k.reviewName.test(name))
    || null;
}

// Tracking cadence chosen per-habit in the habit popup. Stored on the habit as
// `cadence` (NOT part of HABIT_FIELDS, so the paste-from-sheet column mapping
// stays aligned to the spreadsheet).
const CADENCE_OPTIONS = ['Daily', 'Weekly', 'Monthly', 'Annually'];
// Section order for the Routines tab, which groups by cadence/frequency.
const CADENCE_RANK = { Daily: 0, Weekly: 1, Monthly: 2, Annually: 3 };
const ACCENT = '#3B6B9C';
// Dismissal of the "yesterday never got logged" banner, stored as the day key it
// was dismissed for. Mirrors the mobile app's AsyncStorage key.
const Y_DISMISS_KEY = 'prepday-habits-yesterday-dismissed';

// Parse a KPI cell to a 0-100 completion % when it looks like one.
function pctOf(kpi) {
  const s = String(kpi || '').trim();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (m) return parseFloat(m[1]);
  return null;
}

// Manual drag-order within a routine group. Missing → Infinity so unordered
// habits sink below explicitly-ordered ones. Shared with the mobile app.
function habitOrderNum(h) {
  const n = parseFloat(h?.order);
  return Number.isFinite(n) ? n : Infinity;
}
// Every routine name available to suggest: the built-in daily blocks plus any
// the user has typed on a habit, in the canonical routine order. One source for
// all three places a routine can be set — the habit popup's predictive input,
// the per-row dropdown, and the move-to-routine picker — so they can't drift.
function routineNamesFrom(habits) {
  const set = new Set([...DAILY_ROUTINES, ...(habits || []).map(h => (h.routine || '').trim()).filter(Boolean)]);
  return [...set].sort((a, b) => {
    const ra = routineRank(a), rb = routineRank(b);
    return ra.typeOrder - rb.typeOrder || ra.dailyIdx - rb.dailyIdx || ra.num - rb.num || a.localeCompare(b);
  });
}

function compareByRoutine(a, b) {
  const ra = routineRank(a.routine), rb = routineRank(b.routine);
  if (ra.typeOrder !== rb.typeOrder) return ra.typeOrder - rb.typeOrder;
  if (ra.dailyIdx !== rb.dailyIdx) return ra.dailyIdx - rb.dailyIdx;
  if (ra.num !== rb.num) return ra.num - rb.num;
  // Same routine group: manual drag order wins, then legacy Daily #, then name.
  const oa = habitOrderNum(a), ob = habitOrderNum(b);
  if (oa !== ob) return oa - ob;
  const da = parseInt(a.dailyOrder, 10), db = parseInt(b.dailyOrder, 10);
  if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
  return (a.name || '').localeCompare(b.name || '');
}

// Order daily habits: routine block order, then the numeric Daily Routine #.
function dailyOrderKey(h) {
  const block = DAILY_ROUTINES.indexOf((h.routine || '').trim());
  const n = parseInt(h.dailyOrder, 10);
  return [block < 0 ? 99 : block, Number.isFinite(n) ? n : 9999];
}

// ---- Per-cadence check-off logging --------------------------------------
// Stored on the user doc under `habitLog`, shared with the mobile app so the
// two stay in sync. Shape: habitLog[periodKey][habitId] = 'done'|'skipped'|
// 'missed'. The period key depends on the habit's cadence: a calendar day for
// Daily (YYYY-MM-DD), an ISO week for Weekly (YYYY-Www), a month for Monthly
// (YYYY-MM), or a year for Annually (YYYY). Keep this logic byte-identical to
// PrepDay/src/components/HabitsScreen.tsx.
const pad2 = (n) => String(n).padStart(2, '0');

function dayKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// ISO-8601 week key, e.g. "2026-W25" (week starts Monday).
function isoWeekKey(d) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${pad2(week)}`;
}

// The local Sunday that STARTS the week containing d (Sun..Sat), matching the
// Sunday-anchored weeks the Week Plan uses.
function sundayOf(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - x.getDay()); // getDay() 0=Sun
  return x;
}
// Sunday-anchored WEEK KEY for weekly habits. Keeps the "YYYY-Www" format (so all
// key parsing stays valid) but groups a Sunday→Saturday week into ONE key by
// taking the ISO week of the following day: every day Sun..Sat maps to the same
// key, and a Sunday weigh-in counts for the week it STARTS (not the ISO week it
// ends). This aligns weekly habits with the app's Sun–Sat weeks.
function weekKey(d) {
  return isoWeekKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1));
}

function cadenceCanon(c) {
  const x = (c || '').trim().toLowerCase();
  if (x === 'weekly') return 'Weekly';
  if (x === 'monthly') return 'Monthly';
  if (x === 'annually') return 'Annually';
  return 'Daily';
}

const weekKeyOfDay = dateKey => weekKey(new Date(`${dateKey}T12:00:00`));
function periodKey(cadence, date = new Date()) {
  switch (cadenceCanon(cadence)) {
    case 'Weekly': return weekKey(date);
    case 'Monthly': return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
    case 'Annually': return String(date.getFullYear());
    default: return dayKey(date);
  }
}

// A cell was auto-set by the automation engine iff habitLogAuto recorded the
// same mark the cell currently holds. If the mark was hand-changed or erased,
// the values diverge and the "(A)" badge disappears on its own.
function isAutoMark(habitLogAuto, key, habitId, currentMark) {
  return !!currentMark && habitLogAuto?.[key]?.[habitId] === currentMark;
}
// Small "(A)" badge shown next to an auto-logged mark.
function AutoBadge({ title = 'Automatically logged' }) {
  return (
    <span title={title} style={{ fontSize: '0.6rem', fontWeight: 800, color: '#2563eb', background: '#dbeafe', border: '1px solid #bfdbfe', borderRadius: 4, padding: '0 3px', marginLeft: 3, verticalAlign: 'middle', lineHeight: 1.4 }}>A</span>
  );
}
// "(A)" badge shown next to a habit's *name* when the habit is tracked
// automatically (has an enabled automation rule targeting it). Distinct from
// AutoBadge, which marks an individual auto-logged cell.
function AutoNameBadge({ title = 'Tracked automatically' }) {
  return (
    <span title={title} style={{ fontSize: '0.58rem', fontWeight: 800, color: '#2563eb', background: '#dbeafe', border: '1px solid #bfdbfe', borderRadius: 4, padding: '0 3px', marginLeft: 5, verticalAlign: 'middle', lineHeight: 1.4, flex: '0 0 auto' }}>A</span>
  );
}

function periodHint(cadence) {
  switch (cadenceCanon(cadence)) {
    case 'Weekly': return 'This week';
    case 'Monthly': return 'This month';
    case 'Annually': return 'This year';
    default: return 'Today';
  }
}

// The bare period noun for a cadence ('week' / 'month' / 'year' / 'day'), used in
// the routine-table column tooltips (e.g. "this week", "next month (upcoming)").
function periodNoun(cadence) {
  switch (cadenceCanon(cadence)) {
    case 'Weekly': return 'week';
    case 'Monthly': return 'month';
    case 'Annually': return 'year';
    default: return 'day';
  }
}

// The key for the period immediately before the current one (yesterday / last
// week / last month / last year, per cadence).
function prevPeriodKey(cadence, date = new Date()) {
  const d = new Date(date);
  switch (cadenceCanon(cadence)) {
    case 'Weekly': d.setDate(d.getDate() - 7); break;
    case 'Monthly': d.setMonth(d.getMonth() - 1); break;
    case 'Annually': d.setFullYear(d.getFullYear() - 1); break;
    default: d.setDate(d.getDate() - 1);
  }
  return periodKey(cadence, d);
}

function prevPeriodHint(cadence) {
  switch (cadenceCanon(cadence)) {
    case 'Weekly': return 'Last week';
    case 'Monthly': return 'Last month';
    case 'Annually': return 'Last year';
    default: return 'Yesterday';
  }
}

function periodStart(key) {
  if (/^\d{4}-W\d{2}$/.test(key)) {
    const y = +key.slice(0, 4), w = +key.slice(6);
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const jan4Day = jan4.getUTCDay() || 7;
    const week1Mon = jan4.getTime() - (jan4Day - 1) * 86400000;
    // Weekly keys are Sunday-anchored (see weekKey): the week STARTS the day
    // before this ISO Monday, so back up one day to the Sunday.
    return week1Mon + (w - 1) * 7 * 86400000 - 86400000;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) { const [y, m, d] = key.split('-').map(Number); return Date.UTC(y, m - 1, d); }
  if (/^\d{4}-\d{2}$/.test(key)) { const [y, m] = key.split('-').map(Number); return Date.UTC(y, m - 1, 1); }
  if (/^\d{4}$/.test(key)) return Date.UTC(+key, 0, 1);
  return 0;
}

function periodLabel(key) {
  if (/^\d{4}-W\d{2}$/.test(key)) {
    const start = new Date(periodStart(key));
    return `Week of ${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${key.slice(0, 4)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  if (/^\d{4}-\d{2}$/.test(key)) {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  }
  if (/^\d{4}$/.test(key)) return key;
  return key;
}

// ---- Habit "next log" recurrence (mirrors the weigh-in schedule model) ------
// Stored per non-daily cadence in the habitNextLog user-doc field as an object:
//   Weekly:   { repeatEvery, weekDays:['monday',…] }
//   Monthly:  { repeatEvery, monthOption:'day'|'weekday', monthDay, monthWeek, monthWeekday }
//   Annually: { repeatEvery, annualMonth (0-11), annualDay }
// The next date is anchored on the last logged occurrence for that cadence, so
// it rolls forward as you log — just like weigh-ins anchor on the last weigh.
const WD_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WD_LETTERS = [['sunday', 'S'], ['monday', 'M'], ['tuesday', 'T'], ['wednesday', 'W'], ['thursday', 'T'], ['friday', 'F'], ['saturday', 'S']];
const MONTH_WEEKS = ['1st', '2nd', '3rd', '4th', 'last'];
const startOfDayLocal = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDaysLocal = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const sameDayLocal = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const capWord = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function nthWeekdayMatches(date, ordinal, weekdayName) {
  if (WD_NAMES[date.getDay()] !== weekdayName) return false;
  const dom = date.getDate();
  if (ordinal === 'last') {
    const lastDom = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    return dom > lastDom - 7;
  }
  return Math.floor((dom - 1) / 7) === MONTH_WEEKS.indexOf(ordinal);
}
function isScheduledDay(canon, rec, date) {
  if (!rec) return true;
  if (canon === 'Weekly') {
    const days = (rec.weekDays && rec.weekDays.length) ? rec.weekDays : ['monday'];
    return days.includes(WD_NAMES[date.getDay()]);
  }
  if (canon === 'Monthly') {
    if ((rec.monthOption || 'day') === 'day') return date.getDate() === (rec.monthDay || 1);
    return nthWeekdayMatches(date, rec.monthWeek || '1st', rec.monthWeekday || 'monday');
  }
  if (canon === 'Annually') return date.getMonth() === (rec.annualMonth ?? 0) && date.getDate() === (rec.annualDay || 1);
  return true;
}
function cadenceOfKey(key) {
  if (/^\d{4}-W\d{2}$/.test(key)) return 'Weekly';
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return 'Daily';
  if (/^\d{4}-\d{2}$/.test(key)) return 'Monthly';
  if (/^\d{4}$/.test(key)) return 'Annually';
  return null;
}
function periodsBetween(canon, a, b) {
  if (canon === 'Weekly') return Math.round((startOfISOWeek(b).getTime() - startOfISOWeek(a).getTime()) / (7 * 86400000));
  if (canon === 'Monthly') return (b.getFullYear() * 12 + b.getMonth()) - (a.getFullYear() * 12 + a.getMonth());
  if (canon === 'Annually') return b.getFullYear() - a.getFullYear();
  return Math.round((startOfDayLocal(b).getTime() - startOfDayLocal(a).getTime()) / 86400000);
}
// The most recent date any of this cadence's habits were logged (anchor for the
// "every N" interval), derived from habitLog period keys.
function lastLoggedOccurrence(canon, list, habitLog) {
  const ids = new Set(list.map(h => h.id));
  let bestTs = null;
  for (const key of Object.keys(habitLog || {})) {
    if (cadenceOfKey(key) !== canon) continue;
    const bucket = habitLog[key] || {};
    let has = false;
    for (const id in bucket) { if (ids.has(id)) { has = true; break; } }
    if (!has) continue;
    const ts = periodStart(key);
    if (bestTs === null || ts > bestTs) bestTs = ts;
  }
  return bestTs === null ? null : new Date(bestTs);
}
function nextRecurrenceDate(canon, rec, list, habitLog, allLogged) {
  const today = startOfDayLocal(new Date());
  const N = Math.max(1, Number(rec?.repeatEvery) || 1);
  const anchor = lastLoggedOccurrence(canon, list, habitLog);
  const gateOK = d => !anchor || periodsBetween(canon, anchor, d) >= N;
  const find = fromOffset => {
    for (let i = fromOffset; i <= 800; i++) {
      const d = addDaysLocal(today, i);
      if (isScheduledDay(canon, rec, d) && gateOK(d)) return d;
    }
    return null;
  };
  const first = find(0);
  if (!first) return { date: today, dueNow: false };
  // Today is a scheduled day but the period is already fully logged → roll to the
  // next occurrence so we don't nag for something already done.
  if (sameDayLocal(first, today) && allLogged) {
    const next = find(1);
    return { date: next || first, dueNow: false };
  }
  return { date: first, dueNow: sameDayLocal(first, today) };
}
function defaultRec(canon) {
  if (canon === 'Weekly') return { repeatEvery: 1, weekDays: ['monday'] };
  if (canon === 'Monthly') return { repeatEvery: 1, monthOption: 'day', monthDay: 1 };
  if (canon === 'Annually') return { repeatEvery: 1, annualMonth: 0, annualDay: 1 };
  return { repeatEvery: 1 };
}
function recurrenceSummary(canon, rec) {
  const N = Math.max(1, Number(rec?.repeatEvery) || 1);
  if (canon === 'Weekly') {
    const days = (rec.weekDays && rec.weekDays.length ? rec.weekDays : ['monday'])
      .slice().sort((a, b) => WD_NAMES.indexOf(a) - WD_NAMES.indexOf(b))
      .map(d => capWord(d).slice(0, 3)).join(', ');
    return `Every ${N > 1 ? `${N} weeks` : 'week'} · ${days}`;
  }
  if (canon === 'Monthly') {
    const every = `Every ${N > 1 ? `${N} months` : 'month'}`;
    if ((rec.monthOption || 'day') === 'day') return `${every} · day ${rec.monthDay || 1}`;
    return `${every} · ${rec.monthWeek || '1st'} ${capWord(rec.monthWeekday || 'monday')}`;
  }
  if (canon === 'Annually') return `Every ${N > 1 ? `${N} years` : 'year'} · ${MONTH_ABBR[rec.annualMonth ?? 0]} ${rec.annualDay || 1}`;
  return '';
}

// Inline recurrence editor for a cadence section — the weigh-in "Change
// Schedule" controls, scoped to one cadence (unit fixed by the section).
function NextLogRecurrenceEditor({ canon, rec, onChange, onDone }) {
  const N = Math.max(1, Number(rec.repeatEvery) || 1);
  const unit = canon === 'Weekly' ? 'week' : canon === 'Monthly' ? 'month' : 'year';
  const stepBtn = { width: 24, height: 24, borderRadius: 6, border: '1px solid var(--color-border,#e2e8f0)', background: 'var(--color-surface,#fff)', cursor: 'pointer', fontWeight: 700, lineHeight: 1 };
  const pill = active => ({ padding: '0.25rem 0.55rem', borderRadius: 6, border: `1px solid ${active ? ACCENT : 'var(--color-border,#e2e8f0)'}`, background: active ? ACCENT + '14' : 'var(--color-surface,#fff)', color: active ? ACCENT : 'var(--color-text,#475569)', cursor: 'pointer', fontSize: '0.72rem', fontWeight: 700 });
  const circle = active => ({ width: 26, height: 26, borderRadius: 13, border: `1px solid ${active ? ACCENT : 'var(--color-border,#e2e8f0)'}`, background: active ? ACCENT : 'var(--color-surface,#fff)', color: active ? '#fff' : 'var(--color-text-muted,#64748b)', cursor: 'pointer', fontSize: '0.7rem', fontWeight: 700 });
  const wrap = { marginTop: 8, padding: '0.6rem 0.7rem', border: '1px solid var(--color-border,#e2e8f0)', borderRadius: 8, background: 'var(--color-surface,#fff)', display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 340 };
  const row = { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' };
  const lbl = { fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted,#64748b)' };
  const num = { minWidth: 18, textAlign: 'center', fontWeight: 700, fontSize: '0.8rem' };

  const weekDays = (rec.weekDays && rec.weekDays.length) ? rec.weekDays : ['monday'];
  const toggleDay = d => {
    const set = new Set(weekDays);
    if (set.has(d)) { if (set.size > 1) set.delete(d); } else set.add(d);
    onChange({ weekDays: WD_NAMES.filter(n => set.has(n)) });
  };

  return (
    <div style={wrap}>
      <div style={row}>
        <span style={lbl}>Repeat every</span>
        <button style={stepBtn} onClick={() => onChange({ repeatEvery: Math.max(1, N - 1) })}>−</button>
        <span style={num}>{N}</span>
        <button style={stepBtn} onClick={() => onChange({ repeatEvery: N + 1 })}>+</button>
        <span style={lbl}>{unit}{N > 1 ? 's' : ''}</span>
      </div>

      {canon === 'Weekly' && (
        <div style={row}>
          <span style={lbl}>On</span>
          {WD_LETTERS.map(([name, letter]) => (
            <button key={name} title={capWord(name)} style={circle(weekDays.includes(name))} onClick={() => toggleDay(name)}>{letter}</button>
          ))}
        </div>
      )}

      {canon === 'Monthly' && (
        <>
          <div style={row}>
            <button style={pill((rec.monthOption || 'day') === 'day')} onClick={() => onChange({ monthOption: 'day' })}>On a day</button>
            <button style={pill(rec.monthOption === 'weekday')} onClick={() => onChange({ monthOption: 'weekday' })}>On a weekday</button>
          </div>
          {(rec.monthOption || 'day') === 'day' ? (
            <div style={row}>
              <span style={lbl}>Day</span>
              <button style={stepBtn} onClick={() => onChange({ monthDay: Math.max(1, (rec.monthDay || 1) - 1) })}>−</button>
              <span style={num}>{rec.monthDay || 1}</span>
              <button style={stepBtn} onClick={() => onChange({ monthDay: Math.min(31, (rec.monthDay || 1) + 1) })}>+</button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={row}>
                {MONTH_WEEKS.map(w => (
                  <button key={w} style={pill((rec.monthWeek || '1st') === w)} onClick={() => onChange({ monthWeek: w })}>{w}</button>
                ))}
              </div>
              <div style={row}>
                {WD_LETTERS.map(([name, letter]) => (
                  <button key={name} title={capWord(name)} style={circle((rec.monthWeekday || 'monday') === name)} onClick={() => onChange({ monthWeekday: name })}>{letter}</button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {canon === 'Annually' && (
        <div style={row}>
          <span style={lbl}>On</span>
          <select value={rec.annualMonth ?? 0} onChange={e => onChange({ annualMonth: Number(e.target.value) })} style={{ fontSize: '0.75rem', padding: '0.2rem', borderRadius: 6, border: '1px solid var(--color-border,#e2e8f0)' }}>
            {MONTH_ABBR.map((m, i) => <option key={m} value={i}>{m}</option>)}
          </select>
          <button style={stepBtn} onClick={() => onChange({ annualDay: Math.max(1, (rec.annualDay || 1) - 1) })}>−</button>
          <span style={num}>{rec.annualDay || 1}</span>
          <button style={stepBtn} onClick={() => onChange({ annualDay: Math.min(31, (rec.annualDay || 1) + 1) })}>+</button>
        </div>
      )}

      <div>
        <button style={{ ...pill(false), borderColor: ACCENT, color: ACCENT }} onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

const MARK_META = {
  exceeded: { label: 'Above & Beyond', short: 'Gold', color: '#d4a017', icon: '★' },
  done: { label: 'Did it', short: 'Did it', color: '#16a34a', icon: '✓' },
  skipped: { label: 'Skip', short: 'Skip', color: '#64748b', icon: '⏭' },
  missed: { label: 'No', short: 'No', color: '#dc2626', icon: '✕' },
};
// Canonical display/sort order, best → worst.
const MARK_ORDER = ['exceeded', 'done', 'skipped', 'missed'];
// The ring on a cell that's still waiting for a mark. Deliberately NOT one of
// the MARK_META colours: an empty cell is a question, not one of the four
// answers, and borrowing "No" red or "Skip" grey would read as an answer given.
const NEEDS_LOG_COLOR = '#d97706';
// The per-day menu, opened by pressing and HOLDING a cell: the four marks + Erase.
const DAY_MENU_OPTIONS = [
  ...MARK_ORDER.map(m => ({ mark: m, ...MARK_META[m] })),
  { mark: null, label: 'Erase', color: '#94a3b8', icon: '⌫' },
];

// ---- Click to cycle, hold for the menu --------------------------------------
// A plain click walks the cell through the marks (nextMarkInCycle, in
// utils/habitMarkCycle.js) and wraps back to empty, so every answer is reachable
// without opening anything. Pressing and holding opens the full menu.
//
// How long a press has to last before it counts as a hold rather than a click.
const HOLD_MS = 450;
// A resting finger jitters; a scroll doesn't. Past this much movement the press
// is a drag, so the hold is cancelled rather than firing under a scrolling thumb.
const HOLD_SLOP_PX = 8;

/**
 * A <button> where a click does one thing and a press-and-hold does another.
 *
 * A component rather than a hook because the cells are rendered inside .map() —
 * a hook there would mean a different number of hook calls per render.
 *
 * Pointer events (not separate mouse/touch handlers) so a finger and a mouse
 * take exactly the same path. Two details that are easy to get wrong:
 *   • the browser still fires `click` after a hold, so a fired hold swallows the
 *     click that follows it — otherwise holding would also cycle the mark.
 *   • a long press on touch raises the context menu, which would cover the popup
 *     we just opened, so it's suppressed here.
 */
function HoldButton({ onClick, onHold, children, ...rest }) {
  const timer = useRef(null);
  const held = useRef(false);
  const origin = useRef(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  function clearTimer() {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
  }

  // Kill the click that follows a hold, wherever it lands.
  //
  // Swallowing it on this button isn't enough: opening the day menu mounts a
  // full-screen overlay whose own onClick closes it, and the pointer is still
  // down over that overlay. The trailing click would then be delivered to the
  // overlay — dismissing the menu the hold had just opened. A capture-phase
  // listener on document catches it before any of that, whatever the target.
  function swallowNextClick() {
    const swallow = e => {
      e.stopPropagation();
      e.preventDefault();
      document.removeEventListener('click', swallow, true);
    };
    document.addEventListener('click', swallow, true);
    // If no click ever arrives (a cancelled touch), don't leave it armed to eat
    // an unrelated click later.
    setTimeout(() => document.removeEventListener('click', swallow, true), 700);
  }

  return (
    <button
      {...rest}
      onPointerDown={e => {
        if (!onHold || (e.button != null && e.button !== 0)) return; // primary button only
        held.current = false;
        origin.current = { x: e.clientX, y: e.clientY };
        clearTimer();
        timer.current = setTimeout(() => {
          timer.current = null;
          held.current = true;
          swallowNextClick();
          onHold();
        }, HOLD_MS);
      }}
      onPointerMove={e => {
        if (!timer.current || !origin.current) return;
        if (Math.abs(e.clientX - origin.current.x) > HOLD_SLOP_PX
          || Math.abs(e.clientY - origin.current.y) > HOLD_SLOP_PX) clearTimer();
      }}
      onPointerUp={clearTimer}
      onPointerLeave={clearTimer}
      onPointerCancel={() => { clearTimer(); held.current = false; }}
      onContextMenu={e => { if (onHold) e.preventDefault(); }}
      onClick={e => {
        if (held.current) { held.current = false; return; } // the hold already acted
        onClick?.(e);
      }}
    >
      {children}
    </button>
  );
}

// ---- Automatic habit tracking (config + reference hub) ---------------------
// Rules are stored on the user doc as `habitAutomations`: an array of
// { id, habitId, source, trigger, threshold, mark, elseMark, streakMark,
// enabled, logic }. This tab
// is the control panel where the rules are authored; the engine that actually
// fires them (reading Prep Day entries / HealthKit / webhook events and calling
// setMark) is wired up separately. Sources + triggers are curated below.
const AUTO_SOURCES = [
  { id: 'prepday', label: 'Prep Day entry', icon: '🍽️', blurb: 'Reacts to things already logged in Prep Day (workouts, meals, weigh-ins).' },
  { id: 'rally', label: 'Rally', icon: '📞', blurb: 'Reacts to activity in your Rally app — e.g. how many people you reached out to today.' },
  { id: 'gratitude', label: 'Gratitude', icon: '🙏', blurb: 'Reacts to your Gratitude app — e.g. logging all 3 of today\'s gratitudes, or finishing a meditation.' },
  { id: 'healthkit', label: 'Apple Health', icon: '❤️', blurb: 'Reads HealthKit metrics from the iOS app (steps, workouts, sleep, mindfulness). Only the workout trigger runs server-side today — it falls back to your Prep Day workout history; the metric ones wait on the HealthKit→Firestore bridge.' },
  { id: 'external', label: 'External / webhook', icon: '🔗', blurb: 'Another tool POSTs an event to Prep Day to mark the habit.' },
];
// The mark a rule uses for a day that's part of a 2+-day run of "trigger never
// fired" — a gap rather than a single rest day. MUST mirror streakMarkFor() in
// api/run-habit-automations.js: never configured → No (✕) for a workout rule,
// off for everything else; '' → off (the plain else mark applies). "Workout
// rule" includes the Apple Health workout trigger, which the engine answers
// from Prep Day's own workout history — mirror isWorkoutTrigger() there.
function isWorkoutTriggerRule(rule) {
  return rule?.trigger === 'workout_logged' || rule?.trigger === 'hk_workout';
}
function streakMarkOf(rule) {
  if (rule?.streakMark === undefined) {
    return isWorkoutTriggerRule(rule) ? 'missed' : '';
  }
  return MARK_META[rule.streakMark] ? rule.streakMark : '';
}
const AUTO_TRIGGERS = {
  prepday: [
    { id: 'workout_logged', label: 'A workout is logged that day' },
    { id: 'meal_logged', label: 'Any meal is logged that day' },
    { id: 'all_meals_logged', label: 'All 3 main meals logged' },
    { id: 'weighin_logged', label: 'A weigh-in is recorded' },
    { id: 'recipe_prepped', label: 'A planned recipe is prepped' },
    // Leave the threshold blank to use your own "% of meals tracked" goal
    // (nutritionGoals.dailyMealsTrackedPct, the number the Week Plan tile shows
    // and the % of Meals Tracked chart edits), measured over the single day. On
    // a WEEKLY habit the rule is about planning the week ahead instead, and
    // reads that way: see triggerDef.
    { id: 'meals_tracked_goal', label: '% of meals tracked reaches', numeric: true, unit: '% (blank = your meal-tracking goal)' },
    { id: 'custom', label: 'Custom — describe in Logic' },
  ],
  rally: [
    { id: 'reach_out_goal', label: 'Reached out to at least', numeric: true, unit: 'people (default 2)' },
    { id: 'custom', label: 'Custom — describe in Logic' },
  ],
  gratitude: [
    { id: 'gratitude_goal', label: 'Logged at least', numeric: true, unit: 'gratitudes (default 3)' },
    // A meditation counts once its audio plays to the end in the Gratitude app.
    { id: 'meditation_done', label: 'Completed at least', numeric: true, unit: 'meditations (default 1)' },
    { id: 'custom', label: 'Custom — describe in Logic' },
  ],
  healthkit: [
    { id: 'steps', label: 'Steps reach', numeric: true, unit: 'steps' },
    { id: 'active_energy', label: 'Active energy reaches', numeric: true, unit: 'kcal' },
    { id: 'exercise_minutes', label: 'Exercise minutes reach', numeric: true, unit: 'min' },
    { id: 'hk_workout', label: 'A workout is recorded (Health, or logged in Prep Day)' },
    { id: 'mindful_minutes', label: 'Mindful minutes reach', numeric: true, unit: 'min' },
    { id: 'sleep_hours', label: 'Sleep reaches', numeric: true, unit: 'hrs' },
    { id: 'custom', label: 'Custom — describe in Logic' },
  ],
  external: [
    { id: 'webhook', label: 'Webhook event received' },
    { id: 'custom', label: 'Custom — describe in Logic' },
  ],
};
const WEEKLY_MEALS_TRIGGER = { id: 'meals_tracked_goal', label: '% of meals planned for the week after it\'s due reaches', numeric: true, unit: '% (blank = 50)' };
function triggersFor(source, habit) {
  return (AUTO_TRIGGERS[source] || []).map(t => (
    isWeeklyMealsRule({ source, trigger: t.id }, habit) ? WEEKLY_MEALS_TRIGGER : t));
}
function triggerDef(source, trigger, habit) {
  return triggersFor(source, habit).find(t => t.id === trigger) || null;
}
// The webhook endpoint external tools would POST to (receiver not live yet).
const AUTO_WEBHOOK_URL = 'https://prep-day.com/api/habit-event';

// ---- Per-weekday tracking (Daily habits only) ---------------------------
// A Daily habit can be limited to certain weekdays (e.g. weekdays only, not
// Sat/Sun). Stored on the habit as `trackDays`: an array of JS weekday numbers
// (0=Sun … 6=Sat). Absent or empty → tracked every day (the default). Ignored
// for non-Daily cadences, whose period isn't a single weekday. Shared with the
// mobile app via the `habits` field.
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
function habitTrackDays(h) {
  const t = h?.trackDays;
  return Array.isArray(t) && t.length > 0 ? t : ALL_WEEKDAYS;
}
// Is a Daily habit tracked on this date? A Monthly habit set to repeat every N
// months (`monthEvery`) isn't tracked in its in-between months. Other cadences
// track every period.
function tracksDate(h, date = new Date()) {
  const canon = cadenceCanon(h?.cadence);
  if (canon === 'Monthly') return monthlyDueIn(h, periodKey('Monthly', date));
  if (canon !== 'Daily') return true;
  return habitTrackDays(h).includes(date.getDay());
}
// True when a Daily habit is limited to a strict subset of weekdays.
function hasCustomTrackDays(h) {
  return cadenceCanon(h?.cadence) === 'Daily' && Array.isArray(h?.trackDays) && h.trackDays.length > 0 && h.trackDays.length < 7;
}
// Short weekday names indexed by JS getDay() (0=Sun … 6=Sat).
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// "Mon, Tue, Wed, Thu, Fri" for a trackDays array, in Mon-first order.
function trackDaysLabel(trackDays) {
  const set = new Set(Array.isArray(trackDays) ? trackDays : []);
  return [1, 2, 3, 4, 5, 6, 0].filter(wd => set.has(wd)).map(wd => WEEKDAY_SHORT[wd]).join(', ');
}

// ---- Per-habit weekly day (Weekly habits only) --------------------------
// A Weekly habit can pin the day of the week it's due on, overriding the
// section's shared schedule. Only the DAY is overridden — the every-N-weeks
// interval and log anchor stay section-level; the habit is still logged once
// per week. Stored on the habit as `weekDays`: an array of day names (currently
// a single day). Absent/empty → use the section schedule (the default). Ignored
// for non-Weekly cadences. Shared with mobile via the `habits` field.
function habitWeekDays(h) {
  return (cadenceCanon(h?.cadence) === 'Weekly' && Array.isArray(h?.weekDays) && h.weekDays.length)
    ? h.weekDays : null;
}
// The weekday offset (0=Sun … 6=Sat, i.e. the offset within the Sun–Sat week) a
// pinned Weekly habit is due on. null → not pinned (falls back to the section's
// shared schedule, which counts as due all week for the badge).
function weeklyDueOffset(h) {
  const own = habitWeekDays(h);
  if (!own) return null;
  const idxs = own.map(d => WD_NAMES.indexOf(d)).filter(n => n >= 0);
  return idxs.length ? Math.max(...idxs) : null;
}
// Has a pinned Weekly habit's day arrived yet this week? Before its day → not
// yet due, so it doesn't nag early. Not pinned → always "due" (legacy default).
function weeklyDueYet(h, date = new Date()) {
  const off = weeklyDueOffset(h);
  return off == null ? true : date.getDay() >= off;
}
// "Sun" short label for a pinned Weekly habit's day, or '' when it isn't pinned.
function habitWeekDayLabel(h) {
  const own = habitWeekDays(h);
  if (!own) return '';
  const idx = WD_NAMES.indexOf(own[0]);
  return idx >= 0 ? WEEKDAY_SHORT[idx] : '';
}
// The Sunday of the next week (this one included) an every-N-weeks habit is due in.
function nextDueWeek(h, from = new Date()) {
  const sun = sundayOf(from);
  for (let i = 0; i < 60; i++) {
    const d = addDaysLocal(sun, i * 7);
    if (weeklyDueIn(h, periodKey('Weekly', d))) return d;
  }
  return sun;
}
// When a Weekly habit is next due: its own pinned day if it has one, otherwise
// the section's shared recurrence. This is what lets a habit pinned to Friday
// sort and read AHEAD of the ones on the section's shared Sunday — Fri Aug 14
// lands before Sun Aug 16 — instead of being indistinguishable from them.
//
// `dueNow` is deliberately narrower than the section header's version: only a
// PINNED habit can be "due today", because only it has a day that can arrive.
// An unpinned weekly habit is loggable all week, so calling it due every day
// would paint the whole section red and destroy the ordering this exists for.
// Past due (its day went by while still blank) also reads as due now, so it
// stays at the top rather than sinking to next week's date.
function weeklyHabitSchedule(h, sectionRec, habitLog) {
  const log = habitLog || {};
  const loggedThisWeek = (log[periodKey('Weekly')] || {})[h.id] !== undefined;
  const own = habitWeekDays(h);
  const pinned = !!own;
  // Every-N-weeks (`weekEvery`): the habit's own interval decides which WEEK,
  // the pin (or the section's shared day) only which day inside it. An earlier
  // due week left blank is still owed, so that reads as due now too.
  // ⚠️ MIRRORS PrepDay HabitsScreen.tsx weeklyHabitSchedule.
  const wn = habitWeekEvery(h);
  if (wn > 1) {
    const today = startOfDayLocal(new Date());
    const curKey = periodKey('Weekly');
    const cycleKey = habitPeriodKey(h);
    const cycleLogged = (log[cycleKey] || {})[h.id] !== undefined;
    const dueWeek = weeklyDueIn(h, cycleKey);
    if (dueWeek && !cycleLogged && (cycleKey !== curKey || (pinned && weeklyDueYet(h)))) {
      return { date: today, dueNow: true, pinned };
    }
    const sectionDays = Array.isArray(sectionRec?.weekDays) ? sectionRec.weekDays : [];
    const off = weeklyDueOffset(h) ?? Math.max(0, ...sectionDays.map(d => WD_NAMES.indexOf(d)));
    let start = nextDueWeek(h);
    // This cycle is done → the one after it.
    if (cycleLogged && dueWeek) start = addDaysLocal(weekKeyStart(cycleKey) || sundayOf(today), 7 * wn);
    return { date: addDaysLocal(start, off), dueNow: false, pinned };
  }
  if (pinned && !loggedThisWeek && weeklyDueYet(h)) {
    return { date: startOfDayLocal(new Date()), dueNow: true, pinned };
  }
  // Only the DAY is overridden per habit; the every-N-weeks interval and anchor
  // stay section-level (same rule as the section header at RoutineSection).
  const rec = own ? { ...(sectionRec || defaultRec('Weekly')), weekDays: own } : sectionRec;
  if (!rec) {
    const d = sundayOf(new Date());
    d.setDate(d.getDate() + 7);
    return { date: d, dueNow: false, pinned };
  }
  const { date } = nextRecurrenceDate('Weekly', rec, [h], log, loggedThisWeek);
  return { date, dueNow: false, pinned };
}

// ---- "Past due": a scheduled occurrence has already gone by, still empty ----
// Distinct from the current-period "unlogged" red dot (which fires the instant a
// period opens). Past due means the moment the habit was supposed to be logged
// has ALREADY passed with the cell left blank:
//   Daily   — tracked weekdays in the last 7 days *before today* with no mark.
//             Anchored on the habit's first-ever log so a brand-new habit isn't
//             read as a week of misses, and off-days (trackDays) are skipped.
//             Today itself is never counted — it's still in progress.
//   Weekly  — a pinned day (weekDays) that already passed earlier this week
//             while the week's cell is empty. Unpinned weeklies have no fixed
//             day, so they read as merely "due", never past due mid-week.
//   Monthly / Annually — the scheduled day-of-period (from the section's
//             habitNextLog recurrence) already passed this period, still empty.
// Every-N-period schedules (repeatEvery > 1) are left out of the non-daily check
// to avoid flagging an off-period's passed day as a miss.
// Returns { count, label } (label = short human reason) or null when not past due.
const PAST_DUE_DAILY_LOOKBACK = 7;
function habitPastDue(h, habitLog, nextLogMap, today = new Date()) {
  const canon = cadenceCanon(h?.cadence);
  const log = habitLog || {};
  const t0 = startOfDayLocal(today);

  if (canon === 'Daily') {
    // Earliest day this habit was ever logged (string compare is chronological
    // on YYYY-MM-DD keys — no timezone math needed).
    let firstDayKey = null;
    for (const k in log) {
      if (cadenceOfKey(k) !== 'Daily') continue;
      if (log[k] && log[k][h.id] !== undefined && (firstDayKey === null || k < firstDayKey)) firstDayKey = k;
    }
    if (firstDayKey === null) return null; // never logged → "new", not "past due"
    const missed = [];
    for (let i = 1; i <= PAST_DUE_DAILY_LOOKBACK; i++) {
      const d = addDaysLocal(t0, -i);
      const k = dayKey(d);
      if (k < firstDayKey) continue;                 // before the habit existed
      if (!tracksDate(h, d)) continue;               // off-day (e.g. weekends)
      if ((log[k] || {})[h.id] !== undefined) continue; // already has a mark
      missed.push(d);
    }
    if (missed.length === 0) return null;
    missed.reverse(); // oldest → newest for a natural "Tue, Wed" read
    return { count: missed.length, label: `${missed.map(d => WEEKDAY_SHORT[d.getDay()]).join(', ')} left empty` };
  }

  // Non-daily: only past due when THIS period's cell is still empty. For an
  // every-N-months habit "this period" is its cycle (habitPeriodKey).
  const cycleKey = habitPeriodKey(h, today);
  if ((log[cycleKey] || {})[h.id] !== undefined) return null;
  // An off month inside a blank cycle: the cycle's due month has closed with
  // its cell empty — a miss, owed until it's logged.
  if (canon === 'Monthly' && cycleKey !== periodKey('Monthly', today)) {
    if (!monthlyDueIn(h, cycleKey)) return null; // before the anchor
    return { count: 1, label: `${MONTH_ABBR[Number(cycleKey.slice(5, 7)) - 1]} left empty` };
  }
  // Same for an every-N-weeks habit: an off week inside a blank cycle owes the
  // cycle's due week; an off week before the anchor owes nothing.
  if (canon === 'Weekly' && habitWeekEvery(h) > 1) {
    if (!weeklyDueIn(h, cycleKey)) return null;
    if (cycleKey !== periodKey('Weekly', today)) {
      const sun = weekKeyStart(cycleKey);
      return { count: 1, label: sun ? `Week of ${MONTH_ABBR[sun.getMonth()]} ${sun.getDate()} left empty` : 'Week left empty' };
    }
  }
  const rec = (nextLogMap && nextLogMap[canon]) || defaultRec(canon);
  if ((Number(rec.repeatEvery) || 1) > 1) return null; // every-N interval → skip
  if (canon === 'Monthly' && !tracksDate(h, today)) return null; // its own every-N-months off month

  if (canon === 'Weekly') {
    const off = weeklyDueOffset(h);
    if (off == null) return null;         // unpinned → "due", never past due
    if (t0.getDay() <= off) return null;  // its day hasn't passed yet this week
    return { count: 1, label: `Due ${WEEKDAY_SHORT[off]}, still empty` };
  }

  // Monthly / Annually — find this period's scheduled date and see if it passed.
  const start = canon === 'Monthly'
    ? new Date(t0.getFullYear(), t0.getMonth(), 1)
    : new Date(t0.getFullYear(), 0, 1);
  const end = canon === 'Monthly'
    ? new Date(t0.getFullYear(), t0.getMonth() + 1, 0)
    : new Date(t0.getFullYear(), 11, 31);
  let sched = null;
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    if (isScheduledDay(canon, rec, d)) { sched = new Date(d); break; }
  }
  if (!sched || startOfDayLocal(sched).getTime() >= t0.getTime()) return null;
  return { count: 1, label: `Due ${MONTH_ABBR[sched.getMonth()]} ${sched.getDate()}, still empty` };
}

// ---- "Needs logging": WHICH cell is waiting for you --------------------------
//
// habitPastDue answers "is this habit behind?" and the badge next to the name
// says so. It doesn't say WHERE — every empty cell renders the same grey dot, so
// the one box you actually need to click looks exactly like the ones you don't.
// This is the per-cell version of the same question, used to ring that box.
//
// Returns a predicate rather than a boolean because the Daily rule needs the
// habit's first logged day, and scanning the whole log once per CELL would be
// the row's cost times seven. Built once per row instead.
//
// Deliberately silent for automatic and muted rows, exactly as habitPastDue is:
// the engine fills those in, so marking them would nag about work that was never
// yours to do.
function makeNeedsLogging(h, habitLog, today = new Date()) {
  const canon = cadenceCanon(h?.cadence);
  const log = habitLog || {};
  const t0 = startOfDayLocal(today);

  // Earliest day this habit was ever logged. Before it, the habit didn't exist
  // as far as the grid is concerned, and an empty cell there is history rather
  // than something owed. Same rule (and same string-compare trick) habitPastDue
  // uses. Null = never logged, which is "new", not "behind".
  let firstDayKey = null;
  if (canon === 'Daily') {
    for (const k in log) {
      if (cadenceOfKey(k) !== 'Daily') continue;
      if (log[k] && log[k][h.id] !== undefined && (firstDayKey === null || k < firstDayKey)) firstDayKey = k;
    }
  }

  return function needsLogging(w, mark, off) {
    if (mark !== undefined || off) return false;   // already answered, or an off-day
    if (w.isNext) return false;                    // hasn't arrived yet

    if (!w.isCurrent) {
      // A column already gone by. Daily looks back only as far as the badge
      // does, so the ring and the "N past due" count can't disagree.
      if (canon !== 'Daily') return true;
      if (firstDayKey === null || w.key < firstDayKey) return false;
      if (!w.date) return false;
      const days = Math.round((t0.getTime() - startOfDayLocal(w.date).getTime()) / 86400000);
      return days > 0 && days <= PAST_DUE_DAILY_LOOKBACK;
    }

    // The current period. A Weekly habit pinned to Friday isn't waiting for you
    // on Tuesday — ringing it then would make half the grid amber all week and
    // teach you to ignore the colour.
    if (canon === 'Weekly') return weeklyDueYet(h, today);
    return true;
  };
}

// A Daily habit's off-days (weekdays not in its trackDays) count as a "skip" —
// derived on the fly, never written to the log. This tallies those derived
// skips for the stats/breakdowns, enumerating every day from the earliest
// logged entry through today so the counts match what the calendars show. An
// explicit mark on an off-day always wins (it's a real user action). Returns
// { byMonth: Map<'YYYY-MM', count>, total }.
function offDaySkips(habits, habitLog) {
  const daily = (habits || []).filter(hasCustomTrackDays);
  const empty = { byMonth: new Map(), total: 0 };
  if (daily.length === 0 || !habitLog) return empty;
  let minTs = Infinity;
  for (const k in habitLog) { const ts = periodStart(k); if (ts && ts < minTs) minTs = ts; }
  if (!isFinite(minTs)) return empty;
  const start = new Date(minTs); start.setHours(0, 0, 0, 0);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const byMonth = new Map();
  let total = 0;
  for (const d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    const wd = d.getDay();
    const key = dayKey(d);
    const dayMarks = habitLog[key];
    for (const h of daily) {
      if (habitTrackDays(h).includes(wd)) continue;      // tracked weekday → not a skip
      if (dayMarks && dayMarks[h.id]) continue;          // explicit mark wins
      total++;
      const mKey = key.slice(0, 7);                      // 'YYYY-MM' (matches byMonth bucketing)
      byMonth.set(mKey, (byMonth.get(mKey) || 0) + 1);
    }
  }
  return { byMonth, total };
}

// Period keys in the rolling KPI window for a habit's cadence: last 30 days
// (daily), last 4 weeks (weekly), last 12 months (monthly), last 5 years
// (annual). "Monthly window for daily/weekly, annual for monthly." For Daily
// habits, `trackDays` limits the window to the weekdays the habit is tracked on,
// so untracked days (e.g. weekends) don't drag the completion % down.
// `base` is the day the window ENDS on. Every live reading wants today, which
// is the default; only the forecast in autoPromoteEta() passes a future date,
// because it has to ask what the window will look like once it has rolled on.
function habitWindowKeys(cadence, trackDays, dailyDays = 30, base = new Date()) {
  const canon = cadenceCanon(cadence);
  const now = base;
  const keys = [];
  if (canon === 'Weekly') {
    for (let i = 0; i < 4; i++) keys.push(weekKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i * 7)));
  } else if (canon === 'Monthly') {
    for (let i = 0; i < 12; i++) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); keys.push(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`); }
  } else if (canon === 'Annually') {
    for (let i = 0; i < 5; i++) keys.push(String(now.getFullYear() - i));
  } else {
    const allowed = Array.isArray(trackDays) && trackDays.length > 0 ? trackDays : ALL_WEEKDAYS;
    for (let i = 0; i < dailyDays; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      if (allowed.includes(d.getDay())) keys.push(dayKey(d));
    }
  }
  return keys;
}

// Completion KPI from the log: (Did it + Above & Beyond) ÷ every period in the
// window that you were actually expected to show up for.
//
// A `skipped` period leaves the denominator entirely rather than counting as a
// miss. Skip means "this one did not apply" — it is what PTO mode stamps across
// a holiday (see utils/habitPto) — and scoring a week away as 0% punished you
// for time you had already declared off, so the number read as a decline when
// nothing had declined. Unlogged periods still count against you; only an
// explicit Skip is excused, so this cannot be used to quietly inflate a score.
//
// Falls back to the stored kpi value when the window holds no marks at all (e.g.
// established "Automatically" habits you do not log) and when every period in it
// was skipped — neither leaves any evidence to score, and the second would
// otherwise divide by zero.
// An every-N-months habit's off months were never due — out of the window,
// unless you logged one anyway.
function dueWindowKeys(h, habitLog) {
  // Same for every-N-weeks — and the window stretches to 4 CYCLES rather than
  // 4 weeks, or an every-4-weeks habit would be scored on a single mark.
  const wn = habitWeekEvery(h);
  if (wn > 1) {
    const sun = sundayOf(new Date());
    const out = [];
    for (let i = 0; i < 4 * wn; i++) {
      const k = weekKey(addDaysLocal(sun, -7 * i));
      if (weeklyDueIn(h, k) || habitLog?.[k]?.[h.id] !== undefined) out.push(k);
    }
    return out;
  }
  const keys = habitWindowKeys(h.cadence, h.trackDays);
  if (habitMonthEvery(h) <= 1) return keys;
  return keys.filter(k => monthlyDueIn(h, k) || habitLog?.[k]?.[h.id] !== undefined);
}
function habitKpi(h, habitLog) {
  if (!habitLog) return pctOf(h.kpi);
  const keys = dueWindowKeys(h, habitLog);
  let done = 0, logged = 0, skipped = 0;
  for (const k of keys) {
    const mk = habitLog[k] ? habitLog[k][h.id] : undefined;
    if (mk) logged++;
    if (mk === 'skipped') skipped++;
    else if (mk === 'done' || mk === 'exceeded') done++;
  }
  if (logged === 0) return pctOf(h.kpi);
  const scorable = keys.length - skipped;
  if (scorable <= 0) return pctOf(h.kpi);
  return Math.round((done / scorable) * 100);
}

// ── Auto-promotion to "Automatically" ────────────────────────────────────────
// A daily habit you've kept up in more than 90% of its last 60 LOGGED days
// (Did it, ★ or No — skips and unlogged days are passed over and the walk
// looks further back) is established: it moves to status 'Automatically',
// which is what that status means — tracked for you, no longer something to
// log by hand. The arithmetic lives in utils/habitAutoPromote. A habit needs a
// full 60 logged days before it can qualify — the guard against promoting on
// thin evidence.
// Statuses the rule leaves alone: already promoted, deliberately parked, or
// never begun.
const AUTO_PROMOTE_SKIP_STATUSES = ['Automatically', MUST_TRACK_STATUS, ON_HOLD_STATUS, 'Abandoned', 'Not Started', 'Havent Started'];

/** Completion % over the last 60 logged days, or null when nothing is logged. */
function autoPromoteRate(h, habitLog) {
  const p = autoPromoteNumbers(h, habitLog);
  return p.total ? p.rate : null;
}

/**
 * Should this habit be OFFERED the Automatically status right now?
 *
 * Earning it is not the same as wanting it: a habit you've kept up for two
 * months might be exactly the one you still like ticking off. So this only
 * decides who gets asked — see the prompt in HabitsPage.
 *
 * Two fields remember that the question was answered, so it isn't re-asked
 * on every page load:
 *   autoPromotedAt       you said yes (moving it back later is a decision too)
 *   autoPromoteDeclinedAt you said keep tracking it
 * An answer holds until the habit earns it again on a fresh 60 logged days
 * that all come after it (autoPromoteAnswerExpired) — then it's asked again.
 */
function habitReadyForAuto(h, habitLog) {
  if (cadenceCanon(h.cadence) !== 'Daily') return false;
  if ((h.autoPromotedAt || h.autoPromoteDeclinedAt) && !autoPromoteAnswerExpired(h, habitLog)) return false;
  if (AUTO_PROMOTE_SKIP_STATUSES.includes((h.status || '').trim())) return false;
  return autoPromoteNumbers(h, habitLog).earned;
}

/**
 * The same arithmetic habitReadyForAuto() decides on, broken out so it can be
 * SHOWN before it decides — press and hold a habit name on the Routines page
 * and this is what fills the panel.
 *
 * Unlike the % column next to it, this counts only logged days: the last 60
 * marked Did it, ★ or No, however far back that reaches.
 */
function autoPromoteProgress(h, habitLog) {
  const p = autoPromoteNumbers(h, habitLog);
  const status = (h.status || '').trim();
  return {
    ...p,
    blockedByStatus: AUTO_PROMOTE_SKIP_STATUSES.includes(status) ? status : null,
    // A stale answer (a fresh 60 logged days since) no longer counts as settled.
    settled: autoPromoteAnswerExpired(h, habitLog) ? null
      : h.autoPromotedAt ? 'promoted' : (h.autoPromoteDeclinedAt ? 'declined' : null),
    settledAt: h.autoPromotedAt || h.autoPromoteDeclinedAt || '',
  };
}

// Human-readable label for the rolling KPI window of a cadence (see
// habitWindowKeys). Used to explain the completion % in a hover tooltip.
function habitWindowLabel(cadence) {
  const canon = cadenceCanon(cadence);
  if (canon === 'Weekly') return 'last 4 weeks';
  if (canon === 'Monthly') return 'last 12 months';
  if (canon === 'Annually') return 'last 5 years';
  return 'last 30 days';
}

// Explains the completion KPI shown next to a habit: the numerator/denominator
// and how it's counted. Mirrors the math in habitKpi().
function habitKpiTooltip(h, habitLog) {
  const canon = cadenceCanon(h.cadence);
  const unit = canon === 'Weekly' ? 'week' : canon === 'Monthly' ? 'month' : canon === 'Annually' ? 'year' : 'day';
  const windowLabel = habitWindowLabel(h.cadence);
  if (!habitLog) return `Stored completion value.`;
  const keys = dueWindowKeys(h, habitLog);
  let done = 0, logged = 0, skipped = 0;
  for (const k of keys) {
    const mk = habitLog[k] ? habitLog[k][h.id] : undefined;
    if (mk) logged++;
    if (mk === 'skipped') skipped++;
    else if (mk === 'done' || mk === 'exceeded') done++;
  }
  if (logged === 0) {
    return `Stored completion value — no marks logged in the ${windowLabel}.`;
  }
  // Skipped periods leave the denominator entirely: a Skip means the period did
  // not apply (PTO stamps it across a holiday), so it is neither hit nor miss.
  const scorable = keys.length - skipped;
  if (scorable <= 0) {
    return `Stored completion value — every ${unit} in the ${windowLabel} was skipped.`;
  }
  const pct = Math.round((done / scorable) * 100);
  const skipNote = skipped
    ? `\n${skipped} skipped ${unit}${skipped === 1 ? '' : 's'} excluded — a Skip is not a miss.`
    : '';
  const trackedNote = hasCustomTrackDays(h)
    ? `\nOnly tracked days count — ${trackDaysLabel(h.trackDays)}.`
    : '';
  return `${pct}% completion over the ${windowLabel}.\n`
    + `${done} of ${scorable} ${unit}${scorable === 1 ? '' : 's'} marked “Did it” or “Above & Beyond”.\n`
    + `Every other ${unit} in the window counts, so unlogged ${unit}s count as missed.`
    + skipNote
    + trackedNote;
}

// ---- All-time completion count + streaks ----------------------------------
// Walks a habit's whole history period by period — from the first mark it ever
// got through the current period — and reports:
//   completed  — every period marked "Did it" or "Above & Beyond"
//   current    — the run of completions ending now (an unmarked CURRENT period
//                doesn't break it; the day/week isn't over yet)
//   longest    — the best run ever, plus the period keys it spans
// Streak rules: a completion extends the run. A Skip — explicit, or a Daily
// habit's untracked weekday — is neutral: it neither extends nor breaks. A "No"
// or an unmarked past period breaks it (same as the KPI, where unlogged counts
// as missed). The cadence decides what one "period" is, so a Weekly habit's
// streak counts weeks, not days.
const STREAK_MAX_PERIODS = 4000; // ~11 years of daily history — loop backstop
const EMPTY_STREAK = { completed: 0, current: 0, longest: 0, longestStart: null, longestEnd: null, firstKey: null };
// Stats live in one Map<habitId, stats> built at the page level (walking a whole
// history per habit is too costly to redo per render) — this reads out of it.
const streakOf = (streaks, h) => (streaks && streaks.get(h?.id)) || EMPTY_STREAK;
function habitStreakStats(h, habitLog) {
  const empty = EMPTY_STREAK;
  const id = h?.id;
  const log = habitLog || {};
  if (!id) return empty;
  const canon = cadenceCanon(h.cadence);

  // Earliest period this habit was ever marked — the start of its history.
  let firstTs = null, firstKey = null;
  for (const k in log) {
    if (cadenceOfKey(k) !== canon) continue;
    if (log[k] && log[k][id] !== undefined) {
      const ts = periodStart(k);
      if (firstTs === null || ts < firstTs) { firstTs = ts; firstKey = k; }
    }
  }
  if (firstTs === null) return empty;

  // periodStart() returns a UTC instant; step through LOCAL dates so periodKey()
  // (which reads local date parts) lands on the same keys the log uses.
  const s = new Date(firstTs);
  const cursor = new Date(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate());
  const todayKey = periodKey(canon);
  const today = startOfDayLocal(new Date());

  let completed = 0, run = 0, runStart = null;
  let current = 0, longest = 0, longestStart = null, longestEnd = null;
  for (let i = 0; i < STREAK_MAX_PERIODS; i++) {
    if (startOfDayLocal(cursor) > today) break;
    const key = periodKey(canon, cursor);
    const mark = log[key] ? log[key][id] : undefined;
    // Daily habits limited to certain weekdays: an off-day with no explicit mark
    // is a derived skip — neutral, exactly as the strip renders it.
    const offDay = (canon === 'Daily' || canon === 'Monthly') && !mark && !tracksDate(h, cursor);

    if (mark === 'done' || mark === 'exceeded') {
      completed++;
      if (run === 0) runStart = key;
      run++;
      if (run > longest) { longest = run; longestStart = runStart; longestEnd = key; }
    } else if (mark === 'skipped' || offDay) {
      // Neutral — carries the run across without extending it.
    } else if (mark === 'missed') {
      run = 0; runStart = null;
    } else if (key !== todayKey) {
      run = 0; runStart = null; // unmarked past period → break
    }
    if (key === todayKey) { current = run; break; }

    if (canon === 'Weekly') cursor.setDate(cursor.getDate() + 7);
    else if (canon === 'Monthly') cursor.setMonth(cursor.getMonth() + 1);
    else if (canon === 'Annually') cursor.setFullYear(cursor.getFullYear() + 1);
    else cursor.setDate(cursor.getDate() + 1);
  }
  return { completed, current, longest, longestStart, longestEnd, firstKey };
}

// Plural period noun for the streak read-outs ("12 days", "3 weeks").
function periodNounPlural(cadence, n) {
  const noun = periodNoun(cadence);
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

// Hover text for a habit's streak badge / stat tile — spells out the counts and
// the rules behind them so the number is never a mystery.
function habitStreakTooltip(h, st) {
  const noun = periodNoun(h.cadence);
  const lines = [
    `${periodNounPlural(h.cadence, st.completed)} completed all-time`,
    `Current streak: ${periodNounPlural(h.cadence, st.current)}`,
    `Longest streak: ${periodNounPlural(h.cadence, st.longest)}${st.longestStart ? ` (${periodLabel(st.longestStart)}${st.longestEnd && st.longestEnd !== st.longestStart ? ` → ${periodLabel(st.longestEnd)}` : ''})` : ''}`,
    `Skips don’t break a streak — a “No” or an empty past ${noun} does.`,
  ];
  return lines.join('\n');
}

// Targets a pasted habits column can map to (the editable fields + Cadence).
const HABIT_IMPORT_TARGETS = [...HABIT_FIELDS, { key: 'cadence', label: 'Cadence' }];
// Header text → field key, for auto-mapping pasted columns.
const HABIT_HEADER_SYNONYMS = {
  kpi: 'kpi', '%': 'kpi', completion: 'kpi',
  routine: 'routine',
  'daily routine': 'dailyOrder', 'daily routine #': 'dailyOrder', 'daily #': 'dailyOrder', dailyorder: 'dailyOrder', 'daily order': 'dailyOrder', order: 'dailyOrder', '#': 'dailyOrder',
  habit: 'name', name: 'name', 'habit name': 'name',
  cue: 'cue', 'cue / trigger': 'cue', 'cue/trigger': 'cue', trigger: 'cue', '1st cue': 'cue', 'first cue': 'cue',
  '2nd cue': 'cue2', 'second cue': 'cue2', cue2: 'cue2',
  craving: 'craving', response: 'response', reward: 'reward', age: 'age', status: 'status',
  'start date': 'startDate', startdate: 'startDate', start: 'startDate', date: 'startDate',
  cadence: 'cadence', frequency: 'cadence',
};
function autoMapHabitColumns(columns) {
  return columns.map(c => HABIT_HEADER_SYNONYMS[(c || '').trim().toLowerCase()] || '');
}

export function HabitsPage({ onBack, user }) {
  const [habits, setHabits] = useState([]);
  const [habitLog, setHabitLog] = useState({});
  // Which habitLog cells the automation engine set (mirrors habitLog; value is
  // the mark it wrote). Drives the "(A)" badge on auto-logged marks.
  const [habitLogAuto, setHabitLogAuto] = useState({});
  // Automatic-tracking rules (see AUTO_SOURCES). Stored on the user doc as
  // `habitAutomations`; authored on the Automatic tab.
  const [automations, setAutomations] = useState([]);
  // PTO mode: date ranges over which every due habit is auto-stamped Skip.
  // Stored on the user doc as `habitPto` and shared with the mobile app.
  const [ptoRanges, setPtoRanges] = useState([]);
  // PTO days from the Rally PTO page (`habitPtoRally`, synced hourly by
  // api/sync-rally-pto.js). Read-only here; merged into `allPto` below.
  const [ptoRally, setPtoRally] = useState([]);
  // Rally PTO days you've chosen to ignore, as day keys (`habitPtoIgnored`,
  // shared with the mobile app).
  const [ptoIgnored, setPtoIgnored] = useState([]);
  // Hand-set order of the routine groups on the Routines tab, per cadence:
  // { Daily: ['Morning', 'Lunch', ''], Weekly: [...] } ('' = No routine).
  // Stored on the user doc as `habitRoutineOrder`. Routines not listed keep
  // the built-in order, after the listed ones.
  const [routineOrder, setRoutineOrder] = useState({});
  // Saved status-menu options (users/{uid}.habitStatusOptions); empty = the built-ins.
  const [statusOptionsSaved, setStatusOptionsSaved] = useState([]);
  const [ptoOpen, setPtoOpen] = useState(false);
  // Marks PTO left on days just taken off it, waiting on "clear them?".
  const [ptoLeftover, setPtoLeftover] = useState([]);
  const [ptoDraft, setPtoDraft] = useState({ start: '', end: '', label: '' });
  // All-time completions + streaks, computed once per (habits, log) change —
  // walking the whole history is O(periods) per habit, so the Routines rows, the
  // KPI board and the habit popup all read from this one map.
  const streaks = useMemo(() => {
    const m = new Map();
    for (const h of habits) m.set(h.id, habitStreakStats(h, habitLog));
    return m;
  }, [habits, habitLog]);
  // Habits whose id is targeted by an enabled automation rule. Drives the "(A)"
  // badge shown next to the habit's name in the Routines / History tables.
  const autoTrackedIds = useMemo(() => {
    const s = new Set();
    for (const r of automations || []) {
      if (r && r.enabled && r.habitId) s.add(r.habitId);
    }
    return s;
  }, [automations]);
  // Per-cell auto-tracking status from the engine ("why it was / wasn't
  // recorded"), keyed { [periodKey]: { [habitId]: { reason, ... } } }. Drives
  // the hover tooltip on auto-tracked habits' cells.
  const [habitAutoStatus, setHabitAutoStatus] = useState({});
  // Hover-tooltip text for one cell of an auto-tracked habit: the engine's
  // recorded reason when we have one for that period, else a rule-based
  // explanation. Returns '' for habits that aren't auto-tracked.
  const autoStatusFor = useMemo(() => {
    const rulesByHabit = new Map();
    for (const r of automations || []) {
      if (r?.enabled && r.habitId) {
        if (!rulesByHabit.has(r.habitId)) rulesByHabit.set(r.habitId, []);
        rulesByHabit.get(r.habitId).push(r);
      }
    }
    return (habitId, key, mark) => {
      if (!autoTrackedIds.has(habitId)) return '';
      const st = habitAutoStatus?.[key]?.[habitId];
      if (st?.reason) return `Automatic — ${st.reason}`;
      const labels = (rulesByHabit.get(habitId) || [])
        .map(r => triggerDef(r.source, r.trigger, habits.find(h => h.id === habitId))?.label)
        .filter(Boolean);
      const when = labels.length ? labels.join(' or ').toLowerCase() : 'a linked event happens';
      return mark
        ? `Auto-tracked — marks when ${when}.`
        : `Auto-tracked — marks when ${when}. Nothing auto-recorded for this period yet.`;
    };
  }, [automations, autoTrackedIds, habitAutoStatus, habits]);
  // Manual "next log date" override per non-daily cadence, e.g.
  // { Weekly: '2026-07-20', Monthly: '2026-08-01', Annually: '2027-01-01' }.
  // Empty/absent → the auto-computed next-log date is shown instead.
  const [habitNextLog, setHabitNextLog] = useState({});
  const [loading, setLoading] = useState(true);
  // True once the SERVER's habits have arrived — the refresh rotation waits for
  // it so it never moves habits around in a stale cache or the demo seed.
  const [remoteHabitsReady, setRemoteHabitsReady] = useState(false);
  // ---- Offline sync state (drives the strip under the header) ----
  // Everything the page writes goes through habitOfflineStore's queue; this is
  // the only thing that says out loud whether it has actually landed.
  const readSyncState = () => ({
    pending: pendingCount(), failed: failedCount(), flushing: isFlushing(), syncedAt: lastSyncedAt(),
  });
  const [syncState, setSyncState] = useState(readSyncState);
  useEffect(() => subscribeHabitSync(() => setSyncState(readSyncState())), []);
  // Retry whenever a connection looks plausible again (back online, tab
  // refocused, or a slow minute with work still waiting).
  useEffect(() => startAutoFlush(user?.uid), [user?.uid]);
  const [tab, setTab] = useState('routines');
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  // Pasted habit-import column mapping: per-column field key ('' = ignore).
  const [importMapping, setImportMapping] = useState([]);
  // Which habit's detail popup is open (by id). Derived from habits each render
  // so edits/deletes keep the popup in sync.
  const [openHabitId, setOpenHabitId] = useState(null);
  // Set to a habit id to force its normal edit popup even when it would
  // otherwise open the review (the "Edit this habit" button in there).
  const [detailForId, setDetailForId] = useState(null);
  // The habit "+ Add habit" just created, so closing without naming it can
  // discard the row instead of leaving a blank one behind.
  const [newHabitId, setNewHabitId] = useState(null);
  // The day-menu popup: { habitId, key, label } for the cell being edited.
  const [dayMenu, setDayMenu] = useState(null);
  // The "move to routine" popup (by habit id), opened by double-clicking a
  // habit on the Routines tab.
  const [moveHabitId, setMoveHabitId] = useState(null);
  // The routine pending deletion (shows the delete-routine confirm modal).
  const [deleteRoutineName, setDeleteRoutineName] = useState(null);
  // "Yesterday never got logged" banner: whether its backfill panel is expanded,
  // and the day key it was dismissed FOR (persisted, so hiding it today doesn't
  // hide tomorrow's).
  const [yOpen, setYOpen] = useState(false);
  const [yDismissedKey, setYDismissedKey] = useState(() => {
    try { return localStorage.getItem(Y_DISMISS_KEY); } catch { return null; }
  });
  const openHabit = openHabitId ? habits.find(h => h.id === openHabitId) || null : null;
  const moveHabit = moveHabitId ? habits.find(h => h.id === moveHabitId) || null : null;
  // Opening the review habit shows the automatic check-in, unless you asked for
  // that habit's own settings. `detailForId` is compared to the open id rather
  // than being a boolean, so it can't leak onto the next habit you open.
  const reviewHabitOpen = !!openHabit && isReviewHabit(openHabit) && detailForId !== openHabit.id;
  // Closing the popup for a habit that was just created and never named
  // discards it. "+ Add habit" has to write the row before the popup can edit
  // it (the editor saves per keystroke), so without this, opening the form and
  // changing your mind would leave a blank habit behind every time.
  const closeHabitPopup = useCallback(() => {
    if (newHabitId && openHabitId === newHabitId) {
      const h = habits.find(x => x.id === newHabitId);
      if (h && !(h.name || '').trim()) persist(habits.filter(x => x.id !== newHabitId));
    }
    setNewHabitId(null);
    setOpenHabitId(null);
    setDetailForId(null);
  }, [newHabitId, openHabitId, habits]);

  useEffect(() => {
    let cancelled = false;
    // Paint from the offline cache FIRST, with any queued edits replayed on
    // top, so the page opens and is usable with no connection at all (and
    // instantly on a slow one). The network load below then overwrites it.
    const cached = readHabitCache();
    if (cached && Array.isArray(cached.habits) && cached.habits.length > 0) {
      const local = replayQueue({
        habits: cached.habits,
        habitLog: cached.habitLog || {},
        automations: cached.automations,
        habitLogAuto: cached.habitLogAuto || {},
        habitNextLog: cached.habitNextLog,
      });
      setHabits(local.habits);
      setHabitLog(local.habitLog);
      if (Array.isArray(local.automations)) setAutomations(local.automations);
      setHabitLogAuto(local.habitLogAuto);
      if (local.habitNextLog && typeof local.habitNextLog === 'object') setHabitNextLog(local.habitNextLog);
      setLoading(false);
    }
    (async () => {
      try {
        const [remote, remoteLog, remoteAuto, remoteLogAuto, remoteNextLog, remoteAutoStatus, remotePto] = await Promise.all([
          user?.uid ? loadField(user.uid, 'habits') : null,
          // Reads users/{uid}/habitLog/{YYYY}, migrating the legacy user-doc
          // field across on the first load after deploy.
          user?.uid ? loadHabitLog(user.uid) : null,
          user?.uid ? loadField(user.uid, 'habitAutomations') : null,
          user?.uid ? loadHabitLogAuto(user.uid) : null,
          user?.uid ? loadField(user.uid, 'habitNextLog') : null,
          user?.uid ? loadHabitAutoStatus(user.uid) : null,
          user?.uid ? loadField(user.uid, 'habitPto') : null,
        ]);
        if (user?.uid) {
          // Together, never Rally alone: a Rally day whose "ignored" hadn't
          // arrived yet would get stamped Skip in the gap.
          Promise.all([loadField(user.uid, 'habitPtoRally'), loadField(user.uid, 'habitPtoIgnored')])
            .then(([rally, ignored]) => {
              if (cancelled) return;
              setPtoIgnored(normalizePtoIgnored(replayQueue({ habitPtoIgnored: ignored }).habitPtoIgnored));
              setPtoRally(normalizePtoRanges(rally));
            })
            .catch(() => {});
        }
        if (cancelled) return;
        setPtoRanges(normalizePtoRanges(remotePto));
        // Not part of the offline cache or the Promise.all above: a failed
        // read just leaves the built-in options, which is what it shows anyway.
        if (user?.uid) {
          loadField(user.uid, 'habitRoutineOrder')
            .then(v => { if (!cancelled && v && typeof v === 'object' && !Array.isArray(v)) setRoutineOrder(v); })
            .catch(() => {});
          loadField(user.uid, 'habitStatusOptions')
            .then(v => { if (!cancelled) setStatusOptionsSaved(sanitizeStatusOptions(v)); })
            .catch(() => {});
        }
        // Cache the server's answer, then replay anything still queued on top
        // of it — otherwise a load landing while edits are unsynced would paint
        // the older server copy over them and marks would appear to un-log.
        cacheRemote({
          habits: remote,
          habitLog: remoteLog,
          automations: remoteAuto,
          habitLogAuto: remoteLogAuto,
          habitNextLog: remoteNextLog,
        });
        const merged = replayQueue({
          habits: remote,
          habitLog: (remoteLog && typeof remoteLog === 'object') ? remoteLog : {},
          automations: remoteAuto,
          habitLogAuto: (remoteLogAuto && typeof remoteLogAuto === 'object') ? remoteLogAuto : {},
          habitNextLog: remoteNextLog,
        });
        const loadedLog = merged.habitLog;
        if (Array.isArray(merged.habits) && merged.habits.length > 0) {
          setHabits(merged.habits);
          setRemoteHabitsReady(true);
          // Established daily habits are OFFERED the Automatically status here
          // rather than moved into it (see habitReadyForAuto). Checked on load,
          // against the data we just fetched, rather than in an effect watching
          // habits — a watcher would re-check on every local edit, and the only
          // thing that changes the answer is the log moving under us.
          const ready = merged.habits.filter(h => habitReadyForAuto(h, loadedLog));
          if (ready.length > 0) {
            setAutoPromotePrompts(ready.map(h => ({
              id: h.id,
              name: h.name || 'Untitled habit',
              rate: Math.round(autoPromoteRate(h, loadedLog) || 0),
            })));
          }
        } else if (!cached) setHabits(seedHabits());
        setHabitLog(loadedLog);
        if (Array.isArray(merged.automations)) setAutomations(merged.automations);
        setHabitLogAuto(merged.habitLogAuto);
        if (merged.habitNextLog && typeof merged.habitNextLog === 'object') setHabitNextLog(merged.habitNextLog);
        if (remoteAutoStatus && typeof remoteAutoStatus === 'object') setHabitAutoStatus(remoteAutoStatus);
      } catch {
        // Offline, or the read failed. Whatever the cache already painted
        // stands — seeding demo habits over real cached data would look
        // exactly like losing them.
        if (!cancelled && !cached) setHabits(seedHabits());
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.uid]);

  /**
   * Live updates, so the page tracks the phone instead of freezing at whatever
   * it read on mount.
   *
   * Before this the page loaded once and never looked again: ticking a habit on
   * the phone changed nothing on an open tab until you reloaded it. The mobile
   * app has had its own listeners for a while, which is why the website→phone
   * direction already felt instant and phone→website did not.
   *
   * Three separate subscriptions because the data is in three places, and each
   * has to survive the same hazard — a snapshot must never paint over an edit
   * made here that the server hasn't caught up with:
   *
   *   marks    users/{uid}/habitLog|habitLogAuto/{YYYY}. Written with a
   *            transaction, which produces no local pending-write event, so
   *            Firestore's own read-your-writes doesn't cover them and
   *            reconcileMarks has to force the just-written ones.
   *   fields   habits / automations / next-up / PTO on the user doc. Plain
   *            writes, so skipping hasPendingWrites is enough; queued edits are
   *            still replayed on top.
   *
   * Nothing here touches `loading` — the load effect owns that, and a snapshot
   * arriving first must not uncover an empty page.
   */
  useEffect(() => {
    if (!user?.uid) return undefined;
    const unsubLog = subscribeToHabitLog(user.uid, (remote) => {
      setHabitLog(reconcileMarks(remote, 'manual'));
    });
    const unsubAuto = subscribeToHabitLogAuto(user.uid, (remote) => {
      setHabitLogAuto(reconcileMarks(remote, 'auto'));
    });
    const unsubFields = subscribeToUserFields(
      user.uid,
      ['habits', 'habitAutomations', 'habitNextLog', 'habitPto', 'habitPtoRally', 'habitPtoIgnored', 'habitRoutineOrder'],
      (fields) => {
        // Replay the queue over the snapshot for the same reason the load
        // effect does: unsynced edits outrank the server's older answer.
        const merged = replayQueue({
          habits: fields.habits,
          automations: fields.habitAutomations,
          habitNextLog: fields.habitNextLog,
          habitPtoIgnored: fields.habitPtoIgnored,
        });
        // An empty habits array is how a partial or rules-blocked snapshot
        // reads, and it's never a real answer — there is no "delete them all".
        if (Array.isArray(merged.habits) && merged.habits.length > 0) setHabits(merged.habits);
        if (Array.isArray(merged.automations)) setAutomations(merged.automations);
        if (merged.habitNextLog && typeof merged.habitNextLog === 'object') {
          setHabitNextLog(merged.habitNextLog);
        }
        if (Array.isArray(fields.habitPto)) setPtoRanges(normalizePtoRanges(fields.habitPto));
        if (Array.isArray(merged.habitPtoIgnored)) setPtoIgnored(normalizePtoIgnored(merged.habitPtoIgnored));
        if (Array.isArray(fields.habitPtoRally)) setPtoRally(normalizePtoRanges(fields.habitPtoRally));
        if (fields.habitRoutineOrder && typeof fields.habitRoutineOrder === 'object' && !Array.isArray(fields.habitRoutineOrder)) {
          setRoutineOrder(fields.habitRoutineOrder);
        }
      },
    );
    return () => { unsubLog(); unsubAuto(); unsubFields(); };
  }, [user?.uid]);

  // Habits that have earned the Automatically status and are waiting on your
  // answer. Filled by the load effect, emptied as you decide.
  const [autoPromotePrompts, setAutoPromotePrompts] = useState([]);

  /**
   * Record the answer for one or more offered habits.
   *
   * Yes moves the habit and stamps `autoPromotedAt`; no stamps
   * `autoPromoteDeclinedAt` and changes nothing else. Either way the stamp is
   * what stops the offer coming back on the next load.
   *
   * Takes a LIST so "keep them all" is one write and one save rather than one
   * per habit racing each other through the same `habits` state.
   */
  function resolveAutoPromotes(ids, accept) {
    const set = new Set(ids);
    if (set.size === 0) return;
    const stamp = new Date().toISOString();
    persist(habits.map(h => {
      if (!set.has(h.id)) return h;
      return accept
        ? { ...h, status: 'Automatically', autoPromotedAt: stamp }
        : { ...h, autoPromoteDeclinedAt: stamp };
    }));
    setAutoPromotePrompts(prev => prev.filter(p => !set.has(p.id)));
  }

  // Every write on this page goes through the offline queue: it updates the
  // local cache, records the edit durably, and pushes when a connection allows.
  // These used to call saveField(...).catch(() => {}) directly, which meant an
  // edit made with no connection vanished without ever saying so.
  function persist(next) {
    // Every status change gets its Auto Review dates stamped here, whichever
    // control made it (status menus, the promotion prompt, the review's
    // "Not any more").
    next = stampAutoStatusChanges(habits, next, dayKey(new Date()));
    setHabits(next);
    if (user?.uid) queueFieldWrite(user.uid, 'habits', next);
  }

  // The refresh rotation: keeps one Automatically habit out on the Current tab
  // as Refreshing for REFRESH_DAYS, then sends it back and the next one out.
  // advanceAutoRefresh returns the same array when there's nothing to do, so
  // this settles after one write.
  useEffect(() => {
    if (!remoteHabitsReady || !user?.uid) return;
    const next = advanceAutoRefresh(habits, dayKey(new Date()));
    if (next !== habits) persist(next);
    // persist only reads `habits`, which is already a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteHabitsReady, user?.uid, habits]);
  function persistAutomations(next) {
    setAutomations(next);
    if (user?.uid) queueFieldWrite(user.uid, 'habitAutomations', next);
  }
  function persistStatusOptions(nextOptions, renames = []) {
    const clean = sanitizeStatusOptions(nextOptions);
    setStatusOptionsSaved(clean);
    if (user?.uid) queueFieldWrite(user.uid, 'habitStatusOptions', clean);
    // Renaming a status you added moves the habits on it along with it.
    let next = habits;
    for (const [from, to] of renames) next = renameStatusOnHabits(next, from, to);
    if (next !== habits) persist(next);
  }
  function persistPto(next, nextIgnored = ptoIgnored) {
    const clean = normalizePtoRanges(next);
    const ignored = normalizePtoIgnored(nextIgnored);
    // Taking days off PTO clears the Skips it left there. A Done, or a mark on
    // an automatic habit, may not be PTO's, so those are offered instead.
    // Earlier offers stay unless the new ranges cover them again.
    const after = effectivePtoRanges(clean, ptoRally, ignored);
    const leftover = ptoLeftoverCells(habits, habitLog, automations, allPto, after);
    const isPtoSkip = c => c.mark === 'skipped' && !autoTrackedIds.has(c.habitId);
    setMarksForCells(leftover.filter(isPtoSkip), null, { onlyIf: 'skipped' });
    const fresh = leftover.filter(c => !isPtoSkip(c));
    const covered = ptoSkipCells(habits, automations, after);
    const isFresh = new Set(fresh.map(c => `${c.key}|${c.habitId}`));
    setPtoLeftover(prev => [
      ...prev.filter(c => !isFresh.has(`${c.key}|${c.habitId}`) && !covered.has(`${c.key}|${c.habitId}`)),
      ...fresh,
    ]);
    // Write only what changed, so ignoring a Rally day can't push a stale copy
    // of the booked ranges over an edit from the phone, or the reverse.
    if (JSON.stringify(clean) !== JSON.stringify(ptoRanges)) {
      setPtoRanges(clean);
      if (user?.uid) queueFieldWrite(user.uid, 'habitPto', clean);
    }
    if (ignored.join() !== ptoIgnored.join()) {
      setPtoIgnored(ignored);
      if (user?.uid) queueFieldWrite(user.uid, 'habitPtoIgnored', ignored);
    }
  }

  // "Auto-skip rest days" — a one-tap wrapper over the Automatic engine's
  // workout rule. On = an enabled prepday `workout_logged` rule that marks the
  // habit Did-it on workout days and (via elseMark) Skip on a finished rest day
  // (a past day with no workout) — or No ✕ once that's the 2nd day in a row with
  // no workout (streakMark, defaulted by the engine). Off = remove our rule, or
  // just drop the skip if the user has customized it into something else.
  const workoutRuleFor = (habitId) => (automations || []).find(
    r => r?.habitId === habitId && r.source === 'prepday' && r.trigger === 'workout_logged',
  );
  const isWorkoutAutoSkipOn = (habitId) => {
    const r = workoutRuleFor(habitId);
    return !!(r && r.enabled && r.elseMark === 'skipped');
  };
  function setWorkoutAutoSkip(habitId, on) {
    const existing = workoutRuleFor(habitId);
    if (on) {
      if (existing) {
        persistAutomations(automations.map(r => r.id === existing.id
          ? { ...r, enabled: true, mark: r.mark || 'done', elseMark: 'skipped' }
          : r));
      } else {
        persistAutomations([...(automations || []), {
          id: makeHabitId(), habitId, source: 'prepday', trigger: 'workout_logged',
          threshold: '', mark: 'done', elseMark: 'skipped', enabled: true, logic: '',
        }]);
      }
      return;
    }
    if (!existing) return;
    // Only remove the rule outright when it's the plain one we created; if it
    // carries other customization, just stop the skip so we don't nuke it.
    const isOurs = existing.mark === 'done' && existing.elseMark === 'skipped' && !existing.threshold;
    persistAutomations(isOurs
      ? automations.filter(r => r.id !== existing.id)
      : automations.map(r => r.id === existing.id ? { ...r, elseMark: '' } : r));
  }
  // Set (dateStr = 'YYYY-MM-DD') or clear (empty) the manual next-log date for a
  // cadence. Empty removes the key so the section falls back to auto-compute.
  function setNextLogDate(cadence, dateStr) {
    setHabitNextLog(prev => {
      const next = { ...prev };
      if (dateStr) next[cadence] = dateStr;
      else delete next[cadence];
      if (user?.uid) queueFieldWrite(user.uid, 'habitNextLog', next);
      return next;
    });
  }

  // The mark for a habit in its current cadence period (today / this week /
  // this month / this year).
  function markOf(h) {
    const bucket = habitLog[habitPeriodKey(h)];
    return bucket ? bucket[h.id] : undefined;
  }

  // Taking a cell back from the automation engine. `habitLogAuto` is how the
  // engine remembers which cells are ITS work: it may revise its own guess (a
  // rest-day Skip becomes a ✓ once a workout turns up), but never a mark you
  // made. So the moment you pick a mark by hand, drop the cell from that map —
  // that's what makes a manual override permanent instead of lasting until the
  // next hourly run.
  //
  // A manual ERASE deliberately keeps the entry: an empty cell the engine once
  // filled is how it knows you cleared it on purpose and it mustn't refill.
  function claimCellsFromEngine(cells) {
    setHabitLogAuto(prev => {
      const removed = [];
      const next = { ...prev };
      for (const { habitId, key } of cells) {
        if (next[key]?.[habitId] === undefined) continue;
        const bucket = { ...next[key] };
        delete bucket[habitId];
        if (Object.keys(bucket).length === 0) delete next[key];
        else next[key] = bucket;
        removed.push({ key, habitId, mark: null });
      }
      if (removed.length === 0) return prev;
      // Only these cells are written, merged into the server's copy — never the
      // whole year from this tab's state (see habitLogYears.saveMarkCells).
      if (user?.uid) {
        for (const cell of removed) {
          queueMark(user.uid, { key: cell.key, habitId: cell.habitId, mark: cell.mark, kind: 'auto' });
        }
      }
      return next;
    });
  }

  // Toggle a habit's mark for its current period. Tapping the active mark
  // again clears it. Persists to Firestore (web↔mobile) — just this one cell,
  // merged into the stored year, so a mark made elsewhere since this page
  // loaded isn't overwritten.
  function onMark(h, mark) {
    const key = habitPeriodKey(h);
    if (markOf(h) !== mark) claimCellsFromEngine([{ habitId: h.id, key }]); // setting, not toggling off
    setHabitLog(prev => {
      const bucket = { ...(prev[key] || {}) };
      const clearing = bucket[h.id] === mark;
      if (clearing) delete bucket[h.id];
      else bucket[h.id] = mark;
      const next = { ...prev, [key]: bucket };
      if (Object.keys(bucket).length === 0) delete next[key];
      if (user?.uid) {
        queueMark(user.uid, { key, habitId: h.id, mark: clearing ? null : mark });
      }
      return next;
    });
  }
  // Set (or erase, when mark is null) a habit's mark for an arbitrary period
  // key — used by the day-menu so you can edit any day in the week strip, not
  // just today.
  function setMarkForKey(habitId, key, mark) {
    if (mark) claimCellsFromEngine([{ habitId, key }]);
    setHabitLog(prev => {
      const bucket = { ...(prev[key] || {}) };
      if (!mark) delete bucket[habitId];
      else bucket[habitId] = mark;
      const next = { ...prev, [key]: bucket };
      if (Object.keys(bucket).length === 0) delete next[key];
      if (user?.uid) queueMark(user.uid, { key, habitId, mark: mark || null });
      return next;
    });
  }
  // Booked here + synced from Rally, less the Rally days being ignored:
  // everything PTO mode runs on.
  const allPto = useMemo(() => effectivePtoRanges(ptoRanges, ptoRally, ptoIgnored), [ptoRanges, ptoRally, ptoIgnored]);
  // What the editor lists: Rally ranges whole, so an ignored one can come back.
  const listedPto = useMemo(() => effectivePtoRanges(ptoRanges, ptoRally), [ptoRanges, ptoRally]);
  const activePto = useMemo(() => activePtoRange(allPto), [allPto]);
  // The cells that go back to Skip when blanked, so the grid can put a real
  // mark over a PTO Skip with a plain click.
  const ptoSkips = useMemo(() => ptoSkipCells(habits, automations, allPto), [habits, automations, allPto]);
  // Habits that can be linked to the PTO-day notification: not bad, not parked.
  const ptoCandidates = useMemo(() => ptoNotifyCandidates(habits), [habits]);

  // Skips this tab stamped, and the ranges it stamped them from. A tab waking up
  // still holds the old ranges for a moment and can stamp a day that was taken
  // off PTO elsewhere; when the new ranges land, it takes back its own.
  const ptoStamped = useRef(new Set());
  const ptoSeen = useRef([]);
  useEffect(() => {
    if (loading || !user?.uid || ptoSeen.current === allPto) return;
    const before = ptoSeen.current;
    ptoSeen.current = allPto;
    const mine = ptoLeftoverCells(habits, habitLog, automations, before, allPto)
      .filter(c => c.mark === 'skipped' && ptoStamped.current.has(`${c.key}|${c.habitId}`));
    if (mine.length > 0) setMarksForCells(mine, null, { onlyIf: 'skipped' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user?.uid, allPto]);

  // PTO: stamp Skip on every cell a range covers that doesn't have a mark yet.
  //
  // Runs on any change to the ranges, the habits or the log — which is what
  // makes it backfill. Set a range after a trip, or come home to a week the app
  // never saw, and the days fill in on this pass rather than needing you to
  // have opened the app each morning.
  //
  // Converges: the cells it writes are exactly the ones it then sees as marked,
  // so the next run computes an empty list. Waits for `loading` so it can't
  // stamp against a half-loaded log and overwrite nothing it should.
  useEffect(() => {
    if (loading || !user?.uid) return;
    const cells = ptoCellsToStamp(habits, habitLog, automations, allPto);
    // Mostly Skip; a habit with `ptoDone` gets Done.
    for (const mark of ['skipped', 'done']) {
      const group = cells.filter(c => c.mark === mark);
      if (group.length === 0) continue;
      if (mark === 'skipped') for (const c of group) ptoStamped.current.add(`${c.key}|${c.habitId}`);
      setMarksForCells(group, mark, { fill: true });
    }
    // setMarksForCells is stable enough for this — it only reads state through
    // the functional updater.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user?.uid, habits, habitLog, automations, allPto]);

  // Checklist items linked to another habit read their tick from it, so a
  // habit marked done anywhere — its own row, the phone, an automation — shows
  // ticked in every checklist that links it.
  const linkedDone = useMemo(() => linkedDoneLookup(habits, habitLog, h => habitPeriodKey(h)), [habits, habitLog]);

  // …and when that finishes a checklist, the checklist's habit is marked Did
  // it, the same as ticking its last item by hand. Only habits still unmarked
  // for the period and due now; once marked they drop out, so this converges.
  useEffect(() => {
    if (loading || !user?.uid) return;
    const cells = checklistsCompletedByLinks(habits, habitLog, {
      periodKeyOf: h => habitPeriodKey(h), dueNow: h => habitDueNow(h), linkedDone,
    });
    if (cells.length > 0) setMarksForCells(cells, 'done');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user?.uid, habits, habitLog, linkedDone]);

  // Bulk set (or erase, when mark is null) many cells at once — used by the
  // weekly table's bulk-edit mode. `cells` is [{ habitId, key }, …]. One state
  // update + one Firestore write for the whole batch. `fill` writes only where
  // there's no mark yet, here and on the server (PTO's automatic marks);
  // `onlyIf` writes only where the cell still holds that mark.
  function setMarksForCells(cells, mark, { fill = false, onlyIf } = {}) {
    if (!cells || cells.length === 0) return;
    if (mark) claimCellsFromEngine(cells);
    setHabitLog(prev => {
      const next = { ...prev };
      for (const { habitId, key } of cells) {
        const bucket = { ...(next[key] || {}) };
        if (fill && bucket[habitId] !== undefined) continue;
        if (onlyIf && bucket[habitId] !== onlyIf) continue;
        if (!mark) delete bucket[habitId];
        else bucket[habitId] = mark;
        if (Object.keys(bucket).length === 0) delete next[key];
        else next[key] = bucket;
      }
      if (user?.uid) {
        queueMarks(user.uid, cells.map(c => ({ key: c.key, habitId: c.habitId, mark: mark || null, fill, onlyIf })));
      }
      return next;
    });
  }
  // Merge an imported history map ({ key: { habitId: mark } }) into habitLog.
  // `clearBlanks` ({ periodKey: Set(habitId) }) undoes the stray Skip marks an
  // earlier import wrote for every dash in the sheet. Deliberately narrow: only
  // a 'skipped' mark is removed, so a Did it / No you logged by hand on a day
  // the sheet says nothing about survives.
  function mergeHabitLog(incoming, clearBlanks) {
    setHabitLog(prev => {
      const next = { ...prev };
      // The cells this import actually changes, collected as we go — an import
      // touches a lot of history, and writing those years wholesale would take
      // every OTHER mark in them from this tab's copy too.
      const cells = [];
      for (const key of Object.keys(incoming)) {
        next[key] = { ...(next[key] || {}), ...incoming[key] };
        for (const id of Object.keys(incoming[key])) {
          cells.push({ key, habitId: id, mark: incoming[key][id] });
        }
      }
      for (const key of Object.keys(clearBlanks || {})) {
        if (!next[key]) continue;
        let row = next[key];
        for (const id of clearBlanks[key]) {
          if (row[id] !== 'skipped') continue;
          if (row === next[key]) row = next[key] = { ...row };
          delete row[id];
          cells.push({ key, habitId: id, mark: null });
        }
        if (Object.keys(next[key]).length === 0) delete next[key];
      }
      if (user?.uid && cells.length > 0) queueMarks(user.uid, cells);
      return next;
    });
  }
  // Pasted history for one bad habit (BadHabitDetail's "Import history"):
  // every slip day gets the slip mark, and each day in `clearKeys` loses one.
  // Only these cells are written, in one batch, like mergeHabitLog.
  function importBadHabitHistory(habitId, slipKeys, clearKeys = []) {
    setHabitLog(prev => {
      const next = { ...prev };
      const cells = [];
      for (const key of slipKeys) {
        if (next[key]?.[habitId] === BAD_HABIT_MARK) continue;
        next[key] = { ...(next[key] || {}), [habitId]: BAD_HABIT_MARK };
        cells.push({ key, habitId, mark: BAD_HABIT_MARK });
      }
      for (const key of clearKeys) {
        if (next[key]?.[habitId] === undefined) continue;
        const bucket = { ...next[key] };
        delete bucket[habitId];
        if (Object.keys(bucket).length === 0) delete next[key];
        else next[key] = bucket;
        cells.push({ key, habitId, mark: null });
      }
      if (cells.length === 0) return prev;
      if (user?.uid) queueMarks(user.uid, cells);
      return next;
    });
  }
  // `key` may be a { field: value } patch to set several fields in one write.
  function updateHabit(id, key, value) {
    const patch = (key && typeof key === 'object') ? key : { [key]: value };
    persist(habits.map(h => (h.id === id ? { ...h, ...patch } : h)));
  }
  // Assign sequential `order` (0,1,2…) to a routine group after a drag, in a
  // single persist so the whole reorder is one Firestore write.
  function reorderHabits(orderedIds) {
    const pos = new Map(orderedIds.map((id, i) => [id, String(i)]));
    persist(habits.map(h => (pos.has(h.id) ? { ...h, order: pos.get(h.id) } : h)));
  }
  // The Not Started tab's "up next" queue after a ↑/↓: every habit in it gets
  // its place (0,1,2…) as `startOrder`, in one persist.
  function reorderStartQueue(orderedIds) {
    const pos = new Map(orderedIds.map((id, i) => [id, i]));
    persist(habits.map(h => (pos.has(h.id) ? { ...h, startOrder: pos.get(h.id) } : h)));
  }
  // "Make next" on the Not Started tab: the star ("Work on this next", same
  // `nextUp` field the phone popup sets) moves to this habit so it's #1, and the
  // queue is renumbered so the old #1 lands at #2 — at the top of Wave 2, the
  // habits coming after next — all in one persist.
  function makeNextHabit(orderedIds) {
    const [nextId] = orderedIds;
    const pos = new Map(orderedIds.map((id, i) => [id, i]));
    persist(habits.map(h => {
      if (!pos.has(h.id) && !h.nextUp) return h;
      const { nextUp: _drop, wave2: _wave, ...rest } = h;
      const row = pos.has(h.id) ? { ...rest, startOrder: pos.get(h.id) } : rest;
      if (h.id === nextId) return { ...row, nextUp: true };
      return (h.nextUp && pos.has(h.id)) || h.wave2 ? { ...row, wave2: true } : row;
    }));
  }
  // "+ Wave 2" / "− Wave 2" on the Not Started tab: flips the habit's `wave2`
  // and renumbers the queue from `orderedIds` (wave2Seam), in one persist.
  function setHabitWave2(id, on, orderedIds) {
    const pos = new Map(orderedIds.map((x, i) => [x, i]));
    persist(habits.map(h => {
      if (!pos.has(h.id)) return h;
      const row = { ...h, startOrder: pos.get(h.id) };
      if (h.id !== id) return row;
      if (on) return { ...row, wave2: true };
      const { wave2: _drop, ...rest } = row;
      return rest;
    }));
  }
  // "↑ Make next" / "± Wave 2" on Auto Review: save the refresh line's new
  // order, #1 pinned as next and `wave2Ids` as Wave 2, in one persist.
  function placeRefreshLine(orderedIds, wave2Ids) {
    persist(placeRefreshQueue(habits, orderedIds, wave2Ids));
  }
  // "Refresh now" on Auto Review's #1: it goes out to Refreshing today for the
  // full rotation, and the habit already out comes back to Automatically.
  function refreshHabitNow(id) {
    const h = habits.find(x => x.id === id);
    const out = habits.find(x => isRefreshRotation(x) && x.id !== id);
    const msg = `Start refreshing “${h?.name || 'this habit'}” now?\n\nIt moves to Refreshing on the Current tab for ${REFRESH_DAYS} days.`
      + (out ? `\n\n“${out.name || 'The habit refreshing now'}” goes back to Automatically.` : '');
    if (!window.confirm(msg)) return;
    const next = refreshNow(habits, id, dayKey(new Date()));
    if (next !== habits) persist(next);
  }
  // A routine group was dragged on the Routines tab: save that cadence's order.
  function reorderRoutines(cadence, names) {
    const next = { ...routineOrder, [cadence]: names };
    setRoutineOrder(next);
    if (user?.uid) queueFieldWrite(user.uid, 'habitRoutineOrder', next);
  }
  // A habit was dragged INTO another routine group: retag it and renumber the
  // destination group around where it was dropped, in one write.
  function moveHabitToRoutine(id, routine, orderedIds) {
    const pos = new Map(orderedIds.map((x, i) => [x, String(i)]));
    persist(habits.map(h => {
      if (!pos.has(h.id)) return h;
      return h.id === id ? { ...h, routine, order: pos.get(h.id) } : { ...h, order: pos.get(h.id) };
    }));
  }
  // Opens the habit popup to fill in, rather than dropping a blank row into the
  // Habits table for you to find and edit inline. The row is still written
  // first because the editor saves per keystroke — closeHabitPopup discards it
  // again if you never give it a name.
  // `overrides` seeds fields on the new habit (the Bad Habits tab passes
  // habitType). Guarded because the "+ Add habit" button wires this straight to
  // onClick, which hands it a click event — spreading a SyntheticEvent onto the
  // habit would persist its whole guts to Firestore.
  function addHabit(overrides) {
    const seed = (overrides && typeof overrides === 'object' && !overrides.nativeEvent) ? overrides : {};
    const blank = { id: makeHabitId(), ...seed };
    HABIT_FIELDS.forEach(f => { blank[f.key] = ''; });
    // HABIT_FIELDS blanks every known field, so any override has to be put back
    // afterwards or 'new bad habit' would create an ordinary one.
    Object.assign(blank, seed);
    // Stamp today as the start date — adding a habit IS the moment you start
    // tracking it, and this is the only date nothing else can reconstruct
    // (the log only knows the first day you marked it, which may be later).
    // ISO so it sorts; existing imported dates keep whatever format they came in.
    blank.startDate = dayKey(new Date());
    persist([...habits, blank]);
    setNewHabitId(blank.id);
    setOpenHabitId(blank.id);
    // Force the edit popup: without this, typing a name like "Habit Review"
    // would swap the form out for the review mid-keystroke.
    setDetailForId(blank.id);
  }
  function deleteHabit(id) {
    persist(habits.filter(h => h.id !== id));
  }
  // Bulk ops over a Set of ids — one Firestore write each (persist saves the
  // whole array), so editing 50 habits costs one write, not 50.
  function bulkUpdate(ids, key, value) {
    persist(habits.map(h => (ids.has(h.id) ? { ...h, [key]: value } : h)));
  }
  function bulkDelete(ids) {
    persist(habits.filter(h => !ids.has(h.id)));
  }
  // Rename a routine = retag every habit in it. Delete a routine = either drop
  // its habits or move them to Unsorted (cleared routine). Routines aren't a
  // stored entity — they only exist as the `routine` field on habits.
  function renameRoutine(oldName, newName) {
    const nn = (newName || '').trim();
    if (!nn || nn === oldName) return;
    persist(habits.map(h => ((h.routine || '').trim() === oldName ? { ...h, routine: nn } : h)));
  }
  function deleteRoutine(name, mode) {
    if (mode === 'delete-habits') {
      persist(habits.filter(h => (h.routine || '').trim() !== name));
    } else { // 'unsort'
      persist(habits.map(h => ((h.routine || '').trim() === name ? { ...h, routine: '' } : h)));
    }
  }

  // Bulk import: paste from Google Sheets (tab-separated). The first row is the
  // header used for column mapping; remaining rows are habits.
  const importColumns = useMemo(() => {
    const first = importText.replace(/\r/g, '').split('\n').find(l => l.trim().length > 0);
    return first ? first.split('\t').map(c => (c || '').trim()) : [];
  }, [importText]);
  const importDataRows = useMemo(
    () => Math.max(0, importText.replace(/\r/g, '').split('\n').filter(l => l.trim().length > 0).length - 1),
    [importText],
  );
  const importColSig = importColumns.join('');
  // Re-auto-match whenever the header line changes (edits below the header keep
  // the user's manual mapping). columns is derived from colSig.
  useEffect(() => {
    setImportMapping(autoMapHabitColumns(importColumns));
  }, [importColSig]); // eslint-disable-line react-hooks/exhaustive-deps

  function runImport(mode) {
    const lines = importText.replace(/\r/g, '').split('\n').filter(l => l.trim().length > 0);
    if (lines.length < 2) { setImportOpen(false); return; }
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
      const cells = lines[i].split('\t');
      const o = { id: makeHabitId() };
      HABIT_FIELDS.forEach(f => { o[f.key] = ''; });
      let hasName = false;
      for (let c = 0; c < importMapping.length; c++) {
        const field = importMapping[c];
        if (!field) continue;
        const val = (cells[c] || '').trim();
        o[field] = val;
        if (field === 'name' && val) hasName = true;
      }
      if (!hasName) continue; // skip rows with no habit name
      rows.push(o);
    }
    if (rows.length === 0) { setImportOpen(false); return; }
    persist(mode === 'replace' ? rows : [...habits, ...rows]);
    setImportText('');
    setImportOpen(false);
    setTab('habits');
  }

  // Red count badges per sub-tab: how many items still need action.
  //  • Routines / Daily Routine — active habits (not parked, not-yet-started, or
  //    on autopilot) with no mark yet for their current cadence period. Only
  //    MANUAL ones — a habit an enabled automation rule fills in isn't yours to
  //    log, so it never holds a red badge (mirrors the mobile app).
  //  • Auto Review — automatic habits not confirmed for the current month.
  // `auto` is the rule-automated half of that same outstanding set, surfaced
  // separately (grey) by the split summary below rather than adding to any red
  // count. Tabs with nothing to complete (KPI/Automatic/History/On Hold/Habits)
  // Finishing a monthly check-in completes the review habit for THAT check-in.
  // Once every habit in a bucket carries this month's confirmation, the habit
  // whose job is running that review gets marked done for its own period — the
  // check-in IS the habit, so ticking the last box shouldn't leave it sitting
  // there unlogged.
  //
  // Each bucket settles on its own: clearing On Hold completes "Review On Hold
  // Habits" even while Not Started is still outstanding. Only a review habit
  // that names no bucket ("Monthly Habit Review") waits for all three.
  //
  // The per-kind `completedField` on the habit is what stops it happening
  // twice: clearing the mark by hand has to stick, including across a reload,
  // and a ref wouldn't survive one. It rearms on its own next month, when the
  // confirmations reset and the month key moves on.
  useEffect(() => {
    const currentMonth = periodKey('Monthly');
    // A bucket is clear when every habit in it carries this month's
    // confirmation. An EMPTY bucket counts as clear — there was nothing to
    // review — but if all three are empty there's no review to have completed.
    // Buckets without a monthly check-in (On Hold, Not Started) have nothing to finish: they
    // never hold up the overall review, and a review habit naming one is never
    // auto-completed.
    const buckets = REVIEW_KINDS.filter(k => k.monthly).map(k => ({ k, list: habits.filter(h => k.matches(h)) }));
    if (buckets.every(b => b.list.length === 0)) return;
    const clearOf = new Map(
      buckets.map(b => [b.k.id, b.list.every(h => (h[b.k.confirmField] || '') === currentMonth)]),
    );
    const allClear = buckets.every(b => clearOf.get(b.k.id));

    // Pair each due review habit with the stamp field to write, so one persist
    // can settle a mix of per-bucket and overall habits.
    const due = [];
    for (const h of habits) {
      if (!isReviewHabit(h)) continue;
      const kind = reviewKindFor(h);
      const field = kind ? kind.completedField : 'autoReviewCompletedMonth';
      const ready = kind ? !!clearOf.get(kind.id) : allClear;
      if (ready && (h[field] || '') !== currentMonth) due.push({ h, field });
    }
    if (due.length === 0) return;
    // One persist for the whole set: updateHabit would map over a stale
    // `habits` each time and the second write would undo the first.
    const stamp = new Map(due.map(d => [d.h.id, d.field]));
    persist(habits.map(h => (stamp.has(h.id) ? { ...h, [stamp.get(h.id)]: currentMonth } : h)));
    for (const { h } of due) {
      const mk = markOf(h);
      if (mk !== 'done' && mk !== 'exceeded') onMark(h, 'done');
    }
    // habits/habitLog are the inputs; the helpers are stable within a render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [habits, habitLog]);

  // Bad habits are logged only when they happen, so they are kept out of every
  // surface that asks to be logged: the routines, the KPI and charts, the
  // history grid, the review tabs and the tab badges. They reach only their own
  // tab and the full Habits table, which is the master list of everything.
  const goodHabits = useMemo(() => habits.filter(h => !isBadHabit(h)), [habits]);
  const badHabits = useMemo(() => habits.filter(h => isBadHabit(h)), [habits]);

  // get 0.
  const currentAlerts = useMemo(() => currentTabAlerts(goodHabits, habitLog), [goodHabits, habitLog]);

  const tabBadges = useMemo(() => {
    const isActive = isLoggableHabit;
    const needsMark = (h) => {
      // A daily habit that isn't tracked today (e.g. weekends off) isn't due.
      // An every-N-months habit also owes a blank cycle through its off months.
      if (!((cadenceCanon(h.cadence) === 'Monthly' || habitWeekEvery(h) > 1) ? habitDueNow(h) : tracksDate(h))) return false;
      const bucket = habitLog[habitPeriodKey(h)];
      return !(bucket && bucket[h.id]);
    };
    const currentMonth = periodKey('Monthly');
    const reviewPending = {};
    for (const k of REVIEW_KINDS) reviewPending[k.id] = 0;
    let routines = 0, daily = 0, auto = 0;
    for (const h of goodHabits) {
      if (isActive(h) && needsMark(h)) {
        if (autoTrackedIds.has(h.id)) {
          auto++; // the automation engine will fill this one in
        } else {
          routines++;
          if (routineType(h.routine) === 'daily') daily++;
        }
      }
      for (const k of REVIEW_KINDS) {
        if (k.monthly && k.matches(h) && (h[k.confirmField] || '') !== currentMonth) reviewPending[k.id]++;
      }
    }
    // One more on the Not Started tab when the #1 habit up next has no cadence
    // or no routine — it can't be started properly as it stands.
    const next = startQueue(goodHabits, compareByRoutine)[0];
    const nextSetup = next ? missingSetup(next) : null;
    const notstartedSetup = nextSetup && (nextSetup.cadence || nextSetup.routine) ? 1 : 0;
    return { routines, daily, auto, ...reviewPending, notstartedSetup };
  }, [goodHabits, habitLog, autoTrackedIds]);

  // Daily habits that were due YESTERDAY and never got a mark. A different kind
  // of warning from the red badges above: that day is over, so these are gaps in
  // the record until they're backfilled — not something still in progress today.
  const yesterdayNeeds = useMemo(
    () => yesterdayUnloggedHabits(habits, habitLog, automations),
    [habits, habitLog, automations],
  );
  const yKey = yesterdayDayKey();
  const yLabel = yesterdayDate().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  const showYesterdayBanner = yesterdayNeeds.length > 0 && yDismissedKey !== yKey;
  function dismissYesterday() {
    setYDismissedKey(yKey);
    setYOpen(false);
    try { localStorage.setItem(Y_DISMISS_KEY, yKey); } catch { /* private mode */ }
  }

  if (loading) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>Loading habits…</div>
    );
  }

  const statusContext = {
    options: effectiveStatusOptions(statusOptionsSaved, STATUS_OPTIONS),
    builtIns: STATUS_OPTIONS,
    byStatus: habitsByStatus(habits),
    colorOf: statusColor,
    onSave: persistStatusOptions,
  };

  return (
    <HabitStatusContext.Provider value={statusContext}>
    <LinkedDoneContext.Provider value={linkedDone}>
    {/* The whole Habits page fills the full content width (less grey on the sides). */}
    <div style={{ maxWidth: '100%', margin: '0 auto', padding: '0 0.5rem 3rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', margin: '0.5rem 0 0.25rem' }}>
        <button onClick={onBack} style={backBtn}>&larr; Back</button>
        <h1 style={{ fontSize: '1.6rem', fontWeight: 700, margin: 0, letterSpacing: '-0.02em' }}>Habits</h1>
        <div style={{ flex: 1 }} />
        <button onClick={() => setPtoOpen(true)} style={activePto ? { ...ghostBtn, borderColor: MARK_META.skipped.color, color: MARK_META.skipped.color } : ghostBtn}>
          {activePto ? '⏭ PTO on' : 'PTO'}
        </button>
        <button onClick={() => setImportOpen(true)} style={ghostBtn}>Paste from sheet</button>
        <button onClick={() => addHabit()} style={primaryBtn}>+ Add habit</button>
        <SyncChip
          state={syncState}
          onFlush={() => flushHabitQueue(user?.uid)}
          onDiscard={() => { discardFailed(); setSyncState(readSyncState()); }}
        />
      </div>

      {activePto && (
        <div
          style={{
            display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
            margin: '0 0 0.85rem', padding: '0.5rem 0.75rem',
            border: '1px solid #cbd5e1', borderRadius: 8, background: '#f8fafc',
            fontSize: '0.8rem', fontWeight: 600, color: '#475569',
          }}
        >
          <span aria-hidden="true">⏭</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            PTO {activePto.label ? `(${activePto.label}) ` : ''}through {activePto.end}. Everything due is marked Skip — log anything you actually do and it stays.
          </span>
          <button onClick={() => setPtoOpen(true)} style={ghostBtn}>Edit</button>
        </div>
      )}
      <p style={{ fontSize: '0.88rem', color: 'var(--color-text-muted)', margin: '0 0 0.75rem', lineHeight: 1.45 }}>
        Cue → Craving → Response → Reward. The cue is about <em>noticing</em> the reward; the craving is about <em>wanting</em> it.
      </p>

      {/* The sync status used to live here, as a full-width strip that appeared
          and vanished as edits queued and flushed — so the whole page stepped
          down and back up while you were reading it. It is now a fixed-size
          chip in the header row (see SyncChip), which is always rendered and
          therefore can never move anything. */}

      {/* Yesterday's gaps. Deliberately a DIFFERENT warning from the red
          current-period badges — orange, past-tense, dismissible, and above the
          sub-tabs so it shows on every tab — because a finished day can only be
          fixed by backfilling it. */}
      {showYesterdayBanner && (
        <div
          role="alert"
          style={{
            margin: '0 0 0.85rem', padding: '0.6rem 0.8rem',
            border: '1px solid #fdba74', borderLeft: '4px solid #ea580c',
            borderRadius: 8, background: '#fff7ed',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <span style={{ fontSize: '0.95rem', lineHeight: 1.3 }} aria-hidden="true">🕐</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '0.85rem', fontWeight: 800, color: '#9a3412' }}>
                Yesterday · {yesterdayNeeds.length} habit{yesterdayNeeds.length > 1 ? 's' : ''} never logged
              </div>
              <div style={{ fontSize: '0.78rem', color: '#b45309', marginTop: 2 }}>
                {yesterdayNeeds.slice(0, 6).map(h => h.name || 'Untitled').join(', ')}
                {yesterdayNeeds.length > 6 ? ` +${yesterdayNeeds.length - 6} more` : ''}
              </div>
              <button
                onClick={() => setYOpen(o => !o)}
                style={{
                  marginTop: 7, padding: '0.32rem 0.75rem', borderRadius: 7, border: 'none',
                  background: '#ea580c', color: '#fff', fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer',
                }}
              >
                {yOpen ? 'Hide' : 'Log yesterday'}
              </button>
            </div>
            <button
              onClick={dismissYesterday}
              title="Dismiss until tomorrow"
              style={{ border: 'none', background: 'none', color: '#c2410c', fontSize: '0.9rem', cursor: 'pointer', lineHeight: 1, padding: 2 }}
            >
              ✕
            </button>
          </div>

          {/* Backfill panel — writes straight to yesterday's day key via the same
              path as the day-menu, so rows drop off as they're marked. */}
          {yOpen && (
            <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid #fed7aa', display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#9a3412', textTransform: 'uppercase', letterSpacing: 0.4 }}>
                {yLabel}
              </div>
              {yesterdayNeeds.map(h => (
                <div key={h.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.8rem', fontWeight: 700, minWidth: 170 }}>{h.name || 'Untitled'}</span>
                  {MARK_ORDER.map(m => (
                    <button
                      key={m}
                      onClick={() => setMarkForKey(h.id, yKey, m)}
                      title={`${MARK_META[m].label} — ${yLabel}`}
                      style={{
                        fontSize: '0.72rem', fontWeight: 700, padding: '0.28rem 0.55rem', borderRadius: 7,
                        border: `1px solid ${MARK_META[m].color}`, background: MARK_META[m].color + '14',
                        color: MARK_META[m].color, cursor: 'pointer',
                      }}
                    >
                      {MARK_META[m].icon} {MARK_META[m].short}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Earning the status isn't the same as wanting it — a habit you've kept
          up for two months might be the one you most like ticking off. So the
          rule asks instead of moving it, once, and remembers the answer. */}
      {autoPromotePrompts.length > 0 && (
        <div style={overlay} role="dialog" aria-modal="true" aria-labelledby="auto-promote-title">
          <div style={modal}>
            <h3 id="auto-promote-title" style={{ margin: '0 0 0.35rem', fontSize: '1.05rem' }}>
              {autoPromotePrompts.length === 1 ? 'This habit has stuck' : 'These habits have stuck'}
            </h3>
            <p style={{ margin: '0 0 0.9rem', fontSize: '0.85rem', lineHeight: 1.5, color: 'var(--color-text-muted, #64748b)' }}>
              Kept up more than {AUTO_PROMOTE_PCT}% of the last {AUTO_PROMOTE_DAYS} logged days (skips and blanks passed over).
              Moving {autoPromotePrompts.length === 1 ? 'it' : 'them'} to <em>Automatically</em> takes
              {autoPromotePrompts.length === 1 ? ' it' : ' them'} off the routine lists and out of the
              needs-logging counts. Keep tracking instead and nothing changes.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '46vh', overflowY: 'auto' }}>
              {autoPromotePrompts.map(p => (
                <div
                  key={p.id}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap',
                    padding: '0.55rem 0.65rem', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 8,
                  }}
                >
                  <span style={{ flex: 1, minWidth: 140, fontSize: '0.88rem', fontWeight: 600 }}>
                    {p.name}
                    <span style={{ marginLeft: 6, fontWeight: 500, color: 'var(--color-text-muted, #64748b)' }}>
                      {p.rate}%
                    </span>
                  </span>
                  <button type="button" style={ghostBtn} onClick={() => resolveAutoPromotes([p.id], false)}>
                    Keep tracking
                  </button>
                  <button type="button" style={primaryBtn} onClick={() => resolveAutoPromotes([p.id], true)}>
                    Make automatic
                  </button>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.9rem' }}>
              {/* Closes without recording anything, so it asks again next load —
                  the honest escape hatch when you don't want to decide now. */}
              <button
                type="button"
                style={backBtn}
                onClick={() => setAutoPromotePrompts([])}
              >
                Not now
              </button>
              {autoPromotePrompts.length > 1 && (
                <button
                  type="button"
                  style={ghostBtn}
                  onClick={() => resolveAutoPromotes(autoPromotePrompts.map(p => p.id), false)}
                >
                  Keep tracking all
                </button>
              )}
            </div>
          </div>
        </div>
      )}


      {/* Sub-tabs. More of them than a phone is wide, so the strip scrolls;
          its rule is a shadow because a scrolling box would clip an overlapped border. */}
      <div style={{ display: 'flex', gap: 4, overflowX: 'auto', boxShadow: 'inset 0 -1px 0 var(--color-border, #e2e8f0)', marginBottom: '1rem' }}>
        {SUB_TABS.map(t => {
          const badge = (tabBadges[t.id] || 0) + (t.id === 'notstarted' ? tabBadges.notstartedSetup : 0)
            + (t.id === 'current' ? currentAlerts.count : 0);
          const badgeTitle = t.id === 'current' ? currentAlerts.reasons.join(' · ') : `${badge} to complete`;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '0.55rem 1rem', border: 'none', background: 'none', cursor: 'pointer',
                fontSize: '0.9rem', fontWeight: 600,
                color: tab === t.id ? ACCENT : 'var(--color-text-muted, #64748b)',
                borderBottom: tab === t.id ? `2px solid ${ACCENT}` : '2px solid transparent',
              }}
            >
              {t.label}
              {badge > 0 && (
                <span
                  title={badgeTitle}
                  aria-label={badgeTitle}
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    minWidth: 18, height: 18, padding: '0 5px', borderRadius: 999,
                    background: '#dc2626', color: '#fff', fontSize: '0.68rem', fontWeight: 700, lineHeight: 1,
                  }}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Manual (you) vs automatic (the automation engine) split of what's still
          outstanding this period, so the two counts never blur together. Red =
          yours to log; grey = a rule will fill it in. Mirrors the same summary
          on the mobile Habits screen. */}
      {(tabBadges.routines > 0 || tabBadges.auto > 0) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '1.1rem', flexWrap: 'wrap', margin: '-0.5rem 0 0.9rem', padding: '0 0.15rem' }}>
          {tabBadges.routines > 0 ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', color: 'var(--color-text, #0f172a)' }}>
              <span style={{ width: 9, height: 9, borderRadius: 999, background: '#dc2626' }} aria-hidden="true" />
              <span><strong style={{ fontWeight: 800, color: '#dc2626' }}>{tabBadges.routines}</strong> to log</span>
            </span>
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', color: 'var(--color-text-muted, #64748b)' }}>
              <span aria-hidden="true">✓</span> All manual habits logged
            </span>
          )}
          {tabBadges.auto > 0 && (
            <span
              title="Tracked automatically — an enabled rule on the Automatic tab fills these in"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', color: 'var(--color-text-muted, #64748b)' }}
            >
              <span aria-hidden="true">⟳</span>
              <span><strong style={{ fontWeight: 800, color: 'var(--color-text-secondary, #475569)' }}>{tabBadges.auto}</strong> automatic</span>
            </span>
          )}
        </div>
      )}

      {tab === 'kpi' && <KpiView habits={goodHabits} habitLog={habitLog} streaks={streaks} onOpen={setOpenHabitId} />}
      {tab === 'routines' && <RoutinesView habits={goodHabits} habitLog={habitLog} habitLogAuto={habitLogAuto} streaks={streaks} autoTrackedIds={autoTrackedIds} autoStatusFor={autoStatusFor} nextLogMap={habitNextLog} onSetNextLog={setNextLogDate} onUpdate={updateHabit} openMenu={(habitId, key, label) => setDayMenu({ habitId, key, label })} onCycleMark={setMarkForKey} onMove={setMoveHabitId} onReorder={reorderHabits} routineOrder={routineOrder} onReorderRoutines={reorderRoutines} onMoveToRoutine={moveHabitToRoutine} onRenameRoutine={renameRoutine} onDeleteRoutine={setDeleteRoutineName} onBulkMark={setMarksForCells} ptoSkips={ptoSkips} onOpen={setOpenHabitId} onMakeAutomatic={id => resolveAutoPromotes([id], true)} />}
      {tab === 'current' && <CurrentView habits={goodHabits} habitLog={habitLog} onUpdate={updateHabit} onCycleMark={setMarkForKey} onOpen={setOpenHabitId} onMakeAutomatic={id => resolveAutoPromotes([id], true)} />}
      {tab === 'automatic' && <AutomaticView habits={goodHabits} automations={automations} habitLog={habitLog} habitLogAuto={habitLogAuto} onChange={persistAutomations} />}
      {REVIEW_KINDS.some(k => k.id === tab) && (
        <MonthlyStatusReview
          kind={REVIEW_KINDS.find(k => k.id === tab)}
          habits={goodHabits}
          onUpdate={updateHabit}
          onReorderStart={reorderStartQueue}
          onMakeNext={makeNextHabit}
          onSetWave2={setHabitWave2}
          onPlaceRefresh={placeRefreshLine}
          onRefreshNow={refreshHabitNow}
          onOpen={setOpenHabitId}
        />
      )}
      {tab === 'charts' && <ChartsView habits={goodHabits} habitLog={habitLog} />}
      {tab === 'history' && <HistoryView habitLog={habitLog} habits={goodHabits} autoTrackedIds={autoTrackedIds} autoStatusFor={autoStatusFor} onImport={mergeHabitLog} openMenu={(habitId, key, label) => setDayMenu({ habitId, key, label })} />}
      {tab === 'bad' && (
        <BadHabitsView
          habits={badHabits}
          habitLog={habitLog}
          onCycleMark={setMarkForKey}
          onOpen={setOpenHabitId}
          onUpdate={updateHabit}
          onImport={importBadHabitHistory}
          onAdd={() => addHabit({ habitType: 'bad', cadence: 'Daily', status: 'Some Days' })}
        />
      )}
      {tab === 'habits' && (
        <HabitsTable habits={habits} onUpdate={updateHabit} onDelete={deleteHabit} onOpen={setOpenHabitId} onBulkUpdate={bulkUpdate} onBulkDelete={bulkDelete} />
      )}

      {/* Opening the "Habit Review" habit runs the review rather than editing
          the habit. `detailForId` is the escape hatch — it only matches the one
          habit you asked to edit, so opening any OTHER habit from inside the
          review (by clicking its name) still lands on its normal popup. */}
      {reviewHabitOpen && (
        <div style={overlay} onClick={closeHabitPopup}>
          <div
            style={{ ...modal, width: 'min(96vw, 780px)', maxHeight: '86vh', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: '0.9rem' }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem', flex: 1 }}>
                {openHabit.name} · this month’s check-in
              </h3>
              <button
                type="button"
                onClick={closeHabitPopup}
                aria-label="Close"
                style={{ border: 'none', background: 'none', fontSize: '1.2rem', cursor: 'pointer', color: 'var(--color-text-muted, #64748b)' }}
              >✕</button>
            </div>
            {/* Clicking a name in the list means "edit that habit", so force the
                detail popup — otherwise a review habit that is itself marked
                Automatically would just re-open this same modal. */}
            {/* A review habit that names a bucket ("Review On Hold Habits")
                shows only that check-in — it's the one it completes. A habit
                naming none is the overall review, so it shows all three and
                waits for every list. */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.6rem' }}>
              {(reviewKindFor(openHabit) ? [reviewKindFor(openHabit)] : REVIEW_KINDS).map(k => (
                <MonthlyStatusReview
                  key={k.id}
                  kind={k}
                  habits={habits}
                  onUpdate={updateHabit}
                  onReorderStart={reorderStartQueue}
                  onMakeNext={makeNextHabit}
                  onSetWave2={setHabitWave2}
                  onPlaceRefresh={placeRefreshLine}
                  onRefreshNow={refreshHabitNow}
                  onOpen={id => { setOpenHabitId(id); setDetailForId(id); }}
                />
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: '1.1rem', paddingTop: '0.8rem', borderTop: '1px solid var(--color-border, #e2e8f0)' }}>
              <button
                type="button"
                onClick={() => setDetailForId(openHabit.id)}
                style={{ border: '1px solid var(--color-border, #e2e8f0)', background: 'none', borderRadius: 8, padding: '0.4rem 0.8rem', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit', color: 'inherit' }}
              >Edit this habit</button>
              <button
                type="button"
                onClick={closeHabitPopup}
                style={{ border: 'none', background: ACCENT, color: '#fff', borderRadius: 8, padding: '0.4rem 0.9rem', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
              >Done</button>
            </div>
          </div>
        </div>
      )}

      {openHabit && !reviewHabitOpen && (
        <HabitDetailModal
          habit={openHabit}
          streak={streaks.get(openHabit.id)}
          habitLog={habitLog}
          autoTracked={autoTrackedIds.has(openHabit.id)}
          onMakeAutomatic={id => { resolveAutoPromotes([id], true); closeHabitPopup(); }}
          onUpdate={updateHabit}
          // The checklist ticks toward THIS period's mark — the same cell the
          // Routines grid reads (periodKey of the habit's cadence).
          checklistPeriod={periodKey(openHabit.cadence)}
          currentMark={markOf(openHabit)}
          onSetMark={mark => setMarkForKey(openHabit.id, periodKey(openHabit.cadence), mark)}
          allHabits={habits}
          onSetMarkFor={setMarkForKey}
          onDelete={(id) => { deleteHabit(id); closeHabitPopup(); }}
          onClose={closeHabitPopup}
          autoSkipOn={isWorkoutAutoSkipOn(openHabit.id)}
          onToggleAutoSkip={(on) => setWorkoutAutoSkip(openHabit.id, on)}
          isNew={openHabit.id === newHabitId}
          routineOptions={routineNamesFrom(habits)}
          mealsRule={(automations || []).find(r => r?.enabled && r.habitId === openHabit.id && isWeeklyMealsRule(r, openHabit))}
          uid={user?.uid}
        />
      )}

      {dayMenu && (
        <div style={overlay} onClick={() => setDayMenu(null)}>
          <div style={{ ...modal, width: 'min(92vw, 320px)', padding: '0.9rem' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.7rem', fontSize: '0.95rem' }}>{dayMenu.label}</h3>
            {/* An automation rule only ever GUESSES this cell. Say plainly that a
                mark set here wins, so overruling it doesn't feel like a fight. */}
            {autoTrackedIds.has(dayMenu.habitId) && (
              <p style={{ margin: '-0.35rem 0 0.7rem', fontSize: '0.74rem', lineHeight: 1.4, color: 'var(--color-text-muted, #64748b)' }}>
                ⟳ Tracked automatically — whatever you pick here overrides the rule, and it won’t be changed back.
              </p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {DAY_MENU_OPTIONS.map(opt => {
                const current = (habitLog[dayMenu.key] || {})[dayMenu.habitId];
                const active = opt.mark === current || (opt.mark === null && current == null);
                return (
                  <button
                    key={opt.label}
                    onClick={() => { setMarkForKey(dayMenu.habitId, dayMenu.key, opt.mark); setDayMenu(null); }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left',
                      padding: '0.55rem 0.7rem', borderRadius: 8, cursor: 'pointer',
                      border: `1px solid ${active ? opt.color : 'var(--color-border, #e2e8f0)'}`,
                      background: active ? opt.color + '18' : 'var(--color-surface, #fff)',
                      fontSize: '0.9rem', fontWeight: 600, color: opt.color,
                    }}
                  >
                    <span style={{ fontSize: '1.05rem', width: 20, textAlign: 'center' }}>{opt.icon}</span>
                    <span style={{ color: 'var(--color-text, #1e293b)' }}>{opt.label}</span>
                    {active && <span style={{ marginLeft: 'auto', color: opt.color }}>✓</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {moveHabit && (
        <MoveRoutineModal
          habit={moveHabit}
          habits={habits}
          onMove={(routine) => { updateHabit(moveHabit.id, 'routine', routine); setMoveHabitId(null); }}
          onClose={() => setMoveHabitId(null)}
        />
      )}

      {deleteRoutineName != null && (
        <DeleteRoutineModal
          name={deleteRoutineName}
          count={habits.filter(h => (h.routine || '').trim() === deleteRoutineName).length}
          onUnsort={() => { deleteRoutine(deleteRoutineName, 'unsort'); setDeleteRoutineName(null); }}
          onDeleteHabits={() => { deleteRoutine(deleteRoutineName, 'delete-habits'); setDeleteRoutineName(null); }}
          onClose={() => setDeleteRoutineName(null)}
        />
      )}

      {ptoOpen && (
        <div style={overlay} onClick={() => { setPtoOpen(false); setPtoLeftover([]); }}>
          <div style={{ ...modal, maxHeight: '92vh', overflowY: 'auto', boxSizing: 'border-box' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.5rem' }}>PTO mode</h3>
            <PtoCalendar
              manual={ptoRanges}
              rally={ptoRally}
              ignored={ptoIgnored}
              onToggle={key => {
                const next = pressPtoDay({ manual: ptoRanges, rally: ptoRally, ignored: ptoIgnored }, key, `pto_${Date.now()}`);
                persistPto(next.manual, next.ignored);
              }}
            />

            {ptoLeftover.length > 0 && (
              <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 8, padding: '0.5rem 0.6rem', margin: '0 0 0.75rem', fontSize: '0.82rem', color: '#92400e' }}>
                <span style={{ flex: 1, minWidth: 200 }}>
                  {ptoLeftover.length === 1 ? '1 habit mark' : `${ptoLeftover.length} habit marks`} from PTO {ptoLeftover.length === 1 ? 'is' : 'are'} still
                  on the days you turned off. Clear {ptoLeftover.length === 1 ? 'it' : 'them'} so you can log those days?
                </span>
                <button
                  style={ghostBtn}
                  onClick={() => {
                    // Only what's still as PTO left it — not a mark made since.
                    setMarksForCells(ptoLeftover.filter(c => (habitLog[c.key] || {})[c.habitId] === c.mark), null);
                    setPtoLeftover([]);
                  }}
                >
                  Clear
                </button>
                <button style={ghostBtn} onClick={() => setPtoLeftover([])}>Keep</button>
              </div>
            )}

            {listedPto.length === 0 ? (
              <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', fontStyle: 'italic', margin: '0 0 0.75rem' }}>
                No PTO booked.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '0 0 0.75rem' }}>
                {listedPto.map(r => {
                  const days = r.source === 'rally' ? ptoRangeDays(r) : [];
                  const off = days.filter(k => ptoIgnored.includes(k)).length;
                  const allOff = off > 0 && off === days.length;
                  return (
                  <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--color-border)', borderRadius: 8, padding: '0.4rem 0.6rem' }}>
                    <span style={{ flex: 1, fontSize: '0.85rem', opacity: allOff ? 0.55 : 1 }}>
                      <strong>{r.start}</strong> → <strong>{r.end}</strong>
                      {r.label ? <span style={{ color: 'var(--color-text-muted)' }}>{`  ·  ${r.label}`}</span> : null}
                    </span>
                    {r.source === 'rally' ? (
                      <>
                        <span
                          title="Synced from your Rally PTO page. Ignoring it here leaves Rally as it is."
                          style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}
                        >
                          {allOff ? 'Rally, ignored' : off > 0 ? `From Rally, ${off} of ${days.length} days ignored` : 'From Rally'}
                        </span>
                        <button
                          onClick={() => persistPto(ptoRanges, setPtoRangeIgnored(ptoIgnored, r, !allOff))}
                          title={allOff ? 'Treat these days as PTO again.' : 'Don’t treat these days as PTO in Prep Day. Rally stays as it is.'}
                          aria-label={`${allOff ? 'Use' : 'Ignore'} Rally PTO ${r.start} to ${r.end}`}
                          style={ghostBtn}
                        >
                          {allOff ? 'Use' : 'Ignore'}
                        </button>
                      </>
                    ) : (
                    <button
                      onClick={() => persistPto(ptoRanges.filter(x => x.id !== r.id))}
                      title="Remove this range and the Skips it wrote."
                      style={{ ...ghostBtn, color: '#dc2626', borderColor: '#fecaca' }}
                    >
                      Remove
                    </button>
                    )}
                  </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, display: 'flex', flexDirection: 'column', gap: 3 }}>
                From
                <input type="date" value={ptoDraft.start} onChange={e => setPtoDraft(d => ({ ...d, start: e.target.value }))} style={{ padding: '0.4rem', borderRadius: 8, border: '1px solid var(--color-border)' }} />
              </label>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, display: 'flex', flexDirection: 'column', gap: 3 }}>
                To
                <input type="date" value={ptoDraft.end} onChange={e => setPtoDraft(d => ({ ...d, end: e.target.value }))} style={{ padding: '0.4rem', borderRadius: 8, border: '1px solid var(--color-border)' }} />
              </label>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 120 }}>
                Label (optional)
                <input type="text" value={ptoDraft.label} placeholder="Italy" onChange={e => setPtoDraft(d => ({ ...d, label: e.target.value }))} style={{ padding: '0.4rem', borderRadius: 8, border: '1px solid var(--color-border)' }} />
              </label>
              <button
                disabled={!ptoDraft.start || !ptoDraft.end}
                onClick={() => {
                  persistPto([...ptoRanges, { id: `pto_${Date.now()}`, ...ptoDraft }]);
                  setPtoDraft({ start: '', end: '', label: '' });
                }}
                style={{ ...primaryBtn, opacity: (!ptoDraft.start || !ptoDraft.end) ? 0.5 : 1 }}
              >
                Add
              </button>
            </div>

            {ptoCandidates.length > 0 && (
              <div data-testid="pto-notify" style={{ marginTop: '1rem', paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)' }}>
                <div style={{ fontSize: '0.9rem', fontWeight: 700, marginBottom: 4 }}>Autoskip on PTO Days</div>
                <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', margin: '0 0 0.5rem', lineHeight: 1.45 }}>
                  Uncheck the habits you still want to keep up while you're away. They stay open all day, and the Prep Day
                  app reminds you at 8am each PTO morning. They're only marked Skip once the day is over.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
                  {ptoCandidates.map(ph => (
                    <label key={ph.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.85rem', cursor: ph.ptoDone ? 'default' : 'pointer', opacity: ph.ptoDone ? 0.5 : 1 }}>
                      <input
                        type="checkbox"
                        disabled={ph.ptoDone === true}
                        checked={ph.ptoDone !== true && ph.ptoNotify !== true}
                        onChange={e => updateHabit(ph.id, 'ptoNotify', !e.target.checked)}
                      />
                      <span style={{ flex: 1 }}>{ph.name || 'Habit'}</span>
                      {ph.ptoDone && <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>Logged Done on PTO</span>}
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1rem' }}>
              <button onClick={() => { setPtoOpen(false); setPtoLeftover([]); }} style={ghostBtn}>Done</button>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <div style={overlay} onClick={() => setImportOpen(false)}>
          <div style={modal} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.5rem' }}>Paste from spreadsheet</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 0.6rem', lineHeight: 1.45 }}>
              Paste your rows from Google Sheets, <strong>including the header row</strong>. The first row is used to map each
              column to a habit field below — check the mapping (the <strong>Habit</strong> column is required), then Append or Replace.
            </p>
            <textarea
              value={importText}
              onChange={e => setImportText(e.target.value)}
              placeholder="Paste tab-separated rows here (with a header row)…"
              style={{ width: '100%', height: 120, fontFamily: 'monospace', fontSize: '0.78rem', padding: '0.5rem', borderRadius: 8, border: '1px solid #ccc', boxSizing: 'border-box' }}
            />

            {importColumns.length > 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong style={{ fontSize: '0.85rem' }}>Column mapping</strong>
                  <span style={{ fontSize: '0.76rem', color: importMapping.includes('name') ? 'var(--color-text-muted)' : '#dc2626' }}>
                    {importDataRows} row{importDataRows !== 1 ? 's' : ''} · {importMapping.includes('name') ? 'Habit column set' : 'map a Habit column'}
                  </span>
                </div>
                <div style={{ maxHeight: 230, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 8, padding: 8 }}>
                  {importColumns.map((col, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ flex: 1, fontSize: '0.82rem', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={col}>
                        {col || <em style={{ color: '#aaa' }}>(blank)</em>}
                      </span>
                      <span style={{ color: importMapping[i] ? '#16a34a' : '#cbd5e1' }}>→</span>
                      <select
                        value={importMapping[i] || ''}
                        onChange={e => setImportMapping(m => m.map((v, idx) => (idx === i ? e.target.value : v)))}
                        style={{ flex: 1, minWidth: 0, fontSize: '0.8rem', padding: '4px 6px', borderRadius: 6, border: `1px solid ${importMapping[i] === 'name' ? ACCENT : (importMapping[i] ? '#cbd5e1' : '#e2e8f0')}`, background: '#fff' }}
                      >
                        <option value="">— Ignore —</option>
                        {HABIT_IMPORT_TARGETS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button onClick={() => setImportOpen(false)} style={ghostBtn}>Cancel</button>
              <button onClick={() => runImport('append')} style={ghostBtn} disabled={!importMapping.includes('name') || importDataRows < 1}>Append</button>
              <button onClick={() => runImport('replace')} style={primaryBtn} disabled={!importMapping.includes('name') || importDataRows < 1}>Replace all</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </LinkedDoneContext.Provider>
    </HabitStatusContext.Provider>
  );
}

// Daily goals pulled from sibling Claude-Code apps via shared-secret bridges:
// Rally "reach out to 2 people" (api/reachout-today.js) and Gratitude "log 3
// gratitudes" (api/gratitude-today.js).
const REACH_OUT_GOAL = 2;
const GRATITUDE_GOAL = 3;

// Presentational goal tile: a bold count/goal fraction, a progress bar, and a
// subline. Turns green with a ✓ when the goal is met.
function GoalTile({ heading, title, count, goal, noun, source }) {
  const met = count >= goal;
  const pct = Math.min(Math.round((count / goal) * 100), 100);
  return (
    <div style={{ marginBottom: heading ? '1.25rem' : 0 }}>
      {heading && <h3 style={{ fontSize: '0.95rem', margin: '0 0 0.5rem' }}>{title}</h3>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, maxWidth: 460, background: 'var(--color-surface, #fff)', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 12, padding: '0.85rem 1.1rem' }}>
        <div style={{ fontSize: '1.5rem', fontWeight: 800, color: met ? '#16a34a' : ACCENT, lineHeight: 1, whiteSpace: 'nowrap' }}>
          {Math.min(count, goal)}/{goal}{met ? ' ✓' : ''}
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ height: 10, background: '#eef2f6', borderRadius: 6, overflow: 'hidden' }}>
            <div style={{ width: `${pct}%`, height: '100%', background: met ? '#16a34a' : ACCENT }} />
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: 5 }}>
            {count} {noun}{met ? ' — daily goal met' : ` — ${goal - count} to go`} · from {source}
          </div>
        </div>
      </div>
    </div>
  );
}

// Fetches on mount and renders nothing until the bridge answers (so each tile
// stays hidden if its source app is unreachable or the bridge isn't configured).
function ReachOutGoal({ heading = true }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    // The feed is the owner's alone, so it asks who's signed in.
    auth.authStateReady()
      .then(() => auth.currentUser?.getIdToken())
      .then(token => (token
        ? fetch(`/api/reachout-today?date=${dayKey(new Date())}`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json())
        : null))
      .then(d => { if (alive && d && typeof d.reachedTodayCount === 'number') setData(d); })
      .catch(() => { /* Rally unreachable — just hide the tile */ });
    return () => { alive = false; };
  }, []);
  if (!data) return null;
  return <GoalTile heading={heading} title="Reach out" count={data.reachedTodayCount} goal={REACH_OUT_GOAL} noun="reached out today" source="Rally" />;
}

function GratitudeGoal({ heading = true }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/gratitude-today?date=${dayKey(new Date())}`)
      .then(r => r.json())
      .then(d => { if (alive && d && typeof d.loggedCount === 'number') setData(d); })
      .catch(() => { /* Gratitude unreachable — just hide the tile */ });
    return () => { alive = false; };
  }, []);
  if (!data) return null;
  return <GoalTile heading={heading} title="Gratitude" count={data.loggedCount} goal={data.goal || GRATITUDE_GOAL} noun="gratitude lines logged today" source="Gratitude" />;
}

// Sort options for the streak table — each is a key on habitStreakStats().
const STREAK_SORTS = [
  { key: 'longest', label: 'Longest streak' },
  { key: 'current', label: 'Current streak' },
  { key: 'completed', label: 'Completed' },
];

// "Streaks by habit" — all-time completion count + current/longest streak for
// every habit with any logged history, ranked. The bar shows each habit's
// longest streak against the best one on the board.
function StreaksSection({ habits, streaks }) {
  const [sortKey, setSortKey] = useState('longest');
  const [showAll, setShowAll] = useState(false);
  const rows = useMemo(() => {
    const list = habits
      .map(h => ({ h, st: streakOf(streaks, h) }))
      .filter(r => r.st.firstKey); // no marks ever → nothing to rank
    list.sort((a, b) => (b.st[sortKey] - a.st[sortKey])
      || (b.st.longest - a.st.longest)
      || (b.st.completed - a.st.completed)
      || (a.h.name || '').localeCompare(b.h.name || ''));
    return list;
  }, [habits, streaks, sortKey]);
  const maxLongest = Math.max(1, ...rows.map(r => r.st.longest));
  const shown = showAll ? rows : rows.slice(0, 12);

  const cellHead = { fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--color-text-muted, #64748b)', padding: '0.3rem 0.4rem', whiteSpace: 'nowrap' };
  const cell = { padding: '0.35rem 0.4rem', fontSize: '0.82rem', borderTop: '1px solid var(--color-border, #e2e8f0)' };
  // width:1% shrinks a column to its content — every column but "When" is sized
  // that way, so the counts sit right beside the habit name instead of drifting
  // to the far edge, and the bar column soaks up the leftover width.
  const fitCol = { width: '1%', whiteSpace: 'nowrap' };

  return (
    <>
      <h3 style={{ fontSize: '0.95rem', margin: '1.5rem 0 0.35rem' }}>Streaks by habit</h3>
      <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', margin: '0 0 0.6rem', lineHeight: 1.5 }}>
        Every period marked “Did it” or “Above & Beyond”, all-time. A <strong>Skip</strong> (including a Daily habit's off-days) carries a streak across; a “No” or an empty past period breaks it. Weekly habits count weeks, monthly count months.
      </p>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: '0.5rem', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>Sort by</span>
        {STREAK_SORTS.map(s => (
          <button
            key={s.key}
            onClick={() => setSortKey(s.key)}
            style={{
              padding: '0.2rem 0.6rem', borderRadius: 999, cursor: 'pointer', fontSize: '0.72rem', fontWeight: 700,
              border: `1px solid ${sortKey === s.key ? ACCENT : 'var(--color-border, #e2e8f0)'}`,
              background: sortKey === s.key ? ACCENT + '14' : 'var(--color-surface, #fff)',
              color: sortKey === s.key ? ACCENT : 'var(--color-text-muted, #64748b)',
            }}
          >{s.label}</button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.82rem' }}>No marks logged yet.</p>
      ) : (
        <div style={{ overflowX: 'auto', maxWidth: 720 }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...cellHead, ...fitCol, textAlign: 'left' }}>Habit</th>
                <th style={{ ...cellHead, ...fitCol, textAlign: 'right' }} title="Periods marked “Did it” or “Above & Beyond”, all-time">Completed</th>
                <th style={{ ...cellHead, ...fitCol, textAlign: 'right' }} title="The run ending right now — today (or this week/month) still counts as open">Current</th>
                <th style={{ ...cellHead, ...fitCol, textAlign: 'right' }} title="The best run ever">Longest</th>
                <th style={{ ...cellHead, textAlign: 'left', paddingLeft: '1rem' }}>When</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ h, st }) => {
                const noun = periodNoun(h.cadence);
                const isPB = st.longest > 1 && st.current === st.longest;
                return (
                  <tr key={h.id} title={habitStreakTooltip(h, st)} style={{ cursor: 'help' }}>
                    <td style={{ ...cell, ...fitCol, fontWeight: 600, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {h.name || <em style={{ color: '#aaa' }}>untitled</em>}
                        <span style={cadenceTag}>{cadenceCanon(h.cadence)}</span>
                      </span>
                    </td>
                    <td style={{ ...cell, ...fitCol, textAlign: 'right', fontWeight: 700 }}>{st.completed}</td>
                    <td style={{ ...cell, ...fitCol, textAlign: 'right', fontWeight: 700, color: st.current > 0 ? '#c2410c' : '#cbd5e1' }}>
                      {st.current > 0 ? `🔥${st.current}` : '—'}
                    </td>
                    <td style={{ ...cell, ...fitCol, textAlign: 'right', fontWeight: 800, color: ACCENT }}>
                      {st.longest}{isPB && <span title="Currently at your personal best" style={{ fontSize: '0.62rem', fontWeight: 800, color: '#c2410c', marginLeft: 4 }}>PB</span>}
                    </td>
                    <td style={{ ...cell, paddingLeft: '1rem' }}>
                      <div style={{ height: 8, background: '#eef2f6', borderRadius: 5, overflow: 'hidden', marginBottom: 3 }}>
                        <div style={{ width: `${Math.round((st.longest / maxLongest) * 100)}%`, height: '100%', background: ACCENT }} />
                      </div>
                      <span style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
                        {st.longestStart
                          ? `${periodLabel(st.longestStart)}${st.longestEnd && st.longestEnd !== st.longestStart ? ` → ${periodLabel(st.longestEnd)}` : ''}`
                          : `No ${noun} completed yet`}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length > shown.length && (
            <button onClick={() => setShowAll(true)} style={{ marginTop: 8, border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: ACCENT, fontSize: '0.78rem', fontWeight: 700 }}>
              Show all {rows.length} habits
            </button>
          )}
        </div>
      )}
    </>
  );
}

function KpiView({ habits, habitLog, streaks, onOpen }) {
  // A clicked "By status" bar lists the habits behind it.
  const [selStatus, setSelStatus] = useState(null);
  const currentById = useMemo(() => new Map(habits.map(h => [h.id, h])), [habits]);
  const stats = useMemo(() => {
    const byStatus = {};
    const byType = { daily: 0, weekly: 0, monthly: 0, other: 0, unsorted: 0 };
    let pctSum = 0, pctCount = 0;
    for (const h of habits) {
      // Same buckets as the over-time chart, so a clicked bar lists exactly its count.
      const st = canonStatus(h.status);
      byStatus[st] = (byStatus[st] || 0) + 1;
      byType[routineType(h.routine)]++;
      const p = habitKpi(h, habitLog);
      if (p != null) { pctSum += p; pctCount++; }
    }
    const active = habits.filter(h => !['Abandoned', 'Not Started', 'Havent Started', 'On Hold'].includes((h.status || '').trim())).length;
    // Headline streak numbers: the single best run on the board, and how many
    // habits are on a live streak right now.
    let best = null, onStreak = 0;
    for (const h of habits) {
      const st = streakOf(streaks, h);
      if (st.current >= 2) onStreak++;
      if (!best || st.longest > best.st.longest) best = { h, st };
    }
    return {
      total: habits.length,
      active,
      avgPct: pctCount ? Math.round(pctSum / pctCount) : null,
      byStatus: Object.entries(byStatus).sort((a, b) => b[1] - a[1]),
      byType,
      best: best && best.st.longest > 0 ? best : null,
      onStreak,
    };
  }, [habits, habitLog, streaks]);

  // Logged marks bucketed into calendar months, newest first — a time series of
  // how the log breaks down by mark (Above & Beyond / Did it / Skip / No). Any
  // period key (day/week/month/year) maps to a month via periodStart().
  const byMonth = useMemo(() => {
    const map = new Map(); // 'YYYY-MM' -> { exceeded, done, skipped, missed, total }
    for (const key in habitLog) {
      const ts = periodStart(key);
      if (!ts) continue;
      const d = new Date(ts);
      const mKey = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
      let bucket = map.get(mKey);
      if (!bucket) { bucket = { exceeded: 0, done: 0, skipped: 0, missed: 0, total: 0 }; map.set(mKey, bucket); }
      const marks = habitLog[key];
      for (const id in marks) {
        const mk = marks[id];
        if (bucket[mk] != null) { bucket[mk]++; bucket.total++; }
      }
    }
    // Fold in derived off-day skips (Daily habits limited to certain weekdays).
    for (const [mKey, n] of offDaySkips(habits, habitLog).byMonth) {
      let bucket = map.get(mKey);
      if (!bucket) { bucket = { exceeded: 0, done: 0, skipped: 0, missed: 0, total: 0 }; map.set(mKey, bucket); }
      bucket.skipped += n; bucket.total += n;
    }
    const rows = [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
    const maxTotal = Math.max(1, ...rows.map(([, b]) => b.total));
    return { rows, maxTotal };
  }, [habitLog, habits]);

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.25rem' }}>
        <Kpi label="Total habits" value={stats.total} />
        <Kpi label="Active" value={stats.active} />
        <Kpi label="Avg completion" value={stats.avgPct == null ? '—' : `${stats.avgPct}%`} />
        <Kpi
          label="Best streak"
          value={stats.best ? periodNounPlural(stats.best.h.cadence, stats.best.st.longest) : '—'}
          hint={stats.best ? stats.best.h.name : null}
          title={stats.best ? habitStreakTooltip(stats.best.h, stats.best.st) : undefined}
        />
        <Kpi label="On a streak" value={stats.onStreak} title="Habits currently on a run of 2 or more completed periods" />
        <Kpi label="Daily" value={stats.byType.daily} />
        <Kpi label="Weekly" value={stats.byType.weekly} />
        <Kpi label="Monthly" value={stats.byType.monthly} />
      </div>

      <ReachOutGoal />

      <h3 style={{ fontSize: '0.95rem', margin: '0 0 0.5rem' }}>By status</h3>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 460 }}>
        {stats.byStatus.map(([st, n]) => {
          const pct = Math.round((n / stats.total) * 100);
          const on = selStatus === st;
          return (
            <button
              key={st}
              type="button"
              onClick={() => setSelStatus(on ? null : st)}
              title={on ? 'Click again to clear' : `Show the ${n} ${st} habit${n === 1 ? '' : 's'}`}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, border: 'none', background: on ? '#f1f5f9' : 'transparent',
                borderRadius: 6, padding: '2px 4px', margin: '0 -4px', cursor: 'pointer', font: 'inherit', textAlign: 'left',
                opacity: selStatus && !on ? 0.45 : 1,
              }}
            >
              <span style={{ width: 130, fontSize: '0.82rem', color: 'var(--color-text-secondary, #475569)', fontWeight: on ? 700 : 400 }}>{st}</span>
              <div style={{ flex: 1, height: 10, background: '#eef2f6', borderRadius: 6, overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', background: ACCENT }} />
              </div>
              <span style={{ width: 36, textAlign: 'right', fontSize: '0.8rem', fontWeight: 700 }}>{n}</span>
            </button>
          );
        })}
      </div>
      {selStatus ? (
        <HabitStatusList
          status={selStatus}
          title={selStatus}
          habits={habitsWithStatus(habits, selStatus)}
          currentById={currentById}
          onOpen={onOpen}
          onClear={() => setSelStatus(null)}
        />
      ) : (
        <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', marginTop: 4 }}>Click a status to see its habits.</div>
      )}

      <HabitStatusHistory habits={habits} onOpen={onOpen} />

      <StreaksSection habits={habits} streaks={streaks} />

      <h3 style={{ fontSize: '0.95rem', margin: '1.5rem 0 0.35rem' }}>Logged by month</h3>
      <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', margin: '0 0 0.6rem' }}>Every mark you logged, grouped by the month it falls in — newest first.</p>
      {/* Legend */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1rem', marginBottom: '0.6rem' }}>
        {MARK_ORDER.map(m => (
          <span key={m} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.76rem', color: 'var(--color-text-secondary, #475569)' }}>
            <span style={{ width: 10, height: 10, borderRadius: 3, background: MARK_META[m].color }} />
            {MARK_META[m].label}
          </span>
        ))}
      </div>
      {byMonth.rows.length === 0 ? (
        <p style={{ color: 'var(--color-text-muted)', fontSize: '0.82rem' }}>No marks logged yet.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 560 }}>
          {byMonth.rows.map(([mKey, b]) => {
            const [y, m] = mKey.split('-').map(Number);
            const label = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
            const barWidth = Math.round((b.total / byMonth.maxTotal) * 100);
            return (
              <div key={mKey} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ width: 64, fontSize: '0.82rem', color: 'var(--color-text-secondary, #475569)' }}>{label}</span>
                <div style={{ flex: 1, height: 12, background: '#eef2f6', borderRadius: 6, overflow: 'hidden' }}>
                  <div style={{ display: 'flex', width: `${barWidth}%`, height: '100%' }}>
                    {MARK_ORDER.map(mk => (
                      b[mk] > 0 ? (
                        <div
                          key={mk}
                          title={`${b[mk]} ${MARK_META[mk].label} · ${label}`}
                          style={{ width: `${(b[mk] / b.total) * 100}%`, height: '100%', background: MARK_META[mk].color }}
                        />
                      ) : null
                    ))}
                  </div>
                </div>
                <span style={{ width: 36, textAlign: 'right', fontSize: '0.8rem', fontWeight: 700 }}>{b.total}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, hint, title }) {
  return (
    <div title={title} style={{ background: 'var(--color-surface, #fff)', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 12, padding: '0.85rem 1.1rem', minWidth: 120, maxWidth: 200, cursor: title ? 'help' : 'default' }}>
      <div style={{ fontSize: '1.5rem', fontWeight: 800, color: ACCENT, lineHeight: 1.1 }}>{value}</div>
      <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: 4, textTransform: 'uppercase', letterSpacing: 0.4 }}>{label}</div>
      {hint && (
        <div style={{ fontSize: '0.7rem', color: 'var(--color-text-secondary, #475569)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{hint}</div>
      )}
    </div>
  );
}

const NAME_COL_KEY = 'habitRoutinesNameColW';
const NAME_COL_DEFAULT = 380;

function RoutinesView({ habits, habitLog, habitLogAuto, streaks, autoTrackedIds = new Set(), autoStatusFor = () => '', nextLogMap, onSetNextLog, onUpdate, openMenu, onCycleMark, onMove, onReorder, routineOrder = {}, onReorderRoutines, onMoveToRoutine, onRenameRoutine, onDeleteRoutine, onBulkMark, ptoSkips, onOpen, onMakeAutomatic }) {
  // Habits parked on `status:'Automatically'` are established — tracked for you,
  // never yours to log — so they're hidden from the routine groups by default
  // and revealed by the toggle below. Mirrors the mobile Routines tab.
  const [showAutoStatus, setShowAutoStatus] = useState(false);
  // Width of the Habit (name) column — ONE value for every cadence section, so
  // the log grids all start at the same x however many period columns each
  // section has. Resizing it in any section resizes it in all of them.
  const [nameColW, setNameColW] = useState(() => {
    try {
      const n = parseFloat(localStorage.getItem(NAME_COL_KEY));
      if (Number.isFinite(n) && n >= 120) return n;
    } catch { /* ignore */ }
    return NAME_COL_DEFAULT;
  });
  // Group by the habit's tracking FREQUENCY (cadence), so setting a habit to
  // Weekly makes it show up under the Weekly section. Sections are ordered
  // Daily → Weekly → Monthly → Annually. Within a section, habits stay clustered
  // by their named routine then daily order then name. Keep this in sync with
  // PrepDay/src/components/HabitsScreen.tsx.
  const groups = useMemo(() => {
    const map = new Map();
    for (const h of habits) {
      // Parked, not-yet-started and rule-automated habits are all out — see
      // isLoggableHabit.
      if (!isLoggableHabit(h)) continue;
      const key = cadenceCanon(h.cadence); // Daily | Weekly | Monthly | Annually
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(h);
    }
    for (const list of map.values()) list.sort(compareByRoutine);
    return [...map.entries()].sort(
      (a, b) => (CADENCE_RANK[a[0]] ?? 9) - (CADENCE_RANK[b[0]] ?? 9),
    );
  }, [habits]);

  // ── Keep the page still while you log ──
  //
  // Marking a habit changes things ABOVE the rows: the past-due banner loses a
  // line (or disappears entirely, taking ~60px with it) and the cadence badges
  // recount. Every one of those shifts the rows down under the cursor that just
  // clicked one, so the next habit you meant to tick has moved. Logging a habit
  // should never move the page.
  //
  // This measures the sections' DOCUMENT offset, not their position in the
  // viewport. Scrolling changes the viewport position, so comparing that would
  // "correct" the user's own scrolling and fight them; a document offset only
  // moves when something above it actually changes height.
  //
  // In a LAYOUT effect so the correction lands in the same frame as the change —
  // from a passive effect the reflowed page paints first and the jump is visible
  // regardless. No dependency array on purpose: the point is to catch any render
  // that resizes something above the rows, not one known cause.
  const sectionsRef = useRef(null);
  const sectionsTopRef = useRef(null);
  useLayoutEffect(() => {
    const el = sectionsRef.current;
    if (!el) { sectionsTopRef.current = null; return; }
    const top = el.getBoundingClientRect().top + window.scrollY;
    const prev = sectionsTopRef.current;
    // Scrolling doesn't move content within the document, so this stays correct
    // after the scrollBy below.
    sectionsTopRef.current = top;
    if (prev == null || top === prev) return;
    window.scrollBy(0, top - prev);
  });

  // Quick filter: each tab maps to one cadence section; 'all' shows everything.
  const [view, setView] = useState('all');
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  const visibleGroups = useMemo(() => {
    if (view === 'all') return groups;
    return groups.filter(([cadence]) => cadence === VIEW_TO_CADENCE[view]);
  }, [groups, view]);

  // How many hidden `status:'Automatically'` habits the toggle would reveal.
  // Scoped to the sections on screen (and excluding rule-automated habits, which
  // are always shown, in among the manual rows) so the number matches what actually appears.
  const autoStatusCount = useMemo(
    () => visibleGroups.reduce(
      (n, [, list]) => n + list.filter(h => !autoTrackedIds.has(h.id) && (h.status || '').trim() === 'Automatically').length,
      0,
    ),
    [visibleGroups, autoTrackedIds],
  );

  // Per-cadence count of active habits still unlogged for their current period —
  // drives the badges on the All / Daily / Weekly / Monthly / Yearly tabs.
  // Mirrors RoutineSection's `uncompleted` (skips Automatic habits + off days).
  // Split MANUAL (red — yours to log) from rule-AUTO (grey — the automation
  // engine fills it in) so the red number only ever counts your own work.
  const cadenceUnlogged = useMemo(() => {
    const manual = { Daily: 0, Weekly: 0, Monthly: 0, Annually: 0 };
    const auto = { Daily: 0, Weekly: 0, Monthly: 0, Annually: 0 };
    for (const [cadence, list] of groups) {
      for (const h of list) {
        if ((h.status || '').trim() === 'Automatically') continue;
        if ((habitLog[habitPeriodKey(h)] || {})[h.id] !== undefined) continue; // logged
        const canon = cadenceCanon(h.cadence);
        // An every-N-months habit also owes a blank cycle through its off months.
        const due = (canon === 'Weekly' || canon === 'Monthly') ? habitDueNow(h) : tracksDate(h);
        if (!due) continue;
        if (autoTrackedIds.has(h.id)) auto[cadence]++;
        else manual[cadence]++;
      }
    }
    return { manual, auto };
  }, [groups, habitLog, autoTrackedIds]);
  const sumCounts = (c) => c.Daily + c.Weekly + c.Monthly + c.Annually;
  const totalUnlogged = sumCounts(cadenceUnlogged.manual);
  const totalAutoPending = sumCounts(cadenceUnlogged.auto);

  // Habits whose scheduled occurrence has already passed with the log left
  // empty — scoped to the current view so the banner matches the rows on screen
  // (the per-row "Past due" badge in RoutineSection uses the same helper).
  const pastDueList = useMemo(() => {
    const out = [];
    for (const [, list] of visibleGroups) {
      for (const h of list) {
        if ((h.status || '').trim() === 'Automatically') continue; // auto-tracked, not the user's to log
        const info = habitPastDue(h, habitLog, nextLogMap);
        if (info) out.push({ h, ...info });
      }
    }
    return out;
  }, [visibleGroups, habitLog, nextLogMap]);

  // Search any habit by name — including On Hold habits that don't show in the
  // routines — so you can find one and see its status anywhere.
  const searchResults = useMemo(() => {
    if (!q) return [];
    return habits
      .filter(h => (h.name || '').toLowerCase().includes(q))
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [habits, q]);

  const searchBar = (
    <div style={{ position: 'relative', marginBottom: '0.85rem', maxWidth: 360 }}>
      <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8', fontSize: '0.85rem' }}>🔍</span>
      <input
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="Search habits…"
        style={{ width: '100%', boxSizing: 'border-box', padding: '0.45rem 1.9rem', borderRadius: 8, border: '1px solid var(--color-border, #e2e8f0)', fontSize: '0.85rem', background: 'var(--color-surface, #fff)' }}
      />
      {query && (
        <button onClick={() => setQuery('')} title="Clear" style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', border: 'none', background: 'none', cursor: 'pointer', color: '#94a3b8', fontSize: '0.95rem' }}>×</button>
      )}
    </div>
  );

  if (q) {
    return (
      <div>
        {searchBar}
        {searchResults.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)' }}>No habits match “{query.trim()}”.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {searchResults.map(h => (
              <div key={h.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0.45rem 0.6rem', background: 'var(--color-surface, #fff)', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 8 }}>
                <span style={{ flex: 1, fontSize: '0.88rem', fontWeight: 600 }}>{h.name || <em style={{ color: '#aaa' }}>untitled</em>}{autoTrackedIds.has(h.id) && <AutoNameBadge />}</span>
                {(h.routine || '').trim() && <span style={routineTag} title="Routine">{(h.routine || '').trim()}</span>}
                {(h.cadence || '').trim() && <span style={cadenceTag}>{h.cadence}</span>}
                <StatusSelect value={h.status} onChange={v => onUpdate(h.id, 'status', v)} />
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (groups.length === 0) {
    return (
      <div>
        {searchBar}
        <p style={{ color: 'var(--color-text-muted)' }}>No habits yet — add some on the Habits tab.</p>
      </div>
    );
  }

  return (
    // overflowAnchor:none opts this subtree out of the browser's own scroll
    // anchoring. Chrome would otherwise try to absorb the same shift the layout
    // effect above corrects, and the two compensating for one change is how you
    // get a jump in the opposite direction. Its heuristics are also why the
    // jump survives today: native anchoring gives up when the element it picked
    // is the one that got removed, which is exactly the past-due banner's case.
    //
    // paddingRight leaves an empty gutter down the right-hand side of the
    // Routines tab. It is zero up to a 900px-wide window (no room to spare on a
    // phone or a narrow one), then grows with the window to at most 12rem.
    <div style={{ overflowAnchor: 'none', paddingRight: 'clamp(0px, calc((100vw - 900px) * 0.25), 12rem)' }}>
      {searchBar}
      {/* Daily / Weekly / Monthly view switch */}
      <div style={{ display: 'flex', gap: 4, marginBottom: '0.85rem', background: '#f1f5f9', borderRadius: 10, padding: 3, width: 'fit-content', maxWidth: '100%', overflowX: 'auto' }}>
        {VIEW_TABS.map(t => {
          const active = view === t.id;
          const dot = t.id === 'all' ? totalUnlogged : (cadenceUnlogged.manual[VIEW_TO_CADENCE[t.id]] || 0);
          const autoDot = t.id === 'all' ? totalAutoPending : (cadenceUnlogged.auto[VIEW_TO_CADENCE[t.id]] || 0);
          return (
            <button
              key={t.id}
              onClick={() => setView(t.id)}
              style={{
                cursor: 'pointer', padding: '0.35rem 0.9rem', borderRadius: 8,
                fontSize: '0.82rem', fontWeight: 600, border: 'none',
                display: 'inline-flex', alignItems: 'center', gap: 6,
                background: active ? 'var(--color-surface, #fff)' : 'transparent',
                color: active ? ACCENT : 'var(--color-text-muted, #64748b)',
                boxShadow: active ? '0 1px 3px rgba(0,0,0,0.12)' : 'none',
              }}
            >
              {t.label}
              {dot > 0 && (
                <span
                  title={`${dot} habit${dot > 1 ? 's' : ''} still for you to log`}
                  style={{ minWidth: 16, height: 16, borderRadius: 8, padding: '0 4px', background: '#dc2626', color: '#fff', fontSize: '0.62rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}
                >
                  {dot}
                </span>
              )}
              {autoDot > 0 && (
                <span
                  title={`${autoDot} habit${autoDot > 1 ? 's' : ''} tracked automatically, not yet recorded this period`}
                  style={{ minWidth: 16, height: 16, borderRadius: 8, padding: '0 4px', background: '#e2e8f0', color: '#475569', fontSize: '0.62rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 }}
                >
                  {autoDot}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Reveal the hidden "Automatically" habits. Counted across the sections
          currently in view, so the number always matches what the toggle adds. */}
      {autoStatusCount > 0 && (
        <button
          onClick={() => setShowAutoStatus(v => !v)}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            margin: '0 0 0.7rem', padding: '0.3rem 0.7rem', borderRadius: 999,
            border: '1px solid var(--color-border, #e2e8f0)', background: 'transparent',
            color: 'var(--color-text-muted, #64748b)', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer',
          }}
        >
          {showAutoStatus ? '🙈' : '👁'} {showAutoStatus ? 'Hide' : 'Show'} {autoStatusCount} “Automatically” habit{autoStatusCount > 1 ? 's' : ''}
        </button>
      )}

      {/* Past-due warning: scheduled occurrences that already went by unlogged. */}
      {pastDueList.length > 0 && (
        <div
          role="alert"
          style={{
            display: 'flex', flexDirection: 'column', gap: 4,
            margin: '0 0 0.85rem', padding: '0.6rem 0.8rem',
            border: '1px solid #fca5a5', borderLeft: '4px solid #dc2626',
            borderRadius: 8, background: '#fef2f2',
          }}
        >
          <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#b91c1c' }}>
            ⚠ {pastDueList.length} habit{pastDueList.length > 1 ? 's' : ''} past due
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {pastDueList.slice(0, 8).map(({ h, label }) => (
              <div key={h.id} style={{ fontSize: '0.76rem', color: '#7f1d1d' }}>
                • <strong style={{ fontWeight: 700 }}>{h.name || 'Untitled'}</strong> — {label}
              </div>
            ))}
            {pastDueList.length > 8 && (
              <div style={{ fontSize: '0.76rem', color: '#b91c1c', fontWeight: 600 }}>
                +{pastDueList.length - 8} more
              </div>
            )}
          </div>
        </div>
      )}

      {visibleGroups.length === 0 ? (
        <p style={{ color: 'var(--color-text-muted)' }}>
          No {(VIEW_TABS.find(t => t.id === view)?.label || view).toLowerCase()} habits.
        </p>
      ) : (
        <div ref={sectionsRef} style={{ display: 'flex', flexDirection: 'column', gap: '1.4rem' }}>
          {visibleGroups.map(([cadenceName, list]) => (
            <RoutineSection key={cadenceName} cadenceName={cadenceName} list={list} habitLog={habitLog} habitLogAuto={habitLogAuto} streaks={streaks} autoTrackedIds={autoTrackedIds} autoStatusFor={autoStatusFor} nextLogOverride={(nextLogMap || {})[cadenceName] || ''} onSetNextLog={onSetNextLog} onUpdate={onUpdate} openMenu={openMenu} onCycleMark={onCycleMark} nameColW={nameColW} onNameColW={setNameColW} onReorder={onReorder} routineOrder={routineOrder[cadenceName]} onReorderRoutines={onReorderRoutines} onMoveToRoutine={onMoveToRoutine} onBulkMark={onBulkMark} ptoSkips={ptoSkips} onOpen={onOpen} onMakeAutomatic={onMakeAutomatic} showAutoStatus={showAutoStatus} />
          ))}
        </div>
      )}
    </div>
  );
}

const VIEW_TABS = [
  { id: 'all', label: 'All' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'annually', label: 'Yearly' },
];
// View-tab id → the cadence section it shows.
const VIEW_TO_CADENCE = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', annually: 'Annually' };

// 7-day strip (Mon–Sun of the current week) for a daily habit, today
// highlighted. Each day is a button — clicking it opens the day menu so any day
// (not just today) can be set to a mark or erased.
function WeekStrip({ habit, habitId, habitName, habitLog, habitLogAuto, openMenu, onCycleMark }) {
  const today = dayKey(new Date());
  const monday = startOfISOWeek(new Date());
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const key = dayKey(d);
    const label = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const explicit = habitLog[key] ? habitLog[key][habitId] : undefined;
    const tracked = habit ? tracksDate(habit, d) : true;
    // Off-days (weekday not in trackDays) read as a derived Skip — shown but not
    // stored. An explicit mark always wins.
    const offSkip = !explicit && !tracked;
    const mark = explicit || (offSkip ? 'skipped' : undefined);
    return { key, label, letter: WEEKDAY_ABBR[i][0], isToday: key === today, mark, tracked, offSkip, auto: isAutoMark(habitLogAuto, key, habitId, explicit) };
  });
  return (
    <div style={{ display: 'flex', gap: 4 }}>
      {days.map(d => (
        <HoldButton
          key={d.key}
          // An off-day's Skip is derived, not stored — cycling it would write a
          // mark to a day the habit isn't tracked on, so those stay menu-only.
          onClick={d.offSkip ? undefined : () => onCycleMark(habitId, d.key, nextMarkInCycle(d.mark))}
          onHold={() => openMenu(habitId, d.key, `${habitName || 'Habit'} · ${d.label}`)}
          title={d.offSkip ? `${d.label} · off day — counts as a skip` : `${d.label} — click to cycle, hold for the menu`}
          style={{
            flex: 1, textAlign: 'center', borderRadius: 6, padding: '3px 0', cursor: 'pointer',
            // A logged mark's colour (green for "Did it") always wins over today's
            // blue highlight, so a completed day reads as green even when it's today.
            border: `1px solid ${d.mark ? MARK_META[d.mark].color + (d.isToday ? '' : '55') : (d.isToday ? ACCENT : '#eef2f6')}`,
            background: d.mark ? MARK_META[d.mark].color + (d.isToday ? '22' : '12') : (d.isToday ? ACCENT + '0f' : 'var(--color-surface, #fff)'),
            // Off days (e.g. weekends for a weekday habit) show a derived Skip (⏭),
            // dimmed so they read as auto rather than a mark you tapped. An explicit
            // mark shows full-strength.
            opacity: d.offSkip ? 0.55 : 1,
          }}
        >
          <div style={{ fontSize: '0.58rem', fontWeight: 700, color: d.mark ? MARK_META[d.mark].color : (d.isToday ? ACCENT : '#94a3b8') }}>{d.letter}</div>
          <div style={{ fontSize: '0.85rem', fontWeight: 800, lineHeight: 1.2, color: d.mark ? MARK_META[d.mark].color : '#d1d5db' }}>
            {d.mark ? MARK_META[d.mark].icon : (d.tracked ? '·' : '–')}
            {d.auto && <span title="Automatically logged" style={{ fontSize: '0.5rem', fontWeight: 800, color: '#2563eb', verticalAlign: 'super', marginLeft: 1 }}>A</span>}
          </div>
        </HoldButton>
      ))}
    </div>
  );
}

// The 7 weeks shown by the weekly strip/header: offsets -5..-1 = past 5 weeks,
// 0 = this week, +1 = next week upcoming. Each week's displayed date is its
// scheduled LOG day (ISO-week Monday + logOffset days, e.g. that week's Sunday),
// so labels match the day you actually log on. Storage keys stay ISO-week based.
function weeklyStripWeeks(logOffset = 0) {
  const sunday = sundayOf(new Date());   // Sunday that starts the current week
  const curKey = weekKey(sunday);
  // Show the past 3 weeks of history, plus the current week and the upcoming
  // one (offsets -3 … +1) — a tighter 5-week window.
  return Array.from({ length: 5 }, (_, i) => {
    const offset = i - 3;
    const weekSun = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + offset * 7);
    const key = weekKey(weekSun);
    // Label date = the scheduled log day within this Sun–Sat week (logOffset days
    // from Sunday; 0 = Sunday itself).
    const logDate = new Date(weekSun.getFullYear(), weekSun.getMonth(), weekSun.getDate() + logOffset);
    const weekNo = key.slice(key.indexOf('W') + 1);          // "28" from 2026-W28
    // Sunday-anchored week span, e.g. "Jul 12 – 18".
    const weekSat = new Date(weekSun.getFullYear(), weekSun.getMonth(), weekSun.getDate() + 6);
    const rangeLabel = `${weekSun.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${
      weekSun.getMonth() === weekSat.getMonth()
        ? weekSat.getDate()
        : weekSat.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    }`;
    return {
      key,
      date: logDate,
      weekNo,
      primary: `W${weekNo}`,                                 // column header, e.g. "W28"
      shortLabel: rangeLabel,                                // week span, e.g. "Jul 12 – 18"
      fullLabel: logDate.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
      isCurrent: key === curKey,
      isNext: offset === 1,
    };
  });
}

// The routine-table column strip for ANY cadence — one entry per period, same
// shape weeklyStripWeeks returns so the weekly table renders every cadence.
// Weekly keeps its schedule-aware builder. Daily shows a ROLLING last 7 days
// ending today (carrying each day's Date so off-days can dim) — a calendar
// week answered "how am I doing this week", which is a near-empty strip every
// Monday; the rolling window always shows a full week of recent history.
// Monthly shows the
// past 4 months (3 past · current), matching the mobile Habits month strip —
// no upcoming column, since a month you haven't reached isn't loggable history.
// Annually keeps the wider trailing window ending one period ahead
// (5 past · current · next).
// Days in the Daily strip — a rolling week ending today. Mirrored on mobile in
// PrepDay/src/components/HabitsScreen.tsx.
const DAILY_STRIP_DAYS = 7;

function periodStripCols(canon, logOffset = 0) {
  if (canon === 'Weekly') return weeklyStripWeeks(logOffset);
  const today = new Date();
  const curKey = periodKey(canon, today);
  if (canon === 'Daily') {
    // Rolling window: 6 days back through today, so today is always the last
    // column and you're always looking at a full week of history.
    return Array.from({ length: DAILY_STRIP_DAYS }, (_, i) => {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DAILY_STRIP_DAYS - 1) + i);
      const key = periodKey('Daily', d);
      return {
        key,
        date: d,
        primary: d.toLocaleDateString(undefined, { weekday: 'narrow' }),   // M T W…
        shortLabel: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        fullLabel: d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
        isCurrent: key === curKey,
        isNext: false,
      };
    });
  }
  // Monthly: 3 past · current (4 months). Annually: 5 past · current · next (7).
  const span = canon === 'Monthly' ? 4 : 7;
  const back = span - 1 - (canon === 'Monthly' ? 0 : 1); // trailing periods before "current"
  return Array.from({ length: span }, (_, i) => {
    const offset = i - back;
    let d, key, primary, shortLabel, fullLabel;
    if (canon === 'Monthly') {
      d = new Date(today.getFullYear(), today.getMonth() + offset, 1);
      key = periodKey('Monthly', d);
      primary = d.toLocaleDateString(undefined, { month: 'short' });        // Jul
      shortLabel = String(d.getFullYear());
      fullLabel = d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    } else { // Annually
      d = new Date(today.getFullYear() + offset, 0, 1);
      key = periodKey('Annually', d);
      primary = String(d.getFullYear());                                    // 2026
      shortLabel = '';
      fullLabel = String(d.getFullYear());
    }
    return { key, date: d, primary, shortLabel, fullLabel, isCurrent: key === curKey, isNext: offset === 1 };
  });
}

// "Move to routine" popup — double-click a habit on the Routines tab. Lists the
// existing routines (sorted in the usual order) plus a field to type a new one.
function MoveRoutineModal({ habit, habits, onMove, onClose }) {
  const [newRoutine, setNewRoutine] = useState('');
  const current = (habit.routine || '').trim();
  const allOptions = useMemo(() => routineNamesFrom(habits), [habits]);
  // Typing filters the list above the box, so the field predicts an existing
  // routine instead of quietly creating a near-duplicate ("Morning " / "morning").
  const typed = newRoutine.trim().toLowerCase();
  const options = typed ? allOptions.filter(r => r.toLowerCase().includes(typed)) : allOptions;
  // An exact (case-insensitive) hit means Enter should move to THAT routine
  // rather than mint a second one differing only by case.
  const exact = allOptions.find(r => r.toLowerCase() === typed);
  const submit = () => {
    const name = exact || newRoutine.trim();
    if (name) onMove(name);
  };

  return (
    <div style={overlay} onClick={onClose}>
      <div style={{ ...modal, width: 'min(92vw, 360px)', maxHeight: '82vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 0.15rem', fontSize: '1rem' }}>Move to routine</h3>
        <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 0.7rem' }}>{habit.name || 'Habit'}</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {options.map(r => {
            const active = r === current;
            return (
              <button
                key={r}
                onClick={() => onMove(r)}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', textAlign: 'left',
                  padding: '0.5rem 0.7rem', borderRadius: 8, cursor: 'pointer',
                  border: `1px solid ${active ? ACCENT : 'var(--color-border, #e2e8f0)'}`,
                  background: active ? ACCENT + '14' : 'var(--color-surface, #fff)',
                  fontSize: '0.88rem', fontWeight: 600, color: 'var(--color-text, #1e293b)',
                }}
              >
                <span>{r}</span>
                {active && <span style={{ color: ACCENT, fontSize: '0.78rem' }}>current</span>}
              </button>
            );
          })}
        </div>
        {typed && options.length === 0 && (
          <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', margin: '0.5rem 0 0' }}>
            No routine matches — “{newRoutine.trim()}” will be created.
          </p>
        )}
        <div style={{ display: 'flex', gap: 6, marginTop: '0.8rem' }}>
          <input
            value={newRoutine}
            onChange={e => setNewRoutine(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') submit(); }}
            placeholder="Find or add a routine…"
            list="habit-routine-options-move"
            style={fieldInput}
          />
          <datalist id="habit-routine-options-move">
            {allOptions.map(r => <option key={r} value={r} />)}
          </datalist>
          <button onClick={submit} disabled={!newRoutine.trim()} style={primaryBtn}>
            {exact ? 'Move' : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Confirm deleting a routine: drop its habits, or keep them by moving to
// Unsorted. (Routines only exist as the `routine` field on habits.)
function DeleteRoutineModal({ name, count, onUnsort, onDeleteHabits, onClose }) {
  return (
    <div style={overlay} onClick={onClose}>
      <div style={{ ...modal, width: 'min(92vw, 380px)' }} onClick={e => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 0.4rem', fontSize: '1rem' }}>Delete routine “{name}”?</h3>
        <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', margin: '0 0 1rem', lineHeight: 1.45 }}>
          {count === 0
            ? 'This routine has no habits.'
            : `It has ${count} habit${count > 1 ? 's' : ''}. Keep them by moving to Unsorted, or delete them too.`}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {count > 0 && (
            <button onClick={onUnsort} style={{ ...ghostBtn, padding: '0.6rem', textAlign: 'left' }}>
              Move {count} habit{count > 1 ? 's' : ''} to Unsorted
            </button>
          )}
          <button
            onClick={onDeleteHabits}
            style={{ border: '1px solid #fca5a5', background: '#fff', color: '#dc2626', borderRadius: 8, padding: '0.6rem', cursor: 'pointer', fontSize: '0.88rem', fontWeight: 600, textAlign: 'left' }}
          >
            {count > 0 ? `Delete the routine and its ${count} habit${count > 1 ? 's' : ''}` : 'Delete routine'}
          </button>
          <button onClick={onClose} style={{ ...ghostBtn, padding: '0.6rem' }}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ── "How close is this to Automatic?" ───────────────────────────────────────
// Press and hold a habit's NAME on the Routines page and this opens.
//
// The promotion rule otherwise only ever speaks up on the single page load it
// fires on, which makes it feel like it came out of nowhere. This shows the
// same numbers while they're still moving — where the habit stands, what's
// still missing, and the date it would cross the line if nothing slips.
//
// Read-only apart from one button: a habit that has already earned the status
// but was asked-and-answered (autoPromoteDeclinedAt) is not offered it again until a fresh 60 logged days earn it
// — so without a way to say yes here the panel would be a dead end.
/**
 * The body of that panel, on its own so the habit popup can show the same
 * answer without press-and-holding anything: "when does this get offered
 * Automatically, and where is it now?" is a question about the habit, and the
 * popup is where you go to ask questions about a habit.
 *
 * Read-only. Both callers render their own "Make it automatic" button, because
 * one has a modal footer to put it in and the other is a section in a longer
 * form.
 */
function AutoPromoteBody({ habit, habitLog, autoTracked, compact = false }) {
  const p = autoPromoteProgress(habit, habitLog);
  const status = (habit.status || '').trim();
  const alreadyAuto = status === 'Automatically';
  const eta = (p.daily && !p.earned && !alreadyAuto) ? autoPromoteEta(habit, habitLog) : null;
  const noEvidence = p.total > 0 && (p.done + p.skipped + p.missed) === 0;
  const fmtDay = d => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const settledOn = p.settledAt ? new Date(p.settledAt) : null;
  const muted = { fontSize: '0.82rem', lineHeight: 1.55, color: 'var(--color-text-muted, #64748b)' };
  const note = (bg, border, color, children) => (
    <div style={{ margin: '0.85rem 0 0', padding: '0.6rem 0.7rem', borderRadius: 8, background: bg, border: `1px solid ${border}`, fontSize: '0.82rem', lineHeight: 1.5, color }}>
      {children}
    </div>
  );

  const chips = [
    { k: 'done', n: p.done, label: 'did it' },
    { k: 'skipped', n: p.skipped, label: 'skipped' },
    { k: 'missed', n: p.missed, label: 'no' },
  ];

  return (
    <>
      {alreadyAuto ? (
        <p style={muted}>
          This one is already on <strong>Automatically</strong>
          {settledOn && p.settled === 'promoted' ? ` — made automatic on ${fmtDay(settledOn)}` : ''}
          . It's off the needs-logging counts, and there's nothing left to earn. Set another
          status and it comes back to your routines, and the rule starts watching it again.
        </p>
      ) : !p.daily ? (
        <p style={muted}>
          The rule only watches <strong>daily</strong> habits — this one is {cadenceCanon(habit.cadence).toLowerCase()}.
          A {cadenceCanon(habit.cadence).toLowerCase()} habit stays on your routines until you set its status
          to <em>Automatically</em> yourself.
        </p>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: '0.45rem' }}>
            <span style={{ fontSize: compact ? '1.5rem' : '1.9rem', fontWeight: 800, lineHeight: 1, color: p.earned ? '#16a34a' : ACCENT }}>
              {Math.round(p.rate)}%
            </span>
            <span style={muted}>
              {p.total < AUTO_PROMOTE_DAYS
                ? `${p.done} done of ${p.total} logged days so far · needs ${AUTO_PROMOTE_DAYS} logged, more than ${AUTO_PROMOTE_PCT}% done`
                : `${p.done} of the last ${p.total} logged days · needs ${p.needed} (more than ${AUTO_PROMOTE_PCT}%)`}
            </span>
          </div>

          {/* The bar is the whole 0–100 scale, with the pass mark drawn on it,
              so "close" and "nowhere near" look different at a glance. */}
          <div style={{ position: 'relative', margin: '0 0 0.35rem' }}>
            <div style={{ height: 12, borderRadius: 6, background: '#f1f5f9', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
              <div style={{ width: `${Math.max(0, Math.min(100, p.rate))}%`, height: '100%', background: p.earned ? '#16a34a' : ACCENT }} />
            </div>
            <div
              title={`The bar: more than ${AUTO_PROMOTE_PCT}%`}
              style={{ position: 'absolute', left: `${AUTO_PROMOTE_PCT}%`, top: -3, bottom: -3, width: 2, background: '#0f172a', borderRadius: 1 }}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', fontSize: '0.68rem', fontWeight: 700, color: '#0f172a', marginBottom: '0.7rem', paddingRight: `${100 - AUTO_PROMOTE_PCT}%` }}>
            <span style={{ transform: 'translateX(50%)' }}>{AUTO_PROMOTE_PCT}%</span>
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {chips.map(c => (
              <span
                key={c.k}
                title={c.k === 'skipped'
                  ? `Skipped days passed over on the way back — they don't count either way`
                  : `${MARK_META[c.k].label} — ${c.n} of the last ${p.total} logged days`}
                style={{ fontSize: '0.72rem', fontWeight: 700, borderRadius: 6, padding: '2px 7px', color: MARK_META[c.k].color, background: MARK_META[c.k].color + '18', border: `1px solid ${MARK_META[c.k].color}44` }}
              >{MARK_META[c.k].icon} {c.n} {c.label}</span>
            ))}
            <span
              title={`Unlogged days passed over on the way back — they don't count either way`}
              style={{ fontSize: '0.72rem', fontWeight: 700, borderRadius: 6, padding: '2px 7px', color: '#94a3b8', background: '#f1f5f9', border: '1px solid #e2e8f0' }}
            >· {p.blank} not logged (passed over)</span>
          </div>

          {noEvidence
            ? note('#f8fafc', '#e2e8f0', 'var(--color-text-muted, #64748b)', (
              <>
                <strong>Nothing logged in this window yet.</strong> The rule needs a record to read, so it
                won't offer anything until this habit has some history.{' '}
                {eta && eta.days > 0 && <>Start today and keep it up every tracked day, and it qualifies on <strong>{fmtDay(eta.date)}</strong>.</>}
              </>
            ))
            : p.earned
              ? note('#f0fdf4', '#bbf7d0', '#166534', (
                <>
                  <strong>It's earned it.</strong>{' '}
                  {p.settled === 'declined' && settledOn
                    ? <>You chose to keep tracking it on {fmtDay(settledOn)}, so it won't ask again until it earns it on 60 fresh logged days after that — but you can move it now.</>
                    : p.settled === 'promoted' && settledOn
                      ? <>It was already made automatic once (on {fmtDay(settledOn)}) and moved back since, so it won't ask again until it earns it on 60 fresh logged days after that — but you can move it now.</>
                      : <>You'll be asked next time this page loads.</>}
                </>
              ))
              : note('#f8fafc', '#e2e8f0', 'var(--color-text-muted, #64748b)', (
                <>
                  <strong>{p.shortBy} more {p.shortBy === 1 ? 'day' : 'days'}</strong> of doing it would clear it.{' '}
                  {eta
                    ? (eta.days === 0
                      ? <>Logging today gets it there.</>
                      : <>Keep it up every tracked day and it qualifies on <strong>{fmtDay(eta.date)}</strong> — {eta.days} {eta.days === 1 ? 'day' : 'days'} away.</>)
                    : null}
                </>
              ))}

          {p.blockedByStatus && !alreadyAuto && note('#fffbeb', '#fde68a', '#92400e', (
            <>The rule skips habits set to <strong>{p.blockedByStatus}</strong> — it won't offer this one while that's the status, however the numbers above look.</>
          ))}

          {autoTracked && note('#eff6ff', '#bfdbfe', '#1e40af', (
            <>A rule under <strong>Automatic</strong> already fills this habit in for you. That's a different thing from the <em>Automatically</em> status, which takes it off the routines entirely — the numbers above are still what decides that.</>
          ))}
        </>
      )}

      <p style={{ margin: '0.95rem 0 0', fontSize: '0.72rem', lineHeight: 1.5, color: '#94a3b8' }}>
        A daily habit done on more than {AUTO_PROMOTE_PCT}% of its last {AUTO_PROMOTE_DAYS} logged days (Did it, ★ or
        No) is offered the <em>Automatically</em> status, once. Skipped and unlogged days are passed over — it looks
        further back instead.
      </p>
    </>
  );
}

function AutoProgressModal({ habit, habitLog, autoTracked, onMakeAutomatic, onClose }) {
  const p = autoPromoteProgress(habit, habitLog);
  const alreadyAuto = (habit.status || '').trim() === 'Automatically';

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div style={overlay} role="dialog" aria-modal="true" aria-labelledby="auto-progress-title" onClick={onClose}>
      <div style={modal} onClick={e => e.stopPropagation()}>
        <h3 id="auto-progress-title" style={{ margin: '0 0 0.15rem', fontSize: '1.05rem' }}>
          {habit.name || 'Untitled habit'}
        </h3>
        <p style={{ margin: '0 0 0.9rem', fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted, #94a3b8)' }}>
          Progress to “Automatically”
        </p>

        <AutoPromoteBody habit={habit} habitLog={habitLog} autoTracked={autoTracked} />

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.9rem' }}>
          <button type="button" style={ghostBtn} onClick={onClose}>Close</button>
          {p.daily && p.earned && !alreadyAuto && (
            <button type="button" style={primaryBtn} onClick={() => { onMakeAutomatic?.(habit.id); onClose(); }}>
              Make it automatic
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// One cadence section (Daily / Weekly / …). Inside it, habits are split into
// their named routine (or "No routine"), and can be dragged to reorder within
// a routine. Grab the ⠿ handle to drag; each row has a routine dropdown.
function RoutineSection({ cadenceName, list, habitLog, habitLogAuto, streaks, autoTrackedIds = new Set(), autoStatusFor = () => '', nextLogOverride, onSetNextLog, onUpdate, openMenu, onCycleMark, nameColW = NAME_COL_DEFAULT, onNameColW, onReorder, routineOrder, onReorderRoutines, onMoveToRoutine, onBulkMark, ptoSkips = new Set(), onOpen, onMakeAutomatic, showAutoStatus = false }) {
  const linkedDone = useContext(LinkedDoneContext);
  // What's being dragged: a habit row { id, groupKey }, or a whole routine
  // group { routine } (grabbed by its heading).
  const [drag, setDrag] = useState(null);
  const [editingNext, setEditingNext] = useState(false);
  // Press-and-hold a habit name → how close it is to the Automatically status.
  // Kept here rather than on the page: `list` already holds the habit and
  // habitLog is already a prop, so only the accept action has to travel down.
  const [autoProgressId, setAutoProgressId] = useState(null);
  // Weekly table bulk-edit: when on, clicking cells/headers/rows selects them
  // (instead of opening the single-cell menu); an action bar applies one mark to
  // the whole selection. Selection key is `${habitId}|${weekKey}`.
  const [bulkMode, setBulkMode] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  // Column strip for this cadence (Daily = the rolling last 7 days ending
  // today, Weekly = the weeks in view, Monthly = the past 4 months, Annually = 7
  // periods). Computed up front so the resizable columns can size to the actual
  // count.
  //
  // Weekly strip cells are labeled by the section's scheduled log DAY (e.g.
  // Sunday), measured from the Sun–Sat week's START (Sun 0 … Sat 6); when multiple
  // days are scheduled we use the latest (the week's deadline). Falls back to
  // Sunday (0, the week start) on auto with no set schedule.
  const weeklyRec = (nextLogOverride && typeof nextLogOverride === 'object') ? nextLogOverride : null;
  const weekLogOffset = (cadenceCanon(cadenceName) === 'Weekly' && weeklyRec?.weekDays?.length)
    ? Math.max(...weeklyRec.weekDays.map(d => WD_NAMES.indexOf(d))) // WD_NAMES[0]=sunday
    : 0;
  const weekCols = periodStripCols(cadenceCanon(cadenceName), weekLogOffset);
  // Resizable columns (Habit, one per period, then %). Widths persist in
  // localStorage, keyed by column count so cadences with different strip lengths
  // don't overwrite each other's saved widths.
  // Column order: Habit, one per period, then %. Storage key is bumped to v3
  // because the routine-dropdown column was removed (a habit's routine is the
  // group it sits in — drag it to another group, or edit it in the habit popup).
  const colStorageKey = `habitWeeklyColWidths-v3-${2 + weekCols.length}`;
  // Weekly columns carry a full date span ("Jul 12 – 18") so they need more room
  // than a single day/month/year label.
  const periodColW = cadenceCanon(cadenceName) === 'Weekly' ? 72 : 46;
  const [colWidths, setColWidths] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem(colStorageKey));
      if (Array.isArray(s) && s.length === 2 + weekCols.length && s.every(n => typeof n === 'number')) return s;
    } catch { /* ignore */ }
    return [220, ...Array(weekCols.length).fill(periodColW), 46];
  });
  const isAuto = h => (h.status || '').trim() === 'Automatically';
  // Three buckets, mirroring the mobile Routines tab:
  //   activeList     — what you actually log by hand; the only rows shown by default
  //   rule-automated — an enabled rule logs these on its own. They sit IN the
  //                    routine groups beside the hand-logged rows (greyed, with
  //                    the A badge) so they can be dragged to any position —
  //                    between manual habits included. They used to be fenced
  //                    off in an "Automatic" block at the bottom.
  //   statusAutoList — the manual `status:'Automatically'` opt-out: established
  //                    habits you no longer track. HIDDEN by default (they aren't
  //                    yours to log, so they just pad the list), revealed by the
  //                    "Show N Automatically habits" toggle above the sections.
  // Weekly sections order by the DAY each habit is scheduled on, so one pinned
  // to Friday reads separately from the group on the section's shared Sunday —
  // the whole point of pinning a day. The sort is stable, so routine rank / drag
  // order / name still decide ties, and it only engages when something in the
  // section IS pinned: with no pins every offset is identical and the hand-made
  // order stands, exactly as before.
  //
  // The key is the weekday offset and NOT the next-due date, which is what this
  // used to sort on. A due date answers "when next?", and the answer changes the
  // moment you tick the box: weeklyHabitSchedule returns today for a pinned
  // habit that is due and blank, then rolls to next week once it is logged (both
  // via its own loggedThisWeek branch and via the anchor nextRecurrenceDate
  // derives from the log). So marking a habit re-sorted its row to the bottom of
  // the section, out from under the cursor that had just clicked it. The offset
  // is a property of the SCHEDULE alone — nothing in it can move because of a
  // mark. The badges beside each row still read the real next-due date; it is
  // only the row order that had no business depending on it.
  // Everything on screen by default, in display order: hand-logged and
  // rule-automated habits together.
  const shownList = (() => {
    const base = list.filter(h => autoTrackedIds.has(h.id) || !isAuto(h));
    if (cadenceCanon(cadenceName) !== 'Weekly' || !base.some(h => habitWeekDays(h))) return base;
    return base
      .map((h, i) => ({ h, i, d: weeklyDueOffset(h) ?? weekLogOffset }))
      .sort((a, b) => a.d - b.d || a.i - b.i)
      .map(x => x.h);
  })();
  const activeList = shownList.filter(h => !autoTrackedIds.has(h.id));
  const statusAutoList = list.filter(h => !autoTrackedIds.has(h.id) && isAuto(h));
  // Red count of trackable habits whose current period is still unlogged
  // (daily habits that are off today don't count as needing a mark).
  const uncompleted = activeList.filter(h => {
    if (isAuto(h)) return false; // established — not the user's to log
    if ((habitLog[habitPeriodKey(h)] || {})[h.id] !== undefined) return false; // already logged
    // A pinned Weekly habit isn't "due" until its day of the week arrives; an
    // every-N-months habit still owes a blank cycle through its off months.
    if (cadenceCanon(h.cadence) === 'Weekly') return habitDueNow(h); // also every-N-weeks
    if (cadenceCanon(h.cadence) === 'Monthly') return habitDueNow(h);
    return tracksDate(h);
  }).length;

  // Sub-group the shown habits by routine. shownList is already sorted
  // (routine rank → manual order → name), so groups emerge in routine order and
  // rows within a group in their drag order.
  const subGroups = useMemo(() => {
    const map = new Map();
    for (const h of shownList) {
      const key = (h.routine || '').trim();
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(h);
    }
    // A hand-dragged routine order wins; routines it doesn't mention keep
    // the built-in order below the ones it does.
    const saved = Array.isArray(routineOrder) ? routineOrder : [];
    const rank = key => { const i = saved.indexOf(key); return i < 0 ? Infinity : i; };
    return [...map.entries()]
      .map((g, i) => ({ g, i, r: rank(g[0]) }))
      .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r - b.r))
      .map(x => x.g);
  }, [shownList, routineOrder]);

  // Drop on a habit row (targetId) or on a routine heading (targetId null).
  function handleDrop(targetId, groupKey, groupItems) {
    const d = drag;
    setDrag(null);
    if (!d) return;
    // A routine group dropped on another group: take that group's place.
    if (d.routine !== undefined) {
      if (d.routine === groupKey) return;
      const keys = subGroups.map(([k]) => k);
      const from = keys.indexOf(d.routine);
      const to = keys.indexOf(groupKey);
      if (from < 0 || to < 0) return;
      keys.splice(to, 0, keys.splice(from, 1)[0]);
      onReorderRoutines?.(cadenceCanon(cadenceName), keys);
      return;
    }
    if (d.id === targetId) return;
    const ids = groupItems.map(x => x.id);
    if (d.groupKey !== groupKey) {
      // A habit dropped into another routine: it joins that routine where it
      // landed (at the end when dropped on the heading).
      const to = targetId == null ? ids.length : ids.indexOf(targetId);
      if (to < 0) return;
      ids.splice(to, 0, d.id);
      onMoveToRoutine?.(d.id, groupKey, ids);
      return;
    }
    if (targetId == null) return;
    const from = ids.indexOf(d.id);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    onReorder(ids);
  }

  // ---- Weekly table + bulk-edit helpers ----------------------------------
  const borderCol = 'var(--color-border, #e2e8f0)';
  const thBase = { padding: '5px 6px', borderBottom: `2px solid ${borderCol}`, background: 'var(--color-background, #fff)', verticalAlign: 'bottom' };
  const cellId = (habitId, key) => `${habitId}|${key}`;
  const setCells = (ids, on) => setSelected(prev => {
    const n = new Set(prev);
    ids.forEach(id => (on ? n.add(id) : n.delete(id)));
    return n;
  });
  const toggleCell = (habitId, key) => setSelected(prev => {
    const n = new Set(prev); const id = cellId(habitId, key);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });
  const toggleMany = (ids) => { const allOn = ids.length > 0 && ids.every(id => selected.has(id)); setCells(ids, !allOn); };
  const toggleColumn = (key) => toggleMany(activeList.map(h => cellId(h.id, key)));
  const toggleRow = (habitId) => toggleMany(weekCols.map(w => cellId(habitId, w.key)));
  const toggleGroup = (items) => toggleMany(items.filter(h => !autoTrackedIds.has(h.id)).flatMap(h => weekCols.map(w => cellId(h.id, w.key))));
  const clearSel = () => setSelected(new Set());
  const applyBulk = (mark) => {
    const cells = [...selected].map(id => { const i = id.lastIndexOf('|'); return { habitId: id.slice(0, i), key: id.slice(i + 1) }; });
    onBulkMark?.(cells, mark);
    clearSel();
  };
  // colWidths[0] is superseded by the shared nameColW (see RoutinesView).
  const totalTableWidth = nameColW + colWidths.slice(1).reduce((a, b) => a + b, 0);
  const startColResize = (idx, e) => {
    e.preventDefault(); e.stopPropagation();
    const startX = e.clientX;
    const startW = idx === 0 ? nameColW : colWidths[idx];
    let lastW = startW;
    const onMove = (ev) => {
      const w = Math.max(idx === 0 ? 120 : 30, startW + (ev.clientX - startX));
      lastW = w;
      if (idx === 0) onNameColW?.(w);
      else setColWidths(prev => { const n = [...prev]; n[idx] = w; return n; });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (idx === 0) { try { localStorage.setItem(NAME_COL_KEY, String(lastW)); } catch { /* ignore */ } return; }
      setColWidths(prev => { try { localStorage.setItem(colStorageKey, JSON.stringify(prev)); } catch { /* ignore */ } return prev; });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  // Small draggable handle on a header cell's right edge.
  const colResizeHandle = (idx) => (
    <span
      onMouseDown={(e) => startColResize(idx, e)}
      onClick={(e) => e.stopPropagation()}
      title="Drag to resize column"
      style={{ position: 'absolute', top: 0, right: -3, width: 7, height: '100%', cursor: 'col-resize', userSelect: 'none', zIndex: 2 }}
    />
  );

  // Every cadence (Daily / Weekly / Monthly / Annually) now renders the shared
  // period-strip table below via weeklyRow — the old per-cadence list rows were
  // removed so the Routines subtabs share one consistent layout.
  //
  // One <tr> in the table: name (+ drag / routine), status, %, then a
  // mark cell per week. In bulk mode, cells/name toggle selection instead of
  // opening the single-cell menu. Automatic (muted) habits are greyed and stay
  // out of bulk/past-due (rule-automated ones can still be dragged to reorder),
  // but their CELLS are still clickable — the engine
  // only ever guesses, so you can always overrule it by hand (and a mark you set
  // yourself is never overwritten; see api/run-habit-automations.js).
  const weeklyRow = (h, muted, groupKey, groupItems) => {
    const pct = habitKpi(h, habitLog);
    const streak = streakOf(streaks, h);
    const dragging = drag?.id === h.id;
    // Rule-automated rows are muted but still take part in the manual order.
    const canDrag = !muted || autoTrackedIds.has(h.id);
    // Scheduled occurrence already gone by, still empty (same helper the top-of-
    // page banner uses). Automatic habits aren't the user's to log, so skip them.
    const pastDue = (muted || isAuto(h)) ? null : habitPastDue(h, habitLog, {
      [cadenceCanon(h.cadence)]: (nextLogOverride && typeof nextLogOverride === 'object') ? nextLogOverride : undefined,
    });
    // Which of this row's cells are still waiting for a mark — the "where" the
    // past-due badge above can't express. Same exclusions, so a row that shows
    // no badge never rings a cell either.
    const needsLogging = (muted || isAuto(h)) ? null : makeNeedsLogging(h, habitLog);
    const rowSel = !muted && weekCols.length > 0 && weekCols.every(w => selected.has(cellId(h.id, w.key)));
    const reviewHabit = isReviewHabit(h);
    const tdBase = { borderBottom: `1px solid ${borderCol}`, padding: '3px 6px' };
    return (
      <tr
        key={h.id}
        className={styles.habitRow}
        onDragOver={!canDrag ? undefined : (e) => { if (drag) e.preventDefault(); }}
        onDrop={!canDrag ? undefined : (e) => { e.preventDefault(); handleDrop(h.id, groupKey, groupItems); }}
        style={{ background: dragging ? ACCENT + '0f' : undefined, opacity: dragging ? 0.5 : 1 }}
      >
        <td style={{ ...tdBase, minWidth: 150 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {canDrag && !bulkMode && (
              <span
                draggable
                onDragStart={(e) => { setDrag({ id: h.id, groupKey }); e.dataTransfer.effectAllowed = 'move'; }}
                onDragEnd={() => setDrag(null)}
                title="Drag to reorder, or onto another routine to move it there"
                style={{ cursor: 'grab', color: '#cbd5e1', fontSize: '0.9rem', userSelect: 'none', lineHeight: 1 }}
              >⠿</span>
            )}
            {/* One click on the NAME opens the habit. The old double-click rule
                was there so a stray click while marking couldn't throw a popup
                up — but marking happens on the grid cells to the right, and
                clicking a name is deliberate. Bulk mode still takes single
                click for row-select (that IS the mode's job), so it keeps
                double-click to open. Double-click stays wired everywhere so
                the old muscle memory doesn't break.

                Press and hold is the third gesture: how close this habit is to
                earning the Automatically status. Same HoldButton the mark cells
                use, so a hold means the same thing everywhere on this page —
                "tell me more about this square" — and it is deliberately not
                offered in bulk mode, where a press is a selection. A <button>
                rather than the old <span role="button"> because HoldButton
                needs the real element for pointer + keyboard behaviour; the
                style resets below keep it looking like the text it replaced. */}
            <HoldButton
              type="button"
              onClick={
                bulkMode && !muted ? () => toggleRow(h.id) : () => onOpen?.(h.id)
              }
              onHold={bulkMode ? undefined : () => setAutoProgressId(h.id)}
              onDoubleClick={() => onOpen?.(h.id)}
              title={
                bulkMode && !muted ? 'Click to select this habit’s whole row (double-click to open)'
                  : reviewHabit ? 'Click to review your automatic habits — hold for progress to Automatically'
                    : 'Click to open habit — hold to see its progress to “Automatically”'
              }
              style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.82rem', fontWeight: 600, color: muted ? '#94a3b8' : 'inherit', cursor: 'pointer', textDecoration: rowSel ? 'underline' : 'none', background: 'none', border: 'none', padding: 0, margin: 0, textAlign: 'left', fontFamily: 'inherit', lineHeight: 'inherit', display: 'block' }}
            >{h.name || <em style={{ color: '#aaa' }}>untitled</em>}</HoldButton>
            {/* Says out loud that this row does something when you click it —
                otherwise it looks identical to every other habit. */}
            {reviewHabit && !bulkMode && (
              <button
                type="button"
                onClick={() => onOpen?.(h.id)}
                title="Review your automatic habits"
                style={{ flexShrink: 0, fontSize: '0.62rem', fontWeight: 700, color: ACCENT, background: ACCENT + '14', border: `1px solid ${ACCENT}33`, borderRadius: 5, padding: '1px 5px', lineHeight: 1.4, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
              >🔁 Review</button>
            )}
            {/* Checklist progress for the current period — opens the popup,
                which is where the items are ticked. */}
            {hasChecklist(h) && (() => {
              const cp = checklistProgress(h, habitPeriodKey(h), linkedDone);
              const full = cp.done === cp.total;
              return (
                <button
                  type="button"
                  onClick={() => onOpen?.(h.id)}
                  title={`Checklist: ${cp.done} of ${cp.total} done ${periodHint(h.cadence).toLowerCase()} — click to open`}
                  style={{ flexShrink: 0, fontSize: '0.62rem', fontWeight: 700, color: full ? '#16a34a' : 'var(--color-text-muted, #64748b)', background: full ? '#16a34a14' : 'var(--color-surface-alt, #f1f5f9)', border: `1px solid ${full ? '#16a34a55' : 'var(--color-border, #e2e8f0)'}`, borderRadius: 5, padding: '1px 5px', lineHeight: 1.4, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
                >☑ {cp.done}/{cp.total}</button>
              );
            })()}
            {habitWeekDayLabel(h) && (
              <span
                title={`Scheduled for ${capWord(habitWeekDays(h)[0])}`}
                style={{ flexShrink: 0, fontSize: '0.62rem', fontWeight: 700, color: ACCENT, background: ACCENT + '14', border: `1px solid ${ACCENT}33`, borderRadius: 5, padding: '1px 5px', lineHeight: 1.4 }}
              >{habitWeekDayLabel(h)}</span>
            )}
            {/* "Due today" for a pinned Weekly habit whose day has arrived. The
                "Next: <date>" label that used to sit here on every other row
                was removed as clutter — the section header carries the date. */}
            {cadenceCanon(cadenceName) === 'Weekly' && !muted && weeklyHabitSchedule(h, weeklyRec, habitLog).dueNow && (
              <span
                title={`Its ${capWord(habitWeekDays(h)[0])} has arrived and this week is still blank`}
                style={{ flexShrink: 0, fontSize: '0.62rem', fontWeight: 700, color: '#dc2626', whiteSpace: 'nowrap' }}
              >Due today</span>
            )}
            {autoTrackedIds.has(h.id) && <AutoNameBadge />}
            {/* Status "Automatically" rows sit inline with the rest now, so the
                badge is what tells them apart (the old "Automatic" heading did). */}
            {!autoTrackedIds.has(h.id) && isAuto(h) && <AutoNameBadge title="Status: Automatically — no need to log" />}
            {/* One streak pill, not two. On a live run (2+) it shows 🔥current;
                when that run ties the all-time best it turns gold with 🏆 (you're
                AT your record — no need for a second badge). With no live run,
                show the muted all-time best 🏆longest instead. */}
            {(() => {
              const onRun = streak.current >= 2;
              const atBest = onRun && streak.current === streak.longest;
              if (onRun) {
                return (
                  <span
                    title={habitStreakTooltip(h, streak)}
                    style={{
                      flexShrink: 0, fontSize: '0.62rem', fontWeight: 800, borderRadius: 5, padding: '1px 5px',
                      lineHeight: 1.4, whiteSpace: 'nowrap', cursor: 'help',
                      color: atBest ? '#a16207' : '#c2410c',
                      background: atBest ? '#fef9c3' : '#ffedd5',
                      border: `1px solid ${atBest ? '#eab308' : '#fed7aa'}`,
                    }}
                  >{atBest ? '🏆' : '🔥'}{streak.current}</span>
                );
              }
              if (streak.longest >= 2) {
                return (
                  <span
                    title={habitStreakTooltip(h, streak)}
                    style={{
                      flexShrink: 0, fontSize: '0.62rem', fontWeight: 700, borderRadius: 5, padding: '1px 5px',
                      lineHeight: 1.4, whiteSpace: 'nowrap', cursor: 'help',
                      color: '#94a3b8', background: '#f1f5f9', border: '1px solid #e2e8f0',
                    }}
                  >🏆{streak.longest}</span>
                );
              }
              return null;
            })()}
            {pastDue && (
              <span
                title={`Past due — ${pastDue.label}`}
                style={{ flexShrink: 0, fontSize: '0.62rem', fontWeight: 800, color: '#fff', background: '#dc2626', border: '1px solid #dc2626', borderRadius: 5, padding: '1px 5px', lineHeight: 1.4, whiteSpace: 'nowrap' }}
              >Past due{pastDue.count > 1 ? ` ·${pastDue.count}` : ''}</span>
            )}
          </div>
        </td>
        {weekCols.map(w => {
          const mark = habitLog[w.key] ? habitLog[w.key][h.id] : undefined;
          const auto = isAutoMark(habitLogAuto, w.key, h.id, mark);
          const sel = selected.has(cellId(h.id, w.key));
          // A Daily habit limited to certain weekdays: its off-days are dimmed so
          // they read as inactive, but still clickable — you might do it anyway,
          // and there has to be somewhere to say so.
          const dailyOff = !!(w.date && cadenceCanon(h.cadence) === 'Daily' && !tracksDate(h, w.date));
          // A Monthly habit's in-between months (repeats every N) are off too,
          // but stay CLICKABLE: a mark logged before N changed must remain
          // correctable, and mobile lets you tap any month.
          // Likewise an every-N-weeks habit's off weeks.
          const weekOff = cadenceCanon(h.cadence) === 'Weekly' && !weeklyDueIn(h, w.key);
          const monthOff = (cadenceCanon(h.cadence) === 'Monthly' && !monthlyDueIn(h, w.key)) || weekOff;
          const off = dailyOff || monthOff;
          // Off cells without a mark show a derived Skip (⏭) — not stored.
          const shown = mark || (off ? 'skipped' : undefined);
          // Render dimmed/greyed only when showing the derived skip; a real mark
          // on an off day or month renders normally.
          const offLook = off && !mark;
          // Auto-tracked habits: explain on hover why this cell was / wasn't
          // auto-recorded, appended to the normal date/action tooltip.
          const autoTip = offLook ? '' : autoStatusFor(h.id, w.key, mark);
          const actionTip = muted ? `${w.fullLabel} — click to set this yourself`
            : (bulkMode ? 'Click to select' : `${w.fullLabel} — click to cycle, hold for the menu`);
          // Automatic rows are muted but NOT read-only: the engine's guess is
          // yours to correct, and a mark you set here is never overwritten by it.
          const baseTip = dailyOff ? `Off day — ${mark ? '' : 'counts as a skip — '}${actionTip}`
            : weekOff ? `Off week — due every ${habitWeekEvery(h)} weeks — ${actionTip}`
            : monthOff ? `Off month — due every ${habitMonthEvery(h)} months — ${actionTip}`
            : actionTip;
          // Empty, tracked, and already arrived: this is the box to click. It
          // gets an amber ring rather than a mark — the cell is still blank, and
          // drawing anything mark-shaped in it would read as an answer you'd
          // already given.
          const waiting = !!needsLogging && !sel && needsLogging(w, mark, off);
          const cellTitle = [
            waiting ? `${w.fullLabel} — not logged yet` : baseTip,
            autoTip,
          ].filter(Boolean).join(' — ') || undefined;
          return (
            <td key={w.key} style={{ ...tdBase, padding: 2, borderLeft: `1px ${w.isNext ? 'dashed' : 'solid'} ${borderCol}`, textAlign: 'center', background: offLook ? '#f8fafc' : ((w.isCurrent && !mark) ? ACCENT + '08' : undefined) }}>
              <HoldButton
                // Bulk mode keeps its old meaning — a click is a selection, and
                // holding is not a second gesture on top of that.
                onClick={() => ((bulkMode && !muted)
                  ? toggleCell(h.id, w.key)
                  : onCycleMark(h.id, w.key, nextMarkInCycle(mark, dailyOff || ptoSkips.has(`${w.key}|${h.id}`))))}
                onHold={(bulkMode && !muted) ? undefined
                  : () => openMenu(h.id, w.key, `${h.name || 'Habit'} · ${w.fullLabel}${w.isNext ? ' · upcoming' : ''}`)}
                title={cellTitle}
                style={{
                  width: '100%', minWidth: 34, height: 26, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', borderRadius: 5,
                  // A logged mark's colour (green for "Did it") always wins over the
                  // current-period blue tint, so a completed cell reads as green.
                  border: sel ? `2px solid ${ACCENT}` : (shown ? `1px solid ${MARK_META[shown].color}66` : (waiting ? `1px dashed ${NEEDS_LOG_COLOR}` : '1px solid transparent')),
                  background: sel ? ACCENT + '22' : (shown ? MARK_META[shown].color + '22' : (waiting ? NEEDS_LOG_COLOR + '14' : 'transparent')),
                  color: shown ? MARK_META[shown].color : (waiting ? NEEDS_LOG_COLOR : '#d1d5db'), fontWeight: 800, fontSize: '0.9rem',
                  // Derived off-day/off-month skips render dimmer than a mark you tapped.
                  opacity: offLook ? 0.5 : (w.isNext && !mark && !sel ? 0.5 : 1),
                }}
              >
                {shown ? MARK_META[shown].icon : (waiting ? '!' : '·')}
                {auto && <span title="Automatically logged" style={{ fontSize: '0.5rem', fontWeight: 800, color: '#2563eb', verticalAlign: 'super', marginLeft: 1 }}>A</span>}
              </HoldButton>
            </td>
          );
        })}
        {/* % completion lives on the far right. */}
        <td title={`${habitKpiTooltip(h, habitLog)}\n\n${habitStreakTooltip(h, streak)}`} style={{ ...tdBase, borderLeft: `1px solid ${borderCol}`, textAlign: 'center', fontSize: '0.78rem', color: muted ? '#cbd5e1' : 'var(--color-text-muted)', cursor: 'help' }}>{pct != null ? `${pct}%` : ''}</td>
      </tr>
    );
  };

  const canon = cadenceCanon(cadenceName);
  const canEditNext = canon !== 'Daily'; // Weekly / Monthly / Annually can be scheduled
  // A saved recurrence object wins; otherwise fall back to the auto next-period.
  const rec = (canEditNext && nextLogOverride && typeof nextLogOverride === 'object') ? nextLogOverride : null;
  // Next date the user will need to log this cadence's habits.
  const nextLog = (() => {
    const today = new Date();
    // Weekly with per-habit pinned days: each habit's own day overrides the
    // section day (the every-N-weeks interval/anchor stay section-level). Show
    // the SOONEST upcoming habit, and "Due now" once any pinned day has arrived
    // this week (mirrors the uncompleted badge). Falls through to the shared
    // logic below when no habit in this section is pinned.
    if (canon === 'Weekly' && activeList.some(h => habitWeekDays(h))) {
      // Same per-habit schedule the rows show and the list sorts by — one
      // helper, so the header can't claim a date no row agrees with. The header
      // keeps the WIDER due rule (any unlogged habit whose day has arrived,
      // pinned or not) because it speaks for the section as a whole.
      let soonest = null, anyDueNow = false;
      for (const h of activeList) {
        const loggedThisWeek = (habitLog[habitPeriodKey(h)] || {})[h.id] !== undefined;
        if (!loggedThisWeek && habitDueNow(h, today)) anyDueNow = true;
        const { date } = weeklyHabitSchedule(h, rec, habitLog);
        if (!soonest || date < soonest) soonest = date;
      }
      if (anyDueNow) return { dueNow: true, date: today, isRecurring: true };
      if (soonest) return { dueNow: false, date: soonest, isRecurring: true };
      const d = sundayOf(today); d.setDate(d.getDate() + 7);
      return { dueNow: false, date: d, isRecurring: false };
    }
    if (rec) {
      const { date, dueNow } = nextRecurrenceDate(canon, rec, activeList, habitLog, uncompleted === 0);
      return { dueNow, date, isRecurring: true };
    }
    if (uncompleted > 0) return { dueNow: true, date: today, isRecurring: false };
    let d;
    if (canon === 'Weekly') { d = sundayOf(today); d.setDate(d.getDate() + 7); }
    else if (canon === 'Monthly') { d = new Date(today.getFullYear(), today.getMonth() + 1, 1); }
    else if (canon === 'Annually') { d = new Date(today.getFullYear() + 1, 0, 1); }
    else {
      d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
      for (let i = 1; i <= 7; i++) {
        const cand = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
        if (activeList.some(h => tracksDate(h, cand))) { d = cand; break; }
      }
    }
    return { dueNow: false, date: d, isRecurring: false };
  })();
  const nextLogLabel = nextLog.dueNow
    ? (nextLog.isRecurring ? 'Due now' : `Due ${periodHint(cadenceName).toLowerCase()}`)
    : `Next log: ${nextLog.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}`;
  const nextLinkBtn = { border: 'none', background: 'none', padding: 0, cursor: 'pointer', color: ACCENT, fontSize: '0.72rem', fontWeight: 700 };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 0.5rem', position: 'sticky', top: 0, background: 'var(--color-background, #fff)', paddingBottom: 2, zIndex: 1 }}>
        <h3 style={{ fontSize: '0.95rem', fontWeight: 700, color: ACCENT, margin: 0 }}>{cadenceName}</h3>
        {uncompleted > 0 && (
          <span
            title={`${uncompleted} habit${uncompleted > 1 ? 's' : ''} still unlogged (${periodHint(cadenceName).toLowerCase()})`}
            style={{ minWidth: 18, height: 18, borderRadius: 9, padding: '0 5px', background: '#dc2626', color: '#fff', fontSize: '0.72rem', fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          >
            {uncompleted}
          </span>
        )}
      </div>
      {shownList.length > 0 && (
        <div style={{ margin: '-0.25rem 0 0.7rem 0.1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.75rem', fontWeight: 600, color: nextLog.dueNow ? '#dc2626' : 'var(--color-text-muted, #64748b)' }}>
              {nextLogLabel}
            </span>
            {rec && <span style={{ fontSize: '0.72rem', color: '#94a3b8' }}>· {recurrenceSummary(canon, rec)}</span>}
            {canEditNext && !editingNext && (
              <button style={nextLinkBtn} onClick={() => { if (!rec) onSetNextLog(canon, defaultRec(canon)); setEditingNext(true); }}>
                {rec ? 'Edit schedule' : 'Set schedule'}
              </button>
            )}
            {canEditNext && rec && !editingNext && (
              <button style={{ ...nextLinkBtn, color: '#94a3b8' }} onClick={() => onSetNextLog(canon, '')}>Reset to auto</button>
            )}
          </div>
          {canEditNext && editingNext && rec && (
            <NextLogRecurrenceEditor
              canon={canon}
              rec={rec}
              onChange={patch => onSetNextLog(canon, { ...rec, ...patch })}
              onDone={() => setEditingNext(false)}
            />
          )}
        </div>
      )}
      {(
        <>
          {/* Bulk-edit toolbar: toggle select mode, then apply one mark to the
              whole selection (cells / columns / rows / groups). Every cadence
              (Daily / Weekly / Monthly / Annually) renders this same table. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 0.5rem', flexWrap: 'wrap' }}>
            <button
              onClick={() => { setBulkMode(m => !m); clearSel(); }}
              style={{ cursor: 'pointer', fontSize: '0.74rem', fontWeight: 700, padding: '0.3rem 0.7rem', borderRadius: 7, border: `1px solid ${bulkMode ? ACCENT : borderCol}`, background: bulkMode ? ACCENT + '14' : 'var(--color-surface, #fff)', color: bulkMode ? ACCENT : 'var(--color-text-muted, #64748b)' }}
            >
              {bulkMode ? '✓ Bulk editing' : '☰ Bulk edit'}
            </button>
            {bulkMode && (
              <>
                <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted, #64748b)' }}>{selected.size} selected</span>
                {MARK_ORDER.map(m => (
                  <button
                    key={m}
                    disabled={selected.size === 0}
                    onClick={() => applyBulk(m)}
                    title={`Set selection to “${MARK_META[m].label}”`}
                    style={{ cursor: selected.size ? 'pointer' : 'not-allowed', opacity: selected.size ? 1 : 0.4, fontSize: '0.74rem', fontWeight: 700, padding: '0.3rem 0.6rem', borderRadius: 7, border: `1px solid ${MARK_META[m].color}`, background: MARK_META[m].color + '14', color: MARK_META[m].color }}
                  >
                    {MARK_META[m].icon} {MARK_META[m].short}
                  </button>
                ))}
                <button
                  disabled={selected.size === 0}
                  onClick={() => applyBulk(null)}
                  title="Erase marks in selection"
                  style={{ cursor: selected.size ? 'pointer' : 'not-allowed', opacity: selected.size ? 1 : 0.4, fontSize: '0.74rem', fontWeight: 700, padding: '0.3rem 0.6rem', borderRadius: 7, border: `1px solid ${borderCol}`, background: 'var(--color-surface, #fff)', color: '#94a3b8' }}
                >⌫ Erase</button>
                {selected.size > 0 && <button onClick={clearSel} style={{ ...nextLinkBtn, color: '#94a3b8' }}>Clear</button>}
              </>
            )}
          </div>
          {bulkMode && (
            <p style={{ fontSize: '0.7rem', color: '#94a3b8', margin: '-0.25rem 0 0.5rem' }}>
              Tap cells to select. Click a week header for the whole column, a habit name for its row, or a routine heading for the group — then pick a mark above.
            </p>
          )}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed', width: '100%', minWidth: totalTableWidth, fontSize: '0.8rem' }}>
              <colgroup>
                {/* The Habit and % columns are fixed; the period columns carry
                    no width, so they share whatever is left equally. That
                    keeps the Habit column the same width in every section
                    (a stretched fixed-layout table would otherwise scale it
                    with the others). Their saved widths still set the
                    table's minimum, i.e. when it starts to scroll. */}
                {colWidths.map((w, i) => (
                  <col key={i} style={i === 0 ? { width: nameColW } : i === colWidths.length - 1 ? { width: w } : undefined} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th style={{ ...thBase, position: 'relative', textAlign: 'left' }}>
                    <span style={{ fontSize: '0.66rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted, #64748b)' }}>Habit</span>
                    {colResizeHandle(0)}
                  </th>
                  {weekCols.map((w, wi) => (
                    <th
                      key={w.key}
                      onClick={bulkMode ? () => toggleColumn(w.key) : undefined}
                      title={`${w.fullLabel}${w.isCurrent ? ` · this ${periodNoun(canon)}` : w.isNext ? ` · next ${periodNoun(canon)} (upcoming)` : ''}${bulkMode ? ' · click to select column' : ''}`}
                      style={{ ...thBase, position: 'relative', textAlign: 'center', cursor: bulkMode ? 'pointer' : 'default', background: w.isCurrent ? ACCENT + '10' : thBase.background, borderLeft: `1px ${w.isNext ? 'dashed' : 'solid'} ${borderCol}` }}
                    >
                      <div style={{ fontSize: '0.66rem', fontWeight: 800, color: w.isCurrent ? ACCENT : (w.isNext ? '#94a3b8' : 'var(--color-text-muted, #64748b)') }}>{w.primary}</div>
                      <div style={{ fontSize: '0.62rem', fontWeight: 600, color: w.isCurrent ? ACCENT : '#a0aab8', whiteSpace: 'nowrap' }}>{w.shortLabel}</div>
                      {colResizeHandle(1 + wi)}
                    </th>
                  ))}
                  <th style={{ ...thBase, position: 'relative', textAlign: 'center', borderLeft: `1px solid ${borderCol}`, fontSize: '0.66rem', fontWeight: 700, color: 'var(--color-text-muted, #64748b)' }} title={`Completion over ${habitWindowLabel(canon)}`}>
                    %{colResizeHandle(1 + weekCols.length)}
                  </th>
                </tr>
              </thead>
              {subGroups.map(([routineKey, items]) => (
                <tbody key={routineKey || '__none__'}>
                  {/* Routine heading: drag its handle onto another routine to
                      reorder the groups; drop a habit on it to move the habit
                      into this routine. */}
                  <tr
                    onDragOver={(e) => { if (drag) e.preventDefault(); }}
                    onDrop={(e) => { e.preventDefault(); handleDrop(null, routineKey, items); }}
                    style={{ opacity: drag?.routine === routineKey ? 0.5 : 1 }}
                  >
                    <td
                      colSpan={2 + weekCols.length}
                      onClick={bulkMode ? () => toggleGroup(items) : undefined}
                      style={{ padding: '0.4rem 6px 0.15rem', fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: routineKey ? ACCENT : '#94a3b8', cursor: bulkMode ? 'pointer' : 'default' }}
                    >
                      {!bulkMode && subGroups.length > 1 && (
                        <span
                          draggable
                          data-routine-handle={routineKey || 'No routine'}
                          onDragStart={(e) => { setDrag({ routine: routineKey }); e.dataTransfer.effectAllowed = 'move'; }}
                          onDragEnd={() => setDrag(null)}
                          title="Drag to reorder routines"
                          style={{ cursor: 'grab', color: '#cbd5e1', fontSize: '0.9rem', userSelect: 'none', lineHeight: 1, marginRight: 6 }}
                        >⠿</span>
                      )}
                      {routineKey || 'No routine'}{bulkMode && <span style={{ color: '#cbd5e1', fontWeight: 600, textTransform: 'none', letterSpacing: 0 }}> · select group</span>}
                    </td>
                  </tr>
                  {items.map(h => weeklyRow(h, autoTrackedIds.has(h.id), routineKey, items))}
                </tbody>
              ))}
              {showAutoStatus && statusAutoList.length > 0 && (
                <tbody>
                  <tr>
                    <td colSpan={2 + weekCols.length} style={{ padding: '0.55rem 6px 0.15rem', fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#94a3b8' }}>Automatically (status)</td>
                  </tr>
                  {statusAutoList.map(h => weeklyRow(h, true, (h.routine || '').trim(), statusAutoList))}
                </tbody>
              )}
            </table>
          </div>
        </>
      )}
      {/* Looked up by id rather than held as an object so the panel re-reads a
          habit that changed under it (a mark set behind the overlay, a sync). */}
      {(() => {
        const h = autoProgressId ? list.find(x => x.id === autoProgressId) : null;
        if (!h) return null;
        return (
          <AutoProgressModal
            habit={h}
            habitLog={habitLog}
            autoTracked={autoTrackedIds.has(h.id)}
            onMakeAutomatic={onMakeAutomatic}
            onClose={() => setAutoProgressId(null)}
          />
        );
      })()}
    </div>
  );
}

// On Hold tab: paused habits, kept off the Routines/Daily lists. "Resume"
// returns a habit to Not Started; the status dropdown can set any other status.
// ---------------------------------------------------------------------------
// Charts — a port of the mobile Habits "Charts" tab (PrepDay
// src/components/HabitsScreen.tsx ChartsView). One habit at a time as a stacked
// bar over time: green = did it (incl. Above & Beyond), red = no, grey = skip,
// hatched = tracked periods with no entry. A dashed line traces the per-bucket
// "done" count. Range presets zoom 7 days → 10 years and − / + step the bar
// count one at a time; a bar/pie toggle switches between the time series and
// the whole-range breakdown.
//
// ⚠️ Keep in sync with the mobile ChartsView — same buckets, same colours, same
// clamps — so both apps tell the same story about the same habit.
// ---------------------------------------------------------------------------
const CHART_RANGES = [
  { id: '10y', label: '10y', unit: 'year', count: 10 },
  { id: '5y', label: '5y', unit: 'year', count: 5 },
  { id: '35m', label: '35m', unit: 'month', count: 35 },
  { id: '13m', label: '13m', unit: 'month', count: 13 },
  { id: '13w', label: '13w', unit: 'week', count: 13 },
  { id: '6w', label: '6w', unit: 'week', count: 6 },
  { id: '30d', label: '30d', unit: 'day', count: 30 },
];
const RANGE_LIMITS = {
  day: { min: 7, max: 90 },
  week: { min: 2, max: 52 },
  month: { min: 2, max: 60 },
  year: { min: 2, max: 25 },
};
const UNIT_NOUN = { day: 'day', week: 'week', month: 'month', year: 'year' };
// Pill suffix, so the selected preset can re-label itself to the live count
// once − / + moves it off the preset (13m → 11m).
const UNIT_SUFFIX = { day: 'd', week: 'w', month: 'm', year: 'y' };
const SUBUNIT_NOUN = { day: 'DAYS', week: 'WEEKS', month: 'MONTHS', year: 'YEARS' };
const CHART_MUTED = '#64748b';
const CHART_BORDER = '#e2e8f0';
const CHART_SURFACE_ALT = '#f1f5f9';

// The habit's own logging period — one sub-unit is one chance to log.
function subUnitFor(cadence) {
  switch (cadenceCanon(cadence)) {
    case 'Weekly': return 'week';
    case 'Monthly': return 'month';
    case 'Annually': return 'year';
    default: return 'day';
  }
}
function unitStart(d, u) {
  if (u === 'week') return new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
  if (u === 'month') return new Date(d.getFullYear(), d.getMonth(), 1);
  if (u === 'year') return new Date(d.getFullYear(), 0, 1);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function stepSubUnit(d, u) {
  const x = new Date(d);
  if (u === 'day') x.setDate(x.getDate() + 1);
  else if (u === 'week') x.setDate(x.getDate() + 7);
  else if (u === 'month') x.setMonth(x.getMonth() + 1);
  else x.setFullYear(x.getFullYear() + 1);
  return x;
}
function prevBucket(d, u) {
  if (u === 'day') return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
  if (u === 'week') return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7);
  if (u === 'month') return new Date(d.getFullYear(), d.getMonth() - 1, 1);
  return new Date(d.getFullYear() - 1, 0, 1);
}
function bucketAxisLabel(d, u) {
  if (u === 'day' || u === 'week') return String(d.getDate());
  if (u === 'month') return 'JFMAMJJASOND'[d.getMonth()];
  return `'${String(d.getFullYear()).slice(2)}`;
}
// SVG pie-slice path from angle a0→a1 (radians, 0 = 3 o'clock).
function arcPath(cx, cy, r, a0, a1) {
  const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} Z`;
}

// Presets wide enough to be worth opening on, narrowest first. 13m is the floor
// because it's the long-standing default; anything narrower is a deliberate
// zoom, not something to land on.
const FIT_STEPS = [
  { id: '13m', unit: 'month', count: 13 },
  { id: '35m', unit: 'month', count: 35 },
  { id: '5y', unit: 'year', count: 5 },
  { id: '10y', unit: 'year', count: 10 },
];

/**
 * The range to OPEN a habit on: the narrowest one covering its whole logged
 * span, widened past 10y by stretching the year count if the history runs
 * deeper than that.
 *
 * Without this the two defaults fought each other. The habit is chosen by
 * LIFETIME logging volume, but the window was always the last 13 months — so a
 * habit logged 3,386 times between 2014 and 2023 opened on a window holding
 * about 25 of them, and years of history read as "no data".
 *
 * Returns null when the habit has never been logged, so the caller can leave the
 * default alone and try again once the log arrives.
 *
 * ⚠️ Mirrored in the mobile ChartsView — keep the two in step.
 */
function fitRangeToHabit(habitLog, habitId) {
  let firstTs = Infinity;
  for (const k in habitLog) {
    if (!habitLog[k] || habitLog[k][habitId] === undefined) continue;
    const ts = periodStart(k);
    if (ts < firstTs) firstTs = ts;
  }
  if (!isFinite(firstTs)) return null;
  const now = new Date();
  for (const step of FIT_STEPS) {
    let start = unitStart(now, step.unit);
    for (let i = 1; i < step.count; i++) start = prevBucket(start, step.unit);
    if (start.getTime() <= firstTs) return { ...step };
  }
  // Older than the widest preset — stretch the year count to reach it, clamped
  // to what the − / + buttons allow.
  const { min, max } = RANGE_LIMITS.year;
  const span = now.getFullYear() - new Date(firstTs).getUTCFullYear() + 1;
  return { id: '10y', unit: 'year', count: Math.min(max, Math.max(min, span)) };
}

function ChartsView({ habits, habitLog }) {
  const [range, setRange] = useState({ unit: 'month', count: 13 });
  // Which pill is selected. It stays selected while − / + step the count and
  // re-labels itself to the live range, so the row always shows where you are.
  const [activeId, setActiveId] = useState('13m');
  const [mode, setMode] = useState('bar');
  const [selId, setSelId] = useState(null);

  // Only Daily/Weekly habits are chartable, and the parked / auto-tracked
  // statuses are left out — they aren't logged by hand.
  const pickable = useMemo(
    () => habits
      .filter(h => ['Daily', 'Weekly'].includes(cadenceCanon(h.cadence)))
      .filter(h => !['Automatically', 'Abandoned', 'On Hold', 'Not Started', 'Havent Started'].includes((h.status || '').trim()))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    [habits],
  );
  const logCount = useCallback((id) => {
    let n = 0;
    for (const k in habitLog) if (habitLog[k][id] !== undefined) n++;
    return n;
  }, [habitLog]);
  // Default to (and recover to) the most-logged habit so the chart isn't blank.
  useEffect(() => {
    if (selId && pickable.some(h => h.id === selId)) return;
    let best = null, bestN = -1;
    for (const h of pickable) { const n = logCount(h.id); if (n > bestN) { bestN = n; best = h.id; } }
    setSelId(best);
  }, [pickable, selId, logCount]);

  // Open each habit on a range that actually contains its history. Fits ONCE
  // per habit — recorded in the ref — so changing the range by hand sticks
  // until you switch habits. The ref is only set when a fit was possible, so a
  // habit selected before the log has loaded gets fitted when it arrives.
  const fittedFor = useRef(null);
  useEffect(() => {
    if (!selId || fittedFor.current === selId) return;
    const fit = fitRangeToHabit(habitLog, selId);
    if (!fit) return;
    fittedFor.current = selId;
    setRange({ unit: fit.unit, count: fit.count });
    setActiveId(fit.id);
  }, [selId, habitLog]);

  const habit = useMemo(() => pickable.find(h => h.id === selId) || null, [pickable, selId]);

  const { buckets, maxTotal, subUnit, agg, rangeStart } = useMemo(() => {
    const base = { buckets: [], maxTotal: 1, subUnit: 'day', agg: { done: 0, missed: 0, skipped: 0, unlogged: 0 }, rangeStart: new Date() };
    if (!habit) return base;
    const sub = subUnitFor(habit.cadence);
    const now = new Date();
    const starts = [];
    let bs = unitStart(now, range.unit);
    for (let i = 0; i < range.count; i++) { starts.unshift(new Date(bs)); bs = prevBucket(bs, range.unit); }
    const buckets = starts.map(st => ({ start: st, label: bucketAxisLabel(st, range.unit), done: 0, missed: 0, skipped: 0, unlogged: 0, total: 0 }));
    // Day bars get one label per calendar day, which turns to mush past a
    // fortnight — keep every 5th, counting back from today.
    if (range.unit === 'day' && buckets.length > 14) {
      const last = buckets.length - 1;
      buckets.forEach((b, i) => { if ((last - i) % 5 !== 0) b.label = ''; });
    }
    const startTimes = starts.map(s => s.getTime());
    const idxFor = (t) => { let j = -1; for (let k = 0; k < startTimes.length; k++) { if (startTimes[k] <= t) j = k; else break; } return j; };
    // Floor at the habit's first logged period so periods before it existed
    // aren't drawn as all-hatched "no entry".
    let firstTs = Infinity;
    for (const k in habitLog) { if (habitLog[k][habit.id] !== undefined) { const ts = periodStart(k); if (ts < firstTs) firstTs = ts; } }
    // periodStart() is a UTC instant; rebuild it as a LOCAL calendar date so the
    // floor doesn't slip a day earlier in negative-UTC zones.
    let floor = now;
    if (isFinite(firstTs)) { const f = new Date(firstTs); floor = new Date(f.getUTCFullYear(), f.getUTCMonth(), f.getUTCDate()); }
    let cur = unitStart(new Date(Math.max(starts[0].getTime(), floor.getTime())), sub);
    const agg = { done: 0, missed: 0, skipped: 0, unlogged: 0 };
    let guard = 0;
    // Guard sized for the widest range (25 years of daily sub-units).
    while (cur.getTime() <= now.getTime() && guard++ < 20000) {
      // Daily habits skip weekdays they don't track (e.g. weekends off).
      if (!(sub === 'day' && !tracksDate(habit, cur))) {
        const idx = idxFor(cur.getTime());
        if (idx >= 0) {
          const mk = (habitLog[periodKey(habit.cadence, cur)] || {})[habit.id];
          const b = buckets[idx];
          if (mk === 'done' || mk === 'exceeded') { b.done++; agg.done++; }
          else if (mk === 'missed') { b.missed++; agg.missed++; }
          else if (mk === 'skipped') { b.skipped++; agg.skipped++; }
          else { b.unlogged++; agg.unlogged++; }
          b.total++;
        }
      }
      cur = stepSubUnit(cur, sub);
    }
    const maxTotal = Math.max(1, ...buckets.map(b => b.total));
    return { buckets, maxTotal, subUnit: sub, agg, rangeStart: starts[0] };
  }, [habit, habitLog, range]);

  // One click = one more / one fewer bucket, i.e. one more/fewer bar.
  const step = (dir) => setRange(r => {
    const { min, max } = RANGE_LIMITS[r.unit];
    return { ...r, count: Math.min(max, Math.max(min, r.count + dir)) };
  });
  const barCount = buckets.length || range.count;
  const unitNoun = UNIT_NOUN[range.unit];
  const atMin = range.count <= RANGE_LIMITS[range.unit].min;
  const atMax = range.count >= RANGE_LIMITS[range.unit].max;

  // Geometry — fixed viewBox scaled to the container, so it stays crisp and
  // responsive instead of tracking window width the way the phone does.
  const chartW = 900;
  const chartH = 230;
  const axisH = 18;
  const barSlot = buckets.length ? chartW / buckets.length : chartW;
  const barW = Math.max(6, barSlot * 0.7);
  const yScale = chartH / maxTotal;
  const trendPts = buckets.map((b, i) => `${(i * barSlot + barSlot / 2).toFixed(1)},${(chartH - b.done * yScale).toFixed(1)}`).join(' ');

  const dateSub = habit
    ? `${rangeStart.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} — ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} (today)`
    : '';

  // Pie (whole-range breakdown)
  const pieSlices = [
    { k: 'done', v: agg.done, color: MARK_META.done.color, label: 'Did it' },
    { k: 'missed', v: agg.missed, color: MARK_META.missed.color, label: 'No' },
    { k: 'skipped', v: agg.skipped, color: MARK_META.skipped.color, label: 'Skip' },
    { k: 'unlogged', v: agg.unlogged, color: CHART_BORDER, label: 'No entry' },
  ].filter(d => d.v > 0);
  const pieTotal = pieSlices.reduce((s, d) => s + d.v, 0) || 1;
  const pieR = 100;
  const pieCx = chartW / 2;
  const pieCy = pieR + 12;
  let pieA = -Math.PI / 2;
  const pieArcs = pieSlices.map(d => {
    const a1 = pieA + (d.v / pieTotal) * 2 * Math.PI;
    const path = arcPath(pieCx, pieCy, pieR, pieA, a1);
    pieA = a1;
    return { ...d, path, pct: Math.round((d.v / pieTotal) * 100) };
  });

  const segBtn = (on) => ({
    padding: '0.35rem 1.6rem', borderRadius: 999, border: 'none', cursor: 'pointer',
    fontSize: '0.8rem', fontWeight: 700,
    background: on ? ACCENT : 'transparent', color: on ? '#fff' : CHART_MUTED,
  });
  const legendDot = (color, hollow) => ({
    width: 11, height: 11, borderRadius: 3, background: color,
    border: hollow ? `1px solid ${CHART_BORDER}` : 'none', flexShrink: 0,
  });

  return (
    <div>
      {/* bar / pie toggle */}
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
        <div style={{ display: 'flex', background: CHART_SURFACE_ALT, borderRadius: 999, padding: 3 }}>
          <button onClick={() => setMode('bar')} style={segBtn(mode === 'bar')}>Bars</button>
          <button onClick={() => setMode('pie')} style={segBtn(mode === 'pie')}>Pie</button>
        </div>
      </div>

      {!habit ? (
        <p style={{ color: 'var(--color-text-muted)', textAlign: 'center' }}>No daily or weekly habits to chart yet.</p>
      ) : (
        <>
          <div style={{ fontSize: '1.15rem', fontWeight: 800, textAlign: 'center' }}>{habit.name || 'Untitled'}</div>
          <div style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', textAlign: 'center', marginBottom: 12 }}>{dateSub}</div>

          {mode === 'bar' ? (
            <svg viewBox={`0 0 ${chartW} ${chartH + axisH}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
              <defs>
                <pattern id="habitHatch" patternUnits="userSpaceOnUse" width={6} height={6} patternTransform="rotate(45)">
                  <rect width={6} height={6} fill={CHART_SURFACE_ALT} />
                  <line x1={0} y1={0} x2={0} y2={6} stroke={CHART_BORDER} strokeWidth={2} />
                </pattern>
              </defs>
              {/* y-axis top note, e.g. "31 DAYS". Meaningless on day bars — each
                  holds exactly one sub-unit, so it would just read "1 DAYS". */}
              {range.unit !== 'day' && (
                <text x={chartW} y={11} fontSize={10} fill={CHART_MUTED} textAnchor="end" fontWeight="700">
                  {`${maxTotal} ${SUBUNIT_NOUN[subUnit]}`}
                </text>
              )}
              {buckets.map((b, i) => {
                const x = i * barSlot + (barSlot - barW) / 2;
                const cx = i * barSlot + barSlot / 2;
                let y = chartH;
                // On day bars every segment count is 1, so the numbers add
                // nothing but clutter — the colour already says it.
                const showN = range.unit !== 'day';
                const segs = [
                  { h: b.done * yScale, fill: MARK_META.done.color, n: b.done },
                  { h: b.missed * yScale, fill: MARK_META.missed.color, n: b.missed },
                  { h: b.skipped * yScale, fill: MARK_META.skipped.color, n: b.skipped },
                  { h: b.unlogged * yScale, fill: 'url(#habitHatch)', n: b.unlogged, muted: true },
                ];
                return (
                  <g key={i}>
                    {segs.map((sg, si) => {
                      if (sg.h <= 0) return null;
                      const top = y - sg.h;
                      y = top;
                      return (
                        <g key={si}>
                          <rect x={x} y={top} width={barW} height={sg.h} fill={sg.fill} rx={2} />
                          {showN && sg.h >= 15 && sg.n > 0 && (
                            <text x={cx} y={top + sg.h / 2 + 4} fontSize={11} fontWeight="700" fill={sg.muted ? CHART_MUTED : '#fff'} textAnchor="middle">{sg.n}</text>
                          )}
                        </g>
                      );
                    })}
                    <text x={cx} y={chartH + axisH - 4} fontSize={10} fill={CHART_MUTED} textAnchor="middle">{b.label}</text>
                  </g>
                );
              })}
              {buckets.length > 1 && (
                <polyline points={trendPts} fill="none" stroke="#4d7c0f" strokeWidth={2} strokeDasharray="2,4" strokeLinecap="round" />
              )}
            </svg>
          ) : (
            <svg viewBox={`0 0 ${chartW} ${pieR * 2 + 24}`} style={{ width: '100%', height: 'auto', display: 'block', maxHeight: 240 }}>
              {pieArcs.length === 1
                ? <circle cx={pieCx} cy={pieCy} r={pieR} fill={pieArcs[0].color} />
                : pieArcs.map((a, i) => <path key={i} d={a.path} fill={a.color} />)}
            </svg>
          )}

          {mode === 'pie' && (
            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6, width: 220, marginLeft: 'auto', marginRight: 'auto' }}>
              {pieArcs.length === 0 ? (
                <p style={{ color: 'var(--color-text-muted)', fontStyle: 'italic' }}>No entries in this range yet.</p>
              ) : pieArcs.map(a => (
                <div key={a.k} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={legendDot(a.color, a.k === 'unlogged')} />
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>{a.label}</span>
                  <span style={{ fontSize: '0.78rem', fontWeight: 700, marginLeft: 'auto' }}>{a.v} · {a.pct}%</span>
                </div>
              ))}
            </div>
          )}

          {/* Presets: 10y 5y 35m 13m 13w 6w 30d — each sets both unit and count. */}
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
            <div style={{ display: 'flex', background: CHART_SURFACE_ALT, borderRadius: 999, padding: 3 }}>
              {CHART_RANGES.map(r => {
                const on = r.id === activeId;
                return (
                  <button
                    key={r.id}
                    onClick={() => { setRange({ unit: r.unit, count: r.count }); setActiveId(r.id); }}
                    style={{
                      padding: '0.3rem 0.7rem', borderRadius: 999, cursor: 'pointer',
                      fontSize: '0.75rem', fontWeight: 700,
                      background: on ? 'var(--color-surface, #fff)' : 'transparent',
                      border: on ? `1px solid ${CHART_BORDER}` : '1px solid transparent',
                      color: on ? 'var(--color-text)' : CHART_MUTED,
                    }}
                  >
                    {on ? `${range.count}${UNIT_SUFFIX[range.unit]}` : r.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* − N bars + : the live bar count sits between the two buttons, so a
              click visibly adds or removes one bar from the chart above. */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14, marginTop: 10 }}>
            <button
              onClick={() => step(-1)}
              disabled={atMin}
              title={atMin ? `Minimum ${RANGE_LIMITS[range.unit].min} bars` : 'One fewer bar'}
              style={{
                width: 30, height: 30, borderRadius: 15, border: 'none', background: CHART_SURFACE_ALT,
                color: CHART_MUTED, fontSize: '1.1rem', lineHeight: 1, fontWeight: 700,
                cursor: atMin ? 'not-allowed' : 'pointer', opacity: atMin ? 0.45 : 1,
              }}
            >
              −
            </button>
            <span style={{ fontSize: '0.85rem', fontWeight: 800, minWidth: 62, textAlign: 'center' }}>
              {barCount} bar{barCount === 1 ? '' : 's'}
            </span>
            <button
              onClick={() => step(1)}
              disabled={atMax}
              title={atMax ? `Maximum ${RANGE_LIMITS[range.unit].max} bars` : 'One more bar'}
              style={{
                width: 30, height: 30, borderRadius: 15, border: 'none', background: CHART_SURFACE_ALT,
                color: CHART_MUTED, fontSize: '1.1rem', lineHeight: 1, fontWeight: 700,
                cursor: atMax ? 'not-allowed' : 'pointer', opacity: atMax ? 0.45 : 1,
              }}
            >
              +
            </button>
          </div>
          <div style={{ fontSize: '0.72rem', fontWeight: 700, color: CHART_MUTED, textAlign: 'center', marginTop: 6 }}>
            One bar per {unitNoun}
          </div>

          {/* Legend for the bar bands */}
          {mode === 'bar' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 14, marginTop: 12 }}>
              {[['Did it', MARK_META.done.color], ['No', MARK_META.missed.color], ['Skip', MARK_META.skipped.color]].map(([lbl, col]) => (
                <div key={lbl} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={legendDot(col)} />
                  <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>{lbl}</span>
                </div>
              ))}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={legendDot(CHART_SURFACE_ALT, true)} />
                <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>No entry</span>
              </div>
            </div>
          )}
        </>
      )}

      {/* Habit picker — same list as the phone, capped so a long habit list
          doesn't push the chart off screen. */}
      <div style={{ marginTop: 18, borderTop: `1px solid ${CHART_BORDER}`, maxHeight: 320, overflowY: 'auto' }}>
        {pickable.map(h => {
          const on = selId === h.id;
          return (
            <button
              key={h.id}
              onClick={() => setSelId(h.id)}
              style={{
                display: 'flex', alignItems: 'center', width: '100%', textAlign: 'left',
                padding: '0.7rem 0.5rem', border: 'none', borderBottom: `1px solid ${CHART_BORDER}`,
                background: on ? `${ACCENT}14` : 'transparent', cursor: 'pointer',
                fontSize: '0.9rem', fontWeight: on ? 800 : 600,
                color: on ? ACCENT : 'var(--color-text)',
              }}
            >
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.name || 'Untitled'}</span>
              {on && <span>✓</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// One monthly check-in, driven by a REVIEW_KINDS entry: the habits in that
// bucket (automatic / on hold / not started) grouped by routine, each with a
// confirm box, a ⚑ revisit flag and the one-tap way out of the bucket.
// Confirmation is stored per-habit as kind.confirmField = 'YYYY-MM'; when it no
// longer matches the current month the box shows unchecked (needs a re-check),
// so every box naturally resets at the start of each month.
// 'YYYY-MM-DD' → "Oct 18" (or "Oct 18, 2025" in another year).
function shortDateOfKey(key) {
  const d = dateOfDayKey(key);
  if (!d) return '';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** "Marked Oct 18" / "Refreshed Oct 18" on an Auto Review row. */
function AutoSinceChip({ habit, outKey }) {
  const since = (habit.autoSince || '').trim();
  const refreshed = habit.autoSinceHow === 'refreshed';
  const label = !since ? 'Date not recorded' : `${refreshed ? 'Refreshed' : 'Marked'} ${shortDateOfKey(since)}`;
  const title = !since
    ? 'Went automatic before dates were tracked — first in line for a refresh'
    : refreshed
      ? `Came back from a ${REFRESH_DAYS}-day refresh on the Current tab on ${shortDateOfKey(since)}`
      : `Marked automatic on ${shortDateOfKey(since)}`;
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      {outKey && <span title={`Expected to go back to the Current tab for ${REFRESH_DAYS} days around then, if nothing changes`} style={{ ...cadenceTag, color: STATUS_COLOR[REFRESHING_STATUS], background: STATUS_COLOR[REFRESHING_STATUS] + '14' }}>Out ~{shortDateOfKey(outKey)}</span>}
      <span title={title} style={{ fontSize: '0.72rem', color: since ? 'var(--color-text-muted, #64748b)' : '#94a3b8', whiteSpace: 'nowrap' }}>{label}</span>
    </span>
  );
}

function MonthlyStatusReview({ kind, habits, onUpdate, onReorderStart, onMakeNext, onSetWave2, onPlaceRefresh, onRefreshNow, onOpen }) {
  const currentMonth = periodKey('Monthly'); // 'YYYY-MM' in local time
  const monthLabel = new Date().toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  // 'YYYY-MM' → "Jul" (or "Jul 2025" once it's a different year), for showing
  // WHEN something was flagged — a flag raised last month is the whole point.
  function monthLabelFromKey(key) {
    const m = /^(\d{4})-(\d{2})$/.exec((key || '').trim());
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, 1);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, { month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  }

  // Not Started is one numbered "up next" queue instead of routine groups —
  // #1 is the habit to pick up next (see habitStartQueue.js).
  const isQueue = kind.id === 'notstarted';
  // Drag-to-reorder: the row being dragged, and the row it's hovering over
  // (drawn with a line above it, where it will land).
  const [dragId, setDragId] = useState(null);
  const [overId, setOverId] = useState(null);
  const queue = useMemo(() => (isQueue ? startQueue(habits, compareByRoutine) : []), [habits, isQueue]);
  const unsetCount = queue.filter(h => { const m = missingSetup(h); return m.cadence || m.routine; }).length;
  // Section labels only once there's a Wave 2 — otherwise the plain numbered list.
  const hasWave2 = queue.slice(1).some(isWave2);

  // Auto Review is laid out like Not Started: the refresh rotation in the order
  // it'll send habits back to Current — #1 next, then Wave 2 (set with
  // "+ Wave 2"), then Later — and last, the automatic habits the rotation
  // never picks (bad habits). No day key for the queue: one that
  // landed today is only skipped for today, and its fresh date already puts it
  // at the back of the line.
  const isAuto = kind.id === 'autoreview';
  const todayKey = dayKey(new Date());
  const rotation = useMemo(() => (isAuto ? refreshQueue(habits, null) : []), [habits, isAuto]);
  const outKeys = useMemo(() => (isAuto ? projectedRefreshStarts(habits, rotation, todayKey) : []), [habits, isAuto, rotation, todayKey]);
  const hasRefreshWave2 = rotation.slice(1).some(isRefreshWave2);
  // "↑ Make next": it goes to #1 and the old #1 to the top of Wave 2.
  function makeRefreshNext(id) {
    const ids = moveToNext(rotation, id);
    if (!ids) return;
    const wave = rotation.filter(h => h.id !== id && isRefreshWave2(h)).map(h => h.id);
    onPlaceRefresh?.(ids, [rotation[0].id, ...wave]);
  }
  // "+ Wave 2" / "− Wave 2".
  function toggleRefreshWave2(h) {
    const ids = refreshWave2Seam(rotation, h.id);
    if (!ids) return;
    const wave = rotation.filter(x => x.id !== h.id && isRefreshWave2(x)).map(x => x.id);
    onPlaceRefresh?.(ids, isRefreshWave2(h) ? wave : [...wave, h.id]);
  }

  // This kind's habits grouped by routine, routines in the canonical order.
  const groups = useMemo(() => {
    if (isQueue) return queue.length ? [['Up next', queue]] : [];
    if (isAuto) {
      const inRotation = new Set(rotation.map(h => h.id));
      const rest = habits.filter(h => kind.matches(h) && !inRotation.has(h.id)).sort(compareByRoutine);
      // "No refresh needed" ones go last, under their own label.
      const list = [...rotation, ...rest.filter(h => !h.noRefresh), ...rest.filter(h => h.noRefresh)];
      return list.length ? [['Up next', list]] : [];
    }
    const inBucket = habits.filter(h => kind.matches(h));
    const map = new Map();
    for (const h of inBucket) {
      const key = (h.routine || '').trim() || 'Unsorted';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(h);
    }
    for (const list of map.values()) list.sort(compareByRoutine);
    return [...map.entries()].sort((a, b) => {
      const ra = routineRank(a[0]), rb = routineRank(b[0]);
      return ra.typeOrder - rb.typeOrder || ra.dailyIdx - rb.dailyIdx || ra.num - rb.num || a[0].localeCompare(b[0]);
    });
  }, [habits, kind, isQueue, queue, isAuto, rotation]);

  const bucketCount = groups.reduce((n, [, list]) => n + list.length, 0);
  // The refresh rotation, shown on Auto Review only.
  const outRefreshing = isAuto ? habits.find(isRefreshRotation) : null;
  const pending = kind.monthly ? groups.reduce((n, [, list]) => n + list.filter(h => (h[kind.confirmField] || '') !== currentMonth).length, 0) : 0;
  const flaggedCount = groups.reduce((n, [, list]) => n + list.filter(h => (h[kind.revisitField] || '').trim()).length, 0);

  if (bucketCount === 0) {
    return <p style={{ color: 'var(--color-text-muted)' }}>{kind.empty}</p>;
  }

  function toggle(h) {
    const confirmed = (h[kind.confirmField] || '') === currentMonth;
    onUpdate(h.id, kind.confirmField, confirmed ? '' : currentMonth);
  }

  // "Revisit this one." Doesn't touch the status and doesn't stand in the way of
  // confirming — it's a note to yourself. Stored as the month it was raised
  // rather than a boolean, so unlike the confirmations it does NOT reset: next
  // month the row still shows the flag, dated, until you clear it.
  function toggleRevisit(h) {
    const flagged = !!(h[kind.revisitField] || '').trim();
    onUpdate(h.id, kind.revisitField, flagged ? '' : currentMonth);
  }

  // The other half of the review: this one doesn't belong in the bucket any
  // more. Moves it to the kind's exit status and clears the confirmation, so it
  // doesn't come back next month still looking checked off.
  function demote(h) {
    if (!window.confirm(kind.actionPrompt(h.name || 'This habit'))) return;
    onUpdate(h.id, { status: kind.actionStatus, [kind.confirmField]: '' });
  }

  return (
    <div>
      {/* Prompt banner */}
      <div style={{ background: ACCENT + '0d', border: `1px solid ${ACCENT}33`, borderRadius: 10, padding: '0.75rem 1rem', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: '1.05rem' }}>🔁</span>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>{kind.monthly ? `${kind.heading} · ${monthLabel}` : kind.heading}</div>
          <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>
            {kind.instructions}
          </div>
        </div>
        {kind.monthly && (
        <span style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: pending === 0 ? '#166534' : '#b45309', background: pending === 0 ? '#dcfce7' : '#fef3c7', border: `1px solid ${pending === 0 ? '#bbf7d0' : '#fde68a'}`, borderRadius: 999, padding: '3px 10px', whiteSpace: 'nowrap' }}>
          {pending === 0 ? 'All confirmed ✓' : `${pending} ${kind.confirmVerb}`}
        </span>
        )}
        {flaggedCount > 0 && (
          <span title="Flagged to revisit — the flag stays put until you clear it" style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: '#9a3412', background: '#ffedd5', border: '1px solid #fed7aa', borderRadius: 999, padding: '3px 10px', whiteSpace: 'nowrap' }}>
            ⚑ {flaggedCount} to revisit
          </span>
        )}
      </div>

      {isQueue && unsetCount > 0 && (
        <div role="alert" style={{ background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 10, padding: '0.6rem 0.9rem', margin: '-0.4rem 0 1rem', fontSize: '0.84rem', color: '#92400e', lineHeight: 1.45 }}>
          <strong>⚠ {unsetCount} habit{unsetCount === 1 ? '' : 's'} missing a cadence or routine.</strong>{' '}
          Without both, a habit won’t land in the right place in your routines once you start it. Click a name to set them.
        </div>
      )}
      {isQueue && (
        <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary, #475569)', margin: '-0.4rem 0 1rem', lineHeight: 1.45 }}>
          <strong>Up next:</strong> #1 is the next habit to start. Click “↑ Make next” to move a habit to #1, “+ Wave 2” to line it up right after that, or drag the others to reorder them.
        </div>
      )}
      {isAuto && (
        <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary, #475569)', margin: '-0.4rem 0 1rem', lineHeight: 1.45 }}>
          <strong style={{ color: STATUS_COLOR[REFRESHING_STATUS] }}>Refresh rotation:</strong>{' '}
          {outRefreshing
            ? <>“{outRefreshing.name || 'Untitled'}” is on the Current tab until {shortDateOfKey(refreshReturnKey(outRefreshing))}.</>
            : 'nothing out right now.'}
          {' '}One automatic habit at a time goes back to Current (and your routines) for {REFRESH_DAYS} days — longest since it was marked or refreshed goes first, unless you’ve lined it up below: “↑ Make next” moves a habit to #1, “+ Wave 2” lines it up right after that, and “No refresh needed” takes it out of the rotation (it moves to the bottom).
        </div>
      )}

      {outRefreshing && (() => {
        const back = refreshReturnKey(outRefreshing);
        const daysLeft = Math.max(0, Math.round((dateOfDayKey(back) - dateOfDayKey(todayKey)) / 86400000));
        const color = STATUS_COLOR[REFRESHING_STATUS];
        return (
          <div data-testid="refreshing-now" style={{ marginBottom: '1.2rem' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#94a3b8', margin: '0 0 0.4rem' }}>Refreshing now</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '0.7rem 0.9rem', background: color + '0d', border: `2px solid ${color}55`, borderRadius: 12 }}>
              <span aria-hidden style={{ color, fontSize: '1rem', fontWeight: 800 }}>↻</span>
              <button
                type="button"
                onClick={() => onOpen(outRefreshing.id)}
                title="Edit habit"
                style={{ flex: 1, textAlign: 'left', border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '1rem', fontWeight: 800, color: 'var(--color-text, #0f172a)', fontFamily: 'inherit' }}
              >
                {outRefreshing.name || <em style={{ color: '#aaa' }}>untitled</em>}
              </button>
              {(outRefreshing.routine || '').trim() && <span style={routineTag} title="Routine">{outRefreshing.routine.trim()}</span>}
              <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted, #64748b)', whiteSpace: 'nowrap' }}>
                Since {shortDateOfKey(outRefreshing.refreshStartedAt)}
              </span>
              <span title={`Goes back to Automatically on ${shortDateOfKey(back)}`} style={{ ...cadenceTag, color, background: color + '14' }}>
                Back to Automatic {shortDateOfKey(back)} · {daysLeft} {daysLeft === 1 ? 'day' : 'days'} left
              </span>
            </div>
          </div>
        );
      })()}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.4rem' }}>
        {groups.map(([routine, list]) => (
          <div key={routine}>
            <h4 style={{ fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#94a3b8', margin: '0 0 0.4rem' }}>{routine}</h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {list.map((h, idx) => {
                const confirmed = kind.monthly && (h[kind.confirmField] || '') === currentMonth;
                const missing = isQueue ? missingSetup(h) : null;
                const canDrag = isQueue && !h.nextUp;
                // #1 in the queue is the next habit to start — drawn as a card
                // of its own so it stands out from the rest of the line.
                const inRotation = isAuto && idx < rotation.length;
                const isNext = (isQueue || inRotation) && idx === 0;
                const dropLine = isQueue && dragId && overId === h.id && dragId !== h.id;
                // Wave 2: the habits lined up after the next one. A label opens
                // Wave 2 and another opens "Later" where it ends.
                const inWave2 = isQueue ? !isNext && isWave2(h) : inRotation && !isNext && isRefreshWave2(h);
                const prev = idx > 0 ? list[idx - 1] : null;
                const noRefresh = isAuto && !!h.noRefresh;
                const waveLabel = noRefresh ? (prev?.noRefresh ? null : 'No refresh needed')
                  : isAuto && idx > 0 && idx === rotation.length ? 'Not in the rotation'
                  : isAuto && !inRotation ? null
                  : !(isQueue || isAuto) || !(isQueue ? hasWave2 : hasRefreshWave2) || isNext ? null
                  : inWave2 && (idx === 1 || !(isQueue ? isWave2 : isRefreshWave2)(prev)) ? 'Wave 2 — after next'
                  : !inWave2 && (idx === 1 || (isQueue ? isWave2 : isRefreshWave2)(prev)) ? 'Later'
                  : null;
                const flaggedMonth = (h[kind.revisitField] || '').trim();
                const flagged = !!flaggedMonth;
                // Flagged wins the border: an old flag is the thing you came
                // back for, and it outlives this month's green tick.
                const borderColor = flagged ? '#fdba74' : confirmed ? '#bbf7d0' : 'var(--color-border, #e2e8f0)';
                return (
                  <Fragment key={h.id}>
                  {waveLabel && (
                    <div style={{ fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: waveLabel === 'Later' || waveLabel === 'Not in the rotation' || waveLabel === 'No refresh needed' ? '#94a3b8' : '#7c3aed', margin: '6px 0 0 2px' }}>
                      {waveLabel}
                    </div>
                  )}
                  <div
                    draggable={canDrag}
                    onDragStart={canDrag ? (e) => { setDragId(h.id); e.dataTransfer.effectAllowed = 'move'; } : undefined}
                    onDragEnd={isQueue ? () => { setDragId(null); setOverId(null); } : undefined}
                    onDragOver={isQueue ? (e) => { if (dragId) { e.preventDefault(); if (overId !== h.id) setOverId(h.id); } } : undefined}
                    onDrop={isQueue ? (e) => {
                      e.preventDefault();
                      const ids = dragId ? dropInQueue(queue, dragId, h.id) : null;
                      setDragId(null); setOverId(null);
                      if (ids) onReorderStart?.(ids);
                    } : undefined}
                    title={canDrag ? 'Drag to reorder' : undefined}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: isNext ? 'wrap' : undefined, padding: isNext ? '0.8rem 0.9rem' : '0.5rem 0.7rem', background: isNext ? '#fffbeb' : 'var(--color-surface, #fff)', border: isNext ? `2px solid ${flagged ? '#fdba74' : '#f59e0b'}` : `1px solid ${borderColor}`, borderRadius: isNext ? 12 : 8, cursor: canDrag ? 'grab' : undefined, opacity: dragId === h.id ? 0.45 : 1, boxShadow: dropLine ? `0 -3px 0 0 ${ACCENT}` : isNext ? '0 2px 8px rgba(245, 158, 11, 0.18)' : undefined, marginBottom: isNext && list.length > 1 ? 8 : undefined }}
                  >
                    {isNext && (
                      <span style={{ flexBasis: '100%', fontSize: '0.68rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#b45309' }}>
                        {isAuto ? '★ Next habit to refresh' : '★ Next habit to start'}
                      </span>
                    )}
                    {(isQueue || inRotation) && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {isQueue && <span aria-hidden style={{ color: canDrag ? '#94a3b8' : 'transparent', fontSize: '0.95rem', lineHeight: 1, userSelect: 'none' }}>⠿</span>}
                        <span title={h.nextUp ? 'Starred: work on this next' : isAuto ? `#${idx + 1} in line for a refresh` : `#${idx + 1} in line`} style={{ minWidth: 26, height: 22, borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.74rem', fontWeight: 800, color: idx === 0 ? '#fff' : ACCENT, background: idx === 0 ? (h.nextUp ? '#d97706' : ACCENT) : ACCENT + '14' }}>
                          {h.nextUp ? '★1' : idx + 1}
                        </span>
                      </span>
                    )}
                    {kind.monthly && <input type="checkbox" checked={confirmed} onChange={() => toggle(h)} title={kind.confirmTitle} style={{ width: 17, height: 17, cursor: 'pointer', accentColor: ACCENT, flexShrink: 0 }} />}
                    <button
                      type="button"
                      onClick={() => onOpen(h.id)}
                      title="Edit habit"
                      style={{ flex: 1, textAlign: 'left', border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: isNext ? '1.02rem' : '0.88rem', fontWeight: isNext ? 800 : 600, color: isNext ? '#78350f' : 'inherit', fontFamily: 'inherit' }}
                    >
                      {h.name || <em style={{ color: '#aaa' }}>untitled</em>}
                    </button>
                    {(kind.showStatusSelect || isAuto) && (h.routine || '').trim() && <span style={routineTag} title="Routine">{(h.routine || '').trim()}</span>}
                    {(h.cadence || '').trim() && <span style={cadenceTag}>{h.cadence}</span>}
                    {missing?.cadence && <span style={setupWarnTag} title="Set a tracking cadence (Daily / Weekly / …) in the habit popup">⚠ No cadence</span>}
                    {missing?.routine && <span style={setupWarnTag} title="Pick a routine in the habit popup">⚠ No routine</span>}
                    {isAuto && <AutoSinceChip habit={h} outKey={inRotation ? outKeys[idx] : ''} />}
                    {kind.showStatusSelect && (
                      <StatusSelect value={h.status} onChange={v => onUpdate(h.id, 'status', v)} />
                    )}
                    {isAuto && isNext && inRotation && onRefreshNow && (
                      <button
                        type="button"
                        data-testid="refresh-now"
                        onClick={() => onRefreshNow(h.id)}
                        title={`Start its ${REFRESH_DAYS}-day refresh today; the habit refreshing now goes back to Automatically`}
                        style={{ border: `1px solid ${STATUS_COLOR[REFRESHING_STATUS]}`, background: STATUS_COLOR[REFRESHING_STATUS], borderRadius: 999, padding: '3px 11px', fontSize: '0.72rem', fontWeight: 700, color: '#fff', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
                      >↻ Refresh now</button>
                    )}
                    {(isQueue || inRotation) && !isNext && (
                      <button
                        type="button"
                        onClick={() => { if (isAuto) { makeRefreshNext(h.id); return; } const ids = moveToNext(queue, h.id); if (ids) onMakeNext?.(ids); }}
                        title={isAuto ? 'Make this the next habit to refresh (moves it to #1)' : 'Make this the next habit to start (moves it to #1)'}
                        style={{ border: '1px solid #fcd34d', background: '#fffbeb', borderRadius: 999, padding: '2px 9px', fontSize: '0.7rem', fontWeight: 700, color: '#b45309', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
                      >↑ Make next</button>
                    )}
                    {(isQueue || inRotation) && !isNext && (
                      <button
                        type="button"
                        onClick={() => { if (isAuto) { toggleRefreshWave2(h); return; } const ids = wave2Seam(queue, h.id); if (ids) onSetWave2?.(h.id, !inWave2, ids); }}
                        title={inWave2 ? 'Take it out of Wave 2 (back to Later)' : isAuto ? 'Add to Wave 2 — the habits to refresh after the next one' : 'Add to Wave 2 — the habits to start after the next one'}
                        style={{ border: `1px solid ${inWave2 ? '#c4b5fd' : 'var(--color-border, #e2e8f0)'}`, background: inWave2 ? '#f5f3ff' : 'none', borderRadius: 999, padding: '2px 9px', fontSize: '0.7rem', fontWeight: 700, color: inWave2 ? '#6d28d9' : 'var(--color-text-muted, #64748b)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
                      >{inWave2 ? '− Wave 2' : '+ Wave 2'}</button>
                    )}
                    {isAuto && (inRotation || noRefresh) && (
                      <button
                        type="button"
                        data-testid={noRefresh ? 'refresh-rejoin' : 'refresh-skip'}
                        onClick={() => onUpdate(h.id, 'noRefresh', !noRefresh)}
                        title={noRefresh ? 'Put it back in the refresh rotation' : 'Keep it Automatically and take it out of the refresh rotation'}
                        style={{ border: '1px solid var(--color-border, #e2e8f0)', background: 'none', borderRadius: 999, padding: '2px 9px', fontSize: '0.7rem', fontWeight: 600, color: 'var(--color-text-muted, #64748b)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
                      >{noRefresh ? '↺ Back in rotation' : 'No refresh needed'}</button>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleRevisit(h)}
                      title={flagged
                        ? `Flagged to revisit in ${monthLabelFromKey(flaggedMonth)} — click to clear`
                        : 'Flag to revisit: keeps its status, and the flag stays on next month’s check-in'}
                      style={{ border: `1px solid ${flagged ? '#fdba74' : 'var(--color-border, #e2e8f0)'}`, background: flagged ? '#ffedd5' : 'none', borderRadius: 999, padding: '2px 9px', fontSize: '0.7rem', fontWeight: 600, color: flagged ? '#9a3412' : 'var(--color-text-muted, #64748b)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
                    >
                      ⚑{flagged && flaggedMonth !== currentMonth ? ` ${monthLabelFromKey(flaggedMonth)}` : ''}
                    </button>
                    <button
                      type="button"
                      onClick={() => demote(h)}
                      title={`Move it to “${kind.actionStatus}”`}
                      style={{ border: '1px solid var(--color-border, #e2e8f0)', background: 'none', borderRadius: 999, padding: '2px 9px', fontSize: '0.7rem', fontWeight: 600, color: 'var(--color-text-muted, #64748b)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}
                    >{kind.actionLabel}</button>
                    {!kind.monthly ? null : confirmed
                      ? <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#16a34a', whiteSpace: 'nowrap' }}>Confirmed</span>
                      : <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#b45309', whiteSpace: 'nowrap' }}>Needs check</span>}
                  </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Automatic habit tracking — the control panel where auto-logging rules are
// authored and external tools are connected. Rules persist to the user doc
// (`habitAutomations`); the engine that fires them is wired up separately, so
// this tab is intentionally a config + reference hub.
function AutomaticView({ habits, automations, habitLog = {}, habitLogAuto = {}, onChange }) {
  const [copied, setCopied] = useState(false);
  const sortedHabits = useMemo(
    () => [...habits].sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    [habits],
  );
  const rules = automations || [];
  const habitById = useMemo(() => new Map(habits.map(h => [h.id, h])), [habits]);

  function addRule() {
    const first = AUTO_TRIGGERS.prepday[0];
    onChange([...rules, {
      id: makeHabitId(), habitId: '', source: 'prepday', trigger: first.id,
      threshold: '', mark: 'done', enabled: true, logic: '',
    }]);
  }
  function updateRule(id, patch) {
    onChange(rules.map(r => (r.id === id ? { ...r, ...patch } : r)));
  }
  function removeRule(id) {
    onChange(rules.filter(r => r.id !== id));
  }
  // Switching source resets the trigger to that source's first option.
  function changeSource(id, source) {
    const first = (AUTO_TRIGGERS[source] || [])[0];
    updateRule(id, { source, trigger: first ? first.id : 'custom', threshold: '' });
  }
  function copyWebhook() {
    try {
      navigator.clipboard?.writeText(AUTO_WEBHOOK_URL);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* ignore */ }
  }

  const selectStyle = { ...fieldInput, width: 'auto', padding: '4px 6px', fontSize: '0.82rem' };
  const codeBox = { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: '0.76rem', background: 'var(--color-surface-alt, #f1f5f9)', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 6, padding: '3px 7px', wordBreak: 'break-all' };
  const markChip = (m) => ({ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700, color: MARK_META[m].color, background: MARK_META[m].color + '14', border: `1px solid ${MARK_META[m].color}55`, borderRadius: 999, padding: '2px 9px' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', maxWidth: 920 }}>
      {/* Today's daily goals pulled from sibling apps (Rally + Gratitude). */}
      <ReachOutGoal heading />
      <GratitudeGoal heading />

      {/* How it works + status banner */}
      <div style={{ background: ACCENT + '0d', border: `1px solid ${ACCENT}33`, borderRadius: 10, padding: '0.85rem 1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '1.05rem' }}>⚙️</span>
          <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Automatic habit tracking</h3>
          <span style={{ fontSize: '0.66rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: '#166534', background: '#dcfce7', border: '1px solid #bbf7d0', borderRadius: 999, padding: '2px 8px' }}>
            Prep Day rules live · hourly
          </span>
        </div>
        <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
          Define rules that mark a habit for you when something happens elsewhere. <strong>Prep Day-source rules
          run automatically every hour</strong> — e.g. log a workout and your “Exercise” habit gets marked for
          that day. The engine only fills an <em>empty</em> mark for the current period, so it never overwrites
          one you set by hand. Rules save to your account and sync to mobile.
          {' '}<strong>Apple Health</strong> and <strong>External/webhook</strong> rules are authored here but
          don’t fire yet (they need the Health bridge / webhook receiver). Tip: set a rule’s habit to the
          <strong> “Automatically” </strong> status so it reads as auto-managed in the routines.
        </p>
      </div>

      {/* Connections */}
      <div>
        <h4 style={{ margin: '0 0 0.5rem', fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--color-text-muted)' }}>Connections</h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
          {AUTO_SOURCES.map(src => {
            const used = rules.filter(r => r.source === src.id).length;
            const status = (src.id === 'prepday' || src.id === 'rally' || src.id === 'gratitude')
              ? { label: 'Live · hourly', color: '#16a34a' }
              : src.id === 'healthkit'
                ? { label: 'Bridge pending', color: '#b45309' }
                : { label: 'Receiver pending', color: '#b45309' };
            return (
              <div key={src.id} style={{ border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10, padding: '0.7rem 0.8rem', background: 'var(--color-surface, #fff)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <span style={{ fontSize: '1.05rem' }}>{src.icon}</span>
                  <span style={{ fontSize: '0.9rem', fontWeight: 700 }}>{src.label}</span>
                  <span style={{ marginLeft: 'auto', fontSize: '0.66rem', fontWeight: 700, color: status.color, background: status.color + '18', borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>{status.label}</span>
                </div>
                <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>{src.blurb}</p>
                {src.id === 'external' && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={codeBox}>POST {AUTO_WEBHOOK_URL}</div>
                    <button onClick={copyWebhook} style={{ ...ghostBtn, alignSelf: 'flex-start', padding: '0.25rem 0.6rem', fontSize: '0.75rem' }}>
                      {copied ? 'Copied ✓' : 'Copy endpoint'}
                    </button>
                  </div>
                )}
                <div style={{ marginTop: 6, fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>{used} rule{used === 1 ? '' : 's'}</div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Rules */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.6rem' }}>
          <h4 style={{ margin: 0, fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--color-text-muted)' }}>Rules</h4>
          <button onClick={addRule} style={{ ...primaryBtn, marginLeft: 'auto', padding: '0.4rem 0.8rem' }}>+ Add rule</button>
        </div>

        {rules.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
            No automatic rules yet. Add one to describe when a habit should be marked for you.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {rules.map(r => {
              const isWebhook = r.source === 'external' && r.trigger === 'webhook';
              // Live status: this rule's habit and its mark for the current
              // reporting cycle (today / this week / month / year, per cadence).
              const habit = habitById.get(r.habitId);
              const tdef = triggerDef(r.source, r.trigger, habit);
              const curKey = habit ? habitPeriodKey(habit) : null;
              const curMark = curKey ? (habitLog[curKey] || {})[habit.id] : undefined;
              const cycleLabel = habit ? periodHint(habit.cadence) : ''; // Today / This week / ...
              const notYetLabel = cycleLabel === 'Today' ? 'today' : cycleLabel.toLowerCase();
              const autoSet = curKey ? isAutoMark(habitLogAuto, curKey, habit.id, curMark) : false;
              // Previous period alongside the current one (yesterday / last week / ...).
              const prevKey = habit ? prevPeriodKey(habit.cadence) : null;
              const prevMark = prevKey ? (habitLog[prevKey] || {})[habit.id] : undefined;
              const prevLabel = habit ? prevPeriodHint(habit.cadence) : '';
              const prevAutoSet = prevKey ? isAutoMark(habitLogAuto, prevKey, habit.id, prevMark) : false;
              return (
                <div key={r.id} style={{ border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10, padding: '0.7rem 0.8rem', background: r.enabled ? 'var(--color-surface, #fff)' : 'var(--color-surface-alt, #f8fafc)', opacity: r.enabled ? 1 : 0.75 }}>
                  {/* Row 1: enable + habit + delete */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.78rem', color: 'var(--color-text-muted)', cursor: 'pointer' }}>
                      <input type="checkbox" checked={!!r.enabled} onChange={e => updateRule(r.id, { enabled: e.target.checked })} />
                      {r.enabled ? 'On' : 'Off'}
                    </label>
                    <select value={r.habitId || ''} onChange={e => updateRule(r.id, { habitId: e.target.value })} style={{ ...selectStyle, fontWeight: 600, minWidth: 160 }}>
                      <option value="">— pick a habit —</option>
                      {sortedHabits.map(h => <option key={h.id} value={h.id}>{h.name || 'untitled'}</option>)}
                    </select>
                    <button onClick={() => removeRule(r.id)} title="Delete rule" style={{ marginLeft: 'auto', border: '1px solid #fca5a5', background: '#fff', color: '#dc2626', borderRadius: 8, padding: '0.25rem 0.6rem', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 600 }}>Delete</button>
                  </div>

                  {/* Row 2: when <source> <trigger> [threshold] → mark <mark> */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                    <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>When</span>
                    <select value={r.source} onChange={e => changeSource(r.id, e.target.value)} style={selectStyle}>
                      {AUTO_SOURCES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                    </select>
                    <select value={r.trigger} onChange={e => updateRule(r.id, { trigger: e.target.value, threshold: '' })} style={selectStyle}>
                      {triggersFor(r.source, habit).map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
                    </select>
                    {tdef?.numeric && (
                      <>
                        <input
                          type="number"
                          value={r.threshold ?? ''}
                          onChange={e => updateRule(r.id, { threshold: e.target.value })}
                          placeholder="0"
                          style={{ ...fieldInput, width: 80, padding: '4px 6px', fontSize: '0.82rem' }}
                        />
                        <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{tdef.unit}</span>
                      </>
                    )}
                    <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>→ mark</span>
                    <select value={r.mark} onChange={e => updateRule(r.id, { mark: e.target.value })} style={{ ...selectStyle, color: MARK_META[r.mark]?.color, fontWeight: 700 }}>
                      {MARK_ORDER.map(m => <option key={m} value={m}>{MARK_META[m].icon} {MARK_META[m].label}</option>)}
                    </select>
                    {/* Daily habits: what to mark when the trigger DIDN'T fire on a
                        day that's already over — e.g. a rest day (no workout) → Skip.
                        Never touches today; ignored for non-daily cadences. */}
                    {habit && cadenceCanon(habit.cadence) === 'Daily' && (
                      <>
                        <span
                          style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}
                          title="Applied to a past day when the trigger didn't fire — e.g. a rest day with no workout. Never marks today."
                        >· else →</span>
                        <select
                          value={r.elseMark || ''}
                          onChange={e => updateRule(r.id, { elseMark: e.target.value })}
                          style={{ ...selectStyle, color: r.elseMark ? MARK_META[r.elseMark]?.color : undefined, fontWeight: r.elseMark ? 700 : 400 }}
                        >
                          <option value="">— nothing</option>
                          {MARK_ORDER.map(m => <option key={m} value={m}>{MARK_META[m].icon} {MARK_META[m].label}</option>)}
                        </select>
                      </>
                    )}
                    {/* Weekly % of meals planned: what a finished week that fell
                        short gets. Never set = No (✕). */}
                    {isWeeklyMealsRule(r, habit) && (
                      <>
                        <span
                          style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}
                          title="Applied once the habit's week (Sun–Sat) is over and the week after its due day was never planned enough. Never marks the current week."
                        >· week ends short →</span>
                        <select
                          aria-label="Mark when the week ends short"
                          value={weeklyMealsMissMark(r)}
                          onChange={e => updateRule(r.id, { elseMark: e.target.value })}
                          style={{ ...selectStyle, color: MARK_META[weeklyMealsMissMark(r)]?.color, fontWeight: weeklyMealsMissMark(r) ? 700 : 400 }}
                        >
                          <option value="">— nothing</option>
                          {MARK_ORDER.map(m => <option key={m} value={m}>{MARK_META[m].icon} {MARK_META[m].label}</option>)}
                        </select>
                      </>
                    )}
                    {/* Two finished days in a row with no trigger is a gap, not a
                        rest day — this mark beats "else" on the 2nd day and every
                        day after. Unset on a workout rule = No (✕). */}
                    {habit && cadenceCanon(habit.cadence) === 'Daily' && r.source === 'prepday' && (
                      <>
                        <span
                          style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}
                          title="Applied to a past day when the trigger didn't fire on it OR on the day before — 2+ days in a row. Beats the else mark. Never marks today."
                        >· 2 days in a row →</span>
                        <select
                          value={streakMarkOf(r)}
                          onChange={e => updateRule(r.id, { streakMark: e.target.value })}
                          style={{ ...selectStyle, color: streakMarkOf(r) ? MARK_META[streakMarkOf(r)]?.color : undefined, fontWeight: streakMarkOf(r) ? 700 : 400 }}
                        >
                          <option value="">— same as else</option>
                          {MARK_ORDER.map(m => <option key={m} value={m}>{MARK_META[m].icon} {MARK_META[m].label}</option>)}
                        </select>
                      </>
                    )}
                  </div>

                  {/* Row 2.5: live status — the habit's mark this cycle and the one before */}
                  {habit ? (
                    <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', fontSize: '0.78rem' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--color-text-muted)' }}>{cycleLabel}:</span>
                        {curMark ? (
                          <span style={markChip(curMark)}>
                            {MARK_META[curMark].icon} {MARK_META[curMark].label}
                            {autoSet && <AutoBadge title="Auto-logged by this rule" />}
                          </span>
                        ) : (
                          <span style={{ color: '#94a3b8', fontStyle: 'italic' }}>not yet marked {notYetLabel}</span>
                        )}
                      </span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--color-text-muted)' }}>{prevLabel}:</span>
                        {prevMark ? (
                          <span style={markChip(prevMark)}>
                            {MARK_META[prevMark].icon} {MARK_META[prevMark].label}
                            {prevAutoSet && <AutoBadge title="Auto-logged by this rule" />}
                          </span>
                        ) : (
                          <span style={{ color: '#94a3b8', fontStyle: 'italic' }}>—</span>
                        )}
                      </span>
                    </div>
                  ) : (
                    <div style={{ marginTop: 8, fontSize: '0.78rem', color: '#94a3b8', fontStyle: 'italic' }}>Pick a habit to see its current status.</div>
                  )}

                  {/* Row 3: logic reference */}
                  <div style={{ marginTop: 8 }}>
                    <input
                      value={r.logic || ''}
                      onChange={e => updateRule(r.id, { logic: e.target.value })}
                      placeholder="Logic / notes — e.g. how the source maps to this mark, edge cases, which app sends it…"
                      style={{ ...fieldInput, fontSize: '0.8rem' }}
                    />
                  </div>

                  {isWebhook && (
                    <div style={{ marginTop: 8, fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                      External tools POST to <span style={codeBox}>{AUTO_WEBHOOK_URL}</span> with this rule key:{' '}
                      <span style={codeBox}>{r.id}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function DailyView({ habits, habitLogAuto, markOf, onMark, onReorder }) {
  const [drag, setDrag] = useState(null); // { id, blockKey }
  const todayKey = dayKey(new Date());
  // Today's checklist — exclude daily habits that aren't tracked today (e.g. a
  // weekday-only habit on a Saturday).
  const daily = useMemo(() => habits
    .filter(h => routineType(h.routine) === 'daily' && isLoggableHabit(h) && tracksDate(h))
    .sort(compareByRoutine), [habits]);

  // Group into routine blocks (Morning / Lunch / …). Drag reorders within one.
  const blocks = useMemo(() => {
    const map = new Map();
    for (const h of daily) {
      const key = (h.routine || '').trim();
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(h);
    }
    return [...map.entries()];
  }, [daily]);

  const doneCount = daily.filter(h => markOf(h) === 'done').length;

  function handleDrop(targetId, blockKey, items) {
    const d = drag;
    setDrag(null);
    if (!d || d.blockKey !== blockKey || d.id === targetId) return;
    const ids = items.map(x => x.id);
    const from = ids.indexOf(d.id);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    onReorder(ids);
  }

  if (daily.length === 0) return <p style={{ color: 'var(--color-text-muted)' }}>No daily-routine habits yet.</p>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
        <span style={{ fontSize: '0.85rem', fontWeight: 700 }}>{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</span>
        <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-text-muted)' }}>{doneCount}/{daily.length} done</span>
      </div>
      {blocks.map(([blockKey, items]) => (
        <div key={blockKey || '__none__'}>
          <h3 style={{ fontSize: '0.9rem', margin: '0.6rem 0 0.3rem', color: ACCENT }}>{blockKey || 'No routine'}</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {items.map(h => {
              const dragging = drag?.id === h.id;
              return (
                <div
                  key={h.id}
                  onDragOver={(e) => { if (drag && drag.blockKey === blockKey) e.preventDefault(); }}
                  onDrop={(e) => { e.preventDefault(); handleDrop(h.id, blockKey, items); }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0.5rem 0.7rem', background: 'var(--color-surface, #fff)', border: `1px solid ${dragging ? ACCENT : 'var(--color-border, #e2e8f0)'}`, borderRadius: 8, opacity: dragging ? 0.45 : 1 }}
                >
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                    <span
                      draggable
                      onDragStart={(e) => { setDrag({ id: h.id, blockKey }); e.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnd={() => setDrag(null)}
                      title="Drag to reorder within this routine"
                      style={{ cursor: 'grab', color: '#cbd5e1', fontSize: '0.95rem', userSelect: 'none', paddingTop: 2 }}
                    >⠿</span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '0.9rem', fontWeight: 700 }}>
                        {h.name}
                        {isAutoMark(habitLogAuto, todayKey, h.id, markOf(h)) && <AutoBadge />}
                      </div>
                      {(cuesOf(h).length > 0 || h.response || h.reward) && (
                        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: 2, lineHeight: 1.4 }}>
                          {cuesOf(h).length > 0 && <><strong>{cuesOf(h).length > 1 ? 'Cues' : 'Cue'}:</strong> {cuesOf(h).join('; ')}. </>}
                          {h.response && <><strong>Do:</strong> {h.response}. </>}
                          {h.reward && <><strong>Reward:</strong> {h.reward}.</>}
                        </div>
                      )}
                    </div>
                    <StatusChip status={h.status} />
                  </div>
                  <DayTracker value={markOf(h)} onSet={m => onMark(h, m)} />
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// Yes / Skip / No tracker. Tapping the active mark again clears it.
function DayTracker({ value, onSet }) {
  const btn = (m) => {
    const meta = MARK_META[m];
    const active = value === m;
    return (
      <button
        key={m}
        type="button"
        onClick={() => onSet(m)}
        style={{
          flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
          padding: '6px 8px', borderRadius: 7, cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700,
          border: `1px solid ${active ? meta.color : 'var(--color-border, #e2e8f0)'}`,
          background: active ? meta.color : 'var(--color-surface, #fff)',
          color: active ? '#fff' : meta.color,
        }}
      >
        <span aria-hidden>{meta.icon}</span>{meta.short}
      </button>
    );
  };
  return (
    <div style={{ display: 'flex', gap: 6 }}>
      {btn('exceeded')}
      {btn('done')}
      {btn('skipped')}
      {btn('missed')}
    </div>
  );
}

// Monday of the ISO week containing d (local date, time stripped).
function startOfISOWeek(d) {
  const date = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = date.getDay() || 7; // Sun=7
  date.setDate(date.getDate() - (day - 1));
  return date;
}
function daysInMonth(y, m /* 0-based */) { return new Date(y, m + 1, 0).getDate(); }

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_ABBR = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Columns for the History grid: Daily→7 days of a week, Weekly→ISO weeks of a
// month, Monthly→12 months of a year, Annually→a 6-year window. Each column key
// is the same period key habitLog is stored under, so cells are a direct lookup.
function historyColumns(sel, anchor, weeks = 1) {
  if (sel === 'Daily') {
    const n = Math.max(1, weeks || 1);
    const total = 7 * n + 1; // +1 leading day = the previous Sunday (8-day view)
    const start = startOfISOWeek(anchor);
    start.setDate(start.getDate() - 1); // back up to the previous Sunday
    const cols = [];
    for (let i = 0; i < total; i++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      // Weekday label from the actual date (WEEKDAY_ABBR is Mon-indexed) since
      // the strip now starts on Sunday, not Monday.
      cols.push({ key: dayKey(d), label: WEEKDAY_ABBR[(d.getDay() + 6) % 7], sub: String(d.getDate()) });
    }
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + total - 1);
    const label = `${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
    return { cols, label };
  }
  if (sel === 'Weekly') {
    const y = anchor.getFullYear(), m = anchor.getMonth();
    const seen = new Map();
    for (let day = 1; day <= daysInMonth(y, m); day++) {
      const d = new Date(y, m, day);
      const key = weekKey(d);
      if (!seen.has(key)) {
        const sun = sundayOf(d); // Sun–Sat weeks: label by the week's Sunday
        seen.set(key, { key, label: `W${key.slice(6)}`, sub: `${sun.getMonth() + 1}/${sun.getDate()}` });
      }
    }
    return { cols: [...seen.values()], label: anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) };
  }
  if (sel === 'Monthly') {
    const y = anchor.getFullYear();
    const cols = MONTH_ABBR.map((label, i) => ({ key: `${y}-${pad2(i + 1)}`, label }));
    return { cols, label: String(y) };
  }
  // Annually: a 6-year window ending at the anchor year.
  const y = anchor.getFullYear();
  const N = 6;
  const cols = Array.from({ length: N }, (_, i) => { const yr = y - (N - 1) + i; return { key: String(yr), label: String(yr) }; });
  return { cols, label: `${y - (N - 1)} – ${y}` };
}

function shiftHistoryAnchor(sel, anchor, dir, weeks = 1) {
  const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  if (sel === 'Daily') d.setDate(d.getDate() + 7 * Math.max(1, weeks) * dir);
  else if (sel === 'Weekly') d.setMonth(d.getMonth() + dir);
  else d.setFullYear(d.getFullYear() + dir); // Monthly + Annually step by year
  return d;
}

const HISTORY_CADENCES = [
  { id: 'Daily', label: 'Daily', view: 'weekly view' },
  { id: 'Weekly', label: 'Weekly', view: 'monthly view' },
  { id: 'Monthly', label: 'Monthly', view: 'yearly view' },
  { id: 'Annually', label: 'Annual', view: 'yearly view' },
];

// Map a cell value (yes/no/skip/gold or ✓/✕/⏭/★ and common synonyms) to a mark.
// Emoji variation selectors / ZWJ come along for the ride when a cell is
// pasted from Sheets ("✅" is often U+2705 U+FE0F) and would otherwise miss
// every lookup below, so strip them before matching. Surrounding quotes too.
function normalizeMarkCell(v) {
  return (v || '').replace(/[️‍]/g, '').replace(/^["']+|["']+$/g, '').trim().toLowerCase();
}
// A dash (or n/a) is how a spreadsheet writes "nothing here" — the habit didn't
// exist yet, or the day was never filled in. Treating those as a Skip mark
// backfills the log with tens of thousands of skips that never happened, so
// they're blanks, and they're not reported as unrecognised either.
const BLANK_MARK_CELLS = ['', '-', '--', '–', '—', 'n/a', 'na', 'none'];
function isBlankMarkCell(v) {
  return BLANK_MARK_CELLS.includes(normalizeMarkCell(v));
}
function parseMarkValue(v) {
  const x = normalizeMarkCell(v);
  if (!x) return undefined;
  if (['gold', '★', '⭐', '🌟', '🏆', 'star', 'above', 'exceeded', 'above & beyond', 'above and beyond', 'a&b', '++', '2', 'great'].includes(x)) return 'exceeded';
  // "Green" / "Red" are the red-amber-green vocabulary of the original habit
  // spreadsheet — green = did it, red = didn't.
  if (['green', 'yes', 'y', 'done', 'did', 'did it', 'true', 't', '1', '✓', '✔', '✅', '☑', '🗸', '👍', 'x', 'complete', 'completed', 'ok'].includes(x)) return 'done';
  if (['skip', 'skipped', 's', '⏭', 'rest', 'off'].includes(x)) return 'skipped';
  if (['red', 'no', 'n', 'missed', 'miss', 'false', 'f', '0', '✕', '✗', '❌', '✖', '🚫', '👎', 'fail', 'failed'].includes(x)) return 'missed';
  return undefined;
}

// Parse a date cell into a YYYY-MM-DD key (handles ISO, M/D/YY, M/D/YYYY, etc.).
function parseDateKey(s) {
  const t = (s || '').trim();
  if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${pad2(+m[2])}-${pad2(+m[3])}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const mo = +m[1], da = +m[2];
    const yr = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return `${yr}-${pad2(mo)}-${pad2(da)}`;
  }
  const d = new Date(t);
  if (!isNaN(d.getTime())) return dayKey(d);
  return null;
}

// Parse pasted Excel history (dates down the first column, habit names across
// the header row) into a habitLog patch keyed by each habit's period. Returns
// the patch plus a small summary for user feedback.
// Inspect the pasted text: the habit-column headers (after the date column)
// and how many valid date rows follow. Used to render the column-mapping UI.
function parseHistoryHeader(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim().length > 0);
  if (lines.length === 0) return { columns: [], rows: 0 };
  const columns = lines[0].split('\t').slice(1).map(h => (h || '').trim());
  let rows = 0;
  for (let i = 1; i < lines.length; i++) { if (parseDateKey(lines[i].split('\t')[0])) rows++; }
  return { columns, rows };
}

// Auto-match each column header to a habit id by (normalized) name.
function autoMapColumns(columns, habits) {
  const nameToId = new Map();
  for (const h of habits) { const n = (h.name || '').trim().toLowerCase(); if (n) nameToId.set(n, h.id); }
  return columns.map(c => nameToId.get((c || '').trim().toLowerCase()) || '');
}

// Build the habitLog patch using an explicit column→habitId mapping (''=ignore).
function buildHistoryIncoming(text, habits, mapping) {
  const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim().length > 0);
  const habitById = new Map(habits.map(h => [h.id, h]));
  const incoming = {};
  let marks = 0;
  const dateSet = new Set();
  // Cell values in mapped columns that didn't match any known token, counted so
  // the import can say WHAT it ignored instead of silently dropping the lot.
  const unknown = new Map();
  // Periods the sheet leaves blank (a dash). An earlier build read those as
  // Skip and wrote them into the log, so the import offers to take them back
  // out — see `clearBlanks` in mergeHabitLog.
  const blanks = {};
  for (let r = 1; r < lines.length; r++) {
    const cells = lines[r].split('\t');
    const dk = parseDateKey(cells[0]);
    if (!dk) continue;
    const [y, mo, da] = dk.split('-').map(Number);
    const dateObj = new Date(y, mo - 1, da);
    for (let c = 0; c < mapping.length; c++) {
      const habit = habitById.get(mapping[c]);
      if (!habit) continue;
      const mark = parseMarkValue(cells[c + 1]);
      if (!mark) {
        const raw = normalizeMarkCell(cells[c + 1]);
        if (raw && !isBlankMarkCell(raw)) unknown.set(raw, (unknown.get(raw) || 0) + 1);
        else {
          const bk = periodKey(habit.cadence, dateObj);
          (blanks[bk] || (blanks[bk] = new Set())).add(habit.id);
        }
        continue;
      }
      const key = periodKey(habit.cadence, dateObj);
      if (!incoming[key]) incoming[key] = {};
      incoming[key][habit.id] = mark;
      marks++;
      dateSet.add(dk);
    }
  }
  // A weekly/monthly habit shares one period key across many rows, so a period
  // with any real value isn't blank no matter how many dashes sit beside it.
  for (const key of Object.keys(blanks)) {
    for (const id of [...blanks[key]]) if (incoming[key]?.[id] !== undefined) blanks[key].delete(id);
    if (blanks[key].size === 0) delete blanks[key];
  }
  const ignored = [...unknown.entries()].sort((a, b) => b[1] - a[1]);
  return {
    incoming,
    marks,
    dates: dateSet.size,
    ignored,
    ignoredTotal: ignored.reduce((n, [, c]) => n + c, 0),
    blanks,
  };
}

// One habit row in the History grid. `isAuto` habits ("Automatically" status)
// get a greyed background and, for any period they weren't explicitly logged,
// a faint assumed-done checkmark (up to the current period — future cells stay
// blank). Cells remain clickable to override the assumption.
function renderHistoryRow(h, isAuto, cols, currentKey, habitLog, openMenu, autoTracked = false, autoStatusFor = () => '') {
  const rowBg = isAuto ? '#f8fafc' : undefined;
  return (
    <tr key={h.id} style={{ borderTop: '1px solid #eef2f6', background: rowBg }}>
      <td style={{ ...histNameTd, background: isAuto ? '#f1f5f9' : '#fff', color: isAuto ? 'var(--color-text-muted)' : undefined }} title={h.name}>
        {h.name || <em style={{ color: '#aaa' }}>untitled</em>}
        {autoTracked && <AutoNameBadge />}
      </td>
      {cols.map(c => {
        const mk = habitLog[c.key] ? habitLog[c.key][h.id] : undefined;
        // Off-day for a Daily habit with no explicit mark → derived Skip (⏭).
        let offSkip = false;
        if (!mk && cadenceCanon(h.cadence) === 'Daily') {
          const ts = periodStart(c.key);
          if (ts) offSkip = !tracksDate(h, new Date(ts));
        }
        const assumeDone = isAuto && !mk && !offSkip && c.key <= currentKey;
        // For auto-tracked habits, hover shows why the cell was / wasn't recorded.
        const autoTip = autoStatusFor(h.id, c.key, mk);
        return (
          <td
            key={c.key}
            onClick={() => openMenu(h.id, c.key, `${h.name || 'Habit'} · ${periodLabel(c.key)}`)}
            title={offSkip ? 'Off day — counts as a skip' : (autoTip || 'Edit')}
            style={{ ...histCellTd, cursor: 'pointer', background: c.key === currentKey ? ACCENT + '0a' : rowBg }}
          >
            {mk
              ? <span title={MARK_META[mk].label} style={{ color: MARK_META[mk].color, fontWeight: 800, fontSize: '0.9rem' }}>{MARK_META[mk].icon}</span>
              : offSkip
                ? <span title="Off day — counts as a skip" style={{ color: MARK_META.skipped.color, opacity: 0.5, fontWeight: 800, fontSize: '0.9rem' }}>{MARK_META.skipped.icon}</span>
                : assumeDone
                  ? <span title="Automatic — assumed done" style={{ color: MARK_META.done.color, opacity: 0.4, fontWeight: 800, fontSize: '0.9rem' }}>{MARK_META.done.icon}</span>
                  : <span style={{ color: '#d1d5db' }}>·</span>}
          </td>
        );
      })}
    </tr>
  );
}

// History tab: all-time totals on top, then a per-cadence calendar grid
// (habits × sub-periods) you can page back through. Daily habits show a week of
// days, weekly habits a month of weeks, monthly habits a year of months, annual
// habits a span of years. Cells are clickable (open the day menu); historical
// data can be imported from Excel.
function HistoryView({ habitLog, habits, onImport, openMenu, autoTrackedIds = new Set(), autoStatusFor = () => '' }) {
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importResult, setImportResult] = useState(null);
  // On by default: an earlier build turned every dash into a Skip, so the usual
  // reason to re-import is to undo that.
  const [clearStraySkips, setClearStraySkips] = useState(true);
  // Column → habit-id mapping ('' = ignore). Auto-filled by name, editable.
  const [mapping, setMapping] = useState([]);

  const { columns, rows: dateRows } = useMemo(() => parseHistoryHeader(importText), [importText]);
  const colSig = columns.join('');
  // Re-auto-match whenever the header line changes (keystrokes that don't touch
  // the header keep the user's manual mapping edits).
  useEffect(() => {
    setMapping(autoMapColumns(colSig ? colSig.split('') : [], habits));
    setImportResult(null);
  }, [colSig, habits]);

  // Habit options for the mapping dropdowns, by name.
  const habitOptions = useMemo(
    () => habits.filter(h => (h.name || '').trim()).sort((a, b) => a.name.localeCompare(b.name)),
    [habits],
  );

  function runImport() {
    const res = buildHistoryIncoming(importText, habits, mapping);
    const toClear = clearStraySkips ? res.blanks : {};
    // Count what will actually go: only periods currently holding a 'skipped'.
    let cleared = 0;
    for (const k of Object.keys(toClear)) {
      for (const id of toClear[k]) if (habitLog[k]?.[id] === 'skipped') cleared++;
    }
    if (res.marks > 0 || cleared > 0) onImport(res.incoming, toClear);
    setImportResult({ ...res, cleared });
  }
  const totals = useMemo(() => {
    const t = { exceeded: 0, done: 0, skipped: 0, missed: 0 };
    for (const k in habitLog) for (const id in habitLog[k]) { const mk = habitLog[k][id]; if (t[mk] != null) t[mk]++; }
    // Derived off-day skips (Daily habits limited to certain weekdays) count too.
    t.skipped += offDaySkips(habits, habitLog).total;
    return t;
  }, [habitLog, habits]);
  const loggedIds = useMemo(() => {
    const s = new Set();
    for (const k in habitLog) for (const id in habitLog[k]) s.add(id);
    return s;
  }, [habitLog]);

  const [sel, setSel] = useState('Daily');
  const [anchor, setAnchor] = useState(() => new Date());
  // How many weeks the Daily grid shows at once (1 / 2 / 4). Only applies to
  // the Daily cadence; other cadences ignore it.
  const [weeksN, setWeeksN] = useState(1);
  const dailyWeeks = sel === 'Daily' ? weeksN : 1;

  const { cols, label } = useMemo(() => historyColumns(sel, anchor, dailyWeeks), [sel, anchor, dailyWeeks]);
  const currentKey = periodKey(sel); // highlight the in-progress period

  // Rows = habits tracked at the selected cadence. For Daily that means an
  // explicit Daily cadence OR any logged daily entry (so we don't dump every
  // un-cadenced habit into the grid); weekly/monthly/annual are explicit.
  const rows = useMemo(
    () => habits
      .filter(h => !PARKED_STATUSES.includes((h.status || '').trim())) // hide parked (On Hold + Abandoned) from History
      .filter(h => cadenceCanon(h.cadence) === sel && ((h.cadence || '').trim() || loggedIds.has(h.id)))
      .sort(compareByRoutine),
    [habits, sel, loggedIds],
  );
  // "Automatically" habits are established — they run on autopilot and aren't
  // logged, so we assume a checkmark for each period and park them in a greyed
  // group below the actively-tracked habits.
  const manualRows = useMemo(() => rows.filter(h => h.status !== 'Automatically'), [rows]);
  const autoRows = useMemo(() => rows.filter(h => h.status === 'Automatically'), [rows]);

  if (loggedIds.size === 0) {
    return <p style={{ color: 'var(--color-text-muted)' }}>No habit logs yet. Mark habits as Did it / Skip / No on the Routines or Daily Routine tab and they'll show up here.</p>;
  }

  const viewName = HISTORY_CADENCES.find(c => c.id === sel)?.view;

  return (
    <div>
      {/* All-time totals + import */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1.1rem', alignItems: 'center' }}>
        {MARK_ORDER.map(m => (
          <div key={m} style={{ background: 'var(--color-surface, #fff)', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 12, padding: '0.85rem 1.1rem', minWidth: 100 }}>
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: MARK_META[m].color, lineHeight: 1 }}>{totals[m]}</div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 4, textTransform: 'uppercase', letterSpacing: 0.4 }}>{MARK_META[m].label}</div>
          </div>
        ))}
        <div style={{ flex: 1 }} />
        <button onClick={() => { setImportResult(null); setImportOpen(true); }} style={ghostBtn}>Import from Excel</button>
      </div>

      {/* Cadence selector — picks which habits + which calendar window. */}
      <div style={{ display: 'flex', gap: 4, background: '#f1f5f9', borderRadius: 10, padding: 3, width: 'fit-content', marginBottom: '0.4rem' }}>
        {HISTORY_CADENCES.map(c => {
          const active = sel === c.id;
          return (
            <button
              key={c.id}
              onClick={() => { setSel(c.id); setAnchor(new Date()); }}
              style={{
                cursor: 'pointer', padding: '0.35rem 0.9rem', borderRadius: 8,
                fontSize: '0.82rem', fontWeight: 600, border: 'none',
                background: active ? 'var(--color-surface, #fff)' : 'transparent',
                color: active ? ACCENT : 'var(--color-text-muted, #64748b)',
                boxShadow: active ? '0 1px 3px rgba(0,0,0,0.12)' : 'none',
              }}
            >
              {c.label}
            </button>
          );
        })}
      </div>
      <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', margin: '0 0 0.75rem' }}>{sel} tracking · {viewName}</p>

      {/* Window navigation */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: '0.6rem' }}>
        <button onClick={() => setAnchor(a => shiftHistoryAnchor(sel, a, -1, dailyWeeks))} style={navBtn} title="Previous">‹</button>
        <strong style={{ fontSize: '0.95rem', minWidth: 150, textAlign: 'center' }}>{label}</strong>
        <button onClick={() => setAnchor(a => shiftHistoryAnchor(sel, a, 1, dailyWeeks))} style={navBtn} title="Next">›</button>
        <button onClick={() => setAnchor(new Date())} style={{ ...ghostBtn, padding: '0.3rem 0.7rem', fontSize: '0.78rem' }}>Today</button>
        {sel === 'Daily' && (
          <div style={{ display: 'flex', gap: 4, background: '#f1f5f9', borderRadius: 8, padding: 3, marginLeft: 'auto' }}>
            {[1, 2, 4].map(n => {
              const active = weeksN === n;
              return (
                <button
                  key={n}
                  onClick={() => setWeeksN(n)}
                  title={`Show ${n} week${n > 1 ? 's' : ''}`}
                  style={{
                    cursor: 'pointer', padding: '0.25rem 0.6rem', borderRadius: 6,
                    fontSize: '0.76rem', fontWeight: 700, border: 'none',
                    background: active ? 'var(--color-surface, #fff)' : 'transparent',
                    color: active ? ACCENT : 'var(--color-text-muted, #64748b)',
                    boxShadow: active ? '0 1px 3px rgba(0,0,0,0.12)' : 'none',
                  }}
                >
                  {n}w
                </button>
              );
            })}
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <p style={{ color: 'var(--color-text-muted)' }}>No {sel.toLowerCase()} habits tracked yet. Set a habit's cadence to {sel} in its popup, or log it on the Routines tab.</p>
      ) : (
        <div style={{ overflowX: 'auto', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10 }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th style={histNameTh}>Habit</th>
                {cols.map(c => (
                  <th key={c.key} style={{ ...histColTh, background: c.key === currentKey ? ACCENT + '14' : '#f8fafc' }}>
                    <div>{c.label}</div>
                    {c.sub && <div style={{ fontSize: '0.62rem', fontWeight: 500, color: 'var(--color-text-muted)' }}>{c.sub}</div>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {manualRows.map(h => renderHistoryRow(h, false, cols, currentKey, habitLog, openMenu, autoTrackedIds.has(h.id), autoStatusFor))}
              {autoRows.length > 0 && (
                <>
                  <tr>
                    <td colSpan={cols.length + 1} style={{ ...histNameTd, position: 'static', background: '#f1f5f9', fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#94a3b8', padding: '0.35rem 0.6rem', maxWidth: 'none', whiteSpace: 'nowrap' }}>
                      Automatic · assumed done
                    </td>
                  </tr>
                  {autoRows.map(h => renderHistoryRow(h, true, cols, currentKey, habitLog, openMenu, autoTrackedIds.has(h.id), autoStatusFor))}
                </>
              )}
            </tbody>
          </table>
        </div>
      )}

      {importOpen && (
        <div style={overlay} onClick={() => setImportOpen(false)}>
          <div style={modal} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 0.5rem' }}>Import history from Excel</h3>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 0.6rem', lineHeight: 1.45 }}>
              Paste cells with <strong>dates down the first column</strong> and <strong>habit names across the top row</strong>.
              Cell values: <code>yes</code> / <code>no</code> / <code>skip</code> / <code>gold</code> (or ✓ / ✕ / ⏭ / ★); blanks are ignored.
              Then check the column mapping below before importing. Imported values merge into your log (overwriting only the same habit+date).
            </p>
            <textarea
              value={importText}
              onChange={e => setImportText(e.target.value)}
              placeholder={'Date\tMeditation\tFlossing\n2026-06-01\tyes\tno\n2026-06-02\tgold\tyes'}
              style={{ width: '100%', height: 120, fontFamily: 'monospace', fontSize: '0.78rem', padding: '0.5rem', borderRadius: 8, border: '1px solid #ccc', boxSizing: 'border-box' }}
            />

            {columns.length > 0 && (
              <div style={{ marginTop: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong style={{ fontSize: '0.85rem' }}>Column mapping</strong>
                  <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                    {dateRows} date row{dateRows !== 1 ? 's' : ''} · {mapping.filter(Boolean).length}/{columns.length} mapped
                  </span>
                </div>
                <div style={{ maxHeight: 230, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 8, padding: 8 }}>
                  {columns.map((col, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ flex: 1, fontSize: '0.82rem', fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={col}>
                        {col || <em style={{ color: '#aaa' }}>(blank)</em>}
                      </span>
                      <span style={{ color: mapping[i] ? '#16a34a' : '#cbd5e1' }}>→</span>
                      <select
                        value={mapping[i] || ''}
                        onChange={e => setMapping(m => m.map((v, idx) => (idx === i ? e.target.value : v)))}
                        style={{ flex: 1, minWidth: 0, fontSize: '0.8rem', padding: '4px 6px', borderRadius: 6, border: `1px solid ${mapping[i] ? '#cbd5e1' : '#fca5a5'}`, background: '#fff' }}
                      >
                        <option value="">— Ignore —</option>
                        {habitOptions.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {importResult && (
              <>
                <p style={{ fontSize: '0.82rem', margin: '0.6rem 0 0', color: importResult.marks > 0 ? '#16a34a' : '#dc2626' }}>
                  {importResult.marks > 0
                    ? `Imported ${importResult.marks} mark${importResult.marks > 1 ? 's' : ''} across ${importResult.dates} date${importResult.dates > 1 ? 's' : ''}.`
                    : 'Nothing imported — check the date column and that at least one column is mapped.'}
                  {importResult.cleared > 0 && ` Cleared ${importResult.cleared} stray Skip mark${importResult.cleared > 1 ? 's' : ''} on blank days.`}
                </p>
                {/* Say WHAT was dropped. A sheet whose "done" cell is a value
                    this parser doesn't know (an emoji, a word) would otherwise
                    import only the values it does know — looking like the
                    import half-worked for no visible reason. */}
                {importResult.ignoredTotal > 0 && (
                  <p style={{ fontSize: '0.78rem', margin: '0.35rem 0 0', color: '#b45309' }}>
                    Ignored {importResult.ignoredTotal} cell{importResult.ignoredTotal > 1 ? 's' : ''} whose value wasn’t recognised:{' '}
                    {importResult.ignored.slice(0, 6).map(([val, n]) => `“${val}” ×${n}`).join(', ')}
                    {importResult.ignored.length > 6 ? `, +${importResult.ignored.length - 6} more` : ''}.
                    {' '}Recognised: Green/yes/done/1/✓/✅/x · Red/no/missed/0/✗/❌ · Skip/s/rest · gold/★/++. A dash or n/a counts as no entry.
                  </p>
                )}
              </>
            )}
            {/* Undo for the dash-as-Skip bug: a blank cell means the day was
                never logged, so any Skip sitting on it is an artefact. */}
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 7, marginTop: '0.7rem', fontSize: '0.78rem', color: 'var(--color-text-muted)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={clearStraySkips}
                onChange={e => { setClearStraySkips(e.target.checked); setImportResult(null); }}
                style={{ marginTop: 2 }}
              />
              <span>
                Also clear stray <strong>Skip</strong> marks where the sheet is blank. Only Skips are removed —
                a Did it / No you logged by hand on a day the sheet says nothing about stays put.
              </span>
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button onClick={() => setImportOpen(false)} style={ghostBtn}>Close</button>
              <button onClick={runImport} style={primaryBtn} disabled={!dateRows || mapping.every(v => !v)}>Import</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatusChip({ status }) {
  const s = (status || '').trim();
  const color = FOCUS_STATUSES.some(f => f.status === s) ? STATUS_COLOR[s]
    : s === 'Automatically' ? '#16a34a'
    : s === 'Most Days' ? '#65a30d'
    : s === 'Some Days' ? '#ca8a04'
    : s === 'Rarely' ? '#ea580c'
    : s === 'Abandoned' ? '#dc2626'
    : '#64748b';
  if (!s) return null;
  return (
    <span style={{ fontSize: '0.72rem', fontWeight: 700, color, background: color + '18', border: `1px solid ${color}40`, borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>{s}</span>
  );
}

const SELECT_FILTER_COLS = ['routine', 'status', 'age'];

// Fields that make sense to set across many habits at once. Deliberately
// excludes name + the long Atomic-Habits text fields (bulk-setting those would
// just clobber per-habit content).
const BULK_FIELDS = [
  { key: 'status', label: 'Status' },
  { key: 'routine', label: 'Routine' },
  { key: 'cadence', label: 'Cadence' },
  { key: 'dailyOrder', label: 'Daily Routine #' },
  { key: 'age', label: 'Age' },
  { key: 'startDate', label: 'Start Date' },
  { key: 'kpi', label: 'KPI' },
];

// ── Bad habits ───────────────────────────────────────────────────────────────
//
// A habit you are trying NOT to do. Nothing is ever due, so nothing here counts
// toward a badge, a red dot or a reminder — you log an occurrence when it
// happens and an empty day is the win.
//
// That inverts the page's colour language on purpose. Everywhere else a filled
// cell is green because something got done; here a filled cell is red because
// something happened. Using the same green tick for "bit my nails" would read
// as an achievement.
const BAD_MARK = 'done';        // the value stored — "the habit occurred"
const BAD_COLOR = '#dc2626';
const BAD_STRIP_STORAGE_KEY = 'sunday-bad-habits-strip-days';
// Calendar (every day) or Bar chart (slips per day/week/month) — per browser.
const BAD_VIEW_STORAGE_KEY = 'sunday-bad-habits-view';
const BAD_HIDE_EMPTY_STORAGE_KEY = 'sunday-bad-habits-hide-empty';
const BAD_TREND_LINE_STORAGE_KEY = 'sunday-bad-habits-trend-line';
const BAD_LABELS_STORAGE_KEY = 'sunday-bad-habits-labels';

const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/* A bad habit's history as calendar months, newest first, with how many times
   it happened in each. Every day in the window is still a click to log or
   unlog. ⚠️ MIRRORS the phone's BadMonthGrid in HabitsScreen.tsx. */
function BadMonthGrid({ months: allMonths, isOn, lookOf, isUntracked = () => false, hideEmpty = false, todayKey, onToggle }) {
  // Hide empty: keep months with a slip, and always the current one (where
  // today's cell is).
  const months = hideEmpty
    ? allMonths.filter(mo => mo.weeks.some(w => w.some(k => k && (k === todayKey || isOn(k)))))
    : allMonths;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: '0.9rem 1.2rem' }}>
      {months.map(mo => {
        const days = mo.weeks.flat().filter(Boolean);
        const slips = days.filter(k => isOn(k)).length;
        // A month you didn't track at all says so, rather than "clean".
        const notTracked = slips === 0 && days.length > 0 && days.every(k => isUntracked(k));
        return (
          <div key={mo.key} data-month={mo.key}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--color-text, #0f172a)' }}>{mo.label}</span>
              <span style={{ fontSize: '0.72rem', fontWeight: 700, color: slips ? BAD_COLOR : notTracked ? BAD_UNTRACKED.color : '#15803d' }}>
                {notTracked ? 'not tracked' : slips === 0 ? 'clean' : `${slips} ${slips === 1 ? 'time' : 'times'}`}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 3 }}>
              {WEEKDAY_INITIALS.map((d, i) => (
                <span key={i} style={{ textAlign: 'center', fontSize: '0.58rem', fontWeight: 600, color: 'var(--color-text-muted, #94a3b8)' }}>{d}</span>
              ))}
              {mo.weeks.flat().map((key, i) => {
                if (!key) return <span key={i} />;
                const on = isOn(key);
                const off = !on && isUntracked(key);
                const look = on ? null : off ? { ...BAD_UNTRACKED, borderStyle: 'solid', title: ' — not tracked' } : lookOf ? lookOf(key) : null;
                const d = dateOfDayKey(key);
                const isToday = key === todayKey;
                return (
                  <button
                    key={key}
                    type="button"
                    data-record={look?.kind === 'record' ? 'true' : undefined}
                    data-second={look?.kind === 'second' ? 'true' : undefined}
                    data-untracked={off ? 'true' : undefined}
                    title={`${d ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : key}${on ? ' — logged' : look ? look.title : ''}`}
                    onClick={() => onToggle(key, on)}
                    style={{
                      height: 26, borderRadius: 6, cursor: 'pointer', padding: 0,
                      border: isToday ? `2px ${look?.borderStyle || 'solid'} ${on ? BAD_COLOR : look ? look.border : 'var(--color-text-muted, #94a3b8)'}` : `1px ${look?.borderStyle || 'solid'} ${look ? look.border : 'var(--color-border, #e2e8f0)'}`,
                      background: on ? BAD_COLOR : look ? look.background : 'var(--color-surface, #fff)',
                      color: on ? '#fff' : look ? look.color : 'var(--color-text-muted, #94a3b8)',
                      fontSize: '0.66rem', fontWeight: 700,
                    }}
                  >{d ? d.getDate() : '?'}</button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * "Didn't track": the stretches of time a bad habit wasn't being logged, so
 * they read as gaps rather than clean days. Saved on the habit as
 * `untracked: [{ from, to }]`.
 */
function BadUntrackedEditor({ ranges, todayKey, onSave, onClose }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to);
  const fmt = (k) => {
    const d = dateOfDayKey(k);
    return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : k;
  };
  const days = (r) => Math.round((dateOfDayKey(r.to) - dateOfDayKey(r.from)) / 86400000) + 1;
  const input = { padding: '0.25rem 0.4rem', borderRadius: 6, border: '1px solid var(--color-border, #e2e8f0)', font: 'inherit', fontSize: '0.8rem' };
  return (
    <div data-untracked-editor style={{ marginBottom: '0.8rem', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10, padding: '0.75rem' }}>
      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-secondary, #475569)', marginBottom: 4 }}>Periods you didn't track</div>
      <p style={{ margin: '0 0 0.6rem', fontSize: '0.78rem', color: 'var(--color-text-muted, #64748b)', lineHeight: 1.45 }}>
        These days show as &quot;not tracked&quot; instead of clean, and don't count toward streaks, clean days or the weekly average.
      </p>
      {ranges.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 0.6rem', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {ranges.map(r => (
            <li key={r.from} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.8rem' }}>
              <span aria-hidden="true" style={{ width: 14, height: 14, borderRadius: 3, background: BAD_UNTRACKED.background, border: `1px solid ${BAD_UNTRACKED.border}` }} />
              <span>{fmt(r.from)} – {fmt(r.to)}</span>
              <span style={{ color: 'var(--color-text-muted, #64748b)' }}>({days(r)} {days(r) === 1 ? 'day' : 'days'})</span>
              <button
                type="button"
                aria-label={`Remove ${fmt(r.from)} – ${fmt(r.to)}`}
                onClick={() => onSave(ranges.filter(x => x !== r))}
                style={{ border: 'none', background: 'none', cursor: 'pointer', color: BAD_COLOR, fontSize: '0.8rem', fontWeight: 700 }}
              >Remove</button>
            </li>
          ))}
        </ul>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: '0.8rem' }}>
        From <input type="date" aria-label="Not tracked from" value={from} max={todayKey} onChange={e => setFrom(e.target.value)} style={input} />
        to <input type="date" aria-label="Not tracked to" value={to} max={todayKey} onChange={e => setTo(e.target.value)} style={input} />
        <button
          type="button"
          disabled={!valid}
          onClick={() => { onSave([...ranges, { from, to }]); setFrom(''); setTo(''); }}
          style={{ ...primaryBtn, padding: '0.3rem 0.8rem', fontSize: '0.8rem', opacity: valid ? 1 : 0.45, cursor: valid ? 'pointer' : 'default' }}
        >Add</button>
        <button type="button" onClick={onClose} style={{ ...ghostBtn, padding: '0.3rem 0.8rem', fontSize: '0.8rem', marginLeft: 'auto' }}>Done</button>
      </div>
    </div>
  );
}

function BadHabitRow({ habit, habitLog, stripKeys, historyMonths, view, hideEmpty = false, trendLine = false, labels = false, todayKey, onCycleMark, onOpen, onUpdate, onImport, expanded, onToggle }) {
  // "Didn't track" ranges, saved on the habit — see normalizeUntracked.
  const untracked = useMemo(() => normalizeUntracked(habit.untracked), [habit.untracked]);
  const [untrackedOpen, setUntrackedOpen] = useState(false);
  const stats = useMemo(
    () => badHabitStats(habit.id, habitLog, dateOfDayKey(todayKey) || new Date()),
    [habit.id, habitLog, todayKey],
  );
  const longest = useMemo(
    () => badLongestStreak(habit.id, habitLog, dateOfDayKey(todayKey) || new Date(), habit.startDate, untracked),
    [habit.id, habitLog, todayKey, habit.startDate, untracked],
  );
  // The runner-up run, drawn silver and dashed beside the gold record.
  const second = useMemo(
    () => badSecondStreak(habit.id, habitLog, dateOfDayKey(todayKey) || new Date(), habit.startDate, untracked),
    [habit.id, habitLog, todayKey, habit.startDate, untracked],
  );
  const offLook = { ...BAD_UNTRACKED, borderStyle: 'solid', title: ' — not tracked', kind: 'untracked' };
  const lookOf = (key) => (isUntrackedDay(untracked, key) ? offLook : streakCellLook(longest, second, key));
  // Bar chart view: slips over the tab's History window, bucketed the same
  // way as the trend in the panel below (daily → weekly → monthly).
  const barTrend = useMemo(
    () => (view === 'bars'
      ? badHabitTrend(habit.id, habitLog, { fromKey: stripKeys[0], bucket: 'month' }, dateOfDayKey(todayKey) || new Date(), untracked)
      : null),
    [view, habit.id, habitLog, stripKeys, todayKey, untracked],
  );
  // Only the slip mark counts — other machinery (a PTO range stamping Skip)
  // writes to these same cells, and those days are not slips.
  const marked = (key) => (habitLog[key] || {})[habit.id] === BAD_MARK;
  // "Import" on the card opens the paste box above the calendar; the summary
  // of what was written stays beside the button until the next import.
  const [importOpen, setImportOpen] = useState(false);
  const [importDone, setImportDone] = useState(null);

  return (
    <div style={{ border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 12, padding: '0.85rem 1rem', marginBottom: '0.75rem', background: 'var(--color-surface, #fff)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: '0.7rem' }}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          title={expanded ? 'Hide the trend' : 'Pick a time range and see the trend'}
          style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', font: 'inherit', fontWeight: 700, fontSize: '0.98rem', color: 'var(--color-text, #0f172a)', display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted, #94a3b8)', display: 'inline-block', transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>▶</span>
          {habit.name || 'Untitled'}
        </button>
        <button
          type="button"
          onClick={() => onOpen(habit.id)}
          title="Edit this habit"
          style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '0.74rem', color: 'var(--color-text-muted, #64748b)', textDecoration: 'underline' }}
        >
          Edit
        </button>
        <span style={{
          fontSize: '0.72rem', fontWeight: 700, padding: '0.12rem 0.5rem', borderRadius: 999,
          color: stats.daysClean === 0 ? BAD_COLOR : '#15803d',
          background: stats.daysClean === 0 ? '#fee2e2' : '#dcfce7',
        }}>
          {cleanLabel(stats)}
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          {importDone && <span data-bad-import-done style={{ fontSize: '0.74rem', color: 'var(--color-text-muted, #64748b)' }}>{importDone}</span>}
          <button
            type="button"
            onClick={() => { setImportOpen(o => !o); setImportDone(null); }}
            aria-expanded={importOpen}
            title="Paste this habit's history from Excel or Google Sheets"
            style={{
              border: '1px solid var(--color-border, #e2e8f0)', background: 'var(--color-surface, #fff)',
              color: 'var(--color-text-muted, #64748b)', borderRadius: 999, padding: '0.35rem 0.85rem',
              cursor: 'pointer', fontSize: '0.8rem', fontWeight: 700,
            }}
          >
            Import from Excel
          </button>
          <button
            type="button"
            onClick={() => setUntrackedOpen(o => !o)}
            aria-expanded={untrackedOpen}
            title="Mark a stretch of time you weren't tracking this habit"
            style={{
              border: '1px solid var(--color-border, #e2e8f0)', background: 'var(--color-surface, #fff)',
              color: 'var(--color-text-muted, #64748b)', borderRadius: 999, padding: '0.35rem 0.85rem',
              cursor: 'pointer', fontSize: '0.8rem', fontWeight: 700,
            }}
          >
            Didn't track{untracked.length ? ` (${untracked.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => onCycleMark(habit.id, todayKey, marked(todayKey) ? null : BAD_MARK)}
            style={{
              border: `1px solid ${marked(todayKey) ? BAD_COLOR : 'var(--color-border, #e2e8f0)'}`,
              background: marked(todayKey) ? BAD_COLOR : 'var(--color-surface, #fff)',
              color: marked(todayKey) ? '#fff' : 'var(--color-text-muted, #64748b)',
              borderRadius: 999, padding: '0.35rem 0.85rem', cursor: 'pointer',
              fontSize: '0.8rem', fontWeight: 700,
            }}
          >
            {marked(todayKey) ? '✓ Logged today' : 'It happened'}
          </button>
        </div>
      </div>

      {untrackedOpen && (
        <BadUntrackedEditor
          ranges={untracked}
          todayKey={todayKey}
          onSave={next => onUpdate(habit.id, { untracked: normalizeUntracked(next) })}
          onClose={() => setUntrackedOpen(false)}
        />
      )}
      {importOpen && (
        <BadHistoryImport
          habit={habit}
          habitLog={habitLog}
          todayKey={todayKey}
          onImport={(slips, clears, startDate) => {
            onImport(habit.id, slips, clears);
            if (startDate) onUpdate(habit.id, { startDate });
          }}
          onClose={(msg) => { setImportOpen(false); setImportDone(msg); }}
        />
      )}

      {/* The chosen history. Click any day to log or unlog it — a slip is often
          remembered later in the evening, or the next morning. 90 days and up
          is drawn as months; anything shorter as one strip. */}
      {barTrend ? (
        <div>
          <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted, #64748b)', marginBottom: 4 }}>
            {{ day: 'Per day', week: 'Per week', month: 'Per month', year: 'Per year' }[barTrend.unit]}
            {' · '}<strong style={{ color: 'var(--color-text, #0f172a)' }}>{barTrend.total}</strong> {barTrend.total === 1 ? 'time' : 'times'} in this range
          </div>
          <BadTrendChart trend={barTrend} height={150} hideEmpty={hideEmpty} trendLine={trendLine} labels={labels} />
        </div>
      ) : historyMonths ? (
        <BadMonthGrid
          months={historyMonths}
          isOn={marked}
          lookOf={lookOf}
          isUntracked={key => isUntrackedDay(untracked, key)}
          hideEmpty={hideEmpty}
          todayKey={todayKey}
          onToggle={(key, on) => onCycleMark(habit.id, key, on ? null : BAD_MARK)}
        />
      ) : (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {stripKeys.map(key => {
            const on = marked(key);
            const look = on ? null : lookOf(key);
            const d = dateOfDayKey(key);
            const isToday = key === todayKey;
            return (
              <button
                key={key}
                type="button"
                data-record={look?.kind === 'record' ? 'true' : undefined}
                data-second={look?.kind === 'second' ? 'true' : undefined}
                data-untracked={look?.kind === 'untracked' ? 'true' : undefined}
                title={`${d ? d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : key}${on ? ' — logged' : look ? look.title : ''}`}
                onClick={() => onCycleMark(habit.id, key, on ? null : BAD_MARK)}
                style={{
                  width: 34, height: 40, borderRadius: 8, cursor: 'pointer',
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1,
                  border: isToday ? `2px ${look?.borderStyle || 'solid'} ${on ? BAD_COLOR : look ? look.border : 'var(--color-text-muted, #94a3b8)'}` : `1px ${look?.borderStyle || 'solid'} ${look ? look.border : 'var(--color-border, #e2e8f0)'}`,
                  background: on ? BAD_COLOR : look ? look.background : 'var(--color-surface, #fff)',
                  color: on ? '#fff' : look ? look.color : 'var(--color-text-muted, #94a3b8)',
                  fontSize: '0.7rem', fontWeight: 700,
                }}
              >
                <span style={{ fontSize: '0.58rem', fontWeight: 600, opacity: 0.85 }}>
                  {d ? ['S', 'M', 'T', 'W', 'T', 'F', 'S'][d.getDay()] : ''}
                </span>
                <span>{d ? d.getDate() : '?'}</span>
              </button>
            );
          })}
        </div>
      )}

      <div style={{ marginTop: '0.6rem', fontSize: '0.76rem', color: 'var(--color-text-muted, #64748b)', display: 'flex', gap: '0.9rem', flexWrap: 'wrap' }}>
        <span><strong style={{ color: 'var(--color-text, #0f172a)' }}>{stats.thisWeek}</strong> this week</span>
        <span><strong style={{ color: 'var(--color-text, #0f172a)' }}>{stats.thisMonth}</strong> this month</span>
        <span><strong style={{ color: 'var(--color-text, #0f172a)' }}>{stats.last30}</strong> in 30 days</span>
        <span><strong style={{ color: 'var(--color-text, #0f172a)' }}>{stats.total}</strong> all time</span>
        {longest !== null && (
          <span title={longest.fromKey ? `${longest.fromKey} to ${longest.toKey} — shown in gold` : undefined}>
            {longest.fromKey && (
              <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, marginRight: 5, verticalAlign: '-1px', background: BAD_GOLD.background, border: `1px solid ${BAD_GOLD.border}` }} />
            )}
            <strong style={{ color: 'var(--color-text, #0f172a)' }}>{longest.days}</strong> {longest.days === 1 ? 'day' : 'days'} longest streak
            {longest.fromKey ? ` (${streakRangeLabel(longest, todayKey)})` : ''}
          </span>
        )}
        {second && (
          <span data-second-stat="true" title={`${second.fromKey} to ${second.toKey} — shown in silver`} style={{ fontStyle: 'italic' }}>
            <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, marginRight: 5, verticalAlign: '-1px', background: BAD_SILVER.background, border: `1px dashed ${BAD_SILVER.border}` }} />
            <strong style={{ color: BAD_SILVER.color }}>{second.days}</strong> {second.days === 1 ? 'day' : 'days'} 2nd best streak
            {` (${streakRangeLabel(second, todayKey)})`}
          </span>
        )}
      </div>

      {expanded && (
        <BadHabitDetail
          habit={habit}
          habitLog={habitLog}
          todayKey={todayKey}
          onCycleMark={onCycleMark}
          onSaveRange={badRange => onUpdate(habit.id, { badRange })}
          untracked={untracked}
        />
      )}
    </div>
  );
}

/**
 * Current tab: the habits you are focused on, grouped by the three focus
 * statuses (FOCUS_STATUSES). Log this period, change the status, or open the
 * habit — everything else lives in its usual place.
 */
/** A focus habit that has cleared the Automatically bar (Must Track never does). */
function readyForAutomatic(h, habitLog) {
  const p = autoPromoteProgress(h, habitLog);
  return p.earned && !p.blockedByStatus;
}

/**
 * What puts the red number on the Current tab (one per item below):
 *   - nothing in "Working on now", or nothing in "Refreshing" — always have one
 *     of each on the go;
 *   - a habit on the tab that has earned the Automatically status and hasn't
 *     been asked about yet. One you've already answered (kept tracking it, or
 *     moved it back) still shows "Ready" on its row but doesn't re-raise the
 *     dot, or it would nag forever about a decision you've made.
 */
function currentTabAlerts(habits, habitLog) {
  const has = status => habits.some(h => (h.status || '').trim() === status);
  const ready = habits.filter(h =>
    FOCUS_STATUSES.some(f => f.status === (h.status || '').trim())
    && readyForAutomatic(h, habitLog)
    && !autoPromoteProgress(h, habitLog).settled);
  const reasons = [];
  if (!has(CURRENT_STATUS)) reasons.push('No habits in Working on now');
  if (!has(REFRESHING_STATUS)) reasons.push('No habits in Refreshing');
  if (ready.length) reasons.push(`${ready.length} ready for Automatic`);
  // The tab's red number: one per thing to sort out — each empty group, plus
  // each habit waiting on the Automatic question.
  const count = (has(CURRENT_STATUS) ? 0 : 1) + (has(REFRESHING_STATUS) ? 0 : 1) + ready.length;
  return { dot: reasons.length > 0, count, reasons, readyIds: new Set(ready.map(h => h.id)) };
}

const redDot = { width: 8, height: 8, borderRadius: 999, background: '#dc2626', display: 'inline-block', flexShrink: 0 };

/**
 * "N days to Automatic" for one row — the same rule and rolling-window walk
 * the Routines popup's "Progress to Automatically" uses (autoPromoteEta).
 */
function AutoCountdown({ habit, habitLog, alerting, onMakeAutomatic }) {
  const muted = { fontSize: '0.76rem', color: '#94a3b8', whiteSpace: 'nowrap' };
  if ((habit.status || '').trim() === MUST_TRACK_STATUS) {
    return <span style={muted} title="Must Track habits are never made automatic">Always tracked</span>;
  }
  const p = autoPromoteProgress(habit, habitLog);
  if (!p.daily) {
    return <span style={muted} title="Only daily habits can earn the Automatically status">Daily habits only</span>;
  }
  if (readyForAutomatic(habit, habitLog)) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
        {alerting && <span style={redDot} />}
        <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#16a34a' }}>Ready for Automatic</span>
        <button
          type="button"
          onClick={() => onMakeAutomatic(habit.id)}
          style={{ border: '1px solid #16a34a', background: '#f0fdf4', color: '#166534', borderRadius: 999, padding: '0.2rem 0.6rem', cursor: 'pointer', fontSize: '0.74rem', fontWeight: 700 }}
        >
          Make automatic
        </button>
      </span>
    );
  }
  const eta = autoPromoteEta(habit, habitLog);
  if (!eta) return <span style={muted}>—</span>;
  const n = eta.completions;
  const when = eta.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return (
    <span
      title={`Log it every tracked day and it qualifies on ${when}. Now ${Math.round(p.rate)}% of the last ${p.total} logged days — needs more than ${AUTO_PROMOTE_PCT}%.`}
      style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-text-secondary, #475569)', whiteSpace: 'nowrap' }}
    >
      <strong style={{ color: 'var(--color-text, #0f172a)' }}>{n}</strong> {n === 1 ? 'day' : 'days'} to Automatic
    </span>
  );
}

/**
 * Under a rotation habit on the Current tab: when it goes back to Automatic,
 * and which Auto Review habit the rotation sends out in its place (refreshQueue's
 * #1) — the same one whether it runs its course or you make it automatic early.
 */
function RefreshCountdown({ habit, next, onOpen }) {
  const back = refreshReturnKey(habit);
  const backDate = dateOfDayKey(back);
  const today = dateOfDayKey(dayKey(new Date()));
  const left = backDate && today ? Math.max(0, Math.round((backDate - today) / 86400000)) : null;
  return (
    <div
      title={`Pulled back from Auto Review on ${shortDateOfKey(habit.refreshStartedAt)} for a ${REFRESH_DAYS}-day refresh`}
      style={{ fontSize: '0.74rem', color: STATUS_COLOR[REFRESHING_STATUS], fontWeight: 600, marginTop: 2 }}
    >
      🔁 Refreshing from Auto Review · back to Automatic {shortDateOfKey(back)}{left != null ? ` (${left} ${left === 1 ? 'day' : 'days'} left)` : ''}
      <div style={{ color: 'var(--color-text-muted, #64748b)', fontWeight: 500, marginTop: 1 }}>
        {next ? (
          <>
            Next up when this goes automatic:{' '}
            <button
              type="button"
              onClick={() => onOpen?.(next.id)}
              title="Open this habit"
              style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', font: 'inherit', fontWeight: 700, color: 'var(--color-text, #0f172a)' }}
            >
              {next.name || 'Untitled'}
            </button>
          </>
        ) : 'Nothing else on Auto Review is waiting for a refresh.'}
      </div>
    </div>
  );
}

// Working on now, split by routine. Building more than one habit in the same
// routine at once is how both of them stall, so a routine holding two or more
// gets a warning above its habits.
function currentRoutineGroups(habits) {
  return groupByRoutine(habits);
}

function CurrentByRoutine({ habits, renderList }) {
  const groups = currentRoutineGroups(habits);
  return (
    <div style={{ marginLeft: 18 }}>
      {groups.map(([routine, list]) => (
        <div key={routine || '-'} style={{ marginBottom: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, margin: '0 0 0.3rem' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-secondary, #475569)' }}>
              {routine || 'No routine'}
            </span>
            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted, #64748b)' }}>{list.length}</span>
          </div>
          {list.length >= 2 && (
            <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 0.35rem', padding: '0.4rem 0.65rem', borderRadius: 8, background: '#fef3c7', border: '1px solid #fcd34d', color: '#92400e', fontSize: '0.8rem', fontWeight: 600 }}>
              ⚠ {list.length} habits in {routine || 'No routine'} — work on one per routine at a time.
            </div>
          )}
          {renderList(list)}
        </div>
      ))}
    </div>
  );
}

function CurrentView({ habits, habitLog, onUpdate, onCycleMark, onOpen, onMakeAutomatic }) {
  const groups = FOCUS_STATUSES.map(g => ({
    ...g,
    habits: habits
      .filter(h => (h.status || '').trim() === g.status)
      .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
  }));
  const alerts = currentTabAlerts(habits, habitLog);
  // The Auto Review habit that goes out next, shown under the rotation habit.
  const nextRefresh = refreshQueue(habits, dayKey(new Date()))[0] || null;
  // Groups folded down to their header. Must Track starts folded — those never
  // change, so they'd only push the habits you're working on down the page.
  // Mirrors PrepDay's CurrentView.
  const [collapsed, setCollapsed] = useState(() => new Set([MUST_TRACK_STATUS]));
  const toggleGroup = status => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(status)) next.delete(status); else next.add(status);
    return next;
  });

  // One bordered card of rows. Working on now draws one per routine; the
  // other two groups draw a single card.
  const renderList = (list) => (
    <div style={{ border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 12, overflow: 'hidden', background: 'var(--color-surface, #fff)' }}>
      {list.map((h, i) => {
        const key = habitPeriodKey(h);
        const mark = (habitLog[key] || {})[h.id];
        const isDone = mark === 'done' || mark === 'exceeded';
        const kpi = habitKpi(h, habitLog);
        const routine = (h.routine || '').trim();
        const period = periodHint(h.cadence).toLowerCase();
        return (
          <div
            key={h.id}
            style={{
              display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
              padding: '0.65rem 0.9rem',
              borderTop: i === 0 ? 'none' : '1px solid var(--color-border, #e2e8f0)',
            }}
          >
            <div style={{ flex: '1 1 220px', minWidth: 0 }}>
              <button
                type="button"
                onClick={() => onOpen(h.id)}
                title="Open this habit"
                style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', font: 'inherit', fontWeight: 650, fontSize: '0.93rem', color: 'var(--color-text, #0f172a)', textAlign: 'left' }}
              >
                {h.name || 'Untitled'}
              </button>
              <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted, #64748b)', marginTop: 1 }}>
                {cadenceCanon(h.cadence)}{routine ? ` · ${routine}` : ''}
              </div>
              {isRefreshRotation(h) && <RefreshCountdown habit={h} next={nextRefresh} onOpen={onOpen} />}
            </div>
            <AutoCountdown habit={h} habitLog={habitLog} alerting={alerts.readyIds.has(h.id)} onMakeAutomatic={onMakeAutomatic} />
            <span
              title={`Completion over the ${habitWindowLabel(h.cadence)}`}
              style={{ fontSize: '0.82rem', fontWeight: 700, minWidth: 44, textAlign: 'right', color: kpi == null ? '#94a3b8' : 'var(--color-text, #0f172a)' }}
            >
              {kpi == null ? '—' : `${kpi}%`}
            </span>
            <button
              type="button"
              onClick={() => onCycleMark(h.id, key, isDone ? null : 'done')}
              title={isDone ? 'Logged — click to clear' : `Mark ${period} as done`}
              style={{
                border: `1px solid ${isDone ? MARK_META.done.color : 'var(--color-border, #e2e8f0)'}`,
                background: isDone ? MARK_META.done.color : 'var(--color-surface, #fff)',
                color: isDone ? '#fff' : 'var(--color-text-muted, #64748b)',
                borderRadius: 999, padding: '0.3rem 0.8rem', cursor: 'pointer',
                fontSize: '0.78rem', fontWeight: 700, whiteSpace: 'nowrap',
              }}
            >
              {isDone ? `✓ Done ${period}` : mark ? (MARK_META[mark]?.label || mark) : `Did it ${period}`}
            </button>
            <StatusSelect value={h.status} onChange={v => onUpdate(h.id, { status: v })} />
          </div>
        );
      })}
    </div>
  );

  return (
    <div>
      {groups.map(g => {
        const folded = collapsed.has(g.status);
        return (
        <div key={g.status} style={{ marginBottom: '1.4rem' }}>
          <button
            type="button"
            onClick={() => toggleGroup(g.status)}
            aria-expanded={!folded}
            style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: '0.15rem', padding: 0, border: 'none', background: 'none', cursor: 'pointer', color: 'inherit', font: 'inherit', textAlign: 'left' }}
          >
            <span style={{ width: 10, fontSize: '0.8rem', color: 'var(--color-text-muted, #64748b)' }}>{folded ? '▸' : '▾'}</span>
            <span style={{ width: 10, height: 10, borderRadius: 999, background: STATUS_COLOR[g.status] }} />
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>{g.title}</h3>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted, #64748b)' }}>{g.habits.length}</span>
          </button>
          {!folded && !g.blurb && <div style={{ height: '0.45rem' }} />}
          {!folded && g.blurb && <p style={{ margin: '0 0 0.55rem 36px', fontSize: '0.8rem', color: 'var(--color-text-muted, #64748b)' }}>{g.blurb}</p>}
          {folded ? null : g.habits.length === 0 ? (
            g.status === MUST_TRACK_STATUS ? (
              <div style={{ marginLeft: 18, fontSize: '0.8rem', color: '#94a3b8' }}>None right now.</div>
            ) : (
              <div style={{ marginLeft: 18, display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', color: '#b91c1c' }}>
                <span style={redDot} />
                None right now — set a habit’s status to <strong>{g.status}</strong> to pick one.
              </div>
            )
          ) : g.status === CURRENT_STATUS ? (
            <CurrentByRoutine habits={g.habits} renderList={renderList} />
          ) : (
            renderList(g.habits)
          )}
        </div>
        );
      })}
    </div>
  );
}

function BadHabitsView({ habits, habitLog, onCycleMark, onOpen, onUpdate, onImport, onAdd }) {
  // Recomputed only when the calendar day turns over, not on every render.
  const todayKey = dayKeyOf(new Date());
  // Which rows are open — per browser, so the panel you were looking at is
  // still open next visit. The time range itself is saved on the habit.
  const [openIds, setOpenIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('sunday-bad-habits-open') || '[]')); } catch { return new Set(); }
  });
  const toggleOpen = (id) => setOpenIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    try { localStorage.setItem('sunday-bad-habits-open', JSON.stringify([...next])); } catch { /* per-browser nicety only */ }
    return next;
  });
  // How far back each card's history reaches — one choice for the tab, kept
  // per browser (a way of looking, not habit data, so it isn't synced).
  const [stripDays, setStripDays] = useState(() => {
    try {
      const raw = localStorage.getItem(BAD_STRIP_STORAGE_KEY);
      const n = raw == null || raw === '' ? NaN : Number(raw); // nothing saved isn't "All" (0)
      return BAD_STRIP_CHOICES.some(c => c.days === n) ? n : BAD_STRIP_DEFAULT_DAYS;
    } catch { return BAD_STRIP_DEFAULT_DAYS; }
  });
  const pickStripDays = (n) => {
    setStripDays(n);
    try { localStorage.setItem(BAD_STRIP_STORAGE_KEY, String(n)); } catch { /* per-browser nicety only */ }
  };
  // Calendar or bar chart, for every card at once — per browser, like the range.
  const [view, setView] = useState(() => {
    try { return localStorage.getItem(BAD_VIEW_STORAGE_KEY) === 'bars' ? 'bars' : 'calendar'; } catch { return 'calendar'; }
  });
  // "Hide empty": drop months (calendar) and bars (charts) with nothing logged,
  // so a long history of gaps collapses to the stretches that have slips.
  const [hideEmpty, setHideEmpty] = useState(() => {
    try { return localStorage.getItem(BAD_HIDE_EMPTY_STORAGE_KEY) === '1'; } catch { return false; }
  });
  const toggleHideEmpty = () => setHideEmpty(h => {
    try { localStorage.setItem(BAD_HIDE_EMPTY_STORAGE_KEY, h ? '0' : '1'); } catch { /* per-browser nicety only */ }
    return !h;
  });
  // Chart options — per browser, like the view.
  const [trendLine, setTrendLine] = useState(() => { try { return localStorage.getItem(BAD_TREND_LINE_STORAGE_KEY) === '1'; } catch { return false; } });
  const [labels, setLabels] = useState(() => { try { return localStorage.getItem(BAD_LABELS_STORAGE_KEY) === '1'; } catch { return false; } });
  const flip = (setter, storageKey) => setter(v => {
    try { localStorage.setItem(storageKey, v ? '0' : '1'); } catch { /* per-browser nicety only */ }
    return !v;
  });
  const pickView = (v) => {
    setView(v);
    try { localStorage.setItem(BAD_VIEW_STORAGE_KEY, v); } catch { /* per-browser nicety only */ }
  };
  // "All" reaches back to the earliest history any bad habit has.
  const allDays = useMemo(
    () => badHistoryAllDays(habits, habitLog, dateOfDayKey(todayKey) || new Date()),
    [habits, habitLog, todayKey],
  );
  const spanDays = stripDays === BAD_STRIP_ALL ? allDays : stripDays;
  const stripKeys = useMemo(() => recentDayKeys(spanDays, dateOfDayKey(todayKey) || new Date()), [spanDays, todayKey]);
  const historyMonths = useMemo(
    () => (spanDays >= BAD_MONTHLY_FROM_DAYS ? badHistoryMonths(stripKeys[0], todayKey) : null),
    [spanDays, stripKeys, todayKey],
  );

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: '0.9rem' }}>
        <button type="button" onClick={onAdd} style={{ ...primaryBtn, marginLeft: 'auto' }}>+ Add bad habit</button>
      </div>

      {habits.length > 0 && (
        <div role="group" aria-label="History range" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: '0.75rem' }}>
          <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted, #64748b)', marginRight: 2 }}>History</span>
          {BAD_STRIP_CHOICES.map(c => {
            const on = stripDays === c.days;
            return (
              <button
                key={c.days}
                type="button"
                aria-pressed={on}
                onClick={() => pickStripDays(c.days)}
                style={{
                  border: `1px solid ${on ? '#111' : 'var(--color-border, #e2e8f0)'}`,
                  background: on ? '#111' : 'var(--color-surface, #fff)',
                  color: on ? '#fff' : 'var(--color-text, #0f172a)',
                  borderRadius: 999, padding: '0.2rem 0.65rem', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600,
                }}
              >{c.label}</button>
            );
          })}
          <button
            type="button"
            aria-pressed={hideEmpty}
            onClick={toggleHideEmpty}
            title="Hide months and bars with nothing logged"
            style={{
              marginLeft: 'auto',
              border: `1px solid ${hideEmpty ? '#111' : 'var(--color-border, #e2e8f0)'}`,
              background: hideEmpty ? '#111' : 'var(--color-surface, #fff)',
              color: hideEmpty ? '#fff' : 'var(--color-text, #0f172a)',
              borderRadius: 999, padding: '0.2rem 0.75rem', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600,
            }}
          >Hide empty months</button>
          {[
            ['Trend line', trendLine, () => flip(setTrendLine, BAD_TREND_LINE_STORAGE_KEY), 'Show a straight-line trend through the bars'],
            ['Data labels', labels, () => flip(setLabels, BAD_LABELS_STORAGE_KEY), 'Show the count on top of each bar'],
          ].map(([label, on, toggle, title]) => (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              onClick={toggle}
              title={title}
              style={{
                border: `1px solid ${on ? '#111' : 'var(--color-border, #e2e8f0)'}`,
                background: on ? '#111' : 'var(--color-surface, #fff)',
                color: on ? '#fff' : 'var(--color-text, #0f172a)',
                borderRadius: 999, padding: '0.2rem 0.75rem', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600,
              }}
            >{label}</button>
          ))}
          <span role="group" aria-label="View" style={{ display: 'inline-flex', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 999, overflow: 'hidden' }}>
            {[['calendar', 'Calendar'], ['bars', 'Bar chart']].map(([v, label]) => {
              const on = view === v;
              return (
                <button
                  key={v}
                  type="button"
                  aria-pressed={on}
                  onClick={() => pickView(v)}
                  style={{
                    border: 'none', background: on ? '#111' : 'var(--color-surface, #fff)', color: on ? '#fff' : 'var(--color-text, #0f172a)',
                    padding: '0.2rem 0.75rem', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600,
                  }}
                >{label}</button>
              );
            })}
          </span>
        </div>
      )}

      {habits.length === 0 ? (
        <div style={{ border: '1px dashed var(--color-border, #e2e8f0)', borderRadius: 12, padding: '1.5rem', textAlign: 'center', color: 'var(--color-text-muted, #64748b)', fontSize: '0.88rem' }}>
          No bad habits yet.<br />
          Add one here, or open any existing habit and switch on <strong>Bad habit</strong> in its popup.
        </div>
      ) : (
        habits.map(h => (
          <BadHabitRow
            key={h.id}
            habit={h}
            habitLog={habitLog}
            stripKeys={stripKeys}
            historyMonths={historyMonths}
            view={view}
            hideEmpty={hideEmpty}
            trendLine={trendLine}
            labels={labels}
            todayKey={todayKey}
            onCycleMark={onCycleMark}
            onOpen={onOpen}
            onUpdate={onUpdate}
            onImport={onImport}
            expanded={openIds.has(h.id)}
            onToggle={() => toggleOpen(h.id)}
          />
        ))
      )}
    </div>
  );
}

function HabitsTable({ habits, onUpdate, onDelete, onOpen, onBulkUpdate, onBulkDelete }) {
  const linkedDone = useContext(LinkedDoneContext);
  const statusMenu = useContext(HabitStatusContext).options;
  const [visibleCols, setVisibleCols] = useState(() => {
    try { const raw = localStorage.getItem('sunday-habits-cols'); if (raw) return new Set(JSON.parse(raw)); } catch { /* default below */ }
    return new Set(HABIT_FIELDS.map(f => f.key));
  });
  const [colsOpen, setColsOpen] = useState(false);
  // Filter row is shown by default; remembers the user's last choice.
  const [showFilters, setShowFilters] = useState(() => {
    try { const v = localStorage.getItem('sunday-habits-showfilters'); return v == null ? true : v === '1'; } catch { return true; }
  });
  const [filters, setFilters] = useState({});
  // Click-to-sort, persisted across visits. key=null → default routine
  // grouping. Clicking a header cycles asc → desc → back to default.
  const [sort, setSort] = useState(() => {
    try {
      const p = JSON.parse(localStorage.getItem('sunday-habits-sort'));
      if (p && (p.key === null || typeof p.key === 'string') && (p.dir === 'asc' || p.dir === 'desc')) return p;
    } catch { /* default below */ }
    return { key: null, dir: 'asc' };
  });
  // Bulk edit: a Set of selected habit ids + the field/value to apply.
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkField, setBulkField] = useState('status');
  const [bulkValue, setBulkValue] = useState('');
  // Per-column widths (px), drag-resized from the header. Overrides COL_WIDTH.
  const [colWidths, setColWidths] = useState(() => {
    try { const raw = localStorage.getItem('sunday-habits-colwidths'); if (raw) return JSON.parse(raw) || {}; } catch { /* default below */ }
    return {};
  });
  useEffect(() => {
    try { localStorage.setItem('sunday-habits-colwidths', JSON.stringify(colWidths)); } catch { /* ignore */ }
  }, [colWidths]);
  const widthOf = (key) => colWidths[key] || COL_WIDTH[key] || 120;
  // Drag a header's right edge to resize its column; persists via the effect above.
  function startResize(e, key) {
    e.preventDefault();
    e.stopPropagation(); // don't trigger the header's sort click
    const startX = e.clientX;
    const startW = widthOf(key);
    const onMove = (ev) => setColWidths(prev => ({ ...prev, [key]: Math.max(50, startW + (ev.clientX - startX)) }));
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function toggleCol(key) {
    const wasVisible = visibleCols.has(key);
    setVisibleCols(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      try { localStorage.setItem('sunday-habits-cols', JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
    if (wasVisible) setFilters(prev => { if (!(key in prev)) return prev; const n = { ...prev }; delete n[key]; return n; });
  }
  function setFilter(key, value) {
    setFilters(prev => { const n = { ...prev }; if (value) n[key] = value; else delete n[key]; return n; });
  }
  function toggleSort(key) {
    setSort(prev => {
      let next;
      if (prev.key !== key) next = { key, dir: 'asc' };
      else if (prev.dir === 'asc') next = { key, dir: 'desc' };
      else next = { key: null, dir: 'asc' }; // third click → back to default routine order
      try { localStorage.setItem('sunday-habits-sort', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }
  function toggleShowFilters() {
    setShowFilters(s => {
      const next = !s;
      try { localStorage.setItem('sunday-habits-showfilters', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }

  const cols = HABIT_FIELDS.filter(f => visibleCols.has(f.key));
  // Checkbox col (34) + each field's width + delete col (40). Drives fixed layout.
  const totalWidth = 34 + cols.reduce((s, f) => s + widthOf(f.key), 0) + 40;

  const distinct = useMemo(() => {
    const d = {};
    for (const key of SELECT_FILTER_COLS) {
      d[key] = Array.from(new Set(habits.map(h => (h[key] || '').trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    }
    return d;
  }, [habits]);

  const routineOptions = useMemo(
    () => Array.from(new Set([...DAILY_ROUTINES, ...habits.map(h => (h.routine || '').trim()).filter(Boolean)])),
    [habits],
  );

  const sorted = useMemo(() => {
    const base = [...habits];
    if (!sort.key) return base.sort(compareByRoutine);
    const { key, dir } = sort;
    const mul = dir === 'desc' ? -1 : 1;
    return base.sort((a, b) => {
      const av = (a[key] ?? '').toString().trim();
      const bv = (b[key] ?? '').toString().trim();
      // Blank cells always sink to the bottom, regardless of sort direction.
      if (av === '' && bv === '') return 0;
      if (av === '') return 1;
      if (bv === '') return -1;
      const an = parseFloat(av), bn = parseFloat(bv);
      const bothNum = !isNaN(an) && !isNaN(bn) && /^-?[\d.]/.test(av) && /^-?[\d.]/.test(bv);
      if (bothNum) return (an - bn) * mul;
      return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * mul;
    });
  }, [habits, sort]);
  const filtered = useMemo(() => sorted.filter(h => {
    for (const [k, v] of Object.entries(filters)) {
      if (!v) continue;
      const cell = (h[k] || '').toString().toLowerCase();
      if (SELECT_FILTER_COLS.includes(k)) { if (cell !== v.toLowerCase()) return false; }
      else if (!cell.includes(v.toLowerCase())) return false;
    }
    return true;
  }), [sorted, filters]);

  // --- Selection helpers (operate on the currently filtered rows) ---
  const allSelected = filtered.length > 0 && filtered.every(h => selectedIds.has(h.id));
  const someSelected = filtered.some(h => selectedIds.has(h.id));
  function toggleOne(id) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allSelected) filtered.forEach(h => next.delete(h.id));
      else filtered.forEach(h => next.add(h.id));
      return next;
    });
  }
  function clearSelection() { setSelectedIds(new Set()); }
  function applyBulk() {
    if (selectedIds.size === 0) return;
    onBulkUpdate(selectedIds, bulkField, bulkValue);
  }
  function deleteBulk() {
    if (selectedIds.size === 0) return;
    if (!window.confirm(`Delete ${selectedIds.size} habit${selectedIds.size > 1 ? 's' : ''}? This can't be undone.`)) return;
    onBulkDelete(selectedIds);
    clearSelection();
  }

  // Value control for the bulk bar — a dropdown for status/cadence, a
  // datalist-backed input for routine, a plain input otherwise.
  const bulkValueControl = () => {
    if (bulkField === 'status') {
      return (
        <select value={bulkValue} onChange={e => setBulkValue(e.target.value)} style={bulkCtrl}>
          <option value="">— (clear)</option>
          {statusMenu.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      );
    }
    if (bulkField === 'cadence') {
      return (
        <select value={bulkValue} onChange={e => setBulkValue(e.target.value)} style={bulkCtrl}>
          <option value="">— (clear)</option>
          {CADENCE_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      );
    }
    return (
      <input
        value={bulkValue}
        onChange={e => setBulkValue(e.target.value)}
        list={bulkField === 'routine' ? 'habit-routine-options' : undefined}
        placeholder="new value…"
        style={bulkCtrl}
      />
    );
  };

  const cellInput = (h, f) => {
    const listId = f.key === 'status' ? 'habit-status-options' : f.key === 'routine' ? 'habit-routine-options' : undefined;
    return (
      <input
        value={h[f.key] || ''}
        onChange={e => onUpdate(h.id, f.key, e.target.value)}
        list={listId}
        style={{ width: '100%', minWidth: 0, border: '1px solid transparent', background: 'transparent', borderRadius: 4, padding: '4px 5px', fontSize: '0.8rem', boxSizing: 'border-box' }}
        onFocus={e => { e.target.style.border = '1px solid #cbd5e1'; e.target.style.background = '#fff'; }}
        onBlur={e => { e.target.style.border = '1px solid transparent'; e.target.style.background = 'transparent'; }}
      />
    );
  };

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ position: 'relative' }}>
          <button onClick={() => setColsOpen(o => !o)} style={ghostBtn}>Columns ▾</button>
          {colsOpen && (
            <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, zIndex: 50, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.12)', padding: 8, minWidth: 190 }}>
              {HABIT_FIELDS.map(f => (
                <label key={f.key} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', fontSize: '0.82rem', cursor: 'pointer' }}>
                  <input type="checkbox" checked={visibleCols.has(f.key)} onChange={() => toggleCol(f.key)} />
                  {f.label}
                </label>
              ))}
            </div>
          )}
        </div>
        <button onClick={toggleShowFilters} style={showFilters ? primaryBtn : ghostBtn}>Filter</button>
        {Object.keys(filters).length > 0 && <button onClick={() => setFilters({})} style={ghostBtn}>Clear filters</button>}
        {Object.keys(colWidths).length > 0 && <button onClick={() => setColWidths({})} style={ghostBtn} title="Reset all column widths to default">Reset widths</button>}
        <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{filtered.length} of {habits.length}</span>
      </div>

      {/* Status color legend — matches the row tint / left edge. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 0.9rem', marginBottom: 8 }}>
        {Object.entries(STATUS_COLOR).map(([label, color]) => (
          <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
            <span style={{ width: 10, height: 10, borderRadius: 3, background: color }} />
            {label}
          </span>
        ))}
      </div>

      {/* Bulk-edit bar — appears once any rows are selected. */}
      {selectedIds.size > 0 && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap', background: ACCENT + '12', border: `1px solid ${ACCENT}40`, borderRadius: 8, padding: '0.5rem 0.7rem' }}>
          <strong style={{ fontSize: '0.85rem', color: ACCENT }}>{selectedIds.size} selected</strong>
          <span style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>Set</span>
          <select
            value={bulkField}
            onChange={e => { setBulkField(e.target.value); setBulkValue(''); }}
            style={bulkCtrl}
          >
            {BULK_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
          <span style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>to</span>
          {bulkValueControl()}
          <button onClick={applyBulk} style={primaryBtn}>Apply</button>
          <span style={{ width: 1, height: 22, background: ACCENT + '40' }} />
          <button onClick={deleteBulk} style={{ ...ghostBtn, color: '#dc2626', borderColor: '#fca5a5' }}>Delete</button>
          <button onClick={clearSelection} style={ghostBtn}>Clear selection</button>
        </div>
      )}

      <div style={{ overflowX: 'auto', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10 }}>
        <datalist id="habit-status-options">{statusMenu.map(s => <option key={s} value={s} />)}</datalist>
        <datalist id="habit-routine-options">{routineOptions.map(s => <option key={s} value={s} />)}</datalist>
        <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed', width: totalWidth, minWidth: totalWidth }}>
          <colgroup>
            <col style={{ width: 34 }} />
            {cols.map(f => <col key={f.key} style={{ width: widthOf(f.key) }} />)}
            <col style={{ width: 40 }} />
          </colgroup>
          <thead>
            <tr>
              <th style={{ ...th, width: 34, textAlign: 'center' }}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={el => { if (el) el.indeterminate = someSelected && !allSelected; }}
                  onChange={toggleAll}
                  title="Select all (filtered)"
                />
              </th>
              {cols.map(f => {
                const active = sort.key === f.key;
                return (
                  <th
                    key={f.key}
                    style={{ ...th, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                    onClick={() => toggleSort(f.key)}
                    title="Click to sort — click again to reverse, once more to clear"
                  >
                    {f.label}
                    <span style={{ color: active ? ACCENT : '#cbd5e1', marginLeft: 4 }}>
                      {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
                    </span>
                    <span
                      onMouseDown={e => startResize(e, f.key)}
                      onClick={e => e.stopPropagation()}
                      title="Drag to resize this column"
                      style={{ position: 'absolute', top: 0, right: 0, height: '100%', width: 8, cursor: 'col-resize' }}
                    />
                  </th>
                );
              })}
              <th style={th} />
            </tr>
            {showFilters && (
              <tr>
                <th style={{ ...th, background: '#fff', position: 'static' }} />
                {cols.map(f => (
                  <th key={f.key} style={{ ...th, background: '#fff', position: 'static', padding: '2px 4px' }}>
                    {SELECT_FILTER_COLS.includes(f.key) ? (
                      <select value={filters[f.key] || ''} onChange={e => setFilter(f.key, e.target.value)} style={filterCtrl}>
                        <option value="">All</option>
                        {distinct[f.key].map(v => <option key={v} value={v}>{v}</option>)}
                      </select>
                    ) : (
                      <input value={filters[f.key] || ''} onChange={e => setFilter(f.key, e.target.value)} placeholder="filter…" style={filterCtrl} />
                    )}
                  </th>
                ))}
                <th style={{ ...th, background: '#fff', position: 'static' }} />
              </tr>
            )}
          </thead>
          <tbody>
            {filtered.map(h => {
              const isSel = selectedIds.has(h.id);
              const sc = statusColor(h.status);
              return (
              <tr key={h.id} style={{ borderTop: '1px solid #eef2f6', background: isSel ? ACCENT + '0d' : (sc ? sc + '12' : undefined) }}>
                <td style={{ ...td, textAlign: 'center', borderLeft: `3px solid ${sc || 'transparent'}` }}>
                  <input type="checkbox" checked={isSel} onChange={() => toggleOne(h.id)} />
                </td>
                {cols.map(f => (
                  <td key={f.key} style={td}>
                    {f.key === 'name' ? (
                      <button onClick={() => onOpen(h.id)} title="Open habit" style={nameBtn}>
                        <span>{h.name || <em style={{ color: '#aaa' }}>untitled</em>}</span>
                        {(h.cadence || '').trim() && <span style={cadenceTag}>{h.cadence}</span>}
                        {hasChecklist(h) && (() => {
                          const cp = checklistProgress(h, habitPeriodKey(h), linkedDone);
                          return <span style={{ ...routineTag, marginLeft: 'auto' }} title="Checklist progress this period">☑ {cp.done}/{cp.total}</span>;
                        })()}
                      </button>
                    ) : cellInput(h, f)}
                  </td>
                ))}
                <td style={td}>
                  <button onClick={() => onDelete(h.id)} title="Delete" style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '1rem', padding: '0 6px' }}>×</button>
                </td>
              </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={cols.length + 2} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--color-text-muted)' }}>{habits.length === 0 ? 'No habits yet — add one or paste from your sheet.' : 'No habits match the filters.'}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Checklist inside the habit popup (see utils/habitChecklist). Items live on
// the habit (`checklist`); what's ticked lives in `checklistDone` for ONE period
// key, so the list resets itself when the period rolls over. Ticking the last
// item marks the period Did it; un-ticking takes a Did it back off. Every write
// goes through onUpdate (the same per-habit, offline-queued path as the rest of
// the popup) and onSetMark (setMarkForKey → queueMark).
//
// An item can be LINKED to another habit (item.habitId), both ways: ticking it
// marks that habit Did it for ITS current period (un-ticking takes that Did it
// back off), and the box shows ticked whenever that habit is done, wherever it
// was marked — the same cell the mobile app reads and writes. Any item can be
// linked or unlinked from the 🔗 menu on its row.
// The 🔗 on each checklist row: link the item to a habit, switch it to another,
// or unlink it. A native <select> so it works the same with a keyboard and on a
// phone; it always shows just the icon, and the choice is acted on at once.
function ItemLinkMenu({ item, linked, options, onLink }) {
  const isLinked = !!item.habitId;
  return (
    <select
      data-testid="checklist-item-link"
      value=""
      onChange={e => {
        const v = e.target.value;
        if (v === '__unlink') onLink(null);
        else if (v) onLink(v);
      }}
      aria-label={isLinked ? `Linked to ${linked?.name || 'a deleted habit'} — change or unlink` : `Link "${item.text}" to a habit`}
      title={isLinked ? `Linked to "${linked?.name || 'a deleted habit'}" both ways — click to change or unlink` : 'Link to a habit: ticking it marks that habit done, and marking that habit done ticks it'}
      style={{
        flex: '0 0 auto', width: 30, padding: '2px 0', border: '1px solid transparent', borderRadius: 6,
        background: isLinked ? ACCENT + '14' : 'none', color: isLinked ? ACCENT : 'var(--color-text-muted, #94a3b8)',
        fontSize: '0.8rem', cursor: 'pointer', textAlign: 'center', appearance: 'none', WebkitAppearance: 'none', fontFamily: 'inherit',
        opacity: isLinked ? 1 : 0.7,
      }}
    >
      <option value="">🔗</option>
      {isLinked && <option value="__unlink">Unlink{linked ? ` from ${linked.name}` : ''}</option>}
      {options.length > 0 && (
        <optgroup label={isLinked ? 'Link to another habit' : 'Link to a habit'}>
          {options.filter(o => o.id !== item.habitId).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </optgroup>
      )}
    </select>
  );
}

function HabitChecklistSection({ habit: h, period, currentMark, onUpdate, onSetMark, allHabits = [], habitLog = {}, onSetMarkFor }) {
  const linkedDone = useContext(LinkedDoneContext);
  const items = checklistItems(h);
  const ticked = new Set(tickedIds(h, period, linkedDone));
  const { done, total } = checklistProgress(h, period, linkedDone);
  // Collapsed to one small button until the habit has items (or you ask for one).
  const [opened, setOpen] = useState(false);
  const open = opened || total > 0;
  const [draft, setDraft] = useState('');
  const addRef = useRef(null);
  const periodWord = periodHint(h.cadence).toLowerCase(); // "this month" / "today"
  const bad = isBadHabit(h);
  const offWeek = cadenceCanon(h.cadence) === 'Weekly' && !weeklyDueIn(h, period);
  const offMonth = (cadenceCanon(h.cadence) === 'Monthly' && !monthlyDueIn(h, period)) || offWeek;

  const applyMark = (after, change, lookup = linkedDone) => {
    const act = markActionAfter(after, period, currentMark, change, lookup);
    if (act === 'done') onSetMark?.('done');
    else if (act === 'clear') onSetMark?.(null);
  };
  const habitById = new Map(allHabits.map(x => [x.id, x]));
  const candidates = linkCandidates(allHabits, h).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const toggle = (id) => {
    const wasTicked = ticked.has(id);
    // Stored too, so an older app that doesn't read links still sees it.
    const checklistDone = setTick(h, id, period, !wasTicked);
    onUpdate(h.id, 'checklistDone', checklistDone);
    // A linked item also marks (or un-marks) the habit it points at…
    let lookup = linkedDone;
    const linked = habitById.get(items.find(it => it.id === id)?.habitId);
    if (linked && onSetMarkFor) {
      const key = habitPeriodKey(linked);
      const act = linkedMarkAction(linked, habitLog[key]?.[linked.id], !wasTicked);
      if (act === 'done') onSetMarkFor(linked.id, key, 'done');
      else if (act === 'clear') onSetMarkFor(linked.id, key, null);
      // …and this checklist's own mark is judged on what that habit is now,
      // not on the log as it was before this click.
      const nowDone = act === 'done' ? true : act === 'clear' ? false : linkedDone?.(linked.id);
      lookup = (x) => (x === linked.id ? nowDone : linkedDone?.(x));
    }
    applyMark({ ...h, checklistDone }, wasTicked ? 'untick' : 'tick', lookup);
  };
  // Link an existing item to a habit (or unlink it). Linking can finish the
  // list (the habit is already done today), so the mark is checked as for a tick.
  const setLink = (itemId, linkedId) => {
    const linked = linkedId ? habitById.get(linkedId) : null;
    if (linkedId && !linked) return;
    const checklist = linkItem(h, itemId, linked?.id || null, linked?.name);
    onUpdate(h.id, 'checklist', checklist);
    if (linked) applyMark({ ...h, checklist }, 'tick');
  };
  const addLink = (linkedId) => {
    const linked = habitById.get(linkedId);
    if (!linked) return;
    const next = addLinkedItem(h, linked);
    if (next.length !== items.length) onUpdate(h.id, 'checklist', next);
  };
  const add = () => {
    const next = addItem(h, draft);
    if (next.length === items.length) return;
    onUpdate(h.id, 'checklist', next);
    setDraft('');
    addRef.current?.focus();
  };
  const remove = (id) => {
    const patch = removeItem(h, id, period);
    onUpdate(h.id, patch);
    applyMark({ ...h, ...patch }, 'remove');
  };

  if (!open) {
    return (
      <div style={{ marginBottom: '1rem' }}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{ border: '1px dashed var(--color-border, #cbd5e1)', background: 'none', borderRadius: 8, padding: '0.35rem 0.7rem', fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-text-muted, #64748b)', cursor: 'pointer', fontFamily: 'inherit' }}
        >☑ Add a checklist</button>
      </div>
    );
  }

  const complete = total > 0 && done === total;
  return (
    <div style={{ marginBottom: '1.1rem', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10, padding: '0.6rem 0.7rem' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: total > 0 ? 6 : 4 }}>
        <span style={{ ...fieldLabel, flex: 1 }}>Checklist</span>
        {total > 0 && (
          <span data-testid="checklist-progress" style={{ fontSize: '0.76rem', fontWeight: 700, color: complete ? '#16a34a' : 'var(--color-text-muted, #64748b)' }}>
            {done} of {total} done {periodWord}
          </span>
        )}
      </div>
      {total > 0 && (
        <div style={{ height: 4, borderRadius: 999, background: 'var(--color-surface-alt, #f1f5f9)', overflow: 'hidden', marginBottom: 6 }}>
          <div style={{ height: '100%', width: `${(done / total) * 100}%`, background: complete ? '#16a34a' : ACCENT, transition: 'width 0.2s' }} />
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {items.map(it => {
          const on = ticked.has(it.id);
          const linked = it.habitId ? habitById.get(it.habitId) : null;
          return (
            <div key={it.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '1px 0' }}>
              <input
                type="checkbox"
                checked={on}
                onChange={() => toggle(it.id)}
                aria-label={(linked?.name || it.text) || 'Checklist item'}
                style={{ margin: 0, width: 16, height: 16, flex: '0 0 auto', cursor: 'pointer' }}
              />
              {it.habitId ? (
                // Linked to another habit: shows that habit's current name;
                // ticking marks it Did it too.
                <span
                  data-testid="checklist-linked-item"
                  title={linked ? `Linked habit — ticking marks "${linked.name}" Did it` : 'Linked habit (deleted)'}
                  style={{
                    flex: 1, minWidth: 0, padding: '3px 2px', fontSize: '0.85rem',
                    color: on ? 'var(--color-text-muted, #94a3b8)' : 'var(--color-text, #1e293b)', textDecoration: on ? 'line-through' : 'none',
                  }}
                >🔗 {linked?.name || it.text}</span>
              ) : (
              /* Edit in place; clearing the text and leaving removes the item. */
              <input
                value={it.text}
                onChange={e => onUpdate(h.id, 'checklist', renameItem(h, it.id, e.target.value))}
                onBlur={e => { if (!e.target.value.trim()) remove(it.id); }}
                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                style={{
                  flex: 1, minWidth: 0, border: 'none', background: 'transparent', padding: '3px 2px', fontSize: '0.85rem', fontFamily: 'inherit',
                  color: on ? 'var(--color-text-muted, #94a3b8)' : 'var(--color-text, #1e293b)', textDecoration: on ? 'line-through' : 'none',
                }}
              />
              )}
              <ItemLinkMenu
                item={it}
                linked={linked}
                options={itemLinkCandidates(allHabits, h, it.id)}
                onLink={(linkedId) => setLink(it.id, linkedId)}
              />
              <button
                type="button"
                onClick={() => remove(it.id)}
                title="Remove item"
                aria-label={`Remove ${it.text}`}
                style={{ flex: '0 0 auto', border: 'none', background: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '0.8rem', padding: '2px 4px', lineHeight: 1 }}
              >✕</button>
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <input
          ref={addRef}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          placeholder="Add an item…"
          autoFocus={total === 0}
          style={{ ...fieldInput, flex: 1 }}
        />
        <button type="button" onClick={add} disabled={!draft.trim()} style={{ ...primaryBtn, padding: '0.35rem 0.8rem', opacity: draft.trim() ? 1 : 0.5 }}>Add</button>
      </div>
      {candidates.length > 0 && (
        <select
          data-testid="checklist-link-habit"
          value=""
          onChange={e => addLink(e.target.value)}
          aria-label="Link a habit"
          style={{ ...fieldInput, marginTop: 6, width: '100%', color: 'var(--color-text-muted, #64748b)' }}
        >
          <option value="">🔗 Add a linked habit — stays in step with that habit…</option>
          {candidates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      )}
      <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted, #64748b)', marginTop: 6, lineHeight: 1.4 }}>
        {bad
          ? 'Ticks reset each period. A bad habit is never marked automatically.'
          : complete && (currentMark === 'done' || currentMark === 'exceeded')
            ? `All done — logged for ${periodWord}.`
            : `Tick everything and it's marked Did it for ${periodWord}. Ticks reset each ${periodNoun(h.cadence)}. A 🔗 item stays in step with its habit both ways.`}
        {offMonth && !bad && ` (This is an off ${offWeek ? 'week' : 'month'} for this habit — finishing still logs it.)`}
      </div>
    </div>
  );
}

// Full habit editor popup. Opened by clicking a habit's name on the Habits
// tab. Every edit persists immediately via onUpdate (which saves to Firestore).
// The headline control is the tracking-cadence selector.
/**
 * "Last 60 logged days" at the foot of the habit popup (reaching back past
 * skipped and unlogged days — see utils/habitCalendar): month grids, each day filled
 * with its mark in the grid's colours. Weekly/Monthly habits fill every day of
 * a period they logged (utils/habitCalendar). On a bad habit a "done" is a
 * slip, so it reads red rather than green. Mirrors the phone's popup.
 */
const QUALIFIED_COLOR = '#7c3aed';

function HabitCalendar({ habit, habitLog }) {
  const bad = isBadHabit(habit);
  const months = useMemo(() => habitCalendar(habit, habitLog), [habit, habitLog]);
  const counts = calendarCounts(months);
  const colorOf = (mark) => {
    if (!mark) return null;
    if (bad && (mark === 'done' || mark === 'exceeded')) return MARK_META.missed.color;
    return MARK_META[mark]?.color || null;
  };
  const legend = bad
    ? [{ label: 'Slipped', color: MARK_META.missed.color, n: (counts.done || 0) + (counts.exceeded || 0) }]
    : MARK_ORDER.map(k => ({ label: MARK_META[k].short, color: MARK_META[k].color, n: counts[k] || 0 }));
  const muted = 'var(--color-text-muted, #64748b)';
  const border = 'var(--color-border, #e2e8f0)';
  // The day it crossed the Automatically bar — the day the habit stuck.
  const qualifiedCells = months.flatMap(mo => mo.weeks.flat()).filter(c => c?.qualified);
  const fmtQualified = c => new Date(`${c.key}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  return (
    <div style={{ marginTop: '1.1rem', paddingTop: '0.9rem', borderTop: `1px solid ${border}` }}>
      <div style={{ ...fieldLabel, marginBottom: 6 }}>{bad ? `Last ${CALENDAR_DAYS} days` : `Last ${CALENDAR_DAYS} logged days`}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.9rem' }}>
        {months.map(mo => (
          <div key={mo.label}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: 4 }}>{mo.label}</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 3 }}>
              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => (
                <div key={i} style={{ textAlign: 'center', fontSize: '0.65rem', fontWeight: 600, color: muted }}>{d}</div>
              ))}
              {mo.weeks.flat().map((c, i) => {
                if (!c) return <div key={i} />;
                const fill = colorOf(c.mark);
                const off = c.inWindow && !c.tracked && !fill;
                return (
                  <div
                    key={i}
                    title={c.inWindow ? `${c.key}${c.mark ? ` — ${bad && fill ? 'Slipped' : MARK_META[c.mark]?.label || c.mark}` : off ? ' — not tracked' : ''}${c.qualified ? ' — stuck: qualified for Automatically' : c.qualifyingRun ? ' — one of the 60 logged days that earned Automatically' : ''}` : undefined}
                    style={{
                      position: 'relative',
                      ...(c.qualified || c.qualifyingRun ? { outline: `2px solid ${QUALIFIED_COLOR}`, outlineOffset: 1 } : null),
                      aspectRatio: '1', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      borderRadius: 5, fontSize: '0.68rem', fontWeight: c.inWindow ? 600 : 400,
                      border: c.isToday ? '2px solid var(--color-text, #0f172a)' : `1px solid ${fill || (c.inWindow && !off ? border : 'transparent')}`,
                      background: fill || (off ? 'var(--color-surface-alt, #f1f5f9)' : 'transparent'),
                      color: fill ? '#fff' : c.inWindow ? 'var(--color-text, #0f172a)' : 'var(--color-border, #cbd5e1)',
                    }}
                  >
                    {c.day}
                    {c.qualified && (
                      <span aria-hidden style={{ position: 'absolute', top: -7, right: -6, fontSize: '0.62rem', lineHeight: 1, background: QUALIFIED_COLOR, color: '#fff', borderRadius: 999, padding: '1px 2px' }}>⚡</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 8, alignItems: 'center', fontSize: '0.75rem', color: muted }}>
        {legend.map(l => (
          <span key={l.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 10, height: 10, borderRadius: 3, background: l.color }} />
            {l.label} {l.n}
          </span>
        ))}
        {bad && <span>Blank = clean day</span>}
        {qualifiedCells.length > 0 && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: QUALIFIED_COLOR, fontWeight: 700 }}>
            <span style={{ width: 10, height: 10, borderRadius: 3, outline: `2px solid ${QUALIFIED_COLOR}`, outlineOffset: 0 }} />
            ⚡ Stuck — qualified for Automatically {qualifiedCells.map(fmtQualified).join(', ')} · ringed = the 60 logged days that earned it
          </span>
        )}
      </div>
    </div>
  );
}

// The popup's cue list — as many cues as you like, mirroring the phone app.
// Each row edits in place and commits on blur / Enter (so typing isn't trimmed
// mid-word); clearing a row's text removes it. Writes go through cueFields so
// `cue` / `cue2` stay in step for the Habits table and paste import.
function HabitCuesSection({ habit: h, onUpdate }) {
  const cues = cuesOf(h);
  const [draft, setDraft] = useState('');
  const addRef = useRef(null);
  const write = (list) => onUpdate(h.id, cueFields(list));
  const add = () => {
    const text = draft.trim();
    if (!text) return;
    write([...cues, text]);
    setDraft('');
    addRef.current?.focus();
  };
  const commit = (i, text) => {
    if ((text || '').trim() === cues[i]) return;
    write(cues.map((c, j) => (j === i ? text : c)));
  };
  const remove = (i) => write(cues.filter((_, j) => j !== i));
  return (
    <div style={fieldWrap}>
      <span style={fieldLabel}>Cues{cues.length > 0 ? ` · ${cues.length}` : ''}</span>
      {cues.map((c, i) => (
        <CueRow key={`${i}-${c}`} text={c} index={i} onCommit={t => commit(i, t)} onRemove={() => remove(i)} />
      ))}
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          ref={addRef}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          placeholder={cues.length ? 'Add another cue' : 'Add a cue (what kicks it off?)'}
          aria-label="Add a cue"
          style={{ ...fieldInput, flex: 1 }}
        />
        <button type="button" onClick={add} disabled={!draft.trim()} style={{ ...primaryBtn, padding: '0.35rem 0.8rem', opacity: draft.trim() ? 1 : 0.5 }}>Add</button>
      </div>
    </div>
  );
}

function CueRow({ text, index, onCommit, onRemove }) {
  const [value, setValue] = useState(text);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span aria-hidden style={{ flex: '0 0 auto', fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted, #64748b)', minWidth: 14, textAlign: 'right' }}>{index + 1}.</span>
      <input
        value={value}
        onChange={e => setValue(e.target.value)}
        onBlur={() => onCommit(value)}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        aria-label={`Cue ${index + 1}`}
        style={{ ...fieldInput, flex: 1 }}
      />
      <button
        type="button"
        onClick={onRemove}
        title="Remove cue"
        aria-label={`Remove cue ${text}`}
        style={{ flex: '0 0 auto', border: 'none', background: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '0.8rem', padding: '2px 4px', lineHeight: 1 }}
      >✕</button>
    </div>
  );
}

function HabitDetailModal({ habit, streak: streakProp, habitLog = {}, autoTracked = false, onMakeAutomatic, onUpdate, checklistPeriod, currentMark, onSetMark, allHabits = [], onSetMarkFor, onDelete, onClose, autoSkipOn = false, onToggleAutoSkip, isNew = false, routineOptions = [], mealsRule = null, uid }) {
  const h = habit;
  const cadence = (h.cadence || '').trim();
  const streak = streakProp || EMPTY_STREAK;
  const autoProgress = autoPromoteProgress(h, habitLog);
  const alreadyAuto = (h.status || '').trim() === 'Automatically';
  // Collapsed by default: it answers a question you only sometimes have, and
  // this popup is already long. Open on a habit that has earned the status, so
  // the one moment it's actionable isn't hidden behind a click.
  const [autoOpen, setAutoOpen] = useState(autoProgress.earned && !alreadyAuto);
  const field = (key, label, opts = {}) => (
    <label style={fieldWrap}>
      <span style={fieldLabel}>{label}</span>
      {opts.textarea ? (
        <textarea
          value={h[key] || ''}
          onChange={e => onUpdate(h.id, key, e.target.value)}
          rows={opts.rows || 2}
          style={fieldTextarea}
        />
      ) : (
        <input
          value={h[key] || ''}
          onChange={e => onUpdate(h.id, key, e.target.value)}
          list={opts.list}
          style={fieldInput}
        />
      )}
    </label>
  );

  return (
    <div style={overlay} onClick={onClose}>
      <div style={{ ...modal, maxHeight: '88vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: isNew ? '0.35rem' : '0.9rem' }}>
          {/* Autofocused on a new habit so you can just start typing. */}
          <input
            value={h.name || ''}
            onChange={e => onUpdate(h.id, 'name', e.target.value)}
            placeholder="Habit name"
            autoFocus={isNew}
            style={{ flex: 1, fontSize: '1.15rem', fontWeight: 700, border: 'none', borderBottom: '2px solid var(--color-border, #e2e8f0)', padding: '4px 2px', outline: 'none', background: 'transparent' }}
          />
          <button onClick={onClose} aria-label="Close" style={{ border: 'none', background: 'none', fontSize: '1.5rem', lineHeight: 1, cursor: 'pointer', color: 'var(--color-text-muted)' }}>×</button>
        </div>
        {isNew && (
          <p style={{ margin: '0 0 0.9rem', fontSize: '0.74rem', lineHeight: 1.45, color: 'var(--color-text-muted, #64748b)' }}>
            New habit — fill in what you know. Everything saves as you type; close without
            naming it and it’s discarded.
          </p>
        )}

        {/* Checklist first: opening a checklist habit is mostly to tick things off. */}
        {checklistPeriod && (
          <HabitChecklistSection key={h.id} habit={h} period={checklistPeriod} currentMark={currentMark} onUpdate={onUpdate} onSetMark={onSetMark} allHabits={allHabits} habitLog={habitLog} onSetMarkFor={onSetMarkFor} />
        )}

        {mealsRule && <WeekPlanHabitCalendar key={`meals-${h.id}`} habit={h} rule={mealsRule} uid={uid} habitLog={habitLog} weekKeyOf={weekKeyOfDay} />}

        {/* All-time record — completions + streaks, read straight from the log */}
        {streak.firstKey && (
          <div style={{ display: 'flex', gap: 8, marginBottom: '1.1rem', flexWrap: 'wrap' }} title={habitStreakTooltip(h, streak)}>
            {[
              { label: `${capWord(periodNoun(cadence))}s completed`, value: streak.completed, color: ACCENT },
              { label: 'Current streak', value: streak.current > 0 ? `🔥 ${streak.current}` : '—', color: streak.current > 0 ? '#c2410c' : '#94a3b8' },
              { label: 'Longest streak', value: streak.longest, color: ACCENT },
            ].map(s => (
              <div key={s.label} style={{ flex: '1 1 120px', background: 'var(--color-surface-alt, #f8fafc)', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10, padding: '0.55rem 0.7rem', cursor: 'help' }}>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, color: s.color, lineHeight: 1.1 }}>{s.value}</div>
                <div style={{ fontSize: '0.66rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--color-text-muted, #64748b)', marginTop: 2 }}>{s.label}</div>
              </div>
            ))}
          </div>
        )}
        {streak.longestStart && (
          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', margin: '-0.8rem 0 1.1rem', lineHeight: 1.4 }}>
            Best run: {periodLabel(streak.longestStart)}{streak.longestEnd && streak.longestEnd !== streak.longestStart ? ` → ${periodLabel(streak.longestEnd)}` : ''}
            {' · '}since {periodLabel(streak.firstKey)}
          </div>
        )}

        {/* When does this get offered the "Automatically" status?
            The same panel the Routines page shows on a press-and-hold, which is
            a gesture nobody finds. A bad habit is never due and never promoted,
            so it has nothing to say there. */}
        {!isBadHabit(h) && (
          <div style={{ marginBottom: '1.1rem', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 10, overflow: 'hidden' }}>
            <button
              type="button"
              onClick={() => setAutoOpen(o => !o)}
              aria-expanded={autoOpen}
              style={{
                width: '100%', display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left', cursor: 'pointer',
                padding: '0.55rem 0.7rem', border: 'none', background: 'var(--color-surface-alt, #f8fafc)',
                fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em',
                color: 'var(--color-text-muted, #64748b)',
              }}
            >
              <span style={{ flex: 1 }}>Progress to “Automatically”</span>
              {/* The headline number stays visible while collapsed — that is the
                  answer to "where is this?" most of the time. */}
              {autoProgress.daily && !alreadyAuto && (
                <span style={{ fontWeight: 800, color: autoProgress.earned ? '#16a34a' : ACCENT }}>
                  {Math.round(autoProgress.rate)}%
                </span>
              )}
              <span aria-hidden="true" style={{ fontSize: '0.9rem' }}>{autoOpen ? '▾' : '▸'}</span>
            </button>
            {autoOpen && (
              <div style={{ padding: '0.7rem' }}>
                <AutoPromoteBody habit={h} habitLog={habitLog} autoTracked={autoTracked} compact />
                {autoProgress.daily && autoProgress.earned && !alreadyAuto && onMakeAutomatic && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.8rem' }}>
                    <button type="button" style={primaryBtn} onClick={() => onMakeAutomatic(h.id)}>
                      Make it automatic
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Bad habit — logged only when it happens.
            Sits above the cadence chips because it decides whether a cadence
            means anything at all: a bad habit is never due, so there is nothing
            for a Daily or Weekly setting to schedule. */}
        <div style={{ marginBottom: '1.1rem' }}>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={isBadHabit(h)}
              onChange={e => onUpdate(h.id, 'habitType', e.target.checked ? 'bad' : '')}
              style={{ marginTop: 3 }}
            />
            <span>
              <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>Bad habit</span>
              <span style={{ display: 'block', fontSize: '0.78rem', color: 'var(--color-text-muted, #64748b)', lineHeight: 1.45, marginTop: 2 }}>
                Something you are trying not to do. Logged only when it happens — no
                reminders, no red badge, and it moves to the Bad Habits tab.
              </span>
            </span>
          </label>
        </div>

        {/* Tracking cadence — the core of this popup */}
        <div style={{ marginBottom: '1.1rem', display: isBadHabit(h) ? 'none' : undefined }}>
          <div style={{ ...fieldLabel, marginBottom: 6 }}>Tracking cadence</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {CADENCE_OPTIONS.map(opt => {
              const selected = cadence.toLowerCase() === opt.toLowerCase();
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => onUpdate(h.id, 'cadence', selected ? '' : opt)}
                  style={{
                    padding: '0.5rem 1rem', borderRadius: 999, cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600,
                    border: `1px solid ${selected ? ACCENT : 'var(--color-border, #e2e8f0)'}`,
                    background: selected ? ACCENT : 'var(--color-surface, #fff)',
                    color: selected ? '#fff' : 'var(--color-text-muted, #64748b)',
                  }}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        </div>

        {/* Days tracked — only for Daily habits (unset cadence counts as daily).
            Lets you limit a habit to certain weekdays, e.g. not on weekends. */}
        {cadenceCanon(cadence) === 'Daily' && (
          <div style={{ marginBottom: '1.1rem' }}>
            <div style={{ ...fieldLabel, marginBottom: 6 }}>Days tracked</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[{ wd: 1, l: 'Mon' }, { wd: 2, l: 'Tue' }, { wd: 3, l: 'Wed' }, { wd: 4, l: 'Thu' }, { wd: 5, l: 'Fri' }, { wd: 6, l: 'Sat' }, { wd: 0, l: 'Sun' }].map(({ wd, l }) => {
                const on = habitTrackDays(h).includes(wd);
                return (
                  <button
                    key={wd}
                    type="button"
                    onClick={() => {
                      const set = new Set(habitTrackDays(h));
                      if (set.has(wd)) { if (set.size <= 1) return; set.delete(wd); } else set.add(wd);
                      const arr = [...set].sort((a, b) => a - b);
                      // Store [] (the "all days" default) when every day is on, so
                      // the field only persists a real restriction.
                      onUpdate(h.id, 'trackDays', arr.length === 7 ? [] : arr);
                    }}
                    style={{
                      minWidth: 46, padding: '0.45rem 0.6rem', borderRadius: 999, cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600,
                      border: `1px solid ${on ? ACCENT : 'var(--color-border, #e2e8f0)'}`,
                      background: on ? ACCENT : 'var(--color-surface, #fff)',
                      color: on ? '#fff' : 'var(--color-text-muted, #64748b)',
                    }}
                  >
                    {l}
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 6, lineHeight: 1.4 }}>
              Untracked days (e.g. weekends) don't count toward completion and don't show a reminder.
            </div>
          </div>
        )}

        {/* PTO behaviour, as one switch (same as the phone's habit popup). On =
            a PTO day logs Skip right away. Off = `ptoNotify`: the day stays open
            and the phone reminds you. A habit already set to log Done on PTO
            (`ptoDone`) keeps doing that until this is turned on. */}
        <div style={{ marginBottom: '1.1rem' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={h.ptoDone !== true && h.ptoNotify !== true}
              onChange={e => onUpdate(h.id, { ptoDone: false, ptoNotify: !e.target.checked })}
            />
            Autoskip on PTO Days
          </label>
          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 6, lineHeight: 1.4 }}>
            {h.ptoDone === true
              ? 'This habit is logged as Done on PTO days. Turn this on to skip it instead.'
              : 'When off, PTO days stay open and the Prep Day app reminds you that morning. It is only skipped once the day is over.'}
          </div>
        </div>

        {/* Repeats every N weeks — Weekly habits. Same rules as the Monthly
            stepper below: the count restarts from the last week you logged it
            (else this week). */}
        {cadenceCanon(cadence) === 'Weekly' && (() => {
          const n = habitWeekEvery(h);
          const setN = v => {
            let anchor = null;
            for (const k in (habitLog || {})) {
              // YYYY-Www sorts chronologically as a plain string.
              if (/^\d{4}-W\d{2}$/.test(k) && habitLog[k]?.[h.id] !== undefined && (anchor === null || k > anchor)) anchor = k;
            }
            onUpdate(h.id, { weekEvery: v, weekAnchor: anchor || periodKey('Weekly') });
          };
          const next = nextDueWeek(h);
          const stepBtn = { width: 32, height: 32, borderRadius: 999, border: '1px solid var(--color-border, #e2e8f0)', background: 'var(--color-surface, #fff)', cursor: 'pointer', fontSize: '1rem', fontWeight: 700 };
          return (
            <div style={{ marginBottom: '1.1rem' }}>
              <div style={{ ...fieldLabel, marginBottom: 6 }}>Repeats</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>Every</span>
                <button type="button" aria-label="Fewer weeks" style={{ ...stepBtn, opacity: n <= 1 ? 0.4 : 1 }} disabled={n <= 1} onClick={() => setN(n - 1)}>−</button>
                <span data-testid="week-every-value" style={{ fontSize: '0.95rem', fontWeight: 800, minWidth: 18, textAlign: 'center' }}>{n}</span>
                <button type="button" aria-label="More weeks" style={{ ...stepBtn, opacity: n >= 12 ? 0.4 : 1 }} disabled={n >= 12} onClick={() => setN(n + 1)}>+</button>
                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{n === 1 ? 'week' : 'weeks'}</span>
              </div>
              {n > 1 && (
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 6, lineHeight: 1.4 }}>
                  Next due the week of {next.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}. The weeks in between aren't due, show greyed out, and don't count against completion.
                </div>
              )}
            </div>
          );
        })()}

        {/* Repeats every N months — only for Monthly habits. The count restarts
            from the last month you logged it (else this month), so changing it
            never turns last month's log into an "off" month. */}
        {cadenceCanon(cadence) === 'Monthly' && (() => {
          const n = habitMonthEvery(h);
          const setN = v => {
            let anchor = null;
            for (const k in (habitLog || {})) {
              if (/^\d{4}-\d{2}$/.test(k) && habitLog[k]?.[h.id] !== undefined && (anchor === null || k > anchor)) anchor = k;
            }
            onUpdate(h.id, { monthEvery: v, monthAnchor: anchor || periodKey('Monthly') });
          };
          let next = null;
          for (let i = 0; i < 24 && !next; i++) {
            const d = new Date(new Date().getFullYear(), new Date().getMonth() + i, 1);
            if (monthlyDueIn(h, periodKey('Monthly', d))) next = d;
          }
          const stepBtn = { width: 32, height: 32, borderRadius: 999, border: '1px solid var(--color-border, #e2e8f0)', background: 'var(--color-surface, #fff)', cursor: 'pointer', fontSize: '1rem', fontWeight: 700 };
          return (
            <div style={{ marginBottom: '1.1rem' }}>
              <div style={{ ...fieldLabel, marginBottom: 6 }}>Repeats</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>Every</span>
                <button type="button" style={{ ...stepBtn, opacity: n <= 1 ? 0.4 : 1 }} disabled={n <= 1} onClick={() => setN(n - 1)}>−</button>
                <span style={{ fontSize: '0.95rem', fontWeight: 800, minWidth: 18, textAlign: 'center' }}>{n}</span>
                <button type="button" style={{ ...stepBtn, opacity: n >= 12 ? 0.4 : 1 }} disabled={n >= 12} onClick={() => setN(n + 1)}>+</button>
                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{n === 1 ? 'month' : 'months'}</span>
              </div>
              {n > 1 && next && (
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 6, lineHeight: 1.4 }}>
                  Next due {next.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}. The months in between aren't due, show greyed out, and don't count against completion.
                </div>
              )}
            </div>
          );
        })()}

        {/* Day of week — only for Weekly habits. Pins this habit to one day,
            overriding the Weekly section's shared schedule. Off = section default. */}
        {cadenceCanon(cadence) === 'Weekly' && (
          <div style={{ marginBottom: '1.1rem' }}>
            <div style={{ ...fieldLabel, marginBottom: 6 }}>Day of week</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[{ wd: 0, l: 'Sun' }, { wd: 1, l: 'Mon' }, { wd: 2, l: 'Tue' }, { wd: 3, l: 'Wed' }, { wd: 4, l: 'Thu' }, { wd: 5, l: 'Fri' }, { wd: 6, l: 'Sat' }].map(({ wd, l }) => {
                const on = (habitWeekDays(h) || [])[0] === WD_NAMES[wd];
                return (
                  <button
                    key={wd}
                    type="button"
                    // Single day: pick replaces, tapping the active one clears
                    // back to the section default ([] = not pinned).
                    onClick={() => onUpdate(h.id, 'weekDays', on ? [] : [WD_NAMES[wd]])}
                    style={{
                      minWidth: 46, padding: '0.45rem 0.6rem', borderRadius: 999, cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600,
                      border: `1px solid ${on ? ACCENT : 'var(--color-border, #e2e8f0)'}`,
                      background: on ? ACCENT : 'var(--color-surface, #fff)',
                      color: on ? '#fff' : 'var(--color-text-muted, #64748b)',
                    }}
                  >
                    {l}
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 6, lineHeight: 1.4 }}>
              Pins this habit to one day — it won't show as due until that day, and the Routines “Next log” reflects it. Leave off to use the Weekly section's shared schedule. Still logged once per week.
            </div>
          </div>
        )}

        {/* Auto-skip rest days — one-tap wrapper over the Automatic engine's
            workout rule. Daily habits only (the rest-day skip is per-day). */}
        {cadenceCanon(cadence) === 'Daily' && onToggleAutoSkip && (
          <div style={{ marginBottom: '1.1rem' }}>
            <div style={{ ...fieldLabel, marginBottom: 6 }}>Workout tracking</div>
            <button
              type="button"
              onClick={() => onToggleAutoSkip(!autoSkipOn)}
              aria-pressed={autoSkipOn}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                width: '100%', padding: '0.6rem 0.8rem', borderRadius: 10, cursor: 'pointer',
                border: `1px solid ${autoSkipOn ? '#16a34a' : 'var(--color-border, #e2e8f0)'}`,
                background: autoSkipOn ? '#16a34a14' : 'var(--color-surface, #fff)',
                fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', textAlign: 'left',
              }}
            >
              <span>🏋️ Auto-skip rest days</span>
              <span style={{
                fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4,
                color: autoSkipOn ? '#fff' : 'var(--color-text-muted)',
                background: autoSkipOn ? '#16a34a' : 'var(--color-surface-alt, #f1f5f9)',
                border: `1px solid ${autoSkipOn ? '#16a34a' : 'var(--color-border, #e2e8f0)'}`,
                borderRadius: 999, padding: '2px 10px',
              }}>{autoSkipOn ? 'On' : 'Off'}</span>
            </button>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 6, lineHeight: 1.4 }}>
              Marks this habit <strong>Skip</strong> on a finished day with no workout logged, and <strong>Did it</strong> on days you work out. Two or more days in a row with no workout get a <strong>No&nbsp;✕</strong> instead of a Skip. Runs hourly, never changes today. Adds a rule you can fine-tune on the Automatic tab.
            </div>
          </div>
        )}

        {/* Status + meta */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem', marginBottom: '0.4rem' }}>
          <label style={fieldWrap}>
            <span style={fieldLabel}>Status</span>
            <StatusSelect value={h.status} onChange={v => onUpdate(h.id, 'status', v)} />
            {(h.status || '').trim() === REFRESHING_STATUS && (h.refreshingSince || h.refreshStartedAt) && (
              <span style={{ fontSize: '0.74rem', fontWeight: 600, color: STATUS_COLOR[REFRESHING_STATUS] }}>
                Refreshing since {shortDateOfKey(h.refreshingSince || h.refreshStartedAt)}
              </span>
            )}
          </label>
          {/* Routine predicts from the routines you already have, so you pick
              "Morning" rather than typing a second one that differs by a space.
              Still free text — a name that matches nothing creates it. */}
          {field('routine', 'Routine', { list: 'habit-routine-options-popup' })}
          <datalist id="habit-routine-options-popup">
            {routineOptions.map(r => <option key={r} value={r} />)}
          </datalist>
          {field('dailyOrder', 'Daily Routine #')}
          {/* Left as free text, not a date input: existing start dates came in
              from the spreadsheet in mixed formats, and a date input would show
              blank for every one of them. New habits are stamped ISO. */}
          {field('startDate', 'Start Date')}
          {field('age', 'Age')}
          {field('kpi', 'KPI')}
        </div>

        {/* Atomic Habits breakdown. Cues are a list (same as the phone's
            popup); the first two stay mirrored into cue / cue2 for the table. */}
        <HabitCuesSection key={`cues-${h.id}`} habit={h} onUpdate={onUpdate} />
        {field('craving', 'Craving', { textarea: true })}
        {field('response', 'Response', { textarea: true })}
        {field('reward', 'Reward', { textarea: true })}

        <HabitCalendar habit={h} habitLog={habitLog} />

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1.1rem' }}>
          <button
            onClick={() => { if (window.confirm('Delete this habit?')) onDelete(h.id); }}
            style={{ border: '1px solid #fca5a5', background: '#fff', color: '#dc2626', borderRadius: 8, padding: '0.45rem 0.85rem', cursor: 'pointer', fontSize: '0.85rem' }}
          >
            Delete
          </button>
          <button onClick={onClose} style={primaryBtn}>Done</button>
        </div>
      </div>
    </div>
  );
}

const COL_WIDTH = {
  kpi: 56, routine: 90, dailyOrder: 70, name: 160, cue: 220, cue2: 160,
  craving: 240, response: 220, reward: 200, age: 80, status: 120, startDate: 96,
};

// Row color-coding for the Habits table, by status — most-active (green) down
// to retired (red). Legacy/unknown statuses get no tint.
const STATUS_COLOR = {
  'Current': '#2563eb',
  'Refreshing': '#0891b2',
  'Must Track': '#7c3aed',
  'Automatically': '#16a34a',
  'Most Days': '#65a30d',
  'Some Days': '#d97706',
  'Rarely': '#ea580c',
  'On Hold': '#64748b',
  'Not Started': '#94a3b8',
  'Abandoned': '#dc2626',
};
const statusColor = (status) => STATUS_COLOR[(status || '').trim()] || null;

const th = { textAlign: 'left', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--color-text-muted, #64748b)', padding: '0.5rem 0.5rem', background: '#f8fafc', whiteSpace: 'nowrap', position: 'sticky', top: 0 };
const td = { padding: '1px 2px', verticalAlign: 'top', overflow: 'hidden' };
const filterCtrl = { width: '100%', minWidth: 70, fontSize: '0.72rem', padding: '3px 4px', border: '1px solid #cbd5e1', borderRadius: 4, boxSizing: 'border-box', fontWeight: 400, textTransform: 'none', letterSpacing: 0 };
const bulkCtrl = { fontSize: '0.82rem', padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: 6, background: '#fff', minWidth: 130 };
const routineIconBtn = { border: 'none', background: 'none', cursor: 'pointer', fontSize: '0.9rem', padding: '2px 4px', lineHeight: 1, opacity: 0.7 };
const navBtn = { border: '1px solid var(--color-border, #e2e8f0)', background: '#fff', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', fontSize: '1.1rem', lineHeight: 1, color: ACCENT, fontWeight: 700 };
const histNameTh = { ...th, position: 'sticky', left: 0, zIndex: 2, minWidth: 150, background: '#f8fafc' };
const histColTh = { textAlign: 'center', fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-secondary, #475569)', padding: '0.4rem 0.3rem', minWidth: 40, whiteSpace: 'nowrap' };
const histNameTd = { position: 'sticky', left: 0, zIndex: 1, background: '#fff', fontSize: '0.82rem', fontWeight: 600, padding: '0.45rem 0.6rem', whiteSpace: 'nowrap', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 150 };
const histCellTd = { textAlign: 'center', padding: '0.4rem 0.3rem', borderLeft: '1px solid #f1f5f9' };
const backBtn = { border: '1px solid var(--color-border, #e2e8f0)', background: '#fff', borderRadius: 8, padding: '0.4rem 0.7rem', cursor: 'pointer', fontSize: '0.85rem' };
const ghostBtn = { border: '1px solid var(--color-border, #e2e8f0)', background: '#fff', borderRadius: 8, padding: '0.45rem 0.85rem', cursor: 'pointer', fontSize: '0.85rem' };
const primaryBtn = { border: 'none', background: '#111', color: '#fff', borderRadius: 8, padding: '0.45rem 0.9rem', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 };
const overlay = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 };
const modal = { background: '#fff', borderRadius: 12, padding: '1.1rem 1.25rem', width: 'min(94vw, 560px)', boxShadow: '0 12px 40px rgba(0,0,0,0.25)' };
const nameBtn = { width: '100%', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 6, border: '1px solid transparent', background: 'transparent', borderRadius: 4, padding: '4px 5px', fontSize: '0.8rem', fontWeight: 600, color: ACCENT, cursor: 'pointer' };
const cadenceTag = { fontSize: '0.62rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.3, color: ACCENT, background: ACCENT + '14', borderRadius: 999, padding: '1px 6px', whiteSpace: 'nowrap' };
// Subtle label showing a habit's named routine (the Routines tab now groups by
// cadence, so the routine name is shown per-row instead of as a section header).
const setupWarnTag = { fontSize: '0.62rem', fontWeight: 700, color: '#b45309', background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 999, padding: '1px 7px', whiteSpace: 'nowrap' };
const routineTag = { fontSize: '0.62rem', fontWeight: 600, color: 'var(--color-text-muted, #64748b)', background: 'var(--color-surface-alt, #f1f5f9)', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 999, padding: '1px 7px', whiteSpace: 'nowrap' };
const fieldWrap = { display: 'flex', flexDirection: 'column', gap: 3, marginBottom: '0.6rem' };
const fieldLabel = { fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--color-text-muted, #64748b)' };
const fieldInput = { width: '100%', boxSizing: 'border-box', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 6, padding: '5px 7px', fontSize: '0.85rem' };
const fieldTextarea = { width: '100%', boxSizing: 'border-box', border: '1px solid var(--color-border, #e2e8f0)', borderRadius: 6, padding: '5px 7px', fontSize: '0.85rem', resize: 'vertical', fontFamily: 'inherit' };
