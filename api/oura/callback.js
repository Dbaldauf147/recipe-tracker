// GET /api/oura/callback?code=<code>&state=<state>
//
// Oura sends the browser here after the consent screen. Stores the tokens and
// bounces back into the app at /?oura=connected (or error).

import { consumeState, exchangeCode, saveTokens, redirectUri, STATE_COOKIE } from '../../lib/oura.js';

export default async function handler(req, res) {
  let origin = 'https://prep-day.com';
  let outcome = 'error';
  try {
    origin = new URL(redirectUri()).origin;
    const { code, state } = req.query;
    const pending = await consumeState(state);
    if (pending?.origin) origin = pending.origin;
    if (pending && code && req.cookies?.[STATE_COOKIE] === state) {
      await saveTokens(pending.uid, await exchangeCode(code));
      outcome = 'connected';
    }
  } catch (err) {
    console.error('Oura callback error:', err);
  }
  res.writeHead(302, { Location: `${origin}/?oura=${outcome}` });
  res.end();
}
