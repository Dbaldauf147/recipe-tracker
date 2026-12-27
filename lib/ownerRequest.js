// Is this request from the owner? For routes that hand back one person's data
// from another app, where the shared secret proves who the SERVER is and says
// nothing about who is asking.
import { OWNER_EMAIL } from '../src/utils/pageAccess.js';

/**
 * `verify(token)` → decoded Firebase claims, or rejects. Answers 'owner',
 * 'other' (signed in as someone else) or 'signed-out' (no token, or a bad one).
 */
export async function whoIsAsking(req, verify) {
  const match = String(req.headers?.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!match) return 'signed-out';
  try {
    const claims = await verify(match[1].trim());
    return (claims?.email || '').toLowerCase() === OWNER_EMAIL ? 'owner' : 'other';
  } catch {
    return 'signed-out';
  }
}
