import { isLinear, type Shape } from "@niro/doc";
import { linePoints } from "./elbow";
import type { Box, Point } from "./geometry";
import type { TextLayout } from "./text";

/**
 * Labels on lines and arrows. A label is the line's own text, laid out
 * like a text shape's, centered halfway along the line on a small patch of
 * board color so the line doesn't run through it. To lay it out, draw it
 * and edit it, the label stands in for a text shape (`labelShape`) with
 * the line's id, text and formatting: the text editor and layouts work on
 * that, while the text is stored in, and typed into, the line itself.
 */

/** Size of a label's text unless one is set, in board units. */
export const LABEL_SIZE = 18;
/** Narrowest a label is, so an empty one being typed in has room for the caret. */
export const LABEL_MIN_WIDTH = 24;
/** Widest a label gets before it wraps, in board units. */
export const LABEL_MAX_WIDTH = 240;
/** Board-colored space around a label's text, in board units. */
export const LABEL_MARGIN = 4;

/** Halfway along a line's path (an elbow or curve's too), measured along it. */
export function labelCenter(shape: Shape): Point {
  const points = linePoints(shape);
  let total = 0;
  for (let i = 1; i < points.length; i++) total += segment(points, i);
  let left = total / 2;
  for (let i = 1; i < points.length; i++) {
    const length = segment(points, i);
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    if (left <= length && length > 0) {
      const t = left / length;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    left -= length;
  }
  return points[0] ?? { x: shape.x, y: shape.y };
}

function segment(points: readonly Point[], i: number): number {
  const a = points[i - 1] as Point;
  const b = points[i] as Point;
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * The text shape a line's label is laid out and edited as: `width` wide
 * (the label's text wraps there) and `height` tall, centered on the line.
 * Centered text unless an alignment is set; the size set, or `LABEL_SIZE`.
 */
export function labelShape(line: Shape, width: number, height: number): Shape {
  const c = labelCenter(line);
  return {
    ...line,
    type: "text",
    x: c.x - width / 2,
    y: c.y - height / 2,
    w: width,
    h: height,
    rotation: 0,
    align: line.align ?? "center",
    fontSize: typeof line.fontSize === "number" ? line.fontSize : LABEL_SIZE,
  };
}

/** True for shapes whose text is a label: lines and arrows with text. */
export const hasLabel = (shape: Shape): boolean => isLinear(shape.type) && shape.text !== "";

/** The patch of board behind a label laid out as `layout`, centered on `center`. */
export function labelBox(center: Point, layout: TextLayout): Box {
  let widest = 0;
  for (const width of layout.widths) widest = Math.max(widest, width);
  const left = center.x + layout.x + (layout.width - widest) / 2;
  return {
    minX: left - LABEL_MARGIN,
    minY: center.y + layout.y - LABEL_MARGIN,
    maxX: left + widest + LABEL_MARGIN,
    maxY: center.y + layout.y + layout.height + LABEL_MARGIN,
  };
}
