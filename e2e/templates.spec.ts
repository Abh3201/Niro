import { expect, test } from "@playwright/test";
import { drawRectangle, expectStatus, openBoard } from "./helpers";

test.beforeEach(async ({ page }) => {
  await openBoard(page);
});

test("an empty board offers templates; one goes in as one undo step", async ({ page }) => {
  const hint = page.getByTestId("start-template");
  await expect(hint).toBeVisible();
  await hint.click();
  const dialog = page.getByTestId("templates-dialog");
  await expect(dialog).toBeVisible();
  // Every card has a picture of its template.
  await expect(dialog.locator(".template-preview img").first()).toBeVisible();

  // Filtered to diagrams: the flowchart is there, the kanban isn't.
  await dialog.getByRole("button", { name: "Diagram", exact: true }).click();
  await expect(page.getByTestId("template-flowchart")).toBeVisible();
  await expect(page.getByTestId("template-kanban")).toHaveCount(0);
  await dialog.getByRole("button", { name: "All", exact: true }).click();

  // The kanban: a title, three columns and five cards in them. The title
  // and the columns are selected; the cards come with their columns.
  await page.getByTestId("template-kanban").click();
  await expect(dialog).toBeHidden();
  await expectStatus(page, 9, 4);
  await expect(hint).toBeHidden();
  await expect(page.getByTestId("tool-select")).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("ControlOrMeta+z");
  await expectStatus(page, 0, 0);
  await expect(hint).toBeVisible();
});

test("the toolbar opens templates on a board with shapes, and Esc closes them", async ({
  page,
}) => {
  await drawRectangle(page, { x: 560, y: 300 }, { x: 720, y: 420 });
  await expect(page.getByTestId("start-template")).toBeHidden();
  await page.getByTestId("templates").click();
  const dialog = page.getByTestId("templates-dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expectStatus(page, 1, 1);

  // A flowchart: six boxes, six arrows and two labels, beside the rectangle.
  await page.getByTestId("templates").click();
  await page.getByTestId("template-flowchart").click();
  await expectStatus(page, 15, 14);
});
