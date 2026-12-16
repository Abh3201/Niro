import { indexesBetween, type Shape, type ShapeId } from "@niro/doc";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { benchmarkBoard } from "./bench-board";
import { Scene } from "./scene";
import { memoryDoc } from "./test-doc";

/*
 * Adding, removing and reordering shapes changes the scene's tree and
 * draw order in place, rather than building them again (see
 * `Scene.apply`). Whatever the edits, the scene must end up exactly as
 * one built from scratch on the same board would be.
 */

const edit = fc.record({
  kind: fc.constantFrom(
    "add",
    "add",
    "add",
    "remove",
    "remove",
    "reorder",
    "rehome",
    "move",
    "batch",
  ),
  pick: fc.nat(),
  parent: fc.nat(),
  where: fc.double({ min: 0, max: 1, noNaN: true }),
  dx: fc.integer({ min: -500, max: 500 }),
});

function sameScene(a: Scene, b: Scene): void {
  const ids = (s: Scene) => s.ordered().map((shape) => shape.id);
  expect(ids(a)).toEqual(ids(b));
  for (const shape of b.ordered()) {
    const { id } = shape;
    expect(a.get(id)).toEqual(shape);
    expect(a.parentOf(id)).toBe(b.parentOf(id));
    expect(a.framesAround(id)).toEqual(b.framesAround(id));
    expect(a.childrenOf(id)).toEqual(b.childrenOf(id));
  }
  expect(a.childrenOf(null)).toEqual(b.childrenOf(null));
  const everywhere = { minX: -1e7, minY: -1e7, maxX: 1e7, maxY: 1e7 };
  expect(a.visible(everywhere).map((s) => s.id)).toEqual(b.visible(everywhere).map((s) => s.id));
}

describe("Scene, changed in place", () => {
  it("ends up as a scene built from scratch would", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000 }),
        fc.array(edit, { maxLength: 25 }),
        fc.boolean(),
        (seed, edits, readOrder) => {
          const doc = memoryDoc(benchmarkBoard(300, seed));
          const scene = new Scene(doc);
          doc.subscribe((changes) => scene.apply(changes));
          let added = 0;
          const all = () => [...doc.all()];
          const nth = (n: number) => {
            const list = all();
            return list[n % list.length] as Shape;
          };
          const keyAmong = (parent: ShapeId | null, where: number) => {
            const siblings = all()
              .filter((s) => s.parentId === parent)
              .map((s) => s.index)
              .sort();
            const at = Math.floor(where * (siblings.length + 1));
            return indexesBetween(siblings[at - 1] ?? null, siblings[at] ?? null, 1)[0] as string;
          };
          const newShape = (e: (typeof edits)[number]): Shape => {
            // Mostly a group, frame or note to go in; sometimes a shape
            // that can't hold others, which the scene treats as no parent.
            const containers = all().filter((s) =>
              e.parent % 5 === 1 ? true : ["group", "frame", "sticky"].includes(s.type),
            );
            const parent =
              e.parent % 3 === 0
                ? null
                : (containers[e.parent % Math.max(1, containers.length)]?.id ?? null);
            const types = ["sticky", "rectangle", "group", "frame", "arrow", "text"] as const;
            const type = types[e.pick % types.length] as Shape["type"];
            const target = nth(e.dx + 1000);
            return {
              id: `new-${added++}` as ShapeId,
              type,
              x: e.dx,
              y: e.dx / 2,
              w: 120,
              h: 80,
              rotation: 0,
              parentId: parent,
              index: keyAmong(parent, e.where),
              color: "blue",
              text: type === "text" ? "hello" : "",
              points: [],
              from: type === "arrow" ? target.id : null,
              to: null,
            };
          };

          for (const e of edits) {
            if (all().length === 0) break;
            const target = nth(e.pick);
            doc.transact((tx) => {
              if (e.kind === "add") tx.add(newShape(e));
              else if (e.kind === "remove") tx.remove(target.id);
              else if (e.kind === "reorder")
                tx.update(target.id, { index: keyAmong(target.parentId, e.where) });
              else if (e.kind === "move") tx.update(target.id, { x: target.x + e.dx });
              else if (e.kind === "rehome") {
                const frames = all().filter((s) => s.type === "frame" && s.id !== target.id);
                tx.update(target.id, {
                  parentId: frames[e.parent % Math.max(1, frames.length)]?.id ?? null,
                });
              } else {
                // A group with things in it, pasted in one go.
                const group = newShape({ ...e, pick: 2 });
                tx.add(group);
                for (let i = 0; i < 3; i++)
                  tx.add({ ...newShape({ ...e, pick: i }), parentId: group.id });
                tx.remove(target.id);
              }
            });
            // Sometimes the draw order is read between edits, so it's kept
            // up to date in place rather than rebuilt on the next read.
            if (readOrder) scene.ordered();
            if (readOrder) scene.visible({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
          }
          sameScene(scene, new Scene(doc));
        },
      ),
      { numRuns: 150 },
    );
  });
});
