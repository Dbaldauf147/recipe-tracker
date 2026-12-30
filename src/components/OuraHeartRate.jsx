import { useState, useMemo } from 'react';
import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import {
  ZONES, zoneMinutes, workoutKinds, heartRateTrends, isMaxHeartRate,
} from '../utils/heartRateZones';
import styles from './WhoopPage.module.css';
import hrStyles from './OuraHeartRate.module.css';

const RANGES = [
  { label: 'Last 3 months', days: 90 },
  { label: 'Last 12 months', days: 365 },
  { label: 'All time', days: null },
];

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const fmtDay = (iso, opts = { month: 'short', day: 'numeric' }) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', opts);
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function ZoneBar({ minutes }) {
  const shown = ZONES.filter(z => minutes[z.zone] > 0);
  return (
    <div className={hrStyles.zoneBlock}>
      <div className={hrStyles.zoneBar} aria-hidden="true">
        {shown.map(z => <span key={z.zone} style={{ flexGrow: minutes[z.zone], background: z.color }} />)}
      </div>
      <div className={hrStyles.zoneKey}>
        {shown.map(z => (
          <span key={z.zone}><i style={{ background: z.color }} />Zone {z.zone} · {fmtMin(minutes[z.zone])}</span>
        ))}
      </div>
    </div>
  );
}

export function WorkoutHeartRate({ hr, name, maxHr }) {
  return (
    <div>
      <div className={styles.workoutMeta}>
        Heart rate: <strong>{hr.avg}</strong> avg · <strong>{hr.max}</strong> highest bpm
      </div>
      {maxHr && <ZoneBar minutes={zoneMinutes(hr.points, maxHr)} />}
      {hr.points.length > 2 && (
        <div role="img" aria-label={`Heart rate during ${name}: average ${hr.avg}, highest ${hr.max} bpm`}>
          <ResponsiveContainer width="100%" height={110}>
            <LineChart data={hr.points} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" vertical={false} />
              <XAxis dataKey="min" type="number" domain={['dataMin', 'dataMax']} tickFormatter={m => `${m}m`} tick={{ fontSize: 11 }} />
              <YAxis domain={['dataMin - 5', 'dataMax + 5']} allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip labelFormatter={m => `Minute ${m}`} formatter={v => [`${v} bpm`, 'Heart rate']} />
              <Line type="monotone" dataKey="bpm" stroke="#dc2626" strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function MaxHeartRateSetting({ maxHr }) {
  const [draft, setDraft] = useState(null); // null when not being edited
  const [error, setError] = useState('');

  async function commit() {
    if (draft == null) return;
    const text = draft.trim();
    const v = text === '' ? null : Number(text);
    if (v !== null && !isMaxHeartRate(v)) { setError('Enter a whole number from 100 to 240.'); return; }
    setError('');
    setDraft(null);
    if (v === maxHr.own || (v === maxHr.estimate && maxHr.own == null)) return;
    try { await maxHr.save(v); } catch { setError('That didn’t save. Please try again.'); }
  }

  return (
    <div className={hrStyles.setting}>
      <label>
        Max heart rate{' '}
        <input
          type="text"
          inputMode="numeric"
          value={draft ?? (maxHr.value || '')}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        />{' '}bpm
      </label>
      <span className={hrStyles.note}>
        {maxHr.own ? (maxHr.estimate ? 'Clear it to go back to the estimate from your age.' : '')
          : maxHr.estimate ? 'Estimated as 220 minus your age. If you set your own in the Oura app, enter it here too.'
            : 'Enter it to see your zones. A common estimate is 220 minus your age.'}
      </span>
      {error && <span role="alert" className={hrStyles.error}>{error}</span>}
    </div>
  );
}

function ZoneTooltip({ active, payload, monthly }) {
  const p = active && payload?.[0]?.payload;
  if (!p) return null;
  return (
    <div className={hrStyles.tooltip}>
      <strong>{periodLabel(p.start, monthly)}</strong>
      <div>{p.count} workout{p.count === 1 ? '' : 's'}</div>
      {ZONES.filter(z => p.zones[z.zone] > 0).reverse().map(z => (
        <div key={z.zone}><i style={{ background: z.color }} />Zone {z.zone}: {fmtMin(p.zones[z.zone])}</div>
      ))}
    </div>
  );
}

function WorkoutTooltip({ active, payload }) {
  const p = active && payload?.[0]?.payload;
  if (!p) return null;
  return (
    <div className={hrStyles.tooltip}>
      <strong>{cap(p.name)}</strong>
      {p.date && <div>{fmtDay(p.date, { month: 'short', day: 'numeric', year: 'numeric' })}</div>}
      <div>{p.avg} avg{p.max ? ` · ${p.max} highest` : ''} bpm</div>
      {p.count > 0 && <div>{p.count} workout{p.count === 1 ? '' : 's'}</div>}
    </div>
  );
}

const periodLabel = (start, monthly) => (monthly
  ? fmtDay(start, { month: 'short', year: 'numeric' })
  : `Week of ${fmtDay(start)}`);

export function HeartRateTrends({ workouts, maxHr }) {
  const kinds = useMemo(() => workoutKinds(workouts), [workouts]);
  const [picked, setPicked] = useState(null); // null: the most frequent kind
  const [days, setDays] = useState(90);
  const kind = picked ?? kinds[0] ?? '';
  const t = useMemo(
    () => heartRateTrends(workouts, { kind, days, today: todayKey(), maxHr: maxHr.value }),
    [workouts, kind, days, maxHr.value],
  );
  if (kinds.length === 0) return null;

  // One point per workout is noise over a long range, so that shows each month.
  const line = t.monthly
    ? t.periods.map(p => ({ t: Date.parse(`${p.start}T12:00:00`), name: periodLabel(p.start, true), avg: p.avg, count: p.count }))
    : t.workouts.map(w => ({
      t: Date.parse(`${w.date}T12:00:00`), date: w.date, name: w.name, avg: w.heartRate.avg, max: w.heartRate.max,
    }));
  const top = Math.max(...workouts.map(w => w.heartRate?.max || 0));
  const tick = { fontSize: 11 };

  return (
    <div className={styles.chartCard}>
      <div className={styles.cardLabel}>Heart rate trends</div>
      <div className={hrStyles.filters}>
        <select aria-label="Workout type" value={kind} onChange={e => setPicked(e.target.value)}>
          {kinds.map(k => <option key={k} value={k}>{cap(k)}</option>)}
          {kinds.length > 1 && <option value="">All workouts</option>}
        </select>
        <select aria-label="Time range" value={days ?? ''} onChange={e => setDays(e.target.value ? Number(e.target.value) : null)}>
          {RANGES.map(r => <option key={r.label} value={r.days ?? ''}>{r.label}</option>)}
        </select>
      </div>

      {t.workouts.length === 0 ? (
        <p className={styles.historyHelp}>No workouts like this with heart rate in this time.</p>
      ) : (
        <>
          <h3 className={hrStyles.chartTitle}>Average heart rate per {t.monthly ? 'month' : 'workout'} (bpm)</h3>
          {t.recent != null && t.before != null && (
            <p className={hrStyles.summary}>
              Last 4 weeks: <strong>{t.recent} bpm</strong>. The 4 weeks before: {t.before} bpm.
            </p>
          )}
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={line} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
              <CartesianGrid stroke="var(--color-border)" vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tick={tick} minTickGap={40}
                tickFormatter={v => new Date(v).toLocaleDateString('en-US', t.monthly ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' })} />
              <YAxis domain={[m => Math.floor((m - 5) / 10) * 10, m => Math.ceil((m + 5) / 10) * 10]} allowDecimals={false} tick={tick} />
              <Tooltip content={<WorkoutTooltip />} />
              <Line type="linear" dataKey="avg" stroke="#dc2626" strokeWidth={2} dot={line.length <= 60 ? { r: 4, fill: '#dc2626', stroke: 'var(--color-surface)', strokeWidth: 1 } : false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>

          {maxHr.value && (
            <>
              <h3 className={hrStyles.chartTitle}>Minutes in each zone, per {t.monthly ? 'month' : 'week'}</h3>
              <div className={hrStyles.zoneKey}>
                {ZONES.map(z => <span key={z.zone}><i style={{ background: z.color }} />Zone {z.zone} ({z.range})</span>)}
              </div>
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={t.periods} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke="var(--color-border)" vertical={false} />
                  <XAxis dataKey="start" tick={tick} minTickGap={24}
                    tickFormatter={s => fmtDay(s, t.monthly ? { month: 'short', year: '2-digit' } : undefined)} />
                  <YAxis allowDecimals={false} tick={tick} />
                  <Tooltip content={<ZoneTooltip monthly={t.monthly} />} cursor={{ fill: 'var(--color-surface-alt)' }} />
                  {ZONES.map(z => (
                    <Bar key={z.zone} dataKey={p => p.zones[z.zone]} name={`Zone ${z.zone}`} stackId="z" fill={z.color}
                      stroke="var(--color-surface)" strokeWidth={1} maxBarSize={28} isAnimationActive={false} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </>
          )}

          <details className={hrStyles.table}>
            <summary>Show as a table</summary>
            <div className={hrStyles.tableScroll}>
              <table>
                <thead>
                  <tr>
                    <th>{t.monthly ? 'Month' : 'Week of'}</th><th>Workouts</th><th>Avg bpm</th>
                    {maxHr.value && ZONES.map(z => <th key={z.zone}>Zone {z.zone}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {[...t.periods].reverse().map(p => (
                    <tr key={p.start}>
                      <td>{fmtDay(p.start, t.monthly ? { month: 'short', year: 'numeric' } : undefined)}</td>
                      <td>{p.count}</td><td>{p.avg ?? '—'}</td>
                      {maxHr.value && p.zones.map((m, i) => <td key={i}>{m ? fmtMin(m) : '—'}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}

      <MaxHeartRateSetting maxHr={maxHr} />
      {maxHr.value && top > maxHr.value && (
        <p className={hrStyles.note}>
          Your ring has recorded {top} bpm, above this. If that reading looks right, a higher max would make your zones more accurate.
        </p>
      )}
    </div>
  );
}
