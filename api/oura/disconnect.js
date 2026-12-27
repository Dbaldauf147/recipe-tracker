// POST /api/oura/disconnect?uid=<uid>   Authorization: Bearer <firebaseIdToken>
//
// Revokes access and forgets the tokens. Days already stored stay.

import { verifyCaller, disconnect } from '../../lib/oura.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    await disconnect(await verifyCaller(req));
    return res.status(200).json({ connected: false });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || 'Failed to disconnect Oura' });
  }
}
