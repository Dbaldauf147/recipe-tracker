/* global process */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksSpanishRecipe, looksSpanishText } from './recipeLanguage.js';
import { buildTranslatePrompt, parseTranslateReply, translateRecipeToEnglish, englishRecipe } from '../../lib/translateRecipe.js';

const SPANISH = {
  title: 'Pollo al Ajillo',
  description: 'Una receta clásica española.',
  ingredients: [
    { quantity: '1', measurement: 'kg', ingredient: 'de muslos de pollo' },
    { quantity: '8', measurement: '', ingredient: 'dientes de ajo picados' },
    { quantity: '3', measurement: '', ingredient: 'cucharadas de aceite de oliva' },
    { quantity: '', measurement: '', ingredient: 'sal y pimienta al gusto' },
  ],
  instructions: 'Calienta el aceite en una sartén grande a fuego medio.\nAgrega el pollo y dora por 8 minutos.\nAñade el ajo y cocina hasta que esté dorado.',
};

const ENGLISH_WITH_SPANISH_NAME = {
  title: 'Chili con Carne',
  description: '',
  ingredients: [
    { quantity: '1', measurement: 'lb', ingredient: 'ground beef' },
    { quantity: '1', measurement: '', ingredient: 'large onion, diced' },
    { quantity: '2', measurement: 'tbsp', ingredient: 'chili powder' },
    { quantity: '1', measurement: 'can', ingredient: 'kidney beans' },
  ],
  instructions: 'Brown the beef with the onion in a large pot.\nAdd the chili powder and beans and simmer for 30 minutes.',
};

test('a Spanish recipe is detected', () => {
  assert.equal(looksSpanishRecipe(SPANISH), true);
});

test('an English recipe with a Spanish dish name is not', () => {
  assert.equal(looksSpanishRecipe(ENGLISH_WITH_SPANISH_NAME), false);
  assert.equal(looksSpanishRecipe({ title: 'Pico de Gallo', ingredients: ['3 tomatoes, diced', '1/2 onion, minced', '1 jalapeño', 'juice of 1 lime', 'salt to taste'], instructions: 'Mix everything in a bowl and serve.' }), false);
});

test('plain ingredient lines work too', () => {
  assert.equal(looksSpanishRecipe({ title: 'Tortilla', ingredients: ['4 huevos', '2 papas grandes', '1 cebolla', 'aceite de oliva', 'sal'], instructions: 'Fríe las papas con la cebolla en el aceite. Bate los huevos y mezcla.' }), true);
});

test('too little text is never called Spanish', () => {
  assert.equal(looksSpanishText('Arroz con pollo'), false);
  assert.equal(looksSpanishRecipe(null), false);
  assert.equal(looksSpanishRecipe({}), false);
});

test('the prompt carries every ingredient line and the count', () => {
  const prompt = buildTranslatePrompt(SPANISH);
  assert.match(prompt, /same count \(4\)/);
  assert.match(prompt, /8 dientes de ajo picados/);
  assert.match(prompt, /1 kg de muslos de pollo/);
});

test('a reply with the same number of ingredients is accepted', () => {
  const reply = 'Here you go: {"title":"Garlic Chicken","description":"A classic Spanish recipe.","ingredients":[{"quantity":"1","measurement":"kg","ingredient":"chicken thighs"},{"quantity":"8","measurement":"clove","ingredient":"garlic, minced"},{"quantity":"3","measurement":"tbsp","ingredient":"olive oil"},{"quantity":"","measurement":"","ingredient":"salt and pepper to taste"}],"instructions":"Heat the oil.\\nAdd the chicken.\\nAdd the garlic."}';
  const out = parseTranslateReply(reply, SPANISH);
  assert.equal(out.title, 'Garlic Chicken');
  assert.deepEqual(out.ingredients[1], { quantity: '8', measurement: 'clove', ingredient: 'garlic, minced' });
  assert.equal(out.instructions.split('\n').length, 3);
});

test('a reply that drops an ingredient, or is not JSON, is rejected', () => {
  assert.equal(parseTranslateReply('{"title":"x","ingredients":[{"ingredient":"chicken"}],"instructions":""}', SPANISH), null);
  assert.equal(parseTranslateReply('sorry, I cannot', SPANISH), null);
  assert.equal(parseTranslateReply('{not json}', SPANISH), null);
});

test('plain-line mode keeps ingredients as strings', () => {
  const recipe = { title: 'Tortilla', ingredients: ['4 huevos', '1 cebolla'], instructions: '' };
  const out = parseTranslateReply('{"title":"Spanish Omelette","ingredients":["4 eggs","1 onion"],"instructions":""}', recipe, { structured: false });
  assert.deepEqual(out.ingredients, ['4 eggs', '1 onion']);
});

test('translateRecipeToEnglish merges the reply and marks the source language', async () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  try {
    let sent;
    const fetchImpl = async (url, init) => {
      sent = JSON.parse(init.body);
      return { ok: true, json: async () => ({ content: [{ text: '{"title":"Garlic Chicken","description":"","ingredients":[{"quantity":"1","measurement":"kg","ingredient":"chicken thighs"},{"quantity":"8","measurement":"clove","ingredient":"garlic"},{"quantity":"3","measurement":"tbsp","ingredient":"olive oil"},{"quantity":"","measurement":"","ingredient":"salt and pepper"}],"instructions":"Heat the oil."}' }] }) };
    };
    const out = await translateRecipeToEnglish({ ...SPANISH, sourceUrl: 'https://example.com/x' }, { fetchImpl });
    assert.equal(out.title, 'Garlic Chicken');
    assert.equal(out.translatedFrom, 'es');
    assert.equal(out.sourceUrl, 'https://example.com/x');
    assert.match(sent.messages[0].content, /Translate this recipe from Spanish/);

    const failing = async () => ({ ok: false });
    assert.equal(await translateRecipeToEnglish(SPANISH, { fetchImpl: failing }), null);
    // englishRecipe never fails an import: it falls back to the original.
    assert.equal(await englishRecipe(SPANISH, { fetchImpl: failing }), SPANISH);
    // …and doesn't call out at all for an English recipe.
    let called = false;
    assert.equal(await englishRecipe(ENGLISH_WITH_SPANISH_NAME, { fetchImpl: async () => { called = true; } }), ENGLISH_WITH_SPANISH_NAME);
    assert.equal(called, false);
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  }
});
