// GET /api/oura/data?uid=<uid>&days=14&heartRate=1   Authorization: Bearer <firebaseIdToken>
//
// Pulls the last `days` days from Oura, stores the per-day rollup, and returns
// { connected, daily, workouts }. With heartRate=1 the workouts carry their
// heart rate and are stored too, and `heartRateStatus` says how that went. Older history is api/oura/backfill.js.

import { verifyCaller, syncRecent } from '../../lib/oura.js';

export default async function handler(req, res) {
  try {
    const uid = await verifyCaller(req);
    const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 14));
    const result = await syncRecent(uid, days, { workouts: true, heartRate: req.query.heartRate === '1' });
    return res.status(200).json(result ? { connected: true, ...result } : { connected: false });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Failed to load Oura data' });
  }
}
