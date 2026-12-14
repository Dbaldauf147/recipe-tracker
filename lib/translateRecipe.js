/* global process */
// Translates an imported Spanish recipe into English with Claude. Shared by
// api/translate-recipe.js (the web import flow) and the server-side import
// routes the mobile app calls (api/extract-recipe.js, api/parse-recipe-image.js),
// so a Spanish recipe is English by the time any client shows it.
//
// Quantities are kept exactly; Spanish units are mapped to the English unit
// names the rest of the app understands (taza → cup, cucharada → tbsp, …).
// Any failure returns null and the caller keeps the original: an untranslated
// recipe is still better than a failed import.

import { looksSpanishRecipe } from '../src/utils/recipeLanguage.js';

const MODEL = 'claude-haiku-4-5-20251001';

function ingredientLine(ing) {
  if (typeof ing === 'string') return ing;
  return [ing?.quantity, ing?.measurement, ing?.ingredient].filter(Boolean).join(' ').trim();
}

export function buildTranslatePrompt(recipe, { structured = true } = {}) {
  const source = {
    title: recipe.title || '',
    description: recipe.description || '',
    ingredients: (recipe.ingredients || []).map(ingredientLine),
    instructions: recipe.instructions || '',
  };
  const ingredientShape = structured
    ? '"ingredients":[{"quantity":"","measurement":"","ingredient":""}]'
    : '"ingredients":["one ingredient line"]';
  return [
    'Translate this recipe from Spanish into natural American English.',
    'Return ONLY a JSON object, no markdown, with exactly this shape:',
    `{"title":"","description":"",${ingredientShape},"instructions":""}`,
    'Rules:',
    `- Keep the ingredients in the same order and the same count (${source.ingredients.length}); one output entry per input line.`,
    '- Keep every quantity exactly as written (numbers, fractions, ranges). Do not convert metric to imperial.',
    structured
      ? '- Put the unit in "measurement" using English names: taza→cup, cucharada→tbsp, cucharadita→tsp, gramos→g, kilo→kg, mililitros→ml, litro→liter, pizca→pinch, diente→clove, lata→can, rebanada→slice, manojo→bunch. Leave "measurement" empty when there is no unit.'
      : '- Write units in English: taza→cup, cucharada→tbsp, cucharadita→tsp, gramos→g, pizca→pinch, diente→clove, lata→can.',
    '- Use the common English name for each ingredient (e.g. "cebolla morada picada" → "red onion, chopped"). Keep names with no everyday English equivalent as they are (e.g. "chipotle", "queso fresco", "masa harina").',
    '- Translate the instructions step by step, keeping one step per line.',
    '- A dish name that is normally used in English as-is (e.g. "Pico de Gallo", "Tres Leches") stays as-is; otherwise translate the title.',
    '- If a field is empty, return it empty.',
    '',
    JSON.stringify(source),
  ].join('\n');
}

// Parses Claude's reply and checks it lines up with the source recipe. Returns
// the translated fields, or null if the reply can't be trusted.
export function parseTranslateReply(text, recipe, { structured = true } = {}) {
  const match = String(text || '').match(/\{[\s\S]*\}/);
  if (!match) return null;
  let parsed;
  try { parsed = JSON.parse(match[0]); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;

  const sourceCount = (recipe.ingredients || []).length;
  const ingredients = Array.isArray(parsed.ingredients) ? parsed.ingredients : [];
  // A dropped or merged ingredient would silently change the recipe — keep the
  // original rather than save a translation that lost something.
  if (ingredients.length !== sourceCount) return null;

  const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v));
  return {
    title: str(parsed.title) || recipe.title || '',
    description: str(parsed.description),
    ingredients: structured
      ? ingredients.map(ing => ({
        quantity: str(ing?.quantity),
        measurement: str(ing?.measurement),
        ingredient: str(ing?.ingredient),
      }))
      : ingredients.map(str),
    instructions: str(parsed.instructions),
  };
}

/**
 * Translate a recipe to English. `structured` says whether ingredients are
 * { quantity, measurement, ingredient } rows (default) or plain lines.
 * Resolves to the recipe with translated text fields and translatedFrom: 'es',
 * or null when it could not be translated.
 */
export async function translateRecipeToEnglish(recipe, { structured = true, fetchImpl = fetch } = {}) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || !recipe) return null;
  try {
    const response = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4000,
        messages: [{ role: 'user', content: buildTranslatePrompt(recipe, { structured }) }],
      }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const fields = parseTranslateReply(data.content?.[0]?.text || '', recipe, { structured });
    if (!fields) return null;
    return { ...recipe, ...fields, translatedFrom: 'es' };
  } catch {
    return null;
  }
}

/**
 * Translate only if the recipe reads as Spanish; otherwise (or on failure)
 * return it unchanged. For the import routes, which should never fail an
 * import because translation did.
 */
export async function englishRecipe(recipe, options) {
  if (!recipe || !looksSpanishRecipe(recipe)) return recipe;
  return (await translateRecipeToEnglish(recipe, options)) || recipe;
}
