// GET /api/oura/backfill?uid=<uid>&before=<YYYY-MM-DD>&empty=<n>
//     Authorization: Bearer <firebaseIdToken>
//
// Walks backward through the account's history, a few chunks per call. Returns
// `nextBefore` and `empty`, which the client passes back until `done`. Oura
// doesn't say when an account began, so a long run of nothing is the end.

import {
  verifyCaller, getAccessToken, fetchOuraRange, saveDaily, endDay, httpError,
} from '../../lib/oura.js';
import { shiftDay } from '../../src/utils/ouraRollup.js';

const CHUNK_DAYS = 90;
const CHUNKS_PER_CALL = 2;
const EMPTY_CHUNKS_TO_STOP = 4; // about a year of not wearing it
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
