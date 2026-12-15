# 0007: An R-tree for what's on screen, less detail when zoomed out, and frame times as a trend

- Status: accepted
- Date: 2026-10-18
- Code: [`packages/engine/src/scene.ts`](../../packages/engine/src/scene.ts), [`packages/engine/src/render.ts`](../../packages/engine/src/render.ts), [`packages/engine/src/text.ts`](../../packages/engine/src/text.ts), [`apps/bench`](../../apps/bench)

## Decision

- **The scene keeps every shape's drawn box in an R-tree** ([rbush](https://github.com/mourner/rbush) 4.0.1, MIT). Drawing asks it for the shapes overlapping the view; hit testing and marquee selection ask it for the shapes near the pointer or inside the box. Answers come back in draw order, using each shape's place in that order.
- **A shape's drawn box is worked out by the code that draws it** (`drawnExtent` in `render.ts`): the outline, plus line caps and arrowheads, the pen's width, a sticky note's shadow, and text that can reach past the outline (a frame's name, a text shape's lines). The scene takes it as an option, so the index never leaves out something that's drawn.
- **Less detail when zoomed out**, by size on screen: a sticky note under 16 CSS pixels has no shadow; text under 2.5 pixels isn't drawn, and under 4 pixels it's drawn as grey bars (this was already there). Upright shapes are drawn without moving the canvas to each one.
- **Text layouts are kept per shape**, however many shapes there are.
- **Frame times are measured in CI and never fail the build.** `pnpm bench` times seven scenarios on a seeded 10,000-shape board and writes the numbers to the job summary and a `bench-results.json` artifact.

## Why

Measured on the benchmark board (10,000 shapes; 1440 × 900 at 2× pixels; headless Chromium drawing in software, so slower than a laptop with a GPU). Milliseconds per frame, median, including the time the canvas takes to finish drawing:

| Scenario | Before | After |
|---|---|---|
| Pan at 100% | 146 | 5.4 |
| Pan at 25% | 185 | 9.7 |
| Pan fully zoomed out (5%) | 141 | 20.3 |
| Zoom from 5% to 100% and back | 165 | 9.2 |
| Move a note (a collaborator's edit) | 158 | 8.5 |
| Add a note | 164 | 19.6 |

- **Before, every frame drew every shape**, and every frame laid out text again: the layout cache held 5,000 entries and was emptied whenever it filled, so a board with more texts than that measured all of them on every frame. The profile showed text measuring at about a third of the time.
- **An R-tree, not a grid.** Shapes on a whiteboard range from a 10-unit dot to a 5,000-unit frame, and boards have no fixed size; a uniform grid needs a cell size that suits both. rbush handles any sizes, updates one shape at a time (a drag moves a few shapes per frame), and loads a whole board in one go when it opens.
- **The order comes from the scene, not the tree.** Draw order depends on the tree of groups and frames and on fractional indexes; keeping it in one place (the scene's ordered list) and marking which entries the R-tree found keeps the two from disagreeing.
- **No threshold in CI.** GitHub's shared runners draw in software and vary from run to run; a threshold tight enough to catch a regression would fail on noise. The numbers are kept for comparing runs instead.

## What this gives up

- **Every change to the tree** (adding or removing a shape, changing frames) still rebuilds the tree of groups and frames and places every shape: about 12 ms of script on 10,000 shapes. Fine for edits arriving one at a time; a burst of thousands at once (a paste) is one rebuild per transaction, so it's still one rebuild.
- **Fully zoomed out, every shape is still drawn**, as a rectangle or an ellipse: 4,500 shapes on screen cost about 20 ms in software, likely much less with a GPU. Caching the zoomed-out board as one image, or drawing with WebGL (lab L8), would go further.
- **No bitmap cache for text.** Text is laid out once but drawn with `fillText` every frame. At 25%, where text is readable and many notes are on screen, that's most of the time left.
- **Benchmarks run in software rendering**, here and in CI. They show trends and relative gains; absolute numbers on real hardware will be lower.

## Alternatives considered

- **Flatbush** (static R-tree, faster to query): must be rebuilt whenever anything moves, which a drag does every frame.
- **Scanning every shape's box without a tree**: fast enough for drawing (10,000 box checks should take well under a millisecond; not measured), but hit testing would still check every shape's exact outline under the pointer. The R-tree serves both.
- **A hard frame-time gate in CI**: rejected for noise, above.

## Addendum (December 2026): draw only what changed

Two of the gaps above are closed: the shapes canvas is no longer drawn whole on every frame, and adding or removing a shape no longer rebuilds the tree.

**The shapes layer keeps its last picture** (`packages/engine/src/shape-layer.ts`). Each frame it plans the least drawing that brings the canvas up to date:

- **A pan** moves the last picture over and draws only the strips it uncovered. The camera's shift is rounded to whole device pixels, so the picture moves without resampling; it is then at most half a device pixel from the exact camera, which can't be seen.
- **An edit** draws again only where changed shapes were and are. The scene records each shape's old and new drawn box whenever a shape is drawn differently (`Scene.takeDamage`), arrows and groups that follow it included. Those boxes are cleared, clipped to, and every shape overlapping them is drawn again in order.
- **A zoom, a resize, a theme or font change**, or changes covering more than half the screen, draw everything, as before.
- **Two canvases take turns.** Drawing a canvas onto itself makes the browser copy it aside first: 10.7 ms against 3.6 ms for copying into a second canvas (2880 × 1800, Chromium's software renderer). A pan draws the shown canvas, moved, into the hidden one and swaps them. The second canvas is only given its full size at the first pan.

**The tree is changed in place** when a shape is added or removed and nothing names it as its parent, or when a shape changes order among its siblings: it's put into or taken out of its parent's children and the draw order, and only it and what depends on it are placed. A shape changing parent, a shape that others name as parent, or a batch of more than 256 changes still builds everything again.

| Scenario (ms per frame, median) | Before | After |
|---|---|---|
| Pan at 100% | 6.3 | 4.5 |
| Pan at 25% | 13.6 | 6.6 |
| Pan fully zoomed out (5%) | 30.4 | 4.3 |
| Zoom from 5% to 100% and back | 12.0 | 11.7 |
| Move a note at 25% | 14.1 | 1.4 |
| Add a note at 25% | 25.7 | 1.5 |

How it's checked:

- **Pixels.** The benchmark's second test pans and edits at random (moves, turns, colors, deletions, reorders, reactions, text, additions) at four zooms, then compares the canvas with drawing it all again. Two full drawings of the board a few pixels apart already differ slightly on edges and letters, because the browser maps points in single-precision floats and an edge or a letter landing near the middle of a pixel can round either way. So the test counts differences inside flat areas, where a missing or left-behind shape shows, and must find none. Breaking the old-box damage on purpose makes it find tens of thousands.
- **Letters** are now placed by moving the context to them rather than passing their position: the context keeps its transform in doubles, while positions divided by a small font scale became large numbers rounded to floats, putting letters a pixel to either side depending on where the board was when drawn.
- **The tree.** A property test makes random additions (into groups, frames, notes and shapes that can't hold others), deletions, reorders, changes of frame and pasted groups, and checks the scene ends up equal to one built from scratch.

Tried and dropped: **stretching the last picture while a zoom gesture goes on** (as map apps do), drawing it sharp once the zoom rests. In software rendering, stretching a 2880 × 1800 picture cost more than drawing the shapes: the zoom row went from 12 to 24.7 ms with smoothing, 13.7 without. It may well pay off on a GPU, but nothing here can measure that, so it isn't in.

What's still open: zooming draws every shape on every frame (the zoom row above); the copy of the picture on each pan is the floor for panning in software (about 3.6 ms here, far less with a GPU); and `drawnExtent` must still cover everything a shape draws, now for edits as well as culling: a shape drawn outside it would leave marks behind until the next full drawing.
