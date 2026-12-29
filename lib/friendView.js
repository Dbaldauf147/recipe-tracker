// What one friend may see of another's account document.
//
// Firestore rules can only hand over a whole document, and most of that one is
// private. So friends don't read it; api/friends.js does, and returns only this.
// Anything not named here stays private, including fields added later.

/** The fields api/friends.js has to load to build a view. */
export const FRIEND_FIELDS = [
  'friends', 'username', 'displayName', 'email',
  'sharedAccess', 'sharedShoppingWith', 'sharedEatingOutWith',
  'eatingOutVotes', 'eatingOutOrder', 'weeklyPlan', 'weeklyServings',
];

const has = (list, uid) => Array.isArray(list) && list.includes(uid);

/**
 * `data` is the other person's document and `viewer` is who is asking. Null
 * unless THEY list the viewer as a friend, the test the rules used to make: the
 * viewer's own list is no proof, since anyone can write anything in their own.
 */
export function friendView(data, viewer) {
  if (!viewer || !has(data?.friends, viewer)) return null;
  const view = {
    username: data.username || '',
    displayName: data.displayName || '',
    email: data.email || '',
    hasGrantedAccess: has(data.sharedAccess, viewer),
    hasSharedShoppingWithMe: has(data.sharedShoppingWith, viewer),
    hasSharedEatingOutWithMe: has(data.sharedEatingOutWith, viewer),
    // Only how they ranked the viewer's own places, not everybody's.
    votesOnMine: data.eatingOutVotes?.[viewer] ?? null,
    orderOnMine: data.eatingOutOrder?.[viewer] ?? null,
  };
  if (view.hasSharedShoppingWithMe) {
    view.weeklyPlan = Array.isArray(data.weeklyPlan) ? data.weeklyPlan : [];
    view.weeklyServings = data.weeklyServings || {};
  }
  // Accounts that haven't been opened since recipes moved to their own document.
  if (view.hasGrantedAccess && Array.isArray(data.recipes)) view.legacyRecipes = data.recipes;
  return view;
}
