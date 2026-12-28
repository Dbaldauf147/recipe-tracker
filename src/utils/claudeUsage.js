/**
 * Claude usage: parse Claude Code transcripts, roll them up per day, price
 * them at API rates, and work out what it would take to fit a monthly budget.
 *
 * Where the numbers come from
 * ---------------------------
 * Claude Code writes every session to ~/.claude/projects/<project>/<session>.jsonl
 * (subagents under <session>/subagents/). Each assistant line carries the API
 * `message.usage` block — input, output, cache-write and cache-read tokens —
 * plus the model, the session's cwd and a timestamp. One API message is spread
 * over several lines (one per content block) that repeat the same usage, and a
 * resumed session copies earlier lines into its new file, so everything is
 * de-duplicated by message id + request id before it is counted.
 *
 * Cost is the API-list-price equivalent of those tokens. A subscription is not
 * billed that way (it meters usage windows, not dollars), so "cost" here is the
 * yardstick for comparing months and models, not a bill.
 *
 * Pure module: no Firebase, no DOM — the page, the Node export script and the
 * tests all share it.
 */

// $ per million tokens. cacheRead is listed where it isn't the usual 0.1× input.
// Cache writes are priced at 1.25× input (5-minute TTL) and 2× input (1-hour).
const PRICES = [
  // [prefix, input, output, cacheRead]
  ['claude-fable-5-2', 8, 40, 0.2],
  ['claude-mythos-5-2', 8, 40, 0.2],
  ['claude-fable-5', 10, 50],
  ['claude-mythos-5', 10, 50],
  ['claude-mythos', 10, 50],
  ['claude-opus-5-6', 4, 20, 0.2],
  ['claude-opus-5-5', 4, 20, 0.2],
  ['claude-opus-5', 5, 25],
  ['claude-opus-4-8', 5, 25],
  ['claude-opus-4-7', 5, 25],
  ['claude-opus-4-6', 5, 25],
  ['claude-opus-4-5', 5, 25],
  ['claude-opus-4', 15, 75],
  ['claude-3-opus', 15, 75],
  ['claude-sonnet-5-6', 2, 10, 0.1],
  ['claude-sonnet-5-5', 2, 10, 0.1],
  ['claude-sonnet-5', 2, 10],
  ['claude-sonnet-4', 3, 15],
  ['claude-3-7-sonnet', 3, 15],
  ['claude-3-5-sonnet', 3, 15],
  ['claude-haiku-5-5', 0.1, 0.5, 0.01],
  ['claude-haiku-4-5', 1, 5],
  ['claude-3-5-haiku', 0.8, 4],
  ['claude-3-haiku', 0.25, 1.25],
];

/** Fixed display order of model families (cheapest last). */
export const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku', 'other'];
export const FAMILY_LABELS = { fable: 'Fable / Mythos', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', other: 'Other' };

/** The model a "move it down a tier" scenario prices traffic at. */
export const CHEAPER_MODEL = { fable: 'claude-opus-5-5', opus: 'claude-sonnet-5-5', sonnet: 'claude-haiku-5-5' };

export function modelFamily(model) {
  const m = String(model || '').toLowerCase();
  if (m.includes('fable') || m.includes('mythos')) return 'fable';
  if (m.includes('opus')) return 'opus';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('haiku')) return 'haiku';
  return 'other';
}

/** Normalise "us.anthropic.claude-opus-4-5-20251101-v1:0" → "claude-opus-4-5". */
export function normalizeModel(model) {
  let m = String(model || '').toLowerCase().trim();
  const at = m.indexOf('claude-');
  if (at > 0) m = m.slice(at);
  m = m.replace(/[@:].*$/, '').replace(/-v\d+$/, '').replace(/-\d{8}$/, '').replace(/\[.*\]$/, '');
  return m;
}

export function priceFor(model) {
  const m = normalizeModel(model);
  // Longest matching prefix wins, so claude-opus-4-5 beats claude-opus-4.
  let best = null;
  for (const row of PRICES) {
    if (m.startsWith(row[0]) && (!best || row[0].length > best[0].length)) best = row;
  }
  if (!best) return null;
  const [, input, output, cacheRead] = best;
  return { input, output, cacheRead: cacheRead ?? input * 0.1, cacheWrite5m: input * 1.25, cacheWrite1h: input * 2 };
}

/** Dollar cost of a token bundle at a model's list price. */
export function tokenCost(model, t, { fast = false } = {}) {
  const p = priceFor(model);
  if (!p) return 0;
  const dollars = (
    (t.input || 0) * p.input
    + (t.output || 0) * p.output
    + (t.cacheRead || 0) * p.cacheRead
    + (t.cacheW5m || 0) * p.cacheWrite5m
    + (t.cacheW1h || 0) * p.cacheWrite1h
  ) / 1e6;
  return fast ? dollars * 2 : dollars;
}

/**
 * Last path segment of a cwd, e.g. "C:\\Users\\dan\\OneDrive\\PrepDay" → "PrepDay".
 * A session in a git worktree (PrepDay/.claude/worktrees/some-name) belongs to
 * the repo it was made from, not to a project called "some-name".
 */
export function projectName(cwd, fallback = '') {
  const parts = String(cwd || '').replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '').split(/[\\/]+/).filter(Boolean);
  if (parts.length) return parts[parts.length - 1];
  // Claude Code's folder names are the cwd with separators turned into dashes.
  const f = String(fallback || '').replace(/--claude-worktrees-.*$/, '').replace(/^-+/, '');
  return f ? f.split('-').filter(Boolean).pop() : 'unknown';
}

/** Local-calendar day (YYYY-MM-DD) of an ISO timestamp. */
export function localDay(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/**
 * Parse one transcript file into usage records. `seen` is shared across files
 * so a message counted in one file is skipped in the next.
 */
export function parseTranscript(text, { folder = '', seen = new Set() } = {}) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line || !line.includes('"usage"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const msg = d?.message;
    const u = msg?.usage;
    if (d?.type !== 'assistant' || !u || !msg.model || msg.model === '<synthetic>') continue;
    const key = `${msg.id || d.uuid}|${d.requestId || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const day = localDay(d.timestamp);
    if (!day) continue;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
    const w5m = u.cache_creation ? (u.cache_creation.ephemeral_5m_input_tokens || 0)
      : (u.cache_creation_input_tokens || 0);
    const t = {
      input: u.input_tokens || 0,
      output: u.output_tokens || 0,
      cacheRead: u.cache_read_input_tokens || 0,
      cacheW5m: w5m,
      cacheW1h: w1h,
    };
    const fast = u.speed === 'fast';
    out.push({
      day,
      project: projectName(d.cwd, folder),
      model: normalizeModel(msg.model),
      session: d.sessionId || '',
      sidechain: !!d.isSidechain,
      effort: d.effort || '',
      ...t,
      cost: tokenCost(msg.model, t, { fast }),
    });
  }
  return out;
}

const round6 = n => Math.round(n * 1e6) / 1e6;

/**
 * Roll records up to one row per source/day/project/model — the unit that is
 * stored. `sessions` counts distinct sessions within that row.
 */
export function aggregateRecords(records, source = 'default') {
  const rows = new Map();
  const sessions = new Map();
  for (const r of records) {
    const key = `${source}|${r.day}|${r.project}|${r.model}`;
    let row = rows.get(key);
    if (!row) {
      row = { source, day: r.day, project: r.project, model: r.model,
        msgs: 0, sessions: 0, sub: 0, input: 0, output: 0, cacheRead: 0, cacheW: 0, cost: 0, effort: {} };
      rows.set(key, row);
      sessions.set(key, new Set());
    }
    row.msgs += 1;
    if (r.sidechain) row.sub += 1;
    row.input += r.input;
    row.output += r.output;
    row.cacheRead += r.cacheRead;
    row.cacheW += r.cacheW5m + r.cacheW1h;
    row.cost += r.cost;
    if (r.effort) row.effort[r.effort] = (row.effort[r.effort] || 0) + 1;
    if (r.session) sessions.get(key).add(r.session);
  }
  return [...rows.entries()].map(([key, row]) => ({ ...row, sessions: sessions.get(key).size, cost: round6(row.cost) }));
}

export const rowKey = r => `${r.source}|${r.day}|${r.project}|${r.model}`;

/**
 * Merge a fresh import into what's stored. A day that appears in the import is
 * replaced wholesale for that source (the import saw that day's full logs);
 * days it doesn't cover are kept — Claude Code prunes old transcripts, so the
 * stored history is the only copy of them.
 */
export function mergeRows(existing, incoming) {
  const covered = new Set(incoming.map(r => `${r.source}|${r.day}`));
  const kept = (existing || []).filter(r => !covered.has(`${r.source}|${r.day}`));
  return [...kept, ...incoming].sort((a, b) => a.day.localeCompare(b.day) || rowKey(a).localeCompare(rowKey(b)));
}

/** Rows added together where `keyOf` matches, effort counts included. */
export function sumRows(rows, keyOf = rowKey) {
  const out = new Map();
  for (const r of rows || []) {
    const e = out.get(keyOf(r));
    if (!e) { out.set(keyOf(r), { ...r, effort: { ...r.effort } }); continue; }
    addInto(e, r);
    e.cost = round6(e.cost);
    for (const [k, n] of Object.entries(r.effort || {})) e.effort[k] = (e.effort[k] || 0) + n;
  }
  return [...out.values()];
}

/** Stored month docs of the automatic log ({ rows: "<JSON>" }) → usage rows. */
export function loggedRows(docs) {
  return (docs || []).flatMap(d => {
    try { return sanitizeRows(JSON.parse(d?.rows || '[]')); } catch { return []; }
  });
}

/**
 * Imported and automatically logged usage as one list. Both can hold the same
 * messages, so a day, project and model takes the fuller of the two, never the sum.
 */
export function combineRows(imported, logged) {
  const key = r => `${r.day}|${r.project}|${r.model}`;
  const out = new Map(sumRows(imported, key).map(r => [key(r), r]));
  for (const r of sumRows(logged, key)) if (!(out.get(key(r))?.msgs > r.msgs)) out.set(key(r), r);
  return [...out.values()];
}

/** Validate rows coming from an exported JSON file. */
export function sanitizeRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(r => r && /^\d{4}-\d{2}-\d{2}$/.test(r.day) && typeof r.model === 'string')
    .map(r => ({
      source: String(r.source || 'default'), day: r.day, project: String(r.project || 'unknown'), model: r.model,
      msgs: +r.msgs || 0, sessions: +r.sessions || 0, sub: +r.sub || 0,
      input: +r.input || 0, output: +r.output || 0, cacheRead: +r.cacheRead || 0, cacheW: +r.cacheW || 0,
      cost: +r.cost || 0, effort: r.effort && typeof r.effort === 'object' ? r.effort : {},
    }));
}

// ── Asks (prompts you typed) ──────────────────────────────────────────────
//
// `msgs` above counts API responses — one ask can take fifty of them — so asks
// are counted separately, from the prompt lines of the same transcripts.
// Stored as { source, day, project, count }. A day whose logs were read but held
// no prompt is stored with a 0, which is what tells it apart from a day
// imported before asks were counted (rows, but no ask entry): that one is
// unknown, not a day without asks.

// Things Claude Code writes as user lines that nobody typed as an ask: output
// of local commands, built-in slash commands (/clear, /model), shell escapes,
// background-task notices and interrupts. A skill run as a slash command starts
// with <command-message> instead, and does count — it sets Claude working.
const NOT_AN_ASK = /^\s*(<(command-name|local-command-[a-z]+|bash-(input|stdout|stderr)|task-notification|system-reminder|cross-session-message|teammate-message)\b|\[Request interrupted)/;

function askText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some(b => b?.type === 'tool_result')) return null;
  const typed = content.filter(b => b?.type === 'text' && !/^\s*<system-reminder>/.test(b.text || '')).map(b => b.text || '').join('\n');
  if (typed.trim()) return typed;
  return content.some(b => b?.type === 'image' || b?.type === 'document') ? '[attachment]' : null;
}

/**
 * The prompts a person sent, as { day, project }. `seen` is shared across files
 * because a resumed or forked session copies earlier lines into its new file.
 */
export function parseAsks(text, { folder = '', seen = new Set() } = {}) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line || !(line.includes('"type":"user"') || line.includes('"queued_command"'))) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    // A message sent while Claude is still working is logged as an attachment.
    const queued = d?.type === 'attachment' && d.attachment?.type === 'queued_command' ? d.attachment : null;
    if (d?.type !== 'user' && !queued) continue;
    if (d.isMeta || d.isSidechain || d.isCompactSummary || d.isVisibleInTranscriptOnly || d.toolUseResult !== undefined) continue;
    if (queued && (queued.isMeta || (queued.commandMode && queued.commandMode !== 'prompt'))) continue;
    const origin = (queued || d).origin?.kind;
    if (origin && origin !== 'human') continue;
    const body = askText(queued ? queued.prompt : d.message?.content);
    if (!body || !body.trim() || NOT_AN_ASK.test(body)) continue;
    const day = localDay(d.timestamp);
    if (!day) continue;
    const keys = [`ask|${d.timestamp}|${body.slice(0, 200)}`];
    const id = queued ? queued.source_uuid : d.uuid;
    if (id) keys.push(`ask|${id}`);
    const dup = keys.some(k => seen.has(k));
    keys.forEach(k => seen.add(k));
    if (!dup) out.push({ day, project: projectName(d.cwd, folder) });
  }
  return out;
}

/**
 * Roll asks up per source/day/project. `rows` are the usage rows from the same
 * import: their days were read too, so ones without a prompt get a 0.
 */
export function aggregateAsks(asks, rows, source = 'default') {
  const out = new Map();
  const add = (day, project, n) => {
    const key = `${day}|${project}`;
    const e = out.get(key) || { source, day, project, count: 0 };
    e.count += n;
    out.set(key, e);
  };
  for (const r of rows || []) add(r.day, r.project, 0);
  for (const a of asks) add(a.day, a.project, 1);
  return [...out.values()];
}

/** Same rule as mergeRows: an imported day replaces that source's stored day. */
export function mergeAsks(existing, incoming) {
  const covered = new Set(incoming.map(a => `${a.source}|${a.day}`));
  return [...(existing || []).filter(a => !covered.has(`${a.source}|${a.day}`)), ...incoming]
    .sort((a, b) => a.day.localeCompare(b.day) || a.source.localeCompare(b.source) || a.project.localeCompare(b.project));
}

export function sanitizeAsks(asks) {
  if (!Array.isArray(asks)) return [];
  return asks.filter(a => a && /^\d{4}-\d{2}-\d{2}$/.test(a.day))
    .map(a => ({ source: String(a.source || 'default'), day: a.day, project: String(a.project || 'unknown'), count: +a.count || 0 }));
}

/**
 * Asks per day over `days` → [{ day, asks }], where null means unknown rather
 * than none: before the first import that counted asks, after the last one
 * (`through`, a YYYY-MM-DD), or a day imported before asks were counted.
 */
export function askSeries({ asks = [], rows = [], through = null }, days) {
  const byDay = new Map();
  for (const a of asks) byDay.set(a.day, (byDay.get(a.day) || 0) + a.count);
  const read = new Set(rows.map(r => r.day));
  const known = [...byDay.keys()].sort();
  const last = [through, known[known.length - 1]].filter(Boolean).sort().pop();
  return days.map(day => {
    if (byDay.has(day)) return { day, asks: byDay.get(day) };
    const unknown = !known.length || day < known[0] || day > last || read.has(day);
    return { day, asks: unknown ? null : 0 };
  });
}

/** A stored day of asked text ({ asks: { id: { at, p, t } } }) → [{ id, at, project, text }], in the order asked. */
export function askList(doc) {
  return Object.entries(doc?.asks || {}).filter(([, a]) => a?.t && a.at)
    .map(([id, a]) => ({ id, at: a.at, project: a.p || 'unknown', text: a.t }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Rows or asks with folder names swapped for repo names. Imports can only see
 * the folder a session ran in; the logger, which can look at its git settings,
 * sends { folder: repo }. Without this the two would count the same work twice.
 */
export function withRepoNames(list, names) {
  return (list || []).map(x => (names && Object.hasOwn(names, x.project) ? { ...x, project: names[x.project] } : x));
}

/** Total asks per project, most first → [{ project, count }]; projects without any are left out. */
export function asksByProject(asks) {
  const out = new Map();
  for (const a of asks || []) out.set(a.project, (out.get(a.project) || 0) + a.count);
  return [...out.entries()].filter(([, count]) => count > 0).map(([project, count]) => ({ project, count }))
    .sort((a, b) => b.count - a.count || a.project.localeCompare(b.project));
}

/** Adds to each day of an askSeries its split: `projects`, as asksByProject. */
export function withProjects(series, asks) {
  const byDay = new Map();
  for (const a of asks || []) byDay.set(a.day, [...(byDay.get(a.day) || []), a]);
  return series.map(d => ({ ...d, projects: asksByProject(byDay.get(d.day)) }));
}

/** Stored month docs of the automatic log ({ asks: { id: { d, p } } }) → asks per day/project. */
export function loggedAsks(docs) {
  const out = new Map();
  for (const doc of docs || []) {
    for (const a of Object.values(doc?.asks || {})) {
      if (!a?.d) continue;
      const key = `${a.d}|${a.p}`;
      const e = out.get(key) || { source: 'logged', day: a.d, project: a.p || 'unknown', count: 0 };
      e.count += 1;
      out.set(key, e);
    }
  }
  return [...out.values()];
}

/**
 * Imported and automatically logged asks as one list. Both can hold the same
 * asks, so a day and project takes the larger count, never the sum.
 */
export function combineAsks(imported, logged) {
  const sum = list => {
    const m = new Map();
    for (const a of list || []) {
      const key = `${a.day}|${a.project}`;
      const e = m.get(key) || { day: a.day, project: a.project, count: 0 };
      e.count += a.count;
      m.set(key, e);
    }
    return m;
  };
  const out = sum(imported);
  for (const [key, a] of sum(logged)) if (!(out.get(key)?.count >= a.count)) out.set(key, a);
  return [...out.values()];
}

/**
 * How far the automatic log vouches for a day without asks: up to today while
 * it is being heard from, else only to the last time it was — a hook that broke
 * should leave gaps, not a run of zeros.
 */
export function loggedThrough(lastAt, today) {
  const last = lastAt ? localDay(lastAt) : null;
  if (!last) return null;
  return last >= addDays(today, -7) ? today : last;
}

/** Total and daily average over the known days of an askSeries. */
export function askTotals(series) {
  const known = series.filter(d => d.asks !== null);
  const total = known.reduce((s, d) => s + d.asks, 0);
  return { total, days: known.length, perDay: known.length ? total / known.length : 0 };
}

// ── Summaries ─────────────────────────────────────────────────────────────

const emptyTotals = () => ({ msgs: 0, sessions: 0, sub: 0, input: 0, output: 0, cacheRead: 0, cacheW: 0, cost: 0 });
function addInto(t, r) {
  for (const k of ['msgs', 'sessions', 'sub', 'input', 'output', 'cacheRead', 'cacheW', 'cost']) t[k] += r[k] || 0;
  return t;
}

export function totals(rows) {
  const t = rows.reduce(addInto, emptyTotals());
  const promptTokens = t.input + t.cacheRead + t.cacheW;
  return {
    ...t,
    // Share of prompt tokens served from cache — the biggest single lever on cost.
    cacheHitRate: promptTokens ? t.cacheRead / promptTokens : 0,
    costPerMsg: t.msgs ? t.cost / t.msgs : 0,
    subagentShare: t.msgs ? t.sub / t.msgs : 0,
  };
}

/** Group rows by an arbitrary key → [{ key, ...totals, byFamily }] sorted by cost desc. */
export function groupBy(rows, keyFn) {
  const groups = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups.entries()].map(([key, rs]) => ({ key, ...totals(rs), byFamily: costByFamily(rs) }))
    .sort((a, b) => b.cost - a.cost);
}

export function costByFamily(rows) {
  const out = Object.fromEntries(FAMILIES.map(f => [f, 0]));
  for (const r of rows) out[modelFamily(r.model)] += r.cost;
  return out;
}

export function addDays(day, n) {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localDay(d.toISOString());
}

/**
 * The average of each value and the six before it. Null until seven known
 * values run up to it: a null is a day nobody counted, not a zero.
 */
export function sevenDayAverage(values) {
  return values.map((_, i) => {
    const week = values.slice(Math.max(0, i - 6), i + 1);
    return week.length === 7 && week.every(Number.isFinite) ? week.reduce((s, v) => s + v, 0) / 7 : null;
  });
}

/** Rows whose day falls in the last `days` days ending at `today` inclusive. */
export function lastNDays(rows, days, today) {
  const from = addDays(today, -(days - 1));
  return rows.filter(r => r.day >= from && r.day <= today);
}

/** One point per day from `from` to `to` (zero-filled) with cost per family. */
export function dailySeries(rows, from, to) {
  const byDay = new Map();
  for (const r of rows) {
    if (r.day < from || r.day > to) continue;
    const e = byDay.get(r.day) || Object.fromEntries(FAMILIES.map(f => [f, 0]));
    e[modelFamily(r.model)] += r.cost;
    byDay.set(r.day, e);
  }
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const e = byDay.get(d) || Object.fromEntries(FAMILIES.map(f => [f, 0]));
    out.push({ day: d, ...e, total: FAMILIES.reduce((s, f) => s + e[f], 0) });
  }
  return out;
}

/** Cost per calendar month (YYYY-MM), with a full-month projection for the current one. */
export function monthlySeries(rows, today) {
  const months = new Map();
  for (const r of rows) {
    const m = r.day.slice(0, 7);
    const e = months.get(m) || Object.fromEntries(FAMILIES.map(f => [f, 0]));
    e[modelFamily(r.model)] += r.cost;
    months.set(m, e);
  }
  const thisMonth = today.slice(0, 7);
  return [...months.keys()].sort().map(m => {
    const e = months.get(m);
    const total = FAMILIES.reduce((s, f) => s + e[f], 0);
    let projected = null;
    if (m === thisMonth) {
      const dayOfMonth = Number(today.slice(8, 10));
      const [y, mo] = m.split('-').map(Number);
      const daysInMonth = new Date(y, mo, 0).getDate();
      projected = total / dayOfMonth * daysInMonth;
    }
    return { month: m, ...e, total, projected };
  });
}

// ── Getting under a budget ────────────────────────────────────────────────

/**
 * What a downgrade would save: the same tokens re-priced one tier down
 * (Fable → Opus 5.5, Opus → Sonnet 5.5, Sonnet → Haiku 5.5). Returns the
 * saving per family for moving ALL of that family's traffic.
 */
export function downgradeSavings(rows) {
  const out = { fable: 0, opus: 0, sonnet: 0 };
  for (const r of rows) {
    const fam = modelFamily(r.model);
    if (!(fam in out)) continue;
    // Stored rows merge the two cache-write TTLs; price them as 1-hour writes on
    // both sides, which is what Claude Code requests by default.
    const t = { input: r.input, output: r.output, cacheRead: r.cacheRead, cacheW1h: r.cacheW };
    const now = tokenCost(r.model, t);
    const then = tokenCost(CHEAPER_MODEL[fam], t);
    out[fam] += Math.max(0, now - then);
  }
  return out;
}

/**
 * The plan to land a 30-day spend at `target` dollars. Steps are applied in
 * order — move Fable work to Opus, then Opus work to Sonnet — taking only as
 * much of each as is needed; whatever is still over is a volume cut.
 */
export function budgetPlan(rows30, target) {
  const current = rows30.reduce((s, r) => s + r.cost, 0);
  const gap = current - target;
  const plan = { current, target, gap: Math.max(0, gap), underBudget: gap <= 0, steps: [], volumeCut: 0, after: current };
  if (gap <= 0) return plan;
  const savings = downgradeSavings(rows30);
  let remaining = gap;
  for (const fam of ['fable', 'opus']) {
    const s = savings[fam];
    if (s <= 0 || remaining <= 0) continue;
    const share = Math.min(1, remaining / s);
    plan.steps.push({ from: fam, to: modelFamily(CHEAPER_MODEL[fam]), share, saves: s * share, maxSaves: s });
    remaining -= s * share;
  }
  const afterSwitch = current - (gap - Math.max(0, remaining));
  if (remaining > 1e-9 && afterSwitch > 0) plan.volumeCut = Math.min(1, remaining / afterSwitch);
  plan.after = Math.max(target, afterSwitch * (1 - plan.volumeCut));
  return plan;
}

/**
 * Plain-language observations on how well the models are being used.
 * Each is { level: 'good' | 'tip', text }.
 */
export function usageInsights(rows) {
  const t = totals(rows);
  const fam = costByFamily(rows);
  const out = [];
  if (!t.msgs) return out;
  if (t.cacheHitRate >= 0.85) {
    out.push({ level: 'good', text: `${pct(t.cacheHitRate)} of prompt tokens came from cache — long sessions are reusing context well.` });
  } else {
    out.push({ level: 'tip', text: `Only ${pct(t.cacheHitRate)} of prompt tokens came from cache. Fewer, longer sessions per task (instead of many restarts) keep the cache warm.` });
  }
  const topShare = t.cost ? (fam.fable + fam.opus) / t.cost : 0;
  if (fam.fable / (t.cost || 1) > 0.2) {
    out.push({ level: 'tip', text: `${pct(fam.fable / t.cost)} of spend is on Fable/Mythos. Opus 5.5 handles most everyday coding at about half the price — save Fable for the hard problems.` });
  }
  if (topShare > 0.7) {
    out.push({ level: 'tip', text: `${pct(topShare)} of spend is on the top-tier models. Routine edits, renames and lookups run fine on Sonnet 5.5 at half Opus 5.5's price (/model sonnet).` });
  } else if (t.cost) {
    out.push({ level: 'good', text: `${pct(1 - topShare)} of spend is already on Sonnet/Haiku.` });
  }
  const effort = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.effort || {})) effort[k] = (effort[k] || 0) + v;
  const effortMsgs = Object.values(effort).reduce((a, b) => a + b, 0);
  const heavy = (effort.max || 0) + (effort.xhigh || 0);
  if (effortMsgs && heavy / effortMsgs > 0.3) {
    out.push({ level: 'tip', text: `${pct(heavy / effortMsgs)} of messages ran at xhigh/max effort. Medium is enough for most tasks and spends far fewer thinking tokens.` });
  }
  if (t.subagentShare > 0.4) {
    out.push({ level: 'tip', text: `${pct(t.subagentShare)} of messages came from subagents. Each one re-reads context from scratch, so fan-out is expensive — keep it for genuinely parallel work.` });
  }
  const outRatio = t.output / Math.max(1, t.input + t.cacheRead + t.cacheW);
  if (outRatio > 0.05) {
    out.push({ level: 'tip', text: `Output is ${pct(outRatio)} of prompt volume — output tokens cost 5× input, so asking for diffs instead of whole-file rewrites helps.` });
  }
  return out;
}

export function pct(x) {
  return `${Math.round((x || 0) * 100)}%`;
}

export function money(x) {
  const v = x || 0;
  if (Math.abs(v) >= 100) return `$${Math.round(v).toLocaleString()}`;
  return `$${v.toFixed(2)}`;
}

export function compactTokens(n) {
  const v = n || 0;
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}
