// Shown when a spreadsheet is dropped on the Exercises tab: match its columns,
// then review what would change. Nothing is saved until the button is pressed.
import { useMemo, useState } from 'react';
import styles from './ExerciseLibrary.module.css';
import {
  IMPORT_FIELDS, applyImport, guessMapping, planImport, readTable, withMapping,
} from '../utils/exerciseImport';

const LABEL = Object.fromEntries(IMPORT_FIELDS.map(f => [f.key, f.label]));
const show = v => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v) || 'blank';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function ExerciseImportModal({ fileName, sheets, library, guessGroup, onApply, onClose }) {
  const tables = useMemo(() => sheets.map(s => readTable(s.rows)), [sheets]);
  const guesses = useMemo(() => tables.map(guessMapping), [tables]);
  // Open on the first sheet with an exercise column.
  const [sheetIdx, setSheetIdx] = useState(() => Math.max(0, guesses.findIndex(g => Object.values(g).includes('exercise'))));
  const [edited, setEdited] = useState({}); // sheet index → mapping changed by hand
  const [skip, setSkip] = useState(() => new Set());

  const table = tables[sheetIdx];
  const mapping = edited[sheetIdx] || guesses[sheetIdx];
  const hasName = Object.values(mapping).includes('exercise');
  const plan = useMemo(
    () => planImport(library, table.body, mapping, { links: sheets[sheetIdx].links, headerRow: table.headerRow, guessGroup }),
    [library, table, mapping, sheets, sheetIdx, guessGroup],
  );
  const id = name => name.trim().toLowerCase();
  const chosen = list => list.filter(x => !skip.has(id(x.name))).length;
  const adding = chosen(plan.added);
  const updating = chosen(plan.updated);
  const toggle = name => setSkip(prev => {
    const next = new Set(prev);
    if (!next.delete(id(name))) next.add(id(name));
    return next;
  });

  return (
    <div className={styles.modalBackdrop} onClick={onClose}>
      <div
        className={`${styles.modal} ${styles.importModal}`} role="dialog" aria-modal="true" aria-label="Import exercises"
        onClick={e => e.stopPropagation()}
      >
        <div className={styles.modalHeader}>
          <h2>Import {fileName}</h2>
          <button className={styles.closeBtn} onClick={onClose} aria-label="Close">×</button>
        </div>

        {sheets.length > 1 && (
          <label className={styles.importSheet}>
            Sheet
            <select className={styles.select} value={sheetIdx} onChange={e => { setSheetIdx(Number(e.target.value)); setSkip(new Set()); }}>
              {sheets.map((s, i) => <option key={i} value={i}>{s.name}</option>)}
            </select>
          </label>
        )}

        <h3 className={styles.importHeading}>Column mapping</h3>
        <div className={styles.importScroll}>
          <table className={styles.importTable}>
            <thead><tr><th>Column in your file</th><th>Example values</th><th>Goes into</th></tr></thead>
            <tbody>
              {table.columns.map(c => (
                <tr key={c.index}>
                  <td><strong>{c.header || `Column ${c.index + 1}`}</strong></td>
                  <td className={styles.importSample}>{c.samples.join(' · ') || 'Empty'}</td>
                  <td>
                    <select
                      className={styles.select}
                      aria-label={`${c.header || `Column ${c.index + 1}`} goes into`}
                      value={mapping[c.index] || ''}
                      onChange={e => setEdited(prev => ({ ...prev, [sheetIdx]: withMapping(mapping, c.index, e.target.value) }))}
                    >
                      <option value="">Don’t import</option>
                      {IMPORT_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!hasName ? (
          <div className={styles.errorBox}>Choose which column holds the exercise name to see the changes.</div>
        ) : (
          <>
            <h3 className={styles.importHeading}>Proposed changes</h3>
            <p className={styles.importSummary}>
              <strong>{plan.added.length}</strong> new · <strong>{plan.updated.length}</strong> updated ·{' '}
              <strong>{plan.unchanged}</strong> unchanged
              {plan.notInFile > 0 && <> · <strong>{plan.notInFile}</strong> not in the file, left as they are</>}
            </p>
            {(plan.updated.length > 0 || plan.added.length > 0) && (
              <div className={styles.importScroll}>
                <table className={styles.importTable}>
                  <thead><tr><th>Import</th><th>Exercise</th><th>Change</th></tr></thead>
                  <tbody>
                    {plan.updated.map(u => (
                      <tr key={u.name} className={skip.has(id(u.name)) ? styles.importSkipped : undefined}>
                        <td><input type="checkbox" checked={!skip.has(id(u.name))} onChange={() => toggle(u.name)} aria-label={`Update ${u.name}`} /></td>
                        <td><strong>{u.name}</strong></td>
                        <td>
                          {u.changes.map(c => (
                            <div key={c.field}>{LABEL[c.field]}: <span className={styles.importFrom}>{show(c.from)}</span> → <strong>{show(c.to)}</strong></div>
                          ))}
                        </td>
                      </tr>
                    ))}
                    {plan.added.map(a => (
                      <tr key={a.name} className={skip.has(id(a.name)) ? styles.importSkipped : undefined}>
                        <td><input type="checkbox" checked={!skip.has(id(a.name))} onChange={() => toggle(a.name)} aria-label={`Add ${a.name}`} /></td>
                        <td><strong>{a.name}</strong> <span className={styles.importNew}>New</span></td>
                        <td>{Object.entries(a.values).map(([f, v]) => <div key={f}>{LABEL[f]}: <strong>{show(v)}</strong></div>)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {plan.problems.length > 0 && (
              <details className={styles.importProblems}>
                <summary>{plural(plan.problems.length, 'cell or row')} can’t be used</summary>
                <ul>{plan.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
              </details>
            )}
            <p className={styles.hint}>
              Exercises are matched by name, so a renamed one shows as new. Blank cells never erase anything
              {plan.pinned > 0 && ', and values that only repeat the app’s own guess are skipped'}.
              This list is shared, so changes reach every account.
            </p>
          </>
        )}

        <div className={styles.modalActions}>
          <button className={styles.secondaryBtn} onClick={onClose}>Cancel</button>
          <button
            className={styles.primaryBtn}
            disabled={adding + updating === 0}
            onClick={() => onApply(applyImport(library, plan, skip), { adding, updating })}
          >
            {adding + updating === 0 ? 'Nothing to import'
              : [updating && `Update ${updating}`, adding && `Add ${adding}`].filter(Boolean).join(' and ').replace('and Add', 'and add')}
          </button>
        </div>
      </div>
    </div>
  );
}
