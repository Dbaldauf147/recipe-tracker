// GET /api/send-meal-prompt — hourly cron (declared in vercel.json crons).
//
// Iterates every user with reminderSettings and sends meal-log / weight
// reminders that are due THIS hour in Eastern Time, when the user is
// behind on logging. Idempotent within the day via reminderSettings.lastFoodSent
// and reminderSettings.lastWeightSent date keys on the user doc.
//
// Auth: Vercel cron requests carry an `Authorization: Bearer <CRON_SECRET>`
// header when CRON_SECRET is set on the project. Manual invocations need
// the same header or query (?secret=...).

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { sendMail } from '../lib/mailer.js';
import { renderMealReminder } from '../lib/mealReminderEmail.js';
import { sendExpoPush, deadTokensFrom } from '../lib/expoPush.js';
import { habitsPinnedToday, weekKeyOfDate } from './_data/habitPeriods.js';
import { loadHabitLogAdmin } from './_data/habitLogYears.js';
import { weekWeighWindowDays } from '../src/utils/weighWindow.js';
// Same count the web left-nav badge uses, so the icon and the site agree.
import { countOutstandingHabits, weeklyDueIn } from '../src/utils/habitOutstanding.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const db = getFirestore();

const ET_OPTS = { timeZone: 'America/New_York', hour12: false };

// Returns { hour, dayOfWeek, dateKey } in America/New_York. dayOfWeek is
// 0=Sun..6=Sat to match the client's foodLogDays convention.
function eastern(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    ...ET_OPTS,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', weekday: 'short',
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map(p => [p.type, p.value]));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return {
    hour: parseInt(parts.hour, 10),
    dayOfWeek: dow,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/**
 * The Eastern calendar day as a Date whose LOCAL fields read back as that day.
 *
 * Everything in habitOutstanding.js asks a Date for `getFullYear/getMonth/
 * getDate/getDay` — i.e. the day in the runtime's own zone, which on Vercel is
 * UTC. Left to `new Date()` the habit count therefore rolled over at 8pm
 * Eastern: for four hours every evening it measured TOMORROW's habits against
 * today's marks, so the badge jumped to a full count at 8pm, anything logged
 * after that didn't bring it down, and at actual midnight nothing had changed —
 * which is exactly when the icon most needed a new number.
 *
 * Building the Date from the ET parts fixes that wherever the server runs: the
 * fields the helpers read are the ones the user's own calendar shows.
 */
function easternDate(dateKey) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

function parseEmails(settings) {
  if (Array.isArray(settings?.emails) && settings.emails.length > 0) {
    return settings.emails.filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  }
  if (settings?.email) return [settings.email];
  return [];
}

// Stable "which week is it" parity for biweekly cadence: whole weeks since the
// Unix epoch, mod 2. 0 = week "A", 1 = week "B". Timezone-stable (uses the ET
// date key), so a biweekly row fires on the same alternating weeks everywhere.
function weekParityOf(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const weeks = Math.floor(Date.UTC(y, m - 1, d) / (7 * 86400000));
  return weeks % 2; // 0 or 1
}

// Recipients due to receive a reminder on the given weekday (0=Sun..6=Sat) and
// week parity (0/1). Per-email `emailSchedules` [{ email, days[], cadence?,
// week? }] take precedence: an address only gets mail on the weekdays it lists,
// and biweekly rows only on their matching alternating week ('A'=parity 0,
// 'B'=parity 1). Falls back to the flat `emails` list (all days) when no
// schedules are configured.
function recipientsForDay(settings, dow, parity) {
  const sched = settings?.emailSchedules;
  if (Array.isArray(sched) && sched.length > 0) {
    const out = [];
    for (const row of sched) {
      const email = (row?.email || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
      const days = Array.isArray(row.days) ? row.days : null;
      // No days specified = every day (treat as unrestricted).
      if (days && days.length > 0 && !days.includes(dow)) continue;
      // Biweekly: skip on the off week. 'A' → even parity, 'B' → odd parity.
      if (row.cadence === 'biweekly') {
        const wantParity = row.week === 'B' ? 1 : 0;
        if (parity !== wantParity) continue;
      }
      out.push(email);
    }
    return out;
  }
  return parseEmails(settings);
}

// Per-device Expo push tokens registered by the mobile app. Deduped so the
// same device (re-registered across launches) only gets one push.
function getPushTokens(data) {
  const raw = Array.isArray(data?.expoPushTokens) ? data.expoPushTokens : [];
  return Array.from(new Set(raw.filter(t => typeof t === 'string' && t.length > 0)));
}

// Send a reminder push to all of a user's devices and prune any Expo reports as
// dead. Best-effort: returns true if at least the send was attempted without
// throwing.
//
// `badge` is the whole app-icon count, NOT "how many things this push is about".
// iOS treats the APNs badge as an ABSOLUTE SET, so the hardcoded `badge: 1` this
// used to send wiped the real count off the icon — the app computes it (see the
// mobile `computeBadgeCount`), then the next reminder push overwrote 20 with 1
// and it stayed 1 until the app was opened again. A caller with no meaningful
// number omits it, and then the icon keeps whatever the app last set.
async function pushToUser(ref, tokens, { title, body, badge }) {
  if (tokens.length === 0) return false;
  const msg = { sound: 'default', priority: 'high', channelId: 'reminders' };
  if (Number.isFinite(badge)) msg.badge = Math.max(0, Math.round(badge));
  const { tickets } = await sendExpoPush(
    tokens.map(to => ({ to, title, body, ...msg })),
  );
  const dead = deadTokensFrom(tokens, tickets);
  if (dead.length > 0) {
    await ref.update({ expoPushTokens: FieldValue.arrayRemove(...dead) }).catch(() => {});
  }
  return true;
}

/**
 * Move the app-icon number without saying anything.
 *
 * A closed app cannot change its own badge — iOS only writes it when the app
 * runs or a push arrives. Reminder pushes carry the count, but they fire once
 * at their hour, so between them the icon keeps whatever it last heard while
 * habits come due through the day. That is the "icon says 1, app says twelve"
 * gap, and the only mechanism iOS offers to close it is a silent push.
 *
 * `_contentAvailable` with no title, body or sound is the silent form: iOS
 * updates the badge and shows nothing. Delivery is explicitly best-effort — the
 * system throttles these — so the icon ends up usually right rather than
 * always right, and the app still recomputes the truth the moment it opens.
 */
async function pushBadgeOnly(ref, tokens, badge) {
  if (tokens.length === 0 || !Number.isFinite(badge)) return false;
  const { tickets } = await sendExpoPush(
    tokens.map(to => ({
      to,
      badge: Math.max(0, Math.round(badge)),
      _contentAvailable: true,
      priority: 'normal',
    })),
  );
  const dead = deadTokensFrom(tokens, tickets);
  if (dead.length > 0) {
    await ref.update({ expoPushTokens: FieldValue.arrayRemove(...dead) }).catch(() => {});
  }
  return true;
}

// ── Server-side mirror of WeightTracker.jsx's weigh-schedule logic ──
// The client only prompts on scheduled weigh-in days; without this the cron
// would email "log your weight" every single day a user with a weekly/monthly
// cadence didn't log, which reads as spam even though they're on track.
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_MAP = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function getWeighSettings(bodyStats) {
  const s = bodyStats || {};
  return {
    repeatEvery: s.weighRepeatEvery || 1,
    repeatUnit: s.weighRepeatUnit || 'week',
    weekDays: s.weighWeekDays || ['monday'],
    monthOption: s.weighMonthOption || 'day',
    monthDay: s.weighMonthDay || 1,
    monthWeek: s.weighMonthWeek || '1st',
    monthWeekday: s.weighMonthWeekday || 'monday',
  };
}

// Day-of-week for a Y/M/D (m 1-based) computed in UTC so it's timezone-stable.
function dowOf(y, m, d) {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function daysBetween(fromKey, toKey) {
  const [y1, m1, d1] = fromKey.split('-').map(Number);
  const [y2, m2, d2] = toKey.split('-').map(Number);
  return Math.floor((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

// Shift a Y-M-D key by n days (n may be negative), returning a zero-padded key.
function addDays(dateKey, n) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

// Tolerance band: true if any weigh-in falls within the last `toleranceDays`
// days up to and including today (cron date). Used to suppress the weight
// reminder when the user has effectively already weighed in — covers same-day
// logs that land just after the reminder hour and any date-boundary off-by-one,
// so "I already logged my weight" doesn't still get nagged. Lexicographic
// compare is safe because both keys are zero-padded YYYY-MM-DD.
function weighedWithin(weightLog, dateKey, toleranceDays) {
  if (!Array.isArray(weightLog)) return false;
  const minKey = addDays(dateKey, -toleranceDays);
  return weightLog.some(e => e?.date && e.date >= minKey && e.date <= dateKey);
}

function isWeighDay(y, m, d, dow, settings) {
  const { repeatUnit, weekDays, monthOption, monthDay, monthWeek, monthWeekday } = settings;
  if (repeatUnit === 'day') return true;
  if (repeatUnit === 'week') {
    return (weekDays || ['monday']).includes(DAY_NAMES[dow]);
  }
  if (repeatUnit === 'month') {
    if (monthOption === 'day') return d === (monthDay || 1);
    const weekNum = { '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, last: -1 };
    const targetDow = DAY_MAP[monthWeekday || 'monday'];
    if (weekNum[monthWeek] === -1) {
      let dd = new Date(Date.UTC(y, m, 0)).getUTCDate(); // last day of month m
      while (dowOf(y, m, dd) !== targetDow) dd--;
      return d === dd;
    }
    const n = weekNum[monthWeek] || 1;
    let count = 0;
    for (let dd = 1; dd <= d; dd++) if (dowOf(y, m, dd) === targetDow) count++;
    return count === n && dow === targetDow;
  }
  if (repeatUnit === 'year') return m === 1 && d === 1;
  return false;
}

// True only if today is a scheduled weigh day AND the user is due (hasn't
// logged within the cadence). Mirrors WeightTracker.jsx shouldWeighToday.
function shouldWeighToday(weightLog, bodyStats, dateKey, dow) {
  const settings = getWeighSettings(bodyStats);
  const log = Array.isArray(weightLog)
    ? weightLog.filter(e => e?.date).sort((a, b) => a.date.localeCompare(b.date))
    : [];
  if (log.length === 0) return true; // never logged → always due
  const last = log[log.length - 1].date;
  const days = daysBetween(last, dateKey);
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!isWeighDay(y, m, d, dow, settings)) return false;
  if (settings.repeatUnit === 'day') return days >= settings.repeatEvery;
  if (settings.repeatUnit === 'week') {
    // An early weigh-in (after the previous weigh day) covers this one.
    return days >= weekWeighWindowDays(i => {
      const [yy, mm, dd] = addDays(dateKey, -i).split('-').map(Number);
      return isWeighDay(yy, mm, dd, dowOf(yy, mm, dd), settings);
    }, settings.repeatEvery);
  }
  if (settings.repeatUnit === 'month') {
    return !log.some(e => e.date.startsWith(dateKey.slice(0, 7)));
  }
  return days >= 7;
}

// Habit reminders fire in the morning of the day a weekly habit is pinned to,
// as a heads-up rather than an end-of-day nag.
const HABIT_REMINDER_HOUR = 8;

/**
 * Weekly habits pinned to today that STILL have no mark for this week.
 *
 * Only pinned habits are considered — see habitsPinnedToday. The week bucket is
 * the Sunday-anchored key the Habits page writes; getting that wrong would make
 * every logged habit look unlogged, which is exactly why the key now lives in
 * one shared module.
 */
async function pendingPinnedHabits(data, dateKey, dayOfWeek, loadLog) {
  // An every-N-weeks habit (`weekEvery`) stays silent in its off weeks.
  const week = weekKeyOfDate(dateKey);
  const pinned = habitsPinnedToday(data.habits, dayOfWeek).filter(h => weeklyDueIn(h, week));
  if (pinned.length === 0) return [];
  const log = await loadLog();
  const bucket = log?.[week] || {};
  return pinned.filter(h => {
    const mark = bucket[h.id];
    return mark == null || mark === '';
  });
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = req.headers.authorization || '';
    const query = req.query?.secret;
    const ok = header === `Bearer ${secret}` || query === secret;
    if (!ok) return res.status(401).json({ error: 'Unauthorized' });
  }

  const { hour, dayOfWeek, dateKey } = eastern();
  // The same day as a Date, for the habit helpers — see easternDate.
  const etDate = easternDate(dateKey);
  const weekParity = weekParityOf(dateKey);
  const summary = { scanned: 0, foodSent: 0, weightSent: 0, foodPushed: 0, weightPushed: 0, habitPushed: 0, badgeSynced: 0, errors: [] };

  try {
    const snap = await db.collection('users').get();
    for (const docSnap of snap.docs) {
      summary.scanned++;
      const uid = docSnap.id;
      const data = docSnap.data() || {};
      // Normalised: habit reminders can apply to a user who has never touched
      // reminder settings, so `s` is no longer guaranteed to exist below.
      const s = data.reminderSettings || {};
      // Habit reminders are opt-OUT (`habitReminder: false` disables them):
      // there's no settings UI for them yet, and they can only fire for someone
      // who has deliberately pinned a weekly habit to a weekday, so they can't
      // surprise a user who hasn't asked for one.
      //
      // `habitLocalReminders` is set by the phone app once it is scheduling
      // habit reminders itself (it has notification permission and habit data
      // cached). When that's true the cron stands down for habits: the local
      // schedule fires at 8am in the DEVICE's timezone and works with no
      // signal at all — which is the point, since these reminders are for
      // habits the user pinned to a day and travels through. Sending from here
      // too would just double every nudge.
      //
      // The claim EXPIRES (`habitLocalAt`, re-stamped weekly by the app) so a
      // phone that's wiped, reinstalled, or simply never opened again hands
      // habit reminders back instead of silencing them forever. The window is
      // comfortably longer than the month of mornings the app queues up, so the
      // two schedules can't overlap and double up.
      const localClaim = s.habitLocalReminders === true
        && Date.now() - Date.parse(`${s.habitLocalAt || '1970-01-01'}T00:00:00Z`) < 30 * 86400000;
      const habitsOn = s.habitReminder !== false && !localClaim;
      if (!s.foodLogReminder && !s.weightReminder && !habitsOn) continue;
      // Day-aware recipients: an address only gets mail on its selected days.
      // Push goes to the user's own devices (state-aware, so it suppresses
      // itself when they already logged on another device). Skip the user only
      // when there's no way to reach them at all today.
      const to = recipientsForDay(s, dayOfWeek, weekParity);
      const pushTokens = getPushTokens(data);
      // Set by any reminder push below — each already carries the badge, so the
      // sync at the end has nothing left to say this hour.
      let pushedThisRun = false;
      if (to.length === 0 && pushTokens.length === 0) continue;

      // The habit log is the one expensive read here, so load it at most once
      // per user and share it between the badge count and the habit reminder.
      let habitLogPromise = null;
      const loadLog = () => {
        if (!habitLogPromise) habitLogPromise = loadHabitLogAdmin(db, uid, data);
        return habitLogPromise;
      };
      // Same trick for the daily log: badgeFor can run up to three times in one
      // pass (a food push, a weigh-in push and a habit push all carry a badge),
      // and each would otherwise re-read the same document.
      let dailyLogPromise = null;
      const loadDailyLog = () => {
        if (!dailyLogPromise) {
          dailyLogPromise = db.doc(`users/${uid}/data/dailyLog`).get()
            .then(snap => (snap.exists ? (snap.data().log || {}) : {}));
        }
        return dailyLogPromise;
      };
      // The app-icon badge is EVERYTHING outstanding: the manual habits still
      // owed, plus one each for a due meal log and a due weigh-in. Same rule as
      // the mobile notificationCount, so a push and the app can never put two
      // different numbers on the same icon, and the icon matches the count on
      // the gear inside the app.
      //
      // Returns null when there is nothing trustworthy to say, and the caller
      // then omits `badge` so the icon keeps whatever the app last set. Never
      // return 0 on failure: that would silently clear a real count.
      const badgeFor = async () => {
        if (!Array.isArray(data.habits) || data.habits.length === 0) return null;
        let count;
        try {
          count = countOutstandingHabits(data.habits, await loadLog(), data.habitAutomations, etDate);
        } catch {
          return null; // a badge is never worth failing the send over
        }
        // A due meal log and a due weigh-in, judged as of NOW rather than at
        // their reminder hour — the icon should say what is outstanding, not
        // what this particular run happens to be sending about.
        try {
          if (s.foodLogReminder && s.foodLogTime) {
            const targetHour = parseInt(String(s.foodLogTime).slice(0, 2), 10);
            const daysOk = Array.isArray(s.foodLogDays) ? s.foodLogDays.includes(dayOfWeek) : true;
            if (Number.isFinite(targetHour) && hour >= targetHour && daysOk) {
              const day = (await loadDailyLog())[dateKey] || {};
              const mainMeals = (day.entries || []).filter(e => ['breakfast', 'lunch', 'dinner'].includes(e.mealSlot)).length;
              const skipped = (day.skippedMeals || []).length;
              if (!day.daySkipped && (mainMeals + skipped) < 3) count += 1;
            }
          }
        } catch { /* a missing log just means no meal item on the badge */ }
        try {
          if (s.weightReminder && s.weightTime) {
            const targetHour = parseInt(String(s.weightTime).slice(0, 2), 10);
            const daysOk = Array.isArray(s.weightDays) ? s.weightDays.includes(dayOfWeek) : true;
            if (Number.isFinite(targetHour) && hour >= targetHour && daysOk
              && shouldWeighToday(data.weightLog, data.bodyStats, dateKey, dayOfWeek)
              && !weighedWithin(data.weightLog, dateKey, 1)) {
              count += 1;
            }
          }
        } catch { /* same — an unreadable schedule just doesn't add to it */ }
        return count;
      };

      // --- Food log reminder ---
      if (s.foodLogReminder && s.foodLogTime) {
        const targetHour = parseInt(String(s.foodLogTime).slice(0, 2), 10);
        const daysOk = Array.isArray(s.foodLogDays) ? s.foodLogDays.includes(dayOfWeek) : true;
        const alreadySent = s.lastFoodSent === dateKey;
        if (Number.isFinite(targetHour) && hour === targetHour && daysOk && !alreadySent) {
          // Count meals logged today on this user's dailyLog
          let mainMeals = 0;
          let skipped = 0;
          let daySkipped = false;
          let log = {};
          try {
            const logSnap = await db.doc(`users/${uid}/data/dailyLog`).get();
            log = logSnap.exists ? (logSnap.data().log || {}) : {};
            const day = log[dateKey] || {};
            mainMeals = (day.entries || []).filter(e => ['breakfast','lunch','dinner'].includes(e.mealSlot)).length;
            skipped = (day.skippedMeals || []).length;
            daySkipped = !!day.daySkipped;
          } catch { /* treat as zero */ }
          if (!daySkipped && (mainMeals + skipped) < 3) {
            const remaining = 3 - mainMeals - skipped;
            const goals = data.nutritionGoals || null;
            const { subject, text, html } = renderMealReminder({ remaining, log, dateKey, goals });
            let delivered = false;
            if (to.length > 0) {
              try {
                await sendMail({ to, subject, text, html });
                summary.foodSent++;
                delivered = true;
              } catch (err) {
                summary.errors.push({ uid, type: 'food', err: err.message });
              }
            }
            if (pushTokens.length > 0) {
              try {
                await pushToUser(docSnap.ref, pushTokens, {
                  title: 'Log your meals',
                  body: remaining === 1 ? '1 meal left to log today.' : `${remaining} meals left to log today.`,
                  badge: await badgeFor(),
                });
                summary.foodPushed++;
                pushedThisRun = true;
                delivered = true;
              } catch (err) {
                summary.errors.push({ uid, type: 'food-push', err: err.message });
              }
            }
            // Mark the day handled only if we reached the user on some channel,
            // so a transient failure can retry next hour instead of going silent.
            if (delivered) await docSnap.ref.update({ 'reminderSettings.lastFoodSent': dateKey });
          }
        }
      }

      // --- Weight reminder ---
      if (s.weightReminder && s.weightTime) {
        const targetHour = parseInt(String(s.weightTime).slice(0, 2), 10);
        const daysOk = Array.isArray(s.weightDays) ? s.weightDays.includes(dayOfWeek) : true;
        const alreadySent = s.lastWeightSent === dateKey;
        if (Number.isFinite(targetHour) && hour === targetHour && daysOk && !alreadySent) {
          // Only remind when today is a scheduled weigh-in day AND the user is
          // due per their cadence (bodyStats is synced to Firestore). This
          // matches the client so weekly/monthly weighers aren't emailed daily.
          let due = false;
          try {
            due = shouldWeighToday(data.weightLog, data.bodyStats, dateKey, dayOfWeek);
          } catch { /* if schedule can't be evaluated, skip rather than spam */ }
          // Even if the cadence says "due", don't nag when a weigh-in already
          // landed today or yesterday — the user has effectively logged this
          // period; this absorbs same-day logs just after the reminder hour.
          if (due && weighedWithin(data.weightLog, dateKey, 1)) due = false;
          if (due) {
            let delivered = false;
            if (to.length > 0) {
              try {
                await sendMail({
                  to,
                  subject: 'Prep Day — log your weight',
                  text:
                    `Don't forget to log your weight today.\n\n` +
                    `Log now: https://prep-day.com\n\n— Prep Day`,
                });
                summary.weightSent++;
                delivered = true;
              } catch (err) {
                summary.errors.push({ uid, type: 'weight', err: err.message });
              }
            }
            if (pushTokens.length > 0) {
              try {
                await pushToUser(docSnap.ref, pushTokens, {
                  title: 'Time to weigh in',
                  body: 'Log your weight in Prep Day.',
                  badge: await badgeFor(),
                });
                summary.weightPushed++;
                pushedThisRun = true;
                delivered = true;
              } catch (err) {
                summary.errors.push({ uid, type: 'weight-push', err: err.message });
              }
            }
            if (delivered) await docSnap.ref.update({ 'reminderSettings.lastWeightSent': dateKey });
          }
        }
      }

      // --- Habit reminder (weekly habits pinned to today) ---
      // Push-only: this is a phone nudge, not another email.
      if (habitsOn && pushTokens.length > 0 && hour === HABIT_REMINDER_HOUR
          && s.lastHabitSent !== dateKey) {
        try {
          const due = await pendingPinnedHabits(data, dateKey, dayOfWeek, loadLog);
          if (due.length > 0) {
            const names = due.map(h => String(h.name).trim());
            await pushToUser(docSnap.ref, pushTokens, {
              title: names.length === 1 ? `${names[0]} is due today` : `${names.length} habits due today`,
              body: names.length === 1
                ? 'Tap to log it in Prep Day.'
                : `${names.join(', ')} — tap to log them in Prep Day.`,
              // No `extra`: this push is about habits, already in the count.
              badge: await badgeFor(),
            });
            summary.habitPushed++;
            pushedThisRun = true;
            await docSnap.ref.update({ 'reminderSettings.lastHabitSent': dateKey });
          }
        } catch (err) {
          summary.errors.push({ uid, type: 'habit-push', err: err.message });
        }
      }

      // --- Badge sync ---
      // Keep the home-screen number honest between reminders. Every push above
      // already carries the count, but they fire once at their hour; this fills
      // the rest of the day, when habits come due and the icon would otherwise
      // sit on the last number it heard.
      //
      // Only when it CHANGED. `lastBadge` is what this cron last put on the
      // icon, so a steady count sends nothing at all and a typical day is a
      // handful of silent pushes rather than 24. A reminder push this hour has
      // already set the same number, so that path just records it.
      //
      // ONE EXCEPTION, at the first hour of the day: send regardless. `lastBadge`
      // only tracks what the CRON last said, and the app sets the icon too —
      // every foreground, every habit logged — so a count that matches
      // `lastBadge` is no proof the icon agrees. Midnight is the moment that
      // matters (yesterday's habits stop counting and today's start) and the one
      // moment nobody is holding the phone to fix it, so the day opens by
      // asserting the number rather than assuming it.
      const rollover = hour === 0;
      if (pushTokens.length > 0) {
        try {
          const badge = await badgeFor();
          if (Number.isFinite(badge) && (rollover || badge !== s.lastBadge)) {
            if (!pushedThisRun) {
              await pushBadgeOnly(docSnap.ref, pushTokens, badge);
              summary.badgeSynced++;
            }
            await docSnap.ref.update({ 'reminderSettings.lastBadge': badge });
          }
        } catch (err) {
          summary.errors.push({ uid, type: 'badge-sync', err: err.message });
        }
      }
    }
    return res.status(200).json({ ok: true, ...summary, hour, dayOfWeek, dateKey });
  } catch (err) {
    console.error('send-meal-prompt fatal:', err);
    return res.status(500).json({ error: err.message, partial: summary });
  }
}
