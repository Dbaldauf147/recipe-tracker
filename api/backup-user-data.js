// GET /api/backup-user-data — daily cron (declared in vercel.json).
//
// Independent safety net: snapshots every user's dailyLog + recipes + habit
// data (habits + habitLog) to users/{uid}/backups/{type}_{YYYY-MM-DD}, keeping
// the newest KEEP per type. Runs server-side so it survives any client bug.
// Skips empty docs so a transient empty state never replaces a good backup.
//
// Then, right after that day's dailyLog backup, it moves days older than 60
// days out of the live dailyLog doc into users/{uid}/dailyLogArchive/{YYYY-MM}
// (see src/utils/dailyLogArchive.js) and copies each month it touched to
// backups/dailyLogArchive_{YYYY-MM}. Those month copies are one per month,
// overwritten, never pruned — the dated dailyLog backups only cover the live
// window once days have been archived.
// Auth: CRON_SECRET.

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { loadHabitLogAdmin } from './_data/habitLogYears.js';
import { sweepDailyLogArchiveAdmin } from './_data/dailyLogArchive.js';
import { ARCHIVE_COLLECTION } from '../src/utils/dailyLogArchive.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const db = getFirestore();
const KEEP = 30;

function dateKeyET(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = Object.fromEntries(fmt.formatToParts(now).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

function countDailyLogEntries(log) {
  if (!log || typeof log !== 'object') return 0;
  let n = 0;
  for (const d of Object.keys(log)) n += Array.isArray(log[d]?.entries) ? log[d].entries.length : 0;
  return n;
}

// Total habit marks across all periods: habitLog[periodKey][habitId] = mark.
function countHabitMarks(log) {
  if (!log || typeof log !== 'object') return 0;
  let n = 0;
  for (const k of Object.keys(log)) {
    const bucket = log[k];
    if (bucket && typeof bucket === 'object') n += Object.keys(bucket).length;
  }
  return n;
}

async function prune(uid, type) {
  const col = db.collection(`users/${uid}/backups`);
  const snap = await col.where('type', '==', type).get();
  const docs = snap.docs.sort((a, b) => (b.data().date || '').localeCompare(a.data().date || ''));
  for (let i = KEEP; i < docs.length; i++) await docs[i].ref.delete();
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = req.headers.authorization || '';
    if (header !== `Bearer ${secret}` && req.query?.secret !== secret) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }

  const date = dateKeyET();
  const summary = {
    date, users: 0, dailyLogBackups: 0, recipesBackups: 0, habitsBackups: 0,
    habitLogBackups: 0, restaurantsBackups: 0, ingredientsBackups: 0,
    biomarkersBackups: 0,
    archivedDays: 0, archiveMonths: 0, errors: [],
  };

  try {
    const snap = await db.collection('users').get();
    for (const u of snap.docs) {
      const uid = u.id;
      summary.users++;
      try {
        // Habit data lives on the main user doc (already fetched as `u`).
        const udata = u.data() || {};
        const habits = udata.habits;
        if (Array.isArray(habits) && habits.length > 0) {
          await db.doc(`users/${uid}/backups/habits_${date}`).set({
            type: 'habits', date, count: habits.length, data: habits, savedAt: new Date().toISOString(),
          });
          summary.habitsBackups++;
          await prune(uid, 'habits');
        }

        // Marks moved to users/{uid}/habitLog/{YYYY}; loadHabitLogAdmin reads
        // there and still picks up the legacy user-doc field for anyone not yet
        // migrated. Without this the daily backup would quietly start saving
        // nothing — the one failure you'd only notice when you needed it.
        const habitLog = await loadHabitLogAdmin(db, uid, udata);
        const habitMarks = countHabitMarks(habitLog);
        if (habitMarks > 0) {
          await db.doc(`users/${uid}/backups/habitLog_${date}`).set({
            type: 'habitLog', date, count: habitMarks, data: habitLog, savedAt: new Date().toISOString(),
          });
          summary.habitLogBackups++;
          await prune(uid, 'habitLog');
        }

        const dl = await db.doc(`users/${uid}/data/dailyLog`).get();
        const log = dl.exists ? (dl.data().log || {}) : null;
        if (log && countDailyLogEntries(log) > 0) {
          await db.doc(`users/${uid}/backups/dailyLog_${date}`).set({
            type: 'dailyLog', date, count: countDailyLogEntries(log), data: log, savedAt: new Date().toISOString(),
          });
          summary.dailyLogBackups++;
          await prune(uid, 'dailyLog');
        }

        // Archive only once today's backup exists (or there was nothing to
        // back up), and never let it take the remaining backups down with it.
        if (log && Object.keys(log).length > 0) {
          try {
            const sweep = await sweepDailyLogArchiveAdmin(db, uid, date);
            summary.archivedDays += sweep.movedDays;
            for (const month of sweep.months) {
              const a = await db.doc(`users/${uid}/${ARCHIVE_COLLECTION}/${month}`).get();
              if (!a.exists) continue;
              await db.doc(`users/${uid}/backups/dailyLogArchive_${month}`).set({
                type: 'dailyLogArchive', month, date, count: a.data().entries || 0,
                data: a.data().log, savedAt: new Date().toISOString(),
              });
              summary.archiveMonths++;
            }
            for (const e of sweep.errors) summary.errors.push({ uid, err: `archive ${e}` });
          } catch (err) {
            summary.errors.push({ uid, err: `archive: ${err.message}` });
          }
        }

        const rc = await db.doc(`users/${uid}/data/recipes`).get();
        const recipes = rc.exists ? (rc.data().recipes || []) : null;
        if (Array.isArray(recipes) && recipes.length > 0) {
          await db.doc(`users/${uid}/backups/recipes_${date}`).set({
            type: 'recipes', date, count: recipes.length, data: recipes, savedAt: new Date().toISOString(),
          });
          summary.recipesBackups++;
          await prune(uid, 'recipes');
        }

        // Eating Out list and the ingredient DB. Both are single arrays on the
        // user doc that every edit rewrites whole, which is exactly the shape
        // that loses everything to one bad write — and neither was covered
        // here. `udata` is already in hand, so this costs one write each.
        const restaurants = udata.restaurants;
        if (Array.isArray(restaurants) && restaurants.length > 0) {
          await db.doc(`users/${uid}/backups/restaurants_${date}`).set({
            type: 'restaurants', date, count: restaurants.length, data: restaurants, savedAt: new Date().toISOString(),
          });
          summary.restaurantsBackups++;
          await prune(uid, 'restaurants');
        }

        // Ingredients moved to users/{uid}/data/ingredients; read there first
        // and keep the legacy field as a fallback, or this backup would quietly
        // start saving nothing — same trap as habitLog above.
        const ing = await db.doc(`users/${uid}/data/ingredients`).get();
        const subIngredients = ing.exists ? ing.data().ingredients : undefined;
        const ingredients = Array.isArray(subIngredients) && subIngredients.length > 0
          ? subIngredients
          : udata.ingredientsDb;
        if (Array.isArray(ingredients) && ingredients.length > 0) {
          await db.doc(`users/${uid}/backups/ingredientsDb_${date}`).set({
            type: 'ingredientsDb', date, count: ingredients.length, data: ingredients, savedAt: new Date().toISOString(),
          });
          summary.ingredientsBackups++;
          await prune(uid, 'ingredientsDb');
        }

        // Entered by hand once a year, with no other copy.
        const bio = await db.doc(`users/${uid}/data/biomarkers`).get();
        const bioYears = bio.exists ? bio.data().years : null;
        if (bioYears && Object.keys(bioYears).length > 0) {
          await db.doc(`users/${uid}/backups/biomarkers_${date}`).set({
            type: 'biomarkers', date, count: Object.keys(bioYears).length, data: bioYears, savedAt: new Date().toISOString(),
          });
          summary.biomarkersBackups++;
          await prune(uid, 'biomarkers');
        }
      } catch (err) {
        summary.errors.push({ uid, err: err.message });
      }
    }
    return res.status(200).json({ ok: true, ...summary });
  } catch (err) {
    console.error('backup-user-data fatal:', err);
    return res.status(500).json({ error: err.message, partial: summary });
  }
}
