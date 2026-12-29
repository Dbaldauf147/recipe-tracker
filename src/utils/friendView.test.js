import test from 'node:test';
import assert from 'node:assert/strict';
import { friendView, FRIEND_FIELDS } from '../../lib/friendView.js';

const doc = {
  friends: ['me'], username: 'jo', displayName: 'Jo', email: 'jo@example.com',
  sharedAccess: [], sharedShoppingWith: [], sharedEatingOutWith: ['me'],
  eatingOutVotes: { me: { Pizza: ['a'] }, someoneElse: { Pizza: ['z'] } },
  weeklyPlan: ['r1'], weeklyServings: { r1: 2 }, recipes: [{ id: 'r1' }],
  // Private, and never to appear below.
  googleCalendarRefreshToken: 'SECRET', siriToken: 'SECRET', weightLog: ['SECRET'],
  bodyStats: { note: 'SECRET' }, whoopDaily: { d: 'SECRET' }, nutritionGoals: 'SECRET',
};

test('a friend sees names, what is shared with them, and votes on their own places', () => {
  assert.deepEqual(friendView(doc, 'me'), {
    username: 'jo', displayName: 'Jo', email: 'jo@example.com',
    hasGrantedAccess: false, hasSharedShoppingWithMe: false, hasSharedEatingOutWithMe: true,
    votesOnMine: { Pizza: ['a'] }, orderOnMine: null,
  });
});

test('the plan and old recipes come only once shared, and nothing private ever does', () => {
  const view = friendView({ ...doc, sharedShoppingWith: ['me'], sharedAccess: ['me'] }, 'me');
  assert.deepEqual(view.weeklyPlan, ['r1']);
  assert.deepEqual(view.legacyRecipes, [{ id: 'r1' }]);
  assert.ok(!JSON.stringify(view).includes('SECRET'));
  assert.ok(!JSON.stringify(view).includes('someoneElse'));
});

test('someone they have not accepted sees nothing', () => {
  assert.equal(friendView(doc, 'stranger'), null);
  assert.equal(friendView(doc, undefined), null);
  assert.equal(friendView(undefined, 'me'), null);
  assert.equal(friendView({ ...doc, friends: 'me' }, 'me'), null);
});

test('the server only loads fields the view uses', () => {
  for (const f of ['googleCalendarRefreshToken', 'siriToken', 'weightLog', 'whoopDaily', 'bodyStats']) {
    assert.ok(!FRIEND_FIELDS.includes(f));
  }
});
