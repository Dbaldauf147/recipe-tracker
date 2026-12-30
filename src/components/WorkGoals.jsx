// The Work tab of the Goals page: the year's sales target, the weekly targets and
// the pipeline targets, read live from Prospect Tracker. Nothing is kept here, and
// targets are changed there.
import { useEffect, useMemo, useState } from 'react';
import { auth } from '../firebase';
import { TREND_MONTHS, TREND_WEEKS, goalNumber, isMet, summarizeGoals } from '../utils/goals';
import { addDays, isoDate } from '../utils/weekGoals';
import { dollars, kpiText, workWeekly, workYear } from '../utils/workGoals';
import { GoalsTable } from './GoalsTable';
import styles from './WeeklyGoalsPage.module.css';

const TRACKER = 'https://prospect-tracker-ashen.vercel.app';

const shortDate = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const TrackerLink = ({ children }) => <a href={TRACKER} target="_blank" rel="noreferrer">{children}</a>;

async function loadSummary(signal) {
  const token = await auth.currentUser?.getIdToken();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const res = await fetch(`${TRACKER}/api/goals-summary?tz=${encodeURIComponent(tz)}`, {
    headers: { Authorization: `Bearer ${token}` }, signal,
  });
  if (!res.ok) throw Object.assign(new Error(`Prospect Tracker answered ${res.status}`), { status: res.status });
  return res.json();
}

function YearTarget({ year }) {
  const pace = Math.min(100, year.pacePct ?? 0);
  return (
    <section className={styles.yearCard} aria-label={`${year.year} sales target`}>
      <p className={styles.yearHead}><strong>{year.pct}%</strong> of your {year.year} target</p>
      <div className={styles.yearTrack} role="img" aria-label={`${year.pct}% sold${year.pacePct == null ? '' : `; an even pace would be ${year.pacePct}% by today`}`}>
        <div className={`${styles.fill} ${year.pct >= 100 || year.ahead >= 0 ? styles.fillMet : ''}`} style={{ width: `${Math.min(100, year.pct)}%` }} />
        {year.pacePct != null && <span className={styles.paceMark} style={{ left: `${pace}%` }} />}
      </div>
      <p className={styles.yearNote}>
        {dollars(year.sold)} sold of {dollars(year.target)}
        {year.deals != null && ` across ${year.deals} deal${year.deals === 1 ? '' : 's'}`}.
        {year.ahead != null && ` That’s ${dollars(Math.abs(year.ahead))} ${year.ahead >= 0 ? 'ahead of' : 'behind'} an even pace, marked on the bar.`}
      </p>
      <dl className={styles.yearStats}>
        <div><dt>Left to sell</dt><dd>{dollars(year.left)}</dd></div>
        {year.projected != null && (
          <div>
            <dt>Projected for the year</dt>
            <dd>{year.projectedPct}% <span>{dollars(year.projected)}{year.committed > 0 ? `, with ${dollars(year.committed)} in contracting or out for signature` : ''}</span></dd>
          </div>
        )}
      </dl>
    </section>
  );
}

export function WorkGoals({ weekStart }) {
  const [summary, setSummary] = useState(null);
  const [failed, setFailed] = useState(null); // the error, or null
  const [attempt, setAttempt] = useState(0);
  const [openKey, setOpenKey] = useState(null);

  useEffect(() => {
    const ctrl = new AbortController();
    loadSummary(ctrl.signal).then(setSummary).catch(err => {
      if (ctrl.signal.aborted) return;
      console.warn('Could not load Prospect Tracker goals', err);
      setFailed(err);
    });
    return () => ctrl.abort();
  }, [attempt]);

  const todayKey = isoDate(new Date());
  const { defs, data, targets, unset } = useMemo(() => workWeekly(summary, todayKey), [summary, todayKey]);
  const week = useMemo(() => summarizeGoals(weekStart, data, targets, defs), [weekStart, data, targets, defs]);

  if (failed) {
    return (
      <div className={styles.notice} role="alert">
        {failed.status === 401 || failed.status === 403
          ? 'Prospect Tracker didn’t accept your sign-in. Sign out of Prep Day and back in with Google, then try again. '
          : 'Couldn’t get your numbers from Prospect Tracker. '}
        <button type="button" className={styles.plainBtn} onClick={() => { setFailed(null); setAttempt(n => n + 1); }}>Try again</button>
      </div>
    );
  }
  if (!summary) return <p className={styles.loadingNote} role="status">Getting your numbers from Prospect Tracker…</p>;

  const year = workYear(summary);
  const countedAt = summary.weekly.emails.countedAt;

  /** The same twelve weeks as the line, in figures. */
  const renderWeeks = (def, row) => (
    <div className={styles.editor}>
      <p className={styles.goalNote}>
        {def.per}.{def.key === 'emails' && countedAt && ` The current week was last counted ${new Date(countedAt).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}; opening its Activity tab counts again.`}
      </p>
      <ol className={`${styles.weeks} ${styles.history}`}>
        {row.history.map((v, i) => (
          <li key={i} className={styles.weekFigure}>
            <span>{shortDate(addDays(weekStart, 1 - 7 * (row.history.length - 1 - i)))}</span>
            <strong className={isMet(def, v, row.target) ? styles.good : ''}>{v == null ? '—' : goalNumber(def, v)}</strong>
          </li>
        ))}
      </ol>
    </div>
  );

  return (
    <>
      {year ? <YearTarget year={year} /> : (
        <p className={styles.loadingNote}>No sales figures to measure against a target yet. Set your annual target on the Pipeline page in <TrackerLink>Prospect Tracker</TrackerLink>.</p>
      )}

      <h2 className={styles.sectionTitle}>Weekly targets</h2>
      {week.rows.length > 0 && (
        <>
          <p className={styles.headline}><strong>{week.met} of {week.rows.length}</strong> met{week.running ? ' so far' : ''}</p>
          <GoalsTable rows={week.rows} weekStart={weekStart} openKey={openKey} setOpenKey={setOpenKey} renderEditor={renderWeeks} />
        </>
      )}
      {unset.length > 0 && (
        <p className={styles.footnote}>
          No target set in Prospect Tracker for: {unset.map(d => d.label.toLowerCase()).join(', ')}. Once it has one, it shows up here.
        </p>
      )}

      {summary.kpis.length > 0 && (
        <>
          <h2 className={styles.sectionTitle}>Pipeline targets</h2>
          <table className={`${styles.table} ${styles.kpiTable}`}>
            <thead><tr><th>Target</th><th className={styles.num}>Past 12 months</th><th className={styles.num}>Goal</th><th className={styles.num}>This month</th></tr></thead>
            <tbody>
              {summary.kpis.map(k => (
                <tr key={k.key}>
                  <td><strong>{k.label}</strong></td>
                  <td className={styles.num}>
                    {kpiText(k, k.value)}
                    {k.status && <span className={`${styles.status} ${k.status === 'met' ? styles.statusMet : ''}`}>{k.status === 'met' ? '✓ met' : 'not met'}</span>}
                  </td>
                  <td className={styles.num}>{k.better === 'lower' ? 'at most ' : ''}{kpiText(k, k.target)}</td>
                  <td className={styles.num}>{kpiText(k, k.thisMonth)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <p className={styles.footnote}>
        From <TrackerLink>Prospect Tracker</TrackerLink>, where you change these targets; only you can see this tab. The year{summary.kpis.length > 0 ? ' and pipeline figures are' : ' is'} as
        of today, whichever week you’re looking at. Its weeks run Monday to Sunday. The percentages are how many finished weeks met the target in the
        past {TREND_WEEKS} weeks and {TREND_MONTHS} months, judged against today’s target; weeks it has no count for are left out.
      </p>
    </>
  );
}
