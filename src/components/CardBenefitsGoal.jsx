// The Finance tab's yearly goal: use every Chase card benefit. Read live from
// Wealth Architect's Card Promotions page, so a benefit added there counts here.
import { useEffect, useState } from 'react';
import { auth } from '../firebase';
import { benefitYear, cardBenefitGoal } from '../utils/cardBenefits';
import { isoDate } from '../utils/weekGoals';
import styles from './WeeklyGoalsPage.module.css';

const WEALTH = 'https://wealth-architect-delta.vercel.app/#promos';

async function loadBenefits(year, signal) {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(`/api/card-benefits?year=${year}&today=${isoDate(new Date())}`, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (!res.ok) throw new Error(`Card benefits answered ${res.status}`);
  return (await res.json()).benefits;
}

/** Keyed by year where it's used, so each year starts from loading. */
function YearOfBenefits({ year }) {
  const [benefits, setBenefits] = useState(null); // null while loading
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    loadBenefits(year, ctrl.signal).then(setBenefits).catch(err => {
      if (ctrl.signal.aborted) return;
      console.warn('Could not load card benefits from Wealth Architect', err);
      setFailed(true);
    });
    return () => ctrl.abort();
  }, [year, attempt]);

  const wealth = <a href={WEALTH} target="_blank" rel="noreferrer">Wealth Architect</a>;
  if (failed) {
    return (
      <div className={styles.notice} role="alert">
        Couldn’t get your card benefits from Wealth Architect. <button type="button" className={styles.plainBtn} onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>Try again</button>
      </div>
    );
  }
  if (!benefits) return <p className={styles.loadingNote} role="status">Getting your card benefits from Wealth Architect…</p>;
  const goal = cardBenefitGoal(benefits);
  if (!goal) return <p className={styles.loadingNote}>No Chase card benefits for {year}. Add them on the Card Promotions page in {wealth}.</p>;

  return (
    <section className={styles.yearCard} aria-label={`${year} Chase card benefits`}>
      <p className={styles.yearHead}><strong>{goal.pct}%</strong> of your {year} Chase card benefits used</p>
      <div className={styles.yearTrack} role="img" aria-label={`${goal.pct}% used`}>
        <div className={`${styles.fill} ${goal.pct === 100 ? styles.fillMet : ''}`} style={{ width: `${goal.pct}%` }} />
      </div>
      <p className={styles.yearNote}>
        {goal.complete} of {goal.count} done for the year. From {wealth}, where you tick them off and add new ones.
      </p>
      <ul className={styles.benefits}>
        {goal.items.map(b => (
          <li key={b.id}>
            <span className={b.done ? styles.statusMet : styles.muted} role="img" aria-label={b.done ? 'Used' : 'Not used yet'}>{b.done ? '✓' : '○'}</span>
            <span>{b.name}<span className={styles.count}>{b.note}</span></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function CardBenefitsGoal({ weekStart }) {
  const year = benefitYear(weekStart, isoDate(new Date()));
  return (
    <>
      <h2 className={styles.sectionTitle}>Card benefits</h2>
      <YearOfBenefits key={year} year={year} />
    </>
  );
}
