/**
 * GET /api/save-deployments — daily cron (declared in vercel.json).
 *
 * Copies the owner's Vercel deployments into users/{uid}/deployments/{month}
 * before Vercel deletes them (src/utils/deploymentHistory.js). A missed day
 * costs nothing: each run re-reads everything Vercel still keeps.
 *
 * Auth: CRON_SECRET. Needs DEPLOYMENTS_TOKEN (see api/deployments.js).
 */

/* global process */
import '../lib/ownerGate.js'; // starts firebase-admin
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { OWNER_EMAIL } from '../src/utils/pageAccess.js';
import { listDeployments, VERCEL_TEAM } from '../lib/vercelDeployments.js';
import { addToMonths, completeSince, monthOf } from '../src/utils/deploymentHistory.js';

const DAY = 86400000;
const KEPT_DAYS = 30; // how long Vercel keeps deployments, about
const dayET = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(at);

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
  const token = process.env.DEPLOYMENTS_TOKEN;
  if (!token) return res.status(200).json({ skipped: 'DEPLOYMENTS_TOKEN is not set' });

  try {
    const db = getFirestore();
    const { uid } = await getAuth().getUserByEmail(OWNER_EMAIL);
    const logRef = db.doc(`users/${uid}/data/deploymentLog`);
    const now = Date.now();
    const first = !(await logRef.get()).exists;
    // The first run also takes the few older ones Vercel never deleted.
    const list = await listDeployments({ token, team: VERCEL_TEAM, since: now - (first ? 370 : KEPT_DAYS + 5) * DAY, now });
    const months = [...new Set(list.map(d => monthOf(d.at)))];
    const refs = months.map(m => db.doc(`users/${uid}/deployments/${m}`));

    const changed = await db.runTransaction(async tx => {
      const log = (await tx.get(logRef)).data();
      const saved = Object.fromEntries((await Promise.all(refs.map(r => tx.get(r)))).map((s, i) => [months[i], s.data()]));
      const next = addToMonths(saved, list);
      for (const [month, doc] of Object.entries(next)) tx.set(db.doc(`users/${uid}/deployments/${month}`), doc);
      tx.set(logRef, { completeFrom: completeSince(log, dayET(now - (KEPT_DAYS - 1) * DAY)), savedTo: dayET(now), lastAt: new Date(now).toISOString() });
      return Object.keys(next);
    });
    return res.status(200).json({ ok: true, read: list.length, changed });
  } catch (err) {
    console.error('[save-deployments]', err);
    return res.status(500).json({ error: 'Could not save deployments' });
  }
}
