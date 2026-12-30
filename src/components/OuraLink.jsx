import { useState, useEffect, useRef } from 'react';
import { fetchOuraRecent, loadOuraWorkouts } from '../utils/ouraClient';
import { ouraWorkoutsOn, mergeOuraWorkouts, daysToFetch } from '../utils/ouraLinks';
import { useMaxHeartRate } from '../hooks/useMaxHeartRate';
import { WorkoutHeartRate } from './OuraHeartRate';
import styles from './OuraLink.module.css';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : 'Workout');
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const dayLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', {
  weekday: 'short', month: 'short', day: 'numeric',
  ...(d.slice(0, 4) !== todayKey().slice(0, 4) ? { year: 'numeric' } : {}),
});

function describe(w) {
  const mins = Math.round((Date.parse(w.end) - Date.parse(w.start)) / 60000);
  return [
    w.start && fmtTime(w.start),
    mins > 0 && `${mins} min`,
    w.calories != null && `${w.calories} cal`,
    w.heartRate ? `${w.heartRate.avg} bpm avg` : 'no heart rate',
  ].filter(Boolean).join(' · ');
}

/** The heart on a cardio row: outlined until it's linked. */
export function OuraLinkButton({ exercise, linked, onClick }) {
  const label = linked ? `See heart rate zones for ${exercise}` : `Link ${exercise} to an Oura workout`;
  return (
    <button type="button" className={`${styles.heart} ${linked ? styles.heartOn : ''}`} onClick={onClick} title={label} aria-label={label}>
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
        <path d="M12 20.5s-8-4.9-8-10.6A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8 2.9c0 5.7-8 10.6-8 10.6z"
          fill={linked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/**
 * The exercise popup's Heart rate tab: pick which Oura workout a session was,
 * then see its zones. `dates` are the days this exercise was logged, newest
 * first; `links` is what useOuraLinks returns.
 */
export function OuraLinkPanel({ user, exercise, dates, initialDate, links }) {
  const [date, setDate] = useState(initialDate);
  const [workouts, setWorkouts] = useState(null); // null until the stored ones are read
  const [checked, setChecked] = useState({ date: null, status: 'ok' }); // status: ok | disconnected | needsPermission | error
  const [saveError, setSaveError] = useState('');
  const [choosing, setChoosing] = useState(false);
  const maxHr = useMaxHeartRate(user);
  const storedRef = useRef(null);

  // What's stored first, then Oura itself when the day may have something new.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let status = 'ok';
      if (!storedRef.current) {
        try { storedRef.current = await loadOuraWorkouts(user.uid); } catch { status = 'error'; }
      }
      const known = storedRef.current || [];
      if (cancelled) return;
      setWorkouts(known);
      const days = daysToFetch(date, todayKey(), ouraWorkoutsOn(known, date).length > 0);
      if (days) {
        try {
          const recent = await fetchOuraRecent(user, days, { heartRate: true });
          if (cancelled) return;
          const all = mergeOuraWorkouts(known, recent.workouts);
          if (storedRef.current) storedRef.current = all;
          setWorkouts(all);
          const hr = recent.heartRateStatus;
          if (!recent.connected) status = 'disconnected';
          else if (hr === 'needsPermission' || hr === 'error') status = hr;
        } catch { status = 'error'; }
      }
      if (!cancelled) setChecked({ date, status });
    })();
    return () => { cancelled = true; };
  }, [user, date]);

  async function choose(id) {
    setSaveError('');
    setChoosing(false);
    try { await links.setLink(date, exercise, id); } catch { setSaveError('That didn’t save. Please try again.'); }
  }

  const loading = checked.date !== date;
  const status = loading ? 'ok' : checked.status;
  const linkedId = links.linkFor(date, exercise);
  const sameDay = ouraWorkoutsOn(workouts, date);
  const linked = linkedId ? (workouts || []).find(w => w.id === linkedId) : null;
  const showList = !linkedId || choosing || (!linked && !loading);

  return (
    <div>
      <label className={styles.session}>
        Session
        <select value={date} onChange={e => { setDate(e.target.value); setChoosing(false); setSaveError(''); }}>
          {dates.map(d => (
            <option key={d} value={d}>{dayLabel(d)}{links.linkFor(d, exercise) ? ' (linked)' : ''}</option>
          ))}
        </select>
      </label>

      {linked && !choosing && (
        <>
          <div className={styles.linkedName}>{cap(linked.name)}</div>
          <div className={styles.meta}>{describe(linked)}</div>
          {linked.heartRate
            ? <WorkoutHeartRate hr={linked.heartRate} name={exercise} maxHr={maxHr.value} />
            : !loading && status === 'ok' && <p className={styles.note}>Oura has no heart rate for this workout.</p>}
          {linked.heartRate && !maxHr.value && (
            <p className={styles.note}>To see zones, enter your max heart rate on the Oura page, under Heart rate trends.</p>
          )}
          <div className={styles.actions}>
            <button type="button" onClick={() => setChoosing(true)}>Change</button>
            <button type="button" onClick={() => choose(null)}>Unlink</button>
          </div>
        </>
      )}

      {showList && sameDay.length > 0 && (
        <>
          <p className={styles.note}>Which Oura workout was this?</p>
          <ul className={styles.list}>
            {sameDay.map(w => (
              <li key={w.id}>
                <button type="button" className={styles.option} aria-pressed={w.id === linkedId} onClick={() => choose(w.id)}>
                  <strong>{cap(w.name)}</strong>
                  <span className={styles.meta}>{describe(w)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {loading && <p className={styles.note} role="status">Checking Oura…</p>}
      {!loading && showList && sameDay.length === 0 && status === 'ok' && (
        <p className={styles.note}>
          No Oura workouts found for {dayLabel(date)}. If you just finished, open the Oura app so your ring can sync, then try
          again. For older workouts, use Load full history on the Oura page.
        </p>
      )}
      {status === 'disconnected' && <p className={styles.note}>Oura isn’t connected. Connect it again on the Oura page.</p>}
      {status === 'needsPermission' && <p className={styles.note}>Prep Day needs permission to read heart rate. On the Oura page, click Allow heart rate.</p>}
      {status === 'error' && <p className={styles.error}>Couldn’t load everything from Oura. Close this window and try again.</p>}
      {saveError && <p className={styles.error} role="alert">{saveError}</p>}
    </div>
  );
}
