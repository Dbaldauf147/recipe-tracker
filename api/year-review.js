// The Year in Review page: one year across Prep Day, Rally, Wealth Architect,
// the Gratitude Journal and Sudoku Coach.
//
// GET  /api/year-review?year=YYYY → { year, today, apps: { prepday, rally,
//      wealth, gratitude, sudoku } }, each { status, data? , reason? }:
//        'ok'     data is that app's year
//        'setup'  something has to be connected first
//        'error'  it couldn't be read; the other apps still answer
// POST /api/year-review { sudoku: { name, ids } } remembers which Sudoku Coach
//      profile is yours, once one of the ids turns out to hold games.
//
// OWNER ONLY. The other apps' keys belong to one person, and what comes back is
// their money and their journal, so unlike the older cross-app proxies this one
// checks who is asking: a Firebase ID token for OWNER_EMAIL, or nothing.
//
// Env: RALLY_EXPORT_KEY, GRATITUDE_EXPORT_KEY, WEALTH_SYNC_SECRET (all already
// used by the older bridges); optional RALLY_BASE_URL, GRATITUDE_BASE_URL,
// WEALTH_BASE_URL, SUDOKU_BASE_URL.

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { loadArchiveMonthsAdmin } from './_data/dailyLogArchive.js';
import { loadHabitLogAdmin } from './_data/habitLogYears.js';
import { flattenArchive, mergeArchiveUnder } from '../src/utils/dailyLogArchive.js';
import { OWNER_EMAIL } from '../src/utils/pageAccess.js';
import { prepDayYear, sudokuYear, etDay, defaultYear } from '../src/utils/yearReview.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const db = getFirestore();
const TIMEOUT_MS = 25_000;
const env = k => (process.env[k] || '').trim();
const base = (k, fallback) => (env(k) || fallback).replace(/\/+$/, '');
const SUDOKU = () => base('SUDOKU_BASE_URL', 'https://sudoku-solver-nine-ivory.vercel.app');

const ok = data => ({ status: 'ok', data });
const setup = reason => ({ status: 'setup', reason });
const failed = reason => ({ status: 'error', reason });

async function getJson(url, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const data = await r.json().catch(() => null);
  return { status: r.status, data };
}

/** Another app's /api/year-review. */
async function readApp({ name, url, header, key, keyName, year }) {
  if (!key) return setup(`${keyName} isn't set on Prep Day.`);
  const { status, data } = await getJson(`${url}/api/year-review?year=${year}`, { [header]: key });
  if (status === 200 && data?.year === year) return ok(data);
  if (status === 401) return setup(`${name} didn't accept ${keyName}.`);
  if (status === 503) return setup(data?.error || `${name} isn't set up to share this yet.`);
  // An app without the route answers with its own page, not JSON.
  if (!data || status === 404) return failed(`${name} doesn't have its year-in-review export yet.`);
  return failed(data.error || `${name} answered ${status}.`);
}

async function readPrepDay(uid, userData, year, today) {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  // The meal archive is read directly, not through loadDailyLogAdmin, which
  // shrugs off a failed read: a year missing its archive would look like a
  // quiet year rather than an unread one.
  const [liveSnap, archive, workoutSnap, habitLog] = await Promise.all([
    db.doc(`users/${uid}/data/dailyLog`).get(),
    loadArchiveMonthsAdmin(db, uid),
    db.collection(`users/${uid}/workouts`).where('date', '>=', from).where('date', '<=', to).get(),
    loadHabitLogAdmin(db, uid, userData),
  ]);
  return ok(prepDayYear({
    dailyLog: mergeArchiveUnder(flattenArchive(archive), liveSnap.exists ? liveSnap.data().log || {} : {}),
    workouts: workoutSnap.docs.map(d => d.data()),
    weightLog: userData.weightLog,
    habits: userData.habits,
    habitLog,
    categories: userData.workoutTypeCategories,
    stretchRoutines: userData.stretchRoutines,
    year,
    today,
  }));
}

async function sudokuGames(collection, id) {
  const { status, data } = await getJson(`${SUDOKU()}/api/games?collection=${collection}${id ? `&profile=${id}` : ''}`);
  if (status !== 200 || !Array.isArray(data?.games)) throw new Error(`Sudoku Coach answered ${status}`);
  return data.games;
}

async function readSudoku(profile, year, today) {
  if (!profile) return setup('Tell Prep Day which Sudoku Coach profile is yours.');
  const [stats, abandoned] = await Promise.all([
    sudokuGames('stats', profile.id),
    sudokuGames('abandoned', profile.id).catch(() => null),
  ]);
  return { ...ok(sudokuYear({ stats, abandoned, year, today })), profile: profile.name || 'Guest' };
}

const settle = (name, p) => p.catch(err => {
  console.error(`year-review ${name}:`, err);
  return failed(err?.name === 'TimeoutError' ? `${name} took too long to answer.` : `${name} couldn't be read.`);
});

async function connectSudoku(res, ref, body) {
  const name = String(body?.name || '').trim().slice(0, 80);
  const ids = (Array.isArray(body?.ids) ? body.ids : []).map(String).slice(0, 2);
  // '' is the Guest dataset; a profile's id is 16 hex characters.
  if (!ids.length || !ids.every(id => id === '' || /^[0-9a-f]{16}$/.test(id))) {
    return res.status(400).json({ error: 'Enter your Sudoku Coach profile.' });
  }
  let found = null;
  try {
    for (const id of ids) {
      if ((await sudokuGames('stats', id)).length) { found = id; break; }
    }
  } catch {
    return res.status(502).json({ error: "Couldn't reach Sudoku Coach. Try again in a minute." });
  }
  if (found === null) {
    return res.status(404).json({ error: name ? `No finished games under “${name}” with that passphrase.` : 'No finished games on the Guest profile.' });
  }
  await ref.set({ sudoku: { id: found, name } }, { merge: true });
  return res.status(200).json({ ok: true });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const match = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ error: 'Sign in first.' });
  let decoded;
  try { decoded = await getAuth().verifyIdToken(match[1]); }
  catch { return res.status(401).json({ error: 'Session expired — sign in again.' }); }
  if ((decoded.email || '').toLowerCase() !== OWNER_EMAIL) return res.status(403).json({ error: 'Not available on this account.' });
  const { uid } = decoded;
  const settingsRef = db.doc(`users/${uid}/data/yearReview`);

  try {
    if (req.method === 'POST') return await connectSudoku(res, settingsRef, req.body?.sudoku);

    const today = etDay(new Date());
    const year = req.query?.year ? Number(req.query.year) : defaultYear(today);
    if (!Number.isInteger(year) || year < 2000 || year > Number(today.slice(0, 4))) return res.status(400).json({ error: 'Pick a year up to this one.' });

    const [userSnap, settingsSnap] = await Promise.all([db.doc(`users/${uid}`).get(), settingsRef.get()]);
    const userData = userSnap.exists ? userSnap.data() : {};
    const sudokuProfile = settingsSnap.exists ? settingsSnap.data().sudoku || null : null;

    const [prepday, rally, wealth, gratitude, sudoku] = await Promise.all([
      settle('Prep Day', readPrepDay(uid, userData, year, today)),
      settle('Rally', readApp({ name: 'Rally', url: base('RALLY_BASE_URL', 'https://rally-seven-theta.vercel.app'), header: 'x-export-key', key: env('RALLY_EXPORT_KEY'), keyName: 'RALLY_EXPORT_KEY', year })),
      settle('Wealth Architect', readApp({ name: 'Wealth Architect', url: base('WEALTH_BASE_URL', 'https://wealth-architect-delta.vercel.app'), header: 'x-wealth-sync-secret', key: env('WEALTH_SYNC_SECRET'), keyName: 'WEALTH_SYNC_SECRET', year })),
      settle('Gratitude Journal', readApp({ name: 'Gratitude Journal', url: base('GRATITUDE_BASE_URL', 'https://gratitude-website.vercel.app'), header: 'x-export-key', key: env('GRATITUDE_EXPORT_KEY'), keyName: 'GRATITUDE_EXPORT_KEY', year })),
      settle('Sudoku Coach', readSudoku(sudokuProfile, year, today)),
    ]);
    return res.status(200).json({ year, today, apps: { prepday, rally, wealth, gratitude, sudoku } });
  } catch (err) {
    console.error('year-review failed:', err);
    return res.status(500).json({ error: 'Could not load your year. Try again.' });
  }
}
