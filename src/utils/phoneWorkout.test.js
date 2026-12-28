import test from 'node:test';
import assert from 'node:assert/strict';
import { rowsFromPhone, pickPhoneWorkout, withPhoneSessionSaved } from './phoneWorkout.js';

const row = (exercise) => ({ group: 'Back', exercise, sets: ['10', '', '', '', ''], weight: 50 });
const draft = { date: '2026-12-28', entries: [row('Pull-ups')] };

test('rows keep set marks and the phone fifth set, and are safe to edit', () => {
  const [r] = rowsFromPhone([{ ...row('Pull-ups'), setDone: [true], setStarted: [false, true] }, { sets: [] }]);
  assert.equal(r.weight, '50');
  assert.equal(r.sets.length, 5);
  assert.deepEqual([r.setDone, r.setStarted], [[true], [false, true]]);
  assert.deepEqual(rowsFromPhone([{ exercise: 'X' }])[0].sets, ['', '', '', '']);
});

test('the unfinished session wins over a saved one on the same day', () => {
  const workouts = [{ id: 'a', date: '2026-12-28', entries: [row('Rows')] }];
  assert.equal(pickPhoneWorkout({ draft, workouts, date: '2026-12-28' }).kind, 'draft');
});

test('falls back to the newest saved workout, skipping stretches and sauna-only days', () => {
  const day = '2026-12-28';
  const workouts = [
    { id: 'old', date: day, savedAt: '2026-12-28T08:00', entries: [row('A')] },
    { id: 'new', date: day, savedAt: '2026-12-28T18:00', entries: [row('B')] },
    { id: 'str', date: day, savedAt: '2026-12-28T20:00', stretch: true, entries: [row('C')] },
    { id: 'sau', date: day, savedAt: '2026-12-28T21:00', sauna: true, entries: [] },
  ];
  const got = pickPhoneWorkout({ draft: { cleared: true }, workouts, date: day, isStretch: w => !!w.stretch });
  assert.equal(got.kind, 'saved');
  assert.equal(got.session.id, 'new');
});

test('says which day when the phone session is for another one', () => {
  assert.deepEqual(pickPhoneWorkout({ draft, workouts: [], date: '2026-12-27' }), { kind: 'otherDate', date: '2026-12-28' });
  assert.deepEqual(pickPhoneWorkout({ draft: null, workouts: [], date: '2026-12-27' }), { kind: 'none' });
});

test('saving leaves the other workouts that day alone', () => {
  const day = '2026-12-28';
  const before = [
    { id: 'morning', date: day, entries: [row('A')] },
    { id: 'sauna', date: day, sauna: true, entries: [] },
    { id: 'evening', date: day, entries: [row('B')] },
  ];
  const ids = (w) => withPhoneSessionSaved(before, w).map(x => x.id);
  assert.deepEqual(ids({ id: 'new', date: day, entries: [] }), ['new', 'morning', 'sauna', 'evening']);
  assert.deepEqual(ids({ id: 'evening', date: day, sauna: true, entries: [] }), ['evening', 'morning']);
});
