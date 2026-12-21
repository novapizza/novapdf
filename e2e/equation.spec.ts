// Equations: typed as LaTeX with the Equation tool, drawn on the page, saved, and
// opened again in a fresh app instance with their LaTeX to edit. An equation Word
// drew opens with LaTeX rebuilt from the page.
import type { Page } from "@playwright/test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { MATH } from "./fixtures/make-pdfs.mjs";
import { FIXTURES, WORK_DIR } from "./paths";
import { type App, docBar, expect, launchApp, pageField, pickTool, showView, test, toast, unsavedDot } from "./app";

function outPath(name: string) {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `${name}-${Date.now()}.pdf`);
}

const surface = (page: Page) => page.locator('.page-surface[data-page="1"]');
const latexBox = (page: Page) => page.getByRole("textbox", { name: "LaTeX" });

async function openInEdit(app: App, file: string) {
  await app.drop([file]);
  await expect(pageField(app.page)).toHaveAttribute("data-tip", / of 2\b/);
  await showView(app.page, "Edit");
  await pickTool(app.page, "Pointer");
  await expect(surface(app.page).locator(".ov-para").first()).toBeVisible();
}

/** Clicks the page at (x, y) in PDF points from its top-left. */
async function clickPage(page: Page, x: number, y: number) {
  const box = (await surface(page).boundingBox())!;
  const scale = box.width / 595;
  await page.mouse.click(box.x + x * scale, box.y + y * scale);
}

test.describe("equations", () => {
  const saved = outPath("equation");
  test.use({ appOptions: { grants: [FIXTURES.second], saveTo: saved } });

  test("inserts an equation from LaTeX, saves it, and edits it as LaTeX after reopening", async ({ app }) => {
    const { page } = app;
    await openInEdit(app, FIXTURES.second);
    await docBar(page).getByRole("button", { name: "Equation", exact: true }).click();
    await clickPage(page, 100, 200);
    await expect(latexBox(page)).toBeFocused();
    await latexBox(page).fill("\\frac{a}{b} + \\sqrt{x}");
    await expect(page.getByRole("img", { name: "Preview" })).toBeVisible();
    const img = surface(page).locator("img.page-image");
    const before = await img.getAttribute("src");
    await page.getByRole("button", { name: "Insert" }).click();
    await expect(latexBox(page)).toHaveCount(0);
    await expect(surface(page).locator(".ov-eq")).toHaveCount(1);
    // PDFium draws it into the page.
    await expect(img).not.toHaveAttribute("src", before!);
    await expect(unsavedDot(page)).toHaveCount(1);

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, /^Saved to/)).toBeVisible();

    const fresh = await launchApp({ grants: [saved] });
    try {
      await openInEdit(fresh, saved);
      const eq = surface(fresh.page).locator(".ov-eq");
      await expect(eq).toHaveCount(1);
      await eq.click();
      await expect(latexBox(fresh.page)).toHaveValue("\\frac{a}{b} + \\sqrt{x}");
      await expect(fresh.page.getByRole("button", { name: "Update" })).toBeEnabled();
    } finally {
      await fresh.close();
    }
  });
});

test.describe("mathematics in a paragraph", () => {
  const saved = outPath("inline-math");
  test.use({ appOptions: { grants: [FIXTURES.second], saveTo: saved } });

  test("LaTeX between dollars in a paragraph is drawn as mathematics, and saved", async ({ app }) => {
    const { page } = app;
    await openInEdit(app, FIXTURES.second);
    await surface(page).locator(".ov-para").first().click({ force: true });
    const editor = page.locator("textarea.inline-editor");
    await expect(editor).toBeFocused();
    const img = surface(page).locator("img.page-image");
    const before = await img.getAttribute("src");
    await editor.fill("The area is $\\pi r^2$ here.");
    await editor.press("Control+Enter");
    await expect(editor).toHaveCount(0);
    // The page is drawn again with the edit.
    await expect(img).not.toHaveAttribute("src", before!);
    // Opened again, the box still holds what was typed.
    await surface(page).locator(".ov-block").first().dblclick({ force: true });
    await expect(editor).toHaveValue("The area is $\\pi r^2$ here.");
    await editor.press("Escape");

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, /^Saved to/)).toBeVisible();

    // In the saved file the mathematics is outlines that carry their LaTeX, not the
    // characters typed.
    const fresh = await launchApp({ grants: [saved] });
    try {
      await openInEdit(fresh, saved);
      const eq = surface(fresh.page).locator(".ov-eq");
      await expect(eq).toHaveCount(1);
      await eq.click();
      await expect(latexBox(fresh.page)).toHaveValue("\\pi r^2");
    } finally {
      await fresh.close();
    }
  });
});

test.describe("equations Word drew", () => {
  const saved = outPath("word-equation");
  test.use({ appOptions: { grants: [FIXTURES.math], saveTo: saved } });

  test("opens with LaTeX rebuilt from the page, and an update replaces it", async ({ app }) => {
    test.skip(!existsSync(FIXTURES.math), "Cambria Math is not installed");
    const { page } = app;
    await openInEdit(app, FIXTURES.math);
    // The equation is not a paragraph: only the line of prose is.
    await expect(surface(page).locator(".ov-para")).toHaveCount(1);
    const eq = surface(page).locator(".ov-eq");
    await expect(eq).toHaveCount(1);
    await eq.click();
    await expect(latexBox(page)).toHaveValue(MATH.latex);
    await expect(page.getByText(/Read from the page/)).toBeVisible();

    await latexBox(page).fill("y = \\frac{1}{N+1}");
    await expect(page.getByRole("img", { name: "Preview" })).toBeVisible();
    const img = surface(page).locator("img.page-image");
    const before = await img.getAttribute("src");
    await page.getByRole("button", { name: "Update" }).click();
    await expect(latexBox(page)).toHaveCount(0);
    await expect(img).not.toHaveAttribute("src", before!);
    await expect(surface(page).locator(".ov-eq")).toHaveCount(1);

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, /^Saved to/)).toBeVisible();

    const fresh = await launchApp({ grants: [saved] });
    try {
      await openInEdit(fresh, saved);
      const again = surface(fresh.page).locator(".ov-eq");
      await expect(again).toHaveCount(1);
      await again.click();
      // Now NovaQuire's own: its LaTeX, as typed.
      await expect(latexBox(fresh.page)).toHaveValue("y = \\frac{1}{N+1}");
      await expect(fresh.page.getByText(/Read from the page/)).toHaveCount(0);
    } finally {
      await fresh.close();
    }
  });
});
