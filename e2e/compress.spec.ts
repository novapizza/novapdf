// Compress PDF (v0.5.0): Commands › Compress PDF… saves a much smaller copy that
// still opens, with its text.
import { mkdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { FIXTURES, WORK_DIR } from "./paths";
import { docTab, expect, launchApp, pageField, pickTool, showView, test, toast } from "./app";
// @ts-expect-error plain .mjs helper without types
import { PHOTO } from "./fixtures/make-pdfs.mjs";

const saved = (() => {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `compressed-${Date.now()}.pdf`);
})();

test.use({ appOptions: { grants: [FIXTURES.photo], saveTo: saved } });

/** Opens Commands, searches and runs the first match with Enter. */
async function command(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  await page.getByRole("textbox", { name: "Search commands" }).fill(text);
  await expect(page.getByRole("option").first()).toContainText(text, { ignoreCase: true });
  await page.keyboard.press("Enter");
}

test("Compress PDF saves a much smaller copy that still opens, with its text", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.photo]);
  await expect(pageField(page)).toHaveAttribute("data-tip", /of 1\b/);

  await command(page, "Compress PDF");
  const dialog = page.getByRole("dialog", { name: "Compress PDF" });
  await expect(dialog.getByRole("radio", { name: /Balanced/ })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "Compress and save…" }).click();

  // The fixture's picture is about 300 ppi; Balanced keeps 150, as JPEG.
  const done = toast(page, `Saved to ${basename(dirname(saved))}`);
  await expect(done).toBeVisible({ timeout: 30_000 });
  await expect(done).toContainText(/3\.2 MB → .*% smaller\)/);
  const before = statSync(FIXTURES.photo).size;
  const after = statSync(saved).size;
  expect(after * 5).toBeLessThan(before);

  const fresh = await launchApp({ grants: [saved] });
  try {
    await fresh.drop([saved]);
    await expect(docTab(fresh.page, basename(saved))).toBeVisible();
    // The text is still text: the Pointer opens the heading as a paragraph.
    await showView(fresh.page, "Edit");
    await pickTool(fresh.page, "Pointer");
    // The outline doesn't take presses: the click lands on the page's text, as a
    // real one does (forced, or Playwright waits for the outline to take it).
    await fresh.page.locator('.page-surface[data-page="1"] .ov-para').first().click({ force: true });
    await expect(fresh.page.locator("textarea.inline-editor")).toHaveValue(PHOTO.heading);
  } finally {
    await fresh.close();
  }
});
