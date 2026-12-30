// GET /api/sync-oura — cron (declared in vercel.json), every three hours.
//
// Stores the last week from Oura for every connected account, so the days keep
// filling in whether or not anyone opens the site. A week rather than a day
// because the ring only uploads when the Oura app is opened, and Oura revises
// recent days. Auth: CRON_SECRET.

import { db, syncRecent } from '../lib/oura.js';

const SYNC_DAYS = 7;

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    // select() with no fields: the ids are all this needs, and user documents
    // are large.
    const snap = await db.collection('users').where('ouraConnected', '==', true).select().get();
    const result = { synced: 0, disconnected: 0, failed: 0 };
    for (const { id } of snap.docs) {
      try {
        result[await syncRecent(id, SYNC_DAYS, { workouts: true, heartRate: true }) ? 'synced' : 'disconnected'] += 1;
      } catch (err) {
        result.failed += 1;
        console.error(`sync-oura failed for ${id}:`, err.message);
      }
    }
    return res.status(200).json(result);
  } catch (err) {
    console.error('sync-oura failed:', err);
    return res.status(500).json({ error: err.message });
  }
}
