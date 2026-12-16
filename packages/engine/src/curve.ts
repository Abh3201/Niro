import type { Point } from "./geometry";

/**
 * Curved arrows: a cubic Bézier that leaves each end square to the side
 * it's on (or, at a free end, along whichever axis points more at the
 * other end), then flattened into short segments, so everything that
 * works on a line's points (drawing, heads, hit tests, labels, bounds)
 * works on curves unchanged.
 */

/** Segments a curve is drawn with: smooth at any zoom a board is read at. */
const STEPS = 32;
/** How far the curve keeps going straight out of each end, as a share of the distance between them. */
const PULL = 0.45;
/** At least this far, in board units, so close ends still bend smoothly. */
const MIN_PULL = 24;

/** The axis direction from `from` that points more toward `to`: right, left, down or up. */
export function axisToward(from: Point, to: Point): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return { x: 1, y: 0 };
  return Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
}

/** Points along the curve from `a`, leaving along `headingA`, to `b`, arriving against `headingB`. */
export function curvePoints(a: Point, headingA: Point, b: Point, headingB: Point): Point[] {
  const pull = Math.max(MIN_PULL, Math.hypot(b.x - a.x, b.y - a.y) * PULL);
  const c1 = { x: a.x + headingA.x * pull, y: a.y + headingA.y * pull };
  const c2 = { x: b.x + headingB.x * pull, y: b.y + headingB.y * pull };
  const points: Point[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const u = 1 - t;
    const k0 = u * u * u;
    const k1 = 3 * u * u * t;
    const k2 = 3 * u * t * t;
    const k3 = t * t * t;
    points.push({
      x: k0 * a.x + k1 * c1.x + k2 * c2.x + k3 * b.x,
      y: k0 * a.y + k1 * c1.y + k2 * c2.y + k3 * b.y,
    });
  }
  return points;
}
