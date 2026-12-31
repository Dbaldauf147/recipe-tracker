// The goals table every tab of the Goals page shows: this week's result, how often
// each goal has been met over the past 12 weeks and 12 months, and the
// twelve-week line. A row opens to whatever `renderEditor` gives.
import { Fragment } from 'react';
import { addDays, parseDate } from '../utils/weekGoals';
import { TREND_MONTHS, TREND_WEEKS, goalResultText, goalStatusText, goalValueText, groupGoals, isMet } from '../utils/goals';
import styles from './WeeklyGoalsPage.module.css';

const SPARK_W = 120;
const SPARK_H = 32;

const shortDate = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** Twelve weeks (months, for a monthly goal) as a line with the goal dashed across it. A week with nothing
 *  logged is a gap, not a zero. Hover a point for its week. */
function Sparkline({ row, weekStart }) {
  const { history, target, def } = row;
  const known = history.filter(v => v != null);
  if (known.length < 2) return <span className={styles.muted}>—</span>;
  const pad = 5;
  const hi = Math.max(target, ...known) || 1;
  const x = i => pad + (i / (history.length - 1)) * (SPARK_W - pad * 2);
  const y = v => SPARK_H - pad - (v / hi) * (SPARK_H - pad * 2);
  const runs = [[]];
  history.forEach((v, i) => {
    if (v == null) runs.push([]);
    else runs[runs.length - 1].push(`${x(i)},${y(v)}`);
  });
  const when = i => {
    const back = history.length - 1 - i;
    if (!row.month) return `Week of ${shortDate(addDays(weekStart, -7 * back))}`;
    const d = parseDate(row.month.first);
    return new Date(d.getFullYear(), d.getMonth() - back, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  };
  const last = history.findLastIndex(v => v != null);
  return (
    <svg width={SPARK_W} height={SPARK_H} role="img" aria-label={`${def.label} by ${def.monthly ? 'month' : 'week'}: ${history.map(v => v ?? '–').join(', ')}`}>
      <line x1={pad} x2={SPARK_W - pad} y1={y(target)} y2={y(target)} className={styles.sparkGoal} />
      {runs.filter(r => r.length > 1).map((r, i) => <polyline key={i} points={r.join(' ')} className={styles.sparkLine} />)}
      {history.map((v, i) => v != null && (
        <g key={i} className={styles.sparkPoint}>
          <title>{`${when(i)}: ${goalValueText(def, v, target)}`}</title>
          <rect x={x(i) - 6} y={0} width={12} height={SPARK_H} fill="transparent" />
          <circle cx={x(i)} cy={y(v)} r={i === last ? 4 : 2.5} className={i === last ? styles.sparkLast : styles.sparkDot} />
        </g>
      ))}
    </svg>
  );
}

function Rate({ rate }) {
  if (!rate) return <span className={styles.muted}>—</span>;
  return <><strong>{rate.pct}%</strong><span className={styles.count}>{rate.met}/{rate.weeks}</span></>;
}

/** `note` gives a small second line under a goal's name, if it has one; `action`
 *  a button there. */
export function GoalsTable({ rows, weekStart, openKey, setOpenKey, renderEditor, note, action }) {
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>Goal</th><th>Done</th><th className={styles.num}>Result</th>
          <th className={styles.num}>{TREND_WEEKS} wks</th><th className={styles.num}>{TREND_MONTHS} mos</th><th className={styles.num}>Trend</th>
        </tr>
      </thead>
      {groupGoals(rows).map(group => (
        <tbody key={group.key}>
          <tr className={`${styles.groupRow} ${styles[group.key]}`}>
            <th colSpan={6} scope="rowgroup">{group.label} <span>{group.note}</span></th>
          </tr>
          {group.rows.map(r => {
            const { def } = r;
            const isOpen = openKey === def.key;
            const over = def.kind === 'max' && r.actual != null && !isMet(def, r.actual, r.target);
            // A limit's bar fills with what's been used; the rest fill toward the goal.
            const width = def.kind === 'max' ? Math.min(100, ((r.actual ?? 0) / Math.max(r.target, 1)) * 100) : r.pct;
            const color = over ? styles.fillOver : (r.met || r.onTrack ? styles.fillMet : '');
            return (
              <Fragment key={def.key}>
                <tr className={styles.row} onClick={() => setOpenKey(isOpen ? null : def.key)}>
                  <td className={styles.goalCell}>
                    <button type="button" className={styles.goalBtn} aria-expanded={isOpen} title={`${def.label}: change the goal or see past results`}>
                      <span aria-hidden="true">{def.icon}</span> {def.label}
                    </button>
                    {note?.(def) && <span className={styles.count}>{note(def)}</span>}
                    {action?.(def)}
                  </td>
                  <td className={styles.barCell}>
                    <div className={styles.track}><div className={`${styles.fill} ${color}`} style={{ width: `${width}%` }} /></div>
                  </td>
                  <td className={`${styles.num} ${styles.resultCell}`}>
                    {goalResultText(r)}
                    <span className={`${styles.status} ${r.met ? styles.statusMet : ''}`}>{goalStatusText(r)}</span>
                  </td>
                  <td className={styles.num} data-label={`${TREND_WEEKS} wks`}><Rate rate={r.weekRate} /></td>
                  <td className={styles.num} data-label={`${TREND_MONTHS} mos`}><Rate rate={r.monthRate} /></td>
                  <td className={`${styles.num} ${styles.trendCell}`}><Sparkline row={r} weekStart={weekStart} /></td>
                </tr>
                {isOpen && <tr className={styles.editorRow}><td colSpan={6}>{renderEditor(def, r)}</td></tr>}
              </Fragment>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}
