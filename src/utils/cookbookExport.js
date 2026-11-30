/**
 * Spreadsheet layouts for the public cookbook's "Export to Excel".
 * Pure: recipes in, sheet specs out (see xlsx.js).
 */

const CATEGORY_LABELS = {
  breakfast: 'Breakfast', 'lunch-dinner': 'Lunch & Dinner', snacks: 'Snacks', desserts: 'Desserts', drinks: 'Drinks',
};
const categoryLabel = k => CATEGORY_LABELS[k] || 'Other';

/** Instruction text → numbered steps without their old "1." prefixes. */
export function steps(instructions) {
  return String(instructions || '')
    .split('\n')
    .map(s => s.replace(/^\d+[.)]\s*/, '').trim())
    .filter(Boolean);
}

const numOrText = v => {
  const s = String(v ?? '').trim();
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : s;
};

/** One recipe: a single sheet laid out like a recipe card. */
export function recipeSheets(r) {
  const rows = [
    [r.title],
    [],
    ['Category', categoryLabel(r.category)],
  ];
  if (r.cuisine) rows.push(['Cuisine', r.cuisine]);
  if (r.servings) rows.push(['Servings', numOrText(r.servings)]);
  if (r.prepTime) rows.push(['Prep time', r.prepTime]);
  if (r.cookTime) rows.push(['Cook time', r.cookTime]);
  if (r.sourceUrl) rows.push(['Source', r.sourceUrl]);
  if (r.ingredients?.length) {
    rows.push([], ['Ingredients'], ['Quantity', 'Unit', 'Ingredient', 'Notes']);
    for (const i of r.ingredients) rows.push([numOrText(i.quantity), i.measurement, i.ingredient, i.notes]);
  }
  const list = steps(r.instructions);
  if (list.length) {
    rows.push([], ['Instructions']);
    list.forEach((s, n) => rows.push([n + 1, s]));
  }
  return [{ name: r.title, rows, widths: [14, 60, 32, 32] }];
}

/** The whole cookbook: a Recipes sheet (one row each) and an Ingredients sheet. */
export function cookbookSheets(recipes) {
  const summary = [['Title', 'Category', 'Cuisine', 'Servings', 'Prep time', 'Cook time', 'Ingredients', 'Instructions', 'Source']];
  const ingredients = [['Recipe', 'Quantity', 'Unit', 'Ingredient', 'Notes']];
  for (const r of recipes) {
    summary.push([
      r.title, categoryLabel(r.category), r.cuisine, numOrText(r.servings), r.prepTime, r.cookTime,
      (r.ingredients || []).map(i => [i.quantity, i.measurement, i.ingredient].filter(Boolean).join(' ')).join('\n'),
      steps(r.instructions).map((s, n) => `${n + 1}. ${s}`).join('\n'),
      r.sourceUrl,
    ]);
    for (const i of r.ingredients || []) ingredients.push([r.title, numOrText(i.quantity), i.measurement, i.ingredient, i.notes]);
  }
  return [
    { name: 'Recipes', rows: summary, header: true, widths: [30, 16, 14, 10, 12, 12, 40, 70, 30] },
    { name: 'Ingredients', rows: ingredients, header: true, widths: [30, 10, 12, 32, 30] },
  ];
}
