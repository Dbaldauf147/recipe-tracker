import { useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { fmtMinutes, summarizeScreenTime } from '../../lib/screenTime.js';
import styles from './ScreenTimeCard.module.css';

// Instagram usage, read-only: the same numbers as Preferences → Instagram
// Screen Time in the phone app. Tracking itself is set up on the phone, which
// writes users/{uid}/data/screenTime through /api/screen-time.

function localDateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

const dayText = (d) => `${dayLabel(d.date)}: ${d.minutes === null ? 'not tracked' : fmtMinutes(d.minutes)}`;

export function ScreenTimeCard({ uid }) {
  const [days, setDays] = useState(null); // null = still loading
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(null);

  useEffect(() => {
    if (!uid) return undefined;
    return onSnapshot(
      doc(db, 'users', uid, 'data', 'screenTime'),
      (snap) => { setDays(snap.data()?.days || {}); setFailed(false); },
      (err) => { console.error('screen time load error:', err); setFailed(true); },
    );
  }, [uid]);

  const todayKey = localDateKey();
  const s = useMemo(() => (days ? summarizeScreenTime(days, todayKey) : null), [days, todayKey]);

  if (!uid) return null;
  if (failed) return <p className={styles.note}>Couldn’t load your Instagram usage. Reload the page to try again.</p>;
  if (!s) return <p className={styles.note}>Loading…</p>;
  if (!s.trackedSince) {
    return (
      <p className={styles.note}>
        No Instagram time logged yet. Turn on tracking in the Prep Day phone app, under Preferences → Instagram Screen Time.
      </p>
    );
  }

  const max = Math.max(1, ...s.last14.map(d => d.minutes || 0));
  const shown = s.last14.find(d => d.date === picked);

  return (
    <>
      <dl className={styles.stats}>
        {[['Today', s.today], ['7-day avg', s.avg7], ['30-day avg', s.avg30]].map(([label, minutes]) => (
          <div key={label} className={styles.stat}>
            <dt>{label}</dt>
            <dd>{fmtMinutes(minutes)}</dd>
          </div>
        ))}
      </dl>
      {s.change7 !== null && (
        <p className={`${styles.trend} ${s.change7 <= 0 ? styles.better : styles.worse}`}>
          {s.change7 === 0
            ? 'Same as the week before'
            : `${Math.abs(s.change7)}% ${s.change7 < 0 ? 'less' : 'more'} than the week before`}
        </p>
      )}
      <p className={styles.readout}>{shown ? dayText(shown) : 'Last 14 days'}</p>
      <div className={styles.chart} onMouseLeave={() => setPicked(null)}>
        {s.last14.map(d => (
          <button
            key={d.date}
            type="button"
            className={styles.col}
            aria-label={dayText(d)}
            onMouseEnter={() => setPicked(d.date)}
            onFocus={() => setPicked(d.date)}
            onBlur={() => setPicked(null)}
            onClick={() => setPicked(d.date)}
          >
            <span className={styles.track}>
              {!!d.minutes && (
                <span className={styles.bar} style={{ height: `${Math.max(3, (d.minutes / max) * 100)}%` }} />
              )}
            </span>
            <span className={styles.day}>{Number(d.date.slice(8))}</span>
          </button>
        ))}
      </div>
    </>
  );
}
