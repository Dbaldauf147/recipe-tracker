import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSessions, restSecondsOf, sessionBand, summarizeSessions } from './huberman.js';
import { effectiveMechanic, inferMechanic } from './exerciseMechanic.js';
import { nextSetKind, withSetKind } from './setKind.js';
import { analyzeWeeklyOverload, workingSetIndices } from './weeklyOverload.js';

const LIB = [
  { exercise: 'Bench press', primaryMuscles: 'Pectoralis major' },
  { exercise: 'Cable fly', primaryMuscles: 'Pectoralis major' },
];
const run = (entries, extra = {}) => analyzeSessions([{ id: 'a', date: '2026-12-20', entries, ...extra }], { exerciseLibrary: LIB });

test('mechanic is guessed from the name, and a saved tag wins', () => {
  for (const n of ['Bench press', 'Lat pull downs (bar)', 'Romanian deadlifts - barbell', 'Hip thrust_barbell', 'One arm rows', 'Leg press', 'T bar machine', 'Triangle pushup', 'Dumbbell shoulder press', 'Weighted pull-up'])
    assert.equal(inferMechanic(n), 'Compound', n);
  for (const n of ['Leg press calf raise', 'Pallof press', 'Hamstring curls', 'Tricep push down machine', 'Tricep rope pushdowns', 'Leg extensions', 'Cable lat pullover', 'Seated abductors', 'Face pulls', 'Cable fly'])
    assert.equal(inferMechanic(n), 'Isolation', n);
  assert.equal(inferMechanic('Mystery machine'), '');
  assert.equal(effectiveMechanic({ exercise: 'Bench press', mechanic: 'isolation' }), 'Isolation');
});

test('rest target follows the mechanic: 3:00 compound, 2:00 isolation', () => {
  const [s] = run([
    { exercise: 'Bench press', sets: ['8', '8', '8'], time: '2:00' },
    { exercise: 'Cable fly', sets: ['8', '8', '8'], time: '2:00' },
    { exercise: 'Mystery machine', group: 'Chest', sets: ['8'], time: '2:00' },
    { exercise: 'Cable fly', sets: ['8'], time: '' },
  ]);
  assert.deepEqual(s.exercises.map(e => e.checks.rest), [false, true, null, null]);
  assert.equal(restSecondsOf('90'), 90);
});

test('a warm-up set does not count as work, and failure is judged on working sets only', () => {
  let e = { exercise: 'Bench press', sets: ['12', '8', '8', '7'] };
  e = withSetKind(e, 0, 'warmup');
  for (const i of [1, 2]) e = withSetKind(e, i, 'failure');
  assert.deepEqual(workingSetIndices(e), [1, 2, 3]);
  assert.deepEqual(run([e])[0].exercises[0].checks, { sets: true, warmup: true, rest: null, failure: false });
  assert.equal(run([withSetKind(e, 3, 'failure')])[0].exercises[0].checks.failure, true);
});

test('unmarked warm-up and failure are unknown, not missed', () => {
  const r = summarizeSessions(run([{ exercise: 'Bench press', sets: ['8', '8'] }]));
  assert.deepEqual(r.failure, { met: 0, judged: 0, unknown: 1 });
  assert.deepEqual(r.warmup, { met: 0, judged: 0, unknown: 1 });
  assert.deepEqual(r.sets, { met: 0, judged: 1, unknown: 0 });
});

test('a logged "Warm up" row covers the session and is not itself work', () => {
  const entries = [{ exercise: 'Warm up', group: 'Chest', sets: ['5m'] }, { exercise: 'Bench press', sets: ['8', '8', '8', '8'] }];
  const [s] = run(entries);
  assert.equal(s.exercises.length, 1);
  assert.equal(s.exercises[0].checks.warmup, true);
  assert.deepEqual(s.muscles.map(m => [m.key, m.sets, m.band]), [['chest', 4, 'ok']]);
  const wk = analyzeWeeklyOverload([{ date: '2026-12-20', entries }], { exerciseLibrary: LIB, now: new Date(2026, 11, 28) });
  assert.equal(wk.muscles[0].sets.reduce((a, b) => a + b), 4);
});

test('4–9 sets per muscle per session', () => {
  assert.deepEqual([3, 4, 9, 10].map(sessionBand), ['under', 'ok', 'ok', 'over']);
});

test('cardio and stretch sessions are skipped; deloads are listed but not scored', () => {
  assert.equal(run([{ exercise: 'Run', group: 'Cardio', sets: ['30m'] }, { exercise: 'Hip stretch', group: 'Legs', sets: ['30s'] }]).length, 0);
  const d = run([{ exercise: 'Bench press', sets: ['8'] }], { deload: true });
  assert.equal(d.length, 1);
  assert.equal(summarizeSessions(d).sets.judged, 0);
});

test('marking cycles back to plain and leaves no field or holes behind', () => {
  assert.deepEqual(['', 'failure', 'warmup'].map(nextSetKind), ['failure', 'warmup', '']);
  const e = withSetKind({ sets: ['8', '8', '8'] }, 2, 'failure');
  assert.deepEqual(e.setKind, ['', '', 'failure']);
  assert.equal('setKind' in withSetKind(e, 2, ''), false);
});
