import { GEOS, type Geo, type Shape, type ShapeId } from "@niro/doc";
import { describe, expect, it } from "vitest";
import { outlineDistance } from "./arrows";
import {
  flatten,
  geoOf,
  geoPath,
  geoPolygon,
  geoTextBox,
  insidePolygon,
  rayExit,
  svgPathData,
  textArea,
} from "./geo";
import { hitShape } from "./shapes";

const shape = (patch: Partial<Shape> = {}): Shape => ({
  id: "s" as ShapeId,
  type: "rectangle",
  x: 0,
  y: 0,
  w: 160,
  h: 120,
  rotation: 0,
  parentId: null,
  index: "a0",
  color: "blue",
  text: "",
  points: [],
  from: null,
  to: null,
  ...patch,
});

const SIZES = [
  [160, 120],
  [100, 100],
  [320, 80],
  [60, 200],
] as const;

describe("geoPath", () => {
  it.each(GEOS)("%s fills its box exactly", (geo) => {
    for (const [w, h] of SIZES) {
      const points = flatten(geoPath(geo, w, h).outline).flat();
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      // Curves are cut into pieces, so an extreme can fall between two of them.
      const slack = Math.max(w, h) * 0.01;
      expect(Math.min(...xs)).toBeCloseTo(-w / 2, 0);
      expect(Math.max(...xs)).toBeGreaterThan(w / 2 - slack);
      expect(Math.max(...xs)).toBeLessThanOrEqual(w / 2 + 1e-6);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(-h / 2 - 1e-6);
      expect(Math.min(...ys)).toBeLessThan(-h / 2 + slack);
      expect(Math.max(...ys)).toBeGreaterThan(h / 2 - slack);
      expect(Math.max(...ys)).toBeLessThanOrEqual(h / 2 + 1e-6);
    }
  });

  it.each(GEOS)("%s is one closed outline around its center", (geo) => {
    for (const [w, h] of SIZES) {
      const { outline } = geoPath(geo, w, h);
      expect(outline[0]?.[0]).toBe("M");
      expect(outline.at(-1)?.[0]).toBe("Z");
      expect(outline.filter((c) => c[0] === "M")).toHaveLength(1);
      expect(insidePolygon(geoPolygon(geo, w, h), { x: 0, y: 0 })).toBe(true);
    }
  });

  it.each(GEOS)("%s keeps its text inside its outline", (geo) => {
    for (const [w, h] of SIZES) {
      const box = textArea(geo, w, h);
      const polygon = geoPolygon(geo, w, h);
      const corners = [
        { x: box.x, y: box.y },
        { x: box.x + box.w, y: box.y },
        { x: box.x + box.w, y: box.y + box.h },
        { x: box.x, y: box.y + box.h },
      ];
      for (const corner of corners) expect(insidePolygon(polygon, corner), `${w}x${h}`).toBe(true);
      // Room enough to write in.
      const inner = geoTextBox(geo, w, h);
      expect(inner.w).toBeGreaterThan(w * 0.3);
      expect(inner.h).toBeGreaterThan(h * 0.25);
    }
  });

  it("writes SVG path data an icon can use", () => {
    expect(svgPathData(geoPath("diamond", 20, 10).outline)).toBe("M0 -5L10 0L0 5L-10 0Z");
    expect(svgPathData(geoPath("cylinder", 20, 20).details)).toMatch(/^M-10 -7C/);
  });
});

describe("geoOf", () => {
  it("is the stored outline, or the type's own", () => {
    expect(geoOf(shape())).toBe("rectangle");
    expect(geoOf(shape({ type: "ellipse" }))).toBe("ellipse");
    expect(geoOf(shape({ geo: "star" }))).toBe("star");
    expect(geoOf(shape({ type: "ellipse", geo: "rectangle" }))).toBe("rectangle");
    expect(geoOf(shape({ type: "sticky" }))).toBe("rectangle");
  });
});

describe("hitting outlines", () => {
  it("hits inside a diamond, not in the corners of its box", () => {
    const diamond = shape({ geo: "diamond", w: 100, h: 100 });
    expect(hitShape(diamond, { x: 50, y: 50 }, 0)).toBe(true);
    expect(hitShape(diamond, { x: 5, y: 5 }, 0)).toBe(false);
    // Just outside an edge, within the tolerance.
    expect(hitShape(diamond, { x: 24, y: 24 }, 2)).toBe(true);
    expect(hitShape(diamond, { x: 22, y: 22 }, 2)).toBe(false);
  });

  it("hits a turned triangle where it's drawn", () => {
    const triangle = shape({ geo: "triangle", w: 100, h: 100, rotation: Math.PI });
    // Upside down: the wide edge is at the top, the point at the bottom.
    expect(hitShape(triangle, { x: 10, y: 4 }, 0)).toBe(true);
    expect(hitShape(triangle, { x: 10, y: 96 }, 0)).toBe(false);
  });
});

describe("arrows on outlines", () => {
  const along = (geo: Geo, d: { x: number; y: number }, w = 200, h = 100) =>
    outlineDistance(shape({ geo, w, h }), d);

  it("touch a diamond on its edges, not its box", () => {
    expect(along("diamond", { x: 1, y: 0 })).toBeCloseTo(100);
    expect(along("diamond", { x: 0, y: 1 })).toBeCloseTo(50);
    // Toward the box's corner, the diamond's edge is halfway there.
    const d = Math.hypot(100, 50);
    expect(along("diamond", { x: 100 / d, y: 50 / d })).toBeCloseTo(d / 2);
  });

  it("touch a triangle's point from above", () => {
    expect(along("triangle", { x: 0, y: -1 })).toBeCloseTo(50);
  });

  it("finds the outermost crossing of a ray", () => {
    const square = [
      { x: -1, y: -1 },
      { x: 1, y: -1 },
      { x: 1, y: 1 },
      { x: -1, y: 1 },
    ];
    expect(rayExit(square, { x: 1, y: 0 })).toBeCloseTo(1);
    expect(rayExit(square, { x: Math.SQRT1_2, y: Math.SQRT1_2 })).toBeCloseTo(Math.SQRT2);
  });
});
