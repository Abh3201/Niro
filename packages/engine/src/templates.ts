import {
  type ColorName,
  DEFAULT_COLOR,
  type Fill,
  type Geo,
  indexesAbove,
  type LineHead,
  type LineRoute,
  newShapeId,
  type Shape,
  type ShapeId,
} from "@niro/doc";
import { NEW_TEXT_FONT } from "./text";

/**
 * Ready-made boards to start from: a kanban, a retrospective, a flowchart
 * and so on. Each is a function that builds its shapes fresh (new ids every
 * time), laid out from the origin on the board, in the form a paste takes
 * (see `clipboard.ts`): board coordinates, shapes in frames pointing at
 * them with `parentId`, arrows at the shapes they join. The engine adds
 * them where the user is looking (`Engine.insertTemplate`).
 */

export type TemplateCategory = "Plan" | "Meet" | "Diagram" | "Strategy";

export interface Template {
  readonly id: string;
  readonly name: string;
  /** One line on what it's for. */
  readonly description: string;
  readonly category: TemplateCategory;
  build(): Shape[];
}

/** Text in a template's boxes: the same size in every box, unlike automatic sizes. */
const BOX_TEXT_SIZE = 20;

interface Common {
  color?: ColorName;
  parent?: ShapeId | null;
}

/** Collects a template's shapes, and gives each sibling a place in the draw order. */
class Board {
  readonly shapes: Shape[] = [];

  private add(
    shape: Omit<Shape, "id" | "index" | "rotation" | "points" | "from" | "to"> & Partial<Shape>,
  ): ShapeId {
    const id = newShapeId();
    this.shapes.push({
      rotation: 0,
      points: [],
      from: null,
      to: null,
      ...shape,
      id,
      index: "a0",
    } as Shape);
    return id;
  }

  /** A frame, named. */
  frame(name: string, x: number, y: number, w: number, h: number, o: Common = {}): ShapeId {
    return this.add({
      type: "frame",
      x,
      y,
      w,
      h,
      parentId: o.parent ?? null,
      color: o.color ?? DEFAULT_COLOR.frame,
      text: name,
    });
  }

  /** A sticky note, written in the handwriting font like a new one. */
  sticky(text: string, x: number, y: number, o: Common & { size?: number } = {}): ShapeId {
    const size = o.size ?? 160;
    return this.add({
      type: "sticky",
      x,
      y,
      w: size,
      h: size,
      parentId: o.parent ?? null,
      color: o.color ?? DEFAULT_COLOR.sticky,
      text,
      font: NEW_TEXT_FONT,
    });
  }

  /** A box with an outline and fill, holding `text`. */
  box(
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
    o: Common & { geo?: Geo; fill?: Fill; bold?: boolean; size?: number } = {},
  ): ShapeId {
    const geo = o.geo ?? "rectangle";
    return this.add({
      type: geo === "ellipse" ? "ellipse" : "rectangle",
      x,
      y,
      w,
      h,
      parentId: o.parent ?? null,
      color: o.color ?? "blue",
      text,
      ...(geo !== "ellipse" && geo !== "rectangle" && { geo }),
      ...(o.fill && o.fill !== "solid" && { fill: o.fill }),
      ...(o.bold && { bold: true }),
      fontSize: o.size ?? BOX_TEXT_SIZE,
    });
  }

  /**
   * A text shape: a heading when `size` is big. Its height is a guess; the
   * engine fits it to the text when the template goes in.
   */
  text(
    text: string,
    x: number,
    y: number,
    w: number,
    o: Common & { size?: number; bold?: boolean; align?: "left" | "center" | "right" } = {},
  ): ShapeId {
    const size = o.size ?? 24;
    return this.add({
      type: "text",
      x,
      y,
      w,
      h: size * 1.25,
      parentId: o.parent ?? null,
      color: o.color ?? DEFAULT_COLOR.text,
      text,
      fontSize: size,
      ...(o.bold && { bold: true }),
      ...(o.align && o.align !== "left" && { align: o.align }),
    });
  }

  /** An arrow from one shape to another; drawn between them, wherever they are. */
  arrow(
    from: ShapeId,
    to: ShapeId,
    o: Common & { route?: LineRoute; head?: LineHead } = {},
  ): ShapeId {
    const a = this.shapes.find((s) => s.id === from) as Shape;
    const b = this.shapes.find((s) => s.id === to) as Shape;
    const start = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
    const end = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    return this.add({
      type: "arrow",
      x: start.x,
      y: start.y,
      w: end.x - start.x,
      h: end.y - start.y,
      parentId: o.parent ?? null,
      color: o.color ?? DEFAULT_COLOR.arrow,
      text: "",
      from,
      to,
      ...(o.route === "elbow" && { route: "elbow" }),
      ...(o.head && o.head !== "end" && { head: o.head }),
    });
  }

  /** A line, or an arrow when `arrow`, between two points, attached to nothing. */
  line(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    o: Common & { arrow?: boolean } = {},
  ): ShapeId {
    const type = o.arrow ? "arrow" : "line";
    return this.add({
      type,
      x: x1,
      y: y1,
      w: x2 - x1,
      h: y2 - y1,
      parentId: o.parent ?? null,
      color: o.color ?? DEFAULT_COLOR[type],
      text: "",
    });
  }

  /** The shapes, each set of siblings in the order they were added. */
  done(): Shape[] {
    const byParent = new Map<ShapeId | null, Shape[]>();
    for (const shape of this.shapes)
      byParent.set(shape.parentId, [...(byParent.get(shape.parentId) ?? []), shape]);
    const index = new Map<ShapeId, string>();
    for (const siblings of byParent.values()) {
      const keys = indexesAbove([], siblings.length);
      siblings.forEach((s, i) => {
        index.set(s.id, keys[i] as string);
      });
    }
    return this.shapes.map((s) => ({ ...s, index: index.get(s.id) as string }));
  }
}

/** A row of frames `w` wide and `h` tall, `gap` apart, each with stickies in it. */
function columns(
  b: Board,
  titles: ReadonlyArray<{
    name: string;
    color?: ColorName;
    notes?: readonly string[];
    note?: ColorName;
  }>,
  w: number,
  h: number,
  gap = 40,
): ShapeId[] {
  return titles.map(({ name, color, notes = [], note }, i) => {
    const x = i * (w + gap);
    const frame = b.frame(name, x, 0, w, h, color ? { color } : {});
    const perRow = Math.max(1, Math.floor((w - 20) / 180));
    notes.forEach((text, j) => {
      b.sticky(text, x + 20 + (j % perRow) * 180, 20 + Math.floor(j / perRow) * 180, {
        parent: frame,
        ...(note && { color: note }),
      });
    });
    return frame;
  });
}

export const TEMPLATES: readonly Template[] = [
  {
    id: "kanban",
    name: "Kanban board",
    description: "To do, in progress and done columns, with cards to move along",
    category: "Plan",
    build() {
      const b = new Board();
      b.text("Kanban board", 0, -110, 800, { size: 48, bold: true });
      columns(
        b,
        [
          { name: "To do", notes: ["Write the brief", "Research", "Sketch ideas"], note: "yellow" },
          { name: "In progress", notes: ["Build the prototype"], note: "orange" },
          { name: "Done", notes: ["Kick-off meeting"], note: "green" },
        ],
        380,
        720,
      );
      return b.done();
    },
  },
  {
    id: "retrospective",
    name: "Retrospective",
    description: "Start, stop and keep doing: look back on a sprint together",
    category: "Meet",
    build() {
      const b = new Board();
      b.text("Retrospective", 0, -110, 800, { size: 48, bold: true });
      columns(
        b,
        [
          { name: "Start doing", color: "green", notes: ["Pair on reviews"], note: "green" },
          { name: "Stop doing", color: "red", notes: ["Meetings without an agenda"], note: "red" },
          { name: "Keep doing", color: "blue", notes: ["Friday demos"], note: "blue" },
        ],
        400,
        600,
      );
      b.text("Add a note for each thought, then vote on what to act on.", 0, 640, 1280, {
        size: 20,
        color: "grey",
      });
      return b.done();
    },
  },
  {
    id: "brainstorm",
    name: "Brainstorm",
    description: "A question in the middle and ideas all around it",
    category: "Meet",
    build() {
      const b = new Board();
      b.box("What should we build next?", 220, 260, 320, 180, {
        geo: "cloud",
        color: "violet",
        fill: "light",
        bold: true,
        size: 24,
      });
      const ring = [
        [0, 0],
        [300, -40],
        [600, 0],
        [-120, 260],
        [720, 260],
        [0, 520],
        [300, 560],
        [600, 520],
      ] as const;
      const colors: ColorName[] = ["yellow", "orange", "green", "blue"];
      ring.forEach(([x, y], i) => {
        b.sticky(i === 0 ? "Write an idea on each note" : "", x, y, {
          color: colors[i % 4] as ColorName,
        });
      });
      return b.done();
    },
  },
  {
    id: "flowchart",
    name: "Flowchart",
    description: "Start, steps, a decision and an end, joined by arrows",
    category: "Diagram",
    build() {
      const b = new Board();
      const start = b.box("Start", 210, 0, 180, 80, {
        geo: "ellipse",
        color: "green",
        fill: "light",
      });
      const input = b.box("Get the request", 190, 150, 220, 90, {
        geo: "parallelogram",
        color: "violet",
        fill: "light",
      });
      const step = b.box("Do the work", 200, 310, 200, 100, { geo: "rounded", fill: "light" });
      const check = b.box("Is it right?", 180, 480, 240, 150, {
        geo: "diamond",
        color: "yellow",
        fill: "light",
      });
      const fix = b.box("Fix it", 540, 310, 180, 100, {
        geo: "rounded",
        color: "orange",
        fill: "light",
      });
      const end = b.box("Done", 210, 710, 180, 80, { geo: "ellipse", color: "red", fill: "light" });
      b.arrow(start, input);
      b.arrow(input, step);
      b.arrow(step, check);
      b.arrow(check, end);
      b.arrow(check, fix, { route: "elbow" });
      b.arrow(fix, step);
      b.text("Yes", 310, 645, 60, { size: 18, color: "grey" });
      b.text("No", 470, 515, 60, { size: 18, color: "grey" });
      return b.done();
    },
  },
  {
    id: "mind-map",
    name: "Mind map",
    description: "One idea in the middle, branching out into topics",
    category: "Diagram",
    build() {
      const b = new Board();
      const center = b.box("Main idea", 400, 280, 220, 110, {
        geo: "rounded",
        color: "violet",
        bold: true,
        size: 26,
      });
      const branches = [
        { name: "Goals", x: 60, y: 80, color: "blue", leaves: ["Grow", "Learn"] },
        { name: "People", x: 760, y: 80, color: "green", leaves: ["Team", "Users"] },
        { name: "Risks", x: 60, y: 520, color: "orange", leaves: ["Time", "Cost"] },
        { name: "Ideas", x: 760, y: 520, color: "red", leaves: ["Quick wins", "Big bets"] },
      ] as const;
      for (const branch of branches) {
        const node = b.box(branch.name, branch.x, branch.y, 200, 80, {
          geo: "rounded",
          color: branch.color,
          fill: "light",
        });
        b.arrow(center, node, { head: "none", color: branch.color });
        const left = branch.x < 400;
        branch.leaves.forEach((leaf, i) => {
          const x = left ? branch.x - 220 : branch.x + 240;
          const y = branch.y - 50 + i * 120;
          const id = b.box(leaf, x, y, 180, 60, {
            geo: "rounded",
            color: branch.color,
            fill: "none",
            size: 18,
          });
          b.arrow(node, id, { head: "none", color: branch.color });
        });
      }
      return b.done();
    },
  },
  {
    id: "swot",
    name: "SWOT analysis",
    description: "Strengths, weaknesses, opportunities and threats",
    category: "Strategy",
    build() {
      const b = new Board();
      b.text("SWOT analysis", 0, -110, 840, { size: 48, bold: true });
      const cells = [
        { name: "Strengths", color: "green", x: 0, y: 0 },
        { name: "Weaknesses", color: "red", x: 440, y: 0 },
        { name: "Opportunities", color: "blue", x: 0, y: 400 },
        { name: "Threats", color: "orange", x: 440, y: 400 },
      ] as const;
      for (const cell of cells) {
        const frame = b.frame(cell.name, cell.x, cell.y, 400, 340, { color: cell.color });
        b.sticky("", cell.x + 20, cell.y + 20, { parent: frame, color: cell.color });
      }
      return b.done();
    },
  },
  {
    id: "eisenhower",
    name: "Priority matrix",
    description: "Sort tasks by urgent and important (Eisenhower)",
    category: "Plan",
    build() {
      const b = new Board();
      b.text("Urgent", 120, -60, 400, { size: 24, bold: true, align: "center" });
      b.text("Not urgent", 560, -60, 400, { size: 24, bold: true, align: "center" });
      b.text("Important", -160, 150, 140, { size: 24, bold: true, align: "right" });
      b.text("Not important", -200, 550, 180, { size: 24, bold: true, align: "right" });
      const cells = [
        { name: "Do first", color: "red", x: 120, y: 0 },
        { name: "Schedule", color: "blue", x: 560, y: 0 },
        { name: "Delegate", color: "yellow", x: 120, y: 400 },
        { name: "Drop", color: "grey", x: 560, y: 400 },
      ] as const;
      for (const cell of cells) b.frame(cell.name, cell.x, cell.y, 400, 340, { color: cell.color });
      return b.done();
    },
  },
  {
    id: "weekly",
    name: "Weekly planner",
    description: "A column for each working day, and a place for notes",
    category: "Plan",
    build() {
      const b = new Board();
      b.text("This week", 0, -110, 800, { size: 48, bold: true });
      columns(
        b,
        [
          { name: "Monday", notes: ["Plan the week"], note: "yellow" },
          { name: "Tuesday" },
          { name: "Wednesday" },
          { name: "Thursday" },
          { name: "Friday", notes: ["Review"], note: "green" },
        ],
        220,
        560,
        20,
      );
      b.frame("Notes", 0, 620, 1180, 200, { color: "yellow" });
      return b.done();
    },
  },
  {
    id: "journey",
    name: "Customer journey",
    description: "What customers do, think and feel at each stage",
    category: "Strategy",
    build() {
      const b = new Board();
      b.text("Customer journey", 0, -110, 900, { size: 48, bold: true });
      const stages = ["Discover", "Consider", "Buy", "Use", "Recommend"];
      const rows = ["Doing", "Thinking", "Feeling", "Pain points"];
      stages.forEach((stage, i) => {
        const x = 180 + i * 260;
        const frame = b.frame(stage, x, 0, 240, rows.length * 180 + 20, {
          color: i % 2 === 0 ? "blue" : "grey",
        });
        if (i === 0) b.sticky("Sees an ad", x + 40, 20, { parent: frame, color: "yellow" });
        if (i === 2)
          b.sticky("Too many steps", x + 40, 20 + 3 * 180, { parent: frame, color: "red" });
      });
      rows.forEach((row, j) => {
        b.text(row, 0, 80 + j * 180, 160, { size: 22, bold: true, align: "right" });
      });
      return b.done();
    },
  },
  {
    id: "lean-canvas",
    name: "Lean canvas",
    description: "A one-page business plan in nine boxes",
    category: "Strategy",
    build() {
      const b = new Board();
      b.text("Lean canvas", 0, -110, 900, { size: 48, bold: true });
      const w = 260;
      const g = 20;
      const top = 260;
      const v = 44;
      const col = (i: number) => i * (w + g);
      const cells: Array<[string, number, number, number, number, ColorName]> = [
        ["Problem", col(0), 0, w, top * 2 + v, "red"],
        ["Solution", col(1), 0, w, top, "green"],
        ["Key metrics", col(1), top + v, w, top, "grey"],
        ["Unique value proposition", col(2), 0, w, top * 2 + v, "violet"],
        ["Unfair advantage", col(3), 0, w, top, "grey"],
        ["Channels", col(3), top + v, w, top, "blue"],
        ["Customer segments", col(4), 0, w, top * 2 + v, "yellow"],
        ["Cost structure", 0, top * 2 + 2 * v, col(2) + w / 2 - g / 2, 220, "orange"],
        [
          "Revenue streams",
          col(2) + w / 2 + g / 2,
          top * 2 + 2 * v,
          col(2) + w / 2 - g / 2,
          220,
          "green",
        ],
      ];
      for (const [name, x, y, cw, ch, color] of cells) b.frame(name, x, y, cw, ch, { color });
      return b.done();
    },
  },
  {
    id: "org-chart",
    name: "Org chart",
    description: "Who works with whom, as a tree",
    category: "Diagram",
    build() {
      const b = new Board();
      const lead = b.box("Lead", 380, 0, 200, 90, {
        geo: "rounded",
        color: "violet",
        bold: true,
        size: 24,
      });
      const teams = ["Design", "Engineering", "Marketing"];
      teams.forEach((team, i) => {
        const x = i * 380;
        const head = b.box(team, x, 200, 200, 90, { geo: "rounded", color: "blue", fill: "light" });
        b.arrow(lead, head, { route: "elbow", head: "none" });
        for (let j = 0; j < 2; j++) {
          const member = b.box(`Person ${i * 2 + j + 1}`, x - 60 + j * 180, 400, 140, 80, {
            geo: "rounded",
            color: "grey",
            fill: "light",
            size: 18,
          });
          b.arrow(head, member, { route: "elbow", head: "none" });
        }
      });
      return b.done();
    },
  },
  {
    id: "roadmap",
    name: "Roadmap",
    description: "Four quarters along a timeline, with milestones",
    category: "Plan",
    build() {
      const b = new Board();
      b.text("Roadmap", 0, -110, 800, { size: 48, bold: true });
      const quarters = ["Q1", "Q2", "Q3", "Q4"];
      const notes = ["Research", "First release", "Grow", "Next big thing"];
      const colors: ColorName[] = ["yellow", "orange", "green", "blue"];
      quarters.forEach((q, i) => {
        const frame = b.frame(q, i * 340, 0, 320, 400, { color: i % 2 === 0 ? "grey" : "blue" });
        b.sticky(notes[i] as string, i * 340 + 80, 40, {
          parent: frame,
          color: colors[i] as ColorName,
        });
      });
      b.line(0, 460, 1300, 460, { arrow: true });
      return b.done();
    },
  },
  {
    id: "meeting",
    name: "Meeting notes",
    description: "Agenda, notes and action items for one meeting",
    category: "Meet",
    build() {
      const b = new Board();
      const frame = b.frame("Meeting notes", 0, 0, 760, 720);
      const p = { parent: frame };
      b.text("Agenda", 40, 30, 680, { ...p, size: 32, bold: true });
      b.text("1. Where we are\n2. What's blocking us\n3. Next steps", 40, 80, 680, {
        ...p,
        size: 22,
      });
      b.text("Notes", 40, 250, 680, { ...p, size: 32, bold: true });
      b.text("Write what was said here.", 40, 300, 680, { ...p, size: 22, color: "grey" });
      b.text("Action items", 40, 460, 680, { ...p, size: 32, bold: true });
      b.sticky("Who does what, by when", 40, 520, { ...p, size: 160, color: "orange" });
      return b.done();
    },
  },
];
