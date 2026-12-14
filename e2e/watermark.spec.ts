import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { FIXTURES, WORK_DIR } from "./paths";
import { expect, launchApp, pageField, pickTool, showView, test, toast } from "./app";

const saved = (() => {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `watermarked-${Date.now()}.pdf`);
})();

test.use({ appOptions: { grants: [FIXTURES.sample, FIXTURES.specWatermark, FIXTURES.untaggedWatermark], saveTo: saved } });

/** Opens the Watermark dialog, which looks for watermarks in the file as it opens;
 *  with `text`, finds that text too (Find by text). */
async function scan(page: Page, text = "") {
  await page.getByRole("button", { name: /^Watermark$/ }).click();
  const dialog = page.getByRole("dialog", { name: "Watermark", exact: true });
  if (text) {
    await dialog.getByRole("button", { name: "Find by text" }).click();
    await dialog.getByRole("textbox", { name: "Text to find" }).fill(text);
    await dialog.getByRole("button", { name: "Find", exact: true }).click();
  }
  return dialog;
}

test("finds tagged watermarks, removes them, stamps a new one, and the saved file has only the new one", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);

  // The fixture tags "SAMPLE" as /Artifact /Watermark on every page. A background scan
  // puts a dot on the Watermark button.
  const badge = page.getByRole("img", { name: "3 found in this file" });
  await expect(badge).toBeVisible({ timeout: 10_000 });
  const studio = await scan(page);
  await expect(studio).toContainText("3 watermarks from other apps");
  await expect(studio.getByText("3 tagged (3 pages)", { exact: true })).toBeVisible();
  // Removing applies at once; the dialog stays open for the app's own watermark.
  await studio.getByRole("button", { name: "Remove 3" }).click();
  await expect(studio).toContainText("Removed 3 watermarks from other apps");
  await expect(badge).toBeHidden();

  // A preset from the text field's menu, the live PDFium preview, then apply.
  await studio.getByRole("button", { name: "Presets" }).click();
  await page.getByRole("menuitemradio", { name: "DRAFT" }).click();
  await expect(studio.getByRole("textbox", { name: "Watermark text" })).toHaveValue("DRAFT");
  const preview = studio.getByAltText("Watermark preview");
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(420);
  await studio.getByRole("button", { name: "Add watermark" }).click();
  await expect(page.getByRole("button", { name: /^Watermark$/ })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(page, `Saved to ${basename(dirname(saved))}`)).toBeVisible();

  const fresh = await launchApp({ grants: [saved] });
  try {
    await fresh.drop([saved]);
    await expect(pageField(fresh.page)).toHaveAttribute("data-tip", / of 3\b/);
    const d = await scan(fresh.page, "SAMPLE");
    // Only the new stamp is tagged; the old one is gone (no matching text either).
    await expect(d).toContainText("3 watermarks from other apps");
    await expect(d.getByText("3 tagged (3 pages)", { exact: true })).toBeVisible();
    // And it is the DRAFT stamp: the editor shows it as tagged watermark text.
    await d.getByRole("button", { name: "Cancel" }).click();
    await showView(fresh.page, "Edit");
    await pickTool(fresh.page, "Pointer");
    await fresh.page.locator('.page-surface[data-page="1"] .ov-loose').first().click();
    await expect(fresh.page.locator(".text-callout .quote")).toHaveText("DRAFT");
    await expect(fresh.page.locator(".text-callout").getByRole("heading", { name: "Watermark" })).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test("untagged watermark text can be found by its text", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  // Body text never matches: "the" appears on every page but is upright and opaque.
  const dialog = await scan(page, "the");
  await expect(dialog.getByText("3 tagged (3 pages)", { exact: true })).toBeVisible();
});

test("finds an untagged diagonal watermark that repeats across pages, and removes it", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.untaggedWatermark]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 2\b/);
  const badge = page.getByRole("img", { name: "2 found in this file" });
  await expect(badge).toBeVisible({ timeout: 10_000 });
  const dialog = await scan(page);
  await expect(dialog).toContainText("2 watermarks from other apps");
  await expect(dialog.getByText("2 in large text (2 pages)", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove 2" }).click();
  await expect(dialog).toContainText("Removed 2 watermarks from other apps");
  await expect(badge).toBeHidden();
  // Undo brings it back.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.keyboard.press("Control+z");
  await expect(badge).toBeVisible();
});

// /Artifact /Subtype is a *name* in the PDF spec (Acrobat writes /Watermark), which
// PDFium cannot read; the worker reads those tags from the page content instead.
test("finds watermarks tagged the way the PDF spec and Acrobat do", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.specWatermark]);
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 1\b/);
  const dialog = await scan(page);
  await expect(dialog).toContainText(/1 watermark from other apps\s*1 tagged \(1 page\)/, { timeout: 8_000 });
});
