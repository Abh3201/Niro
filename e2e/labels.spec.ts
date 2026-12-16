import { expect, test } from "@playwright/test";
import { drag, drawRectangle, expectStatus, inkPixels, openBoard } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openBoard(page);
});

test("double-clicking a line writes a label on it, over a gap in the line", async ({ page }) => {
  await page.keyboard.press("l");
  await drag(page, { x: 300, y: 300 }, { x: 700, y: 300 });
  await expectStatus(page, 1, 1);
  const row = { x: 300, y: 299, width: 400, height: 2 };
  const above = { x: 460, y: 284, width: 80, height: 12 };
  const lineInk = await inkPixels(page, row);
  expect(lineInk).toBeGreaterThan(300);
  expect(await inkPixels(page, above)).toBe(0);

  await page.mouse.dblclick(500, 300);
  const editor = page.getByTestId("text-editor");
  await expect(editor).toBeFocused();
  await page.keyboard.type("Yes");
  await page.keyboard.press("Escape");
  await expectStatus(page, 1, 1);

  // The words sit across the line's middle; a patch of board behind them cuts the line there.
  await expect.poll(() => inkPixels(page, above)).toBeGreaterThan(5);
  await expect.poll(() => inkPixels(page, row)).toBeLessThan(lineInk - 10);

  // Clicking the label selects the line.
  await page.mouse.click(200, 500);
  await expectStatus(page, 1, 0);
  await page.mouse.click(500, 290);
  await expectStatus(page, 1, 1);
});

test("an arrow can curve", async ({ page }) => {
  await drawRectangle(page, { x: 200, y: 200 }, { x: 300, y: 300 });
  await drawRectangle(page, { x: 500, y: 400 }, { x: 600, y: 500 });
  await page.keyboard.press("a");
  await drag(page, { x: 250, y: 250 }, { x: 550, y: 450 });
  await expectStatus(page, 3, 1);

  // Straight, it leaves the first box's corner heading down and right; curved, it leaves its right side level.
  const besideRightSide = { x: 320, y: 244, width: 12, height: 14 };
  expect(await inkPixels(page, besideRightSide)).toBe(0);
  await page.getByTestId("route-curve").click();
  await expect(page.getByTestId("route-curve")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => inkPixels(page, besideRightSide)).toBeGreaterThan(0);

  // The next arrow drawn curves too.
  await drawRectangle(page, { x: 200, y: 500 }, { x: 300, y: 600 });
  await page.keyboard.press("a");
  await drag(page, { x: 250, y: 550 }, { x: 550, y: 450 });
  await expectStatus(page, 5, 1);
  await expect(page.getByTestId("route-curve")).toHaveAttribute("aria-pressed", "true");
});
