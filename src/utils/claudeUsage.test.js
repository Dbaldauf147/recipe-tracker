import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTranscript, aggregateRecords, mergeRows, priceFor, normalizeModel, modelFamily,
  projectName, budgetPlan, dailySeries, monthlySeries, totals, sanitizeRows, tokenCost,
} from './claudeUsage.js';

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
  assert.equal(modelFamily('claude-mythos-5-2'), 'fable');
});

test('project name comes from the cwd, folder name as fallback', () => {
  assert.equal(projectName('C:\\Users\\dan\\OneDrive\\recipe-tracker'), 'recipe-tracker');
  assert.equal(projectName('', '-home-user-PrepDay'), 'PrepDay');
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
