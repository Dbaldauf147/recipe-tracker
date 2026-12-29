/**
 * When the accounts in the first admin snapshot were created, so the "Users
 * over time" chart can reach back before the snapshots began.
 *
 *   GET /api/admin-signup-dates   Authorization: Bearer <Firebase ID token>
 *   → { dates: ['YYYY-MM-DD', …] }   (Eastern days, oldest first)
 *
 * User docs carry no creation date; Firebase Auth does, and only the admin SDK
 * can list it. Dates only: no names, emails or ids leave here.
 */
import { askOwner } from '../lib/ownerGate.js';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const dayET = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);

/**
 * The accounts to date. The first snapshot's own rows, so the rebuilt line runs
 * into the recorded one; once those age out, the accounts that exist now.
 * Auth alone would over-count: it also holds logins with no user doc.
 */
async function accountIds(db) {
  const first = (await db.collection('adminSnapshots').orderBy('date').limit(1).get()).docs[0]?.data();
  if (Array.isArray(first?.users)) return new Set(first.users.map(u => u.uid));
  return new Set((await db.collection('users').select().get()).docs.map(d => d.id));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });
  const who = await askOwner(req);
  if (who === 'signed-out') return res.status(401).json({ error: 'Session expired. Sign in again.' });
  if (who !== 'owner') return res.status(403).json({ error: 'Owner only' });

  try {
    const ids = await accountIds(getFirestore());
    const dates = [];
    let pageToken;
    do {
      const page = await getAuth().listUsers(1000, pageToken);
      for (const u of page.users) {
        const at = Date.parse(u.metadata.creationTime);
        if (ids.has(u.uid) && Number.isFinite(at)) dates.push(dayET(at));
      }
      pageToken = page.pageToken;
    } while (pageToken);
    return res.status(200).json({ dates: dates.sort() });
  } catch (err) {
    console.error('[admin-signup-dates]', err);
    return res.status(500).json({ error: 'Could not read sign-up dates' });
  }
}
