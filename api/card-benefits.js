// A year of the owner's credit card benefits from Wealth Architect, for the
// Finance tab of the Goals page. Like pto-year.js, the shared secret
// (WEALTH_SYNC_SECRET) is attached server-side so it never reaches the browser,
// and the caller passes its LOCAL day (?today=) with the ?year= it's looking at.
/* global process */
import { askOwner } from '../lib/ownerGate.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const who = await askOwner(req);
  if (who === 'signed-out') return res.status(401).json({ error: 'Sign in first.' });
  if (who !== 'owner') return res.status(403).json({ error: 'Not available on this account' });

  const today = String(req.query?.today || '');
  const year = String(req.query?.year || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || !/^\d{4}$/.test(year)) return res.status(400).json({ error: 'today must be YYYY-MM-DD and year YYYY' });
  const key = (process.env.WEALTH_SYNC_SECRET || '').trim();
  if (!key) return res.status(502).json({ error: 'No WEALTH_SYNC_SECRET configured' });

  const base = (process.env.WEALTH_BASE_URL || 'https://wealth-architect-delta.vercel.app').trim().replace(/\/+$/, '');
  try {
    const r = await fetch(`${base}/api/card-benefits?${new URLSearchParams({ year, today })}`, {
      headers: { 'x-wealth-sync-secret': key }, signal: AbortSignal.timeout(25_000),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(data?.benefits)) return res.status(502).json({ error: data?.error || `Wealth Architect HTTP ${r.status}` });
    return res.status(200).json({ year: Number(year), benefits: data.benefits });
  } catch (err) {
    console.error('[card-benefits]', err);
    return res.status(502).json({ error: 'Could not reach Wealth Architect' });
  }
}
