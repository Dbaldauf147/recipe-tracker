// Weekly progress summary email.
//
// GET  /api/send-weekly-summary — hourly cron (declared in vercel.json crons).
//   Sends each opted-in user their weekly summary at the weekday + hour they
//   picked in Account Settings → Email Reminders (Eastern Time). The report
//   always covers the most recently COMPLETED Sunday→Saturday week, compared
//   against the week before it. Idempotent per week via the user doc's
//   `weeklySummarySentWeek` (= the reported week's end date).
//
// POST /api/send-weekly-summary — "send me one now" from the settings page.
//   Requires a Firebase ID token; only ever sends that user's own data.
//
// Auth: the cron path accepts `Authorization: Bearer <CRON_SECRET>` (Vercel
// sends this automatically) or `?secret=`. The POST path takes a user's ID
// token in the same header instead.

/* global process */
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { sendMail } from '../lib/mailer.js';
import { CHART_WIDTH, CHART_SCALE } from '../lib/emailCharts.js';
import { loadHabitLogAdmin } from './_data/habitLogYears.js';
import { loadDailyLogAdmin } from './_data/dailyLogArchive.js';
import {
  lastCompleteWeek, previousWeek, summarizeWeek, isEmptyWeek, renderWeeklySummary, shiftKey,
  TREND_WEEKS,
  trendMonthWeeks,
  claudeAsksForWeek, deploymentsForWeek, deploymentsFrom,
} from '../lib/weeklySummary.js';
import { listDeployments, VERCEL_TEAM } from '../lib/vercelDeployments.js';
import { summarizeUsageWeek } from '../lib/screenTime.js';
import { WINDOW_DAYS } from '../src/utils/exerciseProgress.js';
import { summarizeUserGrowth, monthYear, activeUserListIn, newUsersIn } from '../lib/adminGrowth.js';
import { OWNER_EMAIL } from '../src/utils/pageAccess.js';
import { countCommonByCategory, weeklyCommonStages } from '../src/utils/recipeStageHistory.js';
import { weekNeedingAdjustments } from '../src/utils/recipeStage.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const db = getFirestore();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_RECIPIENTS = 5;

// Eastern hour / weekday / date key — matches send-meal-prompt so every
// scheduled email in the app fires against the same clock.
function eastern(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short',
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
  return {
    hour: parseInt(parts.hour, 10),
    dayOfWeek: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

function cleanEmails(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const e = String(raw || '').trim().toLowerCase();
    if (!EMAIL_RE.test(e) || seen.has(e)) continue;
    seen.add(e);
    out.push(e);
    if (out.length >= MAX_RECIPIENTS) break;
  }
  return out;
}

/**
 * Who gets the summary.
 *
 * A dedicated `weeklySummaryEmails` list wins; otherwise it falls back to the
 * reminder addresses. Deliberately NOT the per-weekday `emailSchedules`
 * routing: a once-a-week digest landing in whichever inbox happens to be
 * scheduled for that weekday would be surprising.
 */
function summaryRecipients(settings, fallbackEmail) {
  const own = cleanEmails(settings?.weeklySummaryEmails);
  if (own.length > 0) return own;
  const reminders = cleanEmails(settings?.emails?.length ? settings.emails : [settings?.email]);
  if (reminders.length > 0) return reminders;
  return cleanEmails([fallbackEmail]);
}

/**
 * Everything the summary needs for one user, for a date range covering both
 * the reported week and the comparison week.
 *
 * Workouts are range-queried on `date` (a single-field index Firestore keeps
 * automatically) so a user with years of history doesn't pull the whole
 * subcollection every week.
 */
async function loadUserWeekData(uid, userData, fromKey, toKey) {
  // Workouts reach further back than the other fields: the "lifts to watch"
  // trend regresses over the trailing WINDOW_DAYS, and a two-week pull would
  // silently give every exercise too few sessions to judge — reporting nothing
  // wrong rather than reporting nothing known. A few extra days of slack covers
  // a session logged just outside the window boundary. Callers can ask for more
  // than that via `fromKey` — the goals table's rolling met-rate does — so this
  // takes whichever of the two reaches back further.
  const workoutsFrom = shiftKey(toKey, -(WINDOW_DAYS + 7));
  const [logSnap, workoutSnap, habitLog] = await Promise.all([
    // Live doc + monthly archive: the trend charts reach back further than
    // the live doc's 60 days.
    loadDailyLogAdmin(db, uid).catch(() => null),
    db.collection(`users/${uid}/workouts`)
      .where('date', '>=', workoutsFrom < fromKey ? workoutsFrom : fromKey)
      .where('date', '<=', toKey)
      .get().catch(() => null),
    loadHabitLogAdmin(db, uid, userData).catch(() => ({})),
  ]);
  return {
    dailyLog: logSnap || {},
    weightLog: Array.isArray(userData.weightLog) ? userData.weightLog : [],
    workouts: workoutSnap ? workoutSnap.docs.map(d => d.data()) : [],
    habits: Array.isArray(userData.habits) ? userData.habits : [],
    habitLog: habitLog || {},
    // Used to resolve each exercise's muscle group and the user's own
    // Strength/Stretching tag, so the email's trend agrees with the Progress tab.
    exerciseLibrary: Array.isArray(userData.exerciseLibrary) ? userData.exerciseLibrary : [],
    customExercises: Array.isArray(userData.customExercises) ? userData.customExercises : [],
    // Names of the user's stretch routines, so a logged stretch session is
    // excluded from the workout-day goal tally exactly as the Week Plan does.
    stretchRoutines: Array.isArray(userData.stretchRoutines) ? userData.stretchRoutines : [],
    // Per-region stretch target the Workout page's goal board is set to, so
    // the email's board scores against the same bar. Clamped downstream.
    stretchGoalMin: userData.stretchGoalMin,
    // Exercises hidden / snoozed on the Workout > Progress tab, so "Lifts to
    // watch" leaves out the same ones the page does.
    progressHiddenExercises: Array.isArray(userData.progressHiddenExercises) ? userData.progressHiddenExercises : [],
    progressSnoozedExercises: userData.progressSnoozedExercises || {},
  };
}

// How far back the growth chart reads: ~10 months of daily snapshots. Once
// they outgrow GROWTH_POINTS weekly, summarizeUserGrowth drops to one point per
// month, so the chart stays a dozen columns wide at phone width.
const GROWTH_SNAPSHOT_DAYS = 310;
const GROWTH_POINTS = 12;

/**
 * The user-growth series for the owner's copy of the email — how many people
 * use Prep Day, and how many of them were active, over time.
 *
 * Only the owner's send calls this: nobody else's summary should carry other
 * people's numbers, and the read costs a collection query per send. Failure is
 * not fatal — a snapshot read that errors drops the section rather than losing
 * the whole weekly email over it.
 */
async function loadAdminGrowth() {
  try {
    const snap = await db.collection('adminSnapshots')
      .orderBy('date', 'desc').limit(GROWTH_SNAPSHOT_DAYS).get();
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    // The owner reads this email, so their own account is left out of the
    // "Active (7d)" count and its chart line (and of the list below it).
    const { points, grain } = summarizeUserGrowth(rows, { maxPoints: GROWTH_POINTS, excludeEmails: [OWNER_EMAIL] });
    // One snapshot is a number, not a trend, and the section is a chart.
    if (points.length < 2) return null;
    // Thinned to a month a point, the day under each column is just whichever
    // snapshot was last in that month — label the month instead, as the
    // dashboard's UsersOverTimeChart does.
    const series = grain === 'month' || grain === 'sparse'
      ? points.map(p => ({ ...p, label: monthYear(p.date) }))
      : points;
    // Who the "Active (7d)" number is: the newest snapshot that still has its
    // per-user rows (rows are newest-first).
    const latest = rows.find(r => Array.isArray(r.users));
    // Who joined in the last week: the newest rows against a week-old snapshot.
    const newUsers = newUsersIn(rows, 7, { excludeEmails: [OWNER_EMAIL] });
    return { series, activeUsers: latest ? activeUserListIn(latest) : null, newUsers };
  } catch (err) {
    console.error('[send-weekly-summary] admin growth read failed', err);
    return null;
  }
}

/** The user's recipes, or null when the read failed (never fails the email). */
async function loadRecipes(uid) {
  try {
    const snap = await db.doc(`users/${uid}/data/recipes`).get();
    return snap.exists ? (snap.data().recipes || []) : [];
  } catch (err) {
    console.error('[send-weekly-summary] recipes read failed', err);
    return null;
  }
}

/**
 * The Work-in-progress meals cooked/eaten during the summarized week (logged as
 * a recipe on one of its days) whose "Adjustments made" box isn't ticked. Null —
 * no section — when the recipes couldn't be read or nothing is waiting.
 */
function adjustmentsDueFrom(recipes, dailyLog, week) {
  if (!Array.isArray(recipes) || recipes.length === 0) return null;
  const list = weekNeedingAdjustments(recipes, dailyLog, week.days).map(r => ({ title: r.title || 'Untitled recipe' }));
  return list.length > 0 ? list : null;
}

/**
 * Monthly common-recipe stage counts for the owner's email. Past months come
 * from the recorded weekly history (recipeStageHistory on the user doc); this
 * month is counted live from the recipes doc, so the last column is current
 * even in a week the app wasn't opened. Best-effort: without the recipes it falls
 * back to the history alone, and an error drops the section, never the email.
 */
async function loadRecipeStages(uid, userData, recipes) {
  try {
    // An empty list is a missing read, not a deleted collection — don't draw a
    // zero for it; fall back to what the history recorded.
    const live = Array.isArray(recipes) && recipes.length > 0 ? countCommonByCategory(recipes) : null;
    const points = weeklyCommonStages(userData.recipeStageHistory, { now: new Date(), live });
    return points.length > 0 ? points : null;
  } catch (err) {
    console.error('[send-weekly-summary] recipe stages read failed', err);
    return null;
  }
}

/**
 * The week's Claude asks per day for the owner's email, from the automatic
 * log and what the Claude Usage page has imported. A failed read drops the
 * section, never the email; with neither set up it still renders, saying so.
 */
async function loadClaudeAsks(uid, week, prior, today) {
  try {
    const months = [...new Set([...prior.days, ...week.days].map(d => d.slice(0, 7)))];
    const [usage, log, ...asks] = await Promise.all([
      `users/${uid}/data/claudeUsage`, `users/${uid}/data/claudeAskLog`,
      ...months.map(m => `users/${uid}/claudeAsks/${m}`),
    ].map(async path => (await db.doc(path).get()).data() || null));
    return claudeAsksForWeek(usage, week, prior, { log: { lastAt: log?.lastAt, repoNames: log?.repoNames, months: asks }, today });
  } catch (err) {
    console.error('[send-weekly-summary] claude usage read failed', err);
    return null;
  }
}

/**
 * The owner's Vercel deployments for the week. Null (no section) until
 * DEPLOYMENTS_TOKEN is set; a failed read says so in the section.
 */
async function loadDeployments(week, prior) {
  const token = process.env.DEPLOYMENTS_TOKEN;
  if (!token) return null;
  try {
    // A day early in UTC; deploymentsForWeek counts by New York day.
    const since = Date.parse(`${deploymentsFrom(prior)}T00:00:00Z`);
    const list = await listDeployments({ token, team: VERCEL_TEAM, since });
    const dayOf = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);
    return deploymentsForWeek(list.map(d => ({ day: dayOf(d.at), repo: d.repo })), week, prior);
  } catch (err) {
    console.error('[send-weekly-summary] deployments read failed', err);
    return { error: true };
  }
}

/**
 * The week's Instagram time against the 90 days before it, from the account's
 * own tracking. Null (no section) when it was never tracked or the read failed.
 */
async function loadInstagramWeek(uid, week) {
  try {
    const snap = await db.doc(`users/${uid}/data/screenTime`).get();
    return summarizeUsageWeek(snap.data()?.days, week.days);
  } catch (err) {
    console.error('[send-weekly-summary] screen time read failed', err);
    return null;
  }
}

/**
 * SVG → PNG for the email's line charts, via resvg (a native module). Loaded
 * once and lazily; if it can't load on this platform the charts fall back to
 * the table-cell dots rather than taking the email down with them.
 */
let rasterizerPromise = null;
function loadRasterizer() {
  if (!rasterizerPromise) {
    rasterizerPromise = import('@resvg/resvg-js')
      .then(({ Resvg }) => (svg, width = CHART_WIDTH) => new Resvg(svg, {
        fitTo: { mode: 'width', value: width * CHART_SCALE },
        background: '#ffffff',
      }).render().asPng())
      .catch(err => {
        console.error('[send-weekly-summary] resvg unavailable — charts fall back to dots', err);
        return null;
      });
  }
  return rasterizerPromise;
}

/** Build (but don't send) the email for one user. Returns null on an empty week
 *  unless `force` — a manual "send me one now" should always produce something
 *  rather than silently doing nothing. */
async function buildEmail(uid, userData, todayKey, { force = false } = {}) {
  const week = lastCompleteWeek(todayKey);
  const prior = previousWeek(week);
  // The goals table's rolling met-rate scores the trailing TREND_WEEKS weeks,
  // so the workout pull has to reach back that far too. dailyLog and weightLog
  // arrive whole and need no widening; workouts are the one range query.
  // Without this the older weeks come back with no sessions in them, which
  // reads as a run of missed workout goals rather than as missing data.
  // The 10-month column reaches further still, so take the earliest of all.
  const trendStart = shiftKey(week.start, -7 * (TREND_WEEKS - 1));
  const monthWeeks = trendMonthWeeks(week);
  const monthStart = monthWeeks.length ? monthWeeks[monthWeeks.length - 1].start : week.start;
  const from = [trendStart, monthStart, prior.start].sort()[0];
  const data = await loadUserWeekData(uid, userData, from, shiftKey(week.end, 1));
  // The Week Plan's goal tiles, recomputed for the finished week. Every input
  // is a synced user-doc field; a goal configured only in localStorage on one
  // device can't be seen from here, which is why the tally reads
  // workoutWeeklyGoals rather than the browser's copy.
  const goalsConfig = {
    workoutWeeklyGoals: userData.workoutWeeklyGoals || null,
    workoutTypeCategories: userData.workoutTypeCategories || null,
    saunaGoal: userData.saunaGoal,
    nutritionGoals: userData.nutritionGoals || null,
  };
  // The habit countdown runs from today (New York), as a Date whose local
  // fields are that day, which is how habitAutoPromote reads dates.
  const [ty, tm, td] = String(todayKey).split('-').map(Number);
  const asOf = new Date(ty, tm - 1, td, 12);
  const stats = summarizeWeek(data, week, { withProgress: true, goalsConfig, asOf });
  if (!force && isEmptyWeek(stats)) return null;
  const priorStats = summarizeWeek(data, prior);
  // Gated on the ACCOUNT, not the recipient list: the owner can add a second
  // address to their own summary and it stays their mail, but someone else's
  // summary must never carry the user numbers even if it lands in the same
  // inbox.
  const isOwner = String(userData.email || '').trim().toLowerCase() === OWNER_EMAIL;
  const growth = isOwner ? await loadAdminGrowth() : null;
  // Every account: the Adjustments callout is the user's own recipes. The
  // stage chart below stays owner-only.
  const recipes = await loadRecipes(uid);
  const email = renderWeeklySummary({
    rasterize: await loadRasterizer(),
    stats,
    priorStats,
    goals: userData.nutritionGoals || null,
    bodyStats: userData.bodyStats || null,
    name: userData.displayName || '',
    adminGrowth: growth?.series || null,
    adminActiveUsers: growth?.activeUsers || null,
    adminNewUsers: growth?.newUsers ?? null,
    recipeStages: isOwner ? await loadRecipeStages(uid, userData, recipes) : null,
    claudeAsks: isOwner ? await loadClaudeAsks(uid, week, prior, todayKey) : null,
    deployments: isOwner ? await loadDeployments(week, prior) : null,
    instagram: await loadInstagramWeek(uid, week),
    adjustmentsDue: adjustmentsDueFrom(recipes, data.dailyLog, week),
  });
  return { ...email, week };
}

export default async function handler(req, res) {
  if (req.method === 'POST') return handleManual(req, res);
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const secret = process.env.CRON_SECRET;
  if (secret) {
    const ok = (req.headers.authorization || '') === `Bearer ${secret}` || req.query?.secret === secret;
    if (!ok) return res.status(401).json({ error: 'Unauthorized' });
  }

  const { hour, dayOfWeek, dateKey } = eastern();
  const summary = { scanned: 0, due: 0, sent: 0, skippedEmpty: 0, errors: [] };

  try {
    // Only opted-in users. Nested map subfields are auto-indexed, but if that
    // query ever fails (index exclusion, legacy data) fall back to the full
    // scan the other crons do rather than silently sending nothing.
    let snap;
    try {
      snap = await db.collection('users').where('reminderSettings.weeklySummary', '==', true).get();
    } catch {
      snap = await db.collection('users').get();
    }
    for (const docSnap of snap.docs) {
      summary.scanned++;
      const uid = docSnap.id;
      const data = docSnap.data() || {};
      const s = data.reminderSettings || {};
      if (!s.weeklySummary) continue;

      const targetDay = Number.isFinite(Number(s.weeklySummaryDay)) ? Number(s.weeklySummaryDay) : 0;
      const targetHour = parseInt(String(s.weeklySummaryTime || '08:00').slice(0, 2), 10);
      if (dayOfWeek !== targetDay || hour !== targetHour) continue;

      const week = lastCompleteWeek(dateKey);
      // The sent-stamp lives OUTSIDE reminderSettings on purpose: saving the
      // settings form rewrites that whole map, which would wipe the stamp and
      // let the same week go out twice.
      if (data.weeklySummarySentWeek === week.end) continue;
      summary.due++;

      const to = summaryRecipients(s, data.email);
      if (to.length === 0) continue;

      try {
        const email = await buildEmail(uid, data, dateKey);
        if (!email) { summary.skippedEmpty++; continue; }
        await sendMail({ to, subject: email.subject, text: email.text, html: email.html, attachments: email.attachments });
        await docSnap.ref.update({ weeklySummarySentWeek: week.end });
        summary.sent++;
      } catch (err) {
        summary.errors.push({ uid, err: err.message });
      }
    }
    return res.status(200).json({ ok: true, ...summary, hour, dayOfWeek, dateKey });
  } catch (err) {
    console.error('send-weekly-summary fatal:', err);
    return res.status(500).json({ error: err.message, partial: summary });
  }
}

// POST — user-triggered preview. Authenticated so a summary of someone's meals,
// weight and habits can never be mailed by an anonymous caller.
async function handleManual(req, res) {
  const match = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ error: 'Sign in first.' });
  let uid;
  let tokenEmail = '';
  try {
    const decoded = await getAuth().verifyIdToken(match[1]);
    uid = decoded.uid;
    tokenEmail = decoded.email || '';
  } catch {
    return res.status(401).json({ error: 'Session expired — sign in again.' });
  }

  const body = req.body || {};
  const requested = cleanEmails(body.emails);

  try {
    const userSnap = await db.doc(`users/${uid}`).get();
    const data = userSnap.exists ? userSnap.data() : {};
    const to = requested.length > 0
      ? requested
      : summaryRecipients(data.reminderSettings || {}, tokenEmail || data.email);
    if (to.length === 0) return res.status(400).json({ error: 'No valid recipient email.' });

    const { dateKey } = eastern();
    // The verified token email backfills a user doc that never stored one, so a
    // "send me one now" from the owner still gets the owner's sections.
    const email = await buildEmail(uid, { ...data, email: data.email || tokenEmail }, dateKey, { force: true });
    await sendMail({ to, subject: email.subject, text: email.text, html: email.html, attachments: email.attachments });
    return res.status(200).json({ ok: true, sentTo: to, week: email.week.label });
  } catch (err) {
    console.error('send-weekly-summary manual error:', err);
    return res.status(500).json({ error: err.message || 'Unknown error' });
  }
}
