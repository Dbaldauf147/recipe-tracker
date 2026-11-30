/**
 * What a public cookbook link is allowed to show.
 *
 * Shared by /api/cookbook-share (which reduces the owner's recipes before they
 * leave the server) and its tests. An ALLOW-list, like the air fryer link: the
 * recipe objects carry app bookkeeping (week plan flags, goal ratings, friend
 * ids, notes about who likes what) and a field added next year must not
 * silently become public.
 */

const str = (v, max) => String(v ?? '').trim().slice(0, max);

function ingredientList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 120).map(r => ({
    quantity: str(r?.quantity, 40),
    measurement: str(r?.measurement, 40),
    ingredient: str(r?.ingredient, 160),
    notes: str(r?.notes, 300),
  })).filter(r => r.ingredient);
}

/** Only http(s) — a `javascript:` source url must never become a live link. */
function safeUrl(raw) {
  const s = str(raw, 600);
  return /^https?:\/\//i.test(s) ? s : '';
}

/**
 * The owner's recipes, reduced and sorted for the public page.
 * Deleted (tombstoned) and retired recipes are left out.
 */
export function publicCookbookRecipes(recipes, deletedIds = []) {
  if (!Array.isArray(recipes)) return [];
  const gone = new Set((Array.isArray(deletedIds) ? deletedIds : []).map(String));
  const seen = new Set();
  const out = [];
  for (const r of recipes) {
    if (!r || typeof r !== 'object') continue;
    const id = str(r.id, 80);
    const title = str(r.title, 200);
    if (!id || !title || gone.has(id) || seen.has(id)) continue;
    if ((r.frequency || 'common') === 'retired') continue;
    seen.add(id);
    out.push({
      id,
      title,
      category: str(r.category, 40) || 'lunch-dinner',
      mealType: str(r.mealType, 60),
      cuisine: str(r.cuisine, 60),
      servings: str(r.servings, 20),
      prepTime: str(r.prepTime, 40),
      cookTime: str(r.cookTime, 40),
      sourceUrl: safeUrl(r.sourceUrl),
      ingredients: ingredientList(r.ingredients),
      instructions: str(r.instructions, 20000),
    });
    if (out.length >= 2000) break;
  }
  out.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  return out;
}

/** Every recipe id the owner has deleted, from both tombstone fields. */
export function deletedRecipeIds(userDoc) {
  const ids = [];
  if (Array.isArray(userDoc?.deletedRecipeIds)) ids.push(...userDoc.deletedRecipeIds.filter(Boolean));
  if (Array.isArray(userDoc?.deletedRecipes)) {
    for (const d of userDoc.deletedRecipes) if (d && d.id) ids.push(d.id);
  }
  return ids;
}
