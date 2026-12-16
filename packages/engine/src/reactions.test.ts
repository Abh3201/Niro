import type { Shape, ShapeId } from "@niro/doc";
import { describe, expect, it } from "vitest";
import { PILL_HEIGHT, pillAt, reactionPills } from "./reactions";
import { drawnExtent } from "./render";
import { Scene } from "./scene";
import { memoryDoc } from "./test-doc";

const shape = (patch: Partial<Shape>): Shape => ({
  id: "note" as ShapeId,
  type: "sticky",
  x: 0,
  y: 0,
  w: 200,
  h: 200,
  rotation: 0,
  parentId: null,
  index: "a0",
  color: "yellow",
  text: "",
  points: [],
  from: null,
  to: null,
  ...patch,
});

/** A scene that knows how far shapes are drawn, pills included, as the engine's does. */
const sceneOf = (shapes: Shape[]) =>
  new Scene(memoryDoc(shapes), { extent: (s) => drawnExtent(s) });

const note = shape({ reactions: { like: ["ann"], love: ["ann", "bo"] } });

describe("pillAt", () => {
  const scene = sceneOf([note]);
  const [like, love] = reactionPills(note);
  const middle = (box: { minX: number; minY: number; maxX: number; maxY: number }) => ({
    x: (box.minX + box.maxX) / 2,
    y: (box.minY + box.maxY) / 2,
  });

  it("finds the pill under the point, and which reaction it is", () => {
    expect(pillAt(scene, middle(like?.box as never), 1)).toEqual({ id: "note", reaction: "like" });
    expect(pillAt(scene, middle(love?.box as never), 1)).toEqual({ id: "note", reaction: "love" });
    expect(pillAt(scene, { x: 100, y: 100 }, 1)).toBeNull();
  });

  it("finds none when pills are too small to show", () => {
    expect(pillAt(scene, middle(like?.box as never), 4 / PILL_HEIGHT)).toBeNull();
  });

  it("finds none where a shape is drawn over the pill", () => {
    const cover = shape({ id: "cover" as ShapeId, type: "rectangle", y: 190, index: "a1" });
    const covered = sceneOf([note, cover]);
    expect(pillAt(covered, middle(like?.box as never), 1)).toBeNull();
    // Under it, the pill is still found.
    const under = shape({ id: "cover" as ShapeId, type: "rectangle", y: 190, index: "Zz" });
    expect(pillAt(sceneOf([note, under]), middle(like?.box as never), 1)).toEqual({
      id: "note",
      reaction: "like",
    });
  });

  it("finds none where the frame a shape is in cuts the pill off", () => {
    const frame = shape({ id: "frame" as ShapeId, type: "frame", w: 400, h: 205, index: "a0" });
    const inFrame = { ...note, parentId: "frame" as ShapeId, index: "a1" };
    expect(pillAt(sceneOf([frame, inFrame]), middle(like?.box as never), 1)).toBeNull();
  });
});
