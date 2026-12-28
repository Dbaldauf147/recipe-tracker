// Checks for what public/claude-asks.mjs sends to /api/claude-asks.
import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { dateKeyIn } from './screenTime.js';
import { aggregateRecords, normalizeModel, sumRows, tokenCost } from '../src/utils/claudeUsage.js';

// Cloud sessions run on UTC, so the day is worked out here, on the same clock
// as the app's emails: an 8pm ask belongs to that evening, not to tomorrow.
const TZ = 'America/New_York';
export const MAX_ASKS = 1000;
const MAX_TEXT = 2000;
const MAX_AGE_MS = 400 * 86400000;

/** `Bearer <uid>.<secret>` → { uid, key }, or null. */
export function readKey(header) {
  const m = String(header || '').match(/^Bearer\s+(([A-Za-z0-9]{1,128})\.[a-f0-9]{48})$/i);
  return m ? { key: m[1], uid: m[2] } : null;
}

export function sameKey(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

const clean = (s, dflt) => Array.from(String(s || '')).filter(c => c.charCodeAt(0) >= 32).join('').trim().slice(0, 80) || dflt;
export const cleanSource = s => clean(s, 'Unknown');

/** { folder: repo } as sent by a logger, junk dropped. */
export function cleanNames(names) {
  return Object.fromEntries(Object.entries(names && typeof names === 'object' ? names : {}).slice(0, 300)
    .map(([folder, repo]) => [clean(folder, ''), clean(repo, '')])
    // Firestore refuses field names like __this__.
    .filter(([folder, repo]) => folder && repo && folder !== repo && !/^__.*__$/.test(folder)));
}

const inWindow = (at, now) => at > now - MAX_AGE_MS && at < now + 86400000;
const count = n => (Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 1e8) : 0);

/**
 * Valid usage as { 'YYYY-MM-DD': { [id]: record } }, one record per API message,
 * priced here so a price change needs no reinstall on anyone's computer.
 */
export function usageByDay(usage, now = Date.now()) {
  const days = {};
  for (const u of Array.isArray(usage) ? usage.slice(0, MAX_ASKS) : []) {
    const at = Date.parse(u?.at);
    const model = normalizeModel(u?.model);
    if (!/^[a-f0-9]{16}$/.test(u?.id) || !inWindow(at, now) || !/^[a-z0-9.-]{1,60}$/.test(model) || !Array.isArray(u.tokens)) continue;
    const [input, output, cacheRead, cacheW5m, cacheW1h] = [0, 1, 2, 3, 4].map(i => count(u.tokens[i]));
    const t = { input, output, cacheRead, cacheW5m, cacheW1h };
    const day = dateKeyIn(at, TZ);
    (days[day] ||= {})[u.id] = {
      day, project: clean(u.project, 'unknown'), model, session: '', sidechain: !!u.sub,
      effort: /^[a-z]{1,10}$/.test(u.effort) ? u.effort : '', ...t, cost: tokenCost(model, t, { fast: !!u.fast }),
    };
  }
  return days;
}

const ID = 16;
/**
 * Counts one day's messages into its month, skipping those already counted.
 * `seen` is that day's counted ids end to end, and `rows` the month's rows as
 * JSON: one string each, because Firestore indexes every field of a map and
 * caps a document at 40,000 index entries. Returns null when nothing is new.
 */
export function addUsage({ seen = '', rows = '[]' }, records) {
  const known = new Set();
  for (let i = 0; i < seen.length; i += ID) known.add(seen.slice(i, i + ID));
  const fresh = Object.entries(records).filter(([id]) => !known.has(id));
  if (!fresh.length) return null;
  return {
    seen: seen + fresh.map(([id]) => id).join(''),
    rows: JSON.stringify(sumRows([...JSON.parse(rows), ...aggregateRecords(fresh.map(([, r]) => r), 'logged')])),
  };
}

/**
 * What was asked, as { 'YYYY-MM-DD': { [id]: { at, p, t } } } — kept apart from
 * the counts, one doc per day, so it is only read when a day is opened. Asks
 * from loggers that don't send the text are left out.
 */
export function askTextByDay(asks, now = Date.now()) {
  const days = {};
  for (const a of Array.isArray(asks) ? asks.slice(0, MAX_ASKS) : []) {
    const at = Date.parse(a?.at);
    if (!/^[a-f0-9]{16}$/.test(a?.id) || !inWindow(at, now) || typeof a.text !== 'string' || !a.text.trim()) continue;
    (days[dateKeyIn(at, TZ)] ||= {})[a.id] = {
      at: new Date(at).toISOString(), p: clean(a.project, 'unknown'), t: a.text.trim().slice(0, MAX_TEXT),
    };
  }
  return days;
}

/** Valid asks as { 'YYYY-MM': { [id]: { d, p } } } — one stored doc per month. */
export function asksByMonth(asks, now = Date.now()) {
  const months = {};
  for (const a of Array.isArray(asks) ? asks.slice(0, MAX_ASKS) : []) {
    const at = Date.parse(a?.at);
    if (!/^[a-f0-9]{16}$/.test(a?.id) || !inWindow(at, now)) continue;
    const d = dateKeyIn(at, TZ);
    (months[d.slice(0, 7)] ||= {})[a.id] = { d, p: clean(a.project, 'unknown') };
  }
  return months;
}
