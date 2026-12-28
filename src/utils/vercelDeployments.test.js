import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeTitle, compactDeployment, listDeployments } from '../../lib/vercelDeployments.js';

const DAY = 86400000;

test('a deployment is named after the change it shipped', () => {
  assert.deepEqual(changeTitle('Merge pull request #383 from Dan/x\n\nClaude Usage: repo names'), { title: 'Claude Usage: repo names', pr: 383 });
  assert.deepEqual(changeTitle('Bulk Add: labels (and tags) (#4353)\n\nbody'), { title: 'Bulk Add: labels (and tags)', pr: 4353 });
  assert.deepEqual(changeTitle('Quick fix'), { title: 'Quick fix', pr: null });
  assert.deepEqual(changeTitle(undefined), { title: '', pr: null });
});

test('compactDeployment prefers the repo to the Vercel project name', () => {
  const d = compactDeployment({ uid: 'd1', name: 'sunday', createdAt: 5, readyState: 'ERROR', inspectorUrl: 'https://vercel.com/x',
    meta: { githubCommitRepo: 'recipe-tracker', githubCommitOrg: 'Dan', githubCommitMessage: 'Fix (#7)' } });
  assert.deepEqual(d, { id: 'd1', at: 5, repo: 'recipe-tracker', state: 'ERROR', title: 'Fix', pr: 7, prUrl: 'https://github.com/Dan/recipe-tracker/pull/7', url: 'https://vercel.com/x' });
  assert.equal(compactDeployment({ uid: 'd2', name: 'cli-project', created: 6 }).repo, 'cli-project');
});

test('listDeployments pages through every window and lists each deployment once', async () => {
  const now = Date.parse('2026-12-28T12:00:00Z');
  // One every hour for 20 days: more than a page in each window.
  const all = Array.from({ length: 480 }, (_, i) => ({ uid: `d${i}`, name: 'p', createdAt: now - i * 3600000 }));
  let calls = 0;
  const get = async (url, { headers }) => {
    calls += 1;
    assert.equal(headers.Authorization, 'Bearer t');
    const q = new URL(url).searchParams;
    assert.equal(q.get('slug'), 'team');
    assert.equal(q.get('target'), 'production');
    const hits = all.filter(d => d.createdAt >= +q.get('since') && d.createdAt <= +q.get('until'));
    const page = hits.slice(0, 100);
    return { ok: true, json: async () => ({ deployments: page, pagination: { next: hits.length > 100 ? page[99].createdAt : null } }) };
  };
  const list = await listDeployments({ token: 't', team: 'team', since: now - 15 * DAY, now, get });
  assert.equal(list.length, 15 * 24 + 1);
  assert.ok(list.every((d, i) => !i || d.at < list[i - 1].at));
  assert.ok(calls <= 6);
  await assert.rejects(listDeployments({ token: 't', since: now - DAY, now, get: async () => ({ ok: false, status: 403 }) }), { status: 403 });
});
