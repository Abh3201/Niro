import { expect, test } from "@playwright/test";
import { drag, expectPixel, expectStatus, openBoard, STICKY_YELLOW } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openBoard(page);
});

test("a + beside a note adds a joined copy to write on; Ctrl+arrow does too", async ({ page }) => {
  // A note 200 wide centered at (400, 300); its right + is 46 px out from its right side.
  await page.keyboard.press("n");
  await page.mouse.click(400, 300);
  await page.keyboard.press("Escape");
  await expectStatus(page, 1, 1);

  await page.mouse.click(546, 300);
  // A copy 80 to the right, and an arrow to it; its text is being edited.
  await expectStatus(page, 3, 1);
  const editor = page.getByTestId("text-editor");
  await expect(editor).toBeFocused();
  await page.keyboard.type("Next");
  await page.keyboard.press("Escape");
  await expectPixel(page, 680, 220, STICKY_YELLOW);

  // Ctrl + down: another below the copy, in one undo step.
  await page.keyboard.press("ControlOrMeta+ArrowDown");
  await expectStatus(page, 5, 1);
  await expect(editor).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+z");
  await expectStatus(page, 3, 0);

  // Dragging a + draws an arrow from the note instead.
  await page.mouse.click(400, 300);
  await expectStatus(page, 3, 1);
  await drag(page, { x: 400, y: 154 }, { x: 400, y: 60 });
  await expectStatus(page, 4, 1);
});

test("a locked note gets no +, and Ctrl+arrow leaves it alone", async ({ page }) => {
  await page.keyboard.press("n");
  await page.mouse.click(400, 300);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+Alt+l");
  await page.keyboard.press("ControlOrMeta+ArrowRight");
  await expectStatus(page, 1, 1);
  // Where the + would be is empty board: a click there clears the selection.
  await page.mouse.click(546, 300);
  await expectStatus(page, 1, 0);
});
