import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { loadUserData, saveField } from './firestoreSync';
import { uploadMealImage } from './generateMealImage';
import { toAccountRecipe, alreadyHas, PENDING_SHARE_KEY } from './cookbookRecipeCopy';

/**
 * The signed-in visitor's recipes, read fresh. THROWS if they can't be read:
 * appending to a list we failed to load would overwrite the account with one
 * recipe, so a read failure has to stop the save, not look like "no recipes".
 */
async function currentRecipes(uid) {
  const snap = await getDoc(doc(db, 'users', uid, 'data', 'recipes'));
  if (snap.exists()) return snap.data()?.recipes || [];
  // Accounts from before recipes moved to their own doc.
  const data = await loadUserData(uid, { strict: true });
  return Array.isArray(data?.recipes) ? data.recipes : [];
}

/** Fetch the cookbook photo and store it as the new recipe's photo. Best effort. */
export async function copyCookbookPhoto(photoUrl, recipeId, uid) {
  if (!photoUrl) return;
  try {
    const res = await fetch(photoUrl);
    if (!res.ok) return;
    const blob = await res.blob();
    await uploadMealImage(recipeId, blob, uid);
  } catch (err) {
    console.error('[cookbook] photo copy failed:', err);
  }
}

/**
 * Add a public cookbook recipe to the signed-in user's Prep Day.
 * Returns 'added' or 'exists'. Throws when the account can't be read or saved.
 */
export async function addCookbookRecipe(uid, recipe, { token, sharedByName, photoUrl } = {}) {
  const existing = await currentRecipes(uid);
  if (alreadyHas(existing, recipe, token)) return 'exists';
  const copy = toAccountRecipe(recipe, {
    token, sharedByName, newId: crypto.randomUUID(), now: new Date().toISOString(),
  });
  await saveField(uid, 'recipes', [copy, ...existing]);
  // Keep this device's cache in step, so opening the app shows it at once.
  try {
    const local = JSON.parse(localStorage.getItem('recipe-tracker-recipes') || '[]');
    if (Array.isArray(local) && !local.some(r => r?.id === copy.id)) {
      localStorage.setItem('recipe-tracker-recipes', JSON.stringify([copy, ...local]));
    }
  } catch { /* cache only */ }
  await copyCookbookPhoto(photoUrl, copy.id, uid);
  return 'added';
}

/**
 * Not signed in: park the recipe where sign-in picks it up (AuthContext adds
 * it after the account loads) and send them to log in.
 */
export function addCookbookRecipeAfterLogin(recipe, { token, sharedByName, photoUrl } = {}) {
  const copy = toAccountRecipe(recipe, { token, sharedByName });
  delete copy.id;
  delete copy.createdAt;
  try {
    localStorage.setItem(PENDING_SHARE_KEY, JSON.stringify({ ...copy, _photoUrl: photoUrl || '' }));
  } catch { /* private mode: they'll land on login without it */ }
  window.location.href = window.location.origin;
}
