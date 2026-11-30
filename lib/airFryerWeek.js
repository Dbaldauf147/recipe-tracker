/**
 * The ingredients of the owner's meals this week, for the public air fryer link.
 *
 * Names only — never recipe titles, ids or quantities. The share page needs
 * just enough to light up the rows the owner is actually cooking this week
 * ("Chicken thighs" because Tuesday's tacos use them); which meal it came from
 * is the owner's business, so it stays on the server.
 *
 * `weeklyPlan` is the list of recipe ids on the plan, `recipes` the owner's
 * recipe objects. Deleted (tombstoned) recipes are skipped even if the plan
 * still points at them. Returns a de-duplicated, capped string[].
 */
export function weekIngredientNames(weeklyPlan, recipes, deletedIds = []) {
  if (!Array.isArray(weeklyPlan) || !Array.isArray(recipes)) return [];
  const gone = new Set((Array.isArray(deletedIds) ? deletedIds : []).map(String));
  const planned = new Set(weeklyPlan.map(String).filter(id => !gone.has(id)));
  if (planned.size === 0) return [];
  const seen = new Set();
  const out = [];
  for (const r of recipes) {
    if (!r || typeof r !== 'object' || !planned.has(String(r.id))) continue;
    for (const ing of Array.isArray(r.ingredients) ? r.ingredients : []) {
      const name = String(ing?.ingredient ?? '').trim().slice(0, 160);
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      out.push(name);
      if (out.length >= 400) return out;
    }
  }
  return out;
}
