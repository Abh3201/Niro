import { DEFAULT_COLOR, type LineRoute, newShapeId, type Shape } from "@niro/doc";
import { type Camera, worldToScreen } from "./camera";
import { type Box, type Point, rotateAround } from "./geometry";
import type { Scene } from "./scene";
import { shapeBounds, shapeCenter } from "./shapes";
import { NEW_TEXT_FONT } from "./text";

/**
 * Quick connect, as in Miro and Whimsical: a "+" beside each side of the
 * one selected note or shape adds a copy of it there (same type, size and
 * style, no text) joined to it by an arrow. Ctrl/⌘ + an arrow key does the
 * same. Pressing again on the same side stacks the next one beside the
 * first instead of on top of it, so a list or a tree grows quickly.
 */

export type Side = "top" | "right" | "bottom" | "left";
export const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];

/** From the middle of a side to its "+", in CSS pixels: clear of the rotate handle above the top. */
export const CONNECT_HANDLE_OFFSET = 46;
/** Radius of a "+", in CSS pixels. */
export const CONNECT_HANDLE_RADIUS = 9;
/** Shapes smaller than this on screen, across or down, get no "+": they'd crowd it. */
const MIN_SCREEN_SIZE = 24;
/** Space between a shape and the one added beside it, in board units. */
export const CONNECT_GAP = 80;
/** How many places along the side are tried before a new shape goes on top of another. */
const MAX_TRIES = 9;

/** Shapes that can grow a connected copy: notes and outlined shapes. */
export function canQuickConnect(shape: Shape): boolean {
  return (
    (shape.type === "sticky" || shape.type === "rectangle" || shape.type === "ellipse") &&
    shape.locked !== true
  );
}

/** The unit vector out of `side`, in the board, for a shape turned by `rotation`. */
function outward(side: Side, rotation: number): Point {
  const local = {
    top: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
  }[side];
  return rotateAround(local, { x: 0, y: 0 }, rotation);
}

/** Where each side's "+" goes on screen; none for a shape too small on screen to have them. */
export function connectHandles(shape: Shape, camera: Camera): Array<{ side: Side; at: Point }> {
  if (Math.min(shape.w, shape.h) * camera.zoom < MIN_SCREEN_SIZE) return [];
  const c = shapeCenter(shape);
  return SIDES.map((side) => {
    const n = outward(side, shape.rotation);
    const half = side === "left" || side === "right" ? shape.w / 2 : shape.h / 2;
    const edge = worldToScreen(camera, { x: c.x + n.x * half, y: c.y + n.y * half });
    return {
      side,
      at: { x: edge.x + n.x * CONNECT_HANDLE_OFFSET, y: edge.y + n.y * CONNECT_HANDLE_OFFSET },
    };
  });
}

/** The side whose "+" is under `screenPoint`, if any. */
export function connectHandleAt(shape: Shape, camera: Camera, screenPoint: Point): Side | null {
  const reach = CONNECT_HANDLE_RADIUS + 3;
  for (const { side, at } of connectHandles(shape, camera))
    if (Math.hypot(at.x - screenPoint.x, at.y - screenPoint.y) <= reach) return side;
  return null;
}

const overlaps = (a: Box, b: Box) =>
  a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

/** Shapes a new one shouldn't cover: what's drawn as a box, other than frames (it can go in one). */
const blocks = (shape: Shape) =>
  shape.type !== "frame" &&
  shape.type !== "group" &&
  shape.type !== "line" &&
  shape.type !== "arrow";

/**
 * The copy of `source` to add beside its `side`, and the arrow joining
 * them, as drawn in the board. The copy goes `CONNECT_GAP` out from the
 * side, or, when something's there, further along the side (the next
 * place down or right first, then the other way), so new shapes line up
 * beside each other. Neither has a parent or index yet.
 */
export function connectedPair(
  scene: Scene,
  source: Shape,
  side: Side,
  route: LineRoute = "straight",
): { shape: Shape; arrow: Shape } {
  const {
    id: _id,
    text: _text,
    textRuns: _runs,
    reactions: _reactions,
    locked: _locked,
    asset: _asset,
    ...style
  } = source;
  const n = outward(side, source.rotation);
  const across = side === "left" || side === "right";
  // Along the side: down for left and right, right for top and bottom (turned with the shape).
  const t = outward(across ? "bottom" : "right", source.rotation);
  const out = (across ? source.w : source.h) + CONNECT_GAP;
  const step = (across ? source.h : source.w) + CONNECT_GAP / 2;
  const c = shapeCenter(source);
  const at = (k: number): Shape => {
    const cx = c.x + n.x * out + t.x * step * k;
    const cy = c.y + n.y * out + t.y * step * k;
    return {
      ...style,
      id: newShapeId(),
      x: cx - source.w / 2,
      y: cy - source.h / 2,
      text: "",
      parentId: null,
      index: "a0",
      points: [],
      from: null,
      to: null,
    };
  };
  let shape = at(0);
  for (let i = 0; i < MAX_TRIES; i++) {
    // 0, 1, -1, 2, -2...
    const k = i === 0 ? 0 : i % 2 === 1 ? (i + 1) / 2 : -i / 2;
    const candidate = at(k);
    const box = shapeBounds(candidate);
    const taken = scene
      .visible(box)
      .some(
        (other) => other.id !== source.id && blocks(other) && overlaps(shapeBounds(other), box),
      );
    if (!taken) {
      shape = candidate;
      break;
    }
  }
  const end = shapeCenter(shape);
  const arrow: Shape = {
    id: newShapeId(),
    type: "arrow",
    x: c.x,
    y: c.y,
    w: end.x - c.x,
    h: end.y - c.y,
    rotation: 0,
    parentId: null,
    index: "a0",
    color: DEFAULT_COLOR.arrow,
    // Its label, if one is typed later, looks like any new text.
    font: NEW_TEXT_FONT,
    text: "",
    points: [],
    from: source.id,
    to: shape.id,
    ...(route !== "straight" && { route }),
  };
  return { shape, arrow };
}
