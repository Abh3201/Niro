import type { Shape, ShapeId } from "@niro/doc";
import type { Box } from "./geometry";
import type { Scene } from "./scene";
import { shapeBounds } from "./shapes";
import { isLocked, outermost } from "./structure";

/**
 * Lining shapes up: aligning their edges or centers, spacing them evenly,
 * and tidying them into a grid. Each works on the selection's units (a
 * group moves as one) and only works out how far each unit moves; the
 * engine writes the moves.
 */

export type AlignEdge = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

/** Space between shapes tidied into a grid, in world units. */
export const TIDY_GAP = 24;

/** A unit that can be lined up, and its box as drawn. */
export interface Unit {
  readonly shape: Shape;
  readonly box: Box;
}

export interface Move {
  readonly dx: number;
  readonly dy: number;
}

/**
 * What lining up `ids` moves: the outermost selected shapes, except locked
 * ones and arrows with an end on a shape (they follow their shapes).
 */
export function arrangeUnits(scene: Scene, ids: Iterable<ShapeId>): Unit[] {
  const units: Unit[] = [];
  for (const id of outermost(scene, ids)) {
    const shape = scene.get(id);
    if (!shape || isLocked(scene, id)) continue;
    if (shape.type === "arrow" && (shape.from !== null || shape.to !== null)) continue;
    units.push({ shape, box: shapeBounds(shape) });
  }
  return units;
}

/** Moves that line every unit's `edge` up with the outermost one's (for centers, the middle of them all). */
export function alignMoves(units: readonly Unit[], edge: AlignEdge): Map<ShapeId, Move> {
  const moves = new Map<ShapeId, Move>();
  if (units.length < 2) return moves;
  const minX = Math.min(...units.map((u) => u.box.minX));
  const maxX = Math.max(...units.map((u) => u.box.maxX));
  const minY = Math.min(...units.map((u) => u.box.minY));
  const maxY = Math.max(...units.map((u) => u.box.maxY));
  for (const { shape, box } of units) {
    let dx = 0;
    let dy = 0;
    if (edge === "left") dx = minX - box.minX;
    else if (edge === "right") dx = maxX - box.maxX;
    else if (edge === "center") dx = (minX + maxX) / 2 - (box.minX + box.maxX) / 2;
    else if (edge === "top") dy = minY - box.minY;
    else if (edge === "bottom") dy = maxY - box.maxY;
    else dy = (minY + maxY) / 2 - (box.minY + box.maxY) / 2;
    if (dx !== 0 || dy !== 0) moves.set(shape.id, { dx, dy });
  }
  return moves;
}

/**
 * Moves that space units evenly along `axis`: the first and last (by
 * center) stay, and the gaps between neighbors become equal. Needs three.
 */
export function distributeMoves(units: readonly Unit[], axis: DistributeAxis): Map<ShapeId, Move> {
  const moves = new Map<ShapeId, Move>();
  if (units.length < 3) return moves;
  const horizontal = axis === "horizontal";
  const start = (b: Box) => (horizontal ? b.minX : b.minY);
  const size = (b: Box) => (horizontal ? b.maxX - b.minX : b.maxY - b.minY);
  const center = (b: Box) => start(b) + size(b) / 2;
  const sorted = [...units].sort((a, b) => center(a.box) - center(b.box) || cmp(a, b));
  const first = sorted[0] as Unit;
  const last = sorted[sorted.length - 1] as Unit;
  const span = start(last.box) + size(last.box) - start(first.box);
  const total = sorted.reduce((sum, u) => sum + size(u.box), 0);
  const gap = (span - total) / (sorted.length - 1);
  let at = start(first.box);
  for (const unit of sorted) {
    const d = at - start(unit.box);
    if (d !== 0) moves.set(unit.shape.id, horizontal ? { dx: d, dy: 0 } : { dx: 0, dy: d });
    at += size(unit.box) + gap;
  }
  return moves;
}

/**
 * Moves that tidy units into a grid, in reading order (rows top to bottom,
 * left to right in each), as near square as it comes: each in a cell as big
 * as the biggest unit, `gap` apart, from where the top-left one is.
 */
export function tidyMoves(units: readonly Unit[], gap = TIDY_GAP): Map<ShapeId, Move> {
  const moves = new Map<ShapeId, Move>();
  if (units.length < 2) return moves;
  const cellW = Math.max(...units.map((u) => u.box.maxX - u.box.minX));
  const cellH = Math.max(...units.map((u) => u.box.maxY - u.box.minY));
  const left = Math.min(...units.map((u) => u.box.minX));
  const top = Math.min(...units.map((u) => u.box.minY));
  // Reading order: a unit starts a new row when it's below the middle of the row before.
  const byTop = [...units].sort((a, b) => a.box.minY - b.box.minY || cmp(a, b));
  const rows: Unit[][] = [];
  for (const unit of byTop) {
    const row = rows.at(-1);
    const rowMiddle = row
      ? Math.min(...row.map((u) => (u.box.minY + u.box.maxY) / 2))
      : Number.NEGATIVE_INFINITY;
    if (row && unit.box.minY <= rowMiddle) row.push(unit);
    else rows.push([unit]);
  }
  const ordered = rows.flatMap((row) => row.sort((a, b) => a.box.minX - b.box.minX || cmp(a, b)));
  const columns = Math.ceil(Math.sqrt(ordered.length));
  ordered.forEach((unit, i) => {
    const x = left + (i % columns) * (cellW + gap);
    const y = top + Math.floor(i / columns) * (cellH + gap);
    const dx = x - unit.box.minX;
    const dy = y - unit.box.minY;
    if (dx !== 0 || dy !== 0) moves.set(unit.shape.id, { dx, dy });
  });
  return moves;
}

/** Ties broken by id, so every order is the same on every machine. */
const cmp = (a: Unit, b: Unit) => (a.shape.id < b.shape.id ? -1 : a.shape.id > b.shape.id ? 1 : 0);
