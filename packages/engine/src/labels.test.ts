import type { Shape, ShapeId } from "@niro/doc";
import { describe, expect, it } from "vitest";
import { axisToward, curvePoints } from "./curve";
import { setLinePath } from "./elbow";
import { hasLabel, LABEL_SIZE, labelBox, labelCenter, labelShape } from "./labels";
import { drawnExtent, drawShape, LIGHT_PALETTE } from "./render";
import { layoutText } from "./text";

const measure = (s: string) => s.length * 0.5;

const line = (patch: Partial<Shape> = {}): Shape => ({
  id: "l1" as ShapeId,
  type: "arrow",
  x: 0,
  y: 0,
  w: 200,
  h: 0,
  rotation: 0,
  parentId: null,
  index: "a0",
  color: "black",
  text: "",
  points: [],
  from: null,
  to: null,
  ...patch,
});

describe("labelCenter", () => {
  it("is the middle of a straight line", () => {
    expect(labelCenter(line({ x: 10, y: 20, w: 100, h: 50 }))).toEqual({ x: 60, y: 45 });
  });

  it("is halfway along a bent path, not between its ends", () => {
    const elbow = line({ route: "elbow", x: 0, y: 0, w: 100, h: 100 });
    // Right 100 then down 300 then left 100: 500 long, so halfway is 150 down the middle leg.
    setLinePath(elbow, [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 300 },
      { x: 0, y: 300 },
    ]);
    expect(labelCenter(elbow)).toEqual({ x: 100, y: 150 });
  });

  it("is on a free curved arrow, at its middle by symmetry", () => {
    const c = labelCenter(line({ route: "curve", w: 200, h: 100 }));
    expect(c.x).toBeCloseTo(100);
    expect(c.y).toBeCloseTo(50);
  });

  it("is the end of a line with no length", () => {
    expect(labelCenter(line({ x: 5, y: 7, w: 0, h: 0 }))).toEqual({ x: 5, y: 7 });
  });
});

describe("labelShape", () => {
  it("is an upright text box centered on the line, in the line's id and text", () => {
    const l = line({ x: 0, y: 0, w: 200, h: 100, text: "yes", rotation: 0.3 });
    const label = labelShape(l, 40, 20);
    expect(label).toMatchObject({ id: l.id, type: "text", text: "yes", rotation: 0, w: 40, h: 20 });
    expect(label.x + label.w / 2).toBeCloseTo(100);
    expect(label.y + label.h / 2).toBeCloseTo(50);
  });

  it("is centered and LABEL_SIZE unless the line says otherwise", () => {
    expect(labelShape(line(), 40, 20)).toMatchObject({ align: "center", fontSize: LABEL_SIZE });
    expect(labelShape(line({ align: "left", fontSize: 32 }), 40, 20)).toMatchObject({
      align: "left",
      fontSize: 32,
    });
    // Labels don't grow to fill a box: "auto" is the default size.
    expect(labelShape(line({ fontSize: "auto" }), 40, 20).fontSize).toBe(LABEL_SIZE);
  });
});

describe("hasLabel", () => {
  it("is true for lines and arrows with text only", () => {
    expect(hasLabel(line({ text: "a" }))).toBe(true);
    expect(hasLabel(line({ type: "line", text: "a" }))).toBe(true);
    expect(hasLabel(line())).toBe(false);
    expect(hasLabel(line({ type: "rectangle", text: "a" }))).toBe(false);
  });
});

describe("a label's extent", () => {
  const labelled = line({ w: 200, h: 0, text: "a much longer label than the line is tall" });
  // As the engine does: wrapped at a width, then as tall as that made it.
  const height = layoutText(labelShape(labelled, 60, 0), measure).height;
  const layout = layoutText(labelShape(labelled, 60, height), measure);

  it("holds the whole label, which reaches above and below a flat line", () => {
    const box = labelBox(labelCenter(labelled), layout);
    expect(box.minY).toBeLessThan(-LABEL_SIZE / 2);
    expect(box.maxY).toBeGreaterThan(LABEL_SIZE / 2);
    const extent = drawnExtent(labelled, layout);
    expect(extent.minY).toBeLessThanOrEqual(box.minY);
    expect(extent.maxY).toBeGreaterThanOrEqual(box.maxY);
  });

  it("is drawn: a patch of board color, then the text", () => {
    const calls: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: (_, name) =>
          typeof name === "string" ? (..._args: unknown[]) => calls.push(name) : undefined,
        set: () => true,
      },
    ) as CanvasRenderingContext2D;
    drawShape(ctx, labelled, LIGHT_PALETTE, 1, { text: { layout, zoom: 1 } });
    expect(calls).toContain("stroke");
    expect(calls).toContain("fillRect");
    expect(calls).toContain("fillText");
    expect(calls.lastIndexOf("fillRect")).toBeLessThan(calls.lastIndexOf("fillText"));
  });
});

describe("curvePoints", () => {
  it("runs from one end to the other, leaving and arriving square to the sides", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 300, y: 200 };
    const points = curvePoints(a, { x: 1, y: 0 }, b, { x: 0, y: -1 });
    expect(points[0]).toEqual(a);
    expect(points.at(-1)).toEqual(b);
    // Out of `a` to the right, into `b` from above.
    const second = points[1] as { x: number; y: number };
    expect(second.x).toBeGreaterThan(0);
    expect(Math.abs(second.y)).toBeLessThan(second.x / 4);
    const beforeLast = points.at(-2) as { x: number; y: number };
    expect(beforeLast.y).toBeLessThan(200);
    expect(Math.abs(beforeLast.x - 300)).toBeLessThan((200 - beforeLast.y) / 4);
  });

  it("still bends between ends that touch", () => {
    const points = curvePoints({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 0 }, { x: -1, y: 0 });
    expect(points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });
});

describe("axisToward", () => {
  it("is the axis direction that points more toward the other point", () => {
    expect(axisToward({ x: 0, y: 0 }, { x: 10, y: 3 })).toEqual({ x: 1, y: 0 });
    expect(axisToward({ x: 0, y: 0 }, { x: -10, y: 3 })).toEqual({ x: -1, y: 0 });
    expect(axisToward({ x: 0, y: 0 }, { x: 2, y: -9 })).toEqual({ x: 0, y: -1 });
    expect(axisToward({ x: 0, y: 0 }, { x: 0, y: 0 })).toEqual({ x: 1, y: 0 });
  });
});
