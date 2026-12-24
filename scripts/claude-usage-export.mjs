#!/usr/bin/env node
/**
 * Export this machine's Claude Code usage for the Claude Usage page.
 *
 *   node scripts/claude-usage-export.mjs [--source "Work laptop"] [--out claude-usage.json] [--dir ~/.claude/projects]
 *
 * Reads every transcript under ~/.claude/projects (all projects, subagents
 * included), rolls it up per day / project / model and writes a small JSON
 * file. Upload that file on the page (Gear → Claude Usage → Import). Nothing is
 * sent anywhere by this script.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, relative, sep } from 'node:path';
import { parseTranscript, aggregateRecords, parseAsks, aggregateAsks, totals } from '../src/utils/claudeUsage.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const dir = opt('dir', join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'));
const source = opt('source', hostname());
const out = opt('out', 'claude-usage.json');

function* walk(d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    const s = statSync(p);
    if (s.isDirectory()) yield* walk(p);
    else if (name.endsWith('.jsonl')) yield p;
  }
}

const seen = new Set();
const records = [];
const prompts = [];
let files = 0;
for (const file of walk(dir)) {
  files += 1;
  const folder = relative(dir, file).split(sep)[0];
  const text = readFileSync(file, 'utf8');
  records.push(...parseTranscript(text, { folder, seen }));
  prompts.push(...parseAsks(text, { folder, seen }));
}
const rows = aggregateRecords(records, source);
const asks = aggregateAsks(prompts, rows, source);
writeFileSync(out, JSON.stringify({ kind: 'claude-usage', version: 2, source, exportedAt: new Date().toISOString(), rows, asks }, null, 1));
const t = totals(rows);
console.log(`${files} transcripts → ${rows.length} rows, ${prompts.length} asks, ${t.msgs} messages, ~$${t.cost.toFixed(2)} at API prices. Wrote ${out}`);
