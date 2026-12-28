// The sign-in check for owner-only API routes: whoIsAsking() with the real
// Firebase verifier behind it. Kept apart so ownerRequest.js stays free of
// firebase-admin.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { whoIsAsking } from './ownerRequest.js';

if (getApps().length === 0) {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT) : null;
  if (serviceAccount) initializeApp({ credential: cert(serviceAccount) });
  else initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID || 'sunday-routine' });
}

/** 'owner', 'other' or 'signed-out', from the request's Firebase ID token. */
export const askOwner = req => whoIsAsking(req, t => getAuth().verifyIdToken(t));
