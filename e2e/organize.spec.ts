import type { Page } from "@playwright/test";
import { basename } from "node:path";
import { FIXTURES } from "./paths";
import { type App, docBar, docTab, expect, pageBar, pageCards, pageField, deleteSelected, showView, test, toast, unsavedDot } from "./app";

test.use({ appOptions: { grants: [FIXTURES.sample, FIXTURES.second] } });

const thumb = (page: Page, n: number) => page.getByLabel(`Page ${n}`, { exact: true });

async function openOrganizer(app: App, files: string[], pages: number) {
  // The first file opens in a tab; the rest are merged into it.
  const [first, ...rest] = files;
  await app.drop([first]);
  await expect(docTab(app.page, basename(first))).toBeVisible();
  if (rest.length) {
    app.pick(rest);
    await app.page.keyboard.press("Control+Shift+O");
    await expect(toast(app.page, /^Merged /)).toBeVisible();
  }
  await expect(pageField(app.page)).toHaveAttribute("data-tip", new RegExp(` of ${pages}\\b`));
  await showView(app.page, "Organize");
  await expect(pageBar(app.page)).toBeVisible();
}

test("thumbnails are real renders; rotate, delete and undo", async ({ app }) => {
  const { page } = app;
  await openOrganizer(app, [FIXTURES.sample], 3);

  for (let n = 1; n <= 3; n++) {
    const img = thumb(page, n).locator("img");
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100);
  }

  // The reader's current page comes in selected; Shift-click extends the range.
  await expect(deleteSelected(page)).toHaveAccessibleName("Delete 1 page");
  await thumb(page, 2).click({ modifiers: ["Shift"] });
  await expect(deleteSelected(page)).toHaveAccessibleName("Delete 2 pages");

  await page.keyboard.press("r");
  await expect(page.getByRole("img", { name: "Rotated 90°" })).toHaveCount(2);
  await expect(unsavedDot(page)).toHaveCount(1);
  // Rotated thumbnails are re-rendered landscape.
  await expect(thumb(page, 1).getByText("Letter Landscape")).toBeVisible();

  await page.keyboard.press("Delete");
  await expect(pageCards(page)).toHaveCount(1);

  await page.keyboard.press("Control+z");
  await expect(pageCards(page)).toHaveCount(3);
  await page.keyboard.press("Control+z");
  await expect(page.getByRole("img", { name: "Rotated 90°" })).toHaveCount(0);
  await expect(unsavedDot(page)).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(page.getByRole("img", { name: "Rotated 90°" })).toHaveCount(2);
});

test("select all, deselect, and open a page in the editor", async ({ app }) => {
  const { page } = app;
  await openOrganizer(app, [FIXTURES.sample], 3);
  await page.keyboard.press("Control+a");
  await expect(deleteSelected(page)).toHaveAccessibleName("Delete 3 pages");
  await page.keyboard.press("Escape");
  await expect(deleteSelected(page)).toHaveCount(0);
  await thumb(page, 3).dblclick();
  await expect(docBar(page)).toBeVisible();
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 3 of 3\b/);
});

test("drag on empty space selects the pages it touches; a click on empty space deselects", async ({ app }) => {
  const { page } = app;
  await openOrganizer(app, [FIXTURES.sample], 3);
  await page.keyboard.press("Escape");
  await expect(deleteSelected(page)).toHaveCount(0);
  const one = (await thumb(page, 1).boundingBox())!;
  const two = (await thumb(page, 2).boundingBox())!;
  // From the grid's padding above and left of page 1 to the middle of page 2.
  await page.mouse.move(one.x - 8, one.y - 8);
  await page.mouse.down();
  await page.mouse.move(two.x + two.width / 2, two.y + two.height / 2, { steps: 8 });
  await expect(page.locator(".marquee")).toBeVisible();
  await page.mouse.up();
  await expect(deleteSelected(page)).toHaveAccessibleName("Delete 2 pages");
  await expect(page.locator(".marquee")).toHaveCount(0);
  // The bar acts on them; then a click on empty space clears the selection.
  await expect(pageBar(page).getByRole("button", { name: "Delete 2 pages" })).toBeEnabled();
  const grid = (await page.getByRole("listbox").boundingBox())!;
  await page.mouse.click(grid.x + grid.width - 12, grid.y + grid.height - 120);
  await expect(deleteSelected(page)).toHaveCount(0);
  await expect(pageBar(page).getByRole("button", { name: "Delete pages" })).toBeDisabled();
});

test("drag a page from the second file to the front", async ({ app }) => {
  const { page } = app;
  await openOrganizer(app, [FIXTURES.sample, FIXTURES.second], 5);
  await page.keyboard.press("Escape");
  await expect(thumb(page, 1).locator(".thumb-file")).toHaveText("sample.pdf");
  await expect(thumb(page, 5).locator(".thumb-file")).toHaveText("second.pdf");

  // dnd-kit starts a drag after 6 px of pointer movement.
  const from = (await thumb(page, 5).boundingBox())!;
  const to = (await thumb(page, 1).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x + to.width / 3, to.y + to.height / 2, { steps: 15 });
  await page.mouse.up();

  await expect(thumb(page, 1).locator(".thumb-file")).toHaveText("second.pdf");
  await expect(thumb(page, 1).getByText("A4 Portrait")).toBeVisible();
  await expect(thumb(page, 2).locator(".thumb-file")).toHaveText("sample.pdf");
  await page.keyboard.press("Control+z");
  await expect(thumb(page, 1).locator(".thumb-file")).toHaveText("sample.pdf");
});

test("command palette drives the organizer", async ({ app }) => {
  const { page } = app;
  await openOrganizer(app, [FIXTURES.sample], 3);
  await page.keyboard.press("Control+k");
  await page.getByRole("textbox", { name: "Search commands" }).fill("rotate selected pages left");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("img", { name: "Rotated 270°" })).toHaveCount(1);
});
