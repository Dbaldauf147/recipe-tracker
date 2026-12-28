#!/usr/bin/env node
/**
 * Logs how many asks you make to Claude Code, for Prep Day's Claude Usage page
 * and weekly email.
 *
 *   node claude-asks.mjs install           on a computer (asks for your logging key)
 *   node claude-asks.mjs install --cloud   in a cloud environment's setup script
 *   node claude-asks.mjs sync              send everything still on this machine
 *   node claude-asks.mjs uninstall
 *
 * `install` copies this file into ~/.claude and adds a hook that runs it when
 * Claude finishes a turn. What it sends for each ask: a one-way fingerprint
 * (so nothing is counted twice), the time, and the project folder's name; plus
 * this machine's name. Never what you typed.
 *
 * In a cloud environment no key is stored here: the environment's network
 * secret for www.prep-day.com adds it to the request.
 *
 * Served as a static file and run on its own, so it can't import from src/.
 * readAsks must agree with parseAsks in src/utils/claudeUsage.js — a test holds
 * them together.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const URL_ = process.env.PREP_DAY_ASKS_URL || 'https://www.prep-day.com/api/claude-asks';
const DIR = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const SCRIPT = join(DIR, 'prep-day-asks.mjs');
const KEY_FILE = join(DIR, 'prep-day-asks.json');
const SETTINGS = join(DIR, 'settings.json');
const EVENTS = ['Stop', 'SessionEnd'];
const HOOK_DAYS = 7; // a turn re-sends the last week, which covers time offline
const BATCH = 500;

const NOT_AN_ASK = /^\s*(<(command-name|local-command-[a-z]+|bash-(input|stdout|stderr)|task-notification|system-reminder|cross-session-message|teammate-message)\b|\[Request interrupted)/;

function askText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some(b => b?.type === 'tool_result')) return null;
  const typed = content.filter(b => b?.type === 'text' && !/^\s*<system-reminder>/.test(b.text || '')).map(b => b.text || '').join('\n');
  if (typed.trim()) return typed;
  return content.some(b => b?.type === 'image' || b?.type === 'document') ? '[attachment]' : null;
}

function projectName(cwd, folder) {
  // A git worktree (PrepDay/.claude/worktrees/some-name) counts as its repo.
  const parts = String(cwd || '').replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '').split(/[\\/]+/).filter(Boolean);
  if (parts.length) return parts[parts.length - 1];
  return String(folder || '').replace(/--claude-worktrees-.*$/, '').split('-').filter(Boolean).pop() || 'unknown';
}

/** The asks in one transcript → [{ id, at, project }]. */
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
    if (!dup) out.push({ id, at: d.timestamp, project: projectName(d.cwd, folder) });
  }
  return out;
}

const isCloud = () => process.env.CLAUDE_CODE_REMOTE === 'true';

function savedKey() {
  try { return JSON.parse(readFileSync(KEY_FILE, 'utf8')).key || ''; } catch { return ''; }
}

async function post(asks, key) {
  const body = JSON.stringify({ source: isCloud() ? 'Cloud' : hostname(), asks });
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
  for (const f of transcripts(root)) {
    asks.push(...readAsks(readFileSync(f, 'utf8'), { folder: relative(root, f).split(sep)[0], seen }));
  }
  // An empty send still checks the key.
  for (let i = 0; i === 0 || i < asks.length; i += BATCH) await post(asks.slice(i, i + BATCH), key);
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
  console.log('Installed. New Claude Code sessions log their asks to Prep Day.');
}

async function hook() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const { transcript_path: path } = JSON.parse(raw);
  if (!path || !existsSync(path)) return;
  const since = Date.now() - HOOK_DAYS * 86400000;
  const asks = readAsks(readFileSync(path, 'utf8'), { folder: dirname(path).split(/[\\/]/).pop() })
    .filter(a => Date.parse(a.at) >= since).slice(-BATCH);
  if (asks.length) await post(asks, savedKey());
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
      for (const f of [KEY_FILE, SCRIPT]) rmSync(f, { force: true });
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
