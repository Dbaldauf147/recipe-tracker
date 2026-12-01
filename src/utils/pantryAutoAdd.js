// The pantry widgets' "what should I buy this week" rule, shared.
//
// The Shopping List auto-adds ONE snack and ONE fruit each week: whichever has
// gone longest without being eaten or bought. That choice used to live inside
// ShoppingListPage, which meant nothing else could ask "what's on the list this
// week" without reimplementing it — and a second implementation of a rule this
// fiddly would drift the first time either side changed.
//
// The Air Fryer page asks exactly that question, to flag the food that's
// actually coming into the house.
import { eatenKey, isTrackedFood, lookupEatenDate } from './eatenMatch.js';
import { inSeasonMonth } from './pantrySeasons.js';

export function daysSinceDate(d) {
  if (!d) return null;
  const then = new Date(d);
  if (isNaN(then)) return null;
  return Math.max(0, Math.floor((new Date() - then) / 86400000));
}

// Resolve the effective "last known" date for a tracked item — most recent
// of the meal-log date and a manual lastPurchased bump.
export function effectiveDate(item, eatenMap) {
  const eaten = lookupEatenDate(item.ingredient, eatenMap);
  if (eaten && item.lastPurchased) {
    return new Date(eaten) > new Date(item.lastPurchased) ? eaten : item.lastPurchased;
  }
  return eaten || item.lastPurchased || null;
}

// How many bought marks an item keeps (purchaseLog), newest last.
const PURCHASE_LOG_MAX = 30;
const localDayKey = iso => {
  const d = new Date(iso);
  return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Mark a tracked item bought now: sets lastPurchased / lastPurchasedVia and
 * appends to its purchaseLog, which is what the popup's "Marked by hand" list
 * shows. `via` is 'reset' (Reset Shopping List), 'manual' (a click on the
 * Since number) or 'added'. One entry per local day — a second mark the same
 * day replaces the first. An item marked before the log existed keeps that
 * one earlier date as its first entry.
 */
export function markPurchased(item, via, nowIso = new Date().toISOString()) {
  const log = Array.isArray(item.purchaseLog)
    ? item.purchaseLog.filter(e => e?.date)
    : (item.lastPurchased ? [{ date: item.lastPurchased, via: item.lastPurchasedVia || null }] : []);
  const next = log.filter(e => localDayKey(e.date) !== localDayKey(nowIso));
  next.push({ date: nowIso, via });
  const out = { ...item, lastPurchased: nowIso, lastPurchasedVia: via, purchaseLog: next.slice(-PURCHASE_LOG_MAX) };
  // Bought (a shop or a click on Since) = in the house and not finished yet.
  // Putting a new name on the widget ('added') isn't buying it.
  if (via !== 'added') {
    out.onHand = true;
    delete out.finishedAt;
  }
  return out;
}

/**
 * The Snacks widget's Done column. A bought snack stays `onHand` until it's
 * checked off as finished; `finishedAt` remembers the check so it can be
 * undone. Unchecking puts it back on hand.
 */
export function setFinished(item, finished, nowIso = new Date().toISOString()) {
  const out = { ...item };
  if (finished) {
    delete out.onHand;
    out.finishedAt = nowIso;
  } else {
    out.onHand = true;
    delete out.finishedAt;
  }
  return out;
}

// Snacks bought and not yet checked off as finished.
export function unfinishedItems(list) {
  return (list || []).filter(it => it?.onHand && (it.ingredient || '').trim());
}

// The week's auto-added snack: the usual longest-Since pick, but none at all
// while any bought snack is still unchecked in the Done column — finish what's
// in the house before the list brings in a new one.
export function findTopSnack(snacks, eatenMap, now = new Date(), skipNames = []) {
  if (unfinishedItems(snacks).length) return null;
  return findTopSince(snacks, eatenMap, now, skipNames);
}

/**
 * The days an item was marked bought, newest first, for the popup.
 * @returns {{ date: string, via: string|null }[]}
 */
export function purchaseHistory(item, limit = 5) {
  const log = Array.isArray(item?.purchaseLog) && item.purchaseLog.length
    ? item.purchaseLog.filter(e => e?.date).map(e => ({ date: e.date, via: e.via || null }))
    : (item?.lastPurchased ? [{ date: item.lastPurchased, via: item.lastPurchasedVia || null }] : []);
  return log.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, limit);
}

/**
 * What the Since number counts from, for the item popup: whichever is later of
 * the last meal it was eaten in and the last time it was marked bought.
 * `via` says what marked it bought — 'reset' (Reset Shopping List / "Did you
 * shop?"), 'manual' (a click on the Since number) or 'added' (new to the
 * list) — and is absent on dates written before that was recorded.
 * @returns {{ source: 'eaten'|'purchased'|null, date: string|null, eaten: string|null, purchased: string|null, via: string|null }}
 */
export function sinceDriver(item, eatenMap) {
  const eaten = lookupEatenDate(item?.ingredient, eatenMap);
  const purchased = item?.lastPurchased || null;
  const date = effectiveDate(item || {}, eatenMap);
  const source = !date ? null : (date === eaten ? 'eaten' : 'purchased');
  return { source, date, eaten, purchased, via: purchased ? item.lastPurchasedVia || null : null };
}

// Pick the item from `list` with the highest Since (never-touched items win).
// Items you've scheduled for other months (`seasonMonths`, set from the
// widget's popup — utils/pantrySeasons.js) sit this month out, and so does
// anything on LAST week's shopping list (`skipNames`, from
// lastShoppingListExtras in utils/shoppingHistory.js) — so the same snack or
// fruit is never added two weeks in a row. Matched by food words, like eaten
// dates. With nothing else to pick there's no pick, rather than a repeat.
export function findTopSince(list, eatenMap, now = new Date(), skipNames = []) {
  const month = now.getMonth() + 1;
  const skip = new Map();
  for (const n of skipNames || []) { const k = eatenKey(n); if (k) skip.set(k, '1'); }
  let best = null;
  let bestDays = -1;
  for (const item of (list || [])) {
    if (!(item?.ingredient || '').trim()) continue;
    if (!inSeasonMonth(item, month)) continue;
    if (skip.size && lookupEatenDate(item.ingredient, skip)) continue;
    const d = effectiveDate(item, eatenMap);
    const days = d == null ? Number.POSITIVE_INFINITY : daysSinceDate(d);
    if (days > bestDays) { bestDays = days; best = item; }
  }
  return best;
}

// This week's auto-added snack and fruit names (what the Shopping List shows),
// for saving with the list. [] entries are dropped when there's no pick.
export function weeklyAutoPicks({ snacks, fruit, eatenMap, now = new Date(), skipNames = [] }) {
  return [findTopSnack(snacks, eatenMap, now, skipNames), findTopSince(fruit, eatenMap, now, skipNames)]
    .map(item => (item?.ingredient || '').trim())
    .filter(Boolean);
}

function readDailyLog() {
  try {
    const log = JSON.parse(localStorage.getItem('sunday-daily-log') || '{}');
    return log && typeof log === 'object' ? log : {};
  } catch { return {}; }
}

// Every ingredient name one daily-log entry stands for.
export function entryIngredientNames(entry, getRecipe) {
  const names = [];
  if (!entry) return names;
  if (Array.isArray(entry.ingredientNutrition)) {
    for (const ing of entry.ingredientNutrition) {
      if (ing?.ingredient) names.push(ing.ingredient);
    }
  }
  // Always also pull the recipe's current ingredient list (even when
  // ingredientNutrition was stored at log time) — the stored list may be
  // stale, and the recipe itself may have been updated since.
  if (entry.recipeId && typeof getRecipe === 'function') {
    const r = getRecipe(entry.recipeId);
    if (r && Array.isArray(r.ingredients)) {
      for (const ing of r.ingredients) {
        if (ing?.ingredient) names.push(ing.ingredient);
      }
    }
  }
  // A food logged on its own ("Log ingredient", a quick snack) IS the
  // ingredient. These are stored as `ingredientName`; this used to read only
  // `mealName`, which no entry carries, so a snack logged by itself never
  // counted as eaten.
  if (entry.type === 'custom') {
    const solo = entry.ingredientName || (names.length === 0 ? entry.mealName : '');
    if (solo) names.push(solo);
  }
  // Custom-meal entries can also store their own ingredient list.
  if (Array.isArray(entry.ingredients)) {
    for (const ing of entry.ingredients) {
      if (typeof ing === 'string') names.push(ing);
      else if (ing?.ingredient) names.push(ing.ingredient);
    }
  }
  return names;
}

// Build a map of normalized-ingredient-name → ISO date of the most recent
// daily-log entry that included that ingredient. Used by the Snacks widget
// to show "days since last eaten".
export function buildIngredientEatenMap(getRecipe, log = readDailyLog()) {
  const map = new Map();
  if (!log || typeof log !== 'object') return map;
  const dates = Object.keys(log).sort(); // ascending so later overwrites earlier
  for (const date of dates) {
    for (const entry of log[date]?.entries || []) {
      for (const n of entryIngredientNames(entry, getRecipe)) {
        const key = eatenKey(n);
        if (key) map.set(key, date); // ascending → last-write-wins = latest
      }
    }
  }
  return map;
}

/**
 * When a tracked Snacks / Fruit item was eaten and in which meals, newest day
 * first — the "Last eaten" block of the item's popup. A food logged by itself
 * is its own "meal", flagged `solo`.
 * @returns {{ date: string, meals: { name: string, solo: boolean }[] }[]}
 */
export function ingredientEatenHistory(trackedName, getRecipe, { log = readDailyLog(), limit = 5 } = {}) {
  const out = [];
  if (!log || typeof log !== 'object') return out;
  for (const date of Object.keys(log).sort().reverse()) {
    const meals = [];
    for (const entry of log[date]?.entries || []) {
      if (!entryIngredientNames(entry, getRecipe).some(n => isTrackedFood(trackedName, n))) continue;
      const recipe = entry.recipeId && typeof getRecipe === 'function' ? getRecipe(entry.recipeId) : null;
      const mealName = entry.recipeName || recipe?.title || entry.mealName;
      const name = String(mealName || entry.ingredientName || 'Untitled meal').trim();
      const solo = !mealName && !!entry.ingredientName;
      if (!meals.some(m => m.name.toLowerCase() === name.toLowerCase())) meals.push({ name, solo });
    }
    if (meals.length) out.push({ date, meals });
    if (out.length >= limit) break;
  }
  return out;
}
