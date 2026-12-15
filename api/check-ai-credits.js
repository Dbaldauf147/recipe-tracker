// GET /api/check-ai-credits — daily cron (declared in vercel.json).
// Emails the owner when the Anthropic account can't serve AI requests.
// See lib/aiCreditCheck.js. Auth: CRON_SECRET.

import { sendMail } from '../lib/mailer.js';
import { runCreditCheck } from '../lib/aiCreditCheck.js';

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const header = req.headers.authorization || '';
    if (header !== `Bearer ${secret}` && req.query?.secret !== secret) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }
  try {
    const result = await runCreditCheck({
      apiKey: process.env.ANTHROPIC_API_KEY,
      to: process.env.PREP_DAY_USER_EMAIL || process.env.GMAIL_USER,
      fetchImpl: fetch,
      send: sendMail,
    });
    return res.status(200).json(result);
  } catch (err) {
    console.error('check-ai-credits failed:', err);
    return res.status(500).json({ error: err.message });
  }
}
