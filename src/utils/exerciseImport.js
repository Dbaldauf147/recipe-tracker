// Dropping a spreadsheet on the Exercises tab: which column is which, and what
// that would change. Pure — components/ExerciseImportModal.jsx draws it.
//
// The import MERGES. Rows are matched to exercises by name; matches are
// updated, new names added, and an exercise missing from the file is left
// alone. A blank cell never clears a value.

import { normalizeExerciseType, effectiveExerciseType } from './exerciseTypes.js';
import { inferMechanic, normalizeMechanic } from './exerciseMechanic.js';

export const IMPORT_FIELDS = [
  { key: 'exercise', label: 'Exercise name', aliases: ['exercise', 'exercises', 'workout', 'name', 'exercise name'] },
  { key: 'exerciseType', label: 'Type', aliases: ['type', 'exercise type'] },
  { key: 'mechanic', label: 'Movement', aliases: ['movement', 'compound / isolation', 'compound/isolation', 'compound or isolation', 'mechanic'] },
  { key: 'muscleGroup', label: 'Muscle group', aliases: ['muscle group', 'group', 'muscle'] },
  { key: 'primaryMuscles', label: 'Primary muscles', aliases: ['primary', 'primary muscles', 'primary muscle'] },
  { key: 'secondaryMuscles', label: 'Secondary muscles', aliases: ['secondary', 'secondary muscles', 'secondary muscle'] },
  { key: 'videos', label: 'Videos', aliases: ['videos', 'video', 'insta', 'instagram', 'youtube', 'link', 'links', 'url'] },
  { key: 'alternative', label: 'Alternative', aliases: ['alternative', 'alternatives', 'alt'] },
  { key: 'top', label: 'Top', aliases: ['top'] },
  { key: 'retired', label: 'Retired', aliases: ['retired'] },
];

const norm = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const key = v => norm(v).toLowerCase();
const isBlank = v => ['', '-', '–', '—'].includes(norm(v));

function fieldForHeader(header) {
  const h = key(header);
  // "Insta 2", "Video 3": numbered columns of the same thing.
  const base = h.replace(/\s*\d+$/, '');
  return IMPORT_FIELDS.find(f => f.aliases.includes(h))?.key
    || (IMPORT_FIELDS.find(f => f.key === 'videos').aliases.includes(base) ? 'videos' : '');
}

/** The header row: the first of the top ten naming an exercise column, else the first non-empty. */
export function findHeaderRow(rows) {
  const named = rows.slice(0, 10).findIndex(r => r.some(c => fieldForHeader(c) === 'exercise'));
  if (named >= 0) return named;
  return Math.max(0, rows.findIndex(r => r.some(c => !isBlank(c))));
}

/** Rows → { columns: [{ index, header, samples }], body, headerRow } */
export function readTable(rows) {
  const headerRow = findHeaderRow(rows);
  const body = rows.slice(headerRow + 1);
  const width = rows.slice(headerRow).reduce((n, r) => Math.max(n, r.length), 0);
  const columns = [];
  for (let i = 0; i < width; i++) {
    const values = body.map(r => norm(r[i])).filter(v => !isBlank(v));
    const header = norm(rows[headerRow]?.[i]);
    if (!header && values.length === 0) continue;
    columns.push({ index: i, header, samples: [...new Set(values)].slice(0, 3) });
  }
  return { columns, body, headerRow };
}

/** Best guess: { [columnIndex]: fieldKey }. Each field once, except videos. */
export function guessMapping({ columns, body }) {
  const out = {};
  const used = new Set();
  for (const c of columns) {
    let field = fieldForHeader(c.header);
    // A "Type" column holding Compound / Isolation is the movement column.
    if (field === 'exerciseType' && body.some(r => normalizeMechanic(r[c.index]))
      && !body.some(r => typeFrom(r[c.index]))) field = 'mechanic';
    if (!field || (used.has(field) && field !== 'videos')) continue;
    used.add(field);
    out[c.index] = field;
  }
  return out;
}

/** The mapping with one column re-pointed; a field moves rather than doubling up. */
export function withMapping(mapping, column, field) {
  const next = { ...mapping };
  if (field && field !== 'videos') {
    for (const k of Object.keys(next)) if (next[k] === field) delete next[k];
  }
  if (field) next[column] = field; else delete next[column];
  return next;
}

function typeFrom(v) {
  const s = key(v);
  return normalizeExerciseType(s) || (/^strength/.test(s) ? 'Strength Training' : /^(stretch|mobility)/.test(s) ? 'Stretching' : '');
}
const YES = new Set(['x', 'yes', 'y', 'true', '1', '✓', '★']);
const NO = new Set(['no', 'n', 'false', '0']);

/** A cell as the field stores it; undefined = nothing to import; null = unreadable. */
function parseCell(field, raw) {
  if (isBlank(raw)) return undefined;
  if (field === 'exerciseType') return typeFrom(raw) || null;
  if (field === 'mechanic') return normalizeMechanic(raw) || null;
  if (field === 'top' || field === 'retired') return YES.has(key(raw)) ? true : NO.has(key(raw)) ? false : null;
  if (field === 'videos') {
    const urls = String(raw).split(/[\s,;]+/).filter(u => /^https?:\/\//i.test(u));
    return urls.length ? urls : null;
  }
  return norm(raw);
}

const same = (a, b) => (Array.isArray(b) ? JSON.stringify(a || []) === JSON.stringify(b)
  : typeof b === 'boolean' ? !!a === b : norm(a) === b);

/**
 * What importing would do.
 *
 * options: { links: { 'row:col': url }, headerRow, guessGroup(name) }
 * Returns {
 *   added:   [{ name, values }]
 *   updated: [{ name, changes: [{ field, from, to }] }]
 *   unchanged, notInFile, pinned   counts
 *   problems: [string]
 * }
 * A cell that only repeats what the app already guesses for a blank value is
 * not a change (`pinned`): Export CSV writes the guesses out, so counting them
 * would bury the real edits when that file comes back.
 */
export function planImport(library, body, mapping, { links = {}, headerRow = 0, guessGroup = () => '' } = {}) {
  const byName = new Map();
  for (const row of library) if (key(row?.exercise) && !byName.has(key(row.exercise))) byName.set(key(row.exercise), row);
  const cols = Object.entries(mapping).map(([i, field]) => [Number(i), field]);
  const nameCol = cols.find(([, f]) => f === 'exercise')?.[0];
  const plan = { added: [], updated: [], unchanged: 0, notInFile: 0, pinned: 0, problems: [] };
  if (nameCol == null) return plan;

  const labelOf = f => IMPORT_FIELDS.find(x => x.key === f).label;
  const seen = new Set();
  body.forEach((cells, i) => {
    const line = headerRow + i + 2; // as Excel numbers it
    const name = norm(cells[nameCol]);
    if (isBlank(name)) {
      if (cols.some(([c]) => !isBlank(cells[c]))) plan.problems.push(`Row ${line} has no exercise name, so it’s skipped.`);
      return;
    }
    if (seen.has(key(name))) { plan.problems.push(`Row ${line}: ${name} is already in the file above, so this row is skipped.`); return; }
    seen.add(key(name));

    const values = {};
    for (const [c, field] of cols) {
      if (field === 'exercise') continue;
      const link = links[`${headerRow + 1 + i}:${c}`];
      const raw = field === 'videos' && link && !/https?:\/\//i.test(cells[c] || '') ? link : cells[c];
      // The old spreadsheets retire an exercise by writing it under Alternative.
      if (field === 'alternative' && key(raw) === 'retired') { values.retired = true; continue; }
      const v = parseCell(field, raw);
      if (v === undefined) continue;
      if (v === null) { plan.problems.push(`Row ${line}: ${name} — “${norm(raw)}” isn’t a ${labelOf(field)} value, so it’s ignored.`); continue; }
      values[field] = field === 'videos' ? [...new Set([...(values.videos || []), ...v])] : v;
    }

    const row = byName.get(key(name));
    if (!row) { plan.added.push({ name, values }); return; }
    const group = norm(row.muscleGroup) || guessGroup(row.exercise);
    const guesses = {
      muscleGroup: guessGroup(row.exercise),
      exerciseType: effectiveExerciseType({ ...row, exerciseType: '' }, group),
      mechanic: inferMechanic(row.exercise),
    };
    const changes = [];
    for (const f of IMPORT_FIELDS) {
      if (!(f.key in values) || same(row[f.key], values[f.key])) continue;
      if (!norm(row[f.key]) && guesses[f.key] === values[f.key]) { plan.pinned++; continue; }
      changes.push({ field: f.key, from: row[f.key], to: values[f.key] });
    }
    if (changes.length) plan.updated.push({ name: row.exercise, changes }); else plan.unchanged++;
  });
  plan.notInFile = [...byName.keys()].filter(k => !seen.has(k)).length;
  return plan;
}

/** The library with the plan applied, leaving out names (lowercased) in `skip`. */
export function applyImport(library, plan, skip = new Set(), now = new Date().toISOString()) {
  const updates = new Map(plan.updated.filter(u => !skip.has(key(u.name))).map(u => [key(u.name), u.changes]));
  const rows = library.map(row => {
    const changes = updates.get(key(row?.exercise));
    return changes ? { ...row, ...Object.fromEntries(changes.map(c => [c.field, c.to])) } : row;
  });
  const fresh = plan.added.filter(a => !skip.has(key(a.name))).map(a => ({
    exercise: a.name, primaryMuscles: '', secondaryMuscles: '', group: '', muscleGroup: '', exerciseType: '',
    thisWeek: 0, lastWeek: 0, alternative: '', top: false, nickname: '', retired: false, videos: [],
    ...a.values, addedAt: now,
  }));
  return [...fresh, ...rows];
}
