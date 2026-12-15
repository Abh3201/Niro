/**
 * The engine on a seeded board, with scenarios Playwright runs and times
 * (see `bench.spec.ts`). Query: `?shapes=10000&seed=1`.
 */
import { indexesBetween, type Shape, type ShapeId } from "@niro/doc";
import { createYDocStore } from "@niro/doc/yjs";
import { benchmarkBoard, type Camera, createEngine, type FrameStats } from "@niro/engine";
import * as Y from "yjs";

export interface ScenarioResult {
  readonly name: string;
  readonly frames: number;
  /** Per-frame cost, in ms: the engine's JavaScript plus waiting for the canvas to finish. */
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  /** The engine's JavaScript alone, median. */
  readonly scriptP50: number;
  /** Shapes drawn per frame, on average. */
  readonly drawn: number;
}

declare global {
  interface Window {
    niroBench: {
      ready: boolean;
      shapes: number;
      /** How long opening the board took, step by step, in ms; and the update's size in KB. */
      load: Record<string, number>;
      run(): Promise<ScenarioResult[]>;
      /** Shows the middle of the board at `zoom`, for looking at. */
      view(zoom: number): void;
      /**
       * Pans and edits the board at random for `steps` frames at `zoom`,
       * then counts the pixels where the canvas, drawn piece by piece,
       * differs from drawing it all again.
       */
      verify(zoom: number, steps: number, seed: number): Promise<{ differ: number; total: number }>;
    };
  }
}

const params = new URLSearchParams(location.search);
const count = Number(params.get("shapes") ?? 10_000);
const seed = Number(params.get("seed") ?? 1);
const container = document.getElementById("board") as HTMLElement;

const shapes = benchmarkBoard(count, seed);
// The board as it arrives from the server or the browser's storage: one Yjs update.
const update = (() => {
  const source = new Y.Doc();
  createYDocStore(source).transact((tx) => {
    for (const shape of shapes) tx.add(shape);
  });
  return Y.encodeStateAsUpdate(source);
})();

/** How long opening the board takes, in ms, step by step. */
const load: Record<string, number> = {};
let mark = performance.now();
const step = (name: string) => {
  const now = performance.now();
  load[name] = Math.round((now - mark) * 10) / 10;
  mark = now;
};
const ydoc = new Y.Doc();
Y.applyUpdate(ydoc, update);
step("decode the update");
const doc = createYDocStore(ydoc);
step("read the shapes");

let last: FrameStats | null = null;
const engine = createEngine(container, {
  doc,
  onFrame: (stats) => {
    last = stats;
  },
});
step("build the scene");

// Top-level shapes are where they are on the board; everything else is in a frame.
let minX = Number.POSITIVE_INFINITY;
let minY = Number.POSITIVE_INFINITY;
let maxX = Number.NEGATIVE_INFINITY;
let maxY = Number.NEGATIVE_INFINITY;
for (const s of shapes) {
  if (s.parentId !== null) continue;
  minX = Math.min(minX, s.x, s.x + s.w);
  minY = Math.min(minY, s.y, s.y + s.h);
  maxX = Math.max(maxX, s.x, s.x + s.w);
  maxY = Math.max(maxY, s.y, s.y + s.h);
}
const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };

// The middle of the frame nearest the board's center: full of notes.
const frames = shapes.filter((s) => s.type === "frame");
const middle = (s: (typeof shapes)[number]) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 });
const distance = (s: (typeof shapes)[number]) =>
  Math.hypot(middle(s).x - center.x, middle(s).y - center.y);
const start = middle(frames.reduce((a, b) => (distance(b) < distance(a) ? b : a)));

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const overlay = container.querySelector<HTMLCanvasElement>('canvas[data-layer="overlay"]');

/** Waits for the canvas to finish drawing: reading a pixel back makes the browser rasterize now. */
function finishCanvas(): number {
  const started = performance.now();
  // The shapes layer is two canvases, taking turns (see shape-layer.ts).
  for (const canvas of container.querySelectorAll<HTMLCanvasElement>(
    'canvas[data-layer^="shapes"]',
  ))
    if (canvas.width > 0) canvas.getContext("2d")?.getImageData(0, 0, 1, 1);
  return performance.now() - started;
}

/** Camera with world point `p` at the middle of the screen. */
function cameraAt(p: { x: number; y: number }, zoom: number): Camera {
  const { width, height } = engine.getState().viewport;
  return { x: p.x - width / 2 / zoom, y: p.y - height / 2 / zoom, zoom };
}

async function measure(
  name: string,
  frames: number,
  step: (i: number) => void,
): Promise<ScenarioResult> {
  const totals: number[] = [];
  const scripts: number[] = [];
  let drawn = 0;
  // Two frames to settle what the scenario starts from.
  step(0);
  await nextFrame();
  await nextFrame();
  for (let i = 1; i <= frames; i++) {
    last = null;
    const started = performance.now();
    step(i);
    const input = performance.now() - started;
    await nextFrame();
    const flush = finishCanvas();
    const frame = last as FrameStats | null;
    const script = input + (frame?.ms ?? 0);
    scripts.push(script);
    totals.push(script + flush);
    drawn += frame?.drawn ?? 0;
  }
  const sorted = [...totals].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const round = (ms: number) => Math.round(ms * 100) / 100;
  return {
    name,
    frames,
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted.at(-1) ?? 0),
    scriptP50: round([...scripts].sort((a, b) => a - b)[Math.floor(scripts.length / 2)] ?? 0),
    drawn: Math.round(drawn / frames),
  };
}

async function run(): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  // Panning moves 12 screen pixels a frame, whatever the zoom.
  results.push(
    await measure("pan at 100%", 120, (i) =>
      engine.setCamera(cameraAt({ x: start.x + i * 12, y: start.y }, 1)),
    ),
  );
  results.push(
    await measure("pan at 25%", 120, (i) =>
      engine.setCamera(cameraAt({ x: start.x + i * 48, y: start.y }, 0.25)),
    ),
  );
  results.push(
    await measure("pan fully zoomed out (5%)", 120, (i) =>
      engine.setCamera(cameraAt({ x: center.x + i * 240, y: center.y }, 0.05)),
    ),
  );
  results.push(
    await measure("zoom from 5% to 100% and back", 120, (i) => {
      const t = Math.abs((i % 120) / 60 - 1);
      engine.setCamera(cameraAt(center, 0.05 + 0.95 * (1 - t)));
    }),
  );
  // Edits, as a collaborator's arrive: moving one note, then adding notes.
  engine.setCamera(cameraAt(start, 0.25));
  const loose = shapes.find((s) => s.type === "sticky" && s.parentId === null) as Shape;
  results.push(
    await measure("move a note at 25%", 120, (i) =>
      doc.transact((tx) => tx.update(loose.id, { x: start.x + (i % 60) * 10, y: start.y })),
    ),
  );
  // New notes go on top of the board.
  const top = shapes.reduce((max, s) => (s.parentId === null && s.index > max ? s.index : max), "");
  const keys = indexesBetween(top, null, 120);
  results.push(
    await measure("add a note at 25%", 120, (i) =>
      doc.transact((tx) =>
        tx.add({
          ...loose,
          id: `added-${i}` as ShapeId,
          x: start.x + (i % 12) * 220,
          y: start.y + Math.floor(i / 12) * 220,
          index: keys[i - 1] as string,
        }),
      ),
    ),
  );
  // The pointer sweeping over a busy part of the board, as when hovering.
  const { width, height } = engine.getState().viewport;
  results.push(
    await measure("hover at 25%", 120, (i) => {
      overlay?.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          clientX: (i * 37) % width,
          clientY: (i * 23) % height,
        }),
      );
    }),
  );
  return results;
}

/** Pixels of the shapes canvas on screen. */
function snapshot(): Uint8ClampedArray {
  const canvas = container.querySelector<HTMLCanvasElement>('canvas[data-layer="shapes"]');
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) throw new Error("no shapes canvas");
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

/** A small seeded random generator (mulberry32), so a failing run can be repeated. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLORS = ["black", "grey", "blue", "green", "yellow", "orange", "red", "violet"] as const;

async function verify(zoom: number, steps: number, seed: number) {
  const rand = random(seed);
  let at = { ...start };
  engine.setCamera(cameraAt(at, zoom));
  await nextFrame();
  let added = 0;
  for (let i = 0; i < steps; i++) {
    const op = rand();
    const { width, height } = engine.getState().viewport;
    // Shapes on screen now, the ones an edit shows on.
    const view = { minX: at.x - width / 2 / zoom, minY: at.y - height / 2 / zoom };
    const near = [...doc.all()].filter(
      (s) =>
        s.parentId === null &&
        s.x > view.minX &&
        s.x < view.minX + width / zoom &&
        s.y > view.minY &&
        s.y < view.minY + height / zoom,
    );
    const pick = near[Math.floor(rand() * near.length)];
    if (op < 0.4 || !pick) {
      // A pan by a fraction of a pixel or many, in any direction.
      at = { x: at.x + ((rand() - 0.5) * 90) / zoom, y: at.y + ((rand() - 0.5) * 60) / zoom };
      engine.setCamera(cameraAt(at, zoom));
    } else if (op < 0.6) {
      doc.transact((tx) =>
        tx.update(pick.id, { x: pick.x + (rand() - 0.5) * 300, y: pick.y + (rand() - 0.5) * 200 }),
      );
    } else if (op < 0.7) {
      doc.transact((tx) =>
        tx.update(pick.id, { color: COLORS[Math.floor(rand() * COLORS.length)] as Shape["color"] }),
      );
    } else if (op < 0.75) {
      doc.transact((tx) => tx.update(pick.id, { rotation: rand() * Math.PI }));
    } else if (op < 0.8) {
      doc.transact((tx) => tx.remove(pick.id));
    } else if (op < 0.85) {
      const [index] = indexesBetween(null, pick.index, 1);
      doc.transact((tx) => tx.update(pick.id, { index: index as string }));
    } else if (op < 0.87) {
      doc.transact((tx) => tx.react(pick.id, "love", `user-${i % 3}`, true));
    } else if (op < 0.9 && pick.type !== "freehand" && !("route" in pick && pick.from)) {
      doc.transact((tx) => tx.editText(pick.id, pick.text.length, 0, ` more words ${i}`));
    } else {
      const top = [...doc.all()].reduce(
        (max, s) => (s.parentId === null && s.index > max ? s.index : max),
        "",
      );
      const [index] = indexesBetween(top, null, 1);
      doc.transact((tx) =>
        tx.add({
          ...pick,
          id: `verify-${seed}-${added++}` as ShapeId,
          x: pick.x + (rand() - 0.5) * 400,
          y: pick.y + (rand() - 0.5) * 300,
          index: index as string,
        }),
      );
    }
    await nextFrame();
  }
  return compare();
}

/**
 * Pixels where the canvas as drawn differs from drawing it all again,
 * inside shapes rather than on their edges. Two full drawings of the
 * board a few pixels apart already differ a little on edges (rounding
 * to floats, where an edge or a letter lands on a pixel), so edges are
 * left out: a shape missing, or left behind where it was, changes the
 * flat inside of something, which is what this counts.
 */
async function compare(): Promise<{ differ: number; total: number }> {
  const canvas = container.querySelector('canvas[data-layer="shapes"]') as HTMLCanvasElement;
  const pieced = snapshot();
  engine.invalidate();
  await nextFrame();
  const whole = snapshot();
  const w = canvas.width;
  const h = canvas.height;
  // Flat: the pixel and its eight neighbours are the same color, near enough.
  const flat = (data: Uint8ClampedArray, x: number, y: number) => {
    const i = (y * w + x) * 4;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const j = ((y + dy) * w + x + dx) * 4;
        for (let c = 0; c < 4; c++)
          if (Math.abs((data[i + c] as number) - (data[j + c] as number)) > 6) return false;
      }
    return true;
  };
  let differ = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      let d = 0;
      for (let c = 0; c < 4; c++)
        d = Math.max(d, Math.abs((whole[i + c] as number) - (pieced[i + c] as number)));
      if (d > 24 && flat(whole, x, y) && flat(pieced, x, y)) differ++;
    }
  return { differ, total: w * h };
}

// The first frame: laying out text and drawing what's on screen.
await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
finishCanvas();
step("first frame");
load.total = Object.values(load).reduce((a, b) => a + b, 0);
load.updateKB = Math.round(update.byteLength / 1024);

window.niroBench = {
  ready: true,
  load,
  shapes: shapes.length,
  run,
  view: (zoom) => engine.setCamera(cameraAt(start, zoom)),
  verify,
};
