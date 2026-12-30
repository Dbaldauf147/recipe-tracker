// GET /api/oura/backfill?uid=<uid>&before=<YYYY-MM-DD>&empty=<n>
//     &what=workouts   Authorization: Bearer <firebaseIdToken>
//
// Walks backward through the account's history, a few chunks per call. Returns
// `nextBefore` and `empty`, which the client passes back until `done`. Oura
// doesn't say when an account began, so a long run of nothing is the end.
//
// what=workouts walks the workouts and their heart rate instead, in shorter
// chunks: each workout is its own request to Oura.

import {
  verifyCaller, getAccessToken, fetchOuraRange, backfillWorkouts, saveDaily, endDay, httpError,
} from '../../lib/oura.js';
import { shiftDay } from '../../src/utils/ouraRollup.js';

const CHUNK_DAYS = 90;
const CHUNKS_PER_CALL = 2;
const EMPTY_CHUNKS_TO_STOP = 4; // about a year of not wearing it
const WORKOUT_CHUNK_DAYS = 30;
const EMPTY_WORKOUT_CHUNKS_TO_STOP = 12;
const FLOOR = '2015-01-01';     // before the first ring shipped

export default async function handler(req, res) {
  try {
    const uid = await verifyCaller(req);
    let cursor = req.query.before || endDay();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cursor) || isNaN(new Date(cursor))) {
      throw httpError(400, 'Invalid `before` date');
    }
    let empty = Math.max(0, parseInt(req.query.empty, 10) || 0);

    const token = await getAccessToken(uid);
    if (!token) return res.status(200).json({ connected: false });

    if (req.query.what === 'workouts') {
      const start = shiftDay(cursor, -WORKOUT_CHUNK_DAYS);
      const { workouts, heartRateStatus } = await backfillWorkouts(uid, token, start, cursor);
      if (heartRateStatus === 'needsPermission') return res.status(200).json({ connected: true, done: true, needsPermission: true });
      if (heartRateStatus === 'error') throw httpError(502, 'Oura stopped sending heart rate. What loaded is saved, so try again in a few minutes.');
      // Out of time: the same chunk again, which skips what is now stored.
      if (heartRateStatus === 'partial') return res.status(200).json({ connected: true, done: false, nextBefore: cursor, empty });
      empty = workouts.length === 0 ? empty + 1 : 0;
      const finished = empty >= EMPTY_WORKOUT_CHUNKS_TO_STOP || start <= FLOOR;
      return res.status(200).json({ connected: true, done: finished, nextBefore: finished ? null : start, empty });
    }

    let done = false;
    for (let i = 0; i < CHUNKS_PER_CALL && !done; i++) {
      const start = shiftDay(cursor, -CHUNK_DAYS);
      const { daily } = await fetchOuraRange(token, start, cursor);
      await saveDaily(uid, daily);
      empty = Object.keys(daily).length === 0 ? empty + 1 : 0;
      cursor = start;
      done = empty >= EMPTY_CHUNKS_TO_STOP || cursor <= FLOOR;
    }
    return res.status(200).json({ connected: true, done, nextBefore: done ? null : cursor, empty });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Oura backfill failed' });
  }
}
