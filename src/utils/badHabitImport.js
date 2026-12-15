// Paste a bad habit's history in from Excel / Google Sheets.
//
// People keep this kind of log in one of two shapes, and the parser takes both
// without being told which:
//
//   • A list of dates — one row per time it happened.
//         1/3/2025
//         1/9/2025
//   • A date column plus a value column — one row per day.
//         Date       Smoked
//         1/3/2025   Yes
//         1/4/2025   No
//         1/5/2025   2          ← a count; anything above zero is a slip
//
// Header rows, a weekday column, totals rows and so on are skipped: the date
// column is whichever column holds the most dates, and the value is the first
// non-empty cell to its right. A row's value decides it; if no row has any
// value at all, the paste is a list and every date is a slip.
//
// Pure: returns what the paste says, and the caller decides what to write.

import { dayKeyOf, dateOfDayKey } from './badHabits.js';

const pad2 = (n) => String(n).padStart(2, '0');

// Excel day serials, for a date column that was copied unformatted (45658 =
// 2025-01-01). Bounded so an ordinary count like "3" never reads as 1900.
const SERIAL_MIN = 20000; // 1954
const SERIAL_MAX = 80000; // 2119

/** One date cell → "YYYY-MM-DD", or null. US month-first, like the rest of the habit imports. */
export function parseDateCell(raw) {
  const t = String(raw ?? '').replace(/^["']+|["']+$/g, '').trim();
  if (!t) return null;
  const valid = (y, mo, d) => {
    const dt = new Date(y, mo - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d ? `${y}-${pad2(mo)}-${pad2(d)}` : null;
  };
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/);
  if (m) return valid(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  if (/^\d+(\.\d+)?$/.test(t)) {
    const n = Math.floor(Number(t));
    if (n < SERIAL_MIN || n > SERIAL_MAX) return null;
    // Serial 1 is 1900-01-01, and Excel counts a 29 Feb 1900 that never was.
    return dayKeyOf(new Date(1899, 11, 30 + n));
  }
  // "Jan 5, 2025", "Sunday, January 5, 2025", "5 January 2025". Needs a letter
  // and a 4-digit year so a stray word or number never turns into a date.
  if (/[a-z]/i.test(t) && /\b\d{4}\b/.test(t)) {
    const d = new Date(t.replace(/^[a-z]+,\s*(?=[a-z])/i, ''));
    if (!isNaN(d.getTime())) return dayKeyOf(d);
  }
  return null;
}

const norm = (v) => String(v ?? '').replace(/[️‍]/g, '').replace(/^["']+|["']+$/g, '').trim().toLowerCase();

const YES = new Set(['yes', 'y', 'true', 't', 'x', '✓', '✔', '✅', '☑', 'done', 'did', 'did it', 'happened', 'slip', 'slipped', 'relapse', 'relapsed', 'red', 'bad', 'fail', 'failed', '❌', '✗', '✕', '✖', '👎']);
const NO = new Set(['no', 'n', 'false', 'f', 'clean', 'none', 'green', 'good', 'ok', '-', '--', '–', '—', 'n/a', 'na', '👍']);

/** 'slip' | 'clean' | 'blank' | 'unknown' for one value cell. */
export function classifyValueCell(raw) {
  const x = norm(raw);
  if (!x) return 'blank';
  if (YES.has(x)) return 'slip';
  if (NO.has(x)) return 'clean';
  if (/^-?\d+(\.\d+)?$/.test(x)) return Number(x) > 0 ? 'slip' : 'clean';
  return 'unknown';
}

/**
 * @param {string} text  what was pasted
 * @param {Date} [today] dates after today are left out (a typo, not history)
 * @returns {{
 *   slips: string[],      day keys it happened, oldest first
 *   clean: string[],      day keys the sheet says it didn't (two-column pastes only)
 *   firstKey: string|null, earliest date in the paste, slip or clean
 *   lastKey: string|null,
 *   mode: 'list'|'values'|null,
 *   skippedRows: number,  rows with no date (headers, totals, notes)
 *   future: number,       dates after today, left out
 *   unknown: [string, number][], value cells it couldn't read, most common first
 * }}
 */
export function parseBadHabitPaste(text, today = new Date()) {
  const rows = String(text || '').replace(/\r/g, '').split('\n')
    .filter(l => l.trim())
    .map(l => (l.includes('\t') ? l.split('\t') : [l]));
  const empty = { slips: [], clean: [], firstKey: null, lastKey: null, mode: null, skippedRows: 0, future: 0, unknown: [] };
  if (!rows.length) return empty;

  // The date column: whichever holds the most dates.
  const width = Math.max(...rows.map(r => r.length));
  let dateCol = 0; let best = 0;
  for (let c = 0; c < width; c++) {
    let n = 0;
    for (const r of rows) if (parseDateCell(r[c])) n++;
    if (n > best) { best = n; dateCol = c; }
  }
  if (!best) return { ...empty, skippedRows: rows.length };

  const todayKey = dayKeyOf(today);
  const dated = [];
  let skippedRows = 0; let future = 0;
  for (const r of rows) {
    const key = parseDateCell(r[dateCol]);
    if (!key) { skippedRows++; continue; }
    if (key > todayKey) { future++; continue; }
    const value = r.slice(dateCol + 1).find(v => String(v ?? '').trim());
    dated.push({ key, value });
  }
  const mode = dated.some(d => d.value !== undefined) ? 'values' : 'list';

  const slip = new Set(); const clean = new Set(); const unknown = new Map();
  for (const { key, value } of dated) {
    const kind = mode === 'list' ? 'slip' : classifyValueCell(value);
    if (kind === 'slip') slip.add(key);
    else if (kind === 'clean' || kind === 'blank') clean.add(key);
    else { const v = norm(value); unknown.set(v, (unknown.get(v) || 0) + 1); }
  }
  // The same day twice (two rows, say a morning and an evening) is a slip if either says so.
  for (const k of slip) clean.delete(k);

  const all = [...slip, ...clean].sort();
  return {
    slips: [...slip].sort(),
    clean: [...clean].sort(),
    firstKey: all[0] || null,
    lastKey: all[all.length - 1] || null,
    mode,
    skippedRows,
    future,
    unknown: [...unknown.entries()].sort((a, b) => b[1] - a[1]),
  };
}

/** "Jan 3, 2025" for a day key — for the import summary. */
export function importDateLabel(key) {
  const d = dateOfDayKey(key);
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}
