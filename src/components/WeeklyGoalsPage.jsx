// The Goals page: weekly goals in four tabs. Health is worked out from what the
// app already records; the others are logged by hand or follow a habit.
//
// (GoalsPage.jsx is something else: the what-do-you-want-to-use-this-for step
// of onboarding.)
import { useState } from 'react';
import { addDays, isoDate, sundayOf } from '../utils/weekGoals';
import { GOAL_AREAS } from '../utils/lifeGoals';
import { HealthGoals } from './HealthGoals';
import { LifeGoals } from './LifeGoals';
import styles from './WeeklyGoalsPage.module.css';

const shortDate = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export function WeeklyGoalsPage({ user, onClose, showCardio }) {
  const [area, setArea] = useState('health');
  const [weekStart, setWeekStart] = useState(() => sundayOf(new Date()));
  const isThisWeek = isoDate(weekStart) === isoDate(sundayOf(new Date()));
  const range = `${shortDate(weekStart)} – ${shortDate(addDays(weekStart, 6))}`;

  return (
    <div className={styles.container}>
      <button type="button" className={styles.backBtn} onClick={onClose}>← Back</button>
      <div className={styles.header}>
        <h1 className={styles.title}>Goals</h1>
        <div className={styles.weekNav}>
          <button type="button" onClick={() => setWeekStart(d => addDays(d, -7))} aria-label="Previous week">‹</button>
          <span>{isThisWeek ? `This week · ${range}` : range}</span>
          <button type="button" onClick={() => setWeekStart(d => addDays(d, 7))} disabled={isThisWeek} aria-label="Next week">›</button>
        </div>
      </div>
      <nav className={styles.tabs} aria-label="Kinds of goals">
        {GOAL_AREAS.map(a => (
          <button key={a.key} type="button" aria-current={a.key === area ? 'page' : undefined} onClick={() => setArea(a.key)}>{a.label}</button>
        ))}
      </nav>
      {/* Hidden rather than removed, so coming back doesn't load it all again. */}
      <div hidden={area !== 'health'}>
        <HealthGoals user={user} weekStart={weekStart} showCardio={showCardio} />
      </div>
      {area !== 'health' && <LifeGoals key={area} area={area} user={user} weekStart={weekStart} />}
    </div>
  );
}
