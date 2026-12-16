import { expect, test } from "@playwright/test";
import { BLUE, drawRectangle, expectPixel, expectStatus, openBoard, TRANSPARENT } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openBoard(page);
});

test("align the selection from the menu and with Alt keys, then undo", async ({ page }) => {
  await drawRectangle(page, { x: 300, y: 200 }, { x: 400, y: 260 });
  await drawRectangle(page, { x: 500, y: 320 }, { x: 650, y: 400 });
  await page.keyboard.press("Control+a");
  await expectStatus(page, 2, 2);

  await page.getByTestId("arrange-menu").click();
  // Two shapes can't be spaced evenly: that takes three.
  await expect(page.getByTestId("arrange-horizontal")).toBeDisabled();
  await page.getByTestId("arrange-left").click();
  // The second rectangle's left edge moves to the first's, 300.
  await expectPixel(page, 310, 360, BLUE);
  await expectPixel(page, 600, 360, TRANSPARENT);

  // Alt + W: tops line up at 200, so the second now covers 200 to 280.
  await page.keyboard.press("Alt+w");
  await expectPixel(page, 440, 270, BLUE);
  await expectPixel(page, 440, 380, TRANSPARENT);

  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expectPixel(page, 600, 360, BLUE);
  await expectPixel(page, 310, 360, TRANSPARENT);
});

test("space three shapes evenly, and tidy them into a grid", async ({ page }) => {
  await drawRectangle(page, { x: 200, y: 200 }, { x: 260, y: 260 });
  await drawRectangle(page, { x: 300, y: 200 }, { x: 360, y: 260 });
  await drawRectangle(page, { x: 640, y: 200 }, { x: 700, y: 260 });
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Alt+Shift+h");
  // Span 200..700 with 180 of shapes: gaps of 160, so the middle one is at 420..480.
  await expectPixel(page, 450, 230, BLUE);
  await expectPixel(page, 330, 230, TRANSPARENT);

  await page.getByTestId("arrange-menu").click();
  await page.getByTestId("arrange-tidy").click();
  // Two columns, 24 apart: 200..260 and 284..344 on top, the third under the first.
  await expectPixel(page, 314, 230, BLUE);
  await expectPixel(page, 230, 314, BLUE);
  await expectPixel(page, 450, 230, TRANSPARENT);
});
