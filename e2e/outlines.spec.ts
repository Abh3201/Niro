import { expect, test } from "@playwright/test";
import {
  BLUE,
  drag,
  expectPixel,
  expectStatus,
  inkPixels,
  openBoard,
  TRANSPARENT,
} from "./helpers";

test.beforeEach(async ({ page }) => {
  await openBoard(page);
});

/** Picks an outline from the toolbar's shapes menu and drags one out from (300, 200) to (500, 350). */
async function drawOutline(page: import("@playwright/test").Page, geo: string) {
  await page.getByTestId("tool-shapes").click();
  await page.getByTestId(`pick-shape-${geo}`).click();
  await expect(page.getByTestId("tool-shapes")).toHaveClass(/active/);
  await drag(page, { x: 300, y: 200 }, { x: 500, y: 350 });
  await expect(page.getByTestId("tool-select")).toHaveAttribute("aria-pressed", "true");
}

test("draw a diamond from the shapes menu, then change its outline and fill", async ({ page }) => {
  await drawOutline(page, "diamond");
  await expectStatus(page, 1, 1);
  // Filled in the middle, empty in the corners of its box.
  await expectPixel(page, 400, 275, BLUE);
  await expectPixel(page, 310, 210, TRANSPARENT);
  await expect(page.getByTestId("outline-menu")).toHaveAccessibleName("Shape: Diamond");

  // Edge only: the middle shows the board, the edge stays.
  await page.getByTestId("fill-none").click();
  await expectPixel(page, 400, 275, TRANSPARENT);
  await expectPixel(page, 300, 275, BLUE);
  await expect(page.getByTestId("fill-none")).toHaveAttribute("aria-pressed", "true");

  // A rectangle again, solid: the corners fill in.
  await page.getByTestId("outline-menu").click();
  await page.getByTestId("outline-rectangle").click();
  await page.getByTestId("fill-solid").click();
  await expectPixel(page, 310, 210, BLUE);

  // Undo steps back through the changes.
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expectPixel(page, 310, 210, TRANSPARENT);
  await expectPixel(page, 400, 275, TRANSPARENT);
});

test("R goes back to plain rectangles after another outline", async ({ page }) => {
  await drawOutline(page, "triangle");
  await expectPixel(page, 310, 210, TRANSPARENT);
  await page.keyboard.press("r");
  await expect(page.getByTestId("tool-rectangle")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("tool-shapes")).not.toHaveClass(/active/);
  await drag(page, { x: 600, y: 200 }, { x: 800, y: 350 });
  await expectPixel(page, 610, 210, BLUE);
  await expectStatus(page, 2, 1);
});

test("an arrow drawn to a diamond ends at its edge, not its box", async ({ page }) => {
  await drawOutline(page, "diamond");
  await page.keyboard.press("a");
  // Aimed at the middle from up and to the left. At a box the arrow would
  // stop at its top-left corner region (about 293, 221); at the diamond it
  // goes on to its slanted edge (about 333, 241), across empty board.
  await drag(page, { x: 200, y: 175 }, { x: 400, y: 275 });
  await expectStatus(page, 2, 1);
  await expect
    .poll(() => inkPixels(page, { x: 314, y: 230, width: 8, height: 8 }))
    .toBeGreaterThan(0);
});
