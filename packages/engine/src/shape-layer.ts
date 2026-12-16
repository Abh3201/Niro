import type { Camera } from "./camera";
import type { Box, Viewport } from "./geometry";
import { Layer } from "./layers";

/**
 * Where the shapes canvas was drawn from: world units to device pixels is
 * `scale`, then a shift by `(tx, ty)` whole device pixels.
 */
export interface LayerView {
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
  /** The canvas's size in device pixels. */
  readonly width: number;
  readonly height: number;
}

/** A rectangle on the canvas, in whole device pixels. */
export interface DeviceRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** What changed on the board since the last frame, as `Scene.takeDamage` reports it. */
export interface Damage {
  /** Everything may look different: draw it all again. */
  readonly all: boolean;
  /** World boxes that may look different, old and new places both. */
  readonly boxes: readonly Box[];
}

/** How to bring the canvas from what it shows to what it should. */
export type RepaintPlan =
  | { readonly kind: "none" }
  | { readonly kind: "full" }
  | {
      readonly kind: "partial";
      /** Move what's there by this many device pixels first (0, 0: leave it). */
      readonly dx: number;
      readonly dy: number;
      /** Then clear and draw again only these. */
      readonly rects: readonly DeviceRect[];
    };

/**
 * Over this share of the canvas, drawing it all once is cheaper than
 * drawing pieces of it: each piece costs a query and a pass over its
 * shapes, and pieces overlap.
 */
const FULL_ABOVE = 0.5;
/** Beyond this many pieces, they're merged into the one box around them. */
const MAX_RECTS = 24;
/** Device pixels added around a changed box: anti-aliasing reaches a pixel past an edge. */
const MARGIN = 2;

/**
 * The shapes layer's view of `camera`: the world-to-device scale, and the
 * shift rounded to whole device pixels. Rounding means a pan always moves
 * the picture by whole pixels, so the last frame can be moved over and
 * reused exactly, without resampling. The picture is then up to half a
 * device pixel off from the exact camera, which nobody can see.
 */
export function layerView(
  camera: Camera,
  viewport: Viewport,
  pixelRatio: number,
  size: { width: number; height: number } = {
    width: Math.round(viewport.width * pixelRatio),
    height: Math.round(viewport.height * pixelRatio),
  },
): LayerView {
  const scale = pixelRatio * camera.zoom;
  return {
    scale,
    tx: Math.round(-camera.x * scale),
    ty: Math.round(-camera.y * scale),
    width: size.width,
    height: size.height,
  };
}

/** The world box a view shows. */
export function worldOf(view: LayerView, rect?: DeviceRect): Box {
  const x = rect?.x ?? 0;
  const y = rect?.y ?? 0;
  const w = rect?.w ?? view.width;
  const h = rect?.h ?? view.height;
  return {
    minX: (x - view.tx) / view.scale,
    minY: (y - view.ty) / view.scale,
    maxX: (x + w - view.tx) / view.scale,
    maxY: (y + h - view.ty) / view.scale,
  };
}

/** `box` on the canvas of `view`, grown to whole pixels plus a margin and cut to the canvas; null when off it. */
export function deviceRectOf(view: LayerView, box: Box): DeviceRect | null {
  const x0 = Math.max(0, Math.floor(box.minX * view.scale + view.tx) - MARGIN);
  const y0 = Math.max(0, Math.floor(box.minY * view.scale + view.ty) - MARGIN);
  const x1 = Math.min(view.width, Math.ceil(box.maxX * view.scale + view.tx) + MARGIN);
  const y1 = Math.min(view.height, Math.ceil(box.maxY * view.scale + view.ty) + MARGIN);
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Plans the least drawing that brings a canvas showing `prev` to showing
 * `next` after `damage`. A change of zoom or size, or damage everywhere,
 * means drawing it all; a pan moves the old picture and draws the strips
 * it uncovered; changed shapes are drawn again where they were and are.
 */
export function planRepaint(prev: LayerView | null, next: LayerView, damage: Damage): RepaintPlan {
  if (
    !prev ||
    damage.all ||
    prev.scale !== next.scale ||
    prev.width !== next.width ||
    prev.height !== next.height
  )
    return { kind: "full" };
  const dx = next.tx - prev.tx;
  const dy = next.ty - prev.ty;
  const { width, height } = next;
  if (Math.abs(dx) >= width || Math.abs(dy) >= height) return { kind: "full" };

  let rects: DeviceRect[] = [];
  // Strips the move uncovered: a column at the side it moved from, a row at the top or bottom.
  if (dx > 0) rects.push({ x: 0, y: 0, w: dx, h: height });
  else if (dx < 0) rects.push({ x: width + dx, y: 0, w: -dx, h: height });
  if (dy > 0) rects.push({ x: 0, y: 0, w: width, h: dy });
  else if (dy < 0) rects.push({ x: 0, y: height + dy, w: width, h: -dy });

  const changed: DeviceRect[] = [];
  for (const box of damage.boxes) {
    const rect = deviceRectOf(next, box);
    if (rect) changed.push(rect);
  }
  if (changed.length > MAX_RECTS) {
    const merged = enclose(changed);
    rects.push(merged);
  } else {
    rects.push(...changed);
  }
  rects = withoutCovered(rects);
  if (rects.length === 0 && dx === 0 && dy === 0) return { kind: "none" };
  if (area(rects) > FULL_ABOVE * width * height) return { kind: "full" };
  return { kind: "partial", dx, dy, rects };
}

function enclose(rects: readonly DeviceRect[]): DeviceRect {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** True when `outer` covers all of `inner`. */
function contains(outer: DeviceRect, inner: DeviceRect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.w >= inner.x + inner.w &&
    outer.y + outer.h >= inner.y + inner.h
  );
}

/** `rects` without those another one covers (of equal ones, the first is kept). */
function withoutCovered(rects: readonly DeviceRect[]): DeviceRect[] {
  return rects.filter(
    (r, i) => !rects.some((o, j) => j !== i && contains(o, r) && (j < i || !contains(r, o))),
  );
}

/** Total area, counting overlaps twice: an upper bound, which is what the threshold wants. */
function area(rects: readonly DeviceRect[]): number {
  let total = 0;
  for (const r of rects) total += r.w * r.h;
  return total;
}

/** Draws the shapes overlapping any of `boxes` (world coordinates) with `ctx` set to world coordinates; returns how many. */
export type DrawShapesIn = (ctx: CanvasRenderingContext2D, boxes: readonly Box[]) => number;

/**
 * The shapes canvas, drawn only as much as it needs to be. It remembers
 * what view it shows; each frame, `paint` reuses what it can (see
 * `planRepaint`) and draws the rest.
 *
 * It is two canvases, one shown at a time. A pan draws the shown one,
 * moved, into the hidden one, fills in the strips it uncovered, and shows
 * that instead: one copy of the picture. Drawing a canvas onto itself
 * costs about three times as much, as the browser copies it aside first
 * (measured in Chromium's software renderer: 3.6 against 10.7 ms for a
 * 2880 by 1800 canvas). The hidden one is only made full size at the
 * first pan.
 */
export class ShapesLayer {
  dirty = true;
  private front: Layer;
  private back: Layer;
  private shown: LayerView | null = null;

  constructor(container: HTMLElement, onRestored: () => void) {
    this.front = new Layer(container, "shapes");
    this.back = new Layer(container, "shapes-back");
    this.back.canvas.width = 0;
    this.back.canvas.height = 0;
    this.back.canvas.style.visibility = "hidden";
    // A canvas whose GPU memory was lost comes back empty.
    for (const layer of [this.front, this.back])
      layer.canvas.addEventListener("contextrestored", onRestored);
  }

  /** The canvas on screen. */
  get canvas(): HTMLCanvasElement {
    return this.front.canvas;
  }

  resize(width: number, height: number, pixelRatio: number): void {
    this.front.resize(width, height, pixelRatio);
    if (this.back.canvas.width > 0) this.back.resize(width, height, pixelRatio);
    this.dirty = true;
  }

  /** Forgets what the canvas shows: the next frame draws everything. */
  invalidate(): void {
    this.shown = null;
  }

  /** Brings the canvas on screen to `view`, given what changed; returns the plan used and the shapes drawn. */
  paint(
    view: LayerView,
    damage: Damage,
    draw: DrawShapesIn,
  ): { plan: RepaintPlan["kind"]; drawn: number } {
    const plan = planRepaint(this.shown, view, damage);
    this.shown = view;
    if (plan.kind === "none") return { plan: plan.kind, drawn: 0 };
    if (plan.kind === "full") {
      const { ctx } = this.front;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.setTransform(view.scale, 0, 0, view.scale, view.tx, view.ty);
      const drawn = draw(ctx, [worldOf(view)]);
      ctx.restore();
      return { plan: plan.kind, drawn };
    }
    let target = this.front;
    if (plan.dx !== 0 || plan.dy !== 0) {
      target = this.back;
      const { canvas, ctx } = target;
      if (canvas.width !== view.width || canvas.height !== view.height) {
        canvas.width = view.width;
        canvas.height = view.height;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      // "copy" leaves what the moved picture doesn't cover empty.
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(this.front.canvas, plan.dx, plan.dy);
      ctx.globalCompositeOperation = "source-over";
    }
    const { ctx } = target;
    let drawn = 0;
    if (plan.rects.length > 0) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      for (const r of plan.rects) ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
      for (const r of plan.rects) ctx.clearRect(r.x, r.y, r.w, r.h);
      ctx.setTransform(view.scale, 0, 0, view.scale, view.tx, view.ty);
      drawn = draw(
        ctx,
        plan.rects.map((r) => worldOf(view, r)),
      );
      ctx.restore();
    }
    if (target !== this.front) this.swap();
    return { plan: plan.kind, drawn };
  }

  private swap(): void {
    const shown = this.back;
    this.back = this.front;
    this.front = shown;
    shown.canvas.style.visibility = "";
    shown.canvas.dataset.layer = "shapes";
    this.back.canvas.style.visibility = "hidden";
    this.back.canvas.dataset.layer = "shapes-back";
  }

  destroy(): void {
    this.front.destroy();
    this.back.destroy();
  }
}
