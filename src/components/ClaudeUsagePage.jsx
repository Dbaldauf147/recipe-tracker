import { useState, useEffect, useMemo, useRef } from 'react';
import { collection, doc, onSnapshot, runTransaction, setDoc } from 'firebase/firestore';
import { BarChart, ComposedChart, Line, Bar, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine, Legend } from 'recharts';
import { db } from '../firebase';
import {
  FAMILIES, FAMILY_LABELS, parseTranscript, aggregateRecords, mergeRows, sanitizeRows,
  totals, groupBy, costByFamily, lastNDays, dailySeries, monthlySeries, budgetPlan, usageInsights,
  parseAsks, aggregateAsks, mergeAsks, sanitizeAsks, askSeries, askTotals, combineAsks, loggedAsks, loggedThrough,
  asksByProject, withProjects, combineRows, loggedRows, askList, withRepoNames,
  localDay, addDays, modelFamily, money, pct, compactTokens, sevenDayAverage,
} from '../utils/claudeUsage';
import { cleanDeployments, mergeDeployments, readMonth, addToMonths, byMonth, completeSince } from '../utils/deploymentHistory';
import { useDeployments } from '../hooks/useDeployments';
import styles from './ClaudeUsagePage.module.css';

// Fixed family → hue mapping (categorical slots, never re-assigned by rank).
const FAMILY_COLORS = { fable: '#f2a600', opus: '#257de0', sonnet: '#f47230', haiku: '#00b894', other: '#9aa5b1' };
// Projects take these in order of all-time asks, so changing the range or the
// project filter never repaints them. Any beyond these share the "Other" grey.
const PROJECT_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'];
const OTHER_COLOR = '#9aa5b1';
const SOURCE_KEY = 'claude-usage-source';
const RANGES = [
  { key: 30, label: '30 days' },
  { key: 90, label: '90 days' },
  { key: 365, label: '1 year' },
];

const LOGGER_URL = 'https://www.prep-day.com/claude-asks.mjs';
const INSTALL = `curl -fsSL ${LOGGER_URL} -o claude-asks.mjs && node claude-asks.mjs install`;
const INSTALL_WIN = `curl.exe -fsSL ${LOGGER_URL} -o claude-asks.mjs; node claude-asks.mjs install`;
const CLOUD_SETUP = `if curl -fsSL --max-time 20 ${LOGGER_URL} -o /tmp/claude-asks.mjs; then
  node /tmp/claude-asks.mjs install --cloud || true
fi`;

const askLogDoc = uid => doc(db, 'users', uid, 'data', 'claudeAskLog');
const usageDoc = uid => doc(db, 'users', uid, 'data', 'claudeUsage');
const deploymentLogDoc = uid => doc(db, 'users', uid, 'data', 'deploymentLog');

function readSourceName() {
  try { return localStorage.getItem(SOURCE_KEY) || ''; } catch { return ''; }
}
function writeSourceName(v) {
  try { localStorage.setItem(SOURCE_KEY, v); } catch { /* private mode */ }
}

const shortDay = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const heardAt = (at, today) => {
  const day = localDay(at);
  return day === today ? `today, ${new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : shortDay(day);
};
const shortMonth = m => {
  const d = new Date(`${m}-15T12:00:00`);
  return `${d.toLocaleDateString('en-US', { month: 'short' })} ’${String(d.getFullYear()).slice(2)}`;
};

function CostTooltip({ active, payload, label, labelFormat }) {
  if (!active || !payload?.length) return null;
  const items = payload.filter(p => p.value > 0.0049);
  const total = payload.reduce((s, p) => s + (p.value || 0), 0);
  return (
    <div className={styles.tooltip}>
      <div className={styles.tooltipTitle}>{labelFormat(label)} · {money(total)}</div>
      {items.slice().reverse().map(p => (
        <div key={p.dataKey} className={styles.tooltipRow}>
          <span className={styles.swatch} style={{ background: p.color }} />
          <span>{FAMILY_LABELS[p.dataKey]}</span>
          <span className={styles.tooltipVal}>{money(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

const plural = (n, noun) => `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`;

function DayTooltip({ active, payload, colorOf, noun }) {
  const d = active && payload?.[0]?.payload;
  if (!d || d.asks === null) return null;
  return (
    <div className={styles.tooltip}>
      <div className={styles.tooltipTitle}>{shortDay(d.day)} · {plural(d.asks, noun)}</div>
      {d.projects.map(p => (
        <div key={p.project} className={styles.tooltipRow}>
          <span className={styles.swatch} style={{ background: colorOf(p.project) }} />
          <span>{p.project}</span>
          <span className={styles.tooltipVal}>{p.count}</span>
        </div>
      ))}
      {Number.isFinite(d.trend) && (
        <div className={styles.tooltipRow}>
          <span className={styles.trendSwatch} />
          <span>7-day average</span>
          <span className={styles.tooltipVal}>{d.trend.toFixed(1)}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Counts per day stacked by project; clicking a day opens or closes it. `series`
 * is as withProjects; days with a `trend` get it drawn as a line on top.
 */
function ProjectDayChart({ series, colors, colorOf, noun, dense, openDay, onDay }) {
  const inRange = asksByProject(series.flatMap(d => d.projects)).map(p => p.project);
  const named = [...colors.keys()].filter(p => inRange.includes(p));
  const rest = inRange.filter(p => !colors.has(p));
  const countIn = (d, names) => (d.asks === null ? null : d.projects.reduce((s, p) => s + (names.includes(p.project) ? p.count : 0), 0));
  const stacks = named.map(p => ({ name: p, color: colors.get(p), value: d => countIn(d, [p]) }));
  if (rest.length) stacks.push({ name: rest.length === 1 ? rest[0] : `Other (${rest.length})`, color: OTHER_COLOR, value: d => countIn(d, rest) });
  const hasTrend = series.some(d => Number.isFinite(d.trend));
  return (
    <div className={styles.chart}>
      <ResponsiveContainer width="100%" height={220}>
        <ComposedChart data={series} className={styles.clickable} onClick={e => { if (e?.activeLabel) onDay(d => (d === e.activeLabel ? null : e.activeLabel)); }} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap={dense ? 0 : 1}>
          <CartesianGrid vertical={false} stroke="var(--color-border-light)" />
          <XAxis dataKey="day" tickFormatter={shortDay} tick={{ fontSize: 11, fill: 'var(--color-text-muted)' }} axisLine={false} tickLine={false} minTickGap={24} />
          <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--color-text-muted)' }} axisLine={false} tickLine={false} width={44} />
          <Tooltip cursor={{ fill: 'var(--color-surface-alt)' }} content={<DayTooltip colorOf={colorOf} noun={noun} />} />
          {stacks.map(s => (
            <Bar key={s.name} name={s.name} dataKey={s.value} stackId="a" fill={s.color} isAnimationActive={false}>
              {openDay && series.map(d => <Cell key={d.day} fillOpacity={d.day === openDay ? 1 : 0.35} />)}
            </Bar>
          ))}
          {hasTrend && <Line dataKey="trend" stroke="var(--color-surface)" strokeWidth={5} dot={false} activeDot={false} isAnimationActive={false} />}
          {hasTrend && <Line dataKey="trend" stroke="var(--color-text)" strokeWidth={2} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} />}
        </ComposedChart>
      </ResponsiveContainer>
      <ul className={styles.legend}>
        {stacks.map(s => (
          <li key={s.name}><span className={styles.swatch} style={{ background: s.color }} />{s.name}</li>
        ))}
        {hasTrend && <li><span className={styles.trendSwatch} />7-day average</li>}
      </ul>
    </div>
  );
}

// Vercel deletes most deployments after about this long. Older days hold only
// leftovers, so averages and the trend leave them out.
const DEPLOYS_KEPT_DAYS = 30;

export function ClaudeUsagePage({ user, onClose }) {
  const [data, setData] = useState(null); // { rows, asks, asksThrough, sources, budget }
  const [log, setLog] = useState(null); // { key, lastAt, sources, usageSources, asks, rows } — the automatic log
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState(readSourceName);
  const [range, setRange] = useState(90);
  const [project, setProject] = useState('all');
  const [budgetDraft, setBudgetDraft] = useState('50');
  const [openDay, setOpenDay] = useState(null); // the day listed under the activity chart
  const [activity, setActivity] = useState('deployments'); // or 'asks'
  const live = useDeployments(user, range);
  const [saved, setSaved] = useState({ list: [], log: null }); // deployments kept after Vercel deletes them
  const deployments = useMemo(() => ({ ...live, list: live.list && mergeDeployments(saved.list, live.list) }), [live, saved.list]);
  const [dragOver, setDragOver] = useState(false);
  const folderInput = useRef(null);
  const fileInput = useRef(null);
  const today = localDay(new Date().toISOString());
  const keptFrom = addDays(today, -(DEPLOYS_KEPT_DAYS - 1));

  // These listeners stay open, so an ask logged or an import made anywhere shows
  // up here without a reload.
  useEffect(() => {
    if (!user?.uid) return;
    let budget = null;
    return onSnapshot(usageDoc(user.uid), snap => {
      const d = snap.exists() ? snap.data() : {};
      const next = { rows: sanitizeRows(d.rows || []), asks: sanitizeAsks(d.asks), asksThrough: d.asksThrough || {}, sources: d.sources || {}, budget: Number(d.budget) || 50 };
      setData(next);
      // Only when it changed: an unrelated update must not undo what is being typed.
      if (next.budget !== budget) setBudgetDraft(String(next.budget));
      budget = next.budget;
    }, err => {
      setLoadError(err.message || 'Could not load usage.');
      setData(d => d || { rows: [], asks: [], asksThrough: {}, sources: {}, budget: 50 });
    });
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;
    let meta = null;
    let asks = null;
    let rows = null;
    const show = () => { if (meta && asks && rows) setLog({ ...meta, asks, rows }); };
    const fail = err => setLoadError(err.message || 'Could not load logged asks.');
    const stops = [
      onSnapshot(askLogDoc(user.uid), snap => { meta = snap.exists() ? snap.data() : {}; show(); }, fail),
      onSnapshot(collection(db, 'users', user.uid, 'claudeAsks'), snap => { asks = loggedAsks(snap.docs.map(d => d.data())); show(); }, fail),
      onSnapshot(collection(db, 'users', user.uid, 'claudeUsageLog'), snap => { rows = loggedRows(snap.docs.map(d => d.data())); show(); }, fail),
    ];
    return () => stops.forEach(stop => stop());
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;
    const fail = err => setLoadError(err.message || 'Could not load saved deployments.');
    const stops = [
      onSnapshot(collection(db, 'users', user.uid, 'deployments'), snap => {
        const list = snap.docs.flatMap(d => { try { return readMonth(d.data()); } catch { return []; } });
        setSaved(s => ({ ...s, list }));
      }, fail),
      onSnapshot(deploymentLogDoc(user.uid), snap => setSaved(s => ({ ...s, log: snap.exists() ? snap.data() : null })), fail),
    ];
    return () => stops.forEach(stop => stop());
  }, [user?.uid]);

  /** Saves a deployment history file. `file.savedTo` is the last day it covers. */
  async function importDeployments(file) {
    const list = cleanDeployments(file.deployments);
    const months = Object.keys(byMonth(list));
    const ref = m => doc(db, 'users', user.uid, 'deployments', m);
    await runTransaction(db, async tx => {
      const log = (await tx.get(deploymentLogDoc(user.uid))).data();
      const docs = await Promise.all(months.map(m => tx.get(ref(m))));
      const next = addToMonths(Object.fromEntries(docs.map((d, i) => [months[i], d.data()])), list);
      for (const [m, d] of Object.entries(next)) tx.set(ref(m), d);
      // The file must reach what is already on record, or a hole is left between.
      const have = log?.completeFrom || keptFrom;
      if (file.completeFrom < have && file.savedTo >= have) {
        tx.set(deploymentLogDoc(user.uid), { completeFrom: file.completeFrom, savedTo: log?.savedTo || file.savedTo }, { merge: true });
      }
    });
    setActivity('deployments');
    return list.length;
  }

  async function createKey() {
    if (log?.key && !window.confirm('Make a new key? Computers and cloud environments using the current one stop logging until you update them.')) return;
    const secret = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
    const key = `${user.uid}.${secret}`;
    try {
      await setDoc(askLogDoc(user.uid), { key }, { merge: true });
      setLog(l => ({ ...l, key }));
    } catch (err) {
      setLoadError(err.message || 'Could not save the key.');
    }
  }

  async function persist(next) {
    setData(next);
    await setDoc(usageDoc(user.uid), { ...next, updatedAt: new Date().toISOString() });
  }

  async function importFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length || !data) return;
    const name = source.trim() || 'This computer';
    writeSourceName(name);
    setBusy(true);
    setStatus(`Reading ${files.length} file${files.length === 1 ? '' : 's'}…`);
    try {
      const seen = new Set();
      const records = [];
      const prompts = [];
      let exported = [];
      let exportedAsks = [];
      // How far each computer's asks are known, for telling 0 from not-imported.
      const through = {};
      let transcripts = 0;
      let deployed = 0;
      for (const f of files) {
        if (f.name.endsWith('.jsonl')) {
          transcripts += 1;
          const rel = f.webkitRelativePath || '';
          // <picked folder>/<project folder>/<session>.jsonl → the project folder.
          const parts = rel.split('/');
          const folder = parts.length > 2 ? parts[parts.length - (rel.includes('/subagents/') ? 4 : 2)] : '';
          const text = await f.text();
          records.push(...parseTranscript(text, { folder, seen }));
          prompts.push(...parseAsks(text, { folder, seen }));
        } else if (f.name.endsWith('.json')) {
          let parsed;
          try { parsed = JSON.parse(await f.text()); } catch { continue; }
          if (parsed?.kind === 'deployment-history') deployed += await importDeployments(parsed);
          if (parsed?.kind === 'claude-usage') {
            exported = exported.concat(sanitizeRows(parsed.rows));
            const asks = sanitizeAsks(parsed.asks);
            exportedAsks = exportedAsks.concat(asks);
            const day = localDay(parsed.exportedAt);
            if (day) for (const a of asks) if (!(through[a.source] > day)) through[a.source] = day;
          }
        }
      }
      const local = aggregateRecords(records, name);
      const incoming = [...local, ...exported];
      const localAsks = aggregateAsks(prompts, local, name);
      if (localAsks.length) through[name] = today;
      const incomingAsks = [...localAsks, ...exportedAsks];
      if (!incoming.length && deployed) {
        setStatus(`Imported ${plural(deployed, 'deployment')}.`);
        return;
      }
      if (!incoming.length) {
        setStatus(transcripts ? 'No Claude usage found in those transcripts.' : 'No transcripts (.jsonl) or exported usage files (.json) found.');
        return;
      }
      const sources = { ...data.sources };
      for (const s of new Set(incoming.map(r => r.source))) sources[s] = new Date().toISOString();
      const rows = mergeRows(data.rows, incoming);
      const asksThrough = { ...data.asksThrough };
      for (const [s, day] of Object.entries(through)) if (!(asksThrough[s] > day)) asksThrough[s] = day;
      await persist({ ...data, rows, asks: mergeAsks(data.asks, incomingAsks), asksThrough, sources });
      const askCount = incomingAsks.reduce((s, a) => s + a.count, 0);
      const t = totals(incoming);
      const days = new Set(incoming.map(r => r.day)).size;
      setStatus(`Imported ${askCount.toLocaleString()} asks and ${t.msgs.toLocaleString()} messages across ${days} day${days === 1 ? '' : 's'} (${money(t.cost)} at API prices).`);
    } catch (err) {
      setStatus(`Import failed: ${err.message || err}`);
    } finally {
      setBusy(false);
      if (folderInput.current) folderInput.current.value = '';
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function saveBudget() {
    const v = Math.max(1, Number(budgetDraft) || 50);
    setBudgetDraft(String(v));
    if (data && v !== data.budget) await persist({ ...data, budget: v });
  }

  async function removeSource(name) {
    if (!window.confirm(`Delete all stored usage imported from "${name}"?`)) return;
    const sources = { ...data.sources };
    delete sources[name];
    const asksThrough = { ...data.asksThrough };
    delete asksThrough[name];
    await persist({
      ...data, sources, asksThrough,
      rows: data.rows.filter(r => r.source !== name),
      asks: data.asks.filter(a => a.source !== name),
    });
  }

  // Everything below shows repo names; what is stored keeps the names it came with.
  const byRepo = useMemo(() => {
    const fix = list => withRepoNames(list, log?.repoNames);
    return { rows: fix(data?.rows), asks: fix(data?.asks), logRows: fix(log?.rows), logAsks: fix(log?.asks) };
  }, [data, log]);
  const allRows = useMemo(() => combineRows(byRepo.rows, byRepo.logRows), [byRepo]);
  const projects = useMemo(() => [...new Set([...groupBy(allRows, r => r.project).map(g => g.key), ...[...byRepo.asks, ...byRepo.logAsks].map(a => a.project), ...(deployments.list || []).map(d => d.repo)])], [allRows, byRepo, deployments.list]);
  const rows = useMemo(() => (project === 'all' ? allRows : allRows.filter(r => r.project === project)), [allRows, project]);

  const deployCounts = useMemo(() => (deployments.list || []).map(d => ({ day: localDay(d.at), project: d.repo, count: 1 })), [deployments.list]);

  // One set of colours for both charts and the project table.
  const colors = useMemo(() => new Map(asksByProject([...deployCounts, ...combineAsks(byRepo.asks, byRepo.logAsks)])
    .slice(0, PROJECT_COLORS.length).map((p, i) => [p.project, PROJECT_COLORS[i]])), [deployCounts, byRepo]);
  const colorOf = p => colors.get(p) || OTHER_COLOR;

  const deployFrom = completeSince(saved.log, keptFrom);
  const deploySeries = useMemo(() => {
    const mine = deployCounts.filter(d => project === 'all' || d.project === project);
    const days = dailySeries([], addDays(today, -(range - 1)), today).map(d => ({ day: d.day }));
    const series = withProjects(days, mine).map(d => ({ ...d, asks: d.projects.reduce((s, p) => s + p.count, 0) }));
    // Today is still filling up, so the trend stops at yesterday.
    const complete = deployFrom;
    const trend = sevenDayAverage(series.map(d => (d.day >= complete && d.day < today ? d.asks : null)));
    return series.map((d, i) => ({ ...d, trend: trend[i] }));
  }, [deployCounts, project, range, today, deployFrom]);
  const deployTotal = deploySeries.reduce((s, d) => s + d.asks, 0);
  const deployDays = deploySeries.filter(d => d.day >= deployFrom).length;
  const deployRate = deploySeries.slice(-deployDays).reduce((s, d) => s + d.asks, 0) / deployDays;

  const askView = useMemo(() => {
    const mine = list => (project === 'all' ? list : list.filter(x => x.project === project));
    const days = dailySeries([], addDays(today, -(range - 1)), today).map(d => d.day);
    const through = [...Object.values(data?.asksThrough || {}), loggedThrough(log?.lastAt, today)].filter(Boolean).sort().pop() || null;
    const all = combineAsks(byRepo.asks, byRepo.logAsks);
    const asks = mine(all);
    const series = withProjects(askSeries({ asks, rows: mine(byRepo.rows), through }, days), asks);
    const byProject = asksByProject(asks.filter(a => a.day >= days[0] && a.day <= today));
    return { series, through, byProject, ...askTotals(series) };
  }, [data, log, byRepo, project, range, today]);

  const view = useMemo(() => {
    const from = addDays(today, -(range - 1));
    const inRange = rows.filter(r => r.day >= from && r.day <= today);
    const rows30 = lastNDays(rows, 30, today);
    const prev30 = rows.filter(r => r.day >= addDays(today, -59) && r.day <= addDays(today, -30));
    const months = monthlySeries(rows, today);
    return {
      inRange,
      t: totals(inRange),
      t30: totals(rows30),
      prevCost: prev30.reduce((s, r) => s + r.cost, 0),
      fam: costByFamily(inRange),
      daily: dailySeries(rows, from, today),
      months: months.slice(-12),
      thisMonth: months.find(m => m.month === today.slice(0, 7)),
      plan: budgetPlan(rows30, data?.budget || 50),
      insights: usageInsights(rows30.length ? rows30 : inRange),
      byProject: groupBy(inRange, r => r.project),
      byModel: groupBy(inRange, r => r.model),
      hasPrev: rows.some(r => r.day < addDays(today, -29)),
    };
  }, [rows, range, today, data?.budget]);

  // The project table lists every project with usage or asks in the range: ones
  // known only from the ask log have no cost recorded yet.
  const projectGroups = useMemo(() => {
    const asks = new Map(askView.byProject.map(p => [p.project, p.count]));
    const known = new Set(view.byProject.map(g => g.key));
    return [
      ...view.byProject.map(g => ({ ...g, asks: asks.get(g.key) || 0 })),
      ...askView.byProject.filter(p => !known.has(p.project)).map(p => ({ key: p.project, asks: p.count, noUsage: true })),
    ];
  }, [askView, view]);

  const lastImport = Object.values(data?.sources || {}).sort().pop();
  const budget = data?.budget || 50;
  const empty = data && allRows.length === 0 && !log?.asks?.length;

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <button className={styles.backBtn} onClick={onClose}>← Back</button>
        <h1 className={styles.title}>Claude Usage</h1>
        <p className={styles.subtitle}>Claude Code across all your projects, priced at API rates and compared to a {money(budget)}/month target.</p>
      </div>

      {!data ? <div className={styles.loading}>Loading…</div> : (
        <div className={styles.body}>
          {loadError && <div className={styles.error}>{loadError}</div>}

          <section
            className={`${styles.card} ${styles.importCard} ${dragOver ? styles.dragOver : ''}`}
            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => { e.preventDefault(); setDragOver(false); importFiles(e.dataTransfer.files); }}
          >
            <div className={styles.importRow}>
              <label className={styles.field}>
                <span>This computer</span>
                <input value={source} placeholder="e.g. Work laptop" onChange={e => setSource(e.target.value)} />
              </label>
              <button className={styles.primaryBtn} disabled={busy} onClick={() => folderInput.current?.click()}>
                Import ~/.claude/projects folder
              </button>
              <button className={styles.secondaryBtn} disabled={busy} onClick={() => fileInput.current?.click()}>
                Import exported file
              </button>
              <input ref={folderInput} type="file" webkitdirectory="" directory="" multiple hidden onChange={e => importFiles(e.target.files)} />
              <input ref={fileInput} type="file" accept=".json,.jsonl" multiple hidden onChange={e => importFiles(e.target.files)} />
            </div>
            {status && <p className={styles.status} role="status">{status}</p>}
            <details className={styles.help} open={empty}>
              <summary>How importing works</summary>
              <p>Claude Code keeps a transcript of every session on the computer it ran on, in <code>~/.claude/projects</code> (one folder per project). Pick that folder and the page reads token counts from every project in it — the files never leave your browser; only daily totals (asks, tokens, cost) per project and model are saved to your account.</p>
              <ul>
                <li><strong>Mac:</strong> the folder is hidden — in the picker press <kbd>⌘</kbd><kbd>⇧</kbd><kbd>.</kbd> to show it, or go to <code>~/.claude/projects</code> with <kbd>⌘</kbd><kbd>⇧</kbd><kbd>G</kbd>.</li>
                <li><strong>Windows:</strong> <code>C:\Users\&lt;you&gt;\.claude\projects</code>.</li>
                <li><strong>Or from a terminal</strong> in this repo: <code>node scripts/claude-usage-export.mjs --source "Work laptop"</code>, then import the <code>claude-usage.json</code> it writes.</li>
              </ul>
              <p>Import from each computer under its own name; re-importing replaces the days it covers for that computer and keeps older history (Claude Code deletes transcripts after about 30 days, so import at least monthly). Cloud sessions on claude.ai keep their transcripts in the cloud container, so they only show up if you run the export script inside one.</p>
            </details>
          </section>

          <AskLogger log={log} onCreateKey={createKey} />

          {!empty && (
            <>
              <div className={styles.filters}>
                <div className={styles.segmented} role="tablist" aria-label="Time range">
                  {RANGES.map(r => (
                    <button key={r.key} role="tab" aria-selected={range === r.key}
                      className={range === r.key ? styles.segOn : ''} onClick={() => setRange(r.key)}>{r.label}</button>
                  ))}
                </div>
                <select className={styles.select} value={project} onChange={e => setProject(e.target.value)} aria-label="Project">
                  <option value="all">All projects</option>
                  {projects.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
                <label className={styles.budgetField}>
                  Monthly target $
                  <input type="number" min="1" value={budgetDraft} onChange={e => setBudgetDraft(e.target.value)}
                    onBlur={saveBudget} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} />
                </label>
              </div>

              <div className={styles.tiles}>
                <div className={styles.tile}>
                  <div className={styles.tileLabel}>Last 30 days</div>
                  <div className={styles.tileValue}>{money(view.t30.cost)}</div>
                  <div className={styles.tileSub}>
                    {view.hasPrev ? `${view.t30.cost >= view.prevCost ? '▲' : '▼'} ${money(Math.abs(view.t30.cost - view.prevCost))} vs prior 30 days` : 'API-price equivalent'}
                  </div>
                </div>
                <div className={styles.tile}>
                  <div className={styles.tileLabel}>This month (projected)</div>
                  <div className={styles.tileValue}>{Number(today.slice(8, 10)) < 3 ? money(view.thisMonth?.total || 0) : money(view.thisMonth?.projected || 0)}</div>
                  <div className={styles.tileSub}>
                    {Number(today.slice(8, 10)) < 3
                      ? 'too early in the month to project'
                      : (view.thisMonth?.projected || 0) > budget
                      ? `${(view.thisMonth.projected / budget).toFixed(1)}× the ${money(budget)} target`
                      : `within the ${money(budget)} target`}
                  </div>
                </div>
                <div className={styles.tile}>
                  <div className={styles.tileLabel}>Cache hit rate</div>
                  <div className={styles.tileValue}>{pct(view.t.cacheHitRate)}</div>
                  <div className={styles.tileSub}>of prompt tokens read from cache</div>
                </div>
                <div className={styles.tile}>
                  <div className={styles.tileLabel}>Messages</div>
                  <div className={styles.tileValue}>{view.t.msgs.toLocaleString()}</div>
                  <div className={styles.tileSub}>{money(view.t.costPerMsg)} each · {compactTokens(view.t.output)} output tokens</div>
                </div>
              </div>
              <p className={styles.note}>
                {Object.keys(log?.usageSources || {}).length > 0
                  ? 'Updates live, as Claude finishes each turn on a computer or cloud environment with logging set up.'
                  : `Asks update live, as Claude finishes each turn. Cost, cache and messages only change when you import${lastImport ? `, last on ${shortDay(localDay(lastImport))}` : ''}. To make them live too, run the install command above again.`}
              </p>

              <section className={styles.card}>
                <div className={styles.activityHead}>
                  <h2 className={styles.cardTitle}>{activity === 'deployments' ? 'Vercel deployments per day' : 'Asks per day by project'}
                    {activity === 'deployments' && deployments.list && <span className={styles.cardHint}>{plural(deployTotal, 'deployment')} · {deployRate.toFixed(1)} a day{range > deployDays ? ` over the last ${deployDays} days` : ''}</span>}
                    {activity === 'asks' && askView.days > 0 && <span className={styles.cardHint}>{plural(askView.total, 'ask')} · {askView.perDay.toFixed(1)} a day</span>}
                  </h2>
                  <div className={styles.segmented} role="tablist" aria-label="Activity">
                    {[['deployments', 'Deployments'], ['asks', 'Asks']].map(([key, label]) => (
                      <button key={key} role="tab" aria-selected={activity === key} className={activity === key ? styles.segOn : ''} onClick={() => setActivity(key)}>{label}</button>
                    ))}
                  </div>
                </div>
                {activity === 'deployments' ? (
                  <>
                    <DeploymentStatus state={deployments} />
                    {deployments.list && (
                      <>
                        <ProjectDayChart series={deploySeries} colors={colors} colorOf={colorOf} noun="deployment" dense={range > 90} openDay={openDay} onDay={setOpenDay} />
                        <p className={styles.note}>Production deployments on Vercel, so each merged change counts once and previews are left out. Click a day to see them. Refreshes every minute.
                          {range > deployDays && deployFrom < keptFrom && ` Your saved history starts on ${shortDay(deployFrom)}.`}
                          {range > deployDays && deployFrom === keptFrom && ` Days before ${shortDay(deployFrom)} are incomplete, because Vercel deletes most deployments after about ${DEPLOYS_KEPT_DAYS} days, so the trend line leaves them out. Prep Day saves new ones every day.`}</p>
                        {openDay && <DayDeployments list={deployments.list} day={openDay} today={today} project={project} colorOf={colorOf} onDay={setOpenDay} />}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    {askView.days > 0
                      ? <ProjectDayChart series={askView.series} colors={colors} colorOf={colorOf} noun="ask" dense={range > 90} openDay={openDay} onDay={setOpenDay} />
                      : <p className={styles.note}>No asks counted in this range yet. Set up automatic logging above, or import your transcripts again — earlier imports only kept token counts.</p>}
                    <p className={styles.note}>
                      An ask is a prompt you sent; Claude's replies, tool calls and subagents don't count. Click a day to see what you asked.
                      {askView.through && askView.through < today && ` Counted through ${shortDay(askView.through)} — days after that are blank, here and in the weekly email.`}
                    </p>
                    {openDay && (
                      <DayAsks key={openDay} uid={user.uid} names={log?.repoNames} day={openDay} today={today} project={project} colorOf={colorOf}
                        counted={askView.series.find(d => d.day === openDay)?.projects || []} onDay={setOpenDay} />
                    )}
                  </>
                )}
              </section>

              <section className={styles.card}>
                <h2 className={styles.cardTitle}>Daily cost by model</h2>
                <div className={styles.chart}>
                  <ResponsiveContainer width="100%" height={260}>
                    <BarChart data={view.daily} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap={range > 90 ? 0 : 1}>
                      <CartesianGrid vertical={false} stroke="var(--color-border-light)" />
                      <XAxis dataKey="day" tickFormatter={shortDay} tick={{ fontSize: 11, fill: 'var(--color-text-muted)' }} axisLine={false} tickLine={false} minTickGap={24} />
                      <YAxis tickFormatter={v => `$${v}`} tick={{ fontSize: 11, fill: 'var(--color-text-muted)' }} axisLine={false} tickLine={false} width={44} />
                      <Tooltip cursor={{ fill: 'var(--color-surface-alt)' }} content={<CostTooltip labelFormat={shortDay} />} />
                      <Legend formatter={k => FAMILY_LABELS[k]} iconType="square" wrapperStyle={{ fontSize: 12 }} />
                      {FAMILIES.filter(f => view.fam[f] > 0).map(f => (
                        <Bar key={f} dataKey={f} stackId="c" fill={FAMILY_COLORS[f]} isAnimationActive={false} />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className={styles.card}>
                <h2 className={styles.cardTitle}>Monthly cost vs {money(budget)} target <span className={styles.cardHint}>dashed line</span></h2>
                <div className={styles.chart}>
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={view.months} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} stroke="var(--color-border-light)" />
                      <XAxis dataKey="month" tickFormatter={shortMonth} tick={{ fontSize: 11, fill: 'var(--color-text-muted)' }} axisLine={false} tickLine={false} />
                      <YAxis tickFormatter={v => `$${v}`} tick={{ fontSize: 11, fill: 'var(--color-text-muted)' }} axisLine={false} tickLine={false} width={44} />
                      <Tooltip cursor={{ fill: 'var(--color-surface-alt)' }} content={<CostTooltip labelFormat={shortMonth} />} />
                      <ReferenceLine y={budget} stroke="var(--color-text)" strokeDasharray="4 4" />
                      {FAMILIES.filter(f => view.months.some(m => m[f] > 0)).map(f => (
                        <Bar key={f} dataKey={f} stackId="m" fill={FAMILY_COLORS[f]} isAnimationActive={false} maxBarSize={48} />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {view.thisMonth && <p className={styles.note}>The current month is month-to-date; at this pace it ends near {money(view.thisMonth.projected)}.</p>}
              </section>

              <section className={styles.card}>
                <h2 className={styles.cardTitle}>Getting to {money(budget)} a month</h2>
                {view.plan.underBudget ? (
                  <p className={styles.good}>✓ The last 30 days came to {money(view.plan.current)} — already within {money(budget)}.</p>
                ) : (
                  <>
                    <p>The last 30 days came to <strong>{money(view.plan.current)}</strong> — {money(view.plan.gap)} over, so usage needs to come down by <strong>{pct(view.plan.gap / view.plan.current)}</strong> in cost terms. Cheapest route first:</p>
                    <ol className={styles.steps}>
                      {view.plan.steps.map(s => (
                        <li key={s.from}>
                          Move <strong>{pct(s.share)}</strong> of your {FAMILY_LABELS[s.from]} work to {FAMILY_LABELS[s.to]} — saves {money(s.saves)}
                          {s.share >= 1 ? ' (all of it)' : ''}.
                        </li>
                      ))}
                      {view.plan.volumeCut > 0 && (
                        <li>Then cut overall volume by <strong>{pct(view.plan.volumeCut)}</strong> (fewer or shorter sessions, fewer subagents) — switching models alone can't close the gap.</li>
                      )}
                    </ol>
                    <p className={styles.note}>In practice that's about {money(budget / 30)} a day, or {Math.max(0, Math.floor(budget / Math.max(0.0001, view.t30.costPerMsg))).toLocaleString()} messages a month at your current {money(view.t30.costPerMsg)} per message.</p>
                  </>
                )}
                <p className={styles.caveat}>Costs here are what the same tokens would cost on the API. Subscriptions don't bill per token — they cap usage per 5-hour window and per week — so treat the target as a yardstick, not an exact plan allowance.</p>
              </section>

              {view.insights.length > 0 && (
                <section className={styles.card}>
                  <h2 className={styles.cardTitle}>How well you're using the models <span className={styles.cardHint}>last 30 days</span></h2>
                  <ul className={styles.insights}>
                    {view.insights.map((i, n) => (
                      <li key={n} className={i.level === 'good' ? styles.insightGood : styles.insightTip}>
                        <span aria-hidden="true">{i.level === 'good' ? '✓' : '→'}</span>
                        <span><span className={styles.srOnly}>{i.level === 'good' ? 'Good: ' : 'Tip: '}</span>{i.text}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <div className={styles.twoCol}>
                <section className={styles.card}>
                  <h2 className={styles.cardTitle}>By project</h2>
                  <UsageTable groups={projectGroups} total={view.t.cost} swatch={g => colorOf(g.key)} showAsks />
                </section>
                <section className={styles.card}>
                  <h2 className={styles.cardTitle}>By model</h2>
                  <UsageTable groups={view.byModel} total={view.t.cost} swatch={g => FAMILY_COLORS[modelFamily(g.key)]} />
                </section>
              </div>

              <section className={styles.card}>
                <h2 className={styles.cardTitle}>Imported computers</h2>
                <ul className={styles.sources}>
                  {Object.entries(data.sources).sort().map(([name, at]) => (
                    <li key={name}>
                      <span><strong>{name}</strong> · last import {new Date(at).toLocaleDateString()}</span>
                      <button className={styles.linkBtn} onClick={() => removeSource(name)}>Remove</button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function CopyRow({ label, text }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { /* select it by hand */ }
  }
  return (
    <div className={styles.copyRow}>
      <div className={styles.copyHead}>
        <span>{label}</span>
        <button className={styles.copyBtn} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <pre className={styles.copyText}>{text}</pre>
    </div>
  );
}

function AskLogger({ log, onCreateKey }) {
  if (!log) return null;
  const sources = Object.entries(log.sources || {}).sort();
  const today = localDay(new Date().toISOString());
  const asksOnly = sources.map(([name]) => name).filter(name => !log.usageSources?.[name]);
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>Automatic logging</h2>
      {sources.length > 0 ? (
        <p className={styles.note}>
          On. Last heard from {sources.map(([name, at]) => `${name} (${heardAt(at, today)})`).join(', ')}.
        </p>
      ) : (
        <p className={styles.note}>Counts asks, tokens and cost as you work, on your computers and in cloud sessions, so there is nothing to import. It sends what you asked (the first 1,000 characters, with anything that looks like an API key removed), times, repo names, models and token counts, never what Claude wrote. Only your account can read it.</p>
      )}
      {asksOnly.length > 0 && (
        <p className={styles.note}>
          <strong>{asksOnly.join(', ')}</strong> {asksOnly.length === 1 ? 'sends' : 'send'} asks but not cost yet. Run the install command below there again to add it; your key is remembered.
        </p>
      )}
      {!log.key ? (
        <button className={styles.primaryBtn} onClick={onCreateKey}>Create logging key</button>
      ) : (
        <details className={styles.help} open={sources.length === 0}>
          <summary>Set up a computer or cloud environment</summary>
          <CopyRow label="Your logging key — keep it private" text={log.key} />
          <p><strong>On a computer</strong> (needs Node.js): run this in a terminal and paste the key when asked. It also sends the history still on that computer, about the last 30 days.</p>
          <CopyRow label="Mac or Linux" text={INSTALL} />
          <CopyRow label="Windows PowerShell" text={INSTALL_WIN} />
          <p><strong>For cloud sessions</strong>, in each environment's settings: allow the host <code>www.prep-day.com</code>, add the key as a network secret for it (header <code>Authorization</code>, prefix <code>Bearer</code>), and add this to the setup script. Sessions started after that are counted.</p>
          <CopyRow label="Setup script" text={CLOUD_SETUP} />
          <button className={styles.linkBtn} onClick={onCreateKey}>Replace key</button>
        </details>
      )}
    </section>
  );
}

function DayHead({ day, today, project, onDay }) {
  return (
    <div className={styles.dayHead}>
      <h3 className={styles.dayTitle}>
        {new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
        {project !== 'all' && ` · ${project}`}
      </h3>
      <button className={styles.dayBtn} aria-label="Previous day" onClick={() => onDay(addDays(day, -1))}>‹</button>
      <button className={styles.dayBtn} aria-label="Next day" disabled={day >= today} onClick={() => onDay(addDays(day, 1))}>›</button>
      <button className={styles.dayBtn} aria-label="Close" onClick={() => onDay(null)}>×</button>
    </div>
  );
}

const timeOf = at => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function RepoName({ name, colorOf }) {
  return <span className={styles.repo}><span className={styles.swatch} style={{ background: colorOf(name) }} />{name}</span>;
}

function DeploymentStatus({ state: { list, error, code } }) {
  if (code === 'no-token' || code === 'bad-token') {
    return (
      <div className={styles.note}>
        <p>{code === 'no-token' ? 'Prep Day needs a Vercel access token to read your deployments.' : 'Vercel refused the access token. It may have expired or been deleted.'}</p>
        <ol className={styles.steps}>
          <li>Create one at <a href="https://vercel.com/account/settings/tokens" target="_blank" rel="noreferrer">vercel.com/account/settings/tokens</a>, scoped to the team your projects are in.</li>
          <li>In Vercel, open the recipe-tracker project → Settings → Environment Variables, and save it as <code>DEPLOYMENTS_TOKEN</code> for Production, marked Sensitive.</li>
          <li>Redeploy recipe-tracker, then reload this page.</li>
        </ol>
      </div>
    );
  }
  if (error) return <p className={styles.note}>{error}</p>;
  return list ? null : <p className={styles.note}>Loading deployments…</p>;
}

const STATE_LABELS = { ERROR: 'Failed', CANCELED: 'Canceled', BLOCKED: 'Blocked', QUEUED: 'Queued', INITIALIZING: 'Building', BUILDING: 'Building' };

function DayDeployments({ list, day, today, project, colorOf, onDay }) {
  const shown = list.filter(d => localDay(d.at) === day && (project === 'all' || d.repo === project)).sort((a, b) => a.at - b.at);
  return (
    <div className={styles.dayAsks}>
      <DayHead day={day} today={today} project={project} onDay={onDay} />
      {shown.length > 0 ? (
        <table className={`${styles.table} ${styles.askTable}`}>
          <thead><tr><th>Time</th><th>Repo</th><th>Change</th></tr></thead>
          <tbody>
            {shown.map(d => (
              <tr key={d.id}>
                <td>{timeOf(d.at)}</td>
                <td><RepoName name={d.repo} colorOf={colorOf} /></td>
                <td>
                  {STATE_LABELS[d.state] && <strong className={d.state === 'ERROR' ? styles.failed : ''}>{STATE_LABELS[d.state]}: </strong>}
                  {d.url ? <a href={d.url} target="_blank" rel="noreferrer">{d.title || 'Deployment'}</a> : d.title || 'Deployment'}
                  {d.prUrl && <> · <a href={d.prUrl} target="_blank" rel="noreferrer">PR #{d.pr}</a></>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className={styles.note}>No deployments this day.</p>}
    </div>
  );
}

function DayAsks({ uid, names, day, today, project, colorOf, counted, onDay }) {
  const [asks, setAsks] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => onSnapshot(doc(db, 'users', uid, 'claudeAskText', day),
    snap => setAsks(askList(snap.data())),
    err => setError(err.message || 'Could not load the asks.')), [uid, day]);

  const shown = withRepoNames(asks, names).filter(a => project === 'all' || a.project === project);
  // Asks known only as a count still say which repo they were for.
  const untold = counted.map(c => ({ ...c, count: c.count - shown.filter(a => a.project === c.project).length })).filter(c => c.count > 0);
  const missing = untold.reduce((s, c) => s + c.count, 0);
  return (
    <div className={styles.dayAsks}>
      <DayHead day={day} today={today} project={project} onDay={onDay} />
      {error && <p className={styles.note}>{error}</p>}
      {!asks && !error && <p className={styles.note}>Loading…</p>}
      {asks && shown.length + missing > 0 && (
        <table className={`${styles.table} ${styles.askTable}`}>
          <thead><tr><th>Time</th><th>Repo</th><th>Question</th></tr></thead>
          <tbody>
            {shown.map(a => (
              <tr key={a.id}>
                <td>{timeOf(a.at)}</td>
                <td><RepoName name={a.project} colorOf={colorOf} /></td>
                <td>{a.text}</td>
              </tr>
            ))}
            {untold.map(c => (
              <tr key={c.project}>
                <td>–</td>
                <td><RepoName name={c.project} colorOf={colorOf} /></td>
                <td className={styles.untold}>{c.count === 1 ? 'Question not recorded' : `${c.count} questions not recorded`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {asks && missing > 0 && (
        <p className={styles.note}>
          Questions are missing for asks sent before the logger recorded them. {day >= addDays(today, -30)
            ? 'Running the install command above again fills in any still on that computer, and records new ones.'
            : 'Claude Code keeps about 30 days of history, so these are probably gone.'}
        </p>
      )}
      {asks && !shown.length && !missing && <p className={styles.note}>No asks recorded this day.</p>}
    </div>
  );
}

function UsageTable({ groups, total, swatch, showAsks }) {
  if (!groups.length) return <p className={styles.note}>No usage in this range.</p>;
  return (
    <table className={styles.table}>
      <thead>
        <tr><th>Name</th>{showAsks && <th>Asks</th>}<th>Cost</th><th>Share</th><th>Msgs</th><th>Cache</th></tr>
      </thead>
      <tbody>
        {groups.map(g => (
          <tr key={g.key}>
            <td className={styles.nameCell}>
              {swatch && <span className={styles.swatch} style={{ background: swatch(g) }} />}
              {g.key}
            </td>
            {showAsks && <td>{g.asks.toLocaleString()}</td>}
            <td>{g.noUsage ? '–' : money(g.cost)}</td>
            <td>{g.noUsage ? '–' : pct(total ? g.cost / total : 0)}</td>
            <td>{g.noUsage ? '–' : g.msgs.toLocaleString()}</td>
            <td>{g.noUsage ? '–' : pct(g.cacheHitRate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
