import { useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { summarizeClicks } from '../utils/clickStats.js';
import { todayKey } from '../utils/localDate.js';
import { flushClicks } from '../utils/trackClicks.js';
import card from './ScreenTimeCard.module.css';
import styles from './ClicksCard.module.css';

// Clicks per day, website and phone app together. Counted by trackClicks.js
// here and services/trackClicks.ts in the phone app.

const fmt = (n) => (n === null ? '—' : n.toLocaleString('en-US'));

function dayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

const dayText = (d) => (d.total === null
  ? `${dayLabel(d.date)}: not counted yet`
  : `${dayLabel(d.date)}: ${fmt(d.total)} ${d.total === 1 ? 'click' : 'clicks'}`);

export function ClicksCard({ uid }) {
  const [days, setDays] = useState(null); // null = still loading
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(null);

  useEffect(() => {
    if (!uid) return undefined;
    flushClicks(); // so today's number includes the last few seconds
    return onSnapshot(
      doc(db, 'users', uid, 'data', 'clicks'),
      (snap) => { setDays(snap.data()?.days || {}); setFailed(false); },
      (err) => { console.error('clicks load error:', err); setFailed(true); },
    );
  }, [uid]);

  const today = todayKey();
  const s = useMemo(() => (days ? summarizeClicks(days, today) : null), [days, today]);

  if (!uid) return null;
  if (failed) return <p className={card.note}>Couldn’t load your clicks. Reload the page to try again.</p>;
  if (!s) return <p className={card.note}>Loading…</p>;
  if (!s.trackedSince) return <p className={card.note}>No clicks counted yet. They show up here as you use Prep Day.</p>;

  const max = Math.max(1, ...s.last14.map(d => d.total || 0));
  const shown = s.last14.find(d => d.date === picked) || s.last14[13];

  return (
    <>
      <dl className={card.stats}>
        {[['Today', s.today], ['7-day avg', s.avg7], ['30-day avg', s.avg30]].map(([label, n]) => (
          <div key={label} className={card.stat}>
            <dt>{label}</dt>
            <dd>{fmt(n)}</dd>
          </div>
        ))}
      </dl>
      <div className={styles.readout}>
        <span>{dayText(shown)}</span>
        <span className={styles.key}><i className={styles.web} />Website {fmt(shown.web)}</span>
        <span className={styles.key}><i className={styles.app} />Phone app {fmt(shown.app)}</span>
      </div>
      <div className={card.chart} onMouseLeave={() => setPicked(null)}>
        {s.last14.map(d => (
          <button
            key={d.date}
            type="button"
            className={card.col}
            aria-label={`${dayText(d)}${d.total ? `, website ${d.web}, phone app ${d.app}` : ''}`}
            onMouseEnter={() => setPicked(d.date)}
            onFocus={() => setPicked(d.date)}
            onBlur={() => setPicked(null)}
            onClick={() => setPicked(d.date)}
          >
            <span className={card.track}>
              {!!d.total && (
                <span className={styles.stack} style={{ height: `${Math.max(3, (d.total / max) * 100)}%` }}>
                  {!!d.app && <span className={styles.app} style={{ flexGrow: d.app }} />}
                  {!!d.web && <span className={styles.web} style={{ flexGrow: d.web }} />}
                </span>
              )}
            </span>
            <span className={card.day}>{Number(d.date.slice(8))}</span>
          </button>
        ))}
      </div>
    </>
  );
}
