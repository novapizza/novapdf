// Pictures in Edit: pick one on the page, replace it with a picked file (kept in
// place, fitted inside its box) or delete it, save, and check the saved file in a
// fresh app instance.
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES, WORK_DIR } from "./paths";
import { type App, docBar, expect, launchApp, pageField, pickTool, showView, test, toast, unsavedDot } from "./app";

function outPath(name: string) {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `${name}-${Date.now()}.pdf`);
}

const surface = (page: Page) => page.locator('.page-surface[data-page="1"]');
const callout = (page: Page) => page.locator(".text-callout");

async function openInEdit(app: App, file: string) {
  await app.drop([file]);
  await expect(pageField(app.page)).toHaveAttribute("data-tip", / of 1\b/);
  await showView(app.page, "Edit");
  await pickTool(app.page, "Pointer");
  await expect(docBar(app.page).getByRole("button", { name: "Pointer", exact: true })).toHaveAttribute("aria-pressed", "true");
  // Page text (with the pictures) has loaded.
  await expect(surface(app.page).locator(".ov-para").first()).toBeVisible();
}

/** Clicks the page at (x, y) in PDF points from its top-left. */
async function clickPage(page: Page, x: number, y: number) {
  const box = (await surface(page).boundingBox())!;
  const scale = box.width / 612;
  await page.mouse.click(box.x + x * scale, box.y + y * scale);
}

/** The rendered page's colour at (x, y) in points from its top-left, read from the
 *  page image the app shows. */
async function colourAt(page: Page, x: number, y: number): Promise<[number, number, number]> {
  const img = surface(page).locator("img.page-image");
  await expect(img).toBeVisible();
  return img.evaluate(
    async (el: HTMLImageElement, [x, y]) => {
      await el.decode();
      const c = document.createElement("canvas");
      c.width = el.naturalWidth;
      c.height = el.naturalHeight;
      const g = c.getContext("2d")!;
      g.drawImage(el, 0, 0);
      const s = el.naturalWidth / 612;
      const d = g.getImageData(Math.round(x * s), Math.round(y * s), 1, 1).data;
      return [d[0], d[1], d[2]] as [number, number, number];
    },
    [x, y] as const,
  );
}

const isRed = ([r, g, b]: number[]) => r > 180 && g < 80 && b < 80;
const isWhite = (c: number[]) => c.every((v) => v > 235);

// The photo is drawn 288 x 216 pt at (72, 176) from the top-left: (72..360, 176..392).
const CENTRE: [number, number] = [216, 284];
// Inside the box, left of where a square picture fits (108..324).
const SIDE: [number, number] = [85, 284];

test.describe("pictures", () => {
  const saved = outPath("picture-replaced");
  test.use({ appOptions: { grants: [FIXTURES.photo], saveTo: saved } });

  test("replaces a picture with a picked one, fitted in its box, and the save keeps it", async ({ app }) => {
    const { page } = app;
    await openInEdit(app, FIXTURES.photo);
    await clickPage(page, ...CENTRE);
    await expect(callout(page).getByRole("heading", { name: "Picture" })).toBeVisible();
    await expect(surface(page).locator(".ov-image")).toHaveCount(1);

    // Cancelled: nothing changes.
    app.pickImage(null);
    await callout(page).getByRole("button", { name: "Replace picture…" }).click();
    await expect(unsavedDot(page)).toHaveCount(0);

    app.pickImage(FIXTURES.redPng);
    await callout(page).getByRole("button", { name: "Replace picture…" }).click();
    await expect(callout(page).getByText("Picture (replaced)")).toBeVisible();
    await expect(unsavedDot(page)).toHaveCount(1);
    await expect.poll(() => colourAt(page, ...CENTRE).then(isRed)).toBe(true);
    expect(isWhite(await colourAt(page, ...SIDE))).toBe(true);

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, /^Saved to/)).toBeVisible();

    const fresh = await launchApp({ grants: [saved] });
    try {
      await openInEdit(fresh, saved);
      await expect.poll(() => colourAt(fresh.page, ...CENTRE).then(isRed)).toBe(true);
      expect(isWhite(await colourAt(fresh.page, ...SIDE))).toBe(true);
      // Still a picture that can be picked and replaced again.
      await clickPage(fresh.page, ...CENTRE);
      await expect(callout(fresh.page).getByRole("heading", { name: "Picture" })).toBeVisible();
    } finally {
      await fresh.close();
    }
  });
});

test.describe("deleting a picture", () => {
  const saved = outPath("picture-deleted");
  test.use({ appOptions: { grants: [FIXTURES.photo], saveTo: saved } });

  test("Delete removes it, and the saved file has no picture there", async ({ app }) => {
    const { page } = app;
    await openInEdit(app, FIXTURES.photo);
    expect(isWhite(await colourAt(page, ...CENTRE))).toBe(false);
    await clickPage(page, ...CENTRE);
    await expect(callout(page).getByRole("heading", { name: "Picture" })).toBeVisible();
    await page.keyboard.press("Delete");
    await expect(callout(page)).toHaveCount(0);
    await expect.poll(() => colourAt(page, ...CENTRE).then(isWhite)).toBe(true);
    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, /^Saved to/)).toBeVisible();

    const fresh = await launchApp({ grants: [saved] });
    try {
      await openInEdit(fresh, saved);
      await expect.poll(() => colourAt(fresh.page, ...CENTRE).then(isWhite)).toBe(true);
    } finally {
      await fresh.close();
    }
  });
});
