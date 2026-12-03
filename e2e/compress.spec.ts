import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, WORK_DIR } from "./paths";
import { expect, launchApp, showView, statusBar, test, toast } from "./app";
// @ts-expect-error plain .mjs helper without types
import { PHOTO } from "./fixtures/make-pdfs.mjs";

const saved = (() => {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `compressed-${Date.now()}.pdf`);
})();

test.use({ appOptions: { grants: [FIXTURES.photo], saveTo: saved } });

test("compress saves a much smaller copy that still opens, with its text", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.photo]);
  await expect(statusBar(page)).toContainText("of 1");
  await showView(page, "Read");

  await page.getByRole("button", { name: /^Compress$/ }).click();
  const dialog = page.getByRole("dialog", { name: "Compress PDF" });
  await expect(dialog.getByRole("radio", { name: /Balanced/ })).toBeChecked();
  await dialog.getByRole("button", { name: /Compress and save/ }).click();

  // The fixture's picture is about 300 ppi; Balanced keeps 150, as JPEG.
  await expect(toast(page, /% smaller\)/)).toBeVisible({ timeout: 30_000 });
  await expect(toast(page, `Saved ${saved}: 3.2 MB → `)).toBeVisible();
  const before = statSync(FIXTURES.photo).size;
  const after = statSync(saved).size;
  expect(after * 5).toBeLessThan(before);

  const fresh = await launchApp({ grants: [saved] });
  try {
    await fresh.drop([saved]);
    await expect(statusBar(fresh.page)).toContainText("of 1");
    // The text is still text: the editor finds the heading as a paragraph.
    await showView(fresh.page, "Edit");
    const para = fresh.page.locator('.page-surface[data-page="1"] .ov-para').first();
    await para.click();
    await expect(fresh.page.locator("textarea.inline-editor")).toHaveValue(PHOTO.heading);
  } finally {
    await fresh.close();
  }
});
