import type { Shape, ShapeId } from "@niro/doc";
import { describe, expect, it } from "vitest";
import {
  CONNECT_GAP,
  CONNECT_HANDLE_OFFSET,
  canQuickConnect,
  connectedPair,
  connectHandleAt,
  connectHandles,
} from "./quick-connect";
import { Scene } from "./scene";
import { memoryDoc } from "./test-doc";

const id = (s: string) => s as ShapeId;

const shape = (name: string, x: number, y: number, patch: Partial<Shape> = {}): Shape => ({
  id: id(name),
  type: "rectangle",
  x,
  y,
  w: 100,
  h: 60,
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

const sceneOf = (shapes: Shape[]) => new Scene(memoryDoc(shapes));
const camera = { x: 0, y: 0, zoom: 1 };

describe("quick connect", () => {
  it("is for unlocked notes, rectangles and ellipses", () => {
    expect(canQuickConnect(shape("a", 0, 0))).toBe(true);
    expect(canQuickConnect(shape("a", 0, 0, { type: "sticky" }))).toBe(true);
    expect(canQuickConnect(shape("a", 0, 0, { type: "ellipse" }))).toBe(true);
    expect(canQuickConnect(shape("a", 0, 0, { locked: true }))).toBe(false);
    for (const type of ["frame", "text", "image", "arrow", "line", "freehand", "group"] as const)
      expect(canQuickConnect(shape("a", 0, 0, { type }))).toBe(false);
  });

  it("puts a + out from the middle of each side, and finds it under the pointer", () => {
    const s = shape("a", 0, 0);
    const handles = connectHandles(s, camera);
    expect(handles).toEqual([
      { side: "top", at: { x: 50, y: -CONNECT_HANDLE_OFFSET } },
      { side: "right", at: { x: 100 + CONNECT_HANDLE_OFFSET, y: 30 } },
      { side: "bottom", at: { x: 50, y: 60 + CONNECT_HANDLE_OFFSET } },
      { side: "left", at: { x: -CONNECT_HANDLE_OFFSET, y: 30 } },
    ]);
    expect(connectHandleAt(s, camera, { x: 100 + CONNECT_HANDLE_OFFSET + 3, y: 32 })).toBe("right");
    expect(connectHandleAt(s, camera, { x: 50, y: 30 })).toBeNull();
    // Zoomed far out the shape is a speck: no +.
    expect(connectHandles(s, { x: 0, y: 0, zoom: 0.1 })).toEqual([]);
  });

  it("turns the +s with the shape", () => {
    const s = shape("a", 0, 0, { w: 100, h: 100, rotation: Math.PI / 2 });
    const right = connectHandles(s, camera).find((h) => h.side === "right");
    // Turned a quarter clockwise, its right side faces down.
    expect(right?.at.x).toBeCloseTo(50);
    expect(right?.at.y).toBeCloseTo(100 + CONNECT_HANDLE_OFFSET);
  });

  it("adds a copy with the same size and style, no text, joined by an arrow", () => {
    const source = shape("a", 0, 0, {
      type: "sticky",
      color: "green",
      text: "Hello",
      font: "hand",
      bold: true,
      reactions: { like: ["someone-1234"] },
      parentId: id("f"),
    });
    const { shape: copy, arrow } = connectedPair(sceneOf([source]), source, "right");
    expect(copy).toMatchObject({
      type: "sticky",
      color: "green",
      font: "hand",
      bold: true,
      text: "",
      w: 100,
      h: 60,
      x: 100 + CONNECT_GAP,
      y: 0,
      parentId: null,
    });
    expect(copy.reactions).toBeUndefined();
    expect(copy.id).not.toBe(source.id);
    expect(arrow).toMatchObject({ type: "arrow", from: source.id, to: copy.id });
  });

  it("goes below, then above, what's already beside the side", () => {
    const source = shape("a", 0, 0);
    const first = connectedPair(sceneOf([source]), source, "right").shape;
    const second = connectedPair(sceneOf([source, first]), source, "right").shape;
    expect(second.x).toBe(first.x);
    expect(second.y).toBe(60 + CONNECT_GAP / 2);
    const third = connectedPair(sceneOf([source, first, second]), source, "right").shape;
    expect(third.y).toBe(-(60 + CONNECT_GAP / 2));
  });

  it("isn't put off by frames and arrows, which it can sit in or over", () => {
    const source = shape("a", 0, 0);
    const frame = shape("f", -50, -50, { type: "frame", w: 600, h: 400 });
    const line = shape("l", 150, 30, { type: "line", w: 100, h: 0 });
    const { shape: copy } = connectedPair(sceneOf([frame, source, line]), source, "bottom");
    expect(copy).toMatchObject({ x: 0, y: 60 + CONNECT_GAP });
  });

  it("follows the arrow route asked for", () => {
    const source = shape("a", 0, 0);
    expect(connectedPair(sceneOf([source]), source, "left", "elbow").arrow.route).toBe("elbow");
    expect(connectedPair(sceneOf([source]), source, "left").arrow.route).toBeUndefined();
  });
});
