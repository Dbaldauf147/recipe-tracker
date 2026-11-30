/**
 * Pure helpers for copying a public cookbook recipe into someone's account.
 * Kept free of Firebase so they can be tested in Node.
 */

export const PENDING_SHARE_KEY = 'sunday-pending-shared-recipe';

/**
 * The recipe as it will live in the visitor's account. `fromCookbook` and
 * `fromRecipeId` remember where it came from, so adding it twice is caught.
 */
export function toAccountRecipe(r, { token = '', sharedByName = '', newId, now } = {}) {
  return {
    id: newId,
    createdAt: now,
    title: r.title,
    category: r.category || 'lunch-dinner',
    mealType: r.mealType || '',
    cuisine: r.cuisine || '',
    servings: r.servings || '1',
    prepTime: r.prepTime || '',
    cookTime: r.cookTime || '',
    sourceUrl: r.sourceUrl || '',
    ingredients: (r.ingredients || []).map(i => ({
      quantity: i.quantity || '', measurement: i.measurement || '', ingredient: i.ingredient || '', notes: i.notes || '',
    })),
    instructions: r.instructions || '',
    source: 'cookbook',
    sharedFrom: sharedByName || '',
    fromCookbook: token,
    fromRecipeId: r.id,
  };
}

/** Is this cookbook recipe already in `existing` (your own, or added before)? */
export function alreadyHas(existing, r, token) {
  if (!Array.isArray(existing) || !r) return false;
  return existing.some(e => e && (e.id === r.id || (e.fromCookbook === token && e.fromRecipeId === r.id)));
}
