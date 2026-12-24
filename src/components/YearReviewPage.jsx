import { useState, useEffect, useCallback, useRef } from 'react';
import styles from './YearReviewPage.module.css';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const num = n => Number(n || 0).toLocaleString('en-US');
const money = n => `${n < 0 ? '−' : ''}$${Math.round(Math.abs(n || 0)).toLocaleString('en-US')}`;
const compact = n => Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const shortDate = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const clock = ms => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
const hours = min => (min < 60 ? plural(min, 'minute') : plural(Math.round(min / 60), 'hour'));
const signed = (n, unit) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}${unit}`;

/** The same hash the Sudoku Coach page makes from a name and passphrase, so the
 *  passphrase itself never leaves this browser. */
async function sudokuId(name, pass) {
  const bytes = new TextEncoder().encode(`${name.trim().toLowerCase()}\uFFFD${pass}`);
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

function Tile({ label, value, note }) {
  return (
    <div className={styles.tile}>
      <div className={styles.tileLabel}>{label}</div>
      <div className={styles.tileValue}>{value}</div>
      {note && <div className={styles.tileNote}>{note}</div>}
    </div>
  );
}

/** One column (or one per series) a month. `through` is how many months have
 *  happened: later ones are left blank, not drawn as zero. */
function MonthChart({ title, series, through = 12, format = num }) {
  const [active, setActive] = useState(null);
  const max = Math.max(0, ...series.flatMap(s => s.values));
  if (!max) return null;
  const peak = series.length === 1 ? series[0].values.indexOf(max) : -1;
  return (
    <figure className={styles.chart}>
      <figcaption className={styles.blockTitle}>{title}{peak >= 0 && <span> Most in {MONTHS[peak]}: {format(max)}</span>}</figcaption>
      {series.length > 1 && (
        <div className={styles.legend}>
          {series.map(s => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}
        </div>
      )}
      <div className={styles.plot} onMouseLeave={() => setActive(null)}>
        {MONTHS.map((m, i) => {
          const has = i < through;
          const label = `${m}: ${series.map(s => (series.length > 1 ? `${s.name} ${format(s.values[i])}` : format(s.values[i]))).join(', ')}`;
          return (
            <div
              key={m}
              className={`${styles.month} ${active === i ? styles.monthOn : ''}`}
              tabIndex={has ? 0 : -1}
              role="img"
              aria-label={has ? label : `${m}: not yet`}
              onMouseEnter={() => setActive(has ? i : null)}
              onFocus={() => has && setActive(i)}
              onBlur={() => setActive(null)}
            >
              <div className={styles.bars}>
                {has && series.map(s => (
                  <span key={s.name} className={styles.bar} style={{ height: `${(s.values[i] / max) * 100}%`, background: s.color }} />
                ))}
              </div>
              <span className={styles.monthName}>{m[0]}</span>
              {active === i && (
                <div className={`${styles.tip} ${i < 2 ? styles.tipLeft : i > 9 ? styles.tipRight : ''}`}>
                  {series.map(s => (
                    <div key={s.name}><strong>{format(s.values[i])}</strong>{series.length > 1 && ` ${s.name.toLowerCase()}`}</div>
                  ))}
                  <span>{m}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <details className={styles.table}>
        <summary>Show as a table</summary>
        <table>
          <thead><tr><th scope="col">Month</th>{series.map(s => <th scope="col" key={s.name}>{s.name}</th>)}</tr></thead>
          <tbody>
            {MONTHS.slice(0, through).map((m, i) => (
              <tr key={m}><th scope="row">{m}</th>{series.map(s => <td key={s.name}>{format(s.values[i])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function RankList({ title, rows, value }) {
  if (!rows?.length) return null;
  return (
    <div className={styles.rank}>
      <h3 className={styles.blockTitle}>{title}</h3>
      <ol>
        {rows.map((r, i) => (
          <li key={`${r.name}-${i}`}><span className={styles.rankName}>{r.name}</span><span className={styles.rankValue}>{value(r)}</span></li>
        ))}
      </ol>
    </div>
  );
}

const Lists = ({ children }) => <div className={styles.lists}>{children}</div>;
const Tiles = ({ children }) => <div className={styles.tiles}>{children}</div>;
const Fact = ({ children }) => <p className={styles.fact}>{children}</p>;

function PrepDay({ d, through, color }) {
  const { meals, workouts, weight, habits } = d;
  return (
    <>
      <Tiles>
        <Tile label="Meals and snacks logged" value={num(meals.meals)} note={`on ${plural(meals.daysLogged, 'day')}`} />
        {meals.trackedPct != null && <Tile label="Main meals tracked" value={`${meals.trackedPct}%`} note={`since ${shortDate(meals.firstDay)}`} />}
        <Tile label="Workout days" value={num(workouts.days)} note={`${num(workouts.sets)} sets`} />
        {workouts.volume > 0 && <Tile label="Weight lifted" value={`${compact(workouts.volume)} lb`} />}
        <Tile label="Habits done" value={num(habits.count)} note={habits.rate != null ? `${habits.rate}% of the ones marked done or missed` : null} />
        {habits.streak && <Tile label="Longest habit streak" value={plural(habits.streak.days, 'day')} note={habits.streak.name} />}
        <Tile label="Meals out" value={num(meals.ateOut)} />
        {meals.proteinPerDay != null && <Tile label="Protein a day" value={`${num(meals.proteinPerDay)} g`} note="on days with nutrition" />}
        {(meals.veg > 0 || meals.fruit > 0) && <Tile label="Veg and fruit servings" value={num(meals.veg + meals.fruit)} note={`${num(meals.veg)} veg, ${num(meals.fruit)} fruit`} />}
        {weight?.change != null && <Tile label="Weight change" value={signed(weight.change, ' lb')} note={`${weight.first} on ${shortDate(weight.firstDate)}, ${weight.last} on ${shortDate(weight.lastDate)}`} />}
        {workouts.saunas > 0 && <Tile label="Saunas" value={num(workouts.saunas)} />}
        {workouts.stretchDays > 0 && <Tile label="Stretching days" value={num(workouts.stretchDays)} />}
      </Tiles>
      {workouts.heaviest && (
        <Fact>
          Heaviest set: <strong>{workouts.heaviest.name}, {num(workouts.heaviest.weight)} lb{workouts.heaviest.perArm ? ' in each hand' : ''} × {workouts.heaviest.reps}</strong> on {shortDate(workouts.heaviest.date)}.
        </Fact>
      )}
      <div className={styles.charts}>
        <MonthChart title="Workout days by month" through={through} series={[{ name: 'Workout days', color, values: workouts.months }]} />
        <MonthChart title="Meals and snacks logged by month" through={through} series={[{ name: 'Logged', color, values: meals.months }]} />
      </div>
      <Lists>
        <RankList title="Meals you made most" rows={meals.topMeals} value={r => `${num(r.count)}×`} />
        <RankList title="Where you ate out" rows={meals.topRestaurants} value={r => `${num(r.count)}×`} />
        <RankList title="Most trained" rows={workouts.topExercises} value={r => plural(r.count, 'set')} />
        <RankList title="Habits you kept most" rows={habits.top} value={r => `${num(r.count)}×`} />
      </Lists>
    </>
  );
}

function Rally({ d, through, color }) {
  return (
    <>
      <Tiles>
        <Tile label="Events" value={num(d.events)} note={d.stillToCome > 0 ? `${num(d.stillToCome)} still to come` : null} />
        <Tile label="You organized" value={num(d.hosted)} />
        <Tile label="People you saw" value={num(d.people)} />
        <Tile label="Days with plans" value={num(d.planDays)} />
        {d.trips > 0 && <Tile label="Overnight trips" value={num(d.trips)} note={plural(d.tripNights, 'night')} />}
        {d.ptoDays > 0 && <Tile label="PTO taken" value={plural(d.ptoDays, 'day')} />}
        {d.peopleReached > 0 && <Tile label="People you reached out to" value={num(d.peopleReached)} note="last contacted this year" />}
      </Tiles>
      {d.biggest && <Fact>Biggest get-together: <strong>{d.biggest.title}</strong> on {shortDate(d.biggest.date)}, with {plural(d.biggest.people, 'other person', 'other people')}.</Fact>}
      <div className={styles.charts}>
        <MonthChart title="Events by month" through={through} series={[{ name: 'Events', color, values: d.months }]} />
      </div>
      <Lists>
        <RankList title="Who you saw most" rows={d.topPeople} value={r => plural(r.count, 'event')} />
        <RankList title="Longest trips" rows={d.longestTrips.map(t => ({ ...t, name: t.title }))} value={r => plural(r.nights, 'night')} />
        <RankList title="Where you went most" rows={d.topPlaces} value={r => `${num(r.count)}×`} />
      </Lists>
    </>
  );
}

function Wealth({ d, year }) {
  const versus = (now, then) => {
    if (!then) return null;
    const pct = Math.round(((now - then) / then) * 100);
    return pct === 0 ? `level with ${year - 1}` : `${Math.abs(pct)}% ${pct > 0 ? 'more' : 'less'} than ${year - 1} by this point`;
  };
  const p = d.portfolio;
  const pad = values => [...values, ...Array(12 - values.length).fill(0)];
  return (
    <>
      <Tiles>
        <Tile label="Income" value={money(d.income)} note={versus(d.income, d.lastYear?.income)} />
        <Tile label="Spending" value={money(d.spending)} note={versus(d.spending, d.lastYear?.spending)} />
        <Tile label={d.saved < 0 ? 'Overspent' : 'Saved'} value={money(Math.abs(d.saved))} note={d.savingsRate > 0 ? `${d.savingsRate}% of income` : null} />
        <Tile label="Invested" value={money(d.invested)} />
        {p && <Tile label="Portfolio growth" value={`${p.growth > 0 ? '+' : ''}${money(p.growth)}`} note={`beyond ${money(p.deposits)} put in, since ${new Date(`${p.from}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`} />}
        <Tile label="Purchases" value={num(d.purchases)} />
      </Tiles>
      {d.biggest && <Fact>Biggest expense, rent aside: <strong>{d.biggest.name}, {money(d.biggest.amount)}</strong> on {shortDate(d.biggest.date)}.</Fact>}
      <div className={styles.charts}>
        <MonthChart
          title="Income and spending by month"
          through={d.months.length}
          format={money}
          series={[
            { name: 'Income', color: 'var(--yr-1)', values: pad(d.months.map(m => m.income)) },
            { name: 'Spending', color: 'var(--yr-2)', values: pad(d.months.map(m => m.spending)) },
          ]}
        />
      </div>
      <Lists>
        <RankList title="Where the money went" rows={d.topCategories} value={r => money(r.amount)} />
        <RankList title="Where you paid most often" rows={d.topMerchants} value={r => `${num(r.count)}×, ${money(r.amount)}`} />
      </Lists>
    </>
  );
}

function Gratitude({ d, through, color }) {
  return (
    <>
      <Tiles>
        <Tile label="Days you wrote" value={num(d.days)} />
        <Tile label="Things you were grateful for" value={num(d.lines)} />
        {d.longestStreak && <Tile label="Longest streak" value={plural(d.longestStreak.days, 'day')} note={d.longestStreak.days > 1 ? `${shortDate(d.longestStreak.start)} to ${shortDate(d.longestStreak.end)}` : null} />}
        {d.meditations > 0 && <Tile label="Meditations finished" value={num(d.meditations)} note={d.meditationMinutes > 0 ? plural(d.meditationMinutes, 'minute') : null} />}
        {d.photoDays > 0 && <Tile label="Days with photos" value={num(d.photoDays)} />}
      </Tiles>
      {d.topWords.length > 0 && (
        <div className={styles.words}>
          <h3 className={styles.blockTitle}>What came up most</h3>
          <ul>{d.topWords.map(w => <li key={w.word}>{w.word} <span>{plural(w.days, 'day')}</span></li>)}</ul>
        </div>
      )}
      <div className={styles.charts}>
        <MonthChart title="Days you wrote, by month" through={through} series={[{ name: 'Days', color, values: d.months }]} />
      </div>
    </>
  );
}

function Sudoku({ d, through, color }) {
  return (
    <>
      <Tiles>
        <Tile label="Puzzles solved" value={num(d.solved)} />
        <Tile label="Time playing" value={hours(d.minutes)} />
        {d.streak && <Tile label="Longest streak" value={plural(d.streak.days, 'day')} note={d.streak.days > 1 ? `${shortDate(d.streak.start)} to ${shortDate(d.streak.end)}` : null} />}
        <Tile label="Solved with no mistakes" value={num(d.noMistakes)} />
        <Tile label="Hints taken" value={num(d.hints)} />
        {d.abandoned > 0 && <Tile label="Walked away from" value={num(d.abandoned)} />}
      </Tiles>
      <div className={styles.charts}>
        <MonthChart title="Puzzles solved by month" through={through} series={[{ name: 'Solved', color, values: d.months }]} />
      </div>
      <Lists>
        <RankList title="Solved by difficulty" rows={d.byDifficulty} value={r => num(r.count)} />
        <RankList title="Fastest solve" rows={d.byDifficulty.filter(r => r.bestMs)} value={r => clock(r.bestMs)} />
        <RankList title="Techniques you used most" rows={d.topTechniques} value={r => `${num(r.count)}×`} />
      </Lists>
    </>
  );
}

function SudokuConnect({ request, onDone }) {
  const [name, setName] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function connect(guest) {
    setBusy(true);
    setError('');
    try {
      const ids = guest ? [''] : [await sudokuId(name, pass.trim())];
      // Sudoku Coach once hashed the passphrase with its stray spaces left in.
      if (!guest && pass !== pass.trim()) ids.push(await sudokuId(name, pass));
      await request('', { method: 'POST', body: JSON.stringify({ sudoku: { name: guest ? '' : name, ids } }) });
      onDone();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form className={styles.connect} onSubmit={e => { e.preventDefault(); connect(false); }}>
      <p>Sign in with the profile name and passphrase you use in Sudoku Coach. You only do this once.</p>
      <div className={styles.connectRow}>
        <label>Profile name<input value={name} onChange={e => setName(e.target.value)} autoComplete="off" required /></label>
        <label>Passphrase<input type="password" value={pass} onChange={e => setPass(e.target.value)} autoComplete="off" /></label>
        <button type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
      </div>
      <button type="button" className={styles.linkBtn} disabled={busy} onClick={() => connect(true)}>I play as Guest, without a profile</button>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </form>
  );
}

const APPS = [
  { key: 'prepday', name: 'Prep Day', Body: PrepDay, has: d => !!(d.meals.meals || d.workouts.days || d.habits.count || d.weight), headline: d => ['Meals and snacks logged', num(d.meals.meals)] },
  { key: 'rally', name: 'Rally', Body: Rally, has: d => !!(d.events || d.stillToCome || d.ptoDays || d.peopleReached), headline: d => ['Events', num(d.events)] },
  { key: 'wealth', name: 'Wealth Architect', Body: Wealth, has: d => d.hasData, headline: d => [d.saved < 0 ? 'Overspent' : 'Saved', money(Math.abs(d.saved))] },
  { key: 'gratitude', name: 'Gratitude Journal', Body: Gratitude, has: d => !!(d.days || d.meditations || d.photoDays), headline: d => ['Days you wrote', num(d.days)] },
  { key: 'sudoku', name: 'Sudoku Coach', Body: Sudoku, has: d => !!(d.played || d.abandoned), headline: d => ['Puzzles solved', num(d.solved)] },
];

export function YearReviewPage({ user, onClose }) {
  const [year, setYear] = useState(null); // null: let the server pick
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);

  const request = useCallback(async (query, options = {}) => {
    const token = await user.getIdToken();
    const r = await fetch(`/api/year-review${query}`, {
      ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || "Couldn't load your year. Try again.");
    return data;
  }, [user]);

  const load = useCallback(async () => {
    const id = ++latest.current;
    setLoading(true);
    setError('');
    try {
      const data = await request(year ? `?year=${year}` : '');
      if (id === latest.current) setReview(data);
    } catch (err) {
      if (id === latest.current) setError(err.message);
    }
    if (id === latest.current) setLoading(false);
  }, [request, year]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- loads whenever the year changes
  useEffect(() => { load(); }, [load]);

  const shown = year || review?.year;
  const thisYear = review ? Number(review.today.slice(0, 4)) : null;
  const inProgress = review && review.year === thisYear && !review.today.endsWith('-12-31');
  const through = review && review.year === thisYear ? Number(review.today.slice(5, 7)) : 12;
  // An old year stays on screen, dimmed, while the next one loads — but never
  // under the wrong year's heading if that load fails.
  const stale = review && shown !== review.year;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <button className={styles.backBtn} onClick={onClose}>&larr; Back</button>
        <div className={styles.titleRow}>
          <h1 className={styles.title}>{shown ? `Your ${shown}` : 'Your year'} in review</h1>
          {review && (
            <div className={styles.stepper}>
              <button onClick={() => setYear(shown - 1)} disabled={shown <= 2000} aria-label={`Show ${shown - 1}`}>&lsaquo;</button>
              <span>{shown}</span>
              <button onClick={() => setYear(shown + 1)} disabled={shown >= thisYear} aria-label={`Show ${shown + 1}`}>&rsaquo;</button>
            </div>
          )}
        </div>
        {inProgress && !stale && <p className={styles.subtitle}>So far, through {shortDate(review.today)}.</p>}
      </header>

      {error && <div className={styles.errorBox} role="alert">{error} <button className={styles.linkBtn} onClick={load}>Try again</button></div>}
      {!review && loading && <p className={styles.loading} role="status">Gathering your year from five apps…</p>}

      {review && !(stale && error) && (
        <main className={`${styles.body} ${loading ? styles.dim : ''}`} aria-busy={loading}>
          <nav className={styles.hero} aria-label="Jump to an app">
            {APPS.map(({ key, name, headline }) => {
              const app = review.apps[key];
              const [label, value] = app.status === 'ok' ? headline(app.data) : [app.status === 'setup' ? 'Not connected' : "Couldn't load", '–'];
              return (
                <button key={key} className={styles[key]} onClick={() => document.getElementById(`yr-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
                  <span className={styles.heroApp}>{name}</span>
                  <span className={styles.heroValue}>{value}</span>
                  <span className={styles.heroLabel}>{label}</span>
                </button>
              );
            })}
          </nav>

          {APPS.map(entry => {
            const { key, name, Body, has } = entry;
            const app = review.apps[key];
            const empty = app.status === 'ok' && !has(app.data);
            return (
              <section key={key} id={`yr-${key}`} className={`${styles.section} ${styles[key]}`}>
                <h2 className={styles.appName}>{name}</h2>
                {app.status === 'ok' && !empty && <Body d={app.data} through={through} year={review.year} color="var(--app)" />}
                {empty && <p className={styles.quiet}>Nothing logged in {review.year}.</p>}
                {app.status === 'setup' && (key === 'sudoku' ? <SudokuConnect request={request} onDone={load} /> : <p className={styles.quiet}>Not connected. {app.reason}</p>)}
                {app.status === 'error' && <p className={styles.quiet}>{app.reason} <button className={styles.linkBtn} onClick={load}>Try again</button></p>}
              </section>
            );
          })}
        </main>
      )}
    </div>
  );
}
