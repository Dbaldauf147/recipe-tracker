// Search on the Recipes page: a recipe matches the query by its title or by
// one of its ingredients. The predictive dropdown lists title matches first
// (titles starting with the query above mid-word hits), then meals that only
// match through an ingredient, labelled with the ingredient that matched.

function ingredientName(ing) {
  if (typeof ing === 'string') return ing;
  return ing?.ingredient || ing?.name || '';
}

/** The first of the recipe's ingredients whose name contains `q` (lowercase), or null. */
export function matchingIngredient(recipe, q) {
  if (!q || !Array.isArray(recipe?.ingredients)) return null;
  for (const ing of recipe.ingredients) {
    const name = String(ingredientName(ing)).trim();
    if (name && name.toLowerCase().includes(q)) return name;
  }
  return null;
}

/** Whether the recipe matches `q` (already trimmed and lowercased) by title or ingredient. */
export function recipeMatchesSearch(recipe, q) {
  if (!q) return true;
  if ((recipe?.title || '').toLowerCase().includes(q)) return true;
  return matchingIngredient(recipe, q) !== null;
}

/**
 * Dropdown suggestions for `query`: [{ recipe, ingredient }] where `ingredient`
 * is null for a title match and the matched ingredient's name otherwise.
 */
export function searchSuggestions(recipes, query, limit = 8) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const byTitle = (a, b) => (a.title || '').localeCompare(b.title || '');
  const titleHits = [];
  const ingredientHits = [];
  for (const recipe of recipes || []) {
    const title = (recipe?.title || '').toLowerCase();
    if (title.includes(q)) {
      titleHits.push(recipe);
    } else {
      const ingredient = matchingIngredient(recipe, q);
      if (ingredient) ingredientHits.push({ recipe, ingredient });
    }
  }
  titleHits.sort((a, b) => {
    const aStarts = (a.title || '').toLowerCase().startsWith(q) ? 0 : 1;
    const bStarts = (b.title || '').toLowerCase().startsWith(q) ? 0 : 1;
    return aStarts - bStarts || byTitle(a, b);
  });
  ingredientHits.sort((a, b) => byTitle(a.recipe, b.recipe));
  return [
    ...titleHits.map(recipe => ({ recipe, ingredient: null })),
    ...ingredientHits,
  ].slice(0, limit);
}
