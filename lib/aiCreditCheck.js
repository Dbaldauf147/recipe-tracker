// Daily canary for the Anthropic account behind every AI feature.
//
// In Dec 2026 the credit balance ran out and nobody knew until a user saw
// "Failed to load suggestions". This makes one tiny call (Haiku, max_tokens 1,
// a fraction of a cent) and emails the owner when the account can't serve
// requests: out of credits, or the key is rejected. Transient failures
// (overloaded, 5xx, network) are ignored; tomorrow's run will tell.

import { anthropicFailure, AI_CREDITS_EXHAUSTED } from './aiErrors.js';

export const PROBE_MODEL = 'claude-haiku-4-5-20251001';

/** 'ok' | 'credits' | 'auth' | 'transient' */
export function classifyProbe(status, bodyText) {
  if (status >= 200 && status < 300) return 'ok';
  if (anthropicFailure(status, bodyText)?.body?.code === AI_CREDITS_EXHAUSTED) return 'credits';
  if (status === 401 || status === 403) return 'auth';
  return 'transient';
}

export const BILLING_URL = 'https://console.anthropic.com/settings/billing';

const SUBJECT = {
  credits: '⚠️ Prep Day AI is down: Anthropic credits used up',
  auth: '⚠️ Prep Day AI is down: Anthropic API key rejected',
  missingKey: '⚠️ Prep Day AI is down: ANTHROPIC_API_KEY not set',
};

const FIX = {
  credits: `Add credits in the Anthropic Console → Plans & Billing (and consider turning on auto-reload):\n${BILLING_URL}\n\nAI features recover on their own once the balance is above zero.`,
  auth: 'Check the ANTHROPIC_API_KEY in Vercel → Settings → Environment Variables; the key may have been revoked. Redeploy after changing it.',
  missingKey: 'Set ANTHROPIC_API_KEY in Vercel → Settings → Environment Variables and redeploy.',
};

/**
 * @param {{ apiKey?: string, to?: string, fetchImpl: typeof fetch, send: (m: {to: string, subject: string, text: string}) => Promise<unknown>, now?: Date }} deps
 * @returns {Promise<{ state: string, emailed: boolean, status?: number }>}
 */
export async function runCreditCheck({ apiKey, to, fetchImpl, send, now = new Date() }) {
  let state; let status; let detail = '';
  if (!apiKey) {
    state = 'missingKey';
  } else {
    try {
      const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: PROBE_MODEL, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      });
      status = r.status;
      detail = r.ok ? '' : (await r.text()).slice(0, 500);
      state = classifyProbe(r.status, detail);
    } catch (err) {
      state = 'transient';
      detail = err.message;
    }
  }

  if (!SUBJECT[state] || !to) return { state, emailed: false, status };
  await send({
    to,
    subject: SUBJECT[state],
    text:
      `The daily AI health check failed, so Chef's Suggestions, recipe import, meal ideas and the other AI features are not working.\n\n` +
      `${FIX[state]}\n\n` +
      (status ? `Anthropic answered HTTP ${status}: ${detail}\n` : '') +
      `Checked: ${now.toISOString()}\n\n— Prep Day`,
  });
  return { state, emailed: true, status };
}
