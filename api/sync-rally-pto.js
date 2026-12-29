// GET /api/sync-rally-pto — hourly cron (declared in vercel.json crons).
//
// Feeds the Rally PTO page into Prep Day's habit PTO mode. Rally runs on its
// own Firebase project, so this pulls its /api/pto-export (shared secret, the
// same RALLY_EXPORT_KEY the other Rally bridges use) and writes the ranges to
// the owner's user doc as `habitPtoRally`. Both Habits pages and the phone read
// that field beside `habitPto` (see effectivePtoRanges), so a Rally PTO day
// stamps habits Skip and fires the PTO-day habit reminders like one booked here.
//
// A separate field rather than rows inside `habitPto` on purpose: the apps
// write `habitPto` whole, so a phone with a stale copy would wipe what the sync
// added, and a Remove there would just be re-added an hour later.
//
// Only ranges ending in the last LOOKBACK_DAYS or later are kept. PTO mode
// backfills empty cells on past days, and handing it a year of history would
// stamp Skip across months that predate this feed.
//
// Days taken off PTO in Rally also have their leftover Skips erased, in the same
// transaction as the new ranges: this is the only place that sees both the old
// and the new list, and nobody is looking at a page to be asked.
//
// Writes only on a change. A failed or unconfigured Rally read leaves the
// field alone — it never wipes what's there because Rally was unreachable.
//
// Auth: Vercel cron sends `Authorization: Bearer <CRON_SECRET>`; manual runs
// pass ?secret=. ?dryRun=1 reports without writing.

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { OWNER_EMAIL } from '../src/utils/pageAccess.js';
import { normalizePtoRanges, samePtoRanges, rallyLeftoverSkips, parseDayKey } from '../src/utils/habitPto.js';
import {
  HABIT_LOG, HABIT_LOG_AUTO, HABIT_LOG_VERSION, parseYearDoc, mergeLogs, cellsByYear, applyCells,
} from './_data/habitLogYears.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const LOOKBACK_DAYS = 30;

function easternDayKey(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
}

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const ok = (req.headers?.authorization || '') === `Bearer ${secret}` || req.query?.secret === secret;
    if (!ok) return res.status(401).json({ error: 'Unauthorized' });
  }
  const dryRun = req.query?.dryRun === '1' || req.query?.dryRun === 'true';

  const key = (process.env.RALLY_EXPORT_KEY || '').trim();
  if (!key) return res.status(200).json({ skipped: true, reason: 'No RALLY_EXPORT_KEY configured' });
  const base = process.env.RALLY_BASE_URL || 'https://rally-seven-theta.vercel.app';
  const from = easternDayKey(new Date(Date.now() - LOOKBACK_DAYS * 86400000));

  let ranges;
  try {
    const params = new URLSearchParams({ key, from });
    const r = await fetch(`${base}/api/pto-export?${params}`);
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false || data.skipped || !Array.isArray(data.ranges)) {
      return res.status(200).json({ skipped: true, reason: data.reason || data.error || `Rally HTTP ${r.status}` });
    }
    ranges = normalizePtoRanges(data.ranges).filter(x => x.end >= from);
  } catch (err) {
    return res.status(200).json({ skipped: true, reason: `Rally unreachable: ${err.message}` });
  }

  try {
    const uid = (await getAuth().getUserByEmail(OWNER_EMAIL)).uid;
    const db = getFirestore();
    const ref = db.collection('users').doc(uid);
    const today = easternDayKey(new Date());
    const years = [...new Set([from.slice(0, 4), today.slice(0, 4)])];
    const { changed, cleared } = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : {};
      const current = data.habitPtoRally;
      if (Array.isArray(current) && samePtoRanges(current, ranges)) return { changed: false, cleared: [] };

      const yearRef = (field, year) => ref.collection(field).doc(year);
      const read = async field => Promise.all(years.map(async year => {
        const s = await tx.get(yearRef(field, year));
        return s.exists ? parseYearDoc(s.data()) : {};
      }));
      const [marks, autoMarks] = await Promise.all([read(HABIT_LOG), read(HABIT_LOG_AUTO)]);
      const cells = rallyLeftoverSkips({
        habits: data.habits,
        habitLog: marks.reduce(mergeLogs, {}),
        habitLogAuto: autoMarks.reduce(mergeLogs, {}),
        automations: data.habitAutomations,
        manual: data.habitPto,
        ignored: data.habitPtoIgnored,
        before: current,
        after: ranges,
        from,
      }, parseDayKey(today)); // the owner's today, not the server's UTC one

      if (!dryRun) {
        tx.set(ref, { habitPtoRally: ranges }, { merge: true });
        const byYear = cellsByYear(cells.map(c => ({ key: c.key, habitId: c.habitId, mark: null })));
        for (const year of Object.keys(byYear)) {
          tx.set(yearRef(HABIT_LOG, year), {
            marks: JSON.stringify(applyCells(marks[years.indexOf(year)], byYear[year])),
            v: HABIT_LOG_VERSION,
            updatedAt: new Date().toISOString(),
          });
        }
      }
      return { changed: true, cleared: cells };
    });
    return res.status(200).json({
      ok: true, from, ranges: ranges.length, changed, cleared: cleared.length, dryRun,
      ...(dryRun ? { preview: ranges, clearedCells: cleared } : {}),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
