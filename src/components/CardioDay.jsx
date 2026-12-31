import { CARDIO_GOALS, cardioRange, cardioWorkoutsOn } from '../utils/cardioGoals';
import { describeOuraWorkout } from '../utils/ouraLinks';
import { parseDate } from '../utils/weekGoals';
import { WorkoutHeartRate } from './OuraHeartRate';
import styles from './WeeklyGoalsPage.module.css';

const SKIPPED = { kind: 'Not counted: not cardio', noHeartRate: 'Not counted: no heart rate' };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : 'Workout');

/** The Oura workouts behind one day of a cardio goal. */
export function CardioDay({ date, goalKey, workouts, maxHr }) {
  const goal = CARDIO_GOALS.find(g => g.goalKey === goalKey);
  const list = cardioWorkoutsOn(workouts, date, goalKey, maxHr);
  const total = list.reduce((sum, x) => sum + x.minutes, 0);
  const day = parseDate(date).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <section className={styles.dayDetail} aria-label={`Workouts on ${day}`}>
      <h4>{day}: {total} min of {goal.label} ({cardioRange(goal, maxHr)})</h4>
      {list.length === 0 && <p>No Oura workouts this day.</p>}
      <ul>
        {list.map(({ workout, minutes, skipped }) => (
          <li key={workout.id}>
            <div className={styles.dayWorkoutHead}>
              <span>{cap(workout.name)}</span>
              <span>{skipped ? SKIPPED[skipped] : `${minutes} min ${goal.tag}`}</span>
            </div>
            <p>{describeOuraWorkout(workout)}</p>
            {workout.heartRate && <WorkoutHeartRate hr={workout.heartRate} name={workout.name} maxHr={maxHr} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
