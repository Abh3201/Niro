import {
  type ColorName,
  DEFAULT_COLOR,
  type DocStore,
  type Fill,
  formatRuns,
  type Geo,
  hasGeo,
  holdsText,
  isLinear,
  type LineDash,
  type LineHead,
  type LineRoute,
  type LineThickness,
  newShapeId,
  REACTION_NAMES,
  type ReactionName,
  type Shape,
  type ShapeId,
} from "@niro/doc";
import { describeShape, nextInReadingOrder, ShapeList } from "./a11y";
import {
  type AlignEdge,
  alignMoves,
  arrangeUnits,
  type DistributeAxis,
  distributeMoves,
  type Move,
  tidyMoves,
  type Unit,
} from "./align";
import { asDrawn, detachUnless } from "./arrows";
import { transact } from "./board-tx";
import {
  type Camera,
  centerOn,
  clampZoom,
  nextZoomStep,
  screenToWorld,
  visibleBounds,
  worldToScreen,
  zoomAt,
} from "./camera";
import { copyShapes, pasteShapes } from "./clipboard";
import { exportPng, exportSvg, exportSvgWithFonts } from "./export";
import type { View } from "./follow";
import { easeCamera, followCamera } from "./follow";
import { embeddedFontCss } from "./font-embed";
import { StrokePaths, strokeOutline, traceOutline } from "./freehand";
import { geoOf, geoPolygon } from "./geo";
import { type Box, type Point, unionBoxes, type Viewport } from "./geometry";
import { drawGrid } from "./grid";
import { ImageCache, type ImageLoader } from "./images";
import { InputController } from "./input";
import { type EditorHost, Interaction, type ToolName } from "./interaction";
import {
  hasLabel,
  LABEL_MAX_WIDTH,
  LABEL_MIN_WIDTH,
  labelBox,
  labelCenter,
  labelShape,
} from "./labels";
import { LaserTrails, laserAlpha } from "./laser";
import { Layer } from "./layers";
import { type Overview, overviewOf } from "./overview";
import { paintShapes } from "./paint";
import { type RemotePeer, SmoothedCursors } from "./presence";
import { presentationOrder, slideView } from "./presentation";
import {
  CONNECT_HANDLE_RADIUS,
  canQuickConnect,
  connectedPair,
  connectHandles,
  type Side,
} from "./quick-connect";
import { pillAt } from "./reactions";
import { DARK_PALETTE, drawnExtent, LIGHT_PALETTE, type Palette } from "./render";
import { clearedBy, isEmptyPatch, type TextStyle, type TextStylePatch } from "./rich-text";
import { Scene } from "./scene";
import { searchShapes } from "./search";
import { HANDLE_SIZE, placeHandles } from "./selection";
import { layerView, ShapesLayer } from "./shape-layer";
import { shapeBounds, shapeCenter, shapeOutline } from "./shapes";
import { staticDoc } from "./static-doc";
import {
  duplicate,
  group,
  hasLocked,
  isLocked,
  type LineStyle,
  movers,
  noteAt,
  type OutlineStyle,
  outermost,
  placeNew,
  placeOnNote,
  remove,
  reorder,
  reparentOnMove,
  sharedColor,
  sharedLineStyle,
  sharedOutlineStyle,
  sharedTextStyle,
  styleTargets,
  textStylePatch,
  textStyleTargets,
  ungroup,
  withDescendants,
} from "./structure";
import {
  canvasFontMetrics,
  DEFAULT_TEXT_WIDTH,
  FONT_FAMILIES,
  MAX_TEXT_LENGTH,
  NEW_TEXT_FONT,
  TEXT_FONT_SIZE,
  TextLayouts,
  withHeight,
} from "./text";
import { TextEditor } from "./text-editor";
import { translate } from "./transform";

export type { ToolName } from "./interaction";

export interface EngineState {
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly tool: ToolName;
  /** Selected shape ids. Local to this user: selection never goes into the document. */
  readonly selection: readonly ShapeId[];
  /**
   * The color every selected shape shares (for a group, every shape in it),
   * or null when mixed or nothing is selected.
   */
  readonly selectionColor: ColorName | null;
  /** Something selected is locked (or in something locked), so it can't be changed until unlocked. */
  readonly selectionLocked: boolean;
  /**
   * The line style the selection shares, per property (null where it
   * differs), or null unless every selected shape is a line or an arrow.
   */
  readonly selectionLine: LineStyle | null;
  /**
   * The outline and fill the selection shares, per property (null where it
   * differs), or null unless every selected shape is a rectangle or an ellipse.
   */
  readonly selectionOutline: OutlineStyle | null;
  /** The outline the rectangle tool draws: a rectangle, a diamond, a cylinder and so on. */
  readonly shapeGeo: Geo;
  /**
   * The text formatting the selection shares, per property (null where it
   * differs), or null unless every selected shape's text can be formatted.
   */
  readonly selectionText: TextStyle | null;
  /** Two or more shapes are selected, so they can be grouped. */
  readonly canGroup: boolean;
  /**
   * How many selected shapes aligning would move (a group counts once;
   * locked shapes and attached arrows don't): two to align or tidy, three
   * to space evenly.
   */
  readonly arrangeable: number;
  /** A group is selected, so it can be taken apart. */
  readonly canUngroup: boolean;
  readonly shapeCount: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /**
   * The board can't be edited: the key only grants viewing, the board was
   * saved by a newer version of Niro, or the server takes no more changes.
   */
  readonly readOnly: boolean;
  /** The shape whose text is being edited, if any. */
  readonly editing: ShapeId | null;
  /** The peer whose view this one is showing (`RemotePeer.id`), or null. */
  readonly following: number | null;
  /** Words for the selected shape, for screen readers; empty unless one shape is selected. */
  readonly selectionLabel: string;
  /** Reactions on the selected shapes, added up; empty when nothing is selected. */
  readonly selectionReactions: readonly ReactionSummary[];
  /** How many frames there are to present: the ones not inside another frame. */
  readonly presentable: number;
  /** Which slide (frame) is on screen while presenting, from 0, and how many there are; null when not presenting. */
  readonly presenting: { readonly index: number; readonly count: number } | null;
}

/** One reaction on the selection: how many people gave it, and whether you did on every shape. */
export interface ReactionSummary {
  readonly reaction: ReactionName;
  readonly count: number;
  readonly mine: boolean;
}

/** An image's size in pixels, as the file has it. */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export interface EngineOptions {
  /** The board document. The engine reads and writes shapes only through it. */
  doc: DocStore;
  /** Starting camera. By default the world origin is centered at 100%. */
  camera?: Camera;
  /**
   * Called with the world position under the mouse or pen as it moves (or
   * as the board moves under it), and with null when it leaves the board.
   * For showing this user's cursor to others.
   */
  onPointerMove?: (world: Point | null) => void;
  /**
   * Called after every frame the engine draws: for benchmarks and
   * debugging. Drawing commands are queued in that time; the browser may
   * rasterize them later, off the main thread.
   */
  onFrame?: (stats: FrameStats) => void;
  /**
   * Called with the laser pointer's position in world coordinates while this
   * user holds it down, and with null when they let go. For showing it to others.
   */
  onLaser?: (world: Point | null) => void;
  /**
   * Called with the part of the board this user sees (world coordinates)
   * when it changes, and with null while they're following someone else's
   * view (two people following each other would otherwise zoom out forever).
   */
  onView?: (view: View | null) => void;
  /** Loads an image shape's picture from its file id. Without one, images draw as placeholders. */
  loadImage?: ImageLoader;
  /**
   * This browser's id (see `USER_ID`), for reactions. Without one, this
   * user can't react.
   */
  userId?: string;
  /** Light or dark board; null or absent follows the system setting. See `Engine.setColorScheme`. */
  colorScheme?: ColorScheme | null;
}

export type ColorScheme = "light" | "dark";

export interface FrameStats {
  /** Time spent in the frame's JavaScript, in ms. */
  readonly ms: number;
  /** Shapes drawn: none when only the overlay changed, fewer than all when some were off screen. */
  readonly drawn: number;
}

export type ReorderDirection = "forward" | "backward" | "front" | "back";

export interface Engine {
  /** Current state. The object is replaced (never mutated) on every change. */
  getState(): EngineState;
  /** Calls `listener` after every state change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  setCamera(camera: Camera): void;
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;
  setTool(tool: ToolName): void;
  select(ids: readonly ShapeId[]): void;
  selectAll(): void;
  deleteSelection(): void;
  duplicateSelection(): void;
  setSelectionColor(color: ColorName): void;
  /** Locks the selected shapes, or unlocks them when something selected is locked. */
  toggleLock(): void;
  /** Changes how the selected lines and arrows are drawn. Other shapes are left alone. */
  setLineStyle(style: {
    dash?: LineDash;
    thickness?: LineThickness;
    head?: LineHead;
    route?: LineRoute;
  }): void;
  /**
   * Picks the shape tool, drawing `geo`: the ellipse tool for an ellipse,
   * otherwise the rectangle tool with that outline. New shapes keep it
   * until another is picked.
   */
  setShapeGeo(geo: Geo): void;
  /**
   * Changes the outline or fill of the selected rectangles and ellipses.
   * Other shapes are left alone. New shapes take the fill chosen last.
   */
  setOutlineStyle(style: { geo?: Geo; fill?: Fill }): void;
  /**
   * Formats the text of the selected shapes, all of each one's text: font,
   * size, bold and so on. Shapes whose text can't be formatted are left alone.
   */
  setTextStyle(style: TextStylePatch): void;
  /** Turns bold, italic, underline or strikethrough on for the selection, or off when all of it has it. */
  toggleTextStyle(style: "bold" | "italic" | "underline" | "strike"): void;
  reorderSelection(direction: ReorderDirection): void;
  /** Lines the selected shapes' edges or centers up with the outermost ones'. */
  alignSelection(edge: AlignEdge): void;
  /** Spaces the selected shapes evenly across or down, the outermost two staying put. */
  distributeSelection(axis: DistributeAxis): void;
  /** Tidies the selected shapes into a grid, in reading order. */
  tidySelection(): void;
  /** Puts the selected shapes in a group, and selects it. */
  groupSelection(): void;
  /** Takes the selected groups apart, and selects what was in them. */
  ungroupSelection(): void;
  /**
   * The selected shapes with everything in them, for the clipboard: as
   * drawn, in draw order (see `copyShapes`). Empty when nothing is selected.
   */
  copySelection(): readonly Shape[];
  /** `copySelection`, then deletes what was copied. Nothing is copied from a board that can't be edited. */
  cutSelection(): readonly Shape[];
  /**
   * Adds copies of `shapes` (from `copySelection`, here or on another
   * board) centered under the pointer, or in the middle of the screen when
   * the pointer isn't on the board, and selects them. `asset` gives the
   * file to use for each image's file.
   */
  paste(shapes: readonly Shape[], asset?: (id: string) => string): void;
  /** Adds a text shape holding `text`, under the pointer or in the middle of the screen, and selects it. */
  pasteText(text: string): void;
  /**
   * Adds a template's shapes (from `TEMPLATES`) as one undo step: in the
   * middle of the screen when there's room, else to the right of
   * everything on the board, never over what's there. Selects them and
   * glides the view to show them.
   */
  insertTemplate(shapes: readonly Shape[]): void;
  /**
   * Quick connect: adds a copy of the one selected note or shape (same
   * size and style, no text) beside its `side`, joined to it by an arrow,
   * as one undo step, and starts editing the copy's text. Does nothing
   * unless one unlocked note, rectangle or ellipse is selected.
   */
  connectSelection(side: Side): void;
  /** A picture of a template's shapes, as an SVG document, drawn like an export. */
  templatePreview(shapes: readonly Shape[]): string | null;
  /**
   * Adds an image from a stored file, `size` pixels big at most (it's made
   * smaller to fit on screen), centered on `at` (a point in the container,
   * in CSS pixels) or on the middle of the screen, and selects it.
   */
  insertImage(asset: string, size: ImageSize, at?: Point): void;
  /**
   * Adds your reaction to every selected shape, or takes it off them all
   * when every one already has it.
   */
  toggleReaction(reaction: ReactionName): void;
  /** Starts editing a shape's text, in place. Lines have none. */
  editText(id: ShapeId): void;
  /**
   * Starts presenting: the camera shows one frame at a time, in reading
   * order, from `from` (a frame) or the first. Collaborators see the same
   * view and can follow it. Does nothing without frames.
   */
  present(from?: ShapeId): void;
  /** Moves to the next (1) or previous (-1) slide while presenting. */
  presentStep(direction: 1 | -1): void;
  /** Leaves the presentation; the camera stays where it is. */
  stopPresenting(): void;
  /** The shapes whose text contains `query`, top to bottom (see `searchShapes`). */
  search(query: string): readonly ShapeId[];
  /**
   * Outlines `ids` (search results) on the board, in a color of their own;
   * an empty list takes the outlines away. Local: never sent to anyone.
   */
  setHighlights(ids: readonly ShapeId[]): void;
  /** Every shape's box and color, for the minimap; the same object until the board or theme changes. */
  overview(): Overview;
  /**
   * Selects shape `id` and brings it into view: the camera glides to it,
   * zooming only as far as it takes to show all of it and read it.
   */
  reveal(id: ShapeId): void;
  /** The box around shape `id` on the board (world coordinates), or null when there is no such shape. */
  boundsOf(id: ShapeId): Box | null;
  /** The shape at `point` (in the container, in pixels), if any: for pinning a comment on it. */
  shapeAt(point: Point): ShapeId | null;
  /** Everyone else on the board: their cursors and selections are drawn over the shapes. */
  setPeers(peers: readonly RemotePeer[]): void;
  /**
   * Shows what peer `id` sees, following their view as it moves, or (null)
   * stops. Panning or zooming yourself, or the peer leaving, stops it.
   */
  follow(id: number | null): void;
  undo(): void;
  redo(): void;
  /**
   * The selection, or the whole board when nothing is selected, as a PNG or
   * an SVG image: light colors on white, whatever the theme. Null when
   * there's nothing to export.
   */
  exportImage(format: "png" | "svg"): Promise<Blob | null>;
  /**
   * Draws the board light or dark, or with null, as the system setting says.
   * The page's CSS has to switch with it: the grid's dots are the
   * container's `--grid-dot` color, read when this is called.
   */
  setColorScheme(scheme: ColorScheme | null): void;
  /** Marks everything as changed; it is redrawn once, on the next animation frame. */
  invalidate(): void;
  /** Stops rendering and removes everything the engine added to the page. */
  destroy(): void;
}

interface Theme {
  gridDot: string;
  palette: Palette;
}

const DEFAULT_GRID_DOT = "#c4c6cf";
/** Assumed length of a frame when an animation starts from rest, in ms. */
const FRAME_MS = 1000 / 60;
/** A remote cursor this close to where it's heading lands on it, in CSS pixels. */
const CURSOR_SETTLE_PX = 0.25;
/** Longest remote name drawn on a cursor label. */
const MAX_LABEL_CHARS = 24;
/** Search results are outlined in this. */
const SEARCH_OUTLINE = "#f59e0b";
/** Your own laser pointer. */
const LASER_OWN = "#ef4444";
/** Behind exported images. */
const EXPORT_BACKGROUND = "#ffffff";
/** Shown in place of a frame's name until it has one. */
const FRAME_PLACEHOLDER = "Frame";
/** Distance a duplicate is offset from the original, and arrow-key nudges, in world units. */
const DUPLICATE_OFFSET = 24;
const NUDGE = { small: 1, large: 10 };
/** Ctrl/⌘ + these add a joined copy of the selected shape on that side. */
const CONNECT_KEYS: Record<string, Side> = {
  ArrowUp: "top",
  ArrowRight: "right",
  ArrowDown: "bottom",
  ArrowLeft: "left",
};
/** How much of the screen a revealed shape fills at most, across or down. */
const REVEAL_SHARE = 0.6;
/** Space kept between a template and what's already on the board, in board units. */
const TEMPLATE_GAP = 160;
/** How much of the screen a new template fills at most, across or down. */
const TEMPLATE_SHARE = 0.85;
/** How far from a shape, in screen pixels, still counts as on it for `shapeAt`. */
const SHAPE_AT_TOLERANCE = 4;
/** A revealed shape is shown at least this big, so its text can be read, unless it is bigger than the screen allows. */
const REVEAL_MIN_ZOOM = 0.5;
/** Widest a pasted text shape starts, in world units; longer lines wrap. */
const MAX_PASTED_TEXT_WIDTH = 640;
/** Largest share of the screen a new image takes up, across or down. */
const IMAGE_SCREEN_SHARE = 0.6;
/** Largest share of a sticky note an image put on it takes up, across or down. */
const NOTE_IMAGE_SHARE = 0.9;

/** The tools that work on a board that can't be edited. */
const VIEW_TOOLS: ReadonlySet<ToolName> = new Set(["select", "hand", "laser"]);

/** Alt + these line the selection up (by key position, which Alt doesn't change on a Mac). */
const ALIGN_KEYS: Readonly<Record<string, AlignEdge>> = {
  KeyA: "left",
  KeyD: "right",
  KeyW: "top",
  KeyS: "bottom",
  KeyH: "center",
  KeyV: "middle",
};

const TOOL_KEYS: Readonly<Record<string, ToolName>> = {
  v: "select",
  h: "hand",
  r: "rectangle",
  o: "ellipse",
  n: "sticky",
  l: "line",
  a: "arrow",
  t: "text",
  p: "pen",
  f: "frame",
  k: "laser",
};

/**
 * Mounts the engine into `container`, which it fills completely.
 *
 * The engine owns three stacked canvases: background (grid), shapes, and overlay
 * (selection, handles, marquee). Callers, React or anything else, only hand it
 * a container and a `DocStore`, and read its state through `getState` and
 * `subscribe`.
 */
export function createEngine(container: HTMLElement, options: EngineOptions): Engine {
  const { doc } = options;
  if (getComputedStyle(container).position === "static") container.style.position = "relative";
  container.style.touchAction = "none";
  container.style.userSelect = "none";
  container.style.overflow = "hidden";
  // The board takes keyboard focus, and its own keys: screen readers pass
  // them through to an application rather than reading with them.
  if (!container.hasAttribute("tabindex")) container.tabIndex = 0;
  container.setAttribute("role", "application");
  container.setAttribute("aria-roledescription", "whiteboard");
  if (!container.hasAttribute("aria-label")) container.setAttribute("aria-label", "Board");

  const background = new Layer(container, "background");
  // Redraws everything when its canvas comes back from losing its memory.
  const shapes = new ShapesLayer(container, () => redrawAll());
  const overlay = new Layer(container, "overlay");
  const layers = [background, shapes, overlay];

  const fonts = canvasFontMetrics();
  const layouts = new TextLayouts(fonts.measure, (font) => fonts.baseline(font));
  const strokes = new StrokePaths();
  /** A shape as drawn: an unnamed frame shows a placeholder name. */
  const labelled = (shape: Shape): Shape =>
    shape.type === "frame" && shape.text === "" ? { ...shape, text: FRAME_PLACEHOLDER } : shape;
  /** Labels laid out unwrapped, to find how wide each wants to be (see `labelOf`). */
  const labelProbes = new TextLayouts(fonts.measure, (font) => fonts.baseline(font));
  /**
   * A line's label, as the text shape it's laid out, drawn and edited as:
   * as wide as its longest line, up to `LABEL_MAX_WIDTH`, centered on the line.
   */
  const labelOf = (line: Shape): Shape => {
    const probe = labelProbes.get(labelShape(line, LABEL_MAX_WIDTH, 0));
    let widest = 0;
    for (const width of probe.widths) widest = Math.max(widest, width);
    const width = Math.min(LABEL_MAX_WIDTH, Math.max(LABEL_MIN_WIDTH, Math.ceil(widest) + 1));
    return labelShape(line, width, probe.height);
  };
  /** A shape as its text is laid out: a line's label stands in for the line. */
  const textHost = (shape: Shape): Shape => (isLinear(shape.type) ? labelOf(shape) : shape);
  const textLayout = (shape: Shape) => {
    const drawn = labelled(shape);
    return drawn.text === "" ? undefined : layouts.get(textHost(drawn));
  };
  // Text in a sticky note, box or ellipse shrinks to fit inside it; only a
  // text shape's text, a frame's name and a line's label reach past the outline.
  const sceneExtent = (shape: Shape) =>
    drawnExtent(
      shape,
      shape.type === "text" || shape.type === "frame" || hasLabel(shape)
        ? textLayout(shape)
        : undefined,
    );
  const labelHit = (shape: Shape, p: Point): boolean => {
    if (!hasLabel(shape)) return false;
    const layout = textLayout(shape);
    if (!layout) return false;
    const box = labelBox(labelCenter(shape), layout);
    return p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;
  };
  const scene = new Scene(doc, { extent: sceneExtent, hitsExtra: labelHit });
  let state: EngineState = {
    camera: options.camera ?? { x: 0, y: 0, zoom: 1 },
    viewport: { width: 0, height: 0 },
    tool: "select",
    selection: [],
    selectionColor: null,
    selectionLocked: false,
    selectionLine: null,
    selectionOutline: null,
    shapeGeo: "rectangle",
    selectionText: null,
    canGroup: false,
    arrangeable: 0,
    canUngroup: false,
    shapeCount: scene.size,
    canUndo: doc.canUndo(),
    canRedo: doc.canRedo(),
    readOnly: doc.readOnly,
    editing: null,
    following: null,
    selectionLabel: "",
    selectionReactions: [],
    presentable: presentationOrder(scene).length,
    presenting: null,
  };
  let cameraPlaced = options.camera !== undefined;
  let pixelRatio = window.devicePixelRatio || 1;
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
  let colorScheme = options.colorScheme ?? null;
  const isDark = () => (colorScheme ?? (systemDark.matches ? "dark" : "light")) === "dark";
  let theme = readTheme(container, isDark());
  let frame: number | null = null;
  let pendingWrite: (() => void) | null = null;
  const listeners = new Set<() => void>();
  let peers: readonly RemotePeer[] = [];
  /** How new arrows are routed: the last choice made, for this session. */
  let arrowRoute: LineRoute = "straight";
  /** How new rectangles and ellipses are filled: the last choice made, for this session. */
  let shapeFill: Fill = "solid";
  /** The minimap's view of the board; null once something changed. */
  let overviewCache: Overview | null = null;
  /** Search results outlined on the board. */
  let highlights: readonly ShapeId[] = [];
  const cursors = new SmoothedCursors();
  /** Timestamp of the last frame while remote cursors are moving; null at rest. */
  let lastFrameAt: number | null = null;
  /** The local mouse or pen, in screen coordinates, while it's over the board. */
  let pointer: Point | null = null;
  let reportedPointer: Point | null = null;

  const setState = (next: EngineState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const schedule = () => {
    frame ??= requestAnimationFrame(render);
  };

  const markDirty = (...dirty: { dirty: boolean }[]) => {
    for (const layer of dirty) layer.dirty = true;
    schedule();
  };
  const markAllDirty = () => markDirty(...layers);
  /** Draws every shape again next frame: something besides the board changed how they look. */
  const redrawAll = () => {
    shapes.invalidate();
    markAllDirty();
  };
  /** The shape whose text the editor showed (so the canvas didn't) when the layer was last drawn. */
  let paintedEditing: ShapeId | null = null;

  /** Tells `onPointerMove` where the pointer is on the board, when that changed. */
  const reportPointer = () => {
    if (!options.onPointerMove) return;
    const world = pointer && screenToWorld(state.camera, pointer);
    const last = reportedPointer;
    if (world === last || (world && last && world.x === last.x && world.y === last.y)) return;
    reportedPointer = world;
    options.onPointerMove(world);
  };

  /** Tells `onView` what part of the board is on screen, or null while following. */
  let reportedView: string | null = null;
  const reportView = () => {
    if (!options.onView) return;
    const { camera, viewport } = state;
    const view: View | null =
      state.following !== null || viewport.width === 0
        ? null
        : {
            x: round1(camera.x),
            y: round1(camera.y),
            w: round1(viewport.width / camera.zoom),
            h: round1(viewport.height / camera.zoom),
          };
    const key = JSON.stringify(view);
    if (key === reportedView) return;
    reportedView = key;
    options.onView(view);
  };

  /** Moves the camera, however it came to move. */
  const moveCamera = (camera: Camera) => {
    const current = state.camera;
    if (camera.x === current.x && camera.y === current.y && camera.zoom === current.zoom) return;
    setState({ ...state, camera });
    markAllDirty();
    // Panning or zooming moves the board under a still pointer.
    reportPointer();
    reportView();
  };

  /** Where the camera is heading while following, eased toward frame by frame. */
  let followTarget: Camera | null = null;

  const stopFollowing = () => {
    followTarget = null;
    if (state.following === null) return;
    setState({ ...state, following: null });
    reportView();
  };

  /** A camera move by this user (pan, zoom, keyboard): it ends following. */
  const setCamera = (camera: Camera) => {
    stopFollowing();
    moveCamera(camera);
  };

  const trails = new LaserTrails();
  const laser = (p: Point | null) => {
    trails.hold("me", p !== null);
    if (p) {
      trails.add("me", p, performance.now());
      markDirty(overlay);
      schedule();
    }
    options.onLaser?.(p);
  };

  let editingStyle = (): TextStyle | null => null;
  /** What the panel shows about a selection. */
  const describe = (ids: readonly ShapeId[]) => ({
    selectionColor: sharedColor(scene, ids),
    selectionLocked: hasLocked(scene, ids),
    selectionLine: sharedLineStyle(scene, ids),
    selectionOutline: sharedOutlineStyle(scene, ids),
    // While typing, the formatting where the caret is.
    selectionText: editingStyle() ?? sharedTextStyle(scene, ids),
    canGroup: outermost(scene, ids).length >= 2,
    arrangeable: hasLocked(scene, ids) ? 0 : arrangeUnits(scene, ids).length,
    canUngroup: ids.some((id) => scene.get(id)?.type === "group"),
    selectionLabel: ids.length === 1 ? describeShape(scene, ids[0] as ShapeId) : "",
    selectionReactions: summarizeReactions(ids),
  });

  const summarizeReactions = (ids: readonly ShapeId[]): ReactionSummary[] => {
    const selected = ids.map((id) => scene.get(id)).filter((s): s is Shape => s !== undefined);
    const result: ReactionSummary[] = [];
    for (const reaction of REACTION_NAMES) {
      let count = 0;
      let mine = selected.length > 0;
      for (const shape of selected) {
        const users = shape.reactions?.[reaction] ?? [];
        count += users.length;
        if (!options.userId || !users.includes(options.userId)) mine = false;
      }
      if (count > 0) result.push({ reaction, count, mine });
    }
    return result;
  };

  const setSelection = (ids: readonly ShapeId[]) => {
    const next = [...new Set(ids)].filter((id) => scene.has(id));
    const current = state.selection;
    if (next.length === current.length && next.every((id, i) => id === current[i])) return;
    setState({ ...state, selection: next, ...describe(next) });
    markDirty(overlay);
  };

  const images = new ImageCache(options.loadImage, () => {
    shapes.invalidate();
    markDirty(shapes);
  });
  const imageOf = (shape: Shape) => images.get(shape.asset);

  const selectedShapes = (): Shape[] =>
    state.selection.map((id) => scene.get(id)).filter((s): s is Shape => s !== undefined);

  const editor = new TextEditor({
    container,
    doc,
    shape: (id) => {
      const shape = scene.get(id);
      return shape && textHost(shape);
    },
    transact: (fn) => transact(doc, scene, fn),
    layouts,
    camera: () => state.camera,
    palette: () => theme.palette,
    changed() {
      const editing = editor.editing;
      if (editing !== null && scene.has(editing)) setSelection([editing]);
      if (editing !== state.editing) setState({ ...state, editing });
      markDirty(shapes, overlay);
    },
    selectionChanged() {
      const selectionText = editor.textStyle();
      if (selectionText && JSON.stringify(selectionText) !== JSON.stringify(state.selectionText))
        setState({ ...state, selectionText });
    },
    undo: () => undo(),
    redo: () => redo(),
  });
  editingStyle = () => (editor.editing === null ? null : editor.textStyle());

  // Text was measured in a fallback font until the real one loaded (the
  // handwriting font is fetched): measure, and so wrap, everything again.
  const fontsLoaded = () => {
    fonts.clear();
    layouts.clear();
    labelProbes.clear();
    scene.remeasure();
    editor.update();
    redrawAll();
  };
  document.fonts?.addEventListener("loadingdone", fontsLoaded);
  // Canvas text doesn't make a browser fetch a font the page serves: ask for them.
  for (const family of Object.values(FONT_FAMILIES))
    for (const weight of ["normal", "bold"])
      document.fonts?.load(`${weight} 16px ${family}`).catch(() => {});

  const shapeList = new ShapeList(container, scene);
  // A press on the board gives it keyboard focus (not a press in the text
  // editor, which keeps its own).
  const focusBoard = (event: PointerEvent) => {
    if (event.target !== container && !(event.target instanceof HTMLCanvasElement)) return;
    if (document.activeElement !== container) container.focus({ preventScroll: true });
  };
  container.addEventListener("pointerdown", focusBoard);

  const unsubscribeDoc = doc.subscribe((changes) => {
    scene.apply(changes);
    overviewCache = null;
    shapeList.changed();
    // Editing just stopped (the board filled up): drop any drawing tool.
    if (doc.readOnly && !VIEW_TOOLS.has(state.tool)) setTool("select");
    if (doc.readOnly) editor.stop();
    const selection = state.selection.filter((id) => scene.has(id));
    // Only changes to frames can change what there is to present.
    const framesChanged = changes.some(
      (change) => (change.kind === "removed" ? change.previous : change.shape).type === "frame",
    );
    const presentable = framesChanged ? presentationOrder(scene).length : state.presentable;
    setState({
      ...state,
      presentable,
      presenting: presentable === 0 ? null : state.presenting,
      selection: selection.length === state.selection.length ? state.selection : selection,
      ...describe(selection),
      shapeCount: scene.size,
      canUndo: doc.canUndo(),
      canRedo: doc.canRedo(),
      readOnly: doc.readOnly,
    });
    markDirty(shapes, overlay);
  });

  const flushWrite = () => {
    const write = pendingWrite;
    pendingWrite = null;
    write?.();
  };

  const host: EditorHost = {
    doc,
    scene,
    transact: (fn) => transact(doc, scene, fn),
    camera: () => state.camera,
    tool: () => state.tool,
    setTool: (tool) => setTool(tool),
    selection: () => state.selection,
    setSelection,
    scheduleWrite(write) {
      pendingWrite = write;
      schedule();
    },
    flushWrite,
    overlayChanged: () => markDirty(overlay),
    startEditing: (id) => editText(id),
    startDraft(shape) {
      setSelection([]);
      editor.start(shape, true);
    },
    fittedHeight: (shape) => layouts.fittedHeight(shape),
    laser,
    arrowRoute: () => arrowRoute,
    newOutline: () => ({ geo: state.shapeGeo, fill: shapeFill }),
    quickConnect: (id, side) => quickConnect(id, side),
    editing: () => state.editing !== null,
  };
  const interaction = new Interaction(host);

  function render(now: number) {
    // Gesture writes are applied once per frame, however many pointer events
    // arrived, which bounds the edits (and tombstones) a drag produces.
    const started = performance.now();
    flushWrite();
    frame = null;
    const pr = pixelRatio;

    const elapsed = lastFrameAt === null ? FRAME_MS : Math.min(now - lastFrameAt, 100);
    // Closing on the followed view: moving the camera marks every layer dirty.
    const following = followTarget !== null;
    if (followTarget) {
      const next = easeCamera(state.camera, followTarget, elapsed);
      if (next === followTarget) followTarget = null;
      moveCamera(next);
    }
    const { camera, viewport } = state;
    const cursorsMoved = cursors.step(elapsed, CURSOR_SETTLE_PX / camera.zoom);
    if (cursorsMoved) overlay.dirty = true;
    const lasering = trails.step(now);
    if (lasering) overlay.dirty = true;

    if (background.dirty) {
      background.ctx.setTransform(pr, 0, 0, pr, 0, 0);
      drawGrid(background.ctx, camera, viewport, theme.gridDot);
      background.dirty = false;
    }

    let drawn = 0;
    if (shapes.dirty) {
      const editing = editor.editing;
      const damage = scene.takeDamage();
      // The shape being edited shows its text in the editor, not on the
      // canvas: starting or stopping changes how it's drawn.
      if (editing !== paintedEditing && !damage.all) {
        for (const id of [paintedEditing, editing]) {
          const shape = id === null ? undefined : scene.get(id);
          if (shape) damage.boxes.push(sceneExtent(shape));
        }
      }
      paintedEditing = editing;
      const view = layerView(camera, viewport, pr, shapes.canvas);
      drawn = shapes.paint(view, damage, (ctx, boxes) =>
        paintShapes(ctx, scene.visibleIn(boxes), {
          scene,
          palette: theme.palette,
          zoom: camera.zoom,
          // The editor shows the text of the shape being edited.
          textLayout: (shape) => (shape.id === editing ? undefined : textLayout(shape)),
          stroke: (shape) => strokes.get(shape),
          image: imageOf,
        }),
      ).drawn;
      shapes.dirty = false;
      // Shapes or the camera moved: the editor moves with them.
      editor.update();
    }

    if (overlay.dirty) {
      const ctx = overlay.ctx;
      ctx.setTransform(pr, 0, 0, pr, 0, 0);
      ctx.clearRect(0, 0, viewport.width, viewport.height);
      drawOverlay(ctx);
      overlay.dirty = false;
    }

    options.onFrame?.({ ms: performance.now() - started, drawn });

    // Keep drawing frames while remote cursors glide, a laser fades or the
    // camera closes on a followed view; stop once they've landed.
    if (cursorsMoved || lasering || following) {
      lastFrameAt = now;
      schedule();
    } else {
      lastFrameAt = null;
    }
  }

  /**
   * Selection, hover, marquee and other people's cursors and selections,
   * drawn in screen space so lines stay crisp at any zoom.
   */
  function drawOverlay(ctx: CanvasRenderingContext2D) {
    const { camera } = state;
    const { accent, handleFill } = theme.palette;
    const toScreen = (p: Point) => worldToScreen(camera, p);
    const outline = (points: Point[], close: boolean) => {
      ctx.beginPath();
      points.forEach((p, i) => {
        const s = toScreen(p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      if (close) ctx.closePath();
      ctx.stroke();
    };
    const outlineShape = (shape: Shape) => {
      const geo = geoOf(shape);
      if (geo !== "rectangle" && geo !== "ellipse" && hasGeo(shape.type)) {
        // The outline itself, turned with the shape.
        const c = shapeCenter(shape);
        const cos = Math.cos(shape.rotation);
        const sin = Math.sin(shape.rotation);
        const points = geoPolygon(geo, shape.w, shape.h).map((p) => ({
          x: c.x + p.x * cos - p.y * sin,
          y: c.y + p.x * sin + p.y * cos,
        }));
        outline(points, true);
        return;
      }
      if (geo !== "ellipse") {
        outline(shapeOutline(shape), !isLinear(shape.type));
        return;
      }
      const c = toScreen(shapeCenter(shape));
      ctx.beginPath();
      ctx.ellipse(
        c.x,
        c.y,
        (shape.w / 2) * camera.zoom,
        (shape.h / 2) * camera.zoom,
        shape.rotation,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    };
    ctx.lineWidth = 1.5;

    // Other people's selections go under ours.
    for (const peer of peers) {
      ctx.strokeStyle = peer.color;
      for (const id of peer.selection) {
        const shape = scene.get(id);
        if (shape) outlineShape(shape);
      }
    }

    ctx.strokeStyle = accent;
    // Nothing in the selection gets a hover outline, including what's in a selected group.
    const hovered = interaction.hovered();
    const inSelection = (id: ShapeId) =>
      state.selection.includes(id) ||
      scene.ancestorsOf(id).some((a) => state.selection.includes(a));
    const hoveredShape = hovered && !inSelection(hovered) ? scene.get(hovered) : undefined;
    if (hoveredShape) outlineShape(hoveredShape);

    // Search results.
    if (highlights.length > 0) {
      ctx.strokeStyle = SEARCH_OUTLINE;
      ctx.lineWidth = 3;
      for (const id of highlights) {
        const shape = scene.get(id);
        if (shape) outlineShape(shape);
      }
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = accent;
    }

    const selected = selectedShapes();
    // A locked selection is outlined with dashes, and has no handles.
    if (state.selectionLocked) ctx.setLineDash([6, 4]);
    for (const shape of selected) outlineShape(shape);
    if (state.selectionLocked) ctx.setLineDash([]);

    const frame = interaction.frame();
    // Several shapes get a dashed box around them all; a group has its own outline.
    if (frame?.kind === "group" && selected.length > 1) {
      const b = frame.bounds;
      ctx.setLineDash([4, 4]);
      outline(
        [
          { x: b.minX, y: b.minY },
          { x: b.maxX, y: b.minY },
          { x: b.maxX, y: b.maxY },
          { x: b.minX, y: b.maxY },
        ],
        true,
      );
      ctx.setLineDash([]);
    }
    if (frame && !state.readOnly && !interaction.busy() && state.editing === null) {
      ctx.fillStyle = handleFill;
      for (const { target, at } of placeHandles(frame, camera)) {
        ctx.beginPath();
        if (target.kind === "resize") {
          const half = HANDLE_SIZE / 2;
          ctx.rect(at.x - half, at.y - half, HANDLE_SIZE, HANDLE_SIZE);
        } else {
          ctx.arc(at.x, at.y, HANDLE_SIZE / 2 + 1, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.stroke();
      }
    }
    // Quick-connect "+"s beside the one note or shape selected.
    const connectable = interaction.connectable();
    if (connectable) {
      ctx.save();
      ctx.lineWidth = 1.5;
      for (const { at } of connectHandles(connectable, camera)) {
        ctx.beginPath();
        ctx.arc(at.x, at.y, CONNECT_HANDLE_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = handleFill;
        ctx.globalAlpha = 0.95;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.stroke();
        const arm = CONNECT_HANDLE_RADIUS * 0.5;
        ctx.beginPath();
        ctx.moveTo(at.x - arm, at.y);
        ctx.lineTo(at.x + arm, at.y);
        ctx.moveTo(at.x, at.y - arm);
        ctx.lineTo(at.x, at.y + arm);
        ctx.stroke();
      }
      ctx.restore();
    }

    // The shape an arrow end being dragged would attach to.
    const target = interaction.attachTarget();
    const targetShape = target === null ? undefined : scene.get(target);
    if (targetShape) {
      ctx.lineWidth = 3;
      outlineShape(targetShape);
      ctx.lineWidth = 1.5;
    }

    // The sticky note the pen's ink goes onto.
    const note = interaction.inkTarget();
    const noteShape = note === null ? undefined : scene.get(note);
    if (noteShape) {
      ctx.lineWidth = 3;
      outlineShape(noteShape);
      ctx.lineWidth = 1.5;
    }

    // A pen stroke being drawn: in the overlay until it's finished.
    const drawing = interaction.drawing();
    if (drawing) {
      ctx.save();
      ctx.setTransform(
        pixelRatio * camera.zoom,
        0,
        0,
        pixelRatio * camera.zoom,
        -camera.x * camera.zoom * pixelRatio,
        -camera.y * camera.zoom * pixelRatio,
      );
      ctx.beginPath();
      traceOutline(ctx, strokeOutline(drawing, false));
      ctx.fillStyle = theme.palette.solid[DEFAULT_COLOR.freehand];
      ctx.fill();
      ctx.restore();
    }

    const marquee = interaction.marquee();
    if (marquee) {
      const a = toScreen({ x: marquee.minX, y: marquee.minY });
      const b = toScreen({ x: marquee.maxX, y: marquee.maxY });
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.08;
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.globalAlpha = 1;
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    }

    // Lines a move is snapped to.
    const guides = interaction.guides();
    if (guides.length > 0) {
      ctx.strokeStyle = theme.palette.guide;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      for (const guide of guides) {
        const a =
          guide.axis === "x" ? { x: guide.at, y: guide.from } : { x: guide.from, y: guide.at };
        const b = guide.axis === "x" ? { x: guide.at, y: guide.to } : { x: guide.to, y: guide.at };
        outline([a, b], false);
      }
      ctx.setLineDash([]);
      ctx.lineWidth = 1.5;
    }

    // Laser pointers: a trail that fades, with a dot where it is now.
    const clock = performance.now();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const [key, trail] of trails.entries()) {
      const color =
        key === "me" ? LASER_OWN : (peers.find((p) => p.id === key)?.color ?? LASER_OWN);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 4;
      for (let i = 1; i < trail.length; i++) {
        const a = trail[i - 1] as { x: number; y: number; t: number };
        const b = trail[i] as { x: number; y: number; t: number };
        ctx.globalAlpha = laserAlpha(clock - b.t);
        outline([a, b], false);
      }
      const head = trail.at(-1);
      if (head) {
        const at = toScreen(head);
        ctx.globalAlpha = laserAlpha(clock - head.t);
        ctx.beginPath();
        ctx.arc(at.x, at.y, 6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.lineWidth = 1.5;

    // Their cursors go over everything.
    for (const peer of peers) {
      const at = cursors.position(peer.id);
      if (at) drawCursor(ctx, toScreen(at), peer);
    }
  }

  const resize = () => {
    const { width, height } = container.getBoundingClientRect();
    pixelRatio = window.devicePixelRatio || 1;
    for (const layer of layers) layer.resize(width, height, pixelRatio);

    const viewport = { width, height };
    let camera = state.camera;
    if (!cameraPlaced && width > 0 && height > 0) {
      camera = centerOn({ x: 0, y: 0 }, viewport);
      cameraPlaced = true;
    }
    setState({ ...state, camera, viewport });
    schedule();
    if (state.following !== null) followView(true);
    reportView();
  };

  const viewportCenter = () => ({ x: state.viewport.width / 2, y: state.viewport.height / 2 });

  const zoomStep = (direction: 1 | -1) => {
    const camera = state.camera;
    setCamera(zoomAt(camera, viewportCenter(), nextZoomStep(camera.zoom, direction)));
  };

  const resetZoom = () => setCamera(zoomAt(state.camera, viewportCenter(), 1));

  function setTool(tool: ToolName) {
    if (tool === state.tool || (doc.readOnly && !VIEW_TOOLS.has(tool))) return;
    interaction.cancel();
    setState({ ...state, tool });
    input.refreshCursor();
    markDirty(overlay);
  }

  /** Runs one editing command as its own undo step. */
  const command = (fn: Parameters<DocStore["transact"]>[0]) => {
    if (doc.readOnly) return;
    doc.checkpoint();
    transact(doc, scene, fn);
    doc.checkpoint();
  };

  /** Heads for the view of the peer being followed (at once, the first time). */
  const followView = (snap: boolean) => {
    const peer = peers.find((p) => p.id === state.following);
    if (!peer) {
      stopFollowing();
      return;
    }
    const camera = peer.view && followCamera(peer.view, state.viewport);
    if (!camera) return;
    if (snap) {
      followTarget = null;
      moveCamera(camera);
    } else {
      followTarget = camera;
      schedule();
    }
  };

  const follow = (id: number | null) => {
    if (id === null || id === state.following) {
      if (id === null) stopFollowing();
      return;
    }
    if (!peers.some((p) => p.id === id)) return;
    // Presenting and following someone else would pull the view two ways.
    stopPresenting();
    setState({ ...state, following: id });
    reportView();
    followView(true);
  };

  const setPeers = (next: readonly RemotePeer[]) => {
    const now = performance.now();
    for (const peer of next) {
      if (peer.laser) trails.add(peer.id, peer.laser, now);
      trails.hold(peer.id, !!peer.laser);
    }
    peers = next;
    cursors.retarget(next);
    markDirty(overlay);
    // Their lasers fade out; a peer who left takes the rest of theirs with them.
    for (const [key] of trails.entries()) {
      if (key !== "me" && !next.some((p) => p.id === key)) trails.remove(key);
    }
    if (state.following !== null) followView(false);
    if (next.some((p) => p.laser)) schedule();
  };

  const pointerMoved = (screen: Point | null) => {
    pointer = screen;
    reportPointer();
  };

  const deleteSelection = () => {
    const ids = state.selection;
    if (ids.length === 0 || hasLocked(scene, ids)) return;
    command((tx) => remove(scene, tx, ids));
  };

  const duplicateSelection = () => {
    const ids = state.selection;
    if (ids.length === 0 || doc.readOnly) return;
    let copies: ShapeId[] = [];
    command((tx) => {
      copies = duplicate(scene, tx, ids, DUPLICATE_OFFSET);
    });
    setSelection(copies);
  };

  const setSelectionColor = (color: ColorName) => {
    if (hasLocked(scene, state.selection)) return;
    const ids = styleTargets(scene, state.selection);
    command((tx) => {
      for (const id of ids) tx.update(id, { color });
    });
  };

  /** Locks the selection, or unlocks it when anything in it is locked (what's locked by a locked group is unlocked through that group). */
  const toggleLock = () => {
    const ids = outermost(scene, state.selection);
    if (ids.length === 0 || doc.readOnly) return;
    // Unlocking acts on whatever is locked itself, in the selection or inside it.
    const lockedNow = withDescendants(scene, ids).filter((id) => scene.get(id)?.locked);
    command((tx) => {
      if (lockedNow.length > 0) for (const id of lockedNow) tx.update(id, { locked: false });
      else for (const id of ids) tx.update(id, { locked: true });
    });
  };

  const setLineStyle = (style: {
    dash?: LineDash;
    thickness?: LineThickness;
    head?: LineHead;
    route?: LineRoute;
  }) => {
    if (hasLocked(scene, state.selection)) return;
    const ids = styleTargets(scene, state.selection).filter((id) =>
      isLinear(scene.get(id)?.type ?? "rectangle"),
    );
    if (ids.length === 0) return;
    const { route, ...rest } = style;
    command((tx) => {
      for (const id of ids) {
        const shape = scene.get(id);
        if (!shape) continue;
        // Only arrows are routed. An arrow is drawn where it is, not where it's stored: write both ends as drawn.
        tx.update(id, {
          ...asDrawn(shape),
          ...rest,
          ...(route && shape.type === "arrow" && { route }),
        });
      }
    });
    // The next arrow drawn is routed the way this one was.
    if (route) arrowRoute = route;
  };

  const setShapeGeo = (geo: Geo) => {
    if (geo === "ellipse") {
      setTool("ellipse");
      return;
    }
    if (geo !== state.shapeGeo) setState({ ...state, shapeGeo: geo });
    setTool("rectangle");
  };

  const setOutlineStyle = (style: { geo?: Geo; fill?: Fill }) => {
    if (style.fill) shapeFill = style.fill;
    if (hasLocked(scene, state.selection)) return;
    const ids = styleTargets(scene, state.selection).filter((id) =>
      hasGeo(scene.get(id)?.type ?? "line"),
    );
    if (ids.length === 0) return;
    command((tx) => {
      for (const id of ids) tx.update(id, style);
    });
  };

  /**
   * Formats text: while typing, what's selected in it (see `TextEditor.format`);
   * otherwise all the text of every selected shape, parts formatted on their
   * own included.
   */
  const setTextStyle = (style: TextStylePatch) => {
    if (editor.editing !== null) {
      editor.format(style);
      return;
    }
    if (hasLocked(scene, state.selection)) return;
    const targets = textStyleTargets(scene, state.selection);
    if (targets.length === 0) return;
    const cleared = clearedBy(style);
    command((tx) => {
      for (const shape of targets) {
        const patch = textStylePatch(shape, style);
        // What was set for all the text, no part of it keeps its own.
        const clear = shape.textRuns !== undefined && !isEmptyPatch(cleared);
        const runs = clear
          ? formatRuns(shape.text, shape.textRuns, 0, shape.text.length, cleared)
          : shape.textRuns;
        if (clear) tx.formatText(shape.id, 0, shape.text.length, cleared);
        // A text shape grows or shrinks to hold its text in the new size and font.
        const { textRuns: _, ...plain } = shape;
        const next = { ...plain, ...patch, ...(runs && { textRuns: runs }) };
        const fitted = shape.type === "text" ? withHeight(next, layouts.fittedHeight(next)) : null;
        tx.update(shape.id, { ...patch, ...fitted });
      }
    });
  };

  function toggleTextStyle(style: "bold" | "italic" | "underline" | "strike") {
    if (editor.editing !== null) {
      editor.toggle(style);
      return;
    }
    const current = state.selectionText?.[style];
    if (current === undefined) return;
    setTextStyle({ [style]: current !== true });
  }

  const reorderSelection = (direction: ReorderDirection) => {
    if (state.selection.length === 0 || hasLocked(scene, state.selection)) return;
    const keys = reorder(scene, state.selection, direction);
    command((tx) => {
      for (const [id, index] of keys) tx.update(id, { index });
    });
  };

  /** Moves each of `units` as `moves` says, in one undo step: what's in it goes along, and it joins or leaves frames as it lands. */
  const applyMoves = (units: readonly Unit[], moves: ReadonlyMap<ShapeId, Move>) => {
    if (moves.size === 0) return;
    const moving = new Set(
      withDescendants(
        scene,
        units.map((u) => u.shape.id),
      ),
    );
    command((tx) => {
      for (const unit of units) {
        const move = moves.get(unit.shape.id);
        if (!move) continue;
        for (const id of movers(scene, [unit.shape.id])) {
          const shape = scene.get(id);
          if (!shape) continue;
          tx.update(id, {
            ...asDrawn(shape),
            ...translate(shape, move.dx, move.dy),
            ...detachUnless(shape, (target) => moving.has(target)),
          });
        }
        for (const [id, patch] of reparentOnMove(scene, [unit.shape], moving, move.dx, move.dy))
          tx.update(id, patch);
      }
    });
  };

  const arrange = (plan: (units: readonly Unit[]) => Map<ShapeId, Move>) => {
    if (doc.readOnly || hasLocked(scene, state.selection)) return;
    const units = arrangeUnits(scene, state.selection);
    applyMoves(units, plan(units));
  };

  const alignSelection = (edge: AlignEdge) => arrange((units) => alignMoves(units, edge));
  const distributeSelection = (axis: DistributeAxis) =>
    arrange((units) => distributeMoves(units, axis));
  const tidySelection = () => arrange((units) => tidyMoves(units));

  const groupSelection = () => {
    if (!state.canGroup || doc.readOnly || state.selectionLocked) return;
    let id: ShapeId | null = null;
    command((tx) => {
      id = group(scene, tx, state.selection);
    });
    if (id !== null) setSelection([id]);
  };

  const ungroupSelection = () => {
    if (!state.canUngroup || doc.readOnly || state.selectionLocked) return;
    let freed: ShapeId[] = [];
    command((tx) => {
      freed = ungroup(scene, tx, state.selection);
    });
    setSelection(freed);
  };

  /** Where pasted things go: under the pointer, or in the middle of the screen. */
  const pastePoint = () => screenToWorld(state.camera, pointer ?? viewportCenter());

  const copySelection = (): Shape[] => copyShapes(scene, state.selection);

  const cutSelection = (): Shape[] => {
    if (doc.readOnly || state.selectionLocked) return [];
    const copied = copySelection();
    deleteSelection();
    return copied;
  };

  const paste = (list: readonly Shape[], asset?: (id: string) => string) => {
    if (doc.readOnly || list.length === 0) return;
    interaction.cancel();
    let copies: ShapeId[] = [];
    command((tx) => {
      copies = pasteShapes(scene, tx, list, pastePoint(), asset);
    });
    if (state.tool !== "select") setTool("select");
    setSelection(copies);
  };

  /** A template's shapes with its text shapes as tall as their text is in this browser's fonts. */
  const fitTemplate = (list: readonly Shape[]) =>
    list.map((s) => (s.type === "text" ? { ...s, ...withHeight(s, layouts.fittedHeight(s)) } : s));

  const templatePreview = (list: readonly Shape[]): string | null =>
    exportSvg({
      scene: new Scene(staticDoc(fitTemplate(list)), { extent: sceneExtent }),
      ids: null,
      palette: LIGHT_PALETTE,
      // Shown on the board's own light grey.
      background: "none",
      textLayout,
      stroke: () => undefined,
    });

  function quickConnect(id: ShapeId, side: Side) {
    const source = scene.get(id);
    if (doc.readOnly || !source || !canQuickConnect(source) || isLocked(scene, id)) return;
    interaction.cancel();
    const { shape, arrow } = connectedPair(scene, source, side, arrowRoute);
    doc.checkpoint();
    // One after the other, so each lands in the frame it's in, the arrow on top.
    transact(doc, scene, (tx) => tx.add({ ...shape, ...placeNew(scene, shape) }));
    transact(doc, scene, (tx) => tx.add({ ...arrow, ...placeNew(scene, arrow) }));
    doc.checkpoint();
    setSelection([shape.id]);
    bringIntoView(shape.id);
    editText(shape.id);
  }

  const connectSelection = (side: Side) => {
    const [only] = state.selection;
    if (state.selection.length === 1 && only) quickConnect(only, side);
  };

  const insertTemplate = (list: readonly Shape[]) => {
    if (doc.readOnly || list.length === 0) return;
    interaction.cancel();
    const shapes = fitTemplate(list);
    const box = unionBoxes(shapes.filter((s) => s.type !== "group").map(shapeBounds));
    if (!box) return;
    const w = box.maxX - box.minX;
    const h = box.maxY - box.minY;
    let at = screenToWorld(state.camera, viewportCenter());
    const room = {
      minX: at.x - w / 2 - TEMPLATE_GAP,
      minY: at.y - h / 2 - TEMPLATE_GAP,
      maxX: at.x + w / 2 + TEMPLATE_GAP,
      maxY: at.y + h / 2 + TEMPLATE_GAP,
    };
    if (scene.visible(room).length > 0) {
      const all = unionBoxes(
        scene
          .ordered()
          .filter((s) => s.type !== "group")
          .map(shapeBounds),
      );
      if (all) at = { x: all.maxX + TEMPLATE_GAP + w / 2, y: all.minY + h / 2 };
    }
    let units: ShapeId[] = [];
    command((tx) => {
      units = pasteShapes(scene, tx, shapes, at);
    });
    if (state.tool !== "select") setTool("select");
    setSelection(units);
    const { width, height } = state.viewport;
    if (!(width > 0 && height > 0)) return;
    stopFollowing();
    const fit = Math.min(
      (width * TEMPLATE_SHARE) / Math.max(1, w),
      (height * TEMPLATE_SHARE) / Math.max(1, h),
    );
    followTarget = centerOn(at, state.viewport, clampZoom(Math.min(1, fit)));
    schedule();
  };

  const pasteText = (raw: string) => {
    const text = raw.replace(/\r\n?/g, "\n").slice(0, MAX_TEXT_LENGTH);
    if (doc.readOnly || text.trim() === "") return;
    // As wide as its longest line, up to a point; longer lines wrap.
    const longest = Math.max(...text.split("\n").map((line) => fonts.measure(line)));
    const w = Math.min(
      MAX_PASTED_TEXT_WIDTH,
      Math.max(DEFAULT_TEXT_WIDTH / 4, longest * TEXT_FONT_SIZE + 2),
    );
    const draft: Shape = {
      id: newShapeId(),
      type: "text",
      x: 0,
      y: 0,
      w,
      h: 1,
      rotation: 0,
      parentId: null,
      index: "a0",
      color: DEFAULT_COLOR.text,
      font: NEW_TEXT_FONT,
      text,
      points: [],
      from: null,
      to: null,
    };
    // Pasted like any shape: centered where it goes, in the frame it lands in.
    paste([{ ...draft, ...withHeight(draft, layouts.fittedHeight(draft)) }]);
  };

  /**
   * The sticky note a new image goes on: for a drop, the one it's dropped
   * on; for a paste or the toolbar, the one note selected. Null for the
   * board. Where the pointer happens to rest when pasting doesn't count: a
   * screenshot pasted with the pointer over a note isn't meant to shrink
   * onto it.
   */
  const imageNote = (at?: Point): ShapeId | null => {
    if (at) return noteAt(scene, screenToWorld(state.camera, at));
    const [only, ...rest] = state.selection;
    return only !== undefined &&
      rest.length === 0 &&
      scene.get(only)?.type === "sticky" &&
      !isLocked(scene, only)
      ? only
      : null;
  };

  const insertImage = (asset: string, size: ImageSize, at?: Point) => {
    if (doc.readOnly || !(size.width > 0) || !(size.height > 0)) return;
    const { camera, viewport } = state;
    const noteId = imageNote(at);
    const note = noteId === null ? undefined : scene.get(noteId);
    // As big as the file, in screen pixels, unless that's more than fits on
    // the screen, or on the note it goes on.
    const fit = Math.min(
      1,
      (viewport.width * IMAGE_SCREEN_SHARE) / size.width,
      (viewport.height * IMAGE_SCREEN_SHARE) / size.height,
      ...(note
        ? [
            (note.w * NOTE_IMAGE_SHARE * camera.zoom) / size.width,
            (note.h * NOTE_IMAGE_SHARE * camera.zoom) / size.height,
          ]
        : []),
    );
    const w = Math.max(1, (size.width * fit) / camera.zoom);
    const h = Math.max(1, (size.height * fit) / camera.zoom);
    // On a note, in its middle and turned with it; else where it was put.
    const center = note ? shapeCenter(note) : screenToWorld(camera, at ?? viewportCenter());
    const draft: Shape = {
      id: newShapeId(),
      type: "image",
      x: center.x - w / 2,
      y: center.y - h / 2,
      w,
      h,
      rotation: note?.rotation ?? 0,
      parentId: null,
      index: "a0",
      color: DEFAULT_COLOR.image,
      text: "",
      points: [],
      from: null,
      to: null,
      asset,
    };
    const shape = { ...draft, ...placeOnNote(scene, draft, noteId) };
    interaction.cancel();
    command((tx) => tx.add(shape));
    if (state.tool !== "select") setTool("select");
    setSelection([shape.id]);
  };

  /** The pointer is over a reaction pill it can press. */
  let overPill = false;
  /** The pointer pressing a pill, until it lets go. */
  let pillPress: number | null = null;
  const canReact = () => state.tool === "select" && !!options.userId && !doc.readOnly;

  /** Gives or takes back the reaction whose pill is at `p`; false when there's none. */
  const pressPill = (p: Point): boolean => {
    const user = options.userId;
    if (!canReact() || !user) return false;
    const pill = pillAt(scene, p, state.camera.zoom);
    if (!pill) return false;
    const mine = scene.get(pill.id)?.reactions?.[pill.reaction]?.includes(user) ?? false;
    command((tx) => tx.react(pill.id, pill.reaction, user, !mine));
    return true;
  };

  const toggleReaction = (reaction: ReactionName) => {
    const user = options.userId;
    const ids = state.selection;
    if (!user || ids.length === 0 || doc.readOnly) return;
    const on = !state.selectionReactions.some((r) => r.reaction === reaction && r.mine);
    command((tx) => {
      for (const id of ids) tx.react(id, reaction, user, on);
    });
  };

  function editText(id: ShapeId) {
    const shape = scene.get(id);
    if (!shape || !holdsText(shape.type) || doc.readOnly || isLocked(scene, id)) return;
    interaction.cancel();
    editor.start(textHost(shape));
  }

  const nudge = (dx: number, dy: number) => {
    const units = outermost(scene, state.selection)
      .map((id) => scene.get(id))
      .filter((s): s is Shape => s !== undefined);
    if (units.length === 0 || doc.readOnly || state.selectionLocked) return;
    const moving = new Set(withDescendants(scene, state.selection));
    const membership = reparentOnMove(scene, units, moving, dx, dy);
    // Consecutive nudges merge into one undo step, like a drag.
    transact(doc, scene, (tx) => {
      for (const id of movers(scene, state.selection)) {
        const shape = scene.get(id);
        if (!shape) continue;
        tx.update(id, {
          ...asDrawn(shape),
          ...translate(shape, dx, dy),
          ...detachUnless(shape, (target) => moving.has(target)),
        });
      }
      for (const [id, patch] of membership) tx.update(id, patch);
    });
  };

  const undo = () => {
    interaction.cancel();
    doc.undo();
  };
  const redo = () => {
    interaction.cancel();
    doc.redo();
  };

  /** Pans to shape `id` if any of it is off screen. */
  /** Glides to slide `index` of `order`. */
  const showSlide = (order: readonly ShapeId[], index: number) => {
    const id = order[index];
    const view = id === undefined ? null : slideView(scene, id);
    const camera = view && followCamera(view, state.viewport);
    setState({ ...state, presenting: { index, count: order.length } });
    if (!camera) return;
    stopFollowing();
    followTarget = camera;
    schedule();
  };

  /** The selected frame, if exactly that is selected: where Present starts. */
  const frameSelected = (): ShapeId | undefined => {
    const [only] = state.selection;
    return state.selection.length === 1 && only && scene.get(only)?.type === "frame"
      ? only
      : undefined;
  };

  const present = (from?: ShapeId) => {
    const order = presentationOrder(scene);
    if (order.length === 0) return;
    interaction.cancel();
    editor.stop();
    setTool("select");
    setSelection([]);
    showSlide(order, Math.max(0, from === undefined ? 0 : order.indexOf(from)));
  };

  const presentStep = (direction: 1 | -1) => {
    if (state.presenting === null) return;
    const order = presentationOrder(scene);
    if (order.length === 0) {
      stopPresenting();
      return;
    }
    const index = Math.min(order.length - 1, Math.max(0, state.presenting.index + direction));
    showSlide(order, index);
  };

  function stopPresenting() {
    if (state.presenting !== null) setState({ ...state, presenting: null });
  }

  const setHighlights = (ids: readonly ShapeId[]) => {
    highlights = ids;
    markDirty(overlay);
    schedule();
  };

  const reveal = (id: ShapeId) => {
    const shape = scene.get(id);
    if (!shape) return;
    setSelection([id]);
    const { width, height } = state.viewport;
    if (!(width > 0 && height > 0)) return;
    stopFollowing();
    const box = shapeBounds(shape);
    const fit = Math.min(
      (width * REVEAL_SHARE) / Math.max(1, box.maxX - box.minX),
      (height * REVEAL_SHARE) / Math.max(1, box.maxY - box.minY),
    );
    // Show all of it, but don't zoom in on a little note, or out of a readable size unless it's huge.
    const zoom = clampZoom(Math.min(fit, Math.max(state.camera.zoom, REVEAL_MIN_ZOOM)));
    const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    followTarget = centerOn(center, state.viewport, zoom);
    schedule();
  };

  const boundsOf = (id: ShapeId): Box | null => {
    const shape = scene.get(id);
    return shape ? shapeBounds(shape) : null;
  };

  const shapeAt = (point: Point): ShapeId | null =>
    scene.hit(screenToWorld(state.camera, point), SHAPE_AT_TOLERANCE / state.camera.zoom)?.id ??
    null;

  const bringIntoView = (id: ShapeId) => {
    const shape = scene.get(id);
    if (!shape) return;
    const box = shapeBounds(shape);
    const view = visibleBounds(state.camera, state.viewport);
    if (
      box.minX >= view.minX &&
      box.minY >= view.minY &&
      box.maxX <= view.maxX &&
      box.maxY <= view.maxY
    )
      return;
    const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    setCamera(centerOn(center, state.viewport, state.camera.zoom));
  };

  /**
   * Tab and Shift + Tab on the board step through shapes in reading order.
   * Past the last (or first) shape the selection clears and the browser
   * moves focus on as usual, so the keyboard never gets stuck on the board.
   */
  const stepSelection = (event: KeyboardEvent): boolean => {
    if (event.target !== container && event.target !== document.body) return false;
    const current = state.selection.at(event.shiftKey ? 0 : -1) ?? null;
    const next = nextInReadingOrder(scene, current, event.shiftKey ? -1 : 1);
    if (next === null) {
      setSelection([]);
      return false;
    }
    setSelection([next]);
    bringIntoView(next);
    if (document.activeElement !== container) container.focus({ preventScroll: true });
    return true;
  };

  const keyDown = (event: KeyboardEvent): boolean => {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === "Tab" && !mod && !event.altKey) {
      if (interaction.busy()) return false;
      return stepSelection(event);
    }
    if (event.key === "Escape") {
      if (state.presenting !== null) {
        stopPresenting();
        return true;
      }
      if (interaction.cancel()) return true;
      if (state.selection.length > 0) {
        setSelection([]);
        return true;
      }
      if (state.tool !== "select") {
        setTool("select");
        return true;
      }
      return false;
    }
    // Shortcuts would fight with a drag in progress.
    if (interaction.busy()) return false;

    // Presenting: the keys a clicker or a keyboard has for slides.
    if (state.presenting !== null && !mod && !event.altKey) {
      if (event.key === "Escape") stopPresenting();
      else if (["ArrowRight", "ArrowDown", "PageDown", "Enter"].includes(event.key)) presentStep(1);
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(event.key)) presentStep(-1);
      else return false;
      return true;
    }
    if (event.altKey && event.shiftKey && event.code === "KeyP" && !mod) {
      present(frameSelected());
      return true;
    }

    // Ctrl/⌘ + an arrow key grows a joined copy of the selected shape that way, as in Whimsical.
    const connectSide = CONNECT_KEYS[event.key];
    if (mod && !event.altKey && !event.shiftKey && connectSide && state.selection.length === 1) {
      const only = scene.get(state.selection[0] as ShapeId);
      if (!only || !canQuickConnect(only) || doc.readOnly) return false;
      connectSelection(connectSide);
      return true;
    }
    if (mod && !event.altKey) {
      if (key === "z") event.shiftKey ? redo() : undo();
      else if (key === "y") redo();
      else if (key === "a") selectAll();
      else if (key === "d") duplicateSelection();
      else if (key === "g") event.shiftKey ? ungroupSelection() : groupSelection();
      else if (
        (key === "b" || key === "i" || key === "u") &&
        !event.shiftKey &&
        state.selectionText
      )
        toggleTextStyle(key === "b" ? "bold" : key === "i" ? "italic" : "underline");
      else return false;
      return true;
    }
    // Shift + Alt + L, as in tldraw: Ctrl + L belongs to the browser.
    if (event.altKey && event.shiftKey && event.code === "KeyL" && !mod) {
      toggleLock();
      return true;
    }
    // Alt + a letter lines the selection up, as in Figma.
    if (event.altKey && !mod && state.selection.length > 0) {
      const edge = event.shiftKey ? undefined : ALIGN_KEYS[event.code];
      if (edge) {
        alignSelection(edge);
        return true;
      }
      if (event.shiftKey && event.code === "KeyH") distributeSelection("horizontal");
      else if (event.shiftKey && event.code === "KeyV") distributeSelection("vertical");
      else if (event.shiftKey && event.code === "KeyT") tidySelection();
      else return false;
      return true;
    }
    if (mod || event.altKey) return false;

    if (event.key === "Delete" || event.key === "Backspace") {
      if (state.selection.length === 0) return false;
      deleteSelection();
      return true;
    }
    if (event.key === "Enter" && !event.shiftKey && state.selection.length === 1) {
      const id = state.selection[0] as ShapeId;
      const type = scene.get(id)?.type;
      if (type === undefined || !holdsText(type)) return false;
      editText(id);
      return true;
    }
    if (event.code === "BracketRight") {
      reorderSelection(event.shiftKey ? "front" : "forward");
      return true;
    }
    if (event.code === "BracketLeft") {
      reorderSelection(event.shiftKey ? "back" : "backward");
      return true;
    }
    const step = event.shiftKey ? NUDGE.large : NUDGE.small;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const arrow = arrows[event.key];
    if (arrow && state.selection.length > 0) {
      nudge(...arrow);
      return true;
    }
    const tool = TOOL_KEYS[key];
    if (tool && !event.shiftKey && !event.repeat) {
      // R is for rectangles, whatever outline the shape tool last drew.
      if (tool === "rectangle") setShapeGeo("rectangle");
      else setTool(tool);
      return true;
    }
    return false;
  };

  /** Everything at the top level: what's in groups and frames comes with them. */
  const selectAll = () => setSelection(scene.childrenOf(null).filter((id) => !isLocked(scene, id)));

  // ResizeObserver doesn't fire when the window moves to a screen with a different
  // pixel ratio, so watch the ratio itself too.
  let pixelRatioQuery: MediaQueryList | null = null;
  const onPixelRatioChange = () => {
    resize();
    watchPixelRatio();
  };
  const watchPixelRatio = () => {
    pixelRatioQuery?.removeEventListener("change", onPixelRatioChange);
    pixelRatioQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    pixelRatioQuery.addEventListener("change", onPixelRatioChange);
  };

  const onColorSchemeChange = () => {
    theme = readTheme(container, isDark());
    overviewCache = null;
    redrawAll();
    // The minimap's colors follow the theme.
    setState({ ...state });
  };

  const observer = new ResizeObserver(resize);
  observer.observe(container);
  watchPixelRatio();
  systemDark.addEventListener("change", onColorSchemeChange);
  resize();

  const input: InputController = new InputController({
    container,
    getCamera: () => state.camera,
    setCamera,
    getViewport: () => state.viewport,
    zoomStep,
    resetZoom,
    primaryDragPans: () => state.tool === "hand",
    toolDown: (pointer) => {
      // A press on a reaction pill gives or takes back that reaction,
      // unless a selection handle or "+" is drawn over it.
      if (!interaction.onHandle(pointer) && pressPill(pointer.world)) {
        pillPress = pointer.pointerId;
        return true;
      }
      return interaction.pointerDown(pointer);
    },
    toolMove: (pointer) => {
      if (pillPress === null) interaction.pointerMove(pointer);
    },
    toolUp: (pointer) => {
      if (pillPress === pointer.pointerId) pillPress = null;
      else interaction.pointerUp(pointer);
    },
    toolHover: (pointer) => {
      overPill =
        canReact() &&
        !interaction.onHandle(pointer) &&
        pillAt(scene, pointer.world, state.camera.zoom) !== null;
      interaction.hover(pointer);
    },
    toolCancel: () => interaction.cancel(),
    doubleClick: (pointer) => interaction.doubleClick(pointer),
    keyDown,
    toolCursor: () => (overPill ? "pointer" : interaction.cursor()),
    pointerMoved,
  });

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setCamera,
    zoomIn: () => zoomStep(1),
    zoomOut: () => zoomStep(-1),
    resetZoom,
    setTool,
    select: setSelection,
    selectAll,
    deleteSelection,
    duplicateSelection,
    setSelectionColor,
    toggleLock,
    setLineStyle,
    setShapeGeo,
    setOutlineStyle,
    setTextStyle,
    toggleTextStyle,
    reorderSelection,
    alignSelection,
    distributeSelection,
    tidySelection,
    groupSelection,
    ungroupSelection,
    copySelection,
    cutSelection,
    paste,
    pasteText,
    insertTemplate,
    templatePreview,
    connectSelection,
    insertImage,
    toggleReaction,
    editText,
    present,
    presentStep,
    stopPresenting,
    search: (query) => searchShapes(scene, query),
    setHighlights,
    overview: () => (overviewCache ??= overviewOf(scene, theme.palette)),
    reveal,
    boundsOf,
    shapeAt,
    setPeers,
    follow,
    undo,
    redo,
    exportImage(format) {
      const input = {
        scene,
        ids: state.selection.length > 0 ? state.selection : null,
        palette: LIGHT_PALETTE,
        background: EXPORT_BACKGROUND,
        textLayout,
        stroke: (shape: Shape) => strokes.get(shape),
        image: imageOf,
      };
      if (format === "png") return exportPng(input);
      return exportSvgWithFonts(input, (use) => embeddedFontCss(use)).then((svg) =>
        svg === null ? null : new Blob([svg], { type: "image/svg+xml" }),
      );
    },
    setColorScheme(scheme) {
      colorScheme = scheme;
      onColorSchemeChange();
    },
    invalidate: redrawAll,
    destroy() {
      interaction.cancel();
      editor.stop();
      input.destroy();
      unsubscribeDoc();
      shapeList.destroy();
      images.destroy();
      container.removeEventListener("pointerdown", focusBoard);
      observer.disconnect();
      pixelRatioQuery?.removeEventListener("change", onPixelRatioChange);
      systemDark.removeEventListener("change", onColorSchemeChange);
      document.fonts?.removeEventListener("loadingdone", fontsLoaded);
      if (frame !== null) cancelAnimationFrame(frame);
      for (const layer of layers) layer.destroy();
      listeners.clear();
    },
  };
}

/** An arrow pointer, tip at the origin, in CSS pixels. */
const POINTER_ARROW: readonly [number, number][] = [
  [0, 0],
  [0, 17],
  [4.6, 12.9],
  [7.6, 19.6],
  [10.6, 18.3],
  [7.7, 11.8],
  [13.6, 11.8],
];

/** Someone else's pointer, with their name beside it. */
function drawCursor(ctx: CanvasRenderingContext2D, at: Point, peer: RemotePeer): void {
  ctx.save();
  ctx.translate(Math.round(at.x), Math.round(at.y));
  ctx.beginPath();
  for (const [x, y] of POINTER_ARROW) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = peer.color;
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.stroke();

  const name =
    peer.name.length > MAX_LABEL_CHARS ? `${peer.name.slice(0, MAX_LABEL_CHARS - 1)}…` : peer.name;
  if (name) {
    ctx.font = "500 12px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    const width = ctx.measureText(name).width + 12;
    ctx.beginPath();
    ctx.roundRect(12, 18, width, 20, 6);
    ctx.fillStyle = peer.color;
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(name, 18, 28);
  }
  ctx.restore();
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function readTheme(container: HTMLElement, dark: boolean): Theme {
  const style = getComputedStyle(container);
  return {
    gridDot: style.getPropertyValue("--grid-dot").trim() || DEFAULT_GRID_DOT,
    palette: dark ? DARK_PALETTE : LIGHT_PALETTE,
  };
}
