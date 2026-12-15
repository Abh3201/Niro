import type { Shape, ShapeId } from "@niro/doc";
import { describe, expect, it } from "vitest";
import { alignMoves, distributeMoves, tidyMoves, type Unit } from "./align";

const unit = (id: string, x: number, y: number, w: number, h: number): Unit => ({
  shape: { id: id as ShapeId } as Shape,
  box: { minX: x, minY: y, maxX: x + w, maxY: y + h },
});

/** Where each unit's box starts after `moves`. */
const placed = (units: Unit[], moves: Map<ShapeId, { dx: number; dy: number }>) =>
  Object.fromEntries(
    units.map((u) => {
      const m = moves.get(u.shape.id) ?? { dx: 0, dy: 0 };
      return [u.shape.id, [u.box.minX + m.dx, u.box.minY + m.dy]];
    }),
  );

describe("alignMoves", () => {
  const units = [unit("a", 0, 0, 100, 50), unit("b", 200, 100, 50, 80), unit("c", 50, 300, 20, 20)];

  it("lines edges up with the outermost one", () => {
    expect(placed(units, alignMoves(units, "left"))).toEqual({
      a: [0, 0],
      b: [0, 100],
      c: [0, 300],
    });
    expect(placed(units, alignMoves(units, "right"))).toEqual({
      a: [150, 0],
      b: [200, 100],
      c: [230, 300],
    });
    expect(placed(units, alignMoves(units, "bottom"))).toEqual({
      a: [0, 270],
      b: [200, 240],
      c: [50, 300],
    });
  });

  it("centers on the middle of them all, and leaves what's there alone", () => {
    // Across: 0 to 250, so centers at 125.
    const moves = alignMoves(units, "center");
    expect(placed(units, moves)).toEqual({ a: [75, 0], b: [100, 100], c: [115, 300] });
    expect(alignMoves(units, "top").has("a" as ShapeId)).toBe(false);
    expect(alignMoves([units[0] as Unit], "left").size).toBe(0);
  });
});

describe("distributeMoves", () => {
  it("makes the gaps equal, keeping the outermost two where they are", () => {
    const units = [unit("a", 0, 0, 100, 10), unit("b", 110, 0, 50, 10), unit("c", 400, 0, 100, 10)];
    // Span 500, shapes 250 wide: gaps of 125.
    expect(placed(units, distributeMoves(units, "horizontal"))).toEqual({
      a: [0, 0],
      b: [225, 0],
      c: [400, 0],
    });
  });

  it("orders by center, down the board too", () => {
    const units = [unit("c", 0, 300, 10, 100), unit("a", 0, 0, 10, 50), unit("b", 0, 60, 10, 10)];
    // Span 400, shapes 160 tall: gaps of 120.
    expect(placed(units, distributeMoves(units, "vertical"))).toEqual({
      a: [0, 0],
      b: [0, 170],
      c: [0, 300],
    });
  });

  it("needs three shapes", () => {
    expect(distributeMoves([unit("a", 0, 0, 1, 1), unit("b", 9, 0, 1, 1)], "horizontal").size).toBe(
      0,
    );
  });
});

describe("tidyMoves", () => {
  it("puts shapes in a near-square grid in reading order, from the top-left", () => {
    // Two rough rows: a and b on top (b left of a), c and d below, e last.
    const units = [
      unit("a", 300, 10, 100, 100),
      unit("b", 20, 0, 100, 100),
      unit("c", 150, 200, 100, 100),
      unit("d", 0, 210, 100, 100),
      unit("e", 50, 400, 50, 50),
    ];
    expect(placed(units, tidyMoves(units, 10))).toEqual({
      b: [0, 0],
      a: [110, 0],
      d: [220, 0],
      c: [0, 110],
      e: [110, 110],
    });
  });
});
