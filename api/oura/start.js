// POST /api/oura/start?uid=<uid>   Authorization: Bearer <firebaseIdToken>
//
// Returns { url }, Oura's consent page. JSON rather than a redirect so the
// Firebase token travels in a header, not in a URL that ends up in logs.

import { verifyCaller, beginAuth, redirectUri, STATE_COOKIE } from '../../lib/oura.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const uid = await verifyCaller(req);
    const home = new URL(redirectUri());
    const host = req.headers.host || '';
    const sameSite = host === home.host || host.endsWith(`.${home.host}`);
    const { state, url } = await beginAuth(uid, sameSite ? `${home.protocol}//${host}` : home.origin);
    // Ties the sign-in to this browser: without it, someone could send another
    // person their consent link and receive that person's health data.
    // Domain, so it survives going from www. to the bare domain.
    res.setHeader('Set-Cookie',
      `${STATE_COOKIE}=${state}; Path=/api/oura; Max-Age=600; HttpOnly; SameSite=Lax`
      + (home.protocol === 'https:' ? `; Secure; Domain=${home.hostname}` : ''));
    return res.status(200).json({ url });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Failed to start Oura sign-in' });
  }
}
