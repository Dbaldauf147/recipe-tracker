import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeTitle, compactDeployment, listDeployments } from '../../lib/vercelDeployments.js';

import { lastCompleteWeek, previousWeek, summarizeWeek, renderWeeklySummary, deploymentsForWeek, deploymentsFrom } from '../../lib/weeklySummary.js';
import { addDays, sevenDayAverage } from './claudeUsage.js';

const DAY = 86400000;

test('a deployment is named after the change it shipped', () => {
  assert.deepEqual(changeTitle('Merge pull request #383 from Dan/x\n\nClaude Usage: repo names'), { title: 'Claude Usage: repo names', pr: 383 });
  assert.deepEqual(changeTitle('Bulk Add: labels (and tags) (#4353)\n\nbody'), { title: 'Bulk Add: labels (and tags)', pr: 4353 });
  assert.deepEqual(changeTitle('Quick fix'), { title: 'Quick fix', pr: null });
  assert.deepEqual(changeTitle(undefined), { title: '', pr: null });
});

test('compactDeployment prefers the repo to the Vercel project name', () => {
  const d = compactDeployment({ uid: 'd1', name: 'sunday', createdAt: 5, readyState: 'ERROR', inspectorUrl: 'https://vercel.com/x',
    meta: { githubCommitRepo: 'recipe-tracker', githubCommitOrg: 'Dan', githubCommitSha: 'abc', githubCommitMessage: 'Fix (#7)' } });
  assert.deepEqual(d, { id: 'd1', at: 5, repo: 'recipe-tracker', sha: 'abc', state: 'ERROR', title: 'Fix', pr: 7, prUrl: 'https://github.com/Dan/recipe-tracker/pull/7', url: 'https://vercel.com/x' });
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

test('the weekly email charts two weeks of deployments with a 7-day average', () => {
  const week = lastCompleteWeek('2026-12-28');
  const prior = previousWeek(week);
  const from = deploymentsFrom(prior);
  // One a day before the finished week, three a day during it.
  const list = [];
  for (let d = from; d <= addDays(week.end, 1); d = addDays(d, 1)) {
    list.push({ day: d, repo: 'a' });
    if (d >= week.start && d <= week.end) list.push({ day: d, repo: 'b' }, { day: d, repo: 'b' });
  }
  const got = deploymentsForWeek(list, week, prior);
  assert.equal(got.total, 21);
  assert.equal(got.priorTotal, 7);
  assert.deepEqual(got.repos, [{ project: 'b', count: 14 }, { project: 'a', count: 7 }]);
  assert.equal(got.days.length, 14);
  assert.equal(got.days[0].trend, 1);
  assert.equal(got.days[13].trend, 3);

  const stats = summarizeWeek({}, week);
  const email = renderWeeklySummary({ stats, priorStats: stats, deployments: got, rasterize: () => 'png' });
  assert.match(email.html, /<h2[^>]*>Vercel deployments<\/h2>/);
  assert.match(email.html, /21 deployments · 3.0 a day · 7 the week before/);
  assert.match(email.html, /7-day average/);
  assert.match(email.text, /VERCEL DEPLOYMENTS\n {2}21 deployments[^\n]*\n {4}Sun {2}3 {2}\(7-day average 1.3\)/);
  // No image: the numbers stay and nothing explains a line that isn't there.
  assert.doesNotMatch(renderWeeklySummary({ stats, priorStats: stats, deployments: got }).html, /7-day average/);
  assert.match(renderWeeklySummary({ stats, priorStats: stats, deployments: { error: true } }).html, /Could not read deployments/);
  assert.doesNotMatch(renderWeeklySummary({ stats, priorStats: stats }).html, /Vercel/);
});

test('sevenDayAverage waits for seven known days', () => {
  assert.deepEqual(sevenDayAverage([null, 7, 0, 0, 0, 0, 0, 0, 14]), [null, null, null, null, null, null, null, 1, 2]);
});
