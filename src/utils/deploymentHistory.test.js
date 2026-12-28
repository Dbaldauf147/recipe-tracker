import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToMonths, cleanDeployments, completeSince, mergeDeployments, readMonth } from './deploymentHistory.js';

const at = day => Date.parse(`${day}T15:00:00Z`);
const row = (id, day, extra) => ({ id, at: at(day), repo: 'r', sha: id, ...extra });

test('saving again adds nothing, updates what changed and never drops a deployment', () => {
  const first = addToMonths({}, [row('a', '2026-11-30', { state: 'BUILDING' }), row('b', '2026-12-01')]);
  assert.deepEqual(Object.keys(first).sort(), ['2026-11', '2026-12']);
  assert.deepEqual(addToMonths(first, [row('b', '2026-12-01')]), {});

  const next = addToMonths(first, [row('a', '2026-11-30', { state: 'READY' }), row('c', '2026-12-02')]);
  assert.equal(readMonth(next['2026-11'])[0].state, 'READY');
  assert.deepEqual(readMonth(next['2026-12']).map(d => d.id), ['c', 'b']);
  // A month that can't be read stops the save rather than being replaced.
  assert.throws(() => addToMonths({ '2026-12': { rows: '{oops' } }, [row('c', '2026-12-02')]));
});

test("Vercel's own record replaces GitHub's copy, and redeploys still count", () => {
  const merged = mergeDeployments(
    [row('gh-1', '2026-12-01', { sha: 'x' }), row('gh-2', '2026-12-02', { sha: 'y' })],
    [row('v1', '2026-12-01', { sha: 'x' }), row('v2', '2026-12-03', { sha: 'x' })],
  );
  assert.deepEqual(merged.map(d => d.id), ['v2', 'gh-2', 'v1']);
});

test('an imported file can only bring known fields and safe links', () => {
  const [d] = cleanDeployments([{ ...row('gh-1', '2026-12-01'), prUrl: 'javascript:alert(1)', url: 'https://vercel.com/x', junk: 1 }, { id: 'no-date' }, null]);
  assert.equal(d.prUrl, null);
  assert.equal(d.url, 'https://vercel.com/x');
  assert.equal(d.junk, undefined);
});

test('history counts as complete only while saving has kept up', () => {
  assert.equal(completeSince(null, '2026-11-29'), '2026-11-29');
  assert.equal(completeSince({ completeFrom: '2026-02-20', savedTo: '2026-12-28' }, '2026-11-29'), '2026-02-20');
  // Saving stopped, and what Vercel still has no longer reaches back to it.
  assert.equal(completeSince({ completeFrom: '2026-02-20', savedTo: '2026-10-01' }, '2026-11-29'), '2026-11-29');
});
