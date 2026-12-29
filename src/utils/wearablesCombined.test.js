import test from 'node:test';
import assert from 'node:assert/strict';
import {
  METRIC, combineDays, combineWorkouts, readMetric, formatMetric, newestDay,
} from './wearablesCombined.js';
import { canViewPage } from './pageAccess.js';
import { fetchWhoopRange } from '../../lib/whoop.js';

// Raw Whoop records for a night, through the real server code.
async function whoopNight(start, end, tz = '-05:00') {
  const reply = {
    '/v2/cycle': [{ id: 1, start, end: null, timezone_offset: tz, score: { strain: 13.8, kilojoule: 8368, average_heart_rate: 75, max_heart_rate: 160 } }],
    '/v2/recovery': [{ cycle_id: 1, created_at: end, score: { recovery_score: 49, resting_heart_rate: 66, hrv_rmssd_milli: 26, spo2_percentage: 96.4, skin_temp_celsius: 33.7 } }],
    '/v2/activity/sleep': [{ id: 's', start, end, timezone_offset: tz, score: {
      stage_summary: { total_in_bed_time_milli: 9 * 3600000, total_awake_time_milli: 3600000, total_rem_sleep_time_milli: 2 * 3600000, total_slow_wave_sleep_time_milli: 3600000 },
      sleep_performance_percentage: 86, sleep_efficiency_percentage: 89, respiratory_rate: 15.1 } }],
  };
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = Object.keys(reply).find(p => String(url).includes(p));
    return { ok: true, json: async () => ({ records: reply[path] || [] }) };
  };
  try { return await fetchWhoopRange('t', start, end); } finally { globalThis.fetch = real; }
}

const oura = { '2026-12-28': { sleepHours: 7, sleepBreakdown: { deepHours: 1.5, coreHours: 4 }, hrv: 40, restingHeartRate: 60, readiness: 77, steps: 9000 } };

for (const [when, start] of [['before', '2026-12-28T04:00:00Z'], ['after', '2026-12-28T05:40:00Z']]) {
  test(`falling asleep ${when} midnight, both devices land on the morning after`, async () => {
    const days = combineDays(await whoopNight(start, '2026-12-28T13:00:00Z'), oura);
    assert.deepEqual(Object.keys(days), ['2026-12-28']);
    const d = days['2026-12-28'];
    assert.deepEqual(readMetric(d, METRIC.sleep), { whoop: 8, oura: 7, combined: 7.5 });
    assert.deepEqual(readMetric(d, METRIC.hrv), { whoop: 26, oura: 40, combined: 33 });
    assert.equal(readMetric(d, METRIC.strain).combined, 13.8);
    assert.equal(readMetric(d, METRIC.calories).combined, 2000);
    assert.equal(readMetric(d, METRIC.spo2).combined, 96.4);
    assert.equal(readMetric(d, METRIC.light).combined, 4.5);
  });
}

test('the stored Whoop history keeps its own day key', async () => {
  const { daily } = await whoopNight('2026-12-28T04:00:00Z', '2026-12-28T13:00:00Z');
  assert.equal(daily['2026-12-27'].sleepHours, 8);
});

test('scores are never averaged', () => {
  const day = { whoop: { recovery: 49 }, oura: { readiness: 77 } };
  assert.deepEqual(readMetric(day, METRIC.recovery), { whoop: 49, oura: 77, combined: null });
});

test('either device can be missing', () => {
  assert.deepEqual(combineDays(undefined, undefined), {});
  assert.equal(readMetric(combineDays(undefined, oura)['2026-12-28'], METRIC.sleep).combined, 7);
});

test('a morning of steps alone is not the headline day', () => {
  assert.equal(newestDay({ '2026-12-28': { oura: { sleepHours: 7 } }, '2026-12-29': { oura: { steps: 40 } } }), '2026-12-28');
  assert.equal(newestDay({}), null);
});

test('formatting', () => {
  assert.equal(formatMetric(7.999, METRIC.sleep), '8h 0m');
  assert.equal(formatMetric(0.5, METRIC.awake), '30m');
  assert.equal(formatMetric(2045, METRIC.calories), '2,045');
  assert.equal(formatMetric(0.24, METRIC.tempDev), '+0.2 °C');
  assert.equal(formatMetric(null, METRIC.hrv), '—');
});

test('one session on both devices is one row; separate sessions stay apart', () => {
  const w = [
    { id: 1, date: '2026-12-28', sportName: 'activity', start: '2026-12-28T15:00:00Z', end: '2026-12-28T16:00:00Z', strain: 9, calories: 200 },
    { id: 2, date: '2026-12-28', sportName: 'hiking-rucking', start: '2026-12-28T18:00:00Z', end: '2026-12-28T19:00:00Z', strain: 4, calories: 34 },
  ];
  const o = [
    { id: 'a', date: '2026-12-28', name: 'cycling', start: '2026-12-28T10:05:00-05:00', end: '2026-12-28T10:55:00-05:00', intensity: 'hard', calories: 300 },
    { id: 'b', date: '2026-12-27', name: 'walking', start: '2026-12-27T10:00:00-05:00', end: '2026-12-27T10:30:00-05:00', intensity: 'easy', calories: 90 },
  ];
  const rows = combineWorkouts(w, o);
  assert.deepEqual(rows.map(r => [r.name, r.sources.join('+'), r.calories]), [
    ['hiking rucking', 'Whoop', 34], ['cycling', 'Whoop+Oura', 250], ['walking', 'Oura', 90],
  ]);
});

test('the combined tab needs access to both devices', () => {
  const someone = { email: 'a@example.com' };
  assert.equal(canViewPage({}, 'wearables', someone), false);
  assert.equal(canViewPage({ oura: true }, 'wearables', someone), true);
  assert.equal(canViewPage({ oura: true, whoop: false }, 'wearables', someone), false);
});
