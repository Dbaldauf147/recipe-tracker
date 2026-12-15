// Vercel serverless function: translates an imported Spanish recipe into
// English. Auto-routed at /api/translate-recipe.
//
// POST { recipe: { title, description, ingredients: [{ quantity, measurement,
// ingredient }], instructions } }
// → 200 { recipe, translated: true }   translated copy (translatedFrom: 'es')
// → 200 { recipe, translated: false }  not Spanish, returned unchanged
// → 502 { error }                      Spanish, but the translation failed

import { looksSpanishRecipe } from '../src/utils/recipeLanguage.js';
import { translateRecipeToEnglish } from '../lib/translateRecipe.js';
import { aiConfigured } from '../lib/aiMessages.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const recipe = req.body?.recipe;
  if (!recipe || typeof recipe !== 'object' || !Array.isArray(recipe.ingredients ?? [])) {
    return res.status(400).json({ error: 'Missing recipe' });
  }
  if (!looksSpanishRecipe(recipe)) {
    return res.status(200).json({ recipe, translated: false });
  }
  if (!aiConfigured()) {
    return res.status(500).json({ error: 'No AI provider configured (set ANTHROPIC_API_KEY or GEMINI_API_KEY)' });
  }
  const translated = await translateRecipeToEnglish(recipe);
  if (!translated) {
    return res.status(502).json({ error: "Couldn't translate this recipe." });
  }
  return res.status(200).json({ recipe: translated, translated: true });
}
