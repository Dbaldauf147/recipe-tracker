import { useState, useMemo, useRef } from 'react';
import styles from './ExerciseLibrary.module.css';
import { ExerciseDemo, ExerciseDemoThumb } from './ExerciseDemo';
import { MECHANICS, effectiveMechanic, inferMechanic, normalizeMechanic } from '../utils/exerciseMechanic';
import { EXERCISE_TYPES, effectiveExerciseType, normalizeExerciseType } from '../utils/exerciseTypes';
import { AddExerciseModal } from './AddExerciseModal';
import ExerciseImportModal from './ExerciseImportModal';
import { readDelimited, readXlsx } from '../utils/xlsxRead';

const HEADER_ALIASES = {
  exercise: ['workout', 'exercise', 'exercises', 'name'],
  primaryMuscles: ['primary muscles', 'primary'],
  secondaryMuscles: ['secondary muscles', 'secondary'],
  group: ['group'],
  exerciseType: ['type', 'exercise type'],
  mechanic: ['movement', 'compound / isolation', 'mechanic'],
  thisWeek: ['this week'],
  lastWeek: ['last week'],
  alternative: ['alternative', 'alt'],
  top: ['top'],
  nickname: ['knickname', 'nickname'],
};
const VIDEO_HEADERS = ['insta', 'insta 2', 'insta 3', 'insta 4', 'insta 5', 'video', 'video 2', 'video 3', 'video 4', 'video 5'];

function detectDelim(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const tabs = (firstLine.match(/\t/g) || []).length;
  return tabs > 0 ? '\t' : ',';
}

function splitLine(line, delim) {
  if (delim !== ',') return line.split(delim).map(s => s.trim());
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === delim) { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
  }
  out.push(cur.trim());
  return out;
}

function findColIdx(headers, aliases) {
  const norm = headers.map(h => h.trim().toLowerCase());
  for (const a of aliases) {
    const i = norm.indexOf(a);
    if (i >= 0) return i;
  }
  return -1;
}

function cleanCell(v) {
  if (v == null) return '';
  const s = String(v).trim();
  if (!s || s === '—' || s === '-' || s === '–') return '';
  return s;
}

function toInt(v) {
  const s = cleanCell(v);
  if (!s) return 0;
  const n = parseInt(s, 10);
  return isNaN(n) ? 0 : n;
}

export function parseExerciseLibrary(text) {
  const delim = detectDelim(text);
  const cleaned = text.replace(/^﻿/, '');
  const lines = cleaned.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length === 0) return [];
  const headers = splitLine(lines[0], delim);
  const idx = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    idx[field] = findColIdx(headers, aliases);
  }
  const videoIdxs = [];
  const normHeaders = headers.map(h => h.trim().toLowerCase());
  for (const v of VIDEO_HEADERS) {
    const i = normHeaders.indexOf(v);
    if (i >= 0) videoIdxs.push(i);
  }
  if (videoIdxs.length === 0) {
    for (let i = 0; i < headers.length; i++) {
      if (/^(insta|video)/i.test(headers[i].trim())) videoIdxs.push(i);
    }
  }
  if (idx.exercise < 0) throw new Error('CSV must have an Exercise/Workout column');

  const out = [];
  for (let li = 1; li < lines.length; li++) {
    const cells = splitLine(lines[li], delim);
    const exercise = cleanCell(cells[idx.exercise]);
    if (!exercise) continue;
    const alternative = idx.alternative >= 0 ? cleanCell(cells[idx.alternative]) : '';
    const retired = alternative.toLowerCase() === 'retired';
    const videos = videoIdxs.map(i => cleanCell(cells[i])).filter(Boolean);
    out.push({
      exercise,
      primaryMuscles: idx.primaryMuscles >= 0 ? cleanCell(cells[idx.primaryMuscles]) : '',
      secondaryMuscles: idx.secondaryMuscles >= 0 ? cleanCell(cells[idx.secondaryMuscles]) : '',
      group: idx.group >= 0 ? cleanCell(cells[idx.group]) : '',
      // Round-trips the exported "Type" column; unrecognised values fall back
      // to '' so the picker re-infers rather than inventing a third bucket.
      exerciseType: idx.exerciseType >= 0 ? normalizeExerciseType(cells[idx.exerciseType]) : '',
      mechanic: idx.mechanic >= 0 ? normalizeMechanic(cells[idx.mechanic]) : '',
      thisWeek: idx.thisWeek >= 0 ? toInt(cells[idx.thisWeek]) : 0,
      lastWeek: idx.lastWeek >= 0 ? toInt(cells[idx.lastWeek]) : 0,
      alternative: retired ? '' : alternative,
      top: idx.top >= 0 ? cleanCell(cells[idx.top]).toLowerCase() === 'x' : false,
      nickname: idx.nickname >= 0 ? cleanCell(cells[idx.nickname]) : '',
      retired,
      videos,
    });
  }
  return out;
}

const MUSCLE_GROUP_LOOKUP = {
  Abs: ['Ab crunch machine', 'Cable crunches', 'Cable woodchoppers', 'Cable woodchoppers - High to low', 'Deadbug', 'Dragon flag abs', 'Elbow plank', 'Hanging leg raise', 'Hanging leg raises knees bent', 'Hanging leg raises legs straight', 'Heel taps', 'Kneeling halo', 'Leg raises', 'Pallof press', 'Plank', 'Seated cable crunch', 'Side bend', 'Toe touches'],
  Back: ['Back extensions', 'Back extensions - machine', 'Bent-over dumbbell row', 'Bent-over smith machine row', 'Cable lat pullover', 'Chin ups', 'Face pulls', 'Lat pull down (wide grip)', 'Lat pull downs (bar)', 'Lat pull downs (bar) underhand grip', 'Lat pull downs (machine)', 'Lat pulldown (vbar grip)', 'Middle grip row', 'One arm rows', 'Plate-loaded low row', 'Pull-ups', 'Seated cable row', 'Seated neutral grip row', 'Seated pronated machine row', 'Seated vertical row machine', 'Single arm cable row', 'Single arm lat pulldown', 'Standing bent-over dumbbell row', 'T bar machine', 'Two arm cable row', 'Weighted pull-up', 'Wide grip row'],
  Biceps: ['Bar curls', 'Bayesian bicep curl', 'Bicep curl', 'Bicep curl machine', 'Bicep hammer curls', 'Hammer rope curls', 'Preacher curl'],
  Cardio: ['Recumbent upright bike'],
  Chest: ['Butterfly', 'Cable crossover low to high', 'Cable flys declined', 'Chest press', 'Decline Barbell Press', 'Decline press', 'Decline push-up', 'Dumbbell flys', 'Dumbbell press', 'Dumbbell press inclined', 'Dumbbell squeeze press', 'Incline press', 'Inclined Barbell Press', 'Inclined machine press', 'Inclined smith machine press'],
  Forearms: ['wrist curls', 'wrist extensions'],
  Heat: ['Sauna', 'Hottub', 'Steam room'],
  Legs: ['Air squats', 'Barbell squats', 'Buglarian split squat', 'Bulgarian split squat', 'Curtsey lunges', 'Deadlifts', 'Dumbbell deadlift', 'Glute bridges', 'Good mornings', 'Hamstring curls', 'Hip thrust_barbell', 'Jump rope', 'Leg extensions', 'Leg press', 'Leg press calf raise', 'Romanian deadlifts - barbell', 'Romanian deadlifts - dumbbell', 'Seated abductors', 'Single leg extension', 'Single leg press', 'Squats - Barbell', 'Squats - Smith machine', 'Sumo squat', 'Sumo squat cable machine', 'Walk', 'Wall squats'],
  Shoulders: ['Arm raises - Lateral', 'Cable lateral raise', 'Dumbbell shoulder press', 'Face pull', 'Shoulder press'],
  Triceps: ['Cable tricep kickback', 'Extension', 'Seated tricep', 'Triangle pushup', 'Tricep push down machine', 'Tricep pushdown', 'Tricep rope pushdowns'],
  'Whole Body': ['Warm up'],
  Yoga: ['Bikram hot yoga', 'Vinyasa', 'Yin'],
};

const MUSCLE_GROUP_BY_EXERCISE = (() => {
  const map = {};
  for (const [group, exercises] of Object.entries(MUSCLE_GROUP_LOOKUP)) {
    for (const ex of exercises) {
      map[ex.trim().toLowerCase()] = group;
    }
  }
  return map;
})();

export function lookupMuscleGroup(exerciseName) {
  return MUSCLE_GROUP_BY_EXERCISE[String(exerciseName || '').trim().toLowerCase()] || '';
}

export function effectiveMuscleGroup(e) {
  return (e?.muscleGroup && e.muscleGroup.trim()) || lookupMuscleGroup(e?.exercise);
}

const KNOWN_GROUPS = Object.keys(MUSCLE_GROUP_LOOKUP).sort();

function blankExercise() {
  return {
    exercise: '',
    primaryMuscles: '',
    secondaryMuscles: '',
    group: '',
    muscleGroup: '',
    exerciseType: '',
    thisWeek: 0,
    lastWeek: 0,
    alternative: '',
    top: false,
    nickname: '',
    retired: false,
    videos: [],
    addedAt: new Date().toISOString(),
  };
}

/** Muscle groups already in use, for the add form's suggestions. */
function muscleGroupOptionsForAdd(library) {
  const s = new Set();
  for (const e of library || []) {
    const g = effectiveMuscleGroup(e);
    if (g) s.add(g);
  }
  return Array.from(s).sort();
}

function formatAddedDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function videoSourceLabel(url) {
  const u = url.toLowerCase();
  if (u.includes('instagram.com')) return 'IG';
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'YT';
  if (u.includes('tiktok.com')) return 'TT';
  return '↗';
}

/** Compound / isolation for a row; stretches are neither. */
function mechanicOf(e) {
  return effectiveExerciseType(e, effectiveMuscleGroup(e)) === 'Stretching' ? '' : effectiveMechanic(e);
}

/** The guesses a row is leaning on, as { field, label, value } to save onto it. */
function suggestionsFor(e) {
  if (!String(e?.exercise || '').trim() || e.retired) return [];
  const out = [];
  if (!normalizeExerciseType(e.exerciseType)) {
    out.push({ field: 'exerciseType', label: 'Type', value: effectiveExerciseType(e, effectiveMuscleGroup(e)) });
  }
  const group = lookupMuscleGroup(e.exercise);
  if (!String(e.muscleGroup || '').trim() && group) out.push({ field: 'muscleGroup', label: 'Muscle Group', value: group });
  return out;
}

/**
 * The Exercises tab.
 *
 * The list it edits is SHARED — one Firestore document that every account reads
 * and writes — so everything here changes what everybody sees, not just this
 * account. That's the point (the Log Workout picker offers the same exercises
 * to everyone), but it means removing and re-importing need to say so, and a
 * failure to reach the shared document must not pass silently.
 */
export function ExerciseLibrary({ library, onChange, onRenameExercise, sharedError }) {
  const [search, setSearch] = useState('');
  // The name cell is a DRAFT while focused: renaming propagates to every logged
  // workout, so it must fire once on commit (blur/Enter) — never per keystroke,
  // which would rewrite history to each half-typed prefix. `null` = not editing.
  const [nameDraft, setNameDraft] = useState(null); // { idx, value }
  // Escape sets this synchronously before blurring. A ref, not state: the blur
  // handler runs before a state update lands, so it would still read the old
  // draft and commit the very rename we're trying to abandon.
  const cancelNameEditRef = useRef(false);
  const [groupFilter, setGroupFilter] = useState('');
  const [showRetired, setShowRetired] = useState(false);
  const [topOnly, setTopOnly] = useState(false);
  const [fillingMuscles, setFillingMuscles] = useState(false);
  const [fillReport, setFillReport] = useState(null);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importPreview, setImportPreview] = useState(null);
  const [importError, setImportError] = useState('');
  // A spreadsheet dropped on the tab: { name, sheets } while it's under review.
  const [sheetImport, setSheetImport] = useState(null);
  const [sheetError, setSheetError] = useState('');
  const [sheetReport, setSheetReport] = useState(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [colSearch, setColSearch] = useState({});
  const [sort, setSort] = useState({ col: '', dir: 'asc' });
  const [demoName, setDemoName] = useState(null);
  // '' | 'type' | 'group' — narrows the table to the rows the gap banner counts.
  const [missingFilter, setMissingFilter] = useState('');
  // Outcome of "Accept suggestions", holding the pre-change library so it can be
  // put back — it's one click that rewrites a lot of rows.
  const [acceptReport, setAcceptReport] = useState(null);

  const COLUMNS = useMemo(() => [
    { key: 'exercise', label: 'Exercise', cls: 'colName', searchable: true, sortable: true, get: e => e.exercise },
    { key: 'demo', label: 'Demo', cls: 'colDemo', searchable: false, sortable: false, get: () => '' },
    { key: 'exerciseType', label: 'Type', cls: 'colExerciseType', searchable: true, sortable: true, get: e => effectiveExerciseType(e, effectiveMuscleGroup(e)) },
    { key: 'mechanic', label: 'Movement', cls: 'colMechanic', searchable: true, sortable: true, get: e => mechanicOf(e) },
    { key: 'muscleGroup', label: 'Muscle Group', cls: 'colMuscleGroup', searchable: true, sortable: true, get: e => effectiveMuscleGroup(e) },
    { key: 'primary', label: 'Primary', cls: 'colMuscles', searchable: true, sortable: true, get: e => e.primaryMuscles },
    { key: 'secondary', label: 'Secondary', cls: 'colMuscles', searchable: true, sortable: true, get: e => e.secondaryMuscles },
    { key: 'videos', label: 'Videos', cls: 'colVideos', searchable: false, sortable: true, get: e => e.videos.length },
    { key: 'alternative', label: 'Alternative', cls: 'colAlt', searchable: true, sortable: true, get: e => e.alternative },
    { key: 'addedAt', label: 'Date Added', cls: 'colAddedAt', searchable: false, sortable: true, get: e => e.addedAt || '' },
    { key: 'actions', label: '', cls: 'colActions', searchable: false, sortable: false, get: () => '' },
  ], []);

  function updateRow(originalIdx, field, value) {
    onChange(library.map((row, i) => i === originalIdx ? { ...row, [field]: value } : row));
  }

  // Rows still missing their Primary muscles. Keyed off Primary alone: plenty of
  // stretches genuinely have no secondary muscle, and including those would keep
  // the button offering to fill rows that are already as complete as they get.
  const missingMuscles = useMemo(
    () => library.filter(e => String(e?.exercise || '').trim() && !String(e?.primaryMuscles || '').trim()),
    [library],
  );

  // Rows running on a GUESS rather than a stored value. Both Type and Muscle
  // Group fall back to an inference when they're blank, and the fallback reads
  // as a real answer — the Muscle Group only differs by being grey placeholder
  // text, and the Type just says "Auto (…)". Neither is saved, so it can move
  // under you when the inference changes and it doesn't reach the phone.
  //
  // Retired rows are left out on purpose: they're hidden by default, and a guess
  // on something you've stopped doing isn't worth chasing. Unnamed rows too, so
  // "+ Add exercise" doesn't immediately trip the warning about itself.
  const trackedRows = useMemo(
    () => library.filter(e => String(e?.exercise || '').trim() && !e.retired),
    [library],
  );
  const missingType = useMemo(
    () => trackedRows.filter(e => !normalizeExerciseType(e.exerciseType)),
    [trackedRows],
  );
  const missingGroup = useMemo(
    () => trackedRows.filter(e => !String(e?.muscleGroup || '').trim()),
    [trackedRows],
  );
  // Of those, the ones there's actually something to accept FOR. A missing Type
  // always has a suggestion (the inference falls back to Strength Training), but
  // a muscle group only gets one if the name is in the lookup table — the rest
  // show "—" and need a group typed in by hand.
  const suggestableGroup = useMemo(
    () => missingGroup.filter(e => lookupMuscleGroup(e.exercise)),
    [missingGroup],
  );
  const suggestionCount = missingType.length + suggestableGroup.length;

  /**
   * Write every on-screen suggestion into the row that's leaning on it.
   *
   * This only PINS what the table already shows — the grey placeholder and the
   * "Auto (…)" option — so nothing visibly changes except the text going solid.
   * The point is that a pinned value stops being a guess: it survives a rename,
   * it reaches the phone, and it stops moving when the inference does.
   *
   * Never touches a value you set, a retired row, or an unnamed one.
   */
  function acceptAllSuggestions() {
    if (suggestionCount === 0) return;
    const parts = [];
    if (suggestableGroup.length) parts.push(`${suggestableGroup.length} muscle group${suggestableGroup.length === 1 ? '' : 's'}`);
    if (missingType.length) parts.push(`${missingType.length} type${missingType.length === 1 ? '' : 's'}`);
    const ok = window.confirm(
      `Save the suggested ${parts.join(' and ')}?\n\n`
      + 'These are the values the page is already showing you in grey. Anything you '
      + 'filled in yourself is left alone, and you can undo right after.',
    );
    if (!ok) return;

    const prev = library;
    let groupsFilled = 0;
    let typesFilled = 0;
    const next = library.map(e => {
      if (!String(e?.exercise || '').trim() || e.retired) return e;
      let row = e;
      // Group before type. The type inference reads the muscle group (a Yoga
      // group means Stretching), but the order can't change the answer: the
      // group we pin IS lookupMuscleGroup(name), which is exactly what
      // effectiveMuscleGroup would have fallen back to anyway. So the type
      // saved here is always the one the cell was already showing.
      if (!String(row.muscleGroup || '').trim()) {
        const guess = lookupMuscleGroup(row.exercise);
        if (guess) { row = { ...row, muscleGroup: guess }; groupsFilled++; }
      }
      if (!normalizeExerciseType(row.exerciseType)) {
        row = { ...row, exerciseType: effectiveExerciseType(row, effectiveMuscleGroup(row)) };
        typesFilled++;
      }
      return row;
    });
    onChange(next);
    // The banner goes away with the last gap, taking "Show all again" with it —
    // so an active gap filter would strand you on an empty table.
    setMissingFilter('');
    setAcceptReport({ groupsFilled, typesFilled, prev });
  }

  function acceptSuggestion(originalIdx, { field, value }) {
    updateRow(originalIdx, field, value);
    // Accepting the last one in a gap filter would leave an empty table.
    const left = missingFilter === 'type' ? missingType : missingGroup;
    const accepted = missingFilter === 'type' ? 'exerciseType' : 'muscleGroup';
    if (missingFilter && field === accepted && left.length <= 1) setMissingFilter('');
  }

  // Showing "the N with no Type" has to actually show N rows, so the filters
  // that would eat into that set stand down when one of these turns on.
  function toggleMissingFilter(which) {
    const next = missingFilter === which ? '' : which;
    setMissingFilter(next);
    if (next) {
      setGroupFilter('');
      setTopOnly(false);
      setShowRetired(false);
    }
  }

  /**
   * Look up the muscles worked for every row missing them and fill them in.
   *
   * One request for the whole set, one write at the end. Only ever writes into
   * a BLANK cell — a name the lookup can't place confidently is reported back
   * rather than filled with a guess, because a wrong muscle here silently
   * mis-colours the body map and skews the group totals.
   */
  async function fillMissingMuscles() {
    const names = missingMuscles.map(e => String(e.exercise).trim());
    if (names.length === 0) return;
    setFillingMuscles(true);
    setFillReport(null);
    try {
      const res = await fetch('/api/exercise-demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names }),
      });
      if (!res.ok) throw new Error(`Lookup failed (${res.status})`);
      const { results } = await res.json();
      const unmatched = [];
      let filled = 0;
      const next = library.map(row => {
        const name = String(row?.exercise || '').trim();
        if (!name || String(row?.primaryMuscles || '').trim()) return row;
        const hit = results?.[name];
        if (!hit || !(hit.primaryMuscles || []).length) { unmatched.push(name); return row; }
        filled += 1;
        return {
          ...row,
          primaryMuscles: hit.primaryMuscles.join(', '),
          // Don't clobber a secondary that was filled in by hand.
          secondaryMuscles: String(row?.secondaryMuscles || '').trim()
            || (hit.secondaryMuscles || []).join(', '),
        };
      });
      if (filled > 0) onChange(next);
      setFillReport({ filled, unmatched });
    } catch (err) {
      setFillReport({ filled: 0, unmatched: [], error: err?.message || 'Lookup failed' });
    } finally {
      setFillingMuscles(false);
    }
  }

  // Commit the in-progress name edit for a row. A rename of an EXISTING named
  // exercise is handed to onRenameExercise, which owns the library write too (it
  // also merges collisions) — so we deliberately don't updateRow on that path.
  // Naming a blank new row, or clearing a name, is just a plain cell edit.
  function commitName(originalIdx) {
    if (cancelNameEditRef.current) { cancelNameEditRef.current = false; setNameDraft(null); return; }
    const draft = nameDraft;
    if (!draft || draft.idx !== originalIdx) return;
    setNameDraft(null);
    const oldName = (library[originalIdx]?.exercise || '').trim();
    const newName = draft.value.trim();
    if (newName === oldName) return;
    if (!oldName || !newName || !onRenameExercise) {
      updateRow(originalIdx, 'exercise', draft.value);
      return;
    }
    // Declined (cancelled confirm) → draft is already cleared, so the input
    // falls back to the untouched row value and the old name reappears.
    onRenameExercise(oldName, newName);
  }
  // "+ Add exercise" asks for the fields in a form rather than dropping a
  // blank row into the table to fill in cell by cell.
  const [addOpen, setAddOpen] = useState(false);
  function addRow() {
    setAddOpen(true);
  }
  function saveNewExercise(row) {
    onChange([{ ...blankExercise(), ...row }, ...library]);
    // Clear any active sort so the new row stays visible at the top.
    setSort({ col: '', dir: 'asc' });
  }
  const addModal = addOpen ? (
    <AddExerciseModal
      muscleGroups={muscleGroupOptionsForAdd(library)}
      existingNames={library.map(e => e?.exercise).filter(Boolean)}
      onSave={saveNewExercise}
      onClose={() => setAddOpen(false)}
    />
  ) : null;
  function removeRow(originalIdx) {
    const ex = library[originalIdx];
    const label = ex?.exercise?.trim() || 'this row';
    // Deleting is global. "I don't do this one" is the Hide control in the
    // phone's picker, which stays personal — this takes the exercise away from
    // everybody, so the wording has to say that outright.
    if (!window.confirm(
      `Remove ${label} for EVERYONE?\n\n`
      + 'The exercise list is shared across all accounts, so this removes it from '
      + "everybody's picker, not just yours. It can't be undone.",
    )) return;
    onChange(library.filter((_, i) => i !== originalIdx));
  }

  function toggleSort(col) {
    setSort(prev => {
      if (prev.col !== col) return { col, dir: 'asc' };
      if (prev.dir === 'asc') return { col, dir: 'desc' };
      return { col: '', dir: 'asc' };
    });
  }

  function sortIcon(col) {
    if (sort.col !== col) return <span className={styles.sortIconDim}>↕</span>;
    return <span className={styles.sortIcon}>{sort.dir === 'asc' ? '↑' : '↓'}</span>;
  }

  const muscleGroups = useMemo(() => {
    const s = new Set();
    for (const e of library) {
      const g = effectiveMuscleGroup(e);
      if (g) s.add(g);
    }
    return Array.from(s).sort();
  }, [library]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Looking something up by name has to find it even if it's retired: a row
    // left out here reads as "not in the list", while History still shows it.
    // They come back greyed out (retiredRow), as they do under "Show retired".
    const searching = !!q || COLUMNS.some(c => (colSearch[c.key] || '').trim());
    return library
      .map((e, originalIdx) => ({ e, originalIdx }))
      .filter(({ e }) => {
        if (!showRetired && !searching && e.retired) return false;
        if (topOnly && !e.top) return false;
        if (groupFilter && effectiveMuscleGroup(e) !== groupFilter) return false;
        // Same tests the banner counts with, so the two agree row for row.
        if (missingFilter) {
          if (!String(e.exercise || '').trim() || e.retired) return false;
          if (missingFilter === 'type' && normalizeExerciseType(e.exerciseType)) return false;
          if (missingFilter === 'group' && String(e.muscleGroup || '').trim()) return false;
        }
        for (const c of COLUMNS) {
          const term = (colSearch[c.key] || '').trim().toLowerCase();
          if (!term) continue;
          const v = c.get(e);
          if (v == null) return false;
          if (!String(v).toLowerCase().includes(term)) return false;
        }
        if (!q) return true;
        return (
          e.exercise.toLowerCase().includes(q) ||
          e.nickname.toLowerCase().includes(q) ||
          e.primaryMuscles.toLowerCase().includes(q) ||
          e.secondaryMuscles.toLowerCase().includes(q) ||
          e.alternative.toLowerCase().includes(q)
        );
      });
  }, [library, search, groupFilter, showRetired, topOnly, colSearch, COLUMNS, missingFilter]);

  const sorted = useMemo(() => {
    const col = COLUMNS.find(c => c.key === sort.col);
    if (!col) return filtered;
    const arr = [...filtered];
    const dir = sort.dir === 'desc' ? -1 : 1;
    arr.sort((a, b) => {
      const av = col.get(a.e);
      const bv = col.get(b.e);
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av || '').localeCompare(String(bv || '')) * dir;
    });
    return arr;
  }, [filtered, sort, COLUMNS]);

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function handleExport() {
    const cols = [
      { header: 'Exercise', get: e => e.exercise },
      { header: 'Nickname', get: e => e.nickname || '' },
      { header: 'Type', get: e => effectiveExerciseType(e, effectiveMuscleGroup(e)) },
      { header: 'Compound / Isolation', get: e => mechanicOf(e) },
      { header: 'Muscle Group', get: e => effectiveMuscleGroup(e) },
      { header: 'Primary Muscles', get: e => e.primaryMuscles || '' },
      { header: 'Secondary Muscles', get: e => e.secondaryMuscles || '' },
      { header: 'Videos', get: e => (e.videos || []).join(', ') },
      { header: 'Alternative', get: e => e.alternative || '' },
      { header: 'Retired', get: e => (e.retired ? 'Yes' : '') },
      { header: 'Top', get: e => (e.top ? 'x' : '') },
      { header: 'Date Added', get: e => formatAddedDate(e.addedAt) },
    ];
    const rows = sorted.map(({ e }) => cols.map(c => csvCell(c.get(e))).join(','));
    const csv = [cols.map(c => c.header).join(','), ...rows].join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `exercises-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function handleParseImport() {
    setImportError('');
    try {
      const parsed = parseExerciseLibrary(importText);
      if (parsed.length === 0) {
        setImportError('No valid rows found. Check that the data has a Workout/Exercise column.');
        return;
      }
      setImportPreview(parsed);
    } catch (err) {
      setImportError(err.message || 'Parse failed');
    }
  }

  function handleConfirmImport() {
    if (!importPreview) return;
    // Import replaces the list, and the list belongs to everybody — so this is
    // a bulk delete of every exercise not in the file, for every account.
    const dropped = library.filter(e => {
      const name = String(e?.exercise || '').trim().toLowerCase();
      if (!name) return false;
      return !importPreview.some(p => String(p?.exercise || '').trim().toLowerCase() === name);
    });
    if (dropped.length > 0 && !window.confirm(
      `Replace the shared exercise list with these ${importPreview.length} exercises?\n\n`
      + `${dropped.length} exercise${dropped.length === 1 ? '' : 's'} not in the file `
      + `${dropped.length === 1 ? 'is' : 'are'} removed for EVERY account, not just yours.`,
    )) return;
    onChange(importPreview);
    setShowImport(false);
    setImportText('');
    setImportPreview(null);
    setImportError('');
  }

  async function openSheet(file) {
    if (!file) return;
    setSheetError('');
    setSheetReport(null);
    try {
      let sheets;
      if (/\.xls[xm]$/i.test(file.name)) sheets = await readXlsx(await file.arrayBuffer());
      else if (/\.(csv|tsv|txt)$/i.test(file.name)) sheets = [{ name: file.name, rows: readDelimited(await file.text()), links: {} }];
      else if (/\.xls$/i.test(file.name)) throw new Error('That’s the older .xls format. In Excel, use Save As → Excel Workbook (.xlsx) and drop that instead.');
      else throw new Error('Drop an Excel (.xlsx) or CSV file.');
      sheets = sheets.filter(x => x.rows.some(row => row.some(c => String(c).trim())));
      if (sheets.length === 0) throw new Error('That file is empty.');
      setSheetImport({ name: file.name, sheets });
    } catch (err) {
      setSheetError(err.message || 'Could not read that file.');
    }
  }
  const hasFile = ev => Array.from(ev.dataTransfer?.types || []).includes('Files');
  const dropProps = {
    onDragOver: ev => { if (hasFile(ev)) { ev.preventDefault(); setDraggingFile(true); } },
    onDragLeave: ev => { if (!ev.currentTarget.contains(ev.relatedTarget)) setDraggingFile(false); },
    onDrop: ev => {
      if (!hasFile(ev)) return;
      ev.preventDefault();
      setDraggingFile(false);
      openSheet(ev.dataTransfer.files?.[0]);
    },
  };
  const sheetUi = (
    <>
      {draggingFile && <div className={styles.dropOverlay}>Drop an Excel or CSV file to import exercises</div>}
      {sheetError && <div className={styles.errorBox} role="alert">{sheetError}</div>}
      {sheetReport && (
        <div className={styles.fillReport} role="status">
          Imported: <strong>{sheetReport.updating}</strong> updated and <strong>{sheetReport.adding}</strong> added.{' '}
          <button
            type="button"
            className={styles.undoBtn}
            onClick={() => { onChange(sheetReport.prev); setSheetReport(null); }}
            title="Put the list back exactly as it was before the import — including anything you've edited since"
          >
            Undo
          </button>
          <button className={styles.fillReportClose} onClick={() => setSheetReport(null)} aria-label="Dismiss">×</button>
        </div>
      )}
      {sheetImport && (
        <ExerciseImportModal
          fileName={sheetImport.name}
          sheets={sheetImport.sheets}
          library={library}
          guessGroup={lookupMuscleGroup}
          onClose={() => setSheetImport(null)}
          onApply={(next, counts) => {
            setSheetReport({ ...counts, prev: library });
            onChange(next);
            setSheetImport(null);
          }}
        />
      )}
    </>
  );
  const sheetButton = (
    <label className={styles.secondaryBtn} title="Or drop the file anywhere on this page. You review the changes before anything is saved.">
      Import Excel
      <input
        type="file"
        accept=".xlsx,.xlsm,.csv,.tsv"
        style={{ display: 'none' }}
        onChange={ev => { openSheet(ev.target.files?.[0]); ev.target.value = ''; }}
      />
    </label>
  );

  // The shared document is unreachable. Say so loudly: the page falls back to
  // this account's own rows, which looks identical to everything being fine,
  // and that silence is the reason a broken shared library went unnoticed once
  // already.
  const sharedBanner = sharedError ? (
    <div className={styles.errorBox}>
      <strong>These exercises aren’t reaching the shared list.</strong>{' '}
      You’re looking at this account’s own copy — exercises other people added won’t
      appear, and changes made here may not reach them.{' '}
      {sharedError?.code === 'permission-denied'
        ? 'Firestore denied access to sharedData/exerciseLibrary; the rule for that collection needs deploying (firebase deploy --only firestore:rules).'
        : `Firestore said: ${String(sharedError?.message || sharedError)}`}
    </div>
  ) : null;

  if (library.length === 0 && !showImport) {
    return (
      <div className={`${styles.section} ${styles.dropArea}`} {...dropProps}>
        {sharedBanner}
        {sheetUi}
        <div className={styles.empty}>
          <p>No exercises in the shared library yet. Add manually or import a list.</p>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button className={styles.primaryBtn} onClick={addRow}>+ Add exercise</button>
            <button className={styles.secondaryBtn} onClick={() => setShowImport(true)}>Import Exercises</button>
            {sheetButton}
          </div>
          {addModal}
          <p className={styles.hint}>
            Paste a tab- or comma-separated list with columns like <code>Workout, Primary Muscles, Secondary Muscles, Group, Insta, Insta 2…, Knickname</code>.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`${styles.section} ${styles.dropArea}`} {...dropProps}>
      {sharedBanner}
      {sheetUi}
      {addModal}
      <div className={styles.toolbar}>
        <input
          className={styles.search}
          placeholder="Search exercises, muscles…"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select className={styles.select} value={groupFilter} onChange={e => setGroupFilter(e.target.value)}>
          <option value="">All muscle groups</option>
          {muscleGroups.map(g => <option key={g} value={g}>{g}</option>)}
        </select>
        <label className={styles.checkLabel}>
          <input type="checkbox" checked={topOnly} onChange={e => setTopOnly(e.target.checked)} />
          Top only
        </label>
        <label className={styles.checkLabel} title="Searching always includes retired exercises, greyed out">
          <input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} />
          Show retired
        </label>
        <button className={styles.primaryBtn} onClick={addRow}>+ Add exercise</button>
        {sheetButton}
        <button className={styles.secondaryBtn} onClick={() => setShowImport(true)}>Re-import</button>
        <button
          className={styles.secondaryBtn}
          onClick={handleExport}
          disabled={filtered.length === 0}
          title="Download the currently shown exercises as a CSV"
        >
          Export CSV
        </button>
        {missingMuscles.length > 0 && (
          <button
            className={styles.secondaryBtn}
            onClick={fillMissingMuscles}
            disabled={fillingMuscles}
            title={`Look up the muscles worked for the ${missingMuscles.length} exercise${missingMuscles.length === 1 ? '' : 's'} with no Primary set, and fill them in. Existing values are never overwritten.`}
          >
            {fillingMuscles ? 'Looking up…' : `Fill muscles (${missingMuscles.length})`}
          </button>
        )}
      </div>

      {fillReport && (
        <div className={styles.fillReport}>
          {fillReport.error
            ? <>Couldn’t look the muscles up — {fillReport.error}. Nothing was changed.</>
            : <><strong>{fillReport.filled}</strong> filled in</>}
          {!fillReport.error && fillReport.unmatched.length > 0 && (
            <>
              {' · '}
              <strong>{fillReport.unmatched.length}</strong> with no confident match, left blank:{' '}
              <span className={styles.fillUnmatched}>{fillReport.unmatched.join(', ')}</span>
            </>
          )}
          <button className={styles.fillReportClose} onClick={() => setFillReport(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      {(missingType.length > 0 || missingGroup.length > 0) && (
        <div className={styles.gapBanner}>
          <span className={styles.gapIcon} aria-hidden="true">⚠</span>
          <div className={styles.gapBody}>
            <strong>Some exercises are running on a guess.</strong>
            <div className={styles.gapActions}>
              {missingType.length > 0 && (
                <button
                  type="button"
                  className={missingFilter === 'type' ? styles.gapBtnOn : styles.gapBtn}
                  onClick={() => toggleMissingFilter('type')}
                  aria-pressed={missingFilter === 'type'}
                  title="Show only the exercises with no Type saved"
                >
                  {missingType.length} with no Type
                </button>
              )}
              {missingGroup.length > 0 && (
                <button
                  type="button"
                  className={missingFilter === 'group' ? styles.gapBtnOn : styles.gapBtn}
                  onClick={() => toggleMissingFilter('group')}
                  aria-pressed={missingFilter === 'group'}
                  title="Show only the exercises with no Muscle Group saved"
                >
                  {missingGroup.length} with no Muscle Group
                </button>
              )}
              {missingFilter && (
                <button type="button" className={styles.gapClear} onClick={() => setMissingFilter('')}>
                  Show all again
                </button>
              )}
            </div>
            {suggestionCount > 0 && (
              <div className={styles.gapTableWrap}>
                <table className={styles.gapTable}>
                  <thead>
                    <tr><th>Exercise</th><th>Missing</th><th>Suggestion</th><th aria-label="Accept" /></tr>
                  </thead>
                  <tbody>
                    {library.flatMap((e, idx) => suggestionsFor(e).map(sg => (
                      <tr key={`${idx}-${sg.field}`}>
                        <td><strong>{e.exercise}</strong></td>
                        <td>{sg.label}</td>
                        <td>{sg.value}</td>
                        <td>
                          <button
                            type="button"
                            className={styles.suggestionBtn}
                            onClick={() => acceptSuggestion(idx, sg)}
                            aria-label={`Accept suggested ${sg.label} ${sg.value} for ${e.exercise}`}
                          >Accept</button>
                        </td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            )}
            {suggestionCount > 0 && (
              <div className={styles.gapActions}>
                {suggestionCount > 1 && (
                  <button
                    type="button"
                    className={styles.gapAccept}
                    onClick={acceptAllSuggestions}
                    title="Save the greyed-out suggestions onto their exercises. Values you set yourself are left alone."
                  >
                    Accept all {suggestionCount} suggestions
                  </button>
                )}
                {missingGroup.length > suggestableGroup.length && (
                  <span className={styles.gapNote}>
                    {missingGroup.length - suggestableGroup.length} muscle group
                    {missingGroup.length - suggestableGroup.length === 1 ? '' : 's'} can’t be
                    guessed — those need one typed in.
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {acceptReport && (
        <div className={styles.fillReport}>
          Saved <strong>{acceptReport.groupsFilled}</strong> muscle group{acceptReport.groupsFilled === 1 ? '' : 's'}
          {' and '}
          <strong>{acceptReport.typesFilled}</strong> type{acceptReport.typesFilled === 1 ? '' : 's'}.
          {' '}
          <button
            type="button"
            className={styles.undoBtn}
            onClick={() => { onChange(acceptReport.prev); setAcceptReport(null); }}
            title="Put the list back exactly as it was before the button — including anything you've edited since"
          >
            Undo
          </button>
          <button className={styles.fillReportClose} onClick={() => setAcceptReport(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      <div className={styles.count}>
        {filtered.length} of {library.length} exercise{library.length === 1 ? '' : 's'}
        {missingFilter && (
          <> · showing only those with no {missingFilter === 'type' ? 'Type' : 'Muscle Group'}</>
        )}
      </div>

      {/* What the two text weights in the table actually mean — the difference
          between a value you set and one the app is filling in for you. */}
      <div className={styles.legend}>
        <span className={styles.legendItem}>
          <span className={styles.legendSaved}>Legs</span> saved on this exercise
        </span>
        <span className={styles.legendItem}>
          <span className={styles.legendGuess}>Legs</span> grey — guessed from the name, not saved
        </span>
        <span className={styles.legendItem}>
          <span className={styles.legendSaved}>Auto (Stretching)</span> the Type column saying the same thing
        </span>
        <span className={styles.legendItem}>
          <span className={styles.legendRetired}>Bench press</span> dimmed row — retired
        </span>
      </div>

      <datalist id="exercise-known-groups">
        {KNOWN_GROUPS.map(g => <option key={g} value={g} />)}
      </datalist>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              {COLUMNS.map(c => (
                <th key={c.key} className={styles[c.cls]}>
                  {c.sortable ? (
                    <button
                      type="button"
                      className={styles.sortHeaderBtn}
                      onClick={() => toggleSort(c.key)}
                      title={`Sort by ${c.label}`}
                    >
                      <span>{c.label}</span>
                      {sortIcon(c.key)}
                    </button>
                  ) : (
                    <span>{c.label}</span>
                  )}
                </th>
              ))}
            </tr>
            <tr className={styles.colSearchRow}>
              {COLUMNS.map(c => (
                <th key={c.key}>
                  {c.searchable ? (
                    <input
                      className={styles.colSearchInput}
                      value={colSearch[c.key] || ''}
                      onChange={ev => setColSearch(prev => ({ ...prev, [c.key]: ev.target.value }))}
                      placeholder="filter…"
                      aria-label={`Filter ${c.label}`}
                    />
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ e, originalIdx }) => (
              <tr key={originalIdx} className={e.retired ? styles.retiredRow : undefined}>
                <td className={styles.nameCell}>
                  <div className={styles.exName}>
                    <button
                      type="button"
                      className={e.top ? styles.topStarBtn : styles.topStarBtnDim}
                      onClick={() => updateRow(originalIdx, 'top', !e.top)}
                      title={e.top ? 'Top exercise (click to unmark)' : 'Mark as top'}
                    >★</button>
                    <input
                      className={`${styles.cellInput} ${styles.exNameInput}`}
                      value={nameDraft?.idx === originalIdx ? nameDraft.value : e.exercise}
                      onFocus={() => setNameDraft({ idx: originalIdx, value: e.exercise || '' })}
                      onChange={ev => setNameDraft({ idx: originalIdx, value: ev.target.value })}
                      onBlur={() => commitName(originalIdx)}
                      onKeyDown={ev => {
                        if (ev.key === 'Enter') { ev.preventDefault(); ev.currentTarget.blur(); }
                        // Abandon the edit — the ref makes blur skip the commit,
                        // so the row's existing name comes back.
                        else if (ev.key === 'Escape') { cancelNameEditRef.current = true; ev.currentTarget.blur(); }
                      }}
                      placeholder="Exercise name"
                    />
                  </div>
                  <label className={styles.retiredToggle}>
                    <input
                      type="checkbox"
                      checked={!!e.retired}
                      onChange={ev => updateRow(originalIdx, 'retired', ev.target.checked)}
                    />
                    Retired
                  </label>
                  {suggestionsFor(e).map(sg => (
                    <div key={sg.field} className={styles.suggestion}>
                      <span>{sg.label}: <strong>{sg.value}</strong>?</span>
                      <button
                        type="button"
                        className={styles.suggestionBtn}
                        onClick={() => acceptSuggestion(originalIdx, sg)}
                        aria-label={`Accept ${sg.label} ${sg.value} for ${e.exercise}`}
                      >Accept</button>
                    </div>
                  ))}
                </td>
                <td className={styles.colDemo}>
                  <ExerciseDemoThumb name={e.exercise} onOpen={setDemoName} />
                </td>
                <td>
                  {/* Blank = inferred from the name (see effectiveExerciseType),
                      so the placeholder shows what the picker will actually use. */}
                  <select
                    className={styles.cellInput}
                    value={normalizeExerciseType(e.exerciseType)}
                    onChange={ev => updateRow(originalIdx, 'exerciseType', ev.target.value)}
                    title={
                      normalizeExerciseType(e.exerciseType)
                        ? undefined
                        : `Auto-detected: ${effectiveExerciseType(e, effectiveMuscleGroup(e))}`
                    }
                  >
                    <option value="">
                      {`Auto (${effectiveExerciseType(e, effectiveMuscleGroup(e))})`}
                    </option>
                    {EXERCISE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </td>
                <td>
                  <select
                    className={styles.cellInput}
                    aria-label={`Compound or isolation: ${e.exercise}`}
                    value={normalizeMechanic(e.mechanic)}
                    onChange={ev => updateRow(originalIdx, 'mechanic', ev.target.value)}
                    title="Sets the rest target on the Huberman tab: 3 min compound, 2 min isolation"
                  >
                    <option value="">
                      {mechanicOf({ ...e, mechanic: '' }) ? `Auto (${inferMechanic(e.exercise)})` : '—'}
                    </option>
                    {MECHANICS.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </td>
                <td>
                  <input
                    list="exercise-known-groups"
                    className={styles.cellInput}
                    value={e.muscleGroup || ''}
                    placeholder={lookupMuscleGroup(e.exercise) || '—'}
                    onChange={ev => updateRow(originalIdx, 'muscleGroup', ev.target.value)}
                    title={!e.muscleGroup && lookupMuscleGroup(e.exercise) ? `Auto-detected: ${lookupMuscleGroup(e.exercise)}` : undefined}
                  />
                </td>
                <td className={styles.musclesCell}>
                  <input
                    className={styles.cellInput}
                    value={e.primaryMuscles || ''}
                    onChange={ev => updateRow(originalIdx, 'primaryMuscles', ev.target.value)}
                  />
                </td>
                <td className={styles.musclesCell}>
                  <input
                    className={styles.cellInput}
                    value={e.secondaryMuscles || ''}
                    onChange={ev => updateRow(originalIdx, 'secondaryMuscles', ev.target.value)}
                  />
                </td>
                <td className={styles.videosCell}>
                  <input
                    className={styles.cellInput}
                    value={(e.videos || []).join(', ')}
                    onChange={ev => {
                      const urls = ev.target.value.split(/[,\n]/).map(s => s.trim()).filter(Boolean);
                      updateRow(originalIdx, 'videos', urls);
                    }}
                    placeholder="URLs comma-separated"
                  />
                  {e.videos.length > 0 && (
                    <div className={styles.videoLinkRow}>
                      {e.videos.map((url, vi) => (
                        <a key={vi} href={url} target="_blank" rel="noopener noreferrer" className={styles.videoLink} title={url}>
                          {videoSourceLabel(url)}
                        </a>
                      ))}
                    </div>
                  )}
                </td>
                <td className={styles.altCell}>
                  <input
                    className={styles.cellInput}
                    value={e.alternative || ''}
                    onChange={ev => updateRow(originalIdx, 'alternative', ev.target.value)}
                  />
                </td>
                <td className={styles.colAddedAt} title={e.addedAt || ''}>
                  <span className={styles.addedAtText}>
                    {e.addedAt ? formatAddedDate(e.addedAt) : '—'}
                  </span>
                </td>
                <td className={styles.colActions}>
                  <button
                    type="button"
                    className={styles.removeBtn}
                    onClick={() => removeRow(originalIdx)}
                    title="Remove this exercise"
                    aria-label="Remove exercise"
                  >×</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <div className={styles.empty}>No exercises match your filters.</div>
        )}
      </div>

      {showImport && (
        <div className={styles.modalBackdrop} onClick={() => setShowImport(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <h2>Import Exercise Library</h2>
              <button className={styles.closeBtn} onClick={() => setShowImport(false)}>×</button>
            </div>
            <p className={styles.hint}>
              Paste a tab- or comma-separated list. Columns recognized:{' '}
              <code>Workout, Primary Muscles, Secondary Muscles, Group, This Week, Last Week, Alternative, Top, Insta, Insta 2…, Knickname</code>.
              Importing replaces the shared exercise list — for every account, not
              just yours.
            </p>
            <div className={styles.fileRow}>
              <label className={styles.fileBtn}>
                Choose file…
                <input
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                  style={{ display: 'none' }}
                  onChange={e => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = ev => {
                      const text = String(ev.target?.result || '');
                      setImportText(text);
                      setImportPreview(null);
                      setImportError('');
                      try {
                        const parsed = parseExerciseLibrary(text);
                        if (parsed.length > 0) setImportPreview(parsed);
                      } catch (err) {
                        setImportError(err.message || 'Parse failed');
                      }
                    };
                    reader.onerror = () => setImportError('Could not read the file');
                    reader.readAsText(file);
                    e.target.value = '';
                  }}
                />
              </label>
              <span className={styles.fileHint}>or paste below ↓</span>
            </div>
            <textarea
              className={styles.importTextarea}
              placeholder="Paste your TSV/CSV here…"
              value={importText}
              onChange={e => { setImportText(e.target.value); setImportPreview(null); setImportError(''); }}
            />
            {importError && <div className={styles.errorBox}>{importError}</div>}
            <div className={styles.modalActions}>
              <button className={styles.secondaryBtn} onClick={handleParseImport} disabled={!importText.trim()} style={{ flex: 1 }}>
                Parse & Preview
              </button>
              {importPreview && (
                <button className={styles.primaryBtn} onClick={handleConfirmImport} style={{ flex: 1 }}>
                  Import {importPreview.length} exercise{importPreview.length === 1 ? '' : 's'}
                </button>
              )}
            </div>
            {importPreview && (
              <div className={styles.previewBox}>
                <div className={styles.previewSummary}>
                  Parsed <strong>{importPreview.length}</strong> exercises ·{' '}
                  {importPreview.filter(e => e.videos.length > 0).length} with video links ·{' '}
                  {importPreview.filter(e => e.retired).length} retired
                </div>
                <div className={styles.previewList}>
                  {importPreview.slice(0, 10).map((e, i) => (
                    <div key={i} className={styles.previewRow}>
                      <strong>{e.exercise}</strong>
                      {e.group && <span className={styles.groupBadge}>{e.group}</span>}
                      <span className={styles.dim}>{e.videos.length} video{e.videos.length === 1 ? '' : 's'}</span>
                    </div>
                  ))}
                  {importPreview.length > 10 && <div className={styles.dim}>…and {importPreview.length - 10} more</div>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {demoName && (() => {
        const row = library.find(x => x.exercise === demoName) || {};
        return (
          <div className={styles.modalBackdrop} onClick={() => setDemoName(null)}>
            <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: 440 }}>
              <div className={styles.modalHeader}>
                <h2>{demoName} — How to do it</h2>
                <button className={styles.closeBtn} onClick={() => setDemoName(null)}>×</button>
              </div>
              <ExerciseDemo name={demoName} fallbackPrimary={row.primaryMuscles} fallbackSecondary={row.secondaryMuscles} />
            </div>
          </div>
        );
      })()}
    </div>
  );
}
