import { useState, useEffect, useCallback } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts';
import { FIELDS, MARKERS, formatValue, judge, loggedYears, waistToHeight, parseEntry } from '../utils/biomarkers';
import { loadBiomarkers, saveBiomarkerYear } from '../utils/biomarkersStore';
import styles from './BiomarkersPage.module.css';

const THIS_YEAR = new Date().getFullYear();
const YEAR_CHOICES = Array.from({ length: 30 }, (_, i) => String(THIS_YEAR - i));

const LEVEL_CLASS = { optimal: styles.optimal, standard: styles.standard, off: styles.off };

function readBodyStats() {
  try { return JSON.parse(localStorage.getItem('sunday-body-stats')) || {}; } catch { return {}; }
}

function toDraft(entry) {
  return Object.fromEntries(Object.keys(FIELDS).map(f => [f, entry?.[f] != null ? String(entry[f]) : '']));
}

function EntryForm({ years, initialYear, onSave, onRemove, onCancel }) {
  const [year, setYear] = useState(initialYear);
  const [draft, setDraft] = useState(() => toDraft(years[initialYear]));
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  function changeYear(next) {
    // Keep what was typed when only the year was wrong; otherwise show the
    // year that was picked.
    if (years[next] || years[year]) setDraft(toDraft(years[next]));
    setYear(next);
    setErrors({});
    setMessage('');
  }

  async function run(action) {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (err) {
      setMessage(`Couldn’t save: ${err.message}`);
      setBusy(false);
    }
  }

  function submit(e) {
    e.preventDefault();
    const parsed = parseEntry(draft);
    setErrors(parsed.errors);
    setMessage('');
    if (Object.keys(parsed.errors).length > 0) return;
    if (Object.keys(parsed.entry).length === 0) {
      setMessage('Enter at least one result.');
      return;
    }
    run(() => onSave(year, parsed.entry));
  }

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Year</span>
        <select className={styles.input} value={year} onChange={e => changeYear(e.target.value)} disabled={busy}>
          {[...new Set([...YEAR_CHOICES, ...loggedYears(years)])].map(y => (
            <option key={y} value={y}>{y}{years[y] ? ' (logged)' : ''}</option>
          ))}
        </select>
      </label>
      <div className={styles.fields}>
        {Object.entries(FIELDS).map(([key, f]) => (
          <label key={key} className={styles.field}>
            <span className={styles.fieldLabel}>{f.label} <span className={styles.unit}>{f.unit}</span></span>
            <input
              className={`${styles.input}${errors[key] ? ` ${styles.inputError}` : ''}`}
              type="text"
              inputMode="decimal"
              value={draft[key]}
              aria-invalid={!!errors[key]}
              onChange={e => setDraft(d => ({ ...d, [key]: e.target.value }))}
              disabled={busy}
            />
            {errors[key] && <span className={styles.error}>{errors[key]}</span>}
          </label>
        ))}
      </div>
      <p className={styles.help}>Leave anything you didn’t measure blank. You can come back and add it.</p>
      {message && <p className={styles.error} role="alert">{message}</p>}
      <div className={styles.actions}>
        <button type="submit" className={styles.primaryBtn} disabled={busy}>{busy ? 'Saving…' : `Save ${year}`}</button>
        <button type="button" className={styles.btn} onClick={onCancel} disabled={busy}>Cancel</button>
        {years[year] && (
          <button
            type="button"
            className={styles.removeBtn}
            disabled={busy}
            onClick={() => { if (window.confirm(`Delete all of your ${year} results?`)) run(() => onRemove(year)); }}
          >
            Delete {year}
          </button>
        )}
      </div>
    </form>
  );
}

const GOAL_COLOR = { standard: 'var(--color-secondary)', optimal: 'var(--color-success)' };

function Trend({ marker, years, logged }) {
  const data = [...logged].reverse()
    .filter(y => formatValue(marker, years[y]))
    .map(y => ({ year: y, ...years[y] }));
  if (data.length === 0) return null;
  const shared = marker.goals.standard.length === 0;
  return (
    <div className={styles.trend}>
      <h3 className={styles.trendTitle}>{marker.label} <span className={styles.unit}>{marker.unit}</span></h3>
      <p className={styles.goalKey}>
        {!shared && <span><i style={{ borderColor: GOAL_COLOR.standard }} />Standard: {marker.standard.toLowerCase()}</span>}
        <span><i style={{ borderColor: GOAL_COLOR.optimal }} />{shared ? 'Goal' : 'Optimal'}: {marker.optimal.toLowerCase()}</span>
      </p>
      <ResponsiveContainer width="100%" height={180}>
        <LineChart data={data} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border-light)" vertical={false} />
          <XAxis dataKey="year" tick={{ fontSize: 11 }} padding={{ left: 12, right: 12 }} />
          <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11 }} />
          <Tooltip />
          {Object.entries(marker.goals).flatMap(([kind, values]) => values.map(v => (
            <ReferenceLine key={`${kind}-${v}`} y={v} stroke={GOAL_COLOR[kind]} strokeDasharray="5 4" strokeWidth={1.5} ifOverflow="extendDomain" />
          )))}
          {marker.fields.map((f, i) => (
            <Line key={f} dataKey={f} name={FIELDS[f].label} type="linear" strokeWidth={2} dot={{ r: 3 }}
              stroke={i === 0 ? 'var(--color-accent)' : 'var(--color-text-muted)'} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function BiomarkersPage({ user, onClose }) {
  const uid = user?.uid;
  const [years, setYears] = useState(null); // null until loaded
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState(null); // the year the form opened on
  const [bodyStats] = useState(readBodyStats);

  const load = useCallback(() => loadBiomarkers(uid).then(
    loaded => { setYears(loaded); setLoadError(''); },
    err => setLoadError(err.message),
  ), [uid]);
  useEffect(() => { load(); }, [load]);

  async function save(year, entry) {
    await saveBiomarkerYear(uid, year, entry);
    setYears(prev => {
      const next = { ...prev };
      if (entry) next[year] = entry;
      else delete next[year];
      return next;
    });
    setEditing(null);
  }

  const logged = loggedYears(years);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <button className={styles.btn} onClick={onClose}>← Back</button>
        <h2 className={styles.title}>Biomarkers</h2>
        {years && !editing && (
          <button className={styles.primaryBtn} onClick={() => setEditing(String(THIS_YEAR))}>
            {years[THIS_YEAR] ? `Edit ${THIS_YEAR}` : `Log ${THIS_YEAR}`}
          </button>
        )}
      </div>

      {loadError && (
        <div className={styles.loadError} role="alert">
          Couldn’t load your results: {loadError}
          <button className={styles.btn} onClick={load}>Retry</button>
        </div>
      )}
      {!years && !loadError && <p className={styles.help}>Loading…</p>}

      {years && editing && (
        <EntryForm
          key={editing}
          years={years}
          initialYear={editing}
          onSave={save}
          onRemove={year => save(year, null)}
          onCancel={() => setEditing(null)}
        />
      )}

      {years && (
        <>
          <div className={styles.trends}>
            {MARKERS.map(marker => <Trend key={marker.key} marker={marker} years={years} logged={logged} />)}
          </div>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Year</th>
                  {MARKERS.map(marker => (
                    <th key={marker.key} scope="col">{marker.label}<span className={styles.sub}>{marker.unit}</span></th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className={styles.targetRow}>
                  <th scope="row">Standard target</th>
                  {MARKERS.map(marker => <td key={marker.key}>{marker.standard}</td>)}
                </tr>
                <tr className={styles.targetRow}>
                  <th scope="row">Casey Means optimal</th>
                  {MARKERS.map(marker => (
                    <td key={marker.key}>{marker.optimal}{marker.optimalNote && <span className={styles.sub}>{marker.optimalNote}</span>}</td>
                  ))}
                </tr>
                {logged.map(y => (
                  <tr key={y}>
                    <th scope="row">
                      <button className={styles.yearBtn} onClick={() => setEditing(y)} title={`Edit ${y}`}>{y}</button>
                    </th>
                    {MARKERS.map(marker => {
                      const verdict = judge(marker, years[y]);
                      if (!verdict) return <td key={marker.key} className={styles.empty}>–</td>;
                      const ratio = marker.key === 'waist' ? waistToHeight(years[y].waist, bodyStats) : null;
                      return (
                        <td key={marker.key}>
                          <span className={styles.value}>{formatValue(marker, years[y])}</span>
                          <span className={`${styles.verdict} ${LEVEL_CLASS[verdict.level]}`}>{verdict.label}</span>
                          {ratio != null && <span className={styles.sub}>{ratio.toFixed(2)} of height</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={styles.help}>
            {logged.length === 0
              ? 'Nothing logged yet. Each year you log becomes a row here.'
              : 'Select a year to edit it.'}
            {' '}Targets are for men.
          </p>
        </>
      )}
    </div>
  );
}
