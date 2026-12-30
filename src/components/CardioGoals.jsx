import { CARDIO_GOALS, CARDIO_NOTES, bpmRange, percentRange } from '../utils/cardioGoals';
import { useMaxHeartRate } from '../hooks/useMaxHeartRate';
import styles from './CardioGoals.module.css';

/** Cardio section of the Goals page. */
export function CardioGoals({ user }) {
  const maxHr = useMaxHeartRate(user);
  return (
    <section className={styles.card} aria-labelledby="cardio-goals-title">
      <h3 id="cardio-goals-title" className={styles.title}>Cardio Goals</h3>
      <p className={styles.sub}>
        {maxHr.value
          ? `Heart rates use your max of ${maxHr.value} bpm${maxHr.own ? '' : ', estimated from your age'}. You can change it on the Oura page.`
          : 'Add your age or max heart rate to see these as beats per minute.'}
      </p>
      <div className={styles.grid}>
        {CARDIO_GOALS.map(g => {
          const bpm = bpmRange(g, maxHr.value);
          return (
            <article key={g.key} className={styles.goal}>
              <h4 className={styles.name}>{g.title}</h4>
              <div className={styles.tag}>{g.tag}</div>
              <dl className={styles.targets}>
                <div>
                  <dt>Duration</dt>
                  <dd>{g.duration}</dd>
                  {g.durationNote && <dd className={styles.small}>{g.durationNote}</dd>}
                </div>
                <div>
                  <dt>Heart rate</dt>
                  <dd>{bpm || percentRange(g)}</dd>
                  <dd className={styles.small}>{bpm ? `${percentRange(g)} of max` : 'of max'}</dd>
                </div>
              </dl>
              <p><strong>Feels like:</strong> {g.feel}</p>
              <p><strong>Why:</strong> {g.why}</p>
              <p><strong>Examples:</strong> {g.examples}</p>
            </article>
          );
        })}
      </div>
      <ul className={styles.notes}>
        {CARDIO_NOTES.map(n => <li key={n.label}><strong>{n.label}:</strong> {n.text}</li>)}
      </ul>
    </section>
  );
}
