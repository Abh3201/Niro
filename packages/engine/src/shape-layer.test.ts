import { describe, expect, it } from "vitest";
import { type LayerView, layerView, planRepaint, worldOf } from "./shape-layer";

const view = (patch: Partial<LayerView> = {}): LayerView => ({
  scale: 2,
  tx: 0,
  ty: 0,
  width: 800,
  height: 600,
  ...patch,
});
const none = { all: false, boxes: [] };

describe("layerView", () => {
  it("shifts by whole device pixels, so pans move the picture exactly", () => {
    const v = layerView({ x: 10.3, y: -4.71, zoom: 1.5 }, { width: 400, height: 300 }, 2);
    expect(v.scale).toBe(3);
    expect(Number.isInteger(v.tx) && Number.isInteger(v.ty)).toBe(true);
    expect(v.tx).toBe(Math.round(-10.3 * 3));
    expect(v).toMatchObject({ width: 800, height: 600 });
  });
});

describe("planRepaint", () => {
  it("draws everything the first time, after a zoom or resize, or when everything changed", () => {
    expect(planRepaint(null, view(), none).kind).toBe("full");
    expect(planRepaint(view(), view({ scale: 3 }), none).kind).toBe("full");
    expect(planRepaint(view(), view({ width: 900 }), none).kind).toBe("full");
    expect(planRepaint(view(), view(), { all: true, boxes: [] }).kind).toBe("full");
  });

  it("does nothing when nothing changed", () => {
    expect(planRepaint(view(), view(), none).kind).toBe("none");
  });

  it("moves the picture on a pan and draws only the uncovered strips", () => {
    const plan = planRepaint(view(), view({ tx: 12, ty: -5 }), none);
    expect(plan).toEqual({
      kind: "partial",
      dx: 12,
      dy: -5,
      rects: [
        { x: 0, y: 0, w: 12, h: 600 },
        { x: 0, y: 595, w: 800, h: 5 },
      ],
    });
  });

  it("draws again where changed shapes were and are, with a margin, cut to the canvas", () => {
    const plan = planRepaint(view(), view(), {
      all: false,
      boxes: [
        { minX: 10, minY: 10, maxX: 20.4, maxY: 20 },
        { minX: -50, minY: 290, maxX: 10, maxY: 400 },
      ],
    });
    expect(plan).toEqual({
      kind: "partial",
      dx: 0,
      dy: 0,
      rects: [
        { x: 18, y: 18, w: 25, h: 24 },
        { x: 0, y: 578, w: 22, h: 22 },
      ],
    });
  });

  it("draws everything when the changes cover most of the screen", () => {
    const plan = planRepaint(view(), view(), {
      all: false,
      boxes: [{ minX: 0, minY: 0, maxX: 300, maxY: 250 }],
    });
    expect(plan.kind).toBe("full");
  });

  it("drops pieces another covers, and merges many into one", () => {
    const inner = { minX: 20, minY: 20, maxX: 30, maxY: 30 };
    const outer = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const plan = planRepaint(view(), view(), { all: false, boxes: [inner, outer, outer] });
    expect(plan.kind === "partial" && plan.rects).toHaveLength(1);
    const many = Array.from({ length: 40 }, (_, i) => ({
      minX: i * 5,
      minY: 0,
      maxX: i * 5 + 1,
      maxY: 1,
    }));
    const merged = planRepaint(view(), view(), { all: false, boxes: many });
    expect(merged.kind === "partial" && merged.rects).toEqual([{ x: 0, y: 0, w: 394, h: 4 }]);
  });

  it("maps device rects back to the world boxes they show", () => {
    const v = view({ tx: -100, ty: 40 });
    expect(worldOf(v, { x: 0, y: 0, w: 20, h: 10 })).toEqual({
      minX: 50,
      minY: -20,
      maxX: 60,
      maxY: -15,
    });
  });
});
