// The photo picked from a recipe's source on the import screen rides along on
// the recipe as `sourcePhoto` (a compressed JPEG data URL) until the recipe has
// an id, then becomes that recipe's meal image. It never lands in the recipe
// itself: meal images live in their own Firestore collection.

import { auth } from '../firebase';
import { compressImageBlob, saveMealImageDataUrl } from './generateMealImage';

/** URL that serves `imageUrl` from our own origin (see api/source-images.js). */
export function proxiedImageUrl(imageUrl) {
  return `/api/source-images?img=${encodeURIComponent(imageUrl)}`;
}

/** The photos `sourceUrl` offers, best first. [] on any failure. */
export async function fetchSourceImages(sourceUrl, { fetchImpl = fetch } = {}) {
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return [];
  try {
    const res = await fetchImpl(`/api/source-images?url=${encodeURIComponent(sourceUrl)}`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.images) ? data.images.filter(u => typeof u === 'string') : [];
  } catch {
    return [];
  }
}

/** Fetch a source photo through our proxy and compress it to a data URL. Throws on failure. */
export async function sourcePhotoDataUrl(imageUrl) {
  const res = await fetch(proxiedImageUrl(imageUrl));
  if (!res.ok) throw new Error("Couldn't load that photo.");
  return compressImageBlob(await res.blob());
}

/** Split the picked photo off a recipe about to be saved: [recipe, photo|''] */
export function splitSourcePhoto(recipe) {
  if (!recipe || typeof recipe !== 'object' || !('sourcePhoto' in recipe)) return [recipe, ''];
  const { sourcePhoto, ...rest } = recipe;
  return [rest, typeof sourcePhoto === 'string' && sourcePhoto.startsWith('data:image/') ? sourcePhoto : ''];
}

/** Make `photo` the saved recipe's picture. Best effort. */
export function applySourcePhoto(recipeId, photo) {
  if (!recipeId || !photo) return;
  saveMealImageDataUrl(recipeId, photo, auth.currentUser?.uid).catch(err => {
    console.error('[sourcePhoto] save failed:', err);
  });
}
