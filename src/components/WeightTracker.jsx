import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { todayKey } from '../utils/localDate';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts';
import { saveField } from '../utils/firestoreSync';
import { recordWeightLogEdit, flushWeightLog } from '../utils/weightLogSync';
import { WEIGHT_KEY, weightsToMap, mapToWeights, reloadShownWeights } from '../utils/weightLogCore.js';
import { weekWeighWindowDays } from '../utils/weighWindow';
import styles from './WeightTracker.module.css';

function downloadWeightCSV(log) {
  const header = 'Date,Weight (lbs)\n';
  const rows = [...log].sort((a, b) => a.date.localeCompare(b.date))
    .map(e => `${e.date},${e.weight}`).join('\n');
  const blob = new Blob([header + rows], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `weight-log-${todayStr()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function parseWeightCSV(text) {
  const lines = text.trim().split('\n');
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // Skip header rows
    if (/date/i.test(line) && /weight/i.test(line)) continue;
    const parts = line.split(',');
    if (parts.length < 2) continue;
    const dateStr = parts[0].trim();
    const weight = parseFloat(parts[1].trim());
    if (!weight || isNaN(weight)) continue;
    // Accept YYYY-MM-DD or MM/DD/YYYY formats
    let normalized = dateStr;
    const slashMatch = dateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (slashMatch) {
      normalized = `${slashMatch[3]}-${slashMatch[1].padStart(2, '0')}-${slashMatch[2].padStart(2, '0')}`;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
      entries.push({ date: normalized, weight });
    }
  }
  return entries;
}

// Paste-from-Excel helpers. Excel copies cells as tab-separated values; we
// also accept CSV. The grid is shown to the user with column-mapping
// dropdowns *before* anything is imported.
function detectDelim(firstLine) {
  const tabs = (firstLine.match(/\t/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  if (tabs === 0 && commas === 0) return null;
  return tabs >= commas ? '\t' : ',';
}

function looksLikeDateCell(s) {
  if (!s) return false;
  const v = s.trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(v)) return true;
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(v)) return true;
  // "May 11, 2026" / "Jan 5 2024" / "March 17, 2025"
  if (/^[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}$/.test(v)) return true;
  return false;
}

// Pasted text from a rendered web page often comes one cell per line
// instead of one row per line (e.g. selecting from the Weight Log table
// itself). We detect that shape and reconstruct rows by anchoring on
// date-like cells.
function reconstructVerticalRows(rows) {
  const cells = rows.flatMap(r => r.filter(c => c.length > 0));
  let startIdx = 0;
  while (startIdx < cells.length && !looksLikeDateCell(cells[startIdx])) startIdx++;
  if (startIdx >= cells.length) return null;
  const out = [];
  let current = [];
  for (let i = startIdx; i < cells.length; i++) {
    const cell = cells[i];
    if (looksLikeDateCell(cell) && current.length > 0) {
      out.push(current);
      current = [cell];
    } else {
      current.push(cell);
    }
  }
  if (current.length > 0) out.push(current);
  return out.length > 0 ? out : null;
}

function parsePasteGrid(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter(l => l.length > 0);
  if (lines.length === 0) return { rows: [], colCount: 0 };
  const delim = detectDelim(lines[0]) || '\t';
  const rows = lines
    .map(l => l.split(delim).map(c => c.trim()))
    .filter(r => r.some(c => c.length > 0));

  // If most lines have only one populated cell, we're likely reading
  // rendered DOM text, not a spreadsheet grid — switch to vertical mode.
  const oneCellRows = rows.filter(r => r.filter(c => c.length > 0).length === 1).length;
  if (rows.length > 4 && oneCellRows / rows.length > 0.5) {
    const reconstructed = reconstructVerticalRows(rows);
    if (reconstructed) {
      const colCount = Math.max(...reconstructed.map(r => r.length));
      for (const r of reconstructed) while (r.length < colCount) r.push('');
      return { rows: reconstructed, colCount };
    }
  }

  const colCount = rows.length === 0 ? 0 : Math.max(...rows.map(r => r.length));
  for (const r of rows) while (r.length < colCount) r.push('');
  return { rows, colCount };
}

function isPasteHeaderRow(row) {
  return row.some(cell => /^(date|weight|wt|lbs|kg|pounds)\b/i.test(cell));
}

function autoMapPasteColumns(rows) {
  if (rows.length === 0) return [];
  const first = rows[0];
  if (isPasteHeaderRow(first)) {
    return first.map(cell => {
      const v = cell.toLowerCase();
      if (/date/.test(v)) return 'date';
      if (/weight|wt|lbs|kg|pounds/.test(v)) return 'weight';
      return 'ignore';
    });
  }
  // Sniff up to 6 rows so a single bad row (e.g. "Missing — enter weight")
  // doesn't prevent column detection.
  const sample = rows.slice(0, Math.min(6, rows.length));
  const colCount = first.length;
  const types = new Array(colCount).fill('ignore');
  for (let c = 0; c < colCount; c++) {
    let dateHits = 0;
    let weightHits = 0;
    let cellsSeen = 0;
    for (const row of sample) {
      const cell = (row[c] || '').trim();
      if (!cell) continue;
      cellsSeen++;
      if (looksLikeDateCell(cell)) dateHits++;
      if (/^\d+(\.\d+)?$/.test(cell)) {
        const n = parseFloat(cell);
        if (n >= 50 && n < 600) weightHits++;
      }
    }
    if (cellsSeen === 0) continue;
    if (dateHits / cellsSeen >= 0.5) types[c] = 'date';
    else if (weightHits / cellsSeen >= 0.5) types[c] = 'weight';
  }
  // First match wins for each role.
  let dateAssigned = false, weightAssigned = false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === 'date') {
      if (dateAssigned) types[i] = 'ignore';
      else dateAssigned = true;
    } else if (types[i] === 'weight') {
      if (weightAssigned) types[i] = 'ignore';
      else weightAssigned = true;
    }
  }
  return types;
}

function normalizePasteDate(raw) {
  const v = String(raw).trim();
  if (!v) return null;
  const iso = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const slash = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (slash) {
    let yr = slash[3];
    if (yr.length === 2) yr = '20' + yr;
    return `${yr}-${slash[1].padStart(2, '0')}-${slash[2].padStart(2, '0')}`;
  }
  // Only fall back to Date.parse for strings containing a month name —
  // otherwise stray short numbers (like "19") get parsed as years.
  if (/[A-Za-z]{3,}/.test(v)) {
    const parsed = new Date(v);
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      if (y > 1900 && y < 2200) {
        return `${y}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
      }
    }
  }
  return null;
}

function normalizePasteWeight(raw) {
  const cleaned = String(raw).replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  if (!cleaned || isNaN(n) || n <= 0) return null;
  return n;
}

function PasteImportModal({ existingDates, onClose, onImport }) {
  const [rawText, setRawText] = useState('');
  const [columnMap, setColumnMap] = useState([]);
  const [userTouched, setUserTouched] = useState(false);

  const grid = useMemo(() => parsePasteGrid(rawText), [rawText]);
  const hasHeader = grid.rows.length > 0 && isPasteHeaderRow(grid.rows[0]);
  const dataRows = hasHeader ? grid.rows.slice(1) : grid.rows;

  useEffect(() => {
    if (!userTouched) setColumnMap(autoMapPasteColumns(grid.rows));
  }, [grid.colCount, hasHeader, rawText, userTouched]);

  const setColAt = (idx, value) => {
    setUserTouched(true);
    setColumnMap(prev => {
      const next = [...prev];
      while (next.length < grid.colCount) next.push('ignore');
      if (value === 'date' || value === 'weight') {
        next.forEach((v, i) => { if (i !== idx && v === value) next[i] = 'ignore'; });
      }
      next[idx] = value;
      return next;
    });
  };

  const dateCol = columnMap.indexOf('date');
  const weightCol = columnMap.indexOf('weight');

  const parsed = useMemo(() => {
    if (dateCol < 0 || weightCol < 0) return { entries: [], invalid: 0, duplicates: 0 };
    const entries = [];
    let invalid = 0;
    let duplicates = 0;
    const seen = new Set();
    for (const row of dataRows) {
      const dRaw = row[dateCol] || '';
      const wRaw = row[weightCol] || '';
      if (!dRaw.trim() && !wRaw.trim()) continue;
      const d = normalizePasteDate(dRaw);
      const w = normalizePasteWeight(wRaw);
      if (!d || w === null) { invalid++; continue; }
      if (seen.has(d) || existingDates.has(d)) { duplicates++; continue; }
      seen.add(d);
      entries.push({ date: d, weight: w });
    }
    return { entries, invalid, duplicates };
  }, [dataRows, dateCol, weightCol, existingDates]);

  const canImport = dateCol >= 0 && weightCol >= 0 && parsed.entries.length > 0;
  const previewLimit = 8;

  return (
    <div className={styles.setupOverlay} onClick={onClose}>
      <div className={styles.pasteModal} onClick={e => e.stopPropagation()}>
        <h3 className={styles.setupTitle}>Paste from Excel</h3>
        <p className={styles.setupDesc}>
          Copy cells from a spreadsheet (Date and Weight columns) and paste them below.
          You'll see a preview with column mapping before anything is imported.
        </p>
        <textarea
          className={styles.pasteTextarea}
          value={rawText}
          onChange={e => { setRawText(e.target.value); setUserTouched(false); }}
          placeholder="Paste here — one row per weigh-in"
          rows={5}
          autoFocus
        />
        {grid.colCount > 0 && (
          <div className={styles.pastePreview}>
            <div className={styles.pasteSummary}>
              {dataRows.length} {dataRows.length === 1 ? 'row' : 'rows'} · {grid.colCount} {grid.colCount === 1 ? 'column' : 'columns'}
              {hasHeader && <span className={styles.pasteBadge}> header skipped</span>}
            </div>
            <div className={styles.pasteHint}>Map each column below — pick which is Date and which is Weight.</div>
            <div className={styles.pasteTableWrap}>
              <table className={styles.pasteTable}>
                <thead>
                  <tr>
                    {Array.from({ length: grid.colCount }).map((_, i) => (
                      <th key={i}>
                        <select
                          className={styles.pasteSelect}
                          value={columnMap[i] || 'ignore'}
                          onChange={e => setColAt(i, e.target.value)}
                        >
                          <option value="ignore">Ignore</option>
                          <option value="date">Date</option>
                          <option value="weight">Weight (lbs)</option>
                        </select>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dataRows.slice(0, previewLimit).map((row, i) => (
                    <tr key={i}>
                      {Array.from({ length: grid.colCount }).map((_, c) => (
                        <td key={c}>{row[c] || ''}</td>
                      ))}
                    </tr>
                  ))}
                  {dataRows.length > previewLimit && (
                    <tr>
                      <td colSpan={grid.colCount} className={styles.pasteMore}>
                        … and {dataRows.length - previewLimit} more
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className={styles.pasteCounts}>
              <span className={styles.pasteOk}>{parsed.entries.length} valid</span>
              {parsed.invalid > 0 && <span className={styles.pasteWarn}>{parsed.invalid} invalid</span>}
              {parsed.duplicates > 0 && <span className={styles.pasteDup}>{parsed.duplicates} duplicate</span>}
            </div>
          </div>
        )}
        <div className={styles.pasteActions}>
          <button type="button" className={styles.pasteCancel} onClick={onClose}>Cancel</button>
          <button
            type="button"
            className={styles.pasteConfirm}
            disabled={!canImport}
            onClick={() => { onImport(parsed.entries); onClose(); }}
          >
            Import {parsed.entries.length} {parsed.entries.length === 1 ? 'entry' : 'entries'}
          </button>
        </div>
      </div>
    </div>
  );
}

function loadWeightLog() {
  try {
    const raw = JSON.parse(localStorage.getItem(WEIGHT_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return [...raw].sort((a, b) => a.date.localeCompare(b.date));
  } catch { return []; }
}

/** This browser's copy only — never touches the account's saved weigh-ins. */
function saveWeightLogLocally(log) {
  localStorage.setItem(WEIGHT_KEY, JSON.stringify(mapToWeights(weightsToMap(log))));
  window.dispatchEvent(new Event('weight-logged'));
}

/**
 * Save an edit. `prev` is the copy it was made to: only the dates that differ
 * are written, so weigh-ins logged on the phone since this page loaded survive.
 */
function saveWeightLog(prev, log, user) {
  if (user?.uid) recordWeightLogEdit(prev, log, user);
  else saveWeightLogLocally(log);
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getWeighSettings() {
  try {
    const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
    return {
      repeatEvery: stats.weighRepeatEvery || 1,
      repeatUnit: stats.weighRepeatUnit || 'week',
      weekDays: stats.weighWeekDays || ['monday'],
      monthOption: stats.weighMonthOption || 'day', // 'day' or 'weekday'
      monthDay: stats.weighMonthDay || 1,
      monthWeek: stats.weighMonthWeek || '1st',
      monthWeekday: stats.weighMonthWeekday || 'monday',
    };
  } catch {}
  return { repeatEvery: 1, repeatUnit: 'week', weekDays: ['monday'], monthOption: 'day', monthDay: 1, monthWeek: '1st', monthWeekday: 'monday' };
}

// Legacy compat
function getWeighFrequency() {
  const s = getWeighSettings();
  if (s.repeatUnit === 'day') return 'daily';
  if (s.repeatUnit === 'week' && s.repeatEvery === 2) return 'biweekly';
  if (s.repeatUnit === 'week') return 'weekly';
  if (s.repeatUnit === 'month') return 'monthly';
  if (s.repeatUnit === 'year') return 'monthly';
  return 'weekly';
}

function getDaysSinceLastWeigh(log) {
  if (log.length === 0) return null;
  const last = log[log.length - 1].date;
  const diff = Math.floor((new Date() - new Date(last + 'T00:00:00')) / (1000 * 60 * 60 * 24));
  return diff;
}

const DAY_MAP = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function isWeighDay(date, settings) {
  const { repeatUnit, repeatEvery, weekDays, monthOption, monthDay, monthWeek, monthWeekday } = settings;
  if (repeatUnit === 'day') return true;
  if (repeatUnit === 'week') {
    const dayName = DAY_NAMES[date.getDay()];
    return (weekDays || ['monday']).includes(dayName);
  }
  if (repeatUnit === 'month') {
    if (monthOption === 'day') return date.getDate() === (monthDay || 1);
    // Nth weekday
    const weekNum = { '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, 'last': -1 };
    const targetDow = DAY_MAP[monthWeekday || 'monday'];
    if (weekNum[monthWeek] === -1) {
      const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0);
      let d = lastDay.getDate();
      while (new Date(date.getFullYear(), date.getMonth(), d).getDay() !== targetDow) d--;
      return date.getDate() === d;
    }
    const n = weekNum[monthWeek] || 1;
    let count = 0;
    for (let d = 1; d <= date.getDate(); d++) {
      if (new Date(date.getFullYear(), date.getMonth(), d).getDay() === targetDow) count++;
    }
    return count === n && date.getDay() === targetDow;
  }
  if (repeatUnit === 'year') {
    return date.getMonth() === 0 && date.getDate() === 1; // Jan 1
  }
  return false;
}

function shouldWeighToday(log) {
  const settings = getWeighSettings();
  const days = getDaysSinceLastWeigh(log);
  if (days === null) return true;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (!isWeighDay(today, settings)) return false;
  // Check repeat interval
  if (settings.repeatUnit === 'day') return days >= settings.repeatEvery;
  if (settings.repeatUnit === 'week') {
    // An early weigh-in (after the previous weigh day) covers this one.
    return days >= weekWeighWindowDays(
      i => isWeighDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i), settings),
      settings.repeatEvery,
    );
  }
  if (settings.repeatUnit === 'month') {
    const thisMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    return !log.some(e => e.date.startsWith(thisMonth));
  }
  return days >= 7;
}

function getNextWeighDate(log) {
  const settings = getWeighSettings();
  if (log.length === 0) return 'Today';
  const last = new Date(log[log.length - 1].date + 'T00:00:00');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // Scan forward up to 365 days to find next weigh day
  for (let i = 1; i <= 365; i++) {
    const candidate = new Date(last);
    candidate.setDate(candidate.getDate() + i);
    if (candidate < today && i < 365) continue; // skip past dates unless far future
    if (isWeighDay(candidate, settings)) {
      if (settings.repeatUnit === 'day' && i < settings.repeatEvery) continue;
      if (settings.repeatUnit === 'week' && i < weekWeighWindowDays(
        k => isWeighDay(new Date(candidate.getFullYear(), candidate.getMonth(), candidate.getDate() - k), settings),
        settings.repeatEvery,
      )) continue;
      return candidate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }
  }
  return 'Today';
}

function requestNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

function sendWeighReminder() {
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification('Prep Day - Weigh In Reminder', {
      body: 'Time to log your weight!',
      icon: '/prep-day-logo.png',
    });
  }
}

const SEED_DATA = [{"date":"2022-09-25","weight":163.2},{"date":"2022-10-01","weight":166.2},{"date":"2022-10-15","weight":162.6},{"date":"2022-10-23","weight":165},{"date":"2022-11-20","weight":159.8},{"date":"2022-11-27","weight":163},{"date":"2022-12-06","weight":163.6},{"date":"2022-12-11","weight":159},{"date":"2022-12-18","weight":162.4},{"date":"2022-12-26","weight":163.4},{"date":"2023-01-01","weight":166.6},{"date":"2023-01-08","weight":168.2},{"date":"2023-01-24","weight":165},{"date":"2023-01-29","weight":166.2},{"date":"2023-02-05","weight":168.4},{"date":"2023-02-12","weight":166.2},{"date":"2023-02-20","weight":166.4},{"date":"2023-02-27","weight":165},{"date":"2023-03-05","weight":166},{"date":"2023-03-12","weight":167.4},{"date":"2023-03-19","weight":168.2},{"date":"2023-03-27","weight":166.8},{"date":"2023-04-04","weight":169.4},{"date":"2023-04-16","weight":169.6},{"date":"2023-04-23","weight":168},{"date":"2023-04-30","weight":168.8},{"date":"2023-05-07","weight":169.4},{"date":"2023-05-15","weight":174},{"date":"2023-05-22","weight":170.2},{"date":"2023-05-29","weight":173.2},{"date":"2023-06-04","weight":172.2},{"date":"2023-06-11","weight":173.6},{"date":"2023-06-19","weight":172.8},{"date":"2023-06-28","weight":171.8},{"date":"2023-07-04","weight":172.8},{"date":"2023-07-09","weight":177},{"date":"2023-07-16","weight":172.8},{"date":"2023-07-24","weight":171.2},{"date":"2023-07-31","weight":171.6},{"date":"2023-08-06","weight":170.6},{"date":"2023-08-14","weight":171.8},{"date":"2023-08-21","weight":173},{"date":"2023-08-27","weight":176},{"date":"2023-09-06","weight":173.6},{"date":"2023-09-11","weight":173},{"date":"2023-09-17","weight":175.4},{"date":"2023-09-24","weight":175},{"date":"2023-10-01","weight":174.6},{"date":"2023-10-08","weight":174.2},{"date":"2023-10-15","weight":174.6},{"date":"2023-10-22","weight":173.2},{"date":"2023-10-31","weight":171},{"date":"2023-11-05","weight":174.6},{"date":"2023-11-12","weight":175.2},{"date":"2023-11-19","weight":173.6},{"date":"2023-11-27","weight":171.6},{"date":"2023-12-03","weight":174.4},{"date":"2023-12-10","weight":174.8},{"date":"2023-12-17","weight":173.2},{"date":"2024-01-01","weight":175},{"date":"2024-01-07","weight":173.4},{"date":"2024-01-16","weight":173.2},{"date":"2024-01-21","weight":173.2},{"date":"2024-01-28","weight":176.8},{"date":"2024-02-13","weight":170.8},{"date":"2024-02-18","weight":171.8},{"date":"2024-02-28","weight":172.4},{"date":"2024-03-03","weight":172.4},{"date":"2024-03-31","weight":170.8},{"date":"2024-04-07","weight":171.6},{"date":"2024-04-16","weight":168},{"date":"2024-04-21","weight":168.6},{"date":"2024-04-29","weight":166.6},{"date":"2024-05-05","weight":171.6},{"date":"2024-05-15","weight":169.4},{"date":"2024-05-19","weight":170.1},{"date":"2024-06-01","weight":168.2},{"date":"2024-06-04","weight":168.6},{"date":"2024-06-17","weight":171.6},{"date":"2024-06-23","weight":172.6},{"date":"2024-07-03","weight":173.3},{"date":"2024-07-08","weight":172.8},{"date":"2024-07-15","weight":172.6},{"date":"2024-07-21","weight":173},{"date":"2024-07-29","weight":174},{"date":"2024-08-06","weight":171.8},{"date":"2024-08-11","weight":174.2},{"date":"2024-08-19","weight":176},{"date":"2024-08-24","weight":176.2},{"date":"2024-09-02","weight":174},{"date":"2024-09-10","weight":176.4},{"date":"2024-09-15","weight":177.6},{"date":"2024-09-23","weight":174.6},{"date":"2024-09-30","weight":175},{"date":"2024-10-06","weight":177},{"date":"2024-10-14","weight":174.2},{"date":"2024-10-20","weight":176.8},{"date":"2024-10-30","weight":176.6},{"date":"2024-11-04","weight":178.2},{"date":"2024-11-11","weight":174.8},{"date":"2024-11-17","weight":176.6},{"date":"2024-11-24","weight":175.2},{"date":"2024-12-03","weight":175.2},{"date":"2024-12-14","weight":177.4},{"date":"2024-12-15","weight":176.6},{"date":"2024-12-22","weight":177},{"date":"2025-01-03","weight":175},{"date":"2025-01-11","weight":176.6},{"date":"2025-01-20","weight":175.2},{"date":"2025-01-28","weight":174.6},{"date":"2025-02-02","weight":175.2},{"date":"2025-02-08","weight":174.4},{"date":"2025-02-14","weight":174.4},{"date":"2025-02-16","weight":176.2},{"date":"2025-03-02","weight":175.2},{"date":"2025-03-09","weight":176.6},{"date":"2025-03-20","weight":175},{"date":"2025-03-29","weight":173},{"date":"2025-04-05","weight":175.4},{"date":"2025-04-06","weight":178.4},{"date":"2025-04-19","weight":174.6},{"date":"2025-04-25","weight":176.6},{"date":"2025-05-01","weight":174.4},{"date":"2025-05-10","weight":175.2},{"date":"2025-05-12","weight":176.4},{"date":"2025-05-18","weight":176},{"date":"2025-05-23","weight":177.2},{"date":"2025-06-01","weight":177},{"date":"2025-06-07","weight":176.4},{"date":"2025-06-15","weight":174.8},{"date":"2025-06-22","weight":177.2},{"date":"2025-06-29","weight":175.2},{"date":"2025-07-07","weight":176.2},{"date":"2025-07-14","weight":175.4},{"date":"2025-07-22","weight":176.6},{"date":"2025-07-28","weight":175},{"date":"2025-08-04","weight":172.6},{"date":"2025-08-12","weight":173.2},{"date":"2025-08-18","weight":174.2},{"date":"2025-08-24","weight":176.2},{"date":"2025-09-01","weight":174.2},{"date":"2025-09-07","weight":172.6},{"date":"2025-09-17","weight":174},{"date":"2025-09-25","weight":172.4},{"date":"2025-09-29","weight":172.4},{"date":"2025-10-08","weight":172.5},{"date":"2025-10-15","weight":173.5},{"date":"2025-10-22","weight":173.5},{"date":"2025-10-28","weight":178},{"date":"2025-11-02","weight":177.2},{"date":"2025-11-09","weight":174},{"date":"2025-11-20","weight":175.2},{"date":"2025-11-23","weight":174},{"date":"2025-11-30","weight":173.4},{"date":"2025-12-09","weight":174.8},{"date":"2025-12-14","weight":179.6},{"date":"2025-12-23","weight":174.8},{"date":"2025-12-29","weight":177.2},{"date":"2026-01-05","weight":175.8},{"date":"2026-01-11","weight":176.4},{"date":"2026-01-16","weight":177.2},{"date":"2026-01-25","weight":176.4},{"date":"2026-02-04","weight":175.4},{"date":"2026-02-08","weight":178.6},{"date":"2026-02-15","weight":178.8},{"date":"2026-02-22","weight":181.4},{"date":"2026-03-04","weight":178.6}];

function WeightCalendar({ log }) {
  const [calMonth, setCalMonth] = useState(() => new Date().getMonth());
  const [calYear, setCalYear] = useState(() => new Date().getFullYear());
  const logDates = new Set(log.map(e => e.date));
  const settings = getWeighSettings();

  function isScheduledDay(year, month, day) {
    const d = new Date(year, month, day);
    return isWeighDay(d, settings);
  }

  const firstDay = new Date(calYear, calMonth, 1);
  const startDow = firstDay.getDay();
  const mondayStart = startDow === 0 ? 6 : startDow - 1;
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const todayDate = todayStr();
  const monthLabel = new Date(calYear, calMonth).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  return (
    <div className={styles.calSection}>
      <div className={styles.calHeader}>
        <button className={styles.calArrow} onClick={() => { if (calMonth === 0) { setCalMonth(11); setCalYear(y => y - 1); } else setCalMonth(m => m - 1); }}>&larr;</button>
        <span className={styles.calMonth}>{monthLabel}</span>
        <button className={styles.calArrow} onClick={() => { if (calMonth === 11) { setCalMonth(0); setCalYear(y => y + 1); } else setCalMonth(m => m + 1); }}>&rarr;</button>
      </div>
      <div className={styles.calGrid}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((h, i) => (
          <span key={i} className={styles.calDow}>{h}</span>
        ))}
        {Array(mondayStart).fill(null).map((_, i) => <span key={`e${i}`} className={styles.calEmpty} />)}
        {Array.from({ length: daysInMonth }, (_, i) => {
          const day = i + 1;
          const ds = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const hasEntry = logDates.has(ds);
          const isScheduled = isScheduledDay(calYear, calMonth, day);
          const isToday = ds === todayDate;
          const entry = hasEntry ? log.find(e => e.date === ds) : null;
          return (
            <span
              key={day}
              className={`${styles.calDay} ${isToday ? styles.calToday : ''} ${hasEntry ? styles.calLogged : ''} ${isScheduled && !hasEntry ? styles.calScheduled : ''}`}
              title={entry ? `${entry.weight} lbs` : isScheduled ? 'Scheduled weigh-in' : ''}
            >
              {day}
            </span>
          );
        })}
      </div>
      <div className={styles.calLegend}>
        <span className={styles.calLegendItem}><span className={styles.calLegendDotLogged} /> Logged</span>
        <span className={styles.calLegendItem}><span className={styles.calLegendDotScheduled} /> Scheduled</span>
      </div>
    </div>
  );
}

// Monday-anchored start of the ISO week containing `date`, as YYYY-MM-DD.
function startOfWeekStr(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - dow);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function checkWeighReminder() {
  const log = loadWeightLog();
  if (!shouldWeighToday(log)) return false;
  const today = todayStr();
  const settings = getWeighSettings();
  // For week / month cadences, count any log entry within the current
  // window — not just today. So if you weigh weekly and logged on
  // Monday, the banner stays hidden Tuesday–Sunday even on the
  // configured weigh day(s) of the next eligible week.
  if (settings.repeatUnit === 'week') {
    const start = startOfWeekStr();
    return !log.some(e => e.date >= start && e.date <= today);
  }
  if (settings.repeatUnit === 'month') {
    const month = today.slice(0, 7);
    return !log.some(e => e.date.startsWith(month));
  }
  // Daily (or anything else): logged exactly today fulfills it.
  return !log.some(e => e.date === today);
}

const ADMIN_UID_WT = import.meta.env.VITE_ADMIN_UID;

export function WeightTracker({ onClose, user, isOnboarding = false }) {
  const [onboardingDone, setOnboardingDone] = useState(false);
  const [log, setLog] = useState(() => {
    const existing = loadWeightLog();

    // For non-admin users: clear contaminated weight data, but only if the
    // user hasn't already set up weight tracking. Once a goal weight has
    // been saved, treat the log as the user's real data — even if some
    // entries happen to match the seed array (the seed IS the admin's real
    // history baked into the bundle, so legitimate users will overlap).
    // We also never delete a saved goalWeight here — that's user input,
    // not contamination, and deleting it forces the setup modal to pop
    // back up on every mount.
    if (!(ADMIN_UID_WT && user?.uid === ADMIN_UID_WT) && existing.length > 0) {
      let hasConfigured = false;
      try {
        const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
        hasConfigured = !!stats.goalWeight;
      } catch {}
      if (!hasConfigured) {
        const seedSet = new Set(SEED_DATA.map(s => `${s.date}|${s.weight}`));
        const hasSeedData = existing.some(e => seedSet.has(`${e.date}|${e.weight}`));
        if (hasSeedData) {
          saveWeightLogLocally([]);
          return [];
        }
        // Orphaned data with no configured goal — clear it.
        saveWeightLogLocally([]);
        return [];
      }
    }

    // Only merge seed data for admin user
    if (!!ADMIN_UID_WT && user?.uid === ADMIN_UID_WT) {
      const dateSet = new Set(existing.map(e => e.date));
      const merged = [...existing];
      for (const entry of SEED_DATA) {
        if (!dateSet.has(entry.date)) {
          merged.push(entry);
          dateSet.add(entry.date);
        }
      }
      merged.sort((a, b) => a.date.localeCompare(b.date));
      if (merged.length !== existing.length) {
        saveWeightLogLocally(merged);
      }
      return merged;
    }
    return existing;
  });

  // Keep up with weigh-ins that arrive while this page is open (the phone,
  // another tab), and push any an earlier visit couldn't save.
  useEffect(() => {
    const reload = () => setLog(shown => reloadShownWeights(shown, loadWeightLog()));
    window.addEventListener('firestore-sync', reload);
    window.addEventListener('weight-logged', reload);
    if (user?.uid) flushWeightLog(user.uid);
    return () => {
      window.removeEventListener('firestore-sync', reload);
      window.removeEventListener('weight-logged', reload);
    };
  }, [user?.uid]);

  // Get user's weight goal for color-coding
  const weightGoal = useMemo(() => {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      const goals = stats.weightGoals || [];
      if (goals.includes('gain')) return 'gain';
      if (goals.includes('lose')) return 'lose';
      if (goals.includes('maintain')) return 'maintain';
    } catch {}
    return 'lose'; // default assumption
  }, []);

  // Returns green if change aligns with goal, red if opposite, neutral if maintain/stable
  function changeColor(change) {
    if (Math.abs(change) < 0.2) return 'var(--color-text)';
    if (weightGoal === 'gain') return change > 0 ? 'var(--color-success, #16a34a)' : 'var(--color-danger, #dc2626)';
    if (weightGoal === 'lose') return change < 0 ? 'var(--color-success, #16a34a)' : 'var(--color-danger, #dc2626)';
    // maintain: any significant change is orange/neutral
    return Math.abs(change) > 1 ? 'var(--color-accent)' : 'var(--color-text)';
  }

  const [showSetup, setShowSetup] = useState(() => {
    // Show setup popup when: no weight entries AND no goal weight configured
    // The log initializer above already cleared contaminated data, so if log
    // is empty here, the user genuinely has no weight data.
    if (!!ADMIN_UID_WT && user?.uid === ADMIN_UID_WT) return false;
    if (log.length > 0) return false;
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      if (stats.goalWeight) return false;
    } catch {}
    return true;
  });
  const [setupGoalWeight, setSetupGoalWeight] = useState('');
  const [setupFreq, setSetupFreq] = useState('');
  const [setupWeekDays, setSetupWeekDays] = useState(['monday']);
  const [setupMonthDay, setSetupMonthDay] = useState(1);
  const [setupRepeatEvery, setSetupRepeatEvery] = useState(1);
  const [setupMonthOption, setSetupMonthOption] = useState('day'); // 'day' | 'weekday'
  const [setupMonthWeek, setSetupMonthWeek] = useState('1st');
  const [setupMonthWeekday, setSetupMonthWeekday] = useState('monday');
  const [setupEmailReminder, setSetupEmailReminder] = useState(false);
  const [setupReminderTime, setSetupReminderTime] = useState('08:00');

  function handleSetupComplete() {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      if (setupGoalWeight) stats.goalWeight = parseFloat(setupGoalWeight);
      if (setupFreq) {
        const goals = (stats.mealTrackingGoals || []).filter(g => !g.startsWith('weigh'));
        goals.push(setupFreq);
        stats.mealTrackingGoals = goals;
        stats.weighRepeatUnit = setupFreq === 'weighDaily' ? 'day' : setupFreq === 'weighWeekly' ? 'week' : setupFreq === 'weighMonthly' ? 'month' : 'year';
        stats.weighRepeatEvery = setupRepeatEvery;
        if (setupFreq === 'weighWeekly') stats.weighWeekDays = setupWeekDays;
        if (setupFreq === 'weighMonthly') { stats.weighMonthOption = setupMonthOption; stats.weighMonthDay = setupMonthDay; stats.weighMonthWeek = setupMonthWeek; stats.weighMonthWeekday = setupMonthWeekday; }
      }
      localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
      if (user) saveField(user.uid, 'bodyStats', stats);
      window.dispatchEvent(new Event('goals-updated'));
    } catch {}
    // Save email reminder preference
    if (setupEmailReminder) {
      try {
        const reminderSettings = JSON.parse(localStorage.getItem('sunday-reminder-settings') || '{}');
        reminderSettings.weightReminder = true;
        reminderSettings.weightTime = setupReminderTime || '08:00';
        localStorage.setItem('sunday-reminder-settings', JSON.stringify(reminderSettings));
        if (user) saveField(user.uid, 'reminderSettings', reminderSettings);
      } catch {}
    }
    // Update the goalWeight state so it shows immediately on the page
    if (setupGoalWeight) setGoalWeight(setupGoalWeight);
    // Update weigh settings state
    if (setupFreq) setWeighSettings(getWeighSettings());
    localStorage.setItem('sunday-weight-setup-done', 'true');
    setShowSetup(false);
  }

  const uploadRef = useRef(null);
  const [uploadResult, setUploadResult] = useState(null);
  const [showPaste, setShowPaste] = useState(false);

  const importEntries = useCallback((entries) => {
    if (!entries || entries.length === 0) return;
    setLog(prev => {
      const dateSet = new Set(prev.map(e => e.date));
      const newEntries = entries.filter(e => !dateSet.has(e.date));
      const merged = [...prev, ...newEntries].sort((a, b) => a.date.localeCompare(b.date));
      saveWeightLog(prev, merged, user);
      return merged;
    });
    setUploadResult(`Imported ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}.`);
    setTimeout(() => setUploadResult(null), 3000);
  }, [user]);

  const handleUploadCSV = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const entries = parseWeightCSV(ev.target.result);
      if (entries.length === 0) {
        setUploadResult('No valid entries found. Use format: Date, Weight (e.g. 2026-03-15, 175.2)');
        return;
      }
      setLog(prev => {
        const dateSet = new Set(prev.map(e => e.date));
        const newEntries = entries.filter(e => !dateSet.has(e.date));
        const merged = [...prev, ...newEntries].sort((a, b) => a.date.localeCompare(b.date));
        saveWeightLog(prev, merged, user);
        return merged;
      });
      setUploadResult(`Imported ${entries.length} entries.`);
      setTimeout(() => setUploadResult(null), 3000);
    };
    reader.readAsText(file);
    e.target.value = '';
  }, [user]);

  const [weight, setWeight] = useState('');
  const [rangeMode, setRangeMode] = useState('weeks'); // 'weeks' | 'years' | 'custom'
  const [rangeCount, setRangeCount] = useState(8);
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');

  const [notificationsEnabled, setNotificationsEnabled] = useState(() => {
    try { return localStorage.getItem('sunday-weight-notif') === 'true'; } catch { return false; }
  });

  const [weighSettings, setWeighSettings] = useState(() => getWeighSettings());
  const [showReminderPopup, setShowReminderPopup] = useState(false);
  const [showSaved, setShowSaved] = useState(false);
  const savedTimerRef = useRef(null);
  const weighFreq = getWeighFrequency(); // legacy for display

  function updateWeighSettings(patch) {
    setWeighSettings(prev => {
      const next = { ...prev, ...patch };
      try {
        const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
        stats.weighRepeatEvery = next.repeatEvery;
        stats.weighRepeatUnit = next.repeatUnit;
        stats.weighWeekDays = next.weekDays;
        stats.weighMonthOption = next.monthOption;
        stats.weighMonthDay = next.monthDay;
        stats.weighMonthWeek = next.monthWeek;
        stats.weighMonthWeekday = next.monthWeekday;
        // Legacy goals compat
        const goals = (stats.mealTrackingGoals || []).filter(g => !g.startsWith('weigh'));
        if (next.repeatUnit === 'day') goals.push('weighDaily');
        else if (next.repeatUnit === 'week' && next.repeatEvery === 2) goals.push('weighBiweekly');
        else if (next.repeatUnit === 'week') goals.push('weighWeekly');
        else if (next.repeatUnit === 'month') goals.push('weighMonthly');
        stats.mealTrackingGoals = goals;
        localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
        if (user) saveField(user.uid, 'bodyStats', stats);
      } catch {}
      // Show saved toast
      setShowSaved(true);
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => setShowSaved(false), 2000);
      return next;
    });
  }

  const range = rangeMode === 'weeks' ? rangeCount * 7 : rangeMode === 'months' ? rangeCount * 30 : rangeMode === 'years' ? rangeCount * 365 : 0;
  const showCustom = rangeMode === 'custom';
  const today = todayStr();
  const frequency = `every ${weighSettings.repeatEvery} ${weighSettings.repeatUnit}${weighSettings.repeatEvery > 1 ? 's' : ''}`;
  const nextWeighDate = getNextWeighDate(log);

  // Send browser notification if weigh-in is due
  useEffect(() => {
    if (notificationsEnabled && needsWeighing && !todayEntry) {
      sendWeighReminder();
    }
  }, []);
  const needsWeighing = shouldWeighToday(log);

  // Check if today already has an entry
  const todayEntry = log.find(e => e.date === today);

  function handleAdd() {
    const w = parseFloat(weight);
    if (!w || w <= 0) return;
    setLog(prev => {
      // Replace today's entry if it exists, otherwise add
      const filtered = prev.filter(e => e.date !== today);
      const next = [...filtered, { date: today, weight: w }].sort((a, b) => a.date.localeCompare(b.date));
      saveWeightLog(prev, next, user);
      return next;
    });
    setWeight('');
  }

  function handleDelete(date) {
    setLog(prev => {
      const next = prev.filter(e => e.date !== date);
      saveWeightLog(prev, next, user);
      return next;
    });
  }

  const chartData = useMemo(() => {
    let filtered;
    if (showCustom && customStart && customEnd) {
      filtered = log.filter(e => e.date >= customStart && e.date <= customEnd);
    } else {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - range);
      const cutoffStr = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;
      filtered = log.filter(e => e.date >= cutoffStr);
    }
    // Label granularity follows how wide the data ACTUALLY is, not the nominal
    // range: "All" is a 100-year range that may hold three months of weigh-ins,
    // and a 4-week range of daily weigh-ins is still only four weeks wide.
    // (It also has to work for the custom range, where `range` isn't used.)
    const spanDays = filtered.length < 2 ? 0 : Math.round(
      (new Date(filtered[filtered.length - 1].date + 'T00:00:00')
        - new Date(filtered[0].date + 'T00:00:00')) / 86400000,
    );
    const useMonthYear = spanDays > 70;
    const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    // Dynamic gap threshold based on schedule
    const ws = getWeighSettings();
    const baseInterval = ws.repeatUnit === 'day' ? ws.repeatEvery
      : ws.repeatUnit === 'week' ? ws.repeatEvery * 7
      : ws.repeatUnit === 'month' ? ws.repeatEvery * 30
      : ws.repeatEvery * 365;
    const GAP_THRESHOLD = baseInterval + Math.round(baseInterval * 0.3); // interval + 30% buffer (weekly = 9 days)
    // Collect all week numbers that have actual data
    const actualWeeks = new Set();
    if (ws.repeatUnit === 'week') {
      for (const e of filtered) {
        const dt = new Date(e.date + 'T00:00:00');
        const startOfYear = new Date(dt.getFullYear(), 0, 1);
        const wkDiff = (dt - startOfYear + ((startOfYear.getDay() + 6) % 7) * 86400000);
        actualWeeks.add(Math.ceil(wkDiff / 604800000));
      }
    }

    const usedWeekLabels = {};
    function getLabel(dateStr) {
      const [y, m, d] = dateStr.split('-');
      // Month + year wins over "Wk N" on any wide chart. Week numbers restart
      // every January, so on an all-time chart "Wk 32" locates nothing, and the
      // SECOND Wk 32 fell through to a bare "8/3" — which is how the axis came
      // to read as random dates mixed with week numbers, with no year anywhere.
      if (useMonthYear || ws.repeatUnit === 'month' || ws.repeatUnit === 'year') {
        return `${MONTH_NAMES[parseInt(m) - 1]} '${y.slice(2)}`;
      }
      if (ws.repeatUnit === 'week') {
        const dt = new Date(dateStr + 'T00:00:00');
        const startOfYear = new Date(dt.getFullYear(), 0, 1);
        const wkDiff = (dt - startOfYear + ((startOfYear.getDay() + 6) % 7) * 86400000);
        const wk = Math.ceil(wkDiff / 604800000);
        const key = `Wk ${wk}`;
        if (usedWeekLabels[key]) {
          return `${parseInt(m)}/${parseInt(d)}`;
        }
        usedWeekLabels[key] = true;
        return key;
      }
      return `${parseInt(m)}/${parseInt(d)}`;
    }

    // Build points array, inserting estimated gap points for missing weeks/months
    const points = [];
    for (let i = 0; i < filtered.length; i++) {
      const e = filtered[i];

      if (i > 0) {
        const prevDate = new Date(filtered[i - 1].date + 'T00:00:00');
        const currDate = new Date(e.date + 'T00:00:00');
        const daysBetween = Math.round((currDate - prevDate) / (1000 * 60 * 60 * 24));

        if (daysBetween > GAP_THRESHOLD) {
          const prevWeight = filtered[i - 1].weight;
          const currWeight = e.weight;

          // Insert estimated points for each missing interval
          const intervalDays = ws.repeatUnit === 'month' ? 30 : ws.repeatUnit === 'week' ? ws.repeatEvery * 7 : GAP_THRESHOLD;
          const steps = Math.max(1, Math.ceil(daysBetween / intervalDays) - 1);
          for (let s = 1; s <= steps; s++) {
            const frac = s / (steps + 1);
            const estDate = new Date(prevDate.getTime() + frac * (currDate - prevDate));
            const estDateStr = `${estDate.getFullYear()}-${String(estDate.getMonth() + 1).padStart(2, '0')}-${String(estDate.getDate()).padStart(2, '0')}`;
            const estWeight = Math.round((prevWeight + (currWeight - prevWeight) * frac) * 10) / 10;
            // Skip if this estimated point falls in a week that has actual data
            if (ws.repeatUnit === 'week') {
              const estDt = new Date(estDateStr + 'T00:00:00');
              const soy = new Date(estDt.getFullYear(), 0, 1);
              const estWk = Math.ceil((estDt - soy + ((soy.getDay() + 6) % 7) * 86400000) / 604800000);
              if (actualWeeks.has(estWk)) continue;
            }
            points.push({
              date: getLabel(estDateStr),
              weight: estWeight,
              rawDate: estDateStr,
              solidWeight: null, // no solid line through estimates
              gapWeight: estWeight,
              estimated: true,
            });
          }

          // Mark the boundaries
          if (points.length > 0 && !points[points.length - 1].estimated) {
            points[points.length - 1].gapWeight = points[points.length - 1].weight;
          }
          points.push({
            date: getLabel(e.date),
            weight: e.weight,
            rawDate: e.date,
            solidWeight: e.weight,
            gapWeight: e.weight,
            estimated: false,
          });
          continue;
        }
      }

      points.push({
        date: getLabel(e.date),
        weight: e.weight,
        rawDate: e.date,
        solidWeight: e.weight,
        gapWeight: null,
        estimated: false,
      });
    }
    return points;
  }, [log, range]);

  const stats = useMemo(() => {
    if (log.length < 2) return null;
    const current = log[log.length - 1].weight;
    // This Week: change over the past 7 days
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    const weekStr = `${weekAgo.getFullYear()}-${String(weekAgo.getMonth() + 1).padStart(2, '0')}-${String(weekAgo.getDate()).padStart(2, '0')}`;
    const weekEntries = log.filter(e => e.date >= weekStr);
    const weekChange = weekEntries.length >= 2 ? weekEntries[weekEntries.length - 1].weight - weekEntries[0].weight : null;
    // This Month: change over the past 30 days
    const monthAgo = new Date();
    monthAgo.setDate(monthAgo.getDate() - 30);
    const monthStr = `${monthAgo.getFullYear()}-${String(monthAgo.getMonth() + 1).padStart(2, '0')}-${String(monthAgo.getDate()).padStart(2, '0')}`;
    const monthEntries = log.filter(e => e.date >= monthStr);
    const change = monthEntries.length >= 2 ? monthEntries[monthEntries.length - 1].weight - monthEntries[0].weight : null;
    return { current, change, weekChange };
  }, [log]);

  // Statistical analysis over selected range
  const analysis = useMemo(() => {
    if (chartData.length < 3) return null;
    const weights = chartData.map(d => d.weight);
    const n = weights.length;

    // Mean
    const mean = weights.reduce((a, b) => a + b, 0) / n;

    // Standard deviation
    const variance = weights.reduce((sum, w) => sum + (w - mean) ** 2, 0) / n;
    const stdDev = Math.sqrt(variance);

    // Linear regression (trend line)
    const xMean = (n - 1) / 2;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (i - xMean) * (weights[i] - mean);
      den += (i - xMean) ** 2;
    }
    const slope = den !== 0 ? num / den : 0; // lbs per data point
    const totalDays = range || 30;
    const weeksInRange = totalDays / 7;
    const weeklyRate = n > 1 ? (slope * (n - 1)) / weeksInRange : 0;

    // R-squared (how well trend fits)
    const predicted = weights.map((_, i) => mean + slope * (i - xMean));
    const ssRes = weights.reduce((sum, w, i) => sum + (w - predicted[i]) ** 2, 0);
    const ssTot = weights.reduce((sum, w) => sum + (w - mean) ** 2, 0);
    const rSquared = ssTot > 0 ? 1 - ssRes / ssTot : 0;

    // Find significant changes (>2 std devs from rolling 4-week avg)
    const alerts = [];
    if (n >= 5) {
      for (let i = 4; i < n; i++) {
        const window = weights.slice(i - 4, i);
        const windowMean = window.reduce((a, b) => a + b, 0) / window.length;
        const windowStd = Math.sqrt(window.reduce((sum, w) => sum + (w - windowMean) ** 2, 0) / window.length);
        if (windowStd > 0) {
          const zScore = (weights[i] - windowMean) / windowStd;
          if (Math.abs(zScore) >= 2) {
            alerts.push({
              date: chartData[i].date,
              rawDate: chartData[i].rawDate,
              weight: weights[i],
              direction: zScore > 0 ? 'up' : 'down',
              zScore: Math.abs(zScore),
            });
          }
        }
      }
    }

    // Trend direction
    const trendChange = slope * (n - 1);
    let trendLabel;
    if (Math.abs(trendChange) < 0.5) trendLabel = 'Stable';
    else if (trendChange < -2) trendLabel = 'Losing';
    else if (trendChange < 0) trendLabel = 'Trending down';
    else if (trendChange > 2) trendLabel = 'Gaining';
    else trendLabel = 'Trending up';

    return {
      mean: Math.round(mean * 10) / 10,
      stdDev: Math.round(stdDev * 10) / 10,
      weeklyRate: Math.round(weeklyRate * 100) / 100,
      rSquared: Math.round(rSquared * 100),
      trendChange: Math.round(trendChange * 10) / 10,
      trendLabel,
      alerts,
      min: Math.round(Math.min(...weights) * 10) / 10,
      max: Math.round(Math.max(...weights) * 10) / 10,
    };
  }, [chartData, range]);

  const [goalWeight, setGoalWeight] = useState(() => {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      return stats.goalWeight || '';
    } catch { return ''; }
  });

  function saveGoalWeight(val) {
    setGoalWeight(val);
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      stats.goalWeight = parseFloat(val) || null;
      localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
      if (user) saveField(user.uid, 'bodyStats', stats);
    } catch {}
  }

  // ── Target date + projection to goal weight ──────────────────────────────
  const [targetDate, setTargetDate] = useState(() => {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      return stats.targetDate || '';
    } catch { return ''; }
  });
  const [showTarget, setShowTarget] = useState(false);

  function saveTargetDate(val) {
    setTargetDate(val);
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      if (val) stats.targetDate = val; else delete stats.targetDate;
      localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
      if (user) saveField(user.uid, 'bodyStats', stats);
    } catch {}
  }

  // Optional start date for the goal. When set, the glidepath is anchored at
  // (startDate, weigh-in nearest it) instead of the latest weigh-in, so the
  // plan line is fixed and your weigh-ins show whether you're ahead or behind.
  const [startDate, setStartDate] = useState(() => {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      return stats.startDate || '';
    } catch { return ''; }
  });

  function saveStartDate(val) {
    setStartDate(val);
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      if (val) stats.startDate = val; else delete stats.startDate;
      localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
      if (user) saveField(user.uid, 'bodyStats', stats);
    } catch {}
  }

  // The weigh-in closest to the start date — the plan's fixed anchor weight.
  const startWeight = useMemo(() => {
    if (!startDate || !log.length) return null;
    const target = new Date(startDate + 'T00:00:00').getTime();
    let best = null, bestDiff = Infinity;
    for (const e of log) {
      const diff = Math.abs(new Date(e.date + 'T00:00:00').getTime() - target);
      if (diff < bestDiff) { bestDiff = diff; best = e; }
    }
    return best ? best.weight : null;
  }, [startDate, log]);

  // Maintenance calories (base TDEE, no goal offset) via Mifflin-St Jeor —
  // mirrors NutritionGoalsPage's computeTargets so the deficit math agrees with
  // the rest of the app. Uses the most recent weigh-in as current weight.
  // Returns null when body stats are too incomplete to compute.
  const maintenanceCalories = useMemo(() => {
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      const gender = stats.gender || stats.sex;
      const heightFt = Number(stats.heightFt);
      const heightIn = Number(stats.heightIn) || 0;
      const age = Number(stats.age);
      const latestW = log.length ? log[log.length - 1].weight : Number(stats.weight);
      if (!gender || !heightFt || !age || !latestW) return null;
      const kg = latestW / 2.205;
      const cm = (heightFt * 12 + heightIn) * 2.54;
      const bmr = gender === 'male'
        ? (10 * kg) + (6.25 * cm) - (5 * age) + 5
        : (10 * kg) + (6.25 * cm) - (5 * age) - 161;
      const mult = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725 }[stats.activityLevel] || 1.2;
      return Math.round(bmr * mult);
    } catch { return null; }
  }, [log]);

  // Straight-line "required pace" projection from the latest visible weigh-in
  // to (goalWeight @ targetDate). Generates waypoints so the line sits at a
  // realistic horizontal distance on the categorical axis, plus the headline
  // lbs/week and kcal/day numbers. Null when there's no future-dated target.
  const projection = useMemo(() => {
    const targetW = parseFloat(goalWeight);
    if (!targetW || !targetDate || chartData.length < 1) return null;
    const latest = chartData[chartData.length - 1];

    // Anchor at the start date + the weigh-in nearest it when a start date is
    // set; otherwise anchor at the latest weigh-in (the original behavior).
    const haveStart = !!startDate && startWeight != null;
    const anchorW = haveStart ? startWeight : latest.weight;
    const anchorDate = new Date((haveStart ? startDate : latest.rawDate) + 'T00:00:00');
    const targetD = new Date(targetDate + 'T00:00:00');
    const startMs = anchorDate.getTime();
    const targetMs = targetD.getTime();
    const daysToTarget = Math.round((targetMs - startMs) / 86400000);
    if (!isFinite(daysToTarget) || daysToTarget <= 0) return null;

    const weeksToTarget = daysToTarget / 7;
    const totalChange = targetW - anchorW;
    const lbsPerWeek = totalChange / weeksToTarget;
    const caloriesPerDay = Math.round((lbsPerWeek * 3500) / 7);

    const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const useMonthYear = daysToTarget > 70;
    const label = (d) => useMonthYear
      ? `${MONTH_NAMES[d.getMonth()]} '${String(d.getFullYear()).slice(2)}`
      : `${d.getMonth() + 1}/${d.getDate()}`;

    // Plan weight at a given time — linear from (start) to (target); null
    // outside the span. Each historical weigh-in row gets its plan value in
    // displayChartData, so the dashed line tracks the plan across the chart.
    const planAt = (ms) => {
      if (ms < startMs || ms > targetMs) return null;
      const frac = (ms - startMs) / (targetMs - startMs);
      return Math.round((anchorW + totalChange * frac) * 10) / 10;
    };

    // Forward waypoints from the latest weigh-in to the target so the line
    // extends to (and dots) the goal. Historical rows are handled separately.
    const fromMs = new Date(latest.rawDate + 'T00:00:00').getTime();
    const fwdDays = Math.round((targetMs - fromMs) / 86400000);
    const stepDays = daysToTarget > 140 ? 30 : 7;
    const points = [];
    for (let dd = stepDays; dd < fwdDays; dd += stepDays) {
      const d = new Date(fromMs + dd * 86400000);
      points.push({ date: label(d), rawDate: ymd(d), projectedWeight: planAt(d.getTime()), projected: true });
    }
    points.push({ date: label(targetD), rawDate: targetDate, projectedWeight: targetW, projected: true, isTarget: true });

    // How you're doing today vs the plan (only meaningful with a start date).
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const expectedToday = planAt(Math.min(Math.max(today.getTime(), startMs), targetMs));
    const losing = totalChange < 0;
    const vsPlan = (haveStart && expectedToday != null)
      ? Math.round((latest.weight - expectedToday) * 10) / 10
      : null;

    return {
      points, planAt, lbsPerWeek, caloriesPerDay, weeksToTarget, daysToTarget,
      targetW, anchorW, haveStart, startDate: haveStart ? startDate : null,
      expectedToday, vsPlan, losing,
    };
  }, [goalWeight, targetDate, startDate, startWeight, chartData]);

  // When the target overlay is on, extend the chart with the projection points
  // and bridge the last real point into the projection line.
  const displayChartData = useMemo(() => {
    if (!(showTarget && projection)) return chartData;
    // Each real row carries the plan's expected weight on its date, so the
    // dashed plan line runs across the whole range (start → target) and the
    // solid actual line shows how far above/below plan you are. Without a
    // start date, only the latest row gets a value, reproducing the original
    // "project forward from the latest weigh-in" behavior.
    const base = chartData.map((d) => {
      const planned = projection.planAt(new Date(d.rawDate + 'T00:00:00').getTime());
      return planned != null ? { ...d, projectedWeight: planned } : { ...d };
    });
    return [...base, ...projection.points];
  }, [chartData, showTarget, projection]);

  // Y ticks/domain spanning both real and projected weights so the axis
  // "zooms out" to include the target.
  const yAxis = useMemo(() => {
    const vals = [];
    for (const d of displayChartData) {
      if (typeof d.weight === 'number') vals.push(d.weight);
      if (typeof d.projectedWeight === 'number') vals.push(d.projectedWeight);
    }
    if (!vals.length) return { ticks: undefined, domain: ['auto', 'auto'] };
    const min = Math.floor((Math.min(...vals) - 2) / 5) * 5;
    const max = Math.ceil((Math.max(...vals) + 2) / 5) * 5;
    const ticks = [];
    for (let i = min; i <= max; i += 5) ticks.push(i);
    return { ticks, domain: [min, max] };
  }, [displayChartData]);

  // Skip the onboarding weight entry spotlight — weight is already captured in Your Info
  const showOnboardingSpotlight = false;
  const [onboardingWeight, setOnboardingWeight] = useState('');

  function handleOnboardingLog() {
    const w = parseFloat(onboardingWeight);
    if (!w) return;
    const today = todayKey(); // local, not UTC — an evening weigh-in is today's
    const newLog = [...log.filter(e => e.date !== today), { date: today, weight: w }].sort((a, b) => a.date.localeCompare(b.date));
    setLog(newLog);
    saveWeightLog(log, newLog, user);
    // Also save current weight to body stats
    try {
      const stats = JSON.parse(localStorage.getItem('sunday-body-stats') || '{}');
      stats.currentWeight = w;
      localStorage.setItem('sunday-body-stats', JSON.stringify(stats));
      if (user) saveField(user.uid, 'bodyStats', stats);
    } catch {}
    setOnboardingDone(true);
    setTimeout(() => onClose(), 100); // small delay to ensure save completes
  }

  return (
    <>
    <div className={styles.container} style={showOnboardingSpotlight ? { filter: 'blur(3px)', pointerEvents: 'none' } : undefined}>
      {showSetup && (
        <div className={styles.setupOverlay}>
          <div className={styles.setupModal}>
            <h2 className={styles.setupTitle}>Set Up Weight Tracking</h2>
            <p className={styles.setupDesc}>Let's get your weight tracking started.</p>

            <div className={styles.setupField}>
              <label className={styles.setupLabel}>Target Weight (lbs)</label>
              <input
                className={styles.setupInput}
                type="number"
                value={setupGoalWeight}
                onChange={e => setSetupGoalWeight(e.target.value)}
                placeholder="e.g. 165"
                min="50"
                max="500"
                step="0.1"
              />
            </div>

            <div className={styles.setupField}>
              <label className={styles.setupLabel}>How often do you want to weigh yourself?</label>
              <div className={styles.setupFreqBtns}>
                {[
                  { key: 'weighDaily', label: 'Daily' },
                  { key: 'weighWeekly', label: 'Weekly' },
                  { key: 'weighMonthly', label: 'Monthly' },
                  { key: 'weighYearly', label: 'Yearly' },
                ].map(g => (
                  <button
                    key={g.key}
                    className={setupFreq === g.key ? styles.setupFreqBtnActive : styles.setupFreqBtn}
                    onClick={() => setSetupFreq(g.key)}
                  >{g.label}</button>
                ))}
              </div>

              {/* Repeat every N */}
              {setupFreq && (
                <div style={{ marginTop: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <label style={{ fontSize: '0.82rem', fontWeight: 500, color: 'var(--color-text)' }}>Repeat every</label>
                  <input
                    type="number"
                    value={setupRepeatEvery}
                    onChange={e => setSetupRepeatEvery(Math.max(1, Number(e.target.value) || 1))}
                    min="1"
                    max="365"
                    style={{ width: '50px', padding: '0.35rem', border: '1px solid var(--color-border)', borderRadius: '6px', fontSize: '0.85rem', textAlign: 'center', fontFamily: 'inherit' }}
                  />
                  <span style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)' }}>
                    {setupFreq === 'weighDaily' ? (setupRepeatEvery > 1 ? 'days' : 'day') :
                     setupFreq === 'weighWeekly' ? (setupRepeatEvery > 1 ? 'weeks' : 'week') :
                     setupFreq === 'weighMonthly' ? (setupRepeatEvery > 1 ? 'months' : 'month') :
                     (setupRepeatEvery > 1 ? 'years' : 'year')}
                  </span>
                </div>
              )}

              {/* Weekly: day picker */}
              {setupFreq === 'weighWeekly' && (
                <div style={{ marginTop: '0.75rem' }}>
                  <label className={styles.setupLabel} style={{ marginBottom: '0.35rem' }}>Repeat on</label>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    {['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(day => (
                      <button
                        key={day}
                        onClick={() => setSetupWeekDays([day])}
                        style={{ width: '38px', height: '38px', borderRadius: '50%', border: '1px solid ' + (setupWeekDays.includes(day) ? 'var(--color-accent)' : 'var(--color-border)'), background: setupWeekDays.includes(day) ? 'var(--color-accent)' : 'var(--color-surface)', color: setupWeekDays.includes(day) ? '#fff' : 'var(--color-text)', fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      >{day.charAt(0).toUpperCase()}</button>
                    ))}
                  </div>
                </div>
              )}

              {/* Monthly: day of month or weekday */}
              {setupFreq === 'weighMonthly' && (
                <div style={{ marginTop: '0.75rem' }}>
                  <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                    <button
                      onClick={() => setSetupMonthOption('day')}
                      style={{ flex: 1, padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid ' + (setupMonthOption === 'day' ? 'var(--color-accent)' : 'var(--color-border)'), background: setupMonthOption === 'day' ? 'var(--color-accent)' : 'var(--color-surface)', color: setupMonthOption === 'day' ? '#fff' : 'var(--color-text)', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                    >On day {setupMonthDay}</button>
                    <button
                      onClick={() => setSetupMonthOption('weekday')}
                      style={{ flex: 1, padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid ' + (setupMonthOption === 'weekday' ? 'var(--color-accent)' : 'var(--color-border)'), background: setupMonthOption === 'weekday' ? 'var(--color-accent)' : 'var(--color-surface)', color: setupMonthOption === 'weekday' ? '#fff' : 'var(--color-text)', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                    >On the {setupMonthWeek} {setupMonthWeekday.charAt(0).toUpperCase() + setupMonthWeekday.slice(1)}</button>
                  </div>
                  {setupMonthOption === 'weekday' && (
                    <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                      <select value={setupMonthWeek} onChange={e => setSetupMonthWeek(e.target.value)} style={{ flex: 1, padding: '0.4rem', border: '1px solid var(--color-border)', borderRadius: '6px', fontSize: '0.85rem', fontFamily: 'inherit', color: 'var(--color-text)' }}>
                        {['1st', '2nd', '3rd', '4th', 'last'].map(w => <option key={w} value={w}>{w}</option>)}
                      </select>
                      <select value={setupMonthWeekday} onChange={e => setSetupMonthWeekday(e.target.value)} style={{ flex: 1, padding: '0.4rem', border: '1px solid var(--color-border)', borderRadius: '6px', fontSize: '0.85rem', fontFamily: 'inherit', color: 'var(--color-text)' }}>
                        {['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(d => <option key={d} value={d}>{d.charAt(0).toUpperCase() + d.slice(1)}</option>)}
                      </select>
                    </div>
                  )}
                  {setupMonthOption === 'day' && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '0.2rem' }}>
                      {Array.from({ length: 31 }, (_, i) => i + 1).map(day => (
                        <button
                          key={day}
                          onClick={() => setSetupMonthDay(day)}
                          style={{ padding: '0.3rem', borderRadius: '50%', width: '34px', height: '34px', border: setupMonthDay === day ? '2px solid var(--color-accent)' : '1px solid var(--color-border-light)', background: setupMonthDay === day ? 'var(--color-accent)' : 'var(--color-surface)', color: setupMonthDay === day ? '#fff' : 'var(--color-text)', fontSize: '0.72rem', fontWeight: setupMonthDay === day ? 700 : 400, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                        >{day}</button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className={styles.setupField}>
              <label className={styles.setupEmailLabel}>
                <input
                  type="checkbox"
                  checked={setupEmailReminder}
                  onChange={e => setSetupEmailReminder(e.target.checked)}
                />
                Email me reminders when it's time to weigh in
              </label>
              {setupEmailReminder && (
                <div className={styles.setupTimeRow}>
                  <label className={styles.setupTimeLabel}>Reminder time</label>
                  <input
                    className={styles.setupTimeInput}
                    type="time"
                    value={setupReminderTime}
                    onChange={e => setSetupReminderTime(e.target.value)}
                  />
                  {user?.email && (
                    <span className={styles.setupEmailHint}>Sent to {user.email}</span>
                  )}
                </div>
              )}
            </div>

            <div className={styles.setupActions}>
              {isOnboarding && onClose && (
                <button className={styles.setupSkipBtn} onClick={onClose} style={{ marginRight: 'auto' }}>
                  ← Back
                </button>
              )}
              <button className={styles.setupStartBtn} onClick={handleSetupComplete}>
                Start Tracking
              </button>
              <button className={styles.setupSkipBtn} onClick={() => { localStorage.setItem('sunday-weight-setup-done', 'true'); setShowSetup(false); if (isOnboarding) onClose(); }}>
                Skip for now
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={styles.header}>
        <h2 className={styles.title}>Weight Tracker</h2>
      </div>

      <div className={styles.targetSection}>
        <div className={styles.targetLeft}>
          <span className={styles.targetLabel}>Target Weight</span>
          <input
            className={styles.targetInputInline}
            type="text"
            inputMode="decimal"
            value={goalWeight}
            onChange={e => {
              const val = e.target.value.replace(/[^0-9.]/g, '');
              saveGoalWeight(val);
            }}
            placeholder="—"
          />
          <span className={styles.targetUnit}>lbs</span>
        </div>
        <div className={styles.targetLeft}>
          <span className={styles.targetLabel}>from</span>
          <input
            className={styles.targetDateInput}
            type="date"
            value={startDate}
            onChange={e => saveStartDate(e.target.value)}
            title="Goal start date — anchors the plan line so you can see progress vs. plan"
          />
        </div>
        <div className={styles.targetLeft}>
          <span className={styles.targetLabel}>by</span>
          <input
            className={styles.targetDateInput}
            type="date"
            value={targetDate}
            onChange={e => saveTargetDate(e.target.value)}
          />
        </div>
        {stats && stats.weekChange !== null && (
          <div className={styles.statCard}>
            <span className={styles.statValue} style={{ color: changeColor(stats.weekChange) }}>
              {stats.weekChange > 0 ? '+' : ''}{stats.weekChange.toFixed(1)} lbs
            </span>
            <span className={styles.statLabel}>Past 7 days</span>
          </div>
        )}
        {stats && stats.change !== null && (
          <div className={styles.statCard}>
            <span className={styles.statValue} style={{ color: changeColor(stats.change) }}>
              {stats.change > 0 ? '+' : ''}{stats.change.toFixed(1)} lbs
            </span>
            <span className={styles.statLabel}>Past 30 days</span>
          </div>
        )}
        {analysis && (
          <div className={styles.statCard}>
            <span className={styles.statValue} style={{ color: changeColor(analysis.trendChange) }}>
              {analysis.trendChange > 0 ? '+' : ''}{analysis.trendChange} lbs
            </span>
            <span className={styles.statLabel}>
              {rangeMode === 'custom' ? 'Selected range' : `Past ${rangeCount} ${rangeMode === 'weeks' ? (rangeCount === 1 ? 'week' : 'weeks') : rangeMode === 'months' ? (rangeCount === 1 ? 'month' : 'months') : (rangeCount === 1 ? 'year' : 'years')}`}
            </span>
          </div>
        )}
        {analysis && Math.abs(analysis.weeklyRate) >= 0.01 && (
          <div className={styles.statCard}>
            <span className={styles.statValue} style={{ color: changeColor(analysis.weeklyRate) }}>
              {analysis.weeklyRate > 0 ? '+' : ''}{analysis.weeklyRate} lbs/wk
            </span>
            <span className={styles.statLabel}>Avg weekly rate</span>
          </div>
        )}
      </div>

      {needsWeighing && !todayEntry && (
        <div className={styles.reminder}>
          Time to weigh in! ({frequency} tracking)
        </div>
      )}

      <div className={styles.mainWithCal}>
      <div className={styles.mainLeft}>
      {log.length >= 2 && (
        <div className={styles.chartCard}>
          <div className={styles.chartTitleRow}>
            <h3 className={styles.chartTitle}>Your Weight</h3>
            {analysis && Math.abs(analysis.trendChange) >= 0.5 && (
              <span className={styles.trendArrow} style={{ color: changeColor(analysis.trendChange) }}>
                {analysis.trendChange > 0 ? '↗' : '↘'} {analysis.trendLabel} ({analysis.trendChange > 0 ? '+' : ''}{analysis.trendChange} lbs over {rangeMode === 'custom' ? 'range' : `${rangeCount} ${rangeMode === 'weeks' ? (rangeCount === 1 ? 'wk' : 'wks') : rangeMode === 'months' ? (rangeCount === 1 ? 'mo' : 'mos') : (rangeCount === 1 ? 'yr' : 'yrs')}`})
              </span>
            )}
          </div>
          <div className={styles.chartControls}>
            <div className={styles.rangeToggle}>
              <button className={rangeMode === 'weeks' ? styles.rangeBtnActive : styles.rangeBtn} onClick={() => { setRangeMode('weeks'); setRangeCount(8); }}>Weeks</button>
              <button className={rangeMode === 'months' ? styles.rangeBtnActive : styles.rangeBtn} onClick={() => { setRangeMode('months'); setRangeCount(3); }}>Months</button>
              <button className={rangeMode === 'years' ? styles.rangeBtnActive : styles.rangeBtn} onClick={() => { setRangeMode('years'); setRangeCount(1); }}>Years</button>
              <button className={rangeMode === 'custom' ? styles.rangeBtnActive : styles.rangeBtn} onClick={() => setRangeMode('custom')}>Custom</button>
            </div>
            {rangeMode !== 'custom' && (
              <div className={styles.rangeCounter}>
                <button className={styles.counterBtn} onClick={() => setRangeCount(c => Math.max(1, c - 1))}>−</button>
                <span className={styles.counterValue}>{rangeCount} {rangeMode === 'weeks' ? (rangeCount === 1 ? 'week' : 'weeks') : rangeMode === 'months' ? (rangeCount === 1 ? 'month' : 'months') : (rangeCount === 1 ? 'year' : 'years')}</span>
                <button className={styles.counterBtn} onClick={() => setRangeCount(c => c + 1)}>+</button>
              </div>
            )}
            {rangeMode === 'custom' && (
              <div className={styles.customRange}>
                <input type="date" className={styles.dateInput} value={customStart} onChange={e => setCustomStart(e.target.value)} />
                <span className={styles.dateSep}>to</span>
                <input type="date" className={styles.dateInput} value={customEnd} onChange={e => setCustomEnd(e.target.value)} />
              </div>
            )}
            {goalWeight && targetDate && (
              <button
                className={showTarget ? styles.rangeBtnActive : styles.rangeBtn}
                style={{ marginLeft: 'auto' }}
                onClick={() => setShowTarget(v => !v)}
                title="Zoom out to your target weight and date"
              >
                {showTarget ? '✓ ' : ''}Show target
              </button>
            )}
          </div>
          <div className={styles.chartWrap}>
            {chartData.length < 2 ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--color-text-muted)', textAlign: 'center', padding: '1rem', gap: '0.5rem' }}>
                <span style={{ fontSize: '0.95rem', fontWeight: 600 }}>No weigh-ins in this range</span>
                <span style={{ fontSize: '0.85rem' }}>
                  Your most recent entry is {log[log.length - 1]?.date}. Widen the range above to see your trend.
                </span>
              </div>
            ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={displayChartData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={{ stroke: '#e5e7eb' }} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={false} tickLine={false} domain={yAxis.domain} ticks={yAxis.ticks} unit=" lbs" />
                <Tooltip content={({ active, payload }) => {
                  if (!active || !payload?.[0]) return null;
                  const d = payload[0].payload;
                  const alert = analysis?.alerts?.find(a => a.rawDate === d.rawDate);
                  return (
                    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8, padding: '0.5rem 0.75rem', fontSize: '0.82rem', boxShadow: '0 2px 8px rgba(0,0,0,0.1)' }}>
                      <div style={{ fontWeight: 700 }}>{d.date}: {d.weight} lbs{d.estimated ? ' (estimated)' : ''}</div>
                      {alert && !d.estimated && <div style={{ color: alert.direction === 'up' ? '#dc2626' : '#16a34a', fontWeight: 600, marginTop: 2 }}>
                        {alert.direction === 'up' ? '↑ Significant spike' : '↓ Significant drop'} ({alert.zScore.toFixed(1)}σ)
                      </div>}
                    </div>
                  );
                }} />
                {goalWeight && (
                  <ReferenceLine y={goalWeight} stroke="#22c55e" strokeDasharray="6 3" strokeWidth={1.5} label={{ value: `Goal: ${goalWeight}`, position: 'right', fontSize: 10, fill: '#22c55e' }} />
                )}
                {showTarget && projection && (
                  <Line type="linear" dataKey="projectedWeight" stroke="#f59e0b" strokeWidth={2} strokeDasharray="5 4" connectNulls activeDot={false} dot={(props) => {
                    const { cx, cy, payload } = props;
                    if (cx == null || cy == null || !payload.isTarget) return null;
                    return <circle key="target-dot" cx={cx} cy={cy} r={5} fill="#f59e0b" stroke="#fff" strokeWidth={2} />;
                  }} />
                )}
                <Line type="monotone" dataKey="gapWeight" stroke="var(--color-accent, #3B6B9C)" strokeWidth={1.5} strokeDasharray="6 4" strokeOpacity={0.4} dot={(props) => {
                  const { cx, cy, payload } = props;
                  if (cx == null || cy == null || !payload.estimated) return null;
                  return <circle key={`est-${payload.rawDate}`} cx={cx} cy={cy} r={3} fill="none" stroke="#3B6B9C" strokeWidth={1.5} strokeDasharray="2 2" opacity={0.5} />;
                }} activeDot={false} connectNulls />
                <Line type="monotone" dataKey="solidWeight" stroke="var(--color-accent, #3B6B9C)" strokeWidth={2.5} connectNulls={false} dot={(props) => {
                  const { cx, cy, payload } = props;
                  if (cx == null || cy == null) return null;
                  const alert = analysis?.alerts?.find(a => a.rawDate === payload.rawDate);
                  if (alert) {
                    return (
                      <g key={payload.rawDate}>
                        <circle cx={cx} cy={cy} r={6} fill={alert.direction === 'up' ? '#dc2626' : '#16a34a'} opacity={0.15} />
                        <circle cx={cx} cy={cy} r={4} fill={alert.direction === 'up' ? '#dc2626' : '#16a34a'} stroke="#fff" strokeWidth={2} />
                      </g>
                    );
                  }
                  return <circle key={payload.rawDate} cx={cx} cy={cy} r={3} fill="#fff" stroke="#3B6B9C" strokeWidth={2} />;
                }} activeDot={{ r: 6 }} />
                {/* Dots for real data points at gap boundaries */}
                <Line type="monotone" dataKey="weight" stroke="none" strokeWidth={0} dot={(props) => {
                  const { cx, cy, payload } = props;
                  if (cx == null || cy == null || payload.estimated || payload.projected || payload.solidWeight !== null) return null;
                  return <circle key={`gap-${payload.rawDate}`} cx={cx} cy={cy} r={3} fill="#fff" stroke="#3B6B9C" strokeWidth={2} />;
                }} activeDot={false} />
              </LineChart>
            </ResponsiveContainer>
            )}
          </div>
          {showTarget && projection && (
            <div className={styles.targetReadout}>
              <div className={styles.targetReadoutMain}>
                To reach <strong>{projection.targetW} lbs</strong> by{' '}
                <strong>{new Date(targetDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</strong>:{' '}
                <strong style={{ color: changeColor(projection.lbsPerWeek) }}>
                  {projection.lbsPerWeek > 0 ? '+' : ''}{projection.lbsPerWeek.toFixed(2)} lbs/week
                </strong>
              </div>
              <div className={styles.targetReadoutSub}>
                {projection.caloriesPerDay === 0
                  ? 'Maintain your current intake'
                  : `≈ ${Math.abs(projection.caloriesPerDay).toLocaleString()} kcal/day ${projection.caloriesPerDay < 0 ? 'deficit' : 'surplus'}`}
                {maintenanceCalories
                  ? ` · Maintenance ~${maintenanceCalories.toLocaleString()} → eat ~${(maintenanceCalories + projection.caloriesPerDay).toLocaleString()}/day`
                  : ''}
              </div>
              {projection.haveStart && projection.vsPlan !== null && (
                <div className={styles.targetReadoutSub}>
                  {Math.abs(projection.vsPlan) < 0.1
                    ? `On plan — right at the ~${projection.expectedToday} lbs you'd expect today.`
                    : `${Math.abs(projection.vsPlan).toFixed(1)} lbs ${(projection.losing ? projection.vsPlan < 0 : projection.vsPlan > 0) ? 'ahead of' : 'behind'} plan (expected ~${projection.expectedToday} lbs today).`}
                </div>
              )}
              {Math.abs(projection.lbsPerWeek) > 2 && (
                <div className={styles.targetReadoutWarn}>
                  That's an aggressive pace (&gt;2 lbs/week) — consider a later target date.
                </div>
              )}
              {projection.caloriesPerDay < -1000 && (
                <div className={styles.targetReadoutDanger}>
                  ⚠️ This pace needs more than a 1,000 kcal/day deficit
                  ({Math.abs(projection.caloriesPerDay).toLocaleString()} kcal/day) — faster than is
                  generally considered safe. Pick a later target date for a more sustainable pace.
                </div>
              )}
            </div>
          )}
          {showTarget && !projection && goalWeight && targetDate && (
            <div className={styles.targetReadout}>
              <div className={styles.targetReadoutSub}>
                Pick a future target date to see the pace and calories needed.
              </div>
            </div>
          )}
        </div>
      )}


      {!needsWeighing && (
        <div className={styles.nextWeigh}>
          Next weigh-in: {nextWeighDate}
        </div>
      )}
      <div className={styles.logSection}>
        <div className={styles.logHeader}>
          <h3 className={styles.logTitle}>Weight Log</h3>
          <div className={styles.logActions}>
            <button className={styles.csvBtn} onClick={() => downloadWeightCSV(log)} disabled={log.length === 0}>
              ↓ Export CSV
            </button>
            <button className={styles.csvBtn} onClick={() => uploadRef.current?.click()}>
              ↑ Import CSV
            </button>
            <button className={styles.csvBtn} onClick={() => setShowPaste(true)}>
              📋 Paste from Excel
            </button>
            <button className={styles.csvBtn} onClick={() => {
              const ws = getWeighSettings();
              const today = new Date(); today.setHours(0, 0, 0, 0);
              const header = 'Date,Weight (lbs)\n';
              const rows = [];
              for (let i = 0; i < 365 && rows.length < 52; i++) {
                const d = new Date(today); d.setDate(d.getDate() + i);
                if (!isWeighDay(d, ws)) continue;
                const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                rows.push(`${ds},`);
              }
              const blob = new Blob([header + rows.join('\n')], { type: 'text/csv' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url; a.download = 'weight-template.csv'; a.click();
              URL.revokeObjectURL(url);
            }}>
              ↓ Template
            </button>
            <input ref={uploadRef} type="file" accept=".csv,.txt" style={{ display: 'none' }} onChange={handleUploadCSV} />
          </div>
        </div>
        {uploadResult && <p className={styles.uploadResult}>{uploadResult}</p>}
        <button className={styles.addRowBtn} onClick={() => {
          setLog(prev => {
            const next = [{ date: todayStr(), weight: '' }, ...prev];
            return next;
          });
        }}>+ Add Row</button>
        <table className={styles.logTable}>
          <thead>
            <tr>
              <th>Date</th>
              <th>Week</th>
              <th>Weight (lbs)</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {(() => {
              // Show next upcoming weigh-in as a greyed row
              const existingDates = new Set(log.map(e => e.date));
              const todayDate = new Date();
              todayDate.setHours(0, 0, 0, 0);
              let nextDs = null;

              const ws = getWeighSettings();
              for (let i = 0; i < 90 && !nextDs; i++) {
                const d = new Date(todayDate); d.setDate(d.getDate() + i);
                if (!isWeighDay(d, ws)) continue;
                const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                if (!existingDates.has(ds)) nextDs = ds;
              }

              if (!nextDs) return null;
              const nextDate = new Date(nextDs + 'T00:00:00');
              const isToday = nextDs === todayStr();
              const start = new Date(nextDate.getFullYear(), 0, 1);
              const wkDiff = (nextDate - start + ((start.getDay() + 6) % 7) * 86400000);
              const wk = Math.ceil(wkDiff / 604800000);

              return (
                <tr className={isToday ? styles.upcomingRowReady : styles.upcomingRowFuture}>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem' }}>
                      {isToday && <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--color-accent)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Log today</span>}
                      {!isToday && <span style={{ fontSize: '0.68rem', fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Next weigh-in</span>}
                      {nextDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </div>
                  </td>
                  <td className={styles.weekCol}>{wk}</td>
                  <td>
                    <input
                      className={styles.logInput}
                      type="number"
                      placeholder={isToday ? 'Enter weight' : '—'}
                      step="0.1"
                      min="50"
                      max="500"
                      autoFocus={isToday}
                      style={isToday ? { borderColor: 'var(--color-accent)', background: 'var(--color-surface)', fontWeight: 600 } : {}}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          const w = parseFloat(e.target.value);
                          if (!w) return;
                          setLog(prev => {
                            const next = [...prev, { date: nextDs, weight: w }].sort((a, b) => a.date.localeCompare(b.date));
                            saveWeightLog(prev, next, user);
                            return next;
                          });
                          e.target.value = '';
                        }
                      }}
                      onBlur={e => {
                        const w = parseFloat(e.target.value);
                        if (!w) return;
                        setLog(prev => {
                          const next = [...prev, { date: nextDs, weight: w }].sort((a, b) => a.date.localeCompare(b.date));
                          saveWeightLog(prev, next, user);
                          return next;
                        });
                        e.target.value = '';
                      }}
                    />
                  </td>
                  <td></td>
                </tr>
              );
            })()}
            {(() => {
              // Build merged list: real entries + missed scheduled weigh-ins
              const ws = getWeighSettings();
              const today = new Date(); today.setHours(0, 0, 0, 0);
              const merged = [];
              const reversedLog = [...log].sort((a, b) => b.date.localeCompare(a.date));

              // Build sets for week/month coverage from actual log entries
              const logWeeks = new Set(); // "YYYY-WW" for each logged entry
              const logMonths = new Set(); // "YYYY-MM" for each logged entry
              for (const e of log) {
                const d = new Date(e.date + 'T00:00:00');
                const startOfYear = new Date(d.getFullYear(), 0, 1);
                const wkDiff = (d - startOfYear + ((startOfYear.getDay() + 6) % 7) * 86400000);
                const wk = Math.ceil(wkDiff / 604800000);
                logWeeks.add(`${d.getFullYear()}-W${wk}`);
                logMonths.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
              }

              function isCoveredByNearbyEntry(dateStr) {
                const d = new Date(dateStr + 'T00:00:00');
                if (ws.repeatUnit === 'month' || ws.repeatUnit === 'year') {
                  // Any entry in the same month counts
                  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                  return logMonths.has(key);
                }
                if (ws.repeatUnit === 'week') {
                  // Any entry in the same week counts
                  const startOfYear = new Date(d.getFullYear(), 0, 1);
                  const wkDiff = (d - startOfYear + ((startOfYear.getDay() + 6) % 7) * 86400000);
                  const wk = Math.ceil(wkDiff / 604800000);
                  return logWeeks.has(`${d.getFullYear()}-W${wk}`);
                }
                // For daily, exact date match
                return log.some(e => e.date === dateStr);
              }

              for (let li = 0; li < reversedLog.length; li++) {
                const entry = reversedLog[li];
                merged.push({ type: 'entry', entry, logIndex: log.length - 1 - li });

                // Check for missed dates between this entry and the next (older) one
                if (li < reversedLog.length - 1) {
                  const nextEntry = reversedLog[li + 1];
                  const startDate = new Date(nextEntry.date + 'T00:00:00');
                  const endDate = new Date(entry.date + 'T00:00:00');
                  const missed = [];
                  const d = new Date(endDate);
                  d.setDate(d.getDate() - 1);
                  while (d > startDate) {
                    if (isWeighDay(d, ws) && d < today) {
                      const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                      if (!isCoveredByNearbyEntry(ds)) missed.push(ds);
                    }
                    d.setDate(d.getDate() - 1);
                  }
                  for (const mDate of missed) {
                    merged.push({ type: 'missed', date: mDate });
                  }
                }
              }

              return merged.map((item, mi) => {
                if (item.type === 'missed') {
                  const d = new Date(item.date + 'T00:00:00');
                  const start = new Date(d.getFullYear(), 0, 1);
                  const diff = (d - start + ((start.getDay() + 6) % 7) * 86400000);
                  const wk = Math.ceil(diff / 604800000);
                  const missedDs = item.date;
                  return (
                    <tr key={`missed-${item.date}`} className={styles.missedRow}>
                      <td>{d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                      <td className={styles.weekCol}>{wk}</td>
                      <td>
                        <input
                          className={styles.logInput}
                          type="number"
                          placeholder="Missing — enter weight"
                          step="0.1"
                          min="50"
                          max="500"
                          style={{ color: 'var(--color-danger)', fontStyle: 'italic' }}
                          onFocus={e => { e.target.style.color = 'var(--color-text)'; e.target.style.fontStyle = 'normal'; }}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              const w = parseFloat(e.target.value);
                              if (!w) return;
                              setLog(prev => {
                                const next = [...prev, { date: missedDs, weight: w }].sort((a, b) => a.date.localeCompare(b.date));
                                saveWeightLog(prev, next, user);
                                return next;
                              });
                            }
                          }}
                          onBlur={e => {
                            const w = parseFloat(e.target.value);
                            if (!w) { e.target.style.color = 'var(--color-danger)'; e.target.style.fontStyle = 'italic'; return; }
                            setLog(prev => {
                              const next = [...prev, { date: missedDs, weight: w }].sort((a, b) => a.date.localeCompare(b.date));
                              saveWeightLog(prev, next, user);
                              return next;
                            });
                          }}
                        />
                      </td>
                      <td></td>
                    </tr>
                  );
                }
                const entry = item.entry;
                const i = log.length - 1 - item.logIndex; // reversed index for table
                return (
              <tr key={entry.date + '-' + mi}>
                <td>
                  <input
                    className={styles.logInput}
                    type="date"
                    value={entry.date}
                    onChange={e => {
                      const newDate = e.target.value;
                      if (!newDate) return;
                      setLog(prev => {
                        const idx = item.logIndex;
                        const next = [...prev];
                        next[idx] = { ...next[idx], date: newDate };
                        const map = {};
                        for (const en of next) { if (en.date && en.weight) map[en.date] = en; }
                        const sorted = Object.values(map).sort((a, b) => a.date.localeCompare(b.date));
                        saveWeightLog(prev, sorted, user);
                        return sorted;
                      });
                    }}
                  />
                </td>
                <td className={styles.weekCol}>
                  {(() => {
                    const d = new Date(entry.date + 'T00:00:00');
                    const start = new Date(d.getFullYear(), 0, 1);
                    const diff = (d - start + ((start.getDay() + 6) % 7) * 86400000);
                    return Math.ceil(diff / 604800000);
                  })()}
                </td>
                <td>
                  <input
                    className={styles.logInput}
                    type="number"
                    value={entry.weight}
                    onChange={e => {
                      const w = e.target.value;
                      setLog(prev => {
                        const idx = item.logIndex;
                        const next = [...prev];
                        next[idx] = { ...next[idx], weight: parseFloat(w) || '' };
                        saveWeightLog(prev, next.filter(en => en.date && en.weight), user);
                        return next;
                      });
                    }}
                    onPaste={e => {
                      const text = e.clipboardData.getData('text');
                      if (!text.includes('\n') && !text.includes('\t')) return;
                      e.preventDefault();
                      const lines = text.trim().split('\n').filter(l => l.trim());
                      const newEntries = [];
                      for (const line of lines) {
                        const parts = line.split('\t').map(s => s.trim());
                        let dateStr = '', weightVal = '';
                        for (const p of parts) {
                          const w = parseFloat(p);
                          if (!isNaN(w) && w > 50 && w < 500) { weightVal = w; continue; }
                          // Try parsing as date
                          const d = new Date(p);
                          if (!isNaN(d.getTime())) {
                            dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                          }
                        }
                        if (dateStr && weightVal) newEntries.push({ date: dateStr, weight: weightVal });
                      }
                      if (newEntries.length > 0) {
                        setLog(prev => {
                          const map = {};
                          for (const en of prev) map[en.date] = en;
                          for (const en of newEntries) map[en.date] = en;
                          const sorted = Object.values(map).sort((a, b) => a.date.localeCompare(b.date));
                          saveWeightLog(prev, sorted, user);
                          return sorted;
                        });
                      }
                    }}
                    step="0.1"
                    min="50"
                    max="500"
                    placeholder="lbs"
                  />
                </td>
                <td>
                  <button className={styles.logDelete} onClick={() => handleDelete(entry.date)}>&times;</button>
                </td>
              </tr>
                );
              });
            })()}
          </tbody>
        </table>
      </div>
      </div>
      <div className={styles.mainRight}>
        <WeightCalendar log={log} />
        <button className={styles.setReminderBtn} onClick={() => setShowReminderPopup(true)}>
          Change Weigh-In Schedule
        </button>
        {showReminderPopup && (
          <div className={styles.reminderPopupOverlay} onClick={() => setShowReminderPopup(false)}>
            <div className={styles.reminderPopup} onClick={e => e.stopPropagation()}>
              <div className={styles.reminderPopupHeader}>
                <h4>Reminder Schedule</h4>
                <button className={styles.reminderPopupClose} onClick={() => setShowReminderPopup(false)}>&times;</button>
              </div>
              <div className={styles.reminderCol}>
                <span className={styles.reminderLabel}>Repeat every</span>
                <div className={styles.repeatEveryRow}>
                  <button className={styles.counterBtn} onClick={() => updateWeighSettings({ repeatEvery: Math.max(1, weighSettings.repeatEvery - 1) })}>&minus;</button>
                  <span className={styles.counterValue}>{weighSettings.repeatEvery}</span>
                  <button className={styles.counterBtn} onClick={() => updateWeighSettings({ repeatEvery: weighSettings.repeatEvery + 1 })}>+</button>
                  <div className={styles.reminderBtns}>
                    {['day', 'week', 'month', 'year'].map(u => (
                      <button key={u} className={weighSettings.repeatUnit === u ? styles.reminderBtnActive : styles.reminderBtn} onClick={() => updateWeighSettings({ repeatUnit: u })}>
                        {u}{weighSettings.repeatEvery > 1 ? 's' : ''}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {weighSettings.repeatUnit === 'week' && (
                <div className={styles.reminderCol}>
                  <span className={styles.reminderLabel}>Repeat on</span>
                  <div className={styles.reminderBtns}>
                    {['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(d => (
                      <button
                        key={d}
                        className={(weighSettings.weekDays || []).includes(d) ? styles.reminderBtnActive : styles.reminderBtn}
                        onClick={() => {
                          const current = weighSettings.weekDays || [];
                          const next = current.includes(d) ? current.filter(x => x !== d) : [...current, d];
                          if (next.length > 0) updateWeighSettings({ weekDays: next });
                        }}
                      >
                        {d.charAt(0).toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {weighSettings.repeatUnit === 'month' && (
                <div className={styles.reminderCol}>
                  <span className={styles.reminderLabel}>On</span>
                  <div className={styles.reminderBtns}>
                    <button className={weighSettings.monthOption === 'day' ? styles.reminderBtnActive : styles.reminderBtn} onClick={() => updateWeighSettings({ monthOption: 'day' })}>
                      Day {weighSettings.monthDay || 1}
                    </button>
                    <button className={weighSettings.monthOption === 'weekday' ? styles.reminderBtnActive : styles.reminderBtn} onClick={() => updateWeighSettings({ monthOption: 'weekday' })}>
                      {weighSettings.monthWeek || '1st'} {(weighSettings.monthWeekday || 'monday').charAt(0).toUpperCase() + (weighSettings.monthWeekday || 'monday').slice(1)}
                    </button>
                  </div>
                  {weighSettings.monthOption === 'day' && (
                    <div className={styles.repeatEveryRow} style={{ marginTop: '0.4rem' }}>
                      <button className={styles.counterBtn} onClick={() => updateWeighSettings({ monthDay: Math.max(1, (weighSettings.monthDay || 1) - 1) })}>&minus;</button>
                      <span className={styles.counterValue}>{weighSettings.monthDay || 1}</span>
                      <button className={styles.counterBtn} onClick={() => updateWeighSettings({ monthDay: Math.min(31, (weighSettings.monthDay || 1) + 1) })}>+</button>
                    </div>
                  )}
                  {weighSettings.monthOption === 'weekday' && (
                    <>
                      <div className={styles.reminderBtns} style={{ marginTop: '0.4rem' }}>
                        {['1st', '2nd', '3rd', '4th', 'last'].map(w => (
                          <button key={w} className={weighSettings.monthWeek === w ? styles.reminderBtnActive : styles.reminderBtn} onClick={() => updateWeighSettings({ monthWeek: w })}>{w}</button>
                        ))}
                      </div>
                      <div className={styles.reminderBtns} style={{ marginTop: '0.3rem' }}>
                        {['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(d => (
                          <button key={d} className={weighSettings.monthWeekday === d ? styles.reminderBtnActive : styles.reminderBtn} onClick={() => updateWeighSettings({ monthWeekday: d })}>
                            {d.slice(0, 3).charAt(0).toUpperCase() + d.slice(1, 3)}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      </div>
      {showSaved && <div className={styles.savedToast}>Saved!</div>}
    </div>
    {showOnboardingSpotlight && (
      <div style={{ position: 'fixed', inset: 0, zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.4)' }}>
        <div style={{ background: 'var(--color-surface)', borderRadius: '16px', padding: '2rem', maxWidth: '380px', width: '90%', boxShadow: '0 8px 32px rgba(0,0,0,0.3)', textAlign: 'center' }}>
          <div style={{ fontSize: '2.5rem', marginBottom: '0.5rem' }}>⚖️</div>
          <h2 style={{ fontSize: '1.3rem', fontWeight: 700, color: 'var(--color-text)', margin: '0 0 0.35rem' }}>What's your current weight?</h2>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', margin: '0 0 1.25rem' }}>Enter today's weight to start tracking your progress.</p>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', marginBottom: '1.5rem' }}>
            <input
              type="number"
              value={onboardingWeight}
              onChange={e => setOnboardingWeight(e.target.value)}
              placeholder="e.g. 165"
              min="50"
              max="500"
              step="0.1"
              autoFocus
              onKeyDown={e => { if (e.key === 'Enter') handleOnboardingLog(); }}
              style={{ padding: '0.75rem 1rem', border: '2px solid var(--color-accent)', borderRadius: '10px', fontSize: '1.4rem', fontWeight: 700, fontFamily: 'inherit', width: '140px', textAlign: 'center', color: 'var(--color-text)' }}
            />
            <span style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-muted)' }}>lbs</span>
          </div>
          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
            <button
              onClick={() => { setOnboardingDone(true); onClose(); }}
              style={{ padding: '0.6rem 1.25rem', border: '1px solid var(--color-border)', borderRadius: '8px', background: 'var(--color-surface)', fontSize: '0.9rem', fontWeight: 500, fontFamily: 'inherit', color: 'var(--color-text-secondary)', cursor: 'pointer' }}
            >
              Skip for now
            </button>
            <button
              onClick={handleOnboardingLog}
              disabled={!onboardingWeight || parseFloat(onboardingWeight) <= 0}
              style={{ padding: '0.6rem 1.5rem', border: 'none', borderRadius: '8px', background: 'var(--color-accent)', fontSize: '0.9rem', fontWeight: 600, fontFamily: 'inherit', color: '#fff', cursor: 'pointer', opacity: (!onboardingWeight || parseFloat(onboardingWeight) <= 0) ? 0.4 : 1 }}
            >
              Log Weight
            </button>
          </div>
        </div>
      </div>
    )}
    {showPaste && (
      <PasteImportModal
        existingDates={new Set(log.map(e => e.date))}
        onClose={() => setShowPaste(false)}
        onImport={importEntries}
      />
    )}
    </>
  );
}
