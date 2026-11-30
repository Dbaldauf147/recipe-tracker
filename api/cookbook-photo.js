/**
 * One recipe photo from a public cookbook, as an image.
 *
 * GET /api/cookbook-photo?token=abc123&id=<recipeId>&v=<version>
 *
 * Photos are stored as base64 data urls in users/{uid}/mealImages/{recipeId}
 * (one doc each, ~100 KB). Serving them one at a time as real images lets the
 * browser lazy-load them and the CDN cache them; `v` changes when the photo
 * does, so the long cache never serves a replaced photo.
 *
 * Gated on the same cookbook pointer as /api/cookbook-share: a revoked link
 * stops serving photos too (once the CDN copy expires). Recipe ids are random
 * UUIDs that only reach a visitor through the public list, which already
 * leaves out deleted and retired recipes.
 */

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { decodePhotoDataUrl } from '../lib/cookbookRecipes.js';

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

export default async function handler(req, res) {
  const token = req.query?.token;
  const id = req.query?.id;
  if (typeof token !== 'string' || !/^[A-Za-z0-9]{6,32}$/.test(token)
    || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) {
    return res.status(400).json({ error: 'Missing or malformed token or id' });
  }

  try {
    const linkSnap = await db.collection('sharedLinks').doc(token).get();
    const link = linkSnap.exists ? (linkSnap.data() || {}) : {};
    if (link.kind !== 'cookbook' || !link.createdBy) {
      return res.status(404).json({ error: 'Not found' });
    }

    const imgSnap = await db.collection('users').doc(String(link.createdBy))
      .collection('mealImages').doc(id).get();
    const photo = imgSnap.exists ? decodePhotoDataUrl(imgSnap.data()?.dataUrl) : null;
    if (!photo) {
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300');
      return res.status(404).json({ error: 'Not found' });
    }

    res.setHeader('Content-Type', photo.type);
    res.setHeader('Content-Length', String(photo.bytes.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Versioned url, so cache hard: a day in the browser, a week at the edge.
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800');
    return res.status(200).send(photo.bytes);
  } catch (err) {
    console.error('cookbook-photo error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
}
