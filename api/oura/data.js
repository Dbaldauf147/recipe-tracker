// GET /api/oura/data?uid=<uid>&days=14   Authorization: Bearer <firebaseIdToken>
//
// Pulls the last `days` days from Oura, stores the per-day rollup, and returns
// { connected, daily, workouts }. Older history is api/oura/backfill.js.

import { verifyCaller, syncRecent } from '../../lib/oura.js';

export default async function handler(req, res) {
  try {
    const uid = await verifyCaller(req);
    const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 14));
    const result = await syncRecent(uid, days, { workouts: true });
    return res.status(200).json(result ? { connected: true, ...result } : { connected: false });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Failed to load Oura data' });
  }
}
