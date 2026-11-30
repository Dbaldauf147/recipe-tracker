/**
 * Public endpoint for a shared cookbook — all of one person's recipes, no login.
 *
 * GET /api/cookbook-share?token=abc123
 *
 * Same shape as the air fryer link: sharedLinks/{token} holds only a POINTER
 * (`{ kind: 'cookbook', createdBy }`), and the recipes are read fresh from the
 * owner's data on every request, so the link always shows the current
 * cookbook. What leaves this function is the allow-list in
 * lib/cookbookRecipes.js, never the raw recipe objects.
 *
 * Returns: { recipes, sharedByName } — a recipe with a photo carries
 * `photo: <version>`; the image itself is at /api/cookbook-photo.
 */

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { publicCookbookRecipes, deletedRecipeIds, attachPhotoVersions } from '../lib/cookbookRecipes.js';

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
  const token = req.method === 'GET' ? req.query?.token : req.body?.token;
  if (!token || typeof token !== 'string' || !/^[A-Za-z0-9]{6,32}$/.test(token)) {
    return res.status(400).json({ error: 'Missing or malformed token' });
  }

  try {
    const linkSnap = await db.collection('sharedLinks').doc(token).get();
    if (!linkSnap.exists) {
      return res.status(404).json({ error: 'Link not found or expired' });
    }
    const link = linkSnap.data() || {};
    // A recipe or air fryer token must not open the cookbook, and vice versa.
    if (link.kind !== 'cookbook' || !link.createdBy) {
      return res.status(404).json({ error: 'Link not found or expired' });
    }

    const uid = String(link.createdBy);
    const [userSnap, recipesSnap, photoSnap] = await Promise.all([
      db.collection('users').doc(uid).get(),
      db.collection('users').doc(uid).collection('data').doc('recipes').get(),
      // Which recipes have a photo — ids and update times only. select() with
      // no fields leaves the image bytes (megabytes in total) on the server;
      // the page fetches each one from /api/cookbook-photo.
      db.collection('users').doc(uid).collection('mealImages').select().get()
        .catch(err => { console.error('cookbook-share photos:', err); return null; }),
    ]);
    const photoVersions = new Map();
    photoSnap?.forEach(d => photoVersions.set(d.id, d.updateTime?.toMillis?.() || 1));
    const u = userSnap.exists ? (userSnap.data() || {}) : {};
    // Recipes live in users/{uid}/data/recipes; very old accounts still have
    // them on the user doc itself (see loadRecipesFromFirestore).
    const sub = recipesSnap.exists ? (recipesSnap.data()?.recipes || []) : [];
    const raw = sub.length > 0 ? sub : (Array.isArray(u.recipes) ? u.recipes : []);

    // Short CDN cache: an edit shows up on the link within a few minutes.
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400');

    return res.status(200).json({
      recipes: attachPhotoVersions(publicCookbookRecipes(raw, deletedRecipeIds(u)), photoVersions),
      sharedByName: String(link.createdByName || '').trim().slice(0, 80),
    });
  } catch (err) {
    console.error('cookbook-share error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
}
