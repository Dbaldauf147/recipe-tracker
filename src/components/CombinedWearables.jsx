import { useState, useEffect, useMemo } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { fetchWhoopRecent } from '../utils/whoopHistory';
import { fetchOuraRecent } from '../utils/ouraClient';
import { shiftDay } from '../utils/ouraRollup';
import {
  METRICS, METRIC, combineDays, combineWorkouts, readMetric, formatMetric, newestDay,
} from '../utils/wearablesCombined';
import base from './WhoopPage.module.css';
import styles from './CombinedWearables.module.css';

// As far back as either endpoint goes in one request.
const DAYS = 90;
const RANGES = [14, 30, 90];
const WORKOUTS_SHOWN = 10;

// Checked for colour-blind separation and contrast on the white card.
const COLORS = { whoop: '#2a78d6', oura: '#eb6834' };
const NAMES = { whoop: 'Whoop', oura: 'Oura' };
const SOURCES = ['whoop', 'oura'];

const CARDS = ['recovery', 'sleep', 'hrv', 'rhr', 'calories', 'strain', 'steps', 'sleepScore'];
const CHARTS = ['recovery', 'sleep', 'hrv', 'rhr', 'sleepScore', 'calories', 'strain', 'steps'];
const GROUPS = [...new Set(METRICS.map(m => m.group))];

// Parsed at noon so the local timezone can't shift it onto the previous day.
const fmtDay = (iso, opts = { month: 'short', day: 'numeric' }) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', opts);

function Key({ source }) {
  return <span className={styles.key} style={{ background: COLORS[source] }} aria-hidden="true" />;
}

function Card({ metric, day }) {
  const r = readMetric(day, metric);
  const devices = SOURCES.filter(s => metric[s]);
  const split = metric.average === false;
  return (
    <div className={base.card}>
      <div className={base.cardLabel}>{metric.label}</div>
      <div className={base.cardValue}>
        {split ? devices.map(s => formatMetric(r[s], metric)).join(' / ') : formatMetric(r.combined, metric)}
      </div>
      <div className={base.cardSub}>
        {devices.map(s => (
          <span key={s} className={styles.reading}>
            <Key source={s} />{NAMES[s]}{!split && devices.length > 1 ? ` ${formatMetric(r[s], metric)}` : ''}
          </span>
        ))}
      </div>
    </div>
  );
}

// A reading with no neighbour either side has no line to sit on, so mark it.
function loneDot(source, rows) {
  return function LoneDot({ cx, cy, index, key }) {
    const alone = rows[index]?.[source] != null && rows[index - 1]?.[source] == null && rows[index + 1]?.[source] == null;
    return alone && cy != null ? <circle key={key} cx={cx} cy={cy} r={3} fill={COLORS[source]} /> : <g key={key} />;
  };
}

function Trend({ metric, days, dates, today }) {
  // Today's running totals would draw every evening's steps as a crash.
  const rows = dates.filter(d => metric.group !== 'Activity' || d !== today)
    .map(date => ({ date, ...readMetric(days[date], metric) }));
  const sources = SOURCES.filter(s => rows.some(r => r[s] != null));
  if (sources.length === 0 || rows.filter(r => sources.some(s => r[s] != null)).length < 2) return null;
  const isScore = metric.average === false;
  return (
    <section className={styles.chart} aria-label={`${metric.label} trend`}>
      <div className={base.cardLabel}>{metric.label}{metric.unit ? ` (${metric.unit})` : ''}</div>
      <div className={styles.legend}>
        {sources.map(s => <span key={s} className={styles.reading}><Key source={s} />{NAMES[s]}</span>)}
      </div>
      <ResponsiveContainer width="100%" height={170}>
        <LineChart data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--color-border-light)" />
          <XAxis dataKey="date" tickFormatter={d => fmtDay(d)} tick={{ fontSize: 11 }} minTickGap={28} tickLine={false} />
          <YAxis domain={isScore ? [0, 100] : ['auto', 'auto']} tick={{ fontSize: 11 }} width={48} tickLine={false} axisLine={false}
            tickFormatter={v => (metric.format === 'hours' ? `${v}h` : v.toLocaleString('en-US'))} />
          <Tooltip labelFormatter={d => fmtDay(d, { weekday: 'short', month: 'short', day: 'numeric' })}
            formatter={(v, name) => [formatMetric(v, metric), name]} itemStyle={{ color: 'var(--color-text)' }} />
          {sources.map(s => (
            <Line key={s} type="linear" dataKey={s} name={NAMES[s]} stroke={COLORS[s]} strokeWidth={2}
              dot={loneDot(s, rows)} activeDot={{ r: 4 }} isAnimationActive={false} />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </section>
  );
}

function AllReadings({ day }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Reading</th>
            <th scope="col">Combined</th>
            {SOURCES.map(s => <th key={s} scope="col"><span className={styles.reading}><Key source={s} />{NAMES[s]}</span></th>)}
          </tr>
        </thead>
        {GROUPS.map(group => (
          <tbody key={group}>
            <tr><th scope="rowgroup" colSpan={4} className={styles.group}>{group}</th></tr>
            {METRICS.filter(m => m.group === group).map(m => {
              const r = readMetric(day, m);
              return (
                <tr key={m.key}>
                  <th scope="row">{m.label}</th>
                  <td className={styles.combined}>{m.average === false ? '' : formatMetric(r.combined, m)}</td>
                  {SOURCES.map(s => <td key={s}>{m[s] ? formatMetric(r[s], m) : ''}</td>)}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

export function CombinedWearables({ user, onTab, onClose }) {
  const [loaded, setLoaded] = useState(null); // { whoop, oura }, each { data } or { problem }
  const [picked, setPicked] = useState(null);
  const [range, setRange] = useState(30);

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    // Each on its own: one device failing must not hide the other.
    const read = async (fetchRecent) => {
      if (!user?.uid) return { problem: 'off' };
      try {
        const data = await fetchRecent(user, DAYS);
        return data.connected ? { data } : { problem: 'off' };
      } catch (err) {
        return { problem: 'error', message: err.message };
      }
    };
    Promise.all([read(fetchWhoopRecent), read(fetchOuraRecent)])
      .then(([whoop, oura]) => { if (!stale) setLoaded({ whoop, oura }); });
    return () => { stale = true; };
  }, [user, attempt]);

  function load() {
    setLoaded(null);
    setPicked(null);
    setAttempt(n => n + 1);
  }

  const days = useMemo(() => combineDays(loaded?.whoop.data, loaded?.oura.data?.daily), [loaded]);
  const workouts = useMemo(
    () => combineWorkouts(loaded?.whoop.data?.workouts, loaded?.oura.data?.workouts), [loaded]);

  const keys = Object.keys(days).sort();
  const day = picked && days[picked] ? picked : newestDay(days);
  const at = keys.indexOf(day);
  const last = keys[keys.length - 1];
  const dates = last ? Array.from({ length: range }, (_, i) => shiftDay(last, i - range + 1)) : [];
  const today = new Date().toLocaleDateString('en-CA');

  return (
    <div className={base.page}>
      <div className={base.header}>
        {onClose && <button className={base.backBtn} onClick={onClose}>← Back</button>}
        <h2 className={base.title}>Whoop &amp; Oura</h2>
        {loaded && <button className={base.refreshBtn} onClick={load}>Refresh</button>}
      </div>

      {!loaded && <div className={base.muted}>Loading…</div>}

      {loaded && SOURCES.filter(s => loaded[s].problem).map(s => (
        <div key={s} className={styles.notice} role={loaded[s].problem === 'error' ? 'alert' : undefined}>
          <span>
            {loaded[s].problem === 'error'
              ? `${NAMES[s]} didn’t load: ${loaded[s].message}`
              : `${NAMES[s]} isn’t connected, so its readings are missing here.`}
          </span>
          <button className={base.refreshBtn} onClick={() => (loaded[s].problem === 'error' ? load() : onTab(s))}>
            {loaded[s].problem === 'error' ? 'Try again' : `Set up ${NAMES[s]}`}
          </button>
        </div>
      ))}

      {loaded && !day && SOURCES.some(s => loaded[s].data) && (
        <div className={base.muted}>No readings in the last {DAYS} days.</div>
      )}

      {loaded && day && (
        <>
          <div className={styles.bar}>
            <button className={base.backBtn} aria-label="Previous day" disabled={at <= 0} onClick={() => setPicked(keys[at - 1])}>‹</button>
            <span className={styles.day} aria-live="polite">
              {fmtDay(day, { weekday: 'long', month: 'short', day: 'numeric' })}{day === today ? ' · so far' : ''}
            </span>
            <button className={base.backBtn} aria-label="Next day" disabled={at >= keys.length - 1} onClick={() => setPicked(keys[at + 1])}>›</button>
          </div>

          <div className={styles.cards}>
            {CARDS.map(k => <Card key={k} metric={METRIC[k]} day={days[day]} />)}
          </div>

          <div className={base.chartCard}>
            <div className={base.cardLabel}>All readings · {fmtDay(day)}</div>
            <AllReadings day={days[day]} />
            <p className={styles.note}>
              Combined is the average when both devices took a reading, or the one that did.
              Scores aren’t averaged because Whoop and Oura each work theirs out differently.
              A night counts toward the day you woke up.
            </p>
          </div>

          <div className={base.chartCard}>
            <div className={styles.trendHead}>
              <div className={base.cardLabel}>Trends</div>
              <div className={styles.ranges} role="group" aria-label="Trend length">
                {RANGES.map(n => (
                  <button key={n} aria-pressed={range === n} className={styles.range} onClick={() => setRange(n)}>{n} days</button>
                ))}
              </div>
            </div>
            <div className={styles.charts}>
              {CHARTS.map(k => <Trend key={k} metric={METRIC[k]} days={days} dates={dates} today={today} />)}
            </div>
          </div>

          {workouts.length > 0 && (
            <div className={base.workoutsCard}>
              <div className={base.cardLabel}>Recent workouts</div>
              <ul className={base.workoutList}>
                {workouts.slice(0, WORKOUTS_SHOWN).map(w => (
                  <li key={w.id} className={`${base.workoutRow} ${styles.workout}`}>
                    <span className={`${base.workoutName} ${styles.workoutName}`}>{w.name}</span>
                    <span className={styles.workoutMeta}>
                      {[
                        fmtDay(w.date),
                        w.strain != null && `strain ${w.strain.toFixed(1)}`,
                        w.intensity,
                        w.calories != null && `${w.calories} cal`,
                        w.sources.join(' + '),
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
