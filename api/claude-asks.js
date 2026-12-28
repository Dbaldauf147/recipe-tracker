/**
 * Records asks made to Claude Code and the tokens they used, sent by the hook in public/claude-asks.mjs.
 *
 *   POST /api/claude-asks   Authorization: Bearer <logging key>
 *   { source: "Laptop", asks: [{ id, at, project, text }],
 *     names: { folder: repo },
 *     usage: [{ id, at, project, model, effort, sub, fast,
 *               tokens: [input, output, cacheRead, cacheWrite5m, cacheWrite1h] }] }
 *
 * The key is made on the Claude Usage page and can only do this one thing. It
 * is not the Siri token: that one sits on the user document, which friends can
 * read. Both are recorded by id, so sending the same ones again changes nothing.
 */

/* global process */
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readKey, sameKey, cleanSource, asksByMonth, askTextByDay, cleanNames, usageByDay, addUsage } from '../lib/claudeAskLog.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

const db = getFirestore();

// claudeUsageSeen/{day} holds the ids already counted; claudeUsageLog/{month}
// the totals the page reads. A transaction, because several sessions can finish
// at once and adding to a total must not lose or repeat any of them.
function saveUsage(uid, days) {
  const keys = Object.keys(days).sort();
  if (!keys.length) return null;
  const seenRef = day => db.doc(`users/${uid}/claudeUsageSeen/${day}`);
  const monthRef = month => db.doc(`users/${uid}/claudeUsageLog/${month}`);
  const months = [...new Set(keys.map(d => d.slice(0, 7)))];
  return db.runTransaction(async tx => {
    const seen = await Promise.all(keys.map(d => tx.get(seenRef(d))));
    const stored = await Promise.all(months.map(m => tx.get(monthRef(m))));
    const rows = Object.fromEntries(months.map((m, i) => [m, stored[i].data()?.rows]));
    const changed = new Set();
    keys.forEach((day, i) => {
      const month = day.slice(0, 7);
      const next = addUsage({ seen: seen[i].data()?.ids, rows: rows[month] }, days[day]);
      if (!next) return;
      rows[month] = next.rows;
      changed.add(month);
      tx.set(seenRef(day), { ids: next.seen });
    });
    for (const m of changed) tx.set(monthRef(m), { rows: rows[m] });
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  const auth = readKey(req.headers.authorization);
  if (!auth) return res.status(401).json({ error: 'Missing or malformed key' });
  try {
    const logRef = db.doc(`users/${auth.uid}/data/claudeAskLog`);
    const log = await logRef.get();
    if (!log.exists || !sameKey(log.data().key, auth.key)) return res.status(401).json({ error: 'Invalid key' });

    const months = asksByMonth(req.body?.asks);
    await saveUsage(auth.uid, usageByDay(req.body?.usage));
    const now = new Date().toISOString();
    const source = cleanSource(req.body?.source);
    const repoNames = cleanNames(req.body?.names);
    const batch = db.batch();
    let count = 0;
    for (const [month, asks] of Object.entries(months)) {
      count += Object.keys(asks).length;
      batch.set(db.doc(`users/${auth.uid}/claudeAsks/${month}`), { asks }, { merge: true });
    }
    for (const [day, asks] of Object.entries(askTextByDay(req.body?.asks))) {
      batch.set(db.doc(`users/${auth.uid}/claudeAskText/${day}`), { asks }, { merge: true });
    }
    batch.set(logRef, {
      lastAt: now,
      sources: { [source]: now },
      // Sent, even empty, by loggers that report tokens; older ones leave it out.
      ...(Array.isArray(req.body?.usage) ? { usageSources: { [source]: now } } : {}),
      ...(Object.keys(repoNames).length ? { repoNames } : {}),
    }, { merge: true });
    await batch.commit();
    return res.status(200).json({ ok: true, count });
  } catch (err) {
    console.error('claude-asks error:', err);
    return res.status(500).json({ error: 'Could not save' });
  }
}
