import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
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

/** Pick which Oura workout an exercise was, then see its zones. */
export function OuraLinkDialog({ user, date, exercise, linkedId, onLink, onClose }) {
  const [workouts, setWorkouts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('ok'); // ok | disconnected | needsPermission | error
  const [saveError, setSaveError] = useState('');
  const [choosing, setChoosing] = useState(false);
  const maxHr = useMaxHeartRate(user);
  const cardRef = useRef(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });

  // What's stored first, then Oura itself when the day may have something new.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let known = [];
      try {
        known = await loadOuraWorkouts(user.uid);
      } catch { if (!cancelled) setStatus('error'); }
      if (cancelled) return;
      setWorkouts(known);
      const days = daysToFetch(date, todayKey(), ouraWorkoutsOn(known, date).length > 0);
      if (days) {
        try {
          const recent = await fetchOuraRecent(user, days, { heartRate: true });
          if (cancelled) return;
          setWorkouts(mergeOuraWorkouts(known, recent.workouts));
          const hr = recent.heartRateStatus;
          setStatus(!recent.connected ? 'disconnected' : hr === 'needsPermission' ? hr : hr === 'error' ? hr : 'ok');
        } catch { if (!cancelled) setStatus('error'); }
      }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [user, date]);

  useEffect(() => {
    const opener = document.activeElement;
    cardRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); opener?.focus?.(); };
  }, []);

  async function choose(id) {
    setSaveError('');
    setChoosing(false);
    try { await onLink(id); } catch { setSaveError('That didn’t save. Please try again.'); }
  }

  const sameDay = ouraWorkoutsOn(workouts, date);
  const linked = linkedId ? workouts.find(w => w.id === linkedId) : null;
  const day = new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const showList = !linkedId || choosing || (!linked && !loading);

  return createPortal(
    <div className={styles.overlay} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.card} ref={cardRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Oura heart rate for ${exercise}`}>
        <div className={styles.header}>
          <div>
            <h3 className={styles.title}>{exercise}</h3>
            <div className={styles.meta}>{day}</div>
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close">×</button>
        </div>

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
            No Oura workouts found for {day}. If you just finished, open the Oura app so your ring can sync, then try
            again. For older workouts, use Load full history on the Oura page.
          </p>
        )}
        {status === 'disconnected' && <p className={styles.note}>Oura isn’t connected. Connect it again on the Oura page.</p>}
        {status === 'needsPermission' && <p className={styles.note}>Prep Day needs permission to read heart rate. On the Oura page, click Allow heart rate.</p>}
        {status === 'error' && <p className={styles.error}>Couldn’t load everything from Oura. Close this and try again.</p>}
        {saveError && <p className={styles.error} role="alert">{saveError}</p>}
      </div>
    </div>,
    document.body,
  );
}
