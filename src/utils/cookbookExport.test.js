import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { buildXlsx, columnName, sheetName } from './xlsx.js';
import { recipeSheets, cookbookSheets, steps } from './cookbookExport.js';

const chili = {
  id: 'a', title: 'Beef Chili', category: 'lunch-dinner', cuisine: 'Mexican', servings: '4',
  prepTime: '15 min', cookTime: '', sourceUrl: 'https://example.com',
  ingredients: [{ quantity: '1', measurement: 'lb', ingredient: 'beef', notes: '' }, { quantity: '1/2', measurement: 'cup', ingredient: 'beans & rice', notes: '<drained>' }],
  instructions: '1. Brown\n2) Simmer\n\n',
};

test('columnName and sheetName', () => {
  assert.equal(columnName(0), 'A');
  assert.equal(columnName(25), 'Z');
  assert.equal(columnName(26), 'AA');
  const taken = new Set();
  assert.equal(sheetName('Mac/Cheese: [best]?', taken), 'Mac Cheese   best');
  assert.equal(sheetName('Mac Cheese   best', taken), 'Mac Cheese   best 2');
  assert.equal(sheetName('x'.repeat(40), taken).length, 31);
  assert.equal(sheetName('', taken), 'Sheet');
});

test('steps strips numbering and blanks', () => {
  assert.deepEqual(steps(chili.instructions), ['Brown', 'Simmer']);
});

test('recipeSheets lays out a recipe card', () => {
  const [sheet] = recipeSheets(chili);
  assert.equal(sheet.name, 'Beef Chili');
  assert.deepEqual(sheet.rows[0], ['Beef Chili']);
  assert.ok(sheet.rows.some(r => r[0] === 'Servings' && r[1] === 4));
  assert.ok(!sheet.rows.some(r => r[0] === 'Cook time'));
  assert.ok(sheet.rows.some(r => r[2] === 'beans & rice' && r[0] === '1/2'));
  assert.ok(sheet.rows.some(r => r[0] === 2 && r[1] === 'Simmer'));
});

test('cookbookSheets has a row per recipe and per ingredient', () => {
  const [recipes, ings] = cookbookSheets([chili, { id: 'b', title: 'Toast', ingredients: [], instructions: '' }]);
  assert.equal(recipes.rows.length, 3);
  assert.equal(recipes.rows[1][7], '1. Brown\n2. Simmer');
  assert.equal(recipes.rows[2][1], 'Other');
  assert.equal(ings.rows.length, 3);
});

test('buildXlsx writes a valid workbook with escaped text', async () => {
  const blob = await buildXlsx([...cookbookSheets([chili]), ...recipeSheets(chili)]);
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const names = Object.keys(zip.files);
  for (const f of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/styles.xml',
    'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet3.xml']) {
    assert.ok(names.includes(f), f);
  }
  const wb = await zip.file('xl/workbook.xml').async('string');
  assert.match(wb, /name="Recipes".*name="Ingredients".*name="Beef Chili"/);
  const s2 = await zip.file('xl/worksheets/sheet2.xml').async('string');
  assert.match(s2, /beans &amp; rice/);
  assert.match(s2, /&lt;drained&gt;/);
  assert.match(s2, /<c r="A1" t="inlineStr" s="1">/);
});

test('toAccountRecipe / alreadyHas', async () => {
  const { toAccountRecipe, alreadyHas } = await import('./cookbookRecipeCopy.js');
  const copy = toAccountRecipe({ ...chili, photo: 5 }, { token: 'Tok', sharedByName: 'Dan', newId: 'n1', now: 't' });
  assert.equal(copy.id, 'n1');
  assert.equal(copy.fromRecipeId, 'a');
  assert.equal(copy.fromCookbook, 'Tok');
  assert.equal(copy.source, 'cookbook');
  assert.equal(copy.photo, undefined);
  assert.equal(copy.ingredients.length, 2);
  assert.equal(alreadyHas([copy], chili, 'Tok'), true);
  assert.equal(alreadyHas([copy], chili, 'Other'), false);
  assert.equal(alreadyHas([{ id: 'a' }], chili, 'Other'), true); // the owner's own recipe
  assert.equal(alreadyHas([], chili, 'Tok'), false);
});
