import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTranscript, aggregateRecords, mergeRows, priceFor, normalizeModel, modelFamily,
  projectName, budgetPlan, dailySeries, monthlySeries, totals, sanitizeRows, tokenCost,
  parseAsks, aggregateAsks, mergeAsks, askSeries, askTotals,
  combineAsks, loggedThrough, asksByProject, withProjects, combineRows, loggedRows, askList, withRepoNames,
} from './claudeUsage.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAsks, readUsage, repoName, folderNames, withHook, withoutHook } from '../../public/claude-asks.mjs';
import { asksByMonth, askTextByDay, cleanNames, readKey, sameKey, usageByDay, addUsage } from '../../lib/claudeAskLog.js';

const line = (o) => JSON.stringify({
  type: 'assistant', requestId: 'req_1', sessionId: 's1', cwd: '/Users/dan/OneDrive/PrepDay',
  timestamp: '2026-11-03T15:00:00.000Z', effort: 'medium',
  message: { id: 'msg_1', model: 'claude-opus-5-5', usage: {
    input_tokens: 10, output_tokens: 1000, cache_read_input_tokens: 100000, cache_creation_input_tokens: 2000,
    cache_creation: { ephemeral_1h_input_tokens: 2000, ephemeral_5m_input_tokens: 0 },
  } },
  ...o,
});

test('model names normalise and price by longest prefix', () => {
  assert.equal(normalizeModel('us.anthropic.claude-opus-4-5-20251101-v1:0'), 'claude-opus-4-5');
  assert.equal(priceFor('claude-opus-4-5-20251101').input, 5);
  assert.equal(priceFor('claude-opus-4-1').input, 15);
  assert.equal(priceFor('claude-opus-5-5').cacheRead, 0.2);
  assert.ok(Math.abs(priceFor('claude-sonnet-4-6').cacheRead - 0.3) < 1e-12);
  assert.equal(priceFor('gpt-4'), null);
  assert.deepEqual(priceFor('claude-opus-5-6'), priceFor('claude-opus-5-5'));
  assert.deepEqual(priceFor('claude-sonnet-5-6'), priceFor('claude-sonnet-5-5'));
  assert.equal(modelFamily('claude-mythos-5-2'), 'fable');
});

test('project name comes from the cwd, folder name as fallback', () => {
  assert.equal(projectName('C:\\Users\\dan\\OneDrive\\recipe-tracker'), 'recipe-tracker');
  assert.equal(projectName('', '-home-user-PrepDay'), 'PrepDay');
});

test('a worktree session counts as its repo, in the page and in the logging hook', () => {
  const win = 'C:\\Users\\dan\\PrepDay\\.claude\\worktrees\\confident-rubin-79fa3a';
  const mac = '/Users/dan/PrepDay/.claude/worktrees/confident-rubin-79fa3a/src';
  for (const cwd of [win, mac]) {
    assert.equal(projectName(cwd), 'PrepDay');
    assert.equal(readAsks(ask('hi', { cwd }))[0].project, 'PrepDay');
  }
  const folder = 'C--Users-dan-PrepDay--claude-worktrees-confident-rubin-79fa3a';
  assert.equal(projectName('', folder), 'PrepDay');
  assert.equal(readAsks(ask('hi', { cwd: '' }), { folder })[0].project, 'PrepDay');
});

test('the logging hook names a project after its git remote', () => {
  const root = mkdtempSync(join(tmpdir(), 'asks-'));
  const repo = (dir, url) => {
    mkdirSync(join(root, dir, '.git'), { recursive: true });
    writeFileSync(join(root, dir, '.git', 'config'), `[core]\n\tbare = false\n[remote "other"]\n\turl = https://x/no.git\n${url ? `[remote "origin"]\n\turl = ${url}\n\tfetch = +refs\n` : ''}`);
  };
  try {
    repo('Sunday Website', 'https://github.com/Dbaldauf147/recipe-tracker.git');
    repo('pd', 'git@github.com:Dbaldauf147/PrepDay.git');
    repo('scratch', '');
    mkdirSync(join(root, 'pd', 'src'));
    mkdirSync(join(root, 'plain'));
    // A worktree kept outside the repo: .git is a file pointing into it.
    mkdirSync(join(root, 'pd', '.git', 'worktrees', 'wt'), { recursive: true });
    writeFileSync(join(root, 'pd', '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
    mkdirSync(join(root, 'wt'));
    writeFileSync(join(root, 'wt', '.git'), `gitdir: ${join(root, 'pd', '.git', 'worktrees', 'wt')}\n`);

    const names = ['Sunday Website', 'pd', 'pd/src', 'wt', 'scratch', 'plain', 'gone'].map(d => repoName(join(root, d)));
    assert.deepEqual(names, ['recipe-tracker', 'PrepDay', 'PrepDay', 'PrepDay', '', '', '']);

    const cwds = ['Sunday Website', 'plain', 'pd/.claude/worktrees/calm-owl-1'].map(d => join(root, d));
    const asks = readAsks(cwds.map((cwd, i) => ask(`q${i}`, { cwd })).join('\n'));
    assert.deepEqual(asks.map(a => a.project), ['recipe-tracker', 'plain', 'PrepDay']);
    const sent = folderNames();
    assert.equal(sent['Sunday Website'], 'recipe-tracker');
    assert.equal(sent['calm-owl-1'], 'PrepDay');
    assert.ok(!('plain' in sent));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('folder names map to repos only when unambiguous, and imports follow', () => {
  const seen = new Map([['pd', new Set(['PrepDay'])], ['src', new Set(['PrepDay', 'rally'])], ['rally', new Set(['other'])], ['x', new Set(['rally'])]]);
  assert.deepEqual(folderNames(seen), { pd: 'PrepDay', x: 'rally' });
  assert.deepEqual(cleanNames({ pd: 'PrepDay', same: 'same', __x__: 'y', '': 'z', a: '' }), { pd: 'PrepDay' });
  assert.deepEqual(cleanNames(null), {});
  const a = project => ({ day: '2026-11-03', project, count: 3 });
  const [imported, logged] = [[a('pd')], [a('PrepDay')]].map(l => withRepoNames(l, { pd: 'PrepDay' }));
  assert.deepEqual(combineAsks(imported, logged), [a('PrepDay')], 'not counted twice');
  assert.deepEqual(withRepoNames([a('toString')], {}), [a('toString')]);
});

test('asks split by project, per day and overall', () => {
  const a = (day, project, count) => ({ day, project, count });
  const asks = [a('2026-11-03', 'p', 1), a('2026-11-03', 'q', 4), a('2026-11-04', 'p', 5), a('2026-11-04', 'r', 0)];
  assert.deepEqual(asksByProject(asks), [{ project: 'p', count: 6 }, { project: 'q', count: 4 }]);
  const s = withProjects([{ day: '2026-11-02', asks: null }, { day: '2026-11-03', asks: 5 }], asks);
  assert.deepEqual(s.map(d => d.projects), [[], [{ project: 'q', count: 4 }, { project: 'p', count: 1 }]]);
});

test('parseTranscript dedupes repeated content-block lines and prices tokens', () => {
  const text = [line(), line(), line({ message: { id: 'x', model: '<synthetic>', usage: {} } }), '{bad json "usage"'].join('\n');
  const recs = parseTranscript(text);
  assert.equal(recs.length, 1);
  const r = recs[0];
  assert.equal(r.project, 'PrepDay');
  // 10*4 + 1000*20 + 100000*0.2 + 2000*8 per MTok
  assert.ok(Math.abs(r.cost - (40 + 20000 + 20000 + 16000) / 1e6) < 1e-12);
});

test('dedupe spans files through the shared seen set', () => {
  const seen = new Set();
  assert.equal(parseTranscript(line(), { seen }).length, 1);
  assert.equal(parseTranscript(line(), { seen }).length, 0);
});

test('fast mode doubles the price', () => {
  const t = { input: 1e6 };
  assert.equal(tokenCost('claude-opus-5-5', t, { fast: true }), 8);
});

test('aggregate + merge replace covered days only', () => {
  const recs = parseTranscript([line(), line({ requestId: 'req_2', sessionId: 's2', isSidechain: true })].join('\n'));
  const rows = aggregateRecords(recs, 'laptop');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].msgs, 2);
  assert.equal(rows[0].sessions, 2);
  assert.equal(rows[0].sub, 1);
  assert.deepEqual(rows[0].effort, { medium: 2 });
  const old = [
    { ...rows[0], day: '2026-10-01', cost: 5 },
    { ...rows[0], cost: 99 },
    { ...rows[0], source: 'desktop', cost: 7 },
  ];
  const merged = mergeRows(old, rows);
  assert.equal(merged.length, 3);
  assert.ok(merged.some(r => r.day === '2026-10-01'));
  assert.ok(!merged.some(r => r.cost === 99));
  assert.ok(merged.some(r => r.source === 'desktop'));
});

test('budget plan switches tiers before cutting volume', () => {
  const big = { source: 's', project: 'p', day: '2026-11-01', msgs: 1, sessions: 1, sub: 0, input: 0, cacheRead: 0, cacheW: 0, effort: {} };
  // 10M output tokens on Opus 5.5 = $200; on Sonnet 5.5 = $100.
  const rows = [{ ...big, model: 'claude-opus-5-5', output: 10e6, cost: 200 }];
  const p = budgetPlan(rows, 150);
  assert.equal(p.steps.length, 1);
  assert.ok(Math.abs(p.steps[0].share - 0.5) < 1e-9);
  assert.equal(p.volumeCut, 0);
  const p2 = budgetPlan(rows, 50);
  assert.equal(p2.steps[0].share, 1);
  assert.ok(Math.abs(p2.volumeCut - 0.5) < 1e-9);
  assert.ok(Math.abs(p2.after - 50) < 1e-9);
  assert.equal(budgetPlan(rows, 500).underBudget, true);
});

test('series zero-fill days and project the current month', () => {
  const rows = [{ day: '2026-11-02', model: 'claude-sonnet-5-5', cost: 3 }];
  const d = dailySeries(rows, '2026-11-01', '2026-11-03');
  assert.deepEqual(d.map(x => x.total), [0, 3, 0]);
  const m = monthlySeries(rows, '2026-11-10');
  assert.equal(m[0].projected, 9);
  assert.equal(totals([]).cacheHitRate, 0);
});

test('sanitizeRows drops junk from an imported file', () => {
  assert.equal(sanitizeRows([{ day: 'nope', model: 'x' }, { day: '2026-01-01', model: 'm', cost: '2' }]).length, 1);
  assert.deepEqual(sanitizeRows('x'), []);
});

const ask = (content, o = {}) => JSON.stringify({
  type: 'user', uuid: `u-${content}`, cwd: '/Users/dan/PrepDay', timestamp: '2026-11-03T15:00:00.000Z',
  message: { role: 'user', content }, ...o,
});

test('parseAsks counts typed prompts, not the other user lines', () => {
  const text = [
    ask('fix the chart'),
    ask([{ type: 'text', text: 'what is this?' }, { type: 'image' }], { uuid: 'img' }),
    ask('<command-message>verify</command-message>\n<command-name>/verify</command-name>'),
    ask('sent by phone', { origin: { kind: 'human' } }),
    JSON.stringify({ type: 'attachment', uuid: 'q', cwd: '/x/PrepDay', timestamp: '2026-11-03T15:05:00.000Z',
      attachment: { type: 'queued_command', prompt: 'also do this', commandMode: 'prompt' } }),
    // None of these is an ask:
    ask([{ type: 'tool_result', content: 'ok' }], { uuid: 'tr' }),
    ask('caveat', { isMeta: true }),
    ask('subagent brief', { isSidechain: true }),
    ask('summary of the session', { isCompactSummary: true }),
    ask('<command-name>/clear</command-name>'),
    ask('<local-command-stdout>done</local-command-stdout>'),
    ask('<task-notification>x</task-notification>'),
    ask('[Request interrupted by user]'),
    ask('from another agent', { origin: { kind: 'peer' } }),
    JSON.stringify({ type: 'attachment', uuid: 'n', timestamp: '2026-11-03T15:05:00.000Z',
      attachment: { type: 'queued_command', prompt: 'task done', commandMode: 'task-notification' } }),
    line(),
  ].join('\n');
  const seen = new Set();
  const asks = parseAsks(text, { seen });
  assert.equal(asks.length, 5);
  assert.equal(asks[0].project, 'PrepDay');
  assert.equal(parseAsks(text, { seen }).length, 0, 'a resumed session does not count them twice');
  // The logging hook carries its own copy of these rules.
  const sent = readAsks(text);
  assert.deepEqual(sent.map(a => a.project), asks.map(a => a.project));
  assert.equal(new Set(sent.map(a => a.id)).size, 5);
  assert.deepEqual(Object.keys(sent[0]), ['id', 'at', 'project', 'text']);
  assert.deepEqual(sent.map(a => a.text), ['fix the chart', 'what is this?', '/verify', 'sent by phone', 'also do this']);
});

test('asks merge by day, and unknown days stay apart from zero days', () => {
  const row = { source: 'a', project: 'p', model: 'm' };
  const fresh = aggregateAsks([{ day: '2026-11-03', project: 'p' }, { day: '2026-11-03', project: 'p' }],
    [{ ...row, day: '2026-11-03' }, { ...row, day: '2026-11-04' }], 'a');
  assert.deepEqual(fresh.map(a => a.count), [2, 0]);
  const asks = mergeAsks([{ source: 'a', day: '2026-11-03', project: 'p', count: 9 }, { source: 'b', day: '2026-11-03', project: 'p', count: 1 }], fresh);
  const rows = ['2026-11-01', '2026-11-05'].map(day => ({ ...row, day }));
  const days = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07'];
  const s = askSeries({ asks, rows, through: '2026-11-06' }, days);
  // before the first count · 2+1 · read, none typed · old-style import · idle day · after the last import
  assert.deepEqual(s.map(d => d.asks), [null, null, 3, 0, null, 0, null]);
  assert.deepEqual(askTotals(s), { total: 3, days: 3, perDay: 1 });
});

test('logged asks: key, Eastern day, junk dropped', () => {
  const secret = 'ab'.repeat(24);
  assert.deepEqual(readKey(`Bearer uid1.${secret}`), { uid: 'uid1', key: `uid1.${secret}` });
  for (const bad of [undefined, '', 'Bearer x', `Bearer a/b.${secret}`]) assert.equal(readKey(bad), null);
  assert.ok(sameKey('abc', 'abc'));
  assert.ok(!sameKey('abc', 'abd') && !sameKey('', '') && !sameKey(undefined, 'a'));
  const id = '0123456789abcdef';
  const now = Date.parse('2026-12-24T12:00:00Z');
  const months = asksByMonth([
    { id, at: '2026-12-01T01:00:00Z', project: 'PrepDay' }, // 8pm on Nov 30 in New York
    { id: '__proto__', at: '2026-12-01T01:00:00Z' }, { id, at: 'x' }, { id, at: '2020-01-01T00:00:00Z' }, null,
  ], now);
  assert.deepEqual(months, { '2026-11': { [id]: { d: '2026-11-30', p: 'PrepDay' } } });
});

test('asked text: keys removed, cut to length, listed in order by Eastern day', () => {
  const key = `uid1.${'ab'.repeat(24)}`;
  const read = body => readAsks(ask(body))[0].text;
  assert.equal(read(`use sk-ant-api03-${'x'.repeat(30)} and ${key} please`), 'use [key removed] and [key removed] please');
  assert.equal(read('keep recipe-tracker.md and v1.2.3'), 'keep recipe-tracker.md and v1.2.3');
  assert.equal(read('x'.repeat(5000)).length, 1000);
  const now = Date.parse('2026-12-24T12:00:00Z');
  const a = (n, at, text) => ({ id: String(n).repeat(16), at, project: 'PrepDay', text });
  const days = askTextByDay([
    a(1, '2026-12-01T01:00:00Z', 'later'), a(2, '2026-11-30T15:00:00Z', 'earlier'),
    a(3, '2026-12-01T01:00:00Z'), a(4, 'x', 'bad time'), null,
  ], now);
  assert.deepEqual(Object.keys(days), ['2026-11-30']);
  assert.deepEqual(askList({ asks: days['2026-11-30'] }).map(x => [x.text, x.project]), [['earlier', 'PrepDay'], ['later', 'PrepDay']]);
  assert.deepEqual(askList(undefined), []);
});

test('imported and logged asks are not added together; a silent log stops vouching', () => {
  const a = (project, count, source) => ({ source, day: '2026-11-03', project, count });
  const c = combineAsks([a('p', 3, 'x'), a('p', 1, 'y'), a('q', 2, 'x')], [a('p', 4), a('q', 5), a('r', 1)]);
  assert.deepEqual(c.map(x => [x.project, x.count]), [['p', 4], ['q', 5], ['r', 1]]);
  assert.equal(loggedThrough('2026-11-01T17:00:00Z', '2026-11-05'), '2026-11-05');
  assert.equal(loggedThrough('2026-10-01T17:00:00Z', '2026-11-05'), '2026-10-01');
  assert.equal(loggedThrough(undefined, '2026-11-05'), null);
});

test('logged usage matches an import of the same transcript, and is counted once', () => {
  const text = [
    line(), line(),
    line({ message: { id: 'm2', model: 'claude-sonnet-5-6', usage: { input_tokens: 5, output_tokens: 7, cache_creation_input_tokens: 9, speed: 'fast' } }, isSidechain: true }),
    line({ message: { id: 'm3', model: '<synthetic>', usage: {} } }),
  ].join('\n');
  const imported = aggregateRecords(parseTranscript(text), 'logged');
  const sent = readUsage(text);
  assert.equal(sent.length, 2);
  assert.ok(!JSON.stringify(sent).includes('msg_1'), 'ids are fingerprints');
  const now = Date.parse('2026-11-04T00:00:00Z');
  const day = usageByDay(sent, now)['2026-11-03'];
  const first = addUsage({}, { [sent[0].id]: day[sent[0].id] });
  const both = addUsage(first, day);
  assert.equal(addUsage(both, day), null, 'sending again changes nothing');
  const rows = loggedRows([both]);
  assert.deepEqual(rows.map(r => ({ ...r, sessions: 0 })), imported.map(r => ({ ...r, sessions: 0 })));
  // An import of the same day is not added on top.
  assert.equal(totals(combineRows(imported, rows)).cost, totals(imported).cost);
  assert.equal(totals(combineRows([], rows)).msgs, 2);
  assert.equal(totals(combineRows([{ ...imported[0], msgs: 9 }], rows)).msgs, 10, 'the fuller count wins per model');
  assert.deepEqual(loggedRows([{ rows: '{bad' }, undefined]), []);
});

test('usage that is not well formed is dropped', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const ok = { id: '0123456789abcdef', at: '2026-12-01T01:00:00Z', project: 'p', model: 'claude-opus-5-6', tokens: [1, -5, 'x', 1e99] };
  const days = usageByDay([{ ...ok, id: '__proto__' }, { ...ok, at: 'x' }, { ...ok, model: '<b>' }, { ...ok, tokens: 3 }, null, ok], now);
  assert.deepEqual(Object.keys(days), ['2026-11-30']);
  const r = days['2026-11-30'][ok.id];
  assert.deepEqual([r.input, r.output, r.cacheRead, r.cacheW5m, r.cacheW1h], [1, 0, 0, 1e8, 0]);
});

test('installing the hook keeps other settings and hooks, and is repeatable', () => {
  const mine = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
  const once = withHook(mine, 'node "prep-day-asks.mjs" hook');
  assert.equal(once.hooks.Stop.length, 2);
  assert.deepEqual(withHook(once, 'node "prep-day-asks.mjs" hook'), once);
  assert.deepEqual(withoutHook(once), mine);
  assert.deepEqual(withoutHook(withHook({}, 'node prep-day-asks.mjs hook')), {});
});
