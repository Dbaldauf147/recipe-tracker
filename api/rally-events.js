// Proxies a date range of finalized Rally events, and Rally's holidays, into Prep Day's Week Plan.
// The call to Rally happens server-side so the shared secret (RALLY_EXPORT_KEY)
// never reaches the browser and there's no cross-origin request. Returns
// { eventsByDay: { 'YYYY-MM-DD': [{ id, title, location }] },
//   holidaysByDay: { 'YYYY-MM-DD': ['Christmas Day'] } } — the second is left
// out when Rally couldn't be read.
//
// OWNER ONLY: these are one person's plans and where they'll be, so it wants a
// Firebase ID token for OWNER_EMAIL. Anyone else signed in gets an empty
// answer rather than an error — for them, having no Rally events is normal.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { whoIsAsking } from '../lib/ownerRequest.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const RALLY_BASE_URL = process.env.RALLY_BASE_URL || 'https://rally-seven-theta.vercel.app';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const who = await whoIsAsking(req, t => getAuth().verifyIdToken(t));
  if (who === 'signed-out') return res.status(401).json({ error: 'Sign in first.', eventsByDay: {} });
  if (who !== 'owner') return res.status(200).json({ eventsByDay: {}, reason: 'Not available on this account' });

  const start = (req.query?.start || '').toString().trim();
  const end = (req.query?.end || '').toString().trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return res.status(400).json({ error: 'start and end (YYYY-MM-DD) are required', eventsByDay: {} });
  }

  const key = (process.env.RALLY_EXPORT_KEY || '').trim();
  if (!key) {
    return res.status(200).json({ eventsByDay: {}, reason: 'No RALLY_EXPORT_KEY configured' });
  }

  try {
    const params = new URLSearchParams({ key, start, end });
    const r = await fetch(`${RALLY_BASE_URL}/api/plans-export?${params}`);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      return res.status(200).json({ eventsByDay: {}, reason: data.error || `Rally HTTP ${r.status}` });
    }
    return res.status(200).json({ eventsByDay: data.eventsByDay || {}, holidaysByDay: data.holidaysByDay || {} });
  } catch (err) {
    return res.status(200).json({ eventsByDay: {}, reason: err.message });
  }
}
