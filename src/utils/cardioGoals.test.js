import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARDIO_GOALS, bpmRange, percentRange } from './cardioGoals.js';

test('ranges follow max heart rate', () => {
  assert.deepEqual(CARDIO_GOALS.map(percentRange), ['60–70%', '75–85%', '90–95%']);
  assert.deepEqual(CARDIO_GOALS.map(g => bpmRange(g, 180)), ['108–126 bpm', '135–153 bpm', '162–171 bpm']);
  assert.equal(bpmRange(CARDIO_GOALS[0], null), null);
});
