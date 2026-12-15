# 0016: Shape outlines and fills are fields on rectangles and ellipses

- Status: accepted
- Date: 2026-12-15
- Code: [`packages/engine/src/geo.ts`](../../packages/engine/src/geo.ts), [`packages/doc/src/shape.ts`](../../packages/doc/src/shape.ts), [`packages/engine/src/render.ts`](../../packages/engine/src/render.ts)

## Decision

- Rectangles and ellipses take an optional `geo`, one of 16 outlines (rectangle, rounded, ellipse, diamond, triangle, parallelogram, trapezoid, hexagon, octagon, star, cylinder, document, speech bubble, cloud, block arrow, cross), and an optional `fill`: `solid` (the default, as before), `light` (a tint of the color with an edge in it) or `none` (edge only). Each is stored only when it isn't the type's own. Board format version 11.
- **No new shape types.** A diamond is a rectangle with `geo: "diamond"`. The type keeps meaning what it always did (its default color, that it holds text, that arrows attach to it), and changing a shape's outline is an ordinary field update, so it merges, undoes and copies like a color change, and arrows attached to it stay attached.
- **One path per outline**, built from lines and cubic Béziers in the shape's own frame, scaled to fill its box exactly. The same path is drawn on the canvas, written into SVG exports, flattened into a polygon for hit testing and for where arrows touch the shape, and rendered as the toolbar's icons.
- Text goes in a box inside each outline (the largest box of the same proportions inside a diamond, above a cylinder's base, the arm of a cross), less the usual margin. A unit test checks that the box's corners are inside the outline at several proportions.

## Why

- New types would have touched every check of a shape's type (over 150 in the engine and the document model) and made "change this rectangle into a diamond" a delete and re-add, which detaches arrows and loses concurrent edits.
- Deriving drawing, hits and arrow ends from one path means they can't disagree: an arrow ends on the edge you see.

## What this gives up

- An ellipse can be switched to any outline (its type stays `ellipse`), so a shape's type no longer says what it looks like. Code that cares calls `geoOf(shape)`.
- Hit testing and arrow ends use the outline flattened to straight pieces (10 per curve): within a fraction of a unit at normal sizes.
- Elbow arrows still leave from the middle of a side of the shape's box, which for most outlines is a point on the outline (a diamond's corners, a triangle's tip) and for some (a star's sides) is a little off it.
- The minimap draws every shape as its box.
- **Older clients** (schema 10) draw every outline as the type's own and every fill as solid, and are held read-only after the version bump.
