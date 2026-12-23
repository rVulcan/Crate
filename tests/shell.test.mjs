// Unit tests for Crate Shell (console mode) and the visualizer's timing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { frameDue, fadeLevel } from '../www/js/viz-timing.js';

/* ---- visualizer timing ---- */
test('visualizer: capped at 30 fps', () => {
  assert.equal(frameDue(16.7, 0), false);
  assert.equal(frameDue(33.3, 0), true);
});
test('visualizer: never more than 30 frames in a second, on any screen', () => {
  for (const hz of [60, 75, 120, 144, 165, 240]) {
    let last = 0, n = 0;
    for (let i = 1; i <= hz; i++) { const now = i * 1000 / hz; if (frameDue(now, last)) { n++; last = now; } }
    assert.ok(n <= 30 && n >= 24, `${hz} Hz drew ${n}`);
  }
});
test('visualizer: fades out, then stops', () => {
  assert.equal(fadeLevel(1000, null), 1);
  assert.equal(fadeLevel(1400, 1000), 0.5);
  assert.equal(fadeLevel(1800, 1000), 0);
  assert.equal(fadeLevel(990, 1000), 1);
});
