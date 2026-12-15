// Turns a failed Anthropic API response into something the user can act on.
//
// Every AI route used to collapse a non-OK Anthropic response into a generic
// "Failed to …" message, so when the account ran out of credits (Dec 2026) the
// app showed "Failed to load suggestions" with no hint that the fix was billing,
// not code. This recognises that case and returns a clear, stable error the
// clients can show as-is and key off (`code`).

export const AI_CREDITS_EXHAUSTED = 'ai_credits_exhausted';

export const AI_CREDITS_MESSAGE =
  'AI features are paused: the Anthropic API credit balance is used up. Add credits in the Anthropic Console (Plans & Billing) and try again.';

/**
 * @param {number} status   HTTP status Anthropic returned
 * @param {string} bodyText raw response body
 * @returns {{ status: number, body: { error: string, code: string } } | null}
 *          a response to send, or null when it isn't a known actionable case
 */
export function anthropicFailure(status, bodyText) {
  const text = String(bodyText || '').toLowerCase();
  if (text.includes('credit balance is too low')) {
    return { status: 503, body: { error: AI_CREDITS_MESSAGE, code: AI_CREDITS_EXHAUSTED } };
  }
  return null;
}
