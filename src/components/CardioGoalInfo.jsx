import { CARDIO_GOALS, CARDIO_NOTES, cardioRange, percentRange } from '../utils/cardioGoals';
import styles from './WeeklyGoalsPage.module.css';

/** What a cardio goal is and how to do it, inside its opened row. Nothing for
 *  the other goals. */
export function CardioGoalInfo({ goalKey, maxHr }) {
  const g = CARDIO_GOALS.find(x => x.goalKey === goalKey);
  if (!g) return null;
  const basis = maxHr.value
    ? `${percentRange(g)} of your max of ${maxHr.value} bpm${maxHr.own ? '' : ', estimated from your age'}. You can change it on the Oura page.`
    : 'Add your age or max heart rate to count your minutes.';
  const rows = [
    ['Session', `${g.title}, ${g.duration}${g.durationNote ? ` ${g.durationNote}` : ''}`],
    ['Heart rate', `${cardioRange(g, maxHr.value)}${maxHr.value ? ', ' : '. '}${basis}`],
    ['Feels like', g.feel],
    ['Why', g.why],
    ['Examples', g.examples],
    ...CARDIO_NOTES.filter(n => !n.only || n.only === g.key).map(n => [n.label, n.text]),
  ];
  return (
    <dl className={styles.cardioInfo}>
      {rows.map(([label, text]) => [<dt key={label}>{label}</dt>, <dd key={`${label}-text`}>{text}</dd>])}
    </dl>
  );
}
