import { useState } from 'react';
import { effectivePtoRanges, isPtoDay, dayKeysOfMonth } from '../utils/habitPto';
import { dayKey } from '../utils/habitOutstanding';
import styles from './PtoCalendar.module.css';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * A month of PTO: click a day to turn it on or off.
 *
 * Turning off a day synced from Rally ignores it here (`habitPtoIgnored`) and
 * leaves Rally alone; it stays outlined so it can be turned back on.
 */
export function PtoCalendar({ manual, rally, ignored, onToggle }) {
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const step = n => setMonth(m => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const today = dayKey(new Date());
  const rallyOn = effectivePtoRanges([], rally, ignored);

  return (
    <div className={styles.calendar} data-testid="pto-calendar">
      <div className={styles.head}>
        <button type="button" className={styles.nav} onClick={() => step(-1)} aria-label="Previous month">‹</button>
        <strong aria-live="polite">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
        <button type="button" className={styles.nav} onClick={() => step(1)} aria-label="Next month">›</button>
      </div>
      <div className={styles.grid}>
        {WEEKDAYS.map(d => <div key={d} className={styles.weekday}>{d}</div>)}
        {dayKeysOfMonth(month).map((key, i) => {
          const fromRally = isPtoDay(rallyOn, key);
          const on = fromRally || isPtoDay(manual, key);
          const off = !on && isPtoDay(rally, key);
          const label = new Date(month.getFullYear(), month.getMonth(), i + 1)
            .toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
          return (
            <button
              key={key}
              type="button"
              // The 1st sits under its weekday; the rest follow on.
              style={i === 0 ? { gridColumnStart: month.getDay() + 1 } : undefined}
              className={[styles.day, on && styles.on, fromRally && styles.rally, off && styles.ignored, key === today && styles.today].filter(Boolean).join(' ')}
              aria-pressed={on}
              aria-label={`${label}${fromRally ? ', PTO from Rally' : off ? ', Rally PTO, ignored' : ''}`}
              title={fromRally ? 'PTO from Rally — click to ignore it here' : off ? 'Rally PTO you’re ignoring — click to use it' : on ? 'PTO — click to turn off' : 'Click to make this a PTO day'}
              onClick={() => onToggle(key)}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      <div className={styles.legend}>
        <span><i className={`${styles.swatch} ${styles.on}`} /> PTO</span>
        <span><i className={`${styles.swatch} ${styles.on} ${styles.rally}`} /> From Rally</span>
        <span><i className={`${styles.swatch} ${styles.ignored}`} /> Rally, ignored</span>
      </div>
    </div>
  );
}
