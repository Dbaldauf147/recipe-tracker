// Fetches Rally's Plans grid (api/plans-grid-export.js on Rally) for the top
// of the meal-vote email. Same bridge as api/rally-events.js and
// api/sync-rally-pto.js: the shared RALLY_EXPORT_KEY, server-side only.
//
// The grid is the owner's own calendar, so only the owner's vote gets it:
// another account with the vote switched on sends its email without one.
//
// Never throws. Anything short of a usable grid — no key, Rally down, slow,
// a bad answer — is null, and the email goes out as it always did.
import { hasPlansGrid } from './plansGridEmail.js';

const TIMEOUT_MS = 12000;

export async function fetchRallyPlansGrid({ fetchImpl = fetch, env = globalThis.process.env } = {}) {
  const key = (env.RALLY_EXPORT_KEY || '').trim();
  if (!key) return null;
  const base = (env.RALLY_BASE_URL || 'https://rally-seven-theta.vercel.app').replace(/\/+$/, '');
  try {
    const r = await fetchImpl(`${base}/api/plans-grid-export?${new URLSearchParams({ key })}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) return null;
    const data = await r.json();
    if (data?.sources && Object.values(data.sources).some(v => v !== 'ok' && v !== 'off')) {
      console.warn('send-meal-vote: Rally grid partly missing', data.sources);
    }
    return hasPlansGrid(data?.grid) ? data.grid : null;
  } catch (err) {
    console.warn('send-meal-vote: Rally grid unavailable', err?.message || err);
    return null;
  }
}
