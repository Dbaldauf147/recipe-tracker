#!/usr/bin/env node
/**
 * Logs the asks you make to Claude Code and the tokens they use, for Prep Day's Claude Usage page
 * and weekly email.
 *
 *   node claude-asks.mjs install           on a computer (asks for your logging key)
 *   node claude-asks.mjs install --cloud   in a cloud environment's setup script
 *   node claude-asks.mjs sync              send everything still on this machine
 *   node claude-asks.mjs uninstall
 *
 * `install` copies this file into ~/.claude and adds a hook that runs it when
 * Claude finishes a turn. What it sends for each ask: a one-way fingerprint
 * (so nothing is counted twice), the time, the repo's name, and the
 * first 1,000 characters of what you typed, with anything that looks like an API
 * key taken out. For each reply: a fingerprint, time and project, plus the
 * model, effort level and token counts. And this machine's name, and which
 * folder name goes with which repo, for matching imported history. Never what
 * Claude wrote.
 *
 * In a cloud environment no key is stored here: the environment's network
 * secret for www.prep-day.com adds it to the request.
 *
 * Served as a static file and run on its own, so it can't import from src/.
 * readAsks and readUsage must agree with parseAsks and parseTranscript in
 * src/utils/claudeUsage.js — a test holds them together.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const URL_ = process.env.PREP_DAY_ASKS_URL || 'https://www.prep-day.com/api/claude-asks';
const DIR = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const SCRIPT = join(DIR, 'prep-day-asks.mjs');
const KEY_FILE = join(DIR, 'prep-day-asks.json');
const SENT_DIR = join(DIR, 'prep-day-sent'); // per session, how far its usage has been sent
const SETTINGS = join(DIR, 'settings.json');
const EVENTS = ['Stop', 'SessionEnd'];
const HOOK_DAYS = 7; // a turn re-sends the last week, which covers time offline
const BATCH = 500;
const TEXT_MAX = 1000;
const OVERLAP = 10 * 60000; // re-send a little, for subagent lines written late

const NOT_AN_ASK = /^\s*(<(command-name|local-command-[a-z]+|bash-(input|stdout|stderr)|task-notification|system-reminder|cross-session-message|teammate-message)\b|\[Request interrupted)/;

function askText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some(b => b?.type === 'tool_result')) return null;
  const typed = content.filter(b => b?.type === 'text' && !/^\s*<system-reminder>/.test(b.text || '')).map(b => b.text || '').join('\n');
  if (typed.trim()) return typed;
  return content.some(b => b?.type === 'image' || b?.type === 'document') ? '[attachment]' : null;
}

const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)|\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|(AKIA|ASIA)[A-Z0-9]{16}|xox[a-z]-[\w-]{10,}|AIza[\w-]{30,}|\w+\.[a-f0-9]{48})\b/g;

/** What an ask is listed as: a skill run as "/name args", keys removed, cut to length. */
function askLabel(body) {
  const tag = name => body.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1].trim() || '';
  const text = /^\s*<command-message>/.test(body) && tag('command-name')
    ? `${tag('command-name')} ${tag('command-args')}`
    : body.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  return Array.from(text.replace(SECRET, '[key removed]').trim()).slice(0, TEXT_MAX).join('');
}

function projectName(cwd, folder) {
  // A git worktree (PrepDay/.claude/worktrees/some-name) counts as its repo.
  const parts = String(cwd || '').replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '').split(/[\\/]+/).filter(Boolean);
  if (parts.length) return parts[parts.length - 1];
  return String(folder || '').replace(/--claude-worktrees-.*$/, '').split('-').filter(Boolean).pop() || 'unknown';
}

/** The repo a folder belongs to, from its git "origin" address; '' if it has none. */
export function repoName(cwd) {
  try {
    if (!cwd || !existsSync(cwd)) return '';
    let dir = cwd;
    while (!existsSync(join(dir, '.git'))) {
      if (dirname(dir) === dir) return '';
      dir = dirname(dir);
    }
    let git = join(dir, '.git');
    if (statSync(git).isFile()) { // a worktree or submodule points at the real one
      git = resolve(dir, readFileSync(git, 'utf8').match(/^gitdir:\s*(.+?)\s*$/m)[1]);
      const common = join(git, 'commondir');
      if (existsSync(common)) git = resolve(git, readFileSync(common, 'utf8').trim());
    }
    const origin = readFileSync(join(git, 'config'), 'utf8').split(/^\s*(?=\[)/m).find(s => s.startsWith('[remote "origin"]'));
    const url = origin?.match(/^\s*url\s*=\s*(.+?)\s*$/m)?.[1] || '';
    return url.replace(/[\\/]+$/, '').replace(/\.git$/, '').split(/[\\/:]/).pop();
  } catch { return ''; }
}

const WORKTREE = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+).*$/;
const repos = new Map(); // cwd → repo name
const folders = new Map(); // folder name → the repo names it was seen with

/** Repo name where the folder has one, else the folder's own name. */
function projectOf(cwd, folder) {
  const name = projectName(cwd, folder);
  const home = String(cwd || '').replace(WORKTREE, '');
  if (!repos.has(home)) repos.set(home, repoName(home));
  const project = repos.get(home) || name;
  for (const n of [name, String(cwd || '').match(WORKTREE)?.[1]]) {
    if (n) folders.set(n, (folders.get(n) || new Set()).add(project));
  }
  return project;
}

/** { folder: repo } where they differ, leaving out any name that could mean two things. */
export function folderNames(seen = folders) {
  const used = new Set([...seen.values()].flatMap(s => [...s]));
  return Object.fromEntries([...seen].filter(([n, s]) => s.size === 1 && !used.has(n)).map(([n, s]) => [n, [...s][0]]));
}

/** The asks in one transcript → [{ id, at, project, text }]. */
export function readAsks(text, { folder = '', seen = new Set() } = {}) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line || !(line.includes('"type":"user"') || line.includes('"queued_command"'))) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const queued = d?.type === 'attachment' && d.attachment?.type === 'queued_command' ? d.attachment : null;
    if (d?.type !== 'user' && !queued) continue;
    if (d.isMeta || d.isSidechain || d.isCompactSummary || d.isVisibleInTranscriptOnly || d.toolUseResult !== undefined) continue;
    if (queued && (queued.isMeta || (queued.commandMode && queued.commandMode !== 'prompt'))) continue;
    const origin = (queued || d).origin?.kind;
    if (origin && origin !== 'human') continue;
    const body = askText(queued ? queued.prompt : d.message?.content);
    if (!body || !body.trim() || NOT_AN_ASK.test(body)) continue;
    if (Number.isNaN(Date.parse(d.timestamp))) continue;
    // Time + text survives a session being resumed or forked into a new file.
    const id = createHash('sha256').update(`${d.timestamp}|${body.slice(0, 200)}`).digest('hex').slice(0, 16);
    const keys = [id, queued ? queued.source_uuid : d.uuid].filter(Boolean);
    const dup = keys.some(k => seen.has(k));
    keys.forEach(k => seen.add(k));
    if (!dup) out.push({ id, at: d.timestamp, project: projectOf(d.cwd, folder), text: askLabel(body) });
  }
  return out;
}

/** The API messages in one transcript, one entry each however many lines they span. */
export function readUsage(text, { folder = '', seen = new Set() } = {}) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line || !line.includes('"usage"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const msg = d?.message;
    const u = msg?.usage;
    if (d?.type !== 'assistant' || !u || !msg.model || msg.model === '<synthetic>') continue;
    const key = `${msg.id || d.uuid}|${d.requestId || ''}`;
    if (seen.has(key) || Number.isNaN(Date.parse(d.timestamp))) continue;
    seen.add(key);
    const w = u.cache_creation;
    out.push({
      id: createHash('sha256').update(key).digest('hex').slice(0, 16),
      at: d.timestamp,
      project: projectOf(d.cwd, folder),
      model: msg.model,
      effort: d.effort || '',
      sub: !!d.isSidechain,
      fast: u.speed === 'fast',
      tokens: [u.input_tokens || 0, u.output_tokens || 0, u.cache_read_input_tokens || 0,
        w ? w.ephemeral_5m_input_tokens || 0 : u.cache_creation_input_tokens || 0, w?.ephemeral_1h_input_tokens || 0],
    });
  }
  return out;
}

const isCloud = () => process.env.CLAUDE_CODE_REMOTE === 'true';

function savedKey() {
  try { return JSON.parse(readFileSync(KEY_FILE, 'utf8')).key || ''; } catch { return ''; }
}

async function post(asks, usage, key) {
  const body = JSON.stringify({ source: isCloud() ? 'Cloud' : hostname(), asks, usage, names: folderNames() });
  if (process.env.HTTPS_PROXY || process.env.https_proxy) {
    // Node's fetch ignores the proxy variables; curl honours them. Everything
    // goes in on stdin so the key never shows in the process list.
    const q = s => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const config = [`url = ${q(URL_)}`, 'header = "Content-Type: application/json"',
      ...(key ? [`header = ${q(`Authorization: Bearer ${key}`)}`] : []), `data-raw = ${q(body)}`].join('\n');
    const r = spawnSync('curl', ['-sS', '--max-time', '20', '-w', '\n%{http_code}', '-K', '-'], { input: config, encoding: 'utf8' });
    const status = Number(String(r.stdout || '').trim().split('\n').pop());
    if (status !== 200) throw new Error(status ? `Prep Day answered ${status}` : (r.stderr || 'could not reach Prep Day').trim());
    return;
  }
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Prep Day answered ${res.status}`);
}

/** Sends everything in batches. An empty send still checks the key. */
async function postAll(asks, usage, key) {
  for (let i = 0; i === 0 || i < Math.max(asks.length, usage.length); i += BATCH) {
    await post(asks.slice(i, i + BATCH), usage.slice(i, i + BATCH), key);
  }
}

function* transcripts(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* transcripts(p);
    else if (e.name.endsWith('.jsonl')) yield p;
  }
}

async function sync(key) {
  const root = join(DIR, 'projects');
  const seen = new Set();
  const asks = [];
  const usage = [];
  for (const f of transcripts(root)) {
    const text = readFileSync(f, 'utf8');
    const folder = relative(root, f).split(sep)[0];
    asks.push(...readAsks(text, { folder, seen }));
    usage.push(...readUsage(text, { folder, seen }));
  }
  await postAll(asks, usage, key);
  return asks.length;
}

/** Settings without this script's hooks, every other setting left as it was. */
export function withoutHook(settings) {
  const hooks = { ...(settings.hooks || {}) };
  for (const ev of EVENTS) {
    if (!Array.isArray(hooks[ev])) continue;
    hooks[ev] = hooks[ev]
      .map(g => (Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter(h => !String(h?.command || '').includes('prep-day-asks.mjs')) } : g))
      .filter(g => !Array.isArray(g?.hooks) || g.hooks.length);
    if (!hooks[ev].length) delete hooks[ev];
  }
  const out = { ...settings, hooks };
  if (!Object.keys(hooks).length) delete out.hooks;
  return out;
}

export function withHook(settings, command) {
  const out = withoutHook(settings);
  out.hooks = { ...(out.hooks || {}) };
  for (const ev of EVENTS) {
    out.hooks[ev] = [...(out.hooks[ev] || []), { hooks: [{ type: 'command', command, async: true, timeout: 30 }] }];
  }
  return out;
}

function editSettings(change) {
  let current = {};
  if (existsSync(SETTINGS)) {
    const raw = readFileSync(SETTINGS, 'utf8');
    try { current = raw.trim() ? JSON.parse(raw) : {}; } catch {
      throw new Error(`${SETTINGS} is not valid JSON, so it was left alone. Fix it and run this again.`);
    }
    copyFileSync(SETTINGS, `${SETTINGS}.before-prep-day`);
  }
  writeFileSync(SETTINGS, `${JSON.stringify(change(current), null, 2)}\n`);
}

function hookCommand() {
  const script = SCRIPT.replace(/\\/g, '/');
  if (process.platform === 'win32') return `node "${script}" hook`;
  // Apps opened from the dock may not have node's folder on their PATH.
  return `PATH="$PATH:${dirname(process.execPath)}" node "${script}" hook`;
}

async function install(cloud) {
  mkdirSync(DIR, { recursive: true });
  let key = '';
  if (!cloud) {
    key = savedKey();
    if (!key) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      key = (await rl.question('Paste your logging key from Prep Day (Gear → Claude Usage): ')).trim();
      rl.close();
    }
    const n = await sync(key); // before anything is written, so a bad key changes nothing
    writeFileSync(KEY_FILE, JSON.stringify({ key }), { mode: 0o600 });
    console.log(`Sent ${n} past asks.`);
  }
  const self = realpathSync(fileURLToPath(import.meta.url));
  if (!existsSync(SCRIPT) || realpathSync(SCRIPT) !== self) copyFileSync(self, SCRIPT);
  editSettings(s => withHook(s, hookCommand()));
  console.log('Installed. New Claude Code sessions log their asks and token use to Prep Day.');
}

async function hook() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const { transcript_path: path } = JSON.parse(raw);
  if (!path || !existsSync(path)) return;
  const since = Date.now() - HOOK_DAYS * 86400000;
  const folder = basename(dirname(path));
  const text = readFileSync(path, 'utf8');
  const asks = readAsks(text, { folder }).filter(a => Date.parse(a.at) >= since).slice(-BATCH);

  // A long session holds thousands of replies, so only those since the last
  // successful send go out. Prep Day skips any it has already counted.
  const mark = join(SENT_DIR, basename(path));
  let sent = 0;
  try { sent = Number(readFileSync(mark, 'utf8')) || 0; } catch { /* first send of this session */ }
  const seen = new Set();
  const usage = [text, ...[...transcripts(join(path.replace(/\.jsonl$/, ''), 'subagents'))].map(f => readFileSync(f, 'utf8'))]
    .flatMap(t => readUsage(t, { folder, seen }))
    .filter(u => Date.parse(u.at) >= Math.max(since, sent - OVERLAP));
  if (!asks.length && !usage.length) return;
  await postAll(asks, usage, savedKey());

  mkdirSync(SENT_DIR, { recursive: true });
  writeFileSync(mark, String(usage.reduce((max, u) => Math.max(max, Date.parse(u.at)), sent)));
  for (const f of readdirSync(SENT_DIR)) {
    const p = join(SENT_DIR, f);
    if (statSync(p).mtimeMs < since - 30 * 86400000) rmSync(p, { force: true });
  }
}

async function main([cmd, flag]) {
  if (cmd === 'hook') {
    // Never get in the way of a Claude session; the next turn sends it again.
    try { await hook(); } catch { /* offline, or the key is not set up yet */ }
    return;
  }
  try {
    if (cmd === 'install') await install(flag === '--cloud');
    else if (cmd === 'sync') console.log(`Sent ${await sync(savedKey())} asks.`);
    else if (cmd === 'uninstall') {
      if (existsSync(SETTINGS)) editSettings(withoutHook);
      for (const f of [KEY_FILE, SCRIPT, SENT_DIR]) rmSync(f, { force: true, recursive: true });
      console.log('Removed.');
    } else console.log('Usage: node claude-asks.mjs install [--cloud] | sync | uninstall');
  } catch (err) {
    console.error(/ 401$/.test(err.message) ? 'Prep Day did not accept that key. Copy it again from Gear → Claude Usage.' : err.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await main(process.argv.slice(2));
}
