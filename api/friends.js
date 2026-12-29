// GET /api/friends?uid=<uid>[&friend=<uid>]   Authorization: Bearer <firebaseIdToken>
//
// Returns { friends: [{ uid, ...friendView }] }: everyone on the caller's
// friends list, or just `friend`. People who don't list the caller back, and
// accounts that no longer exist, are left out. See lib/friendView.js for what a
// friend may see and why the apps can't read it from Firestore themselves.

import { db, verifyCaller } from '../lib/whoop.js';
import { friendView, FRIEND_FIELDS } from '../lib/friendView.js';

const MAX_FRIENDS = 300;
const isUid = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const uid = await verifyCaller(req);
    const users = db.collection('users');
    const { friend } = req.query;

    let wanted;
    if (friend) wanted = [friend];
    else wanted = (await users.doc(uid).get()).data()?.friends || [];
    wanted = [...new Set(wanted)].filter(isUid).slice(0, MAX_FRIENDS);
    if (wanted.length === 0) return res.status(200).json({ friends: [] });

    // Old recipe lists are large, so only when one person is asked about.
    const fieldMask = friend ? [...FRIEND_FIELDS, 'recipes'] : FRIEND_FIELDS;
    const snaps = await db.getAll(...wanted.map(id => users.doc(id)), { fieldMask });
    const friends = [];
    for (const snap of snaps) {
      const view = snap.exists ? friendView(snap.data(), uid) : null;
      if (view) friends.push({ uid: snap.id, ...view });
    }
    return res.status(200).json({ friends });
  } catch (err) {
    if (!err.status) console.error('friends failed:', err);
    return res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not load friends' });
  }
}
