import { isValidIndex, readShape, type Shape, type ShapeId } from "@niro/doc";
import { describe, expect, it } from "vitest";
import { transact } from "./board-tx";
import { pasteShapes } from "./clipboard";
import { Scene } from "./scene";
import { shapeBounds } from "./shapes";
import { TEMPLATES } from "./templates";
import { memoryDoc } from "./test-doc";

const inside = (inner: Shape, outer: Shape) => {
  const a = shapeBounds(inner);
  const b = shapeBounds(outer);
  return a.minX >= b.minX && a.minY >= b.minY && a.maxX <= b.maxX && a.maxY <= b.maxY;
};

describe("templates", () => {
  it("have unique ids and names", () => {
    expect(new Set(TEMPLATES.map((t) => t.id)).size).toBe(TEMPLATES.length);
    expect(new Set(TEMPLATES.map((t) => t.name)).size).toBe(TEMPLATES.length);
  });

  describe.each(TEMPLATES.map((t) => [t.id, t] as const))("%s", (_, template) => {
    const shapes = template.build();
    const byId = new Map(shapes.map((s) => [s.id, s]));

    it("builds fresh shapes each time", () => {
      expect(shapes.length).toBeGreaterThan(0);
      expect(byId.size).toBe(shapes.length);
      const again = template.build();
      expect(again.some((s) => byId.has(s.id))).toBe(false);
    });

    it("stores as it is: every shape reads back the same", () => {
      for (const shape of shapes)
        expect(readShape(shape.id, shape as unknown as Record<string, unknown>)).toEqual(shape);
    });

    it("puts shapes only in frames of its own, inside them", () => {
      for (const shape of shapes) {
        if (shape.parentId === null) continue;
        const parent = byId.get(shape.parentId);
        expect(parent?.type).toBe("frame");
        expect(inside(shape, parent as Shape)).toBe(true);
      }
    });

    it("gives siblings distinct, valid places in the draw order", () => {
      const seen = new Set<string>();
      for (const shape of shapes) {
        expect(isValidIndex(shape.index)).toBe(true);
        const key = `${shape.parentId}/${shape.index}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    });

    it("joins arrows to its own shapes", () => {
      for (const shape of shapes) {
        for (const end of [shape.from, shape.to]) {
          if (end === null) continue;
          expect(shape.type).toBe("arrow");
          expect(byId.get(end)?.type).not.toBe("arrow");
        }
      }
    });

    it("pastes whole onto a board, ends and frames remapped", () => {
      const doc = memoryDoc();
      const scene = new Scene(doc);
      doc.subscribe((changes) => scene.apply(changes));
      let units: ShapeId[] = [];
      transact(doc, scene, (tx) => {
        units = pasteShapes(scene, tx, shapes, { x: 1000, y: -500 });
      });
      expect(scene.size).toBe(shapes.length);
      expect(units.length).toBe(shapes.filter((s) => s.parentId === null).length);
      for (const shape of scene.ordered()) {
        if (shape.from) expect(scene.has(shape.from)).toBe(true);
        if (shape.to) expect(scene.has(shape.to)).toBe(true);
      }
      const frames = shapes.filter((s) => s.type === "frame").length;
      const framed = shapes.filter((s) => s.parentId !== null).length;
      expect(scene.ordered().filter((s) => s.type === "frame").length).toBe(frames);
      expect(scene.ordered().filter((s) => s.parentId !== null).length).toBe(framed);
    });
  });
});
