// Top half of the Huberman tab: the targets, how the last sessions score
// against them, and each session broken down. Logic lives in utils/huberman.js.
import React, { useMemo, useState } from 'react';
import styles from './WeeklyOverload.module.css';
import {
  analyzeSessions, summarizeSessions,
  SETS_PER_EXERCISE, SESSION_MIN_SETS, SESSION_MAX_SETS, REST_SECONDS,
} from '../utils/huberman';
import { MECHANICS, inferMechanic } from '../utils/exerciseMechanic';
import { nextSetKind } from '../utils/setKind';
import { formatSeconds } from '../utils/setValue';

function fmtDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}
const clock = s => (s < 60 ? `0:${String(s).padStart(2, '0')}` : formatSeconds(s));

const TARGETS = [
  { key: 'sets', label: 'Sets per exercise', target: `${SETS_PER_EXERCISE} working sets`, unit: 'exercises' },
  { key: 'warmup', label: 'Warm-up', target: 'Before the working sets', unit: 'exercises', unknown: 'none logged' },
  { key: 'rest', label: 'Rest between sets', target: `${REST_SECONDS.Isolation / 60} min isolation · ${REST_SECONDS.Compound / 60} min compound`, unit: 'exercises', unknown: 'no rest time or tag' },
  { key: 'failure', label: 'Effort', target: 'Working sets to failure', unit: 'exercises', unknown: 'not marked' },
  { key: 'muscle', label: 'Sets per muscle group', target: `${SESSION_MIN_SETS}–${SESSION_MAX_SETS} per session`, unit: 'muscle groups' },
];
const KIND_NAME = { '': 'working set', failure: 'to failure', warmup: 'warm-up' };
const KIND_MARK = { failure: ' F', warmup: ' W' };
const BAND_TONE = { ok: 'good', under: 'bad', over: 'warn' };
const BAND_NOTE = { ok: '', under: ' · under', over: ' · over' };

function Check({ value, children, title }) {
  const tone = value == null ? 'muted' : value ? 'good' : 'bad';
  return <span className={`${styles.chip} ${styles[tone]}`} title={title}>{children}{value == null ? '' : value ? ' ✓' : ' ✗'}</span>;
}

export default function HubermanSessions({ workouts, exerciseLibrary, onSetKind, onSetMechanic }) {
  const sessions = useMemo(() => analyzeSessions(workouts, { exerciseLibrary }), [workouts, exerciseLibrary]);
  const summary = useMemo(() => summarizeSessions(sessions), [sessions]);
  // Newest session starts open; after that, whatever was clicked.
  const [toggled, setToggled] = useState({});
  const isOpen = (s, i) => toggled[s.key] ?? i === 0;

  return (
    <>
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>
          Targets{sessions.length > 0 && ` vs your last ${sessions.length} session${sessions.length === 1 ? '' : 's'}`}
        </h3>
        <div className={styles.targets}>
          {TARGETS.map(t => {
            const r = summary[t.key];
            return (
              <div key={t.key} className={styles.targetCard}>
                <div className={styles.controlLabel}>{t.label}</div>
                <div className={styles.targetText}>{t.target}</div>
                <div className={styles.targetScore}>{r.judged ? `${Math.round((r.met / r.judged) * 100)}%` : '—'}</div>
                <div className={styles.rowNote}>
                  {r.judged > 0 && `${r.met} of ${r.judged} ${t.unit}`}
                  {r.judged > 0 && r.unknown > 0 && ' · '}
                  {r.unknown > 0 && `${r.unknown} ${t.unknown}`}
                  {r.judged === 0 && r.unknown === 0 && 'Nothing to score yet'}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {sessions.length > 0 && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>Recent sessions</h3>
          <p className={styles.footnote}>
            Click a set to mark it: working → to failure (F) → warm-up (W). Warm-up sets stop counting as working sets.
          </p>
          {sessions.map((s, i) => (
            <div key={s.key} className={styles.tableWrap}>
              <div className={styles.sessionHead}>
                <button
                  type="button"
                  className={styles.nameBtn}
                  aria-expanded={isOpen(s, i)}
                  onClick={() => setToggled(prev => ({ ...prev, [s.key]: !isOpen(s, i) }))}
                >
                  {isOpen(s, i) ? '▾' : '▸'} {fmtDate(s.date)}{s.workoutType ? ` · ${s.workoutType}` : ''}
                </button>
                {s.deload && <span className={`${styles.chip} ${styles.muted}`}>Deload, not scored</span>}
                {s.muscles.map(m => (
                  <span key={m.key} className={`${styles.chip} ${styles[s.deload ? 'muted' : BAND_TONE[m.band]]}`}>
                    {m.label} {m.sets}{s.deload ? '' : BAND_NOTE[m.band]}
                  </span>
                ))}
              </div>
              {isOpen(s, i) && (
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Exercise</th><th>Type</th><th>Sets logged</th><th>Working sets</th><th>Warm-up</th><th>Rest</th><th>To failure</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.exercises.map(ex => {
                      const c = s.deload ? {} : ex.checks;
                      const guess = inferMechanic(ex.name);
                      return (
                        <tr key={ex.entryIdx}>
                          <td><strong>{ex.name}</strong></td>
                          <td>
                            <select
                              className={styles.select}
                              aria-label={`Compound or isolation: ${ex.name}`}
                              value={ex.mechanicSaved}
                              onChange={ev => onSetMechanic(ex.name, ex.group, ev.target.value)}
                            >
                              <option value="">{guess ? `Auto (${guess})` : 'Choose…'}</option>
                              {MECHANICS.map(m => <option key={m} value={m}>{m}</option>)}
                            </select>
                          </td>
                          <td>
                            <span className={styles.setBtns}>
                              {ex.sets.map(set => (
                                <button
                                  key={set.idx}
                                  type="button"
                                  className={`${styles.setBtn} ${styles[`kind_${set.kind}`] || ''}`}
                                  onClick={() => onSetKind(s.key, ex.entryIdx, set.idx, nextSetKind(set.kind))}
                                  aria-label={`${ex.name} set ${set.idx + 1}: ${set.value}, ${KIND_NAME[set.kind]}`}
                                  title={`Set ${set.idx + 1}: ${KIND_NAME[set.kind]}. Click for ${KIND_NAME[nextSetKind(set.kind)]}.`}
                                >{set.value}{KIND_MARK[set.kind] || ''}</button>
                              ))}
                            </span>
                          </td>
                          <td><Check value={c.sets}>{ex.working} of {SETS_PER_EXERCISE}</Check></td>
                          <td><Check value={c.warmup}>{ex.warmUp === 'set' ? 'Set' : ex.warmUp === 'session' ? 'Session' : 'None logged'}</Check></td>
                          <td>
                            <Check value={c.rest}>
                              {ex.rest ? clock(ex.rest) : 'Not set'}{ex.restTarget ? ` / ${clock(ex.restTarget)}` : ''}
                            </Check>
                          </td>
                          <td><Check value={c.failure}>{ex.failure ? `${ex.failure} of ${ex.working}` : 'Not marked'}</Check></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ))}
          <p className={styles.footnote}>
            Rest is the rest time set on the exercise when you logged it, not a measured wait. &ldquo;Auto&rdquo; is a guess from the
            exercise name; choosing a type saves it to the shared exercise list. Grey means the log doesn&rsquo;t say, and isn&rsquo;t scored.
          </p>
        </section>
      )}
    </>
  );
}
