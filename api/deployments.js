/**
 * The owner's Vercel production deployments, for the Claude Usage page.
 *
 *   GET /api/deployments?since=<ms>   Authorization: Bearer <Firebase ID token>
 *   → { deployments: [{ id, at, repo, state, title, pr, prUrl, url }] }
 *
 * Needs DEPLOYMENTS_TOKEN, a Vercel access token, in this project's environment
 * variables. It stays here: the browser only ever gets the list.
 */

/* global process */
import { askOwner } from '../lib/ownerGate.js';
import { listDeployments } from '../lib/vercelDeployments.js';

const TEAM = process.env.DEPLOYMENTS_TEAM || 'dan-baldaufs-projects';
const MAX_DAYS = 370;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });
  const who = await askOwner(req);
  if (who === 'signed-out') return res.status(401).json({ error: 'Session expired. Sign in again.' });
  if (who !== 'owner') return res.status(403).json({ error: 'Owner only' });

  const token = process.env.DEPLOYMENTS_TOKEN;
  if (!token) return res.status(503).json({ code: 'no-token', error: 'DEPLOYMENTS_TOKEN is not set' });
  const now = Date.now();
  const since = Math.max(Number(req.query?.since) || 0, now - MAX_DAYS * 86400000);
  try {
    return res.status(200).json({ deployments: await listDeployments({ token, team: TEAM, since, now }) });
  } catch (err) {
    console.error('[deployments]', err);
    if (err.status === 401 || err.status === 403) return res.status(503).json({ code: 'bad-token', error: 'Vercel refused the token' });
    return res.status(502).json({ error: err.status === 429 ? 'Vercel is limiting requests. Try again in a minute.' : 'Could not reach Vercel.' });
  }
}
