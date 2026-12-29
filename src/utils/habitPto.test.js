import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ptoCellsToStamp, ptoMarkFor, ptoNotifyCandidates, effectivePtoRanges, samePtoRanges, pressPtoDay, setPtoRangeIgnored } from './habitPto.js';

// Wed 19 Aug 2026; PTO Sat 15th → Sat 22nd, so only the 15th–19th can stamp.
const TODAY = new Date(2026, 7, 19);
const RANGE = [{ id: 'r1', start: '2026-08-15', end: '2026-08-22', label: 'Trip' }];
const PTO_DAYS = ['2026-08-15', '2026-08-16', '2026-08-17', '2026-08-18', '2026-08-19'];

const marks = (habits, log = {}, automations = []) =>
  ptoCellsToStamp(habits, log, automations, RANGE, TODAY).map(c => `${c.habitId} ${c.key} ${c.mark}`).sort();

test('ptoMarkFor: Done only when the habit opts in', () => {
  assert.equal(ptoMarkFor({ ptoDone: true }), 'done');
  assert.equal(ptoMarkFor({}), 'skipped');
  assert.equal(ptoMarkFor(null), 'skipped');
});

test('a ptoDone habit logs Done on every PTO day, off-days included', () => {
  // Fri/Sat/Sun only — the real "Weekend habit early completion".
  const h = { id: 'h1', cadence: 'Daily', trackDays: [0, 5, 6], ptoDone: true };
  assert.deepEqual(marks([h]), PTO_DAYS.map(k => `h1 ${k} done`));
});

test('other habits keep Skip on their tracked days only', () => {
  const h = { id: 'h2', cadence: 'Daily', trackDays: [1, 2, 3, 4, 5] };
  assert.deepEqual(marks([h]), ['2026-08-17', '2026-08-18', '2026-08-19'].map(k => `h2 ${k} skipped`));
});

test('a ptoDone habit never overwrites a mark you made', () => {
  const h = { id: 'h1', cadence: 'Daily', ptoDone: true };
  const out = marks([h], { '2026-08-16': { h1: 'skipped' } });
  assert.ok(!out.some(m => m.includes('2026-08-16')));
  assert.equal(out.length, 4);
});

test('a ptoDone habit is stamped even when automatic, but not when parked', () => {
  const auto = { id: 'h1', cadence: 'Daily', status: 'Automatically', ptoDone: true };
  assert.equal(marks([auto]).length, 5);
  const ruled = { id: 'h1', cadence: 'Daily', ptoDone: true };
  assert.equal(marks([ruled], {}, [{ habitId: 'h1', enabled: true }]).length, 5);
  assert.deepEqual(marks([{ id: 'h1', cadence: 'Daily', status: 'On Hold', ptoDone: true }]), []);
});

test('a habit linked to the PTO-day notification keeps today open', () => {
  const keys = ptoCellsToStamp([{ id: 'h1', name: 'D', cadence: 'Daily', ptoNotify: true }], {}, [], RANGE, TODAY)
    .map(c => c.key).sort();
  assert.deepEqual(keys, ['2026-08-15', '2026-08-16', '2026-08-17', '2026-08-18']);
});

test('ptoNotify is moot for a ptoDone habit — today still logs Done', () => {
  const cells = ptoCellsToStamp([{ id: 'h1', name: 'D', cadence: 'Daily', ptoNotify: true, ptoDone: true }], {}, [], RANGE, TODAY);
  assert.ok(cells.some(c => c.key === '2026-08-19' && c.mark === 'done'));
});

test('ptoNotifyCandidates drops bad and parked habits, keeps automatic ones', () => {
  const names = ptoNotifyCandidates([
    { id: 'a', name: 'Zed' }, { id: 'b', name: 'Bad', habitType: 'bad' },
    { id: 'c', name: 'Held', status: 'On Hold' }, { id: 'd', name: 'Auto', status: 'Automatically' },
  ]).map(h => h.name);
  assert.deepEqual(names, ['Auto', 'Zed']);
});

test('effectivePtoRanges merges Rally ranges in, tagged read-only', () => {
  const all = effectivePtoRanges(
    [{ id: 'm', start: '2026-12-20', end: '2026-12-22', label: 'Home' }],
    [{ id: 'rally_x', start: '2026-12-01', end: '2026-12-03', label: 'Ski' }, { start: 'junk' }],
  );
  assert.deepEqual(all.map(r => [r.id, r.source || '']), [['rally_x', 'rally'], ['m', '']]);
});

test('a Rally range feeds the PTO stamp like a booked one', () => {
  const cells = ptoCellsToStamp([{ id: 'h1', name: 'D', cadence: 'Daily' }], {}, [], effectivePtoRanges([], RANGE), TODAY);
  assert.ok(cells.length > 0);
});

test('samePtoRanges ignores order and ids, not dates', () => {
  const a = [{ id: '1', start: '2026-12-01', end: '2026-12-02', label: '' }, { id: '2', start: '2026-12-05', end: '2026-12-05', label: '' }];
  assert.ok(samePtoRanges(a, [...a].reverse().map(r => ({ ...r, id: 'x' + r.id }))));
  assert.ok(!samePtoRanges(a, [a[0]]));
});

test('ptoSkipCells: every PTO day of a daily habit, off-days too, but not ptoDone or bad', async () => {
  const { ptoSkipCells } = await import('./habitPto.js');
  const now = new Date(2026, 11, 24, 12);
  const cells = ptoSkipCells([
    { id: 'wk', cadence: 'Daily', trackDays: [0, 6] },
    { id: 'pd', cadence: 'Daily', ptoDone: true },
    { id: 'mo', cadence: 'Monthly' },
  ], [], [{ start: '2026-12-23', end: '2026-12-27' }], now);
  assert.deepEqual([...cells].sort(), ['2026-12-23|wk', '2026-12-24|wk']);
});

const spans = rs => rs.map(r => `${r.start.slice(5)}>${r.end.slice(5)}${r.label ? ` ${r.label}` : ''}`);
const XMAS = [{ id: 'x', start: '2026-12-24', end: '2026-12-27', label: 'Xmas' }];

test('togglePtoDay off trims an end, splits the middle, and removes a lone day', async () => {
  const { togglePtoDay } = await import('./habitPto.js');
  assert.deepEqual(spans(togglePtoDay(XMAS, '2026-12-24', 'n')), ['12-25>12-27 Xmas']);
  assert.deepEqual(spans(togglePtoDay(XMAS, '2026-12-27', 'n')), ['12-24>12-26 Xmas']);
  const split = togglePtoDay(XMAS, '2026-12-25', 'n');
  assert.deepEqual(spans(split), ['12-24>12-24 Xmas', '12-26>12-27 Xmas']);
  assert.notEqual(split[0].id, split[1].id);
  assert.deepEqual(togglePtoDay([{ id: 'a', start: '2026-12-31', end: '2026-12-31' }], '2026-12-31', 'n'), []);
});

test('togglePtoDay on grows, joins the same trip, and starts a new range', async () => {
  const { togglePtoDay } = await import('./habitPto.js');
  assert.deepEqual(spans(togglePtoDay(XMAS, '2026-12-28', 'n')), ['12-24>12-28 Xmas']);
  assert.deepEqual(spans(togglePtoDay(XMAS, '2026-12-23', 'n')), ['12-23>12-27 Xmas']);
  // Off then on again is a round trip, not a pile of fragments.
  assert.deepEqual(togglePtoDay(togglePtoDay(XMAS, '2026-12-25', 'n'), '2026-12-25', 'm'), XMAS);
  assert.deepEqual(spans(togglePtoDay(XMAS, '2027-01-01', 'n')), ['12-24>12-27 Xmas', '01-01>01-01']);
  // Overlapping ranges: one click really turns the day off.
  const both = [...XMAS, { id: 'y', start: '2026-12-26', end: '2026-12-29' }];
  assert.deepEqual(spans(togglePtoDay(both, '2026-12-26', 'n')), ['12-24>12-25 Xmas', '12-27>12-27 Xmas', '12-27>12-29']);
});

test('dayKeysOfMonth covers the month, leap February included', async () => {
  const { dayKeysOfMonth } = await import('./habitPto.js');
  assert.equal(dayKeysOfMonth(new Date(2028, 1, 10)).length, 29);
  assert.equal(dayKeysOfMonth(new Date(2026, 11, 27)).at(-1), '2026-12-31');
});

test('ptoLeftoverCells: only marks PTO wrote, on days no longer covered', async () => {
  const { ptoLeftoverCells } = await import('./habitPto.js');
  const habits = [{ id: 'a', cadence: 'Daily' }, { id: 'b', cadence: 'Daily' }];
  const log = { '2026-12-25': { a: 'skipped', b: 'done' }, '2026-12-26': { a: 'skipped' } };
  const cells = ptoLeftoverCells(habits, log, [], XMAS, [{ id: 'x', start: '2026-12-26', end: '2026-12-27' }], new Date(2026, 11, 27));
  assert.deepEqual(cells.map(c => `${c.key} ${c.habitId}`), ['2026-12-25 a']);
});

const EOY = [{ id: 'eoy', start: '2026-12-28', end: '2026-12-30', label: 'EOY' }];

test('ignored days are cut out of Rally ranges, not booked ones', () => {
  const split = effectivePtoRanges([], EOY, ['2026-12-29']);
  assert.deepEqual(spans(split), ['12-28>12-28 EOY', '12-30>12-30 EOY']);
  assert.notEqual(split[0].id, split[1].id);
  assert.deepEqual(effectivePtoRanges([], EOY, ['2026-12-28', '2026-12-29', '2026-12-30']), []);
  assert.deepEqual(spans(effectivePtoRanges(EOY, [], ['2026-12-29'])), ['12-28>12-30 EOY']);
  assert.deepEqual(spans(effectivePtoRanges([], EOY, undefined)), ['12-28>12-30 EOY']);
});

test('an ignored Rally day is not stamped', () => {
  const ranges = effectivePtoRanges([], RANGE, ['2026-08-17']);
  const keys = ptoCellsToStamp([{ id: 'h1', cadence: 'Daily' }], {}, [], ranges, TODAY).map(c => c.key).sort();
  assert.deepEqual(keys, PTO_DAYS.filter(k => k !== '2026-08-17'));
});

test('pressPtoDay ignores a Rally day, takes it back, and clears a doubly booked one', () => {
  const off = pressPtoDay({ manual: [], rally: EOY, ignored: [] }, '2026-12-29', 'n');
  assert.deepEqual(off, { manual: [], ignored: ['2026-12-29'] });
  assert.deepEqual(pressPtoDay({ ...off, rally: EOY }, '2026-12-29', 'n'), { manual: [], ignored: [] });
  const both = pressPtoDay({ manual: [{ id: 'm', start: '2026-12-27', end: '2026-12-28' }], rally: EOY, ignored: [] }, '2026-12-28', 'n');
  assert.deepEqual(spans(effectivePtoRanges(both.manual, EOY, both.ignored)), ['12-27>12-27', '12-29>12-30 EOY']);
});

test('setPtoRangeIgnored covers the whole range and leaves other days alone', () => {
  const off = setPtoRangeIgnored(['2026-11-01', '2026-12-29'], EOY[0], true);
  assert.deepEqual(off, ['2026-11-01', '2026-12-28', '2026-12-29', '2026-12-30']);
  assert.deepEqual(setPtoRangeIgnored(off, EOY[0], false), ['2026-11-01']);
});

// ── Rally sync clean-up ─────────────────────────────────────────────────────

const sweep = async (over) => {
  const { rallyLeftoverSkips } = await import('./habitPto.js');
  return rallyLeftoverSkips({
    habits: [{ id: 'a', cadence: 'Daily' }, { id: 'b', cadence: 'Daily' }],
    habitLog: {}, habitLogAuto: {}, automations: [], manual: [], ignored: [],
    before: [], after: [], from: '2026-11-29', ...over,
  }, new Date(2026, 11, 29)).map(c => `${c.key} ${c.habitId}`);
};
const DEC29 = [{ id: 'r', start: '2026-12-29', end: '2026-12-29' }];

test('a day taken off PTO in Rally loses its Skips and nothing else', async () => {
  const habitLog = { '2026-12-28': { a: 'skipped' }, '2026-12-29': { a: 'skipped', b: 'done' } };
  assert.deepEqual(await sweep({ habitLog, before: EOY, after: [{ id: 'x', start: '2026-12-28', end: '2026-12-28' }] }), ['2026-12-29 a']);
  // Still PTO because it's booked here too, or was already ignored.
  assert.deepEqual(await sweep({ habitLog, before: DEC29, manual: DEC29 }), []);
  assert.deepEqual(await sweep({ habitLog, before: DEC29, ignored: ['2026-12-29'] }), []);
  // The first ever sync has nothing to compare with.
  assert.deepEqual(await sweep({ habitLog, before: undefined, after: DEC29 }), []);
});

test('Skips the automation engine wrote, and a ptoDone Done, stay', async () => {
  const habitLog = { '2026-12-29': { a: 'skipped', d: 'done' } };
  assert.deepEqual(await sweep({ habitLog, habitLogAuto: habitLog, before: DEC29 }), []);
  assert.deepEqual(await sweep({ habits: [{ id: 'd', cadence: 'Daily', ptoDone: true }], habitLog, before: DEC29 }), []);
});

test('days that only aged out of the Rally feed keep their Skips', async () => {
  // Fri 27 → Mon 30 Nov. The Friday drops out, and the weekend goes with it.
  const habitLog = Object.fromEntries(['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'].map(k => [k, { a: 'skipped' }]));
  const before = [{ id: 'r', start: '2026-11-27', end: '2026-11-30' }];
  assert.deepEqual(await sweep({ habitLog, before, after: [{ id: 'r', start: '2026-11-30', end: '2026-11-30' }], from: '2026-11-28' }), []);
  assert.deepEqual(await sweep({ habitLog, before, after: [], from: '2026-12-01' }), []);
});
