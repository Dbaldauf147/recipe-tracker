// One goal's past twelve weeks or months (click one for its days), or its past
// four weeks of days.
import { useMemo, useState } from 'react';
import { goalNumber, goalStatusText, goalValueText, isMet } from '../utils/goals';
import { addsUp, goalDays, goalPeriods, isDayCount, recentDays } from '../utils/goalPeriods';
import { parseDate } from '../utils/weekGoals';
import styles from './WeeklyGoalsPage.module.css';

const VIEWS = [['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly']];
// The view last picked, kept in this browser and used for every goal. Until one
// is picked, each goal opens on the view that suits it.
const VIEW_KEY = 'sunday-goal-history-view';
function savedView() {
  try {
    const id = localStorage.getItem(VIEW_KEY);
    return VIEWS.some(([v]) => v === id) ? id : null;
  } catch {
    return null;
  }
}
const isTick = def => def.byDay || isDayCount(def);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmt = (key, opts) => parseDate(key).toLocaleDateString('en-US', opts);
const shortDate = key => fmt(key, { month: 'short', day: 'numeric' });

function dayText(def, { value, future }) {
  if (future) return '';
  if (value == null) return '—';
  if (isTick(def)) return value > 0 ? '✓' : '·';
  return goalNumber(def, value);
}

function dayLabel(def, day) {
  const date = fmt(day.date, { weekday: 'long', month: 'long', day: 'numeric' });
  if (day.future) return `${date}: still to come`;
  if (day.value == null) return `${date}: nothing logged`;
  if (isTick(def)) return `${date}: ${day.value > 0 ? 'yes' : 'no'}`;
  return `${date}: ${dayText(def, day)}`;
}

/** `renderDay(date)`, when given, makes each day with a figure a button that
 *  shows what's behind it below the grid. */
function DayGrid({ def, days, renderDay }) {
  const [picked, setPicked] = useState(null);
  const pickedDay = renderDay && days.find(d => d.date === picked && d.value != null);
  const grid = (
    <ol className={styles.dayGrid}>
      {WEEKDAYS.map(d => <li key={d} className={styles.weekday} aria-hidden="true">{d}</li>)}
      {days.map((d, i) => {
        const className = `${styles.day} ${d.good ? styles.dayGood : ''} ${d.future ? styles.dayFuture : ''}`;
        const style = i === 0 ? { gridColumnStart: parseDate(d.date).getDay() + 1 } : undefined;
        const figures = <><span>{parseDate(d.date).getDate()}</span><strong>{dayText(def, d)}</strong></>;
        if (!renderDay || d.value == null) {
          return <li key={d.date} className={className} style={style} title={dayLabel(def, d)}>{figures}</li>;
        }
        return (
          <li key={d.date} style={style}>
            <button
              type="button"
              className={className}
              title={dayLabel(def, d)}
              aria-label={dayLabel(def, d)}
              aria-expanded={d.date === picked}
              onClick={() => setPicked(d.date === picked ? null : d.date)}
            >
              {figures}
            </button>
          </li>
        );
      })}
    </ol>
  );
  return <>{grid}{pickedDay && renderDay(pickedDay.date)}</>;
}

export function GoalHistory({ def, target, weekStart, data, renderDay }) {
  const [view, setView] = useState(() => savedView() ?? (def.byDay ? 'day' : def.monthly ? 'month' : 'week'));
  const [openKey, setOpenKey] = useState(null);
  const recent = useMemo(() => (view === 'day' ? goalDays(def, recentDays(weekStart), target, data) : []), [def, view, weekStart, target, data]);
  const periods = useMemo(() => (view === 'day' ? [] : goalPeriods(def, view, weekStart, data)), [def, view, weekStart, data]);
  const open = periods.find(p => p.key === openKey);
  const days = useMemo(() => (open ? goalDays(def, open.dates, target, data) : []), [def, open, target, data]);
  const perWeek = view === 'month' && addsUp(def);

  function pickView(id) {
    setView(id);
    setOpenKey(null);
    try { localStorage.setItem(VIEW_KEY, id); } catch { /* storage full or blocked */ }
  }

  const periodName = p => (view === 'month'
    ? fmt(p.key, { month: 'long', year: 'numeric' })
    : `${shortDate(p.dates[0])} – ${shortDate(p.dates[6])}`);

  return (
    <div className={styles.history}>
      <div className={styles.historyHead}>
        <div className={styles.viewSwitch} role="group" aria-label="Show results by">
          {VIEWS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={view === id} onClick={() => pickView(id)}>{label}</button>
          ))}
        </div>
        <span>{view === 'day' ? `${shortDate(recent[0].date)} – ${shortDate(recent[27].date)}` : `Click a ${view} to see its days.`}{perWeek ? ' Months show the average per week.' : ''}{renderDay ? ' Click a day to see its workouts.' : ''}</span>
      </div>

      {view === 'day' && <DayGrid key={recent[0].date} def={def} days={recent} renderDay={renderDay} />}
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
              <strong className={isMet(def, p.value, target) ? styles.good : ''}>{p.value == null ? '—' : goalNumber(def, p.value)}</strong>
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
          <DayGrid key={open.key} def={def} days={days} renderDay={renderDay} />
        </div>
      )}
    </div>
  );
}
