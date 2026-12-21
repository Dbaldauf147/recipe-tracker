/**
 * The shared defaults a new account starts with, for the /new-user preview.
 *
 * GET /api/new-user-defaults → { pageAccess?, catLayout? }
 *
 * A real new user is signed in and reads users/{admin}/data/appDefaults
 * directly. The preview has no account, so without this it would show pages the
 * owner has switched off for everyone else. Takes no input, and only returns
 * the fields in lib/newUserDefaults.js: which pages are on, and the default
 * recipe grid.
 */

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { publicAppDefaults } from '../lib/newUserDefaults.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    : null;
  if (serviceAccount) {
    initializeApp({ credential: cert(serviceAccount) });
  } else {
    initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
  }
}

const db = getFirestore();

// Same account as adminUid() in firestore.rules.
const ADMIN_UID = process.env.VITE_ADMIN_UID || 'JQVPhdFd9wMQqR1k27VlsJRObln1';

export default async function handler(req, res) {
  try {
    const snap = await db.doc(`users/${ADMIN_UID}/data/appDefaults`).get();
    // Not cached: flipping a page's switch should show on the next reset.
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(publicAppDefaults(snap.exists ? snap.data() : null));
  } catch (err) {
    console.error('new-user-defaults error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
}
