/**
 * Pure arithmetic for dragging a map item: the item follows the mouse on the floor at a rate set
 * by how far it is from the camera (a pixel is worth more metres further away), and stays inside
 * the map's hall. No three.js here: tests/drag.test.ts checks it.
 */

export interface Vec2 {
  x: number;
  z: number;
}

export interface Bounds2 {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * The world move of a drag of `px`,`py` screen pixels (right/down), in metres: `right` and `fwd`
 * are the camera's horizontal unit vectors, `metersPerPixel` how much one pixel is worth on the
 * floor at the item's distance. Moving the mouse down brings the item toward you.
 */
export function screenMove(px: number, py: number, right: Vec2, fwd: Vec2, metersPerPixel: number): Vec2 {
  return {
    x: (right.x * px - fwd.x * py) * metersPerPixel,
    z: (right.z * px - fwd.z * py) * metersPerPixel,
  };
}

/** Where an item goes when dragged by `delta` from `start`, kept inside `bounds` (with a margin). */
export function clampToHall(start: Vec2, delta: Vec2, bounds: Bounds2, margin = 0.2): Vec2 {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  return {
    x: clamp(start.x + delta.x, bounds.minX + margin, bounds.maxX - margin),
    z: clamp(start.z + delta.z, bounds.minZ + margin, bounds.maxZ - margin),
  };
}

/** An item turned by `dir` steps of 15°: from `rotY`, wrapped to (-π, π] and rounded to 0.001 rad. */
export function turned(rotY: number | undefined, dir: number): number {
  const step = Math.PI / 12;
  let r = (rotY ?? 0) + dir * step;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r <= -Math.PI) r += Math.PI * 2;
  return Math.round(r * 1000) / 1000;
}
