// Spots a recipe written in Spanish so the import flow can translate it into
// English before it reaches the review screen. Pure and dependency-free: the
// web client and the api/ routes (lib/translateRecipe.js) share it.
//
// The test is deliberately one-sided. English recipes are full of Spanish dish
// names ("Pico de Gallo", "Chili con Carne", "Arroz con Pollo"), so a handful
// of Spanish words is not enough: Spanish has to clearly outnumber English
// across the whole recipe, not just show up in the title.

// Common Spanish function words and kitchen vocabulary. Kept to words that are
// not also everyday English recipe words ("sal" yes, "a" no).
const SPANISH_WORDS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'y', 'con', 'en', 'para', 'por',
  'una', 'un', 'unos', 'unas', 'al', 'que', 'se', 'hasta', 'sobre', 'muy',
  'o', 'su', 'sus', 'lo', 'le', 'es', 'esta', 'este', 'cada', 'bien', 'más',
  'taza', 'tazas', 'cucharada', 'cucharadas', 'cucharadita', 'cucharaditas',
  'gramos', 'kilo', 'kilos', 'litro', 'litros', 'pizca', 'diente', 'dientes',
  'sal', 'pimienta', 'ajo', 'cebolla', 'cebollas', 'aceite', 'oliva', 'agua',
  'azúcar', 'azucar', 'harina', 'leche', 'mantequilla', 'huevo', 'huevos',
  'pollo', 'carne', 'cerdo', 'res', 'pescado', 'queso', 'tomate', 'tomates',
  'limón', 'limon', 'jugo', 'zumo', 'arroz', 'frijoles', 'papas', 'patatas',
  'picado', 'picada', 'picados', 'picadas', 'molido', 'molida', 'fresco',
  'fresca', 'grande', 'grandes', 'pequeño', 'pequeña', 'mediano', 'mediana',
  'agregar', 'agrega', 'añadir', 'añade', 'mezclar', 'mezcla', 'cocinar',
  'cocina', 'hornear', 'hornea', 'calentar', 'calienta', 'cortar', 'corta',
  'freír', 'fríe', 'hervir', 'hierve', 'revolver', 'revuelve', 'servir',
  'sirve', 'retirar', 'retira', 'dejar', 'deja', 'minutos', 'horas', 'fuego',
  'horno', 'sartén', 'olla', 'tazón', 'bol', 'receta', 'ingredientes',
  'preparación', 'instrucciones', 'porciones', 'dorado', 'dorar', 'reservar',
]);

// The English words that dominate an English recipe. Spanish text barely uses
// any of them, so they are a strong counterweight.
const ENGLISH_WORDS = new Set([
  'the', 'and', 'with', 'of', 'to', 'in', 'a', 'an', 'for', 'into', 'over',
  'until', 'or', 'on', 'at', 'it', 'is', 'from', 'then', 'about', 'each',
  'cup', 'cups', 'tablespoon', 'tablespoons', 'teaspoon', 'teaspoons', 'tbsp',
  'tsp', 'ounce', 'ounces', 'oz', 'pound', 'pounds', 'lb', 'lbs', 'pinch',
  'clove', 'cloves', 'salt', 'pepper', 'garlic', 'onion', 'oil', 'water',
  'sugar', 'flour', 'milk', 'butter', 'egg', 'eggs', 'chicken', 'beef',
  'cheese', 'chopped', 'minced', 'diced', 'large', 'small', 'medium', 'fresh',
  'add', 'mix', 'stir', 'cook', 'bake', 'heat', 'serve', 'minutes', 'oven',
  'pan', 'bowl', 'until', 'remove', 'place', 'combine',
]);

function recipeText(recipe) {
  if (!recipe || typeof recipe !== 'object') return '';
  const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  const ingredientText = ingredients.map(ing => (
    typeof ing === 'string' ? ing : [ing?.quantity, ing?.measurement, ing?.ingredient].filter(Boolean).join(' ')
  ));
  return [recipe.title, recipe.description, ...ingredientText, recipe.instructions]
    .filter(v => typeof v === 'string' && v)
    .join('\n');
}

/**
 * Counts Spanish and English marker words in a piece of text.
 * @returns {{ spanish: number, english: number }}
 */
export function languageScore(text) {
  const words = String(text || '').toLowerCase().match(/[a-záéíóúüñ]+/g) || [];
  let spanish = 0;
  let english = 0;
  for (const w of words) {
    if (SPANISH_WORDS.has(w)) spanish++;
    if (ENGLISH_WORDS.has(w)) english++;
  }
  // ñ and the inverted marks never appear in English recipe prose outside a
  // dish name, so each occurrence counts as a little extra evidence.
  spanish += (String(text || '').match(/[ñ¿¡]/gi) || []).length;
  return { spanish, english };
}

/** True when free text reads as Spanish rather than English. */
export function looksSpanishText(text) {
  const { spanish, english } = languageScore(text);
  return spanish >= 6 && spanish > english * 2;
}

/**
 * True when an imported recipe (title, description, ingredients and
 * instructions together) reads as Spanish. Ingredients may be structured rows
 * or plain lines.
 */
export function looksSpanishRecipe(recipe) {
  return looksSpanishText(recipeText(recipe));
}
