// Checks for what public/claude-asks.mjs sends to /api/claude-asks.
import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { dateKeyIn } from './screenTime.js';

// Cloud sessions run on UTC, so the day is worked out here, on the same clock
// as the app's emails: an 8pm ask belongs to that evening, not to tomorrow.
const TZ = 'America/New_York';
export const MAX_ASKS = 1000;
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

/** Valid asks as { 'YYYY-MM': { [id]: { d, p } } } — one stored doc per month. */
export function asksByMonth(asks, now = Date.now()) {
  const months = {};
  for (const a of Array.isArray(asks) ? asks.slice(0, MAX_ASKS) : []) {
    const at = Date.parse(a?.at);
    if (!/^[a-f0-9]{16}$/.test(a?.id) || !(at > now - MAX_AGE_MS && at < now + 86400000)) continue;
    const d = dateKeyIn(at, TZ);
    (months[d.slice(0, 7)] ||= {})[a.id] = { d, p: clean(a.project, 'unknown') };
  }
  return months;
}
