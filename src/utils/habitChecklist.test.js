// ⚠️ Mirrored with PrepDay/src/utils/habitChecklist.test.ts — change both.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  checklistItems, hasChecklist, tickedIds, checklistProgress, isComplete, toggleItem,
  newChecklistItem, addItem, renameItem, removeItem, markActionAfter,
  newLinkedItem, addLinkedItem, linkCandidates, linkedMarkAction,
  linkedDoneLookup, linkItem, itemLinkCandidates, setTick, checklistsCompletedByLinks,
} from './habitChecklist.js';

const items = [{ id: 'a', text: 'Kitchen' }, { id: 'b', text: 'Bath' }, { id: 'c', text: 'Floors' }];
const habit = (extra = {}) => ({ id: 'h1', cadence: 'Monthly', checklist: items, ...extra });

describe('habit checklist', () => {
  it('reads items, ignoring junk', () => {
    assert.deepEqual(checklistItems({}), []);
    assert.deepEqual(checklistItems({ checklist: 'x' }), []);
    assert.deepEqual(checklistItems({ checklist: [null, { id: '', text: 'x' }, { id: 'a', text: 'A' }, { text: 'no id' }] }), [{ id: 'a', text: 'A' }]);
    assert.equal(hasChecklist({}), false);
    assert.equal(hasChecklist(habit()), true);
    assert.equal(hasChecklist({ checklist: [] }), false);
  });

  it('only counts ticks from the current period', () => {
    const h = habit({ checklistDone: { period: '2026-08', ids: ['a', 'b'] } });
    assert.deepEqual(tickedIds(h, '2026-08'), ['a', 'b']);
    assert.deepEqual(tickedIds(h, '2026-09'), []);
    assert.deepEqual(checklistProgress(h, '2026-09'), { done: 0, total: 3 });
  });

  it('ignores ticked ids no longer on the list, and returns list order', () => {
    const h = habit({ checklistDone: { period: 'p', ids: ['c', 'gone', 'a'] } });
    assert.deepEqual(tickedIds(h, 'p'), ['a', 'c']);
    assert.deepEqual(checklistProgress(h, 'p'), { done: 2, total: 3 });
  });

  it('toggles within the period and starts fresh in a new one', () => {
    const h = habit({ checklistDone: { period: 'p', ids: ['a'] } });
    assert.deepEqual(toggleItem(h, 'b', 'p'), { period: 'p', ids: ['a', 'b'] });
    assert.deepEqual(toggleItem(h, 'a', 'p'), { period: 'p', ids: [] });
    assert.deepEqual(toggleItem(h, 'b', 'q'), { period: 'q', ids: ['b'] });
    assert.deepEqual(toggleItem(h, 'nope', 'p'), { period: 'p', ids: ['a'] });
    assert.deepEqual(toggleItem({ checklist: items }, 'c', 'p'), { period: 'p', ids: ['c'] });
  });

  it('is complete only when every current item is ticked', () => {
    assert.equal(isComplete(habit({ checklistDone: { period: 'p', ids: ['a', 'b', 'c'] } }), 'p'), true);
    assert.equal(isComplete(habit({ checklistDone: { period: 'p', ids: ['a', 'b'] } }), 'p'), false);
    assert.equal(isComplete(habit({ checklistDone: { period: 'o', ids: ['a', 'b', 'c'] } }), 'p'), false);
    assert.equal(isComplete({ checklist: [], checklistDone: { period: 'p', ids: [] } }, 'p'), false);
    assert.equal(isComplete({}, 'p'), false);
  });

  it('makes, adds and renames items', () => {
    assert.equal(newChecklistItem('   '), null);
    const it1 = newChecklistItem('  Windows ');
    assert.equal(it1.text, 'Windows');
    assert.match(it1.id, /^ci-[a-z0-9]+$/);
    assert.notEqual(newChecklistItem('x').id, newChecklistItem('x').id);
    const added = addItem(habit(), 'Garage');
    assert.equal(added.length, 4);
    assert.equal(added[3].text, 'Garage');
    assert.equal(addItem(habit(), ' ').length, 3);
    assert.equal(addItem({}, 'First').length, 1);
    assert.deepEqual(renameItem(habit(), 'b', 'Bathroom').map(i => i.text), ['Kitchen', 'Bathroom', 'Floors']);
  });

  it('removing an item prunes its tick in the current period only', () => {
    const cur = removeItem(habit({ checklistDone: { period: 'p', ids: ['a', 'b'] } }), 'b', 'p');
    assert.deepEqual(cur.checklist.map(i => i.id), ['a', 'c']);
    assert.deepEqual(cur.checklistDone, { period: 'p', ids: ['a'] });
    const old = removeItem(habit({ checklistDone: { period: 'o', ids: ['b'] } }), 'b', 'p');
    assert.equal('checklistDone' in old, false);
    // Removing the last unticked item completes the list.
    const h = habit({ checklistDone: { period: 'p', ids: ['a', 'b'] } });
    assert.equal(isComplete({ ...h, ...removeItem(h, 'c', 'p') }, 'p'), true);
  });

  describe('markActionAfter', () => {
    const full = habit({ checklistDone: { period: 'p', ids: ['a', 'b', 'c'] } });
    const part = habit({ checklistDone: { period: 'p', ids: ['a'] } });
    it('marks done when a tick completes the list', () => {
      assert.equal(markActionAfter(full, 'p', undefined, 'tick'), 'done');
      assert.equal(markActionAfter(full, 'p', 'skipped', 'tick'), 'done');
      assert.equal(markActionAfter(full, 'p', 'missed', 'remove'), 'done');
    });
    it('leaves an existing done / exceeded alone', () => {
      assert.equal(markActionAfter(full, 'p', 'done', 'tick'), null);
      assert.equal(markActionAfter(full, 'p', 'exceeded', 'tick'), null);
    });
    it('does nothing while incomplete', () => {
      assert.equal(markActionAfter(part, 'p', undefined, 'tick'), null);
    });
    it('clears a done mark on untick, but not other marks', () => {
      assert.equal(markActionAfter(part, 'p', 'done', 'untick'), 'clear');
      assert.equal(markActionAfter(part, 'p', 'exceeded', 'untick'), null);
      assert.equal(markActionAfter(part, 'p', 'skipped', 'untick'), null);
      assert.equal(markActionAfter(part, 'p', undefined, 'untick'), null);
    });
    it('adding or renaming never touches the mark', () => {
      assert.equal(markActionAfter(part, 'p', 'done', 'add'), null);
      assert.equal(markActionAfter(full, 'p', undefined, 'rename'), null);
    });
    it('never auto-marks a bad habit', () => {
      assert.equal(markActionAfter({ ...full, habitType: 'bad' }, 'p', undefined, 'tick'), null);
      assert.equal(markActionAfter({ ...part, habitType: ' Bad ' }, 'p', 'done', 'untick'), null);
    });
  });
});

describe('linked checklist items', () => {
  it('makes a linked item named after the habit', () => {
    const it0 = newLinkedItem({ id: 'h2', name: ' Stretch ' });
    assert.equal(it0.text, 'Stretch');
    assert.equal(it0.habitId, 'h2');
    assert.deepEqual(checklistItems({ checklist: [it0] }), [it0]);
  });
  it('adds a link once, never to itself', () => {
    const h = { id: 'h1', checklist: [] };
    const once = addLinkedItem(h, { id: 'h2', name: 'Stretch' });
    assert.equal(once.length, 1);
    assert.equal(addLinkedItem({ ...h, checklist: once }, { id: 'h2', name: 'Stretch' }).length, 1);
    assert.equal(addLinkedItem(h, { id: 'h1', name: 'Self' }).length, 0);
  });
  it('offers other, unlinked, named habits', () => {
    const habits = [{ id: 'h1', name: 'Clean' }, { id: 'h2', name: 'Stretch' }, { id: 'h3', name: 'Read' }, { id: 'h4', name: ' ' }, { id: 'h5', name: 'No Snoozing', habitType: 'Bad' }];
    const h1 = { id: 'h1', checklist: [{ id: 'x', text: 'Read', habitId: 'h3' }] };
    assert.deepEqual(linkCandidates(habits, h1).map(h => h.id), ['h2']);
  });
  it('marks the linked habit on tick and clears its done on untick', () => {
    assert.equal(linkedMarkAction({}, undefined, true), 'done');
    assert.equal(linkedMarkAction({}, 'skipped', true), 'done');
    assert.equal(linkedMarkAction({}, 'done', true), null);
    assert.equal(linkedMarkAction({}, 'exceeded', true), null);
    assert.equal(linkedMarkAction({}, 'done', false), 'clear');
    assert.equal(linkedMarkAction({}, 'exceeded', false), null);
    assert.equal(linkedMarkAction({}, undefined, false), null);
    assert.equal(linkedMarkAction({ habitType: 'Bad' }, undefined, true), null);
    assert.equal(linkedMarkAction(null, undefined, true), null);
  });
});

describe('two-way linked items', () => {
  const D = '2026-12-19';
  const habits = [
    { id: 'p', name: 'Weekend early', cadence: 'Daily', checklist: [
      { id: 'm', text: 'Meditation' },
      { id: 'r', text: 'Reach out', habitId: 'reach' },
      { id: 's', text: 'Chair stretch' },
    ] },
    { id: 'reach', name: 'Reach out', cadence: 'Daily' },
    { id: 'chair', name: 'Chair stretches', cadence: 'Daily' },
    { id: 'wk', name: 'Long run', cadence: 'Weekly' },
    { id: 'bad', name: 'Doomscroll', habitType: 'Bad' },
  ];
  const keyOf = (h) => (h.cadence === 'Weekly' ? '2026-W51' : D);
  const lookup = (log) => linkedDoneLookup(habits, log, keyOf);

  it('reads a linked item from its habit\'s mark for that habit\'s own period', () => {
    const done = lookup({ [D]: { reach: 'done' } });
    assert.equal(done('reach'), true);
    assert.equal(lookup({ [D]: { reach: 'exceeded' } })('reach'), true);
    assert.equal(lookup({ [D]: { reach: 'skipped' } })('reach'), false);
    assert.equal(lookup({})('reach'), false);
    assert.equal(lookup({ '2026-W51': { wk: 'done' } })('wk'), true);
    assert.equal(done('gone'), undefined);
  });

  it('ticks a linked item when its habit is done elsewhere, whatever is stored', () => {
    const p = { ...habits[0], checklistDone: { period: D, ids: ['m'] } };
    assert.deepEqual(tickedIds(p, D, lookup({ [D]: { reach: 'done' } })), ['m', 'r']);
    // Stored as ticked but the habit was un-marked elsewhere: not ticked.
    const stored = { ...p, checklistDone: { period: D, ids: ['m', 'r'] } };
    assert.deepEqual(tickedIds(stored, D, lookup({})), ['m']);
    // Without a lookup (or a deleted habit) the stored tick still counts.
    assert.deepEqual(tickedIds(stored, D), ['m', 'r']);
    assert.deepEqual(checklistProgress(p, D, lookup({ [D]: { reach: 'done' } })), { done: 2, total: 3 });
  });

  it('judges completion and the mark on the linked state', () => {
    const p = { ...habits[0], checklistDone: { period: D, ids: ['m', 's'] } };
    const reachDone = lookup({ [D]: { reach: 'done' } });
    assert.equal(isComplete(p, D, reachDone), true);
    assert.equal(isComplete(p, D, lookup({})), false);
    assert.equal(markActionAfter(p, D, undefined, 'tick', reachDone), 'done');
    assert.equal(markActionAfter(p, D, undefined, 'tick', lookup({})), null);
  });

  it('sets a stored tick one way or the other', () => {
    const p = { ...habits[0], checklistDone: { period: D, ids: ['m'] } };
    assert.deepEqual(setTick(p, 'r', D, true), { period: D, ids: ['m', 'r'] });
    assert.deepEqual(setTick(p, 'm', D, false), { period: D, ids: [] });
    assert.deepEqual(setTick(p, 'm', D, true), { period: D, ids: ['m'] });
    // A stale period starts over.
    assert.deepEqual(setTick({ ...p, checklistDone: { period: 'old', ids: ['m'] } }, 'r', D, true), { period: D, ids: ['r'] });
    assert.deepEqual(setTick(p, 'nope', D, true), { period: D, ids: ['m'] });
  });

  it('links and unlinks an existing item, keeping its text', () => {
    const p = habits[0];
    const linked = linkItem(p, 's', 'chair', 'Chair stretches');
    assert.deepEqual(linked.find(it => it.id === 's'), { id: 's', text: 'Chair stretch', habitId: 'chair' });
    const unlinked = linkItem({ ...p, checklist: linked }, 's', null);
    assert.deepEqual(unlinked.find(it => it.id === 's'), { id: 's', text: 'Chair stretch' });
    assert.equal(linkItem({ checklist: [{ id: 'e', text: ' ' }] }, 'e', 'chair', 'Chair stretches')[0].text, 'Chair stretches');
  });

  it('offers habits for an item with name matches first, and keeps its own link available', () => {
    const offered = itemLinkCandidates(habits, habits[0], 's').map(h => h.id);
    assert.equal(offered[0], 'chair');
    assert.ok(!offered.includes('p'));
    assert.ok(!offered.includes('reach')); // another item has it
    assert.ok(!offered.includes('bad'));
    assert.ok(itemLinkCandidates(habits, habits[0], 'r').map(h => h.id).includes('reach'));
  });

  it('finds checklists a linked habit just finished, once', () => {
    const p = { ...habits[0], checklistDone: { period: D, ids: ['m', 's'] } };
    const list = [p, ...habits.slice(1)];
    const opts = (log) => ({ periodKeyOf: keyOf, dueNow: () => true, linkedDone: linkedDoneLookup(list, log, keyOf) });
    const log = { [D]: { reach: 'done' } };
    assert.deepEqual(checklistsCompletedByLinks(list, log, opts(log)), [{ habitId: 'p', key: D }]);
    // Already marked (any mark) — left alone, so it converges.
    const marked = { [D]: { reach: 'done', p: 'done' } };
    assert.deepEqual(checklistsCompletedByLinks(list, marked, opts(marked)), []);
    const skipped = { [D]: { reach: 'done', p: 'skipped' } };
    assert.deepEqual(checklistsCompletedByLinks(list, skipped, opts(skipped)), []);
    // Not due today (e.g. a Fri/Sat habit on a Tuesday) — left alone.
    assert.deepEqual(checklistsCompletedByLinks(list, log, { ...opts(log), dueNow: () => false }), []);
    // Not finished yet.
    assert.deepEqual(checklistsCompletedByLinks(list, {}, opts({})), []);
    // A list with no links isn't this function's business.
    const plain = [{ id: 'q', checklist: [{ id: 'x', text: 'X' }], checklistDone: { period: D, ids: ['x'] } }];
    assert.deepEqual(checklistsCompletedByLinks(plain, {}, { periodKeyOf: () => D, dueNow: () => true, linkedDone: () => undefined }), []);
  });
});
