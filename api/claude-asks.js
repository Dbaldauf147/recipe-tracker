/**
 * Records asks made to Claude Code, sent by the hook in public/claude-asks.mjs.
 *
 *   POST /api/claude-asks   Authorization: Bearer <logging key>
 *   { source: "Laptop", asks: [{ id, at, project }] }
 *
 * The key is made on the Claude Usage page and can only do this one thing. It
 * is not the Siri token: that one sits on the user document, which friends can
 * read. Asks are stored by id, so sending the same ones again changes nothing.
 */

/* global process */
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readKey, sameKey, cleanSource, asksByMonth } from '../lib/claudeAskLog.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const db = getFirestore();

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  const auth = readKey(req.headers.authorization);
  if (!auth) return res.status(401).json({ error: 'Missing or malformed key' });
  try {
    const logRef = db.doc(`users/${auth.uid}/data/claudeAskLog`);
    const log = await logRef.get();
    if (!log.exists || !sameKey(log.data().key, auth.key)) return res.status(401).json({ error: 'Invalid key' });

    const months = asksByMonth(req.body?.asks);
    const now = new Date().toISOString();
    const batch = db.batch();
    let count = 0;
    for (const [month, asks] of Object.entries(months)) {
      count += Object.keys(asks).length;
      batch.set(db.doc(`users/${auth.uid}/claudeAsks/${month}`), { asks }, { merge: true });
    }
    batch.set(logRef, { lastAt: now, sources: { [cleanSource(req.body?.source)]: now } }, { merge: true });
    await batch.commit();
    return res.status(200).json({ ok: true, count });
  } catch (err) {
    console.error('claude-asks error:', err);
    return res.status(500).json({ error: 'Could not save' });
  }
}
