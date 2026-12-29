import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { buildXlsx } from './xlsx.js';
import { readDelimited, readXlsx } from './xlsxRead.js';
import { applyImport, guessMapping, planImport, readTable, withMapping } from './exerciseImport.js';

const LIB = [
  { exercise: 'Bench press', muscleGroup: 'Chest', primaryMuscles: 'Pecs', videos: ['https://a.co/1'], nickname: 'BP' },
  { exercise: 'Cable fly', muscleGroup: '', videos: [] },
  { exercise: 'Happy baby', exerciseType: 'Stretching', mechanic: 'Compound', videos: [] },
];
const plan = (rows, opts) => {
  const t = readTable(rows);
  return planImport(LIB, t.body, guessMapping(t), { headerRow: t.headerRow, ...opts });
};

test('reads back a workbook the app wrote', async () => {
  const blob = await buildXlsx([{ name: 'A & B', rows: [['Exercise', 'Sets'], ['Dips <1>', 3], ['', ''], ['Row', 4]] }, { name: 'Two', rows: [['x']] }]);
  const sheets = await readXlsx(await blob.arrayBuffer());
  assert.deepEqual(sheets.map(s => s.name), ['A & B', 'Two']);
  assert.deepEqual(sheets[0].rows, [['Exercise', 'Sets'], ['Dips <1>', '3'], [], ['Row', '4']]);
});

test('reads what Excel itself writes: shared rich strings, gaps, booleans, hyperlinks', async () => {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Exercise</t></si><si><r><rPr/><t>Bench </t></r><r><t>press</t></r><rPh sb="0" eb="1"><t>no</t></rPh></si><si><t/></si></sst>');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><cols><col min="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"/><c r="C3" t="b"><v>1</v></c><c r="D3" t="str"><f>1+1</f><v>Watch</v></c></row></sheetData><hyperlinks><hyperlink ref="D3" r:id="rId9"/></hyperlinks></worksheet>');
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', '<Relationships><Relationship Id="rId9" Target="https://v.co/?a=1&amp;b=2" TargetMode="External"/></Relationships>');
  const [s] = await readXlsx(await zip.generateAsync({ type: 'uint8array' }));
  assert.deepEqual(s.rows, [['Exercise'], [], ['Bench press', '', 'TRUE', 'Watch']]);
  assert.deepEqual(s.links, { '2:3': 'https://v.co/?a=1&b=2' });
});

test('a file that is not a workbook is refused in plain words', async () => {
  await assert.rejects(readXlsx(new Uint8Array([1, 2, 3])), /couldn’t be opened/);
});

test('CSV keeps quoted commas, quotes and line breaks', () => {
  assert.deepEqual(readDelimited('\uFEFFa,b\r\n"x, ""y""","1\n2"\r\n'), [['a', 'b'], ['x, "y"', '1\n2']]);
});

test('finds the header under a title and guesses columns', () => {
  const t = readTable([['My list'], [], ['Workout', 'Group', 'Insta', 'Insta 2', 'Notes'], ['Dips', 'Chest', '', '', 'hi']]);
  assert.equal(t.headerRow, 2);
  assert.deepEqual(guessMapping(t), { 0: 'exercise', 1: 'muscleGroup', 2: 'videos', 3: 'videos' });
});

test('a Type column of Compound / Isolation maps to Movement', () => {
  assert.equal(guessMapping(readTable([['Exercise', 'Type'], ['A', 'isolation']]))[1], 'mechanic');
  assert.equal(guessMapping(readTable([['Exercise', 'Type'], ['A', 'Stretching']]))[1], 'exerciseType');
});

test('re-pointing a column moves the field, except videos', () => {
  assert.deepEqual(withMapping({ 0: 'exercise', 1: 'top' }, 1, 'exercise'), { 1: 'exercise' });
  assert.deepEqual(withMapping({ 0: 'videos' }, 1, 'videos'), { 0: 'videos', 1: 'videos' });
  assert.deepEqual(withMapping({ 0: 'top' }, 0, ''), {});
});

test('plans updates and adds, never removals, and blanks erase nothing', () => {
  const p = plan([
    ['Exercise', 'Muscle Group', 'Primary', 'Movement'],
    [' bench  PRESS', 'Shoulders', '', ''],
    ['Dips', 'Chest', '', 'compound'],
    ['Happy baby', '', '—', 'Compound'],
  ]);
  assert.deepEqual(p.updated, [{ name: 'Bench press', changes: [{ field: 'muscleGroup', from: 'Chest', to: 'Shoulders' }] }]);
  assert.deepEqual(p.added, [{ name: 'Dips', values: { muscleGroup: 'Chest', mechanic: 'Compound' } }]);
  assert.equal(p.unchanged, 1);
  assert.equal(p.notInFile, 1);
  const next = applyImport(LIB, p, new Set(), 'now');
  assert.deepEqual(next.map(r => r.exercise), ['Dips', 'Bench press', 'Cable fly', 'Happy baby']);
  assert.equal(next[1].nickname, 'BP');
  assert.equal(next[1].primaryMuscles, 'Pecs');
  assert.deepEqual(next[0].videos, []);
  assert.deepEqual(applyImport(LIB, p, new Set(['dips', 'bench press'])), LIB);
});

test('values that only repeat the guess are not changes', () => {
  const p = plan([['Exercise', 'Type', 'Movement', 'Muscle Group'], ['Cable fly', 'Strength Training', 'Isolation', 'Chest']], { guessGroup: () => 'Chest' });
  assert.equal(p.updated.length, 0);
  assert.equal(p.pinned, 3);
});

test('unreadable values, duplicates and nameless rows are reported with Excel row numbers', () => {
  const p = plan([['Exercise', 'Movement'], ['Cable fly', 'both'], ['cable fly', 'Compound'], ['', 'Compound']]);
  assert.equal(p.updated.length, 0);
  assert.deepEqual(p.problems.map(x => /Row \d+/.exec(x)[0]), ['Row 2', 'Row 3', 'Row 4']);
});

test('video cells use their hyperlink when the text is not an address', () => {
  const p = plan([['Exercise', 'Video'], ['Cable fly', 'Watch']], { links: { '1:1': 'https://v.co/x' } });
  assert.deepEqual(p.updated[0].changes[0].to, ['https://v.co/x']);
});
