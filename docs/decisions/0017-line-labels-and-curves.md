# 0017: A line's label is its own text; curved arrows are a route

- Status: accepted
- Date: 2026-12-16
- Code: [`packages/engine/src/labels.ts`](../../packages/engine/src/labels.ts), [`packages/engine/src/curve.ts`](../../packages/engine/src/curve.ts), [`packages/engine/src/arrows.ts`](../../packages/engine/src/arrows.ts), [`packages/doc/src/shape.ts`](../../packages/doc/src/shape.ts)

## Decision

- **Lines and arrows hold text**, like boxes: the shape's own `Y.Text`, with the same formatting fields and runs (font, size, bold, italic, underline, strike, color, align). That text is the label. Board format version 12.
- The label is drawn **halfway along the line's path** (measured along an elbow's or curve's bends, not between its ends), upright, on a patch of board color so the line doesn't run through the words. It is as wide as its longest line, up to 240 units, then wraps. Size 18 unless one is set.
- To lay out, draw, hit-test and edit it, the engine stands a **text shape in for the label** (`labelShape`): the line's id and text, placed at the label. The text editor, layouts and rich-text code work on that unchanged; edits go to the line's text as for any shape.
- Clicking a label selects its line, and double-clicking it (or the line) edits the label. A label counts in the line's drawn extent, so it's culled and redrawn with the line.
- **Curved arrows are `route: "curve"`**, next to `straight` and `elbow`. The curve is a cubic Bézier that leaves each attached end from the middle of the side facing the other end, square to it (as an elbow does), and is flattened into 32 straight pieces when placed. Everything that works on a line's points (drawing, heads, hit tests, bounds, labels) works on curves with no special case.

## Why

- A label stored as a separate text shape, grouped or attached to the line, is what some tools do. It needs its own position kept in step with the line as either end's shape moves, breaks when one is deleted or copied without the other, and makes "select the arrow, delete it" leave a stray label. Text on the line has none of these problems, and the line already had a `Y.Text` slot (every shape has one), so collaborative editing, undo, copy and search come for free.
- Only one label per line, in the middle. Miro allows several labels anywhere along a connector; one centered label covers the common case ("yes"/"no" on a flowchart branch, a relationship name) without a new data structure.
- Flattening the curve once means hit tests and bounds stay exact for what's drawn, at the cost of 33 points per curved arrow, which is small next to a pen stroke.

## What this gives up

- One label per line, always at the middle; it can't be dragged along the line.
- The label's patch is the board color (or a frame's, which is the same): on top of another shape it hides a small piece of it.
- Curve handles can't be dragged: the bend comes from where the ends are.
- **Older clients** (schema 11) don't draw labels and draw curved arrows straight, and are held read-only after the version bump.
