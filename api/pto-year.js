// This year's PTO totals from Rally, for the Work tab of the Goals page. Like
// reachout-today.js, the shared secret (RALLY_EXPORT_KEY) is attached server-side
// so it never reaches the browser, and the caller passes its LOCAL day (?today=).
//
// OWNER ONLY: it's one person's time off. `year` is null when Rally has no
// allowance for the year; an `error` means it couldn't be asked.
import { askOwner } from '../lib/ownerGate.js';

const RALLY_BASE_URL = process.env.RALLY_BASE_URL || 'https://rally-seven-theta.vercel.app';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const who = await askOwner(req);
  if (who === 'signed-out') return res.status(401).json({ error: 'Sign in first.' });
  if (who !== 'owner') return res.status(403).json({ error: 'Not available on this account' });

  const today = (req.query?.today || '').toString().trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return res.status(400).json({ error: 'today must be YYYY-MM-DD' });
  const key = (process.env.RALLY_EXPORT_KEY || '').trim();
  if (!key) return res.status(502).json({ error: 'No RALLY_EXPORT_KEY configured' });

  try {
    // Only the totals are wanted, so `from` leaves the past dates out.
    const params = new URLSearchParams({ key, today, from: today });
    const r = await fetch(`${RALLY_BASE_URL}/api/pto-export?${params}`);
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false || data.skipped || data.year === undefined) {
      return res.status(502).json({ error: data.reason || data.error || `Rally HTTP ${r.status}` });
    }
    return res.status(200).json({ year: data.year });
  } catch (err) {
    return res.status(502).json({ error: err.message });
  }
}
