import test from 'node:test';
import assert from 'node:assert/strict';
import { clampToHall, screenMove, turned } from '../src/client/features/mapedit/geometry.js';

const hall = { minX: -20, maxX: 20, minZ: -40, maxZ: 40 };
const RIGHT = { x: 1, z: 0 };
const FWD = { x: 0, z: -1 };

test('a pixel drag moves the item along the camera’s right and depth at its distance', () => {
  // Right on screen is +x; mouse down brings the item toward the viewer (+z).
  const m = screenMove(100, 0, RIGHT, FWD, 0.02);
  assert.ok(Math.abs(m.x - 2) < 1e-9 && Math.abs(m.z) < 1e-9);
  const back = screenMove(0, 100, RIGHT, FWD, 0.02);
  assert.ok(Math.abs(back.z - 2) < 1e-9);
  // Further away, a pixel is worth more: twice the scale, twice the move.
  const far = screenMove(100, 0, RIGHT, FWD, 0.04);
  assert.ok(Math.abs(far.x - 4) < 1e-9);
});

test('an item dragged past a wall stops at it, never outside the hall', () => {
  assert.deepEqual(clampToHall({ x: 18, z: 0 }, { x: 10, z: 0 }, hall), { x: 19.8, z: 0 });
  assert.deepEqual(clampToHall({ x: -18, z: 0 }, { x: -10, z: 0 }, hall), { x: -19.8, z: 0 });
  assert.deepEqual(clampToHall({ x: 0, z: 39 }, { x: 0, z: 10 }, hall), { x: 0, z: 39.8 });
  // Inside the hall it lands exactly where dragged.
  assert.deepEqual(clampToHall({ x: 2, z: -3 }, { x: -1.5, z: 0.5 }, hall), { x: 0.5, z: -2.5 });
});

test('Q/E turn in steps of 15° and wrap round, rounded for the map file', () => {
  assert.equal(turned(0, 1), Math.round((Math.PI / 12) * 1000) / 1000);
  assert.equal(turned(0, -1), -Math.round((Math.PI / 12) * 1000) / 1000);
  assert.ok(turned(3.1, 1) < 0, 'wraps past π into the negative');
  assert.equal(turned(undefined, 0), 0);
  // A full turn comes back where it started.
  let r = 0;
  for (let i = 0; i < 24; i++) r = turned(r, 1);
  // Each step is rounded to a milliradian for the map file, so a full turn drifts by a few of them.
  assert.ok(Math.abs(r) < 0.01, `a full turn lands at ${r}`);
});
