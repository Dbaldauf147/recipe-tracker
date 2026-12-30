import { useState, useEffect, useCallback } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { whoopHistorySummary } from '../utils/whoopDaily';
import { latestWorkouts } from '../utils/ouraRollup';
import {
  fetchOuraRecent, startOuraConnect, disconnectOura, loadOuraHistory, runOuraBackfill,
} from '../utils/ouraClient';
import styles from './WhoopPage.module.css';

function fmtHours(h) {
  if (!(h > 0)) return '—';
  const min = Math.round(h * 60);
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

// Parsed at noon so the local timezone can't shift it onto the previous day.
function fmtDate(iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  return iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', opts) : '—';
}
const fmtDay = (iso) => fmtDate(iso, { month: 'short', day: 'numeric' });

// Oura's own bands: 85+ optimal, 70–84 good, below that pay attention.
function scoreColor(score) {
  if (score == null) return 'var(--color-text-muted)';
  if (score >= 85) return '#16a34a';
  if (score >= 70) return '#f59e0b';
  return '#dc2626';
}

// The newest day that has `key`. Readiness, sleep and activity land at
// different times, so each card finds its own day and says which it is.
function latestWith(daily, key) {
  const date = Object.keys(daily).filter(d => daily[d][key] != null).sort().pop();
  return date ? { date, ...daily[date] } : null;
}

function Card({ label, day, value, color, sub }) {
  return (
    <div className={styles.card}>
      <div className={styles.cardLabel}>{label}{day ? ` · ${fmtDay(day.date)}` : ''}</div>
      <div className={styles.cardValue} style={color ? { color } : undefined}>{value ?? '—'}</div>
      <div className={styles.cardSub}>{(sub || []).filter(Boolean).join(' · ')}</div>
    </div>
  );
}

function WorkoutHeartRate({ hr, name }) {
  return (
    <div>
      <div className={styles.workoutMeta}>
        Heart rate: <strong>{hr.avg}</strong> avg · <strong>{hr.max}</strong> highest bpm
      </div>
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

export function OuraPage({ user, returned, onClose }) {
  const [status, setStatus] = useState('loading'); // loading | disconnected | connected | error
  const [daily, setDaily] = useState({});
  const [workouts, setWorkouts] = useState([]);
  const [heartRateStatus, setHeartRateStatus] = useState('ok'); // ok | needsPermission | error
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [backfill, setBackfill] = useState(null); // { status: running|done, reached? }

  const load = useCallback(async () => {
    if (!user?.uid) { setStatus('disconnected'); return; }
    setStatus('loading');
    try {
      const recent = await fetchOuraRecent(user, 30, { heartRate: true });
      if (!recent.connected) { setStatus('disconnected'); return; }
      // After the fetch, which stores what it pulled.
      setDaily({ ...await loadOuraHistory(user.uid), ...recent.daily });
      setWorkouts(recent.workouts || []);
      setHeartRateStatus(recent.heartRateStatus || 'ok');
      setStatus('connected');
    } catch (err) {
      setError(err.message);
      setStatus('error');
    }
  }, [user]);

  useEffect(() => { load(); }, [load]);

  async function handleConnect() {
    setBusy(true);
    setActionError('');
    try {
      const { url } = await startOuraConnect(user);
      window.location.href = url;
    } catch (err) {
      setActionError(err.message);
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    if (!window.confirm('Disconnect Oura? Prep Day will stop syncing. Days already stored stay in your charts.')) return;
    setBusy(true);
    setActionError('');
    try {
      await disconnectOura(user);
      setStatus('disconnected');
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleBackfill() {
    setActionError('');
    setBackfill({ status: 'running' });
    try {
      await runOuraBackfill(user, reached => setBackfill({ status: 'running', reached }));
      setDaily(await loadOuraHistory(user.uid));
      setBackfill({ status: 'done' });
    } catch (err) {
      setActionError(err.message);
      setBackfill(null);
    }
  }

  const ready = latestWith(daily, 'readiness');
  const sleep = latestWith(daily, 'sleepHours');
  const act = latestWith(daily, 'steps');
  const history = whoopHistorySummary(daily);
  const trend = Object.keys(daily).sort()
    .filter(d => daily[d].readiness != null || daily[d].sleepScore != null)
    .slice(-30)
    .map(d => ({ date: fmtDay(d), readiness: daily[d].readiness ?? null, sleep: daily[d].sleepScore ?? null }));
  const running = backfill?.status === 'running';

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        {onClose && <button className={styles.backBtn} onClick={onClose}>← Back</button>}
        <h2 className={styles.title}>Oura</h2>
        {status === 'connected' && <button className={styles.refreshBtn} onClick={load}>Refresh</button>}
      </div>

      {status === 'loading' && <div className={styles.muted}>Loading…</div>}

      {status === 'error' && (
        <div className={styles.errorBox}>
          {error}
          <button className={styles.retryBtn} onClick={load}>Retry</button>
        </div>
      )}

      {status === 'disconnected' && (
        <div className={styles.connectCard}>
          <p className={styles.connectLead}>
            Connect your Oura Ring to bring in readiness, sleep, steps and
            calories. Prep Day then syncs on its own every few hours.
          </p>
          {returned === 'error' && !actionError && (
            <p className={styles.historyError}>Oura didn’t connect. Please try again.</p>
          )}
          {user?.uid
            ? <button className={styles.connectBtn} onClick={handleConnect} disabled={busy}>{busy ? 'Opening Oura…' : 'Connect Oura'}</button>
            : <p className={styles.muted}>Sign in to connect Oura.</p>}
          {actionError && <p className={styles.historyError}>{actionError}</p>}
        </div>
      )}

      {status === 'connected' && (
        <>
          <div className={styles.cardGrid}>
            <Card label="Readiness" day={ready} value={ready?.readiness} color={scoreColor(ready?.readiness)}
              sub={[
                ready?.restingHeartRate != null && `RHR ${ready.restingHeartRate} bpm`,
                ready?.hrv != null && `HRV ${ready.hrv} ms`,
              ]} />
            <Card label="Sleep" day={sleep} value={fmtHours(sleep?.sleepHours)}
              sub={[
                sleep?.sleepScore != null && `Score ${sleep.sleepScore}`,
                sleep?.sleepBreakdown?.deepHours > 0 && `Deep ${fmtHours(sleep.sleepBreakdown.deepHours)}`,
              ]} />
            <Card label="Steps" day={act} value={act?.steps?.toLocaleString()}
              sub={[act?.activityScore != null && `Activity ${act.activityScore}`]} />
            <Card label="Calories burned" day={act} value={act?.calories?.toLocaleString()}
              sub={[act?.activeCalories != null && `${act.activeCalories.toLocaleString()} active`]} />
          </div>

          {trend.length > 1 && (
            <div className={styles.chartCard}>
              <div className={styles.cardLabel}>
                Last {trend.length} days: <span style={{ color: '#16a34a' }}>readiness</span> and <span style={{ color: '#6366f1' }}>sleep score</span>
              </div>
              <ResponsiveContainer width="100%" height={180}>
                <LineChart data={trend} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Line type="monotone" dataKey="readiness" name="Readiness" stroke="#16a34a" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="sleep" name="Sleep score" stroke="#6366f1" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}

          {workouts.length > 0 && (
            <div className={styles.workoutsCard}>
              <div className={styles.cardLabel}>Recent workouts</div>
              {heartRateStatus === 'needsPermission' && (
                <div>
                  <p className={styles.historyHelp}>
                    To see your heart rate for each workout, connect Oura again and allow heart rate.
                  </p>
                  {returned === 'error' && !actionError && (
                    <p className={styles.historyError}>Oura didn’t connect. Please try again.</p>
                  )}
                  <button className={styles.historyBtn} onClick={handleConnect} disabled={busy || running}>
                    {busy ? 'Opening Oura…' : 'Allow heart rate'}
                  </button>
                </div>
              )}
              {heartRateStatus === 'error' && (
                <p className={styles.historyHelp}>Some heart rate didn’t load. Refresh to try again.</p>
              )}
              <ul className={styles.workoutList}>
                {latestWorkouts(workouts).map(w => (
                  <li key={w.id}>
                    <div className={styles.workoutRow}>
                    <span className={styles.workoutName} style={{ textTransform: 'capitalize' }}>{w.name}</span>
                    <span className={styles.workoutMeta}>
                      {[fmtDay(w.date), w.intensity, w.calories != null && `${w.calories} cal`].filter(Boolean).join(' · ')}
                    </span>
                    </div>
                    {w.heartRate
                      ? <WorkoutHeartRate hr={w.heartRate} name={w.name} />
                      : heartRateStatus === 'ok' && <div className={styles.workoutMeta}>No heart rate recorded</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className={styles.historyCard}>
            <div className={styles.cardLabel}>Stored history</div>
            <p className={styles.historyRange}>
              {history.days > 0
                ? `${history.nights} night${history.nights === 1 ? '' : 's'} of sleep · ${fmtDate(history.earliest)} → ${fmtDate(history.latest)}`
                : 'Nothing yet. Open the Oura app so your ring can upload, then refresh.'}
            </p>
            <p className={styles.historyHelp}>
              Syncing covers recent days. Load the full history once to bring in
              everything from before you connected.
            </p>
            <button className={styles.historyBtn} onClick={handleBackfill} disabled={running}>
              {running ? 'Loading history…' : 'Load full history'}
            </button>
            {running && backfill.reached && <p className={styles.historyStatus}>Reached {fmtDate(backfill.reached)}…</p>}
            {backfill?.status === 'done' && <p className={styles.historyStatus}>Done. That’s everything Oura has.</p>}
            {actionError && <p className={styles.historyError}>{actionError}</p>}
          </div>

          <div className={styles.footer}>
            <button className={styles.disconnectBtn} onClick={handleDisconnect} disabled={busy || running}>
              {busy ? 'Disconnecting…' : 'Disconnect Oura'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
