import { defaultGeo, type Geo, hasGeo, type Shape } from "@niro/doc";
import type { Point } from "./geometry";

/**
 * Outlines of rectangles and ellipses (`Shape.geo`): diamonds, triangles,
 * cylinders and the rest. Each is a path in the shape's own frame (origin at
 * its center, axes along its unrotated sides) that fills its box exactly.
 * One description serves drawing (canvas and SVG), hit testing, where
 * arrows touch the shape, and the toolbar's icons, so they can't disagree.
 */

/** A path command: move, line, cubic Bézier curve, or close. */
export type PathCommand =
  | readonly ["M", number, number]
  | readonly ["L", number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"];

export interface GeoPath {
  /** The outline: filled, edged, hit and attached to. */
  readonly outline: readonly PathCommand[];
  /** Lines drawn inside it but not part of its edge, such as a cylinder's rim. */
  readonly details: readonly PathCommand[];
}

/** The part of the canvas API a path is traced with: a canvas, `Path2D` or `SvgContext`. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  closePath(): void;
}

/** A box shape's outline: its stored one, or its type's. Rectangle for every other shape. */
export function geoOf(shape: Shape): Geo {
  if (!hasGeo(shape.type)) return "rectangle";
  return shape.geo ?? defaultGeo(shape.type);
}

/** What each outline is called, for menus and screen readers. */
export const GEO_NAMES: Readonly<Record<Geo, string>> = {
  rectangle: "Rectangle",
  rounded: "Rounded rectangle",
  ellipse: "Ellipse",
  diamond: "Diamond",
  triangle: "Triangle",
  parallelogram: "Parallelogram",
  trapezoid: "Trapezoid",
  hexagon: "Hexagon",
  octagon: "Octagon",
  star: "Star",
  cylinder: "Cylinder",
  document: "Document",
  speech: "Speech bubble",
  cloud: "Cloud",
  "block-arrow": "Block arrow",
  cross: "Cross",
};

/** Size a click with the shape tool drops, per outline, in world units. */
export const GEO_DEFAULT_SIZE: Readonly<Record<Geo, { readonly w: number; readonly h: number }>> = {
  rectangle: { w: 160, h: 120 },
  rounded: { w: 160, h: 120 },
  ellipse: { w: 140, h: 140 },
  diamond: { w: 160, h: 120 },
  triangle: { w: 140, h: 120 },
  parallelogram: { w: 180, h: 100 },
  trapezoid: { w: 160, h: 120 },
  hexagon: { w: 160, h: 120 },
  octagon: { w: 140, h: 140 },
  star: { w: 150, h: 150 },
  cylinder: { w: 120, h: 150 },
  document: { w: 160, h: 120 },
  speech: { w: 180, h: 130 },
  cloud: { w: 180, h: 120 },
  "block-arrow": { w: 180, h: 100 },
  cross: { w: 140, h: 140 },
};

/** Builds a path, with elliptical arcs turned into cubic Béziers. */
class Builder {
  readonly commands: PathCommand[] = [];
  private x = 0;
  private y = 0;

  move(x: number, y: number): this {
    this.commands.push(["M", x, y]);
    this.x = x;
    this.y = y;
    return this;
  }

  line(x: number, y: number): this {
    this.commands.push(["L", x, y]);
    this.x = x;
    this.y = y;
    return this;
  }

  curve(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): this {
    this.commands.push(["C", c1x, c1y, c2x, c2y, x, y]);
    this.x = x;
    this.y = y;
    return this;
  }

  /**
   * An arc of the ellipse centered on `(cx, cy)` from angle `from` to `to`
   * (radians, either way round), starting with a line from the pen to the
   * arc's start when they differ. Pieces of at most 90°, each one cubic
   * Bézier, which is within 0.03% of a true ellipse.
   */
  arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number): this {
    const start = { x: cx + rx * Math.cos(from), y: cy + ry * Math.sin(from) };
    if (this.commands.length === 0) this.move(start.x, start.y);
    else if (Math.abs(start.x - this.x) > 1e-9 || Math.abs(start.y - this.y) > 1e-9)
      this.line(start.x, start.y);
    const pieces = Math.max(1, Math.ceil(Math.abs(to - from) / (Math.PI / 2) - 1e-9));
    const step = (to - from) / pieces;
    const k = (4 / 3) * Math.tan(step / 4);
    for (let i = 0; i < pieces; i++) {
      const a = from + i * step;
      const b = a + step;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      const cosB = Math.cos(b);
      const sinB = Math.sin(b);
      this.curve(
        cx + rx * (cosA - k * sinA),
        cy + ry * (sinA + k * cosA),
        cx + rx * (cosB + k * sinB),
        cy + ry * (sinB - k * cosB),
        cx + rx * cosB,
        cy + ry * sinB,
      );
    }
    return this;
  }

  /** A polygon through `points`, closed. */
  polygon(points: ReadonlyArray<readonly [number, number]>): this {
    points.forEach(([x, y], i) => {
      if (i === 0) this.move(x, y);
      else this.line(x, y);
    });
    return this.close();
  }

  close(): this {
    this.commands.push(["Z"]);
    return this;
  }
}

const QUARTER = Math.PI / 2;

/** A rectangle `w` by `h` centered on the origin, its corners rounded by `r`. */
function roundedBox(
  b: Builder,
  left: number,
  top: number,
  right: number,
  bottom: number,
  r: number,
): Builder {
  return b
    .move(left + r, top)
    .line(right - r, top)
    .arc(right - r, top + r, r, r, -QUARTER, 0)
    .line(right, bottom - r)
    .arc(right - r, bottom - r, r, r, 0, QUARTER)
    .line(left + r, bottom)
    .arc(left + r, bottom - r, r, r, QUARTER, Math.PI)
    .line(left, top + r)
    .arc(left + r, top + r, r, r, Math.PI, Math.PI * 1.5)
    .close();
}

/** Every command's points mapped through `f`: a Bézier's control points too, which keeps it the same curve under an affine map. */
function mapPath(commands: readonly PathCommand[], f: (x: number, y: number) => Point) {
  return commands.map((c): PathCommand => {
    if (c[0] === "Z") return c;
    if (c[0] === "C") {
      const p1 = f(c[1], c[2]);
      const p2 = f(c[3], c[4]);
      const p = f(c[5], c[6]);
      return ["C", p1.x, p1.y, p2.x, p2.y, p.x, p.y];
    }
    const p = f(c[1], c[2]);
    return [c[0], p.x, p.y];
  });
}

/** `commands` stretched so its outline fills the box `w` by `h` centered on the origin exactly. */
function fitToBox(commands: readonly PathCommand[], w: number, h: number): PathCommand[] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const polygon of flatten(commands))
    for (const p of polygon) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  const sx = w / Math.max(1e-9, maxX - minX);
  const sy = h / Math.max(1e-9, maxY - minY);
  return mapPath(commands, (x, y) => ({ x: (x - minX) * sx - w / 2, y: (y - minY) * sy - h / 2 }));
}

/**
 * The path of outline `geo` in a box `w` by `h` centered on the origin.
 * Corners, skews and caps are proportions of the box, held back on long
 * thin boxes so a stretched shape keeps its character. Paths drawn recently
 * are remembered: a board redraws the same shapes frame after frame.
 */
export function geoPath(geo: Geo, w: number, h: number): GeoPath {
  const key = `${geo}|${w}|${h}`;
  const cached = pathCache.get(key);
  if (cached) return cached;
  const path = buildPath(geo, w, h);
  // Shapes being resized ask for a new size every frame: start over now and then.
  if (pathCache.size >= 2048) pathCache.clear();
  pathCache.set(key, path);
  return path;
}
const pathCache = new Map<string, GeoPath>();

function buildPath(geo: Geo, w: number, h: number): GeoPath {
  const a = w / 2;
  const b = h / 2;
  const small = Math.min(w, h);
  const path = new Builder();
  let details: PathCommand[] = [];
  switch (geo) {
    case "rectangle":
      path.polygon([
        [-a, -b],
        [a, -b],
        [a, b],
        [-a, b],
      ]);
      break;
    case "rounded":
      roundedBox(path, -a, -b, a, b, small * 0.18);
      break;
    case "ellipse":
      path.arc(0, 0, a, b, 0, Math.PI * 2).close();
      break;
    case "diamond":
      path.polygon([
        [0, -b],
        [a, 0],
        [0, b],
        [-a, 0],
      ]);
      break;
    case "triangle":
      path.polygon([
        [0, -b],
        [a, b],
        [-a, b],
      ]);
      break;
    case "parallelogram": {
      const s = Math.min(w * 0.15, h * 0.6);
      path.polygon([
        [-a + s, -b],
        [a, -b],
        [a - s, b],
        [-a, b],
      ]);
      break;
    }
    case "trapezoid": {
      const s = Math.min(w * 0.2, h * 0.6);
      path.polygon([
        [-a + s, -b],
        [a - s, -b],
        [a, b],
        [-a, b],
      ]);
      break;
    }
    case "hexagon": {
      const s = Math.min(w * 0.22, h * 0.5);
      path.polygon([
        [-a + s, -b],
        [a - s, -b],
        [a, 0],
        [a - s, b],
        [-a + s, b],
        [-a, 0],
      ]);
      break;
    }
    case "octagon": {
      const c = small * 0.29;
      path.polygon([
        [-a + c, -b],
        [a - c, -b],
        [a, -b + c],
        [a, b - c],
        [a - c, b],
        [-a + c, b],
        [-a, b - c],
        [-a, -b + c],
      ]);
      break;
    }
    case "star": {
      const points: Array<[number, number]> = [];
      for (let i = 0; i < 10; i++) {
        const angle = -QUARTER + (i * Math.PI) / 5;
        const r = i % 2 === 0 ? 1 : 0.382;
        points.push([r * Math.cos(angle), r * Math.sin(angle)]);
      }
      return { outline: fitToBox(new Builder().polygon(points).commands, w, h), details };
    }
    case "cylinder": {
      const ry = Math.min(h * 0.15, w * 0.25);
      path
        .move(-a, -b + ry)
        .line(-a, b - ry)
        .arc(0, b - ry, a, ry, Math.PI, 0)
        .line(a, -b + ry)
        .arc(0, -b + ry, a, ry, 0, -Math.PI)
        .close();
      details = new Builder().arc(0, -b + ry, a, ry, Math.PI, 0).commands;
      break;
    }
    case "document": {
      // The bottom edge waves once: a cubic whose bulges are 0.2887 of its control offset.
      const wave = Math.min(h * 0.1, w * 0.1);
      const k = wave / 0.2887;
      path
        .move(-a, -b)
        .line(a, -b)
        .line(a, b - wave)
        .curve(a / 3, b - wave + k, -a / 3, b - wave - k, -a, b - wave)
        .close();
      break;
    }
    case "speech": {
      const tail = h * 0.2;
      const bottom = b - tail;
      const r = Math.min(w, h - tail) * 0.15;
      path
        .move(-a + r, -b)
        .line(a - r, -b)
        .arc(a - r, -b + r, r, r, -QUARTER, 0)
        .line(a, bottom - r)
        .arc(a - r, bottom - r, r, r, 0, QUARTER)
        .line(-a + w * 0.38, bottom)
        .line(-a + w * 0.16, b)
        .line(-a + w * 0.22, bottom)
        .line(-a + r, bottom)
        .arc(-a + r, bottom - r, r, r, QUARTER, Math.PI)
        .line(-a, -b + r)
        .arc(-a + r, -b + r, r, r, Math.PI, Math.PI * 1.5)
        .close();
      break;
    }
    case "cloud": {
      // Bumps on an ellipse: each a half circle over the chord between two points on it.
      const bumps = 9;
      const cloud = new Builder();
      const at = (i: number) => {
        const j = i % bumps;
        const angle = -QUARTER + (j * Math.PI * 2) / bumps + (j % 2 === 0 ? 0 : 0.08);
        return { x: Math.cos(angle) * (j % 3 === 0 ? 1 : 0.94), y: Math.sin(angle) * 0.85 };
      };
      const first = at(0);
      cloud.move(first.x, first.y);
      for (let i = 0; i < bumps; i++) {
        const p = at(i);
        const q = at(i + 1);
        const mx = (p.x + q.x) / 2;
        const my = (p.y + q.y) / 2;
        const half = Math.hypot(q.x - p.x, q.y - p.y) / 2;
        const angle = Math.atan2(q.y - p.y, q.x - p.x);
        // The half circle on the outside: from p round to q, bulging away from the center.
        cloud.arc(mx, my, half, half, angle + Math.PI, angle + Math.PI * 2);
      }
      cloud.close();
      return { outline: fitToBox(cloud.commands, w, h), details };
    }
    case "block-arrow": {
      const head = Math.min(w * 0.4, h * 0.9);
      const shaft = h * 0.25;
      path.polygon([
        [-a, -shaft],
        [a - head, -shaft],
        [a - head, -b],
        [a, 0],
        [a - head, b],
        [a - head, shaft],
        [-a, shaft],
      ]);
      break;
    }
    case "cross": {
      const t = w / 6;
      const u = h / 6;
      path.polygon([
        [-t, -b],
        [t, -b],
        [t, -u],
        [a, -u],
        [a, u],
        [t, u],
        [t, b],
        [-t, b],
        [-t, u],
        [-a, u],
        [-a, -u],
        [-t, -u],
      ]);
      break;
    }
  }
  return { outline: path.commands, details };
}

/**
 * Where a shape's text goes, in its own frame: a box inside its outline,
 * before the text's padding. The whole box for most outlines; for a
 * diamond, the biggest box of the same proportions inside it, and so on.
 */
export function geoTextBox(
  geo: Geo,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } {
  const box = (fw: number, fh: number, dx = 0, dy = 0) => ({
    x: dx * w - (fw * w) / 2,
    y: dy * h - (fh * h) / 2,
    w: fw * w,
    h: fh * h,
  });
  switch (geo) {
    case "ellipse":
      return box(Math.SQRT1_2, Math.SQRT1_2);
    case "diamond":
      return box(0.5, 0.5);
    case "triangle":
      return box(0.5, 0.5, 0, 0.25);
    case "parallelogram":
      return box(1 - (2 * Math.min(w * 0.15, h * 0.6)) / w, 1);
    case "trapezoid":
      return box(1 - (2 * Math.min(w * 0.2, h * 0.6)) / w, 1);
    case "hexagon":
      return box(1 - (2 * Math.min(w * 0.22, h * 0.5)) / w, 1);
    case "octagon":
      return box(0.8, 0.8);
    case "star":
      return box(0.44, 0.44, 0, 0.1);
    case "cylinder": {
      const ry = Math.min(h * 0.15, w * 0.25);
      return { x: -w / 2, y: -h / 2 + 2 * ry, w, h: h - 3 * ry };
    }
    case "document":
      return box(1, 0.85, 0, -0.075);
    case "speech":
      return box(1, 0.8, 0, -0.1);
    case "cloud":
      return box(0.62, 0.6, 0, 0.03);
    case "block-arrow": {
      const head = Math.min(w * 0.4, h * 0.9);
      return { x: -w / 2, y: -h / 4, w: w - head * 0.6, h: h / 2 };
    }
    case "cross":
      return box(1, 1 / 3);
    default:
      return box(1, 1);
  }
}

/**
 * Where a box shape's text is set, in its own frame: `geoTextBox` less a
 * margin of 8% of the shape's smaller side (less for a small text box), so
 * letters keep clear of the edge.
 */
export function textArea(
  geo: Geo,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } {
  const inner = geoTextBox(geo, w, h);
  const padding = Math.min(Math.min(w, h) * 0.08, inner.w / 4, inner.h / 4);
  return {
    x: inner.x + padding,
    y: inner.y + padding,
    w: Math.max(1, inner.w - 2 * padding),
    h: Math.max(1, inner.h - 2 * padding),
  };
}

/** Traces `commands` into `sink`, shifted by `(dx, dy)`. */
export function tracePath(sink: PathSink, commands: readonly PathCommand[], dx = 0, dy = 0): void {
  for (const c of commands) {
    switch (c[0]) {
      case "M":
        sink.moveTo(c[1] + dx, c[2] + dy);
        break;
      case "L":
        sink.lineTo(c[1] + dx, c[2] + dy);
        break;
      case "C":
        sink.bezierCurveTo(c[1] + dx, c[2] + dy, c[3] + dx, c[4] + dy, c[5] + dx, c[6] + dy);
        break;
      case "Z":
        sink.closePath();
        break;
    }
  }
}

/** SVG path data for `commands`, for icons. */
export function svgPathData(commands: readonly PathCommand[], digits = 2): string {
  const n = (v: number) => String(Number(v.toFixed(digits)));
  return commands
    .map((c) =>
      c[0] === "Z"
        ? "Z"
        : `${c[0]}${c
            .slice(1)
            .map((v) => n(v as number))
            .join(" ")}`,
    )
    .join("");
}

/** Line segments per Bézier when a path is flattened: enough that hits and arrow ends are within a fraction of a unit. */
const CURVE_STEPS = 10;

/** `commands` as polygons, one per subpath, with curves cut into straight pieces. */
export function flatten(commands: readonly PathCommand[]): Point[][] {
  const polygons: Point[][] = [];
  let current: Point[] = [];
  let pen: Point = { x: 0, y: 0 };
  for (const c of commands) {
    switch (c[0]) {
      case "M":
        if (current.length > 1) polygons.push(current);
        pen = { x: c[1], y: c[2] };
        current = [pen];
        break;
      case "L":
        pen = { x: c[1], y: c[2] };
        current.push(pen);
        break;
      case "C": {
        const [, c1x, c1y, c2x, c2y, x, y] = c;
        const p0 = pen;
        for (let i = 1; i <= CURVE_STEPS; i++) {
          const t = i / CURVE_STEPS;
          const u = 1 - t;
          current.push({
            x: u * u * u * p0.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x,
            y: u * u * u * p0.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y,
          });
        }
        pen = { x, y };
        break;
      }
      case "Z":
        if (current.length > 1) polygons.push(current);
        current = [];
        break;
    }
  }
  if (current.length > 1) polygons.push(current);
  return polygons;
}

/**
 * The outline of `geo` in a box `w` by `h`, as one polygon in the shape's
 * own frame. The last few sizes asked for are remembered: hovering asks for
 * the same shape's on every pointer move.
 */
export function geoPolygon(geo: Geo, w: number, h: number): readonly Point[] {
  const key = `${geo}|${w}|${h}`;
  const cached = polygonCache.get(key);
  if (cached) return cached;
  const polygon = flatten(geoPath(geo, w, h).outline)[0] ?? [];
  if (polygonCache.size >= 256) polygonCache.clear();
  polygonCache.set(key, polygon);
  return polygon;
}
const polygonCache = new Map<string, readonly Point[]>();

/** True when `p` is inside `polygon` (even-odd rule). */
export function insidePolygon(polygon: readonly Point[], p: Point): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i] as Point;
    const b = polygon[j] as Point;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

/** Distance from `p` to the nearest edge of `polygon`. */
export function distanceToPolygon(polygon: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j] as Point;
    const b = polygon[i] as Point;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const t =
      lengthSq === 0
        ? 0
        : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}

/**
 * How far from the origin (the shape's center), along the unit vector `d`,
 * the ray leaves `polygon`: the farthest edge it crosses, so a ray that
 * passes in and out of a cloud's bumps ends outside them all. Null when it
 * crosses none.
 */
export function rayExit(polygon: readonly Point[], d: Point): number | null {
  let far: number | null = null;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j] as Point;
    const b = polygon[i] as Point;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denom = d.x * ey - d.y * ex;
    if (Math.abs(denom) < 1e-12) continue;
    // Solve t * d = a + s * e for the ray's t and the edge's s.
    const t = (a.x * ey - a.y * ex) / denom;
    const s = (a.x * d.y - a.y * d.x) / denom;
    if (t >= 0 && s >= -1e-9 && s <= 1 + 1e-9 && (far === null || t > far)) far = t;
  }
  return far;
}
