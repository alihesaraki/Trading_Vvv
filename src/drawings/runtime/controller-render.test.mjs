import test from 'node:test';
import assert from 'node:assert/strict';
import { drawingOpacity } from './controller-render.js';

test('drawing opacity converts percentage to SVG alpha for every drawing tool', () => {
  assert.equal(drawingOpacity({ opacity: 100 }), 1);
  assert.equal(drawingOpacity({ opacity: 50 }), 0.5);
  assert.equal(drawingOpacity({ opacity: 0 }), 0);
  assert.equal(drawingOpacity({}), 1);
});

test('drawing opacity clamps invalid and out-of-range values safely', () => {
  assert.equal(drawingOpacity({ opacity: -20 }), 0);
  assert.equal(drawingOpacity({ opacity: 140 }), 1);
  assert.equal(drawingOpacity({ opacity: 'not-a-number' }), 1);
});
