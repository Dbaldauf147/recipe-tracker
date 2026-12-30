// One goal's past ten weeks or months. Click one for its days.
import { useMemo, useState } from 'react';
import { goalStatusText, goalValueText, isMet } from '../utils/goals';
import { goalDays, goalPeriods, isDayCount } from '../utils/goalPeriods';
import { parseDate } from '../utils/weekGoals';
import styles from './WeeklyGoalsPage.module.css';

const VIEWS = [['week', 'Weekly'], ['month', 'Monthly']];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmt = (key, opts) => parseDate(key).toLocaleDateString('en-US', opts);
const shortDate = key => fmt(key, { month: 'short', day: 'numeric' });

function dayText(def, { value, future }) {
  if (future) return '';
  if (value == null) return '—';
  if (isDayCount(def)) return value > 0 ? '✓' : '·';
  return `${value}${def.unit === '%' ? '%' : ''}`;
}

function dayLabel(def, day) {
  const date = fmt(day.date, { weekday: 'long', month: 'long', day: 'numeric' });
  if (day.future) return `${date}: still to come`;
  if (day.value == null) return `${date}: nothing logged`;
  if (isDayCount(def)) return `${date}: ${day.value > 0 ? 'yes' : 'no'}`;
  return `${date}: ${dayText(def, day)}`;
}

export function GoalHistory({ def, target, weekStart, data }) {
  const [view, setView] = useState('week');
  const [openKey, setOpenKey] = useState(null);
  const periods = useMemo(() => goalPeriods(def, view, weekStart, data), [def, view, weekStart, data]);
  const open = periods.find(p => p.key === openKey);
  const days = useMemo(() => (open ? goalDays(def, open.dates, target, data) : []), [def, open, target, data]);
  const pct = def.unit === '%' ? '%' : '';
  const perWeek = view === 'month' && (isDayCount(def) || def.kind === 'max');

  const periodName = p => (view === 'month'
    ? fmt(p.key, { month: 'long', year: 'numeric' })
    : `${shortDate(p.dates[0])} – ${shortDate(p.dates[6])}`);

  return (
    <div className={styles.history}>
      <div className={styles.historyHead}>
        <div className={styles.viewSwitch} role="group" aria-label="Show results by">
          {VIEWS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={view === id} onClick={() => { setView(id); setOpenKey(null); }}>{label}</button>
          ))}
        </div>
        <span>Click a {view} to see its days.{perWeek ? ' Months show the average per week.' : ''}</span>
      </div>

      <ol className={styles.weeks}>
        {periods.map(p => (
          <li key={p.key}>
            <button
              type="button"
              aria-expanded={p.key === openKey}
              aria-label={`${periodName(p)}: ${p.value == null ? 'nothing logged' : goalValueText(def, p.value, target)}`}
              onClick={() => setOpenKey(p.key === openKey ? null : p.key)}
            >
              <span>{view === 'month' ? fmt(p.key, { month: 'short' }) : shortDate(p.key)}</span>
              <strong className={isMet(def, p.value, target) ? styles.good : ''}>{p.value == null ? '—' : `${p.value}${pct}`}</strong>
            </button>
          </li>
        ))}
      </ol>

      {open && (
        <div className={styles.days}>
          <p>
            <strong>{periodName(open)}</strong>{' '}
            {open.value == null
              ? goalStatusText({ def, actual: null })
              : `${goalValueText(def, open.value, target)}${perWeek ? ', average per week' : ''}`}
          </p>
          <ol className={styles.dayGrid}>
            {WEEKDAYS.map(d => <li key={d} className={styles.weekday} aria-hidden="true">{d}</li>)}
            {days.map((d, i) => (
              <li
                key={d.date}
                className={`${styles.day} ${d.good ? styles.dayGood : ''} ${d.future ? styles.dayFuture : ''}`}
                style={i === 0 ? { gridColumnStart: parseDate(d.date).getDay() + 1 } : undefined}
                title={dayLabel(def, d)}
              >
                <span>{parseDate(d.date).getDate()}</span>
                <strong>{dayText(def, d)}</strong>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
