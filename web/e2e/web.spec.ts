// The web version end to end: the desktop UI in Chromium, with the PDF engine as
// WebAssembly in a Web Worker. Files go in as a user drops them; saves are caught
// by a stand-in for the browser's save dialog and opened again to check them.
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain .mjs helper without types
import { PROTECTED, SAMPLE, writeFixtures } from "../../e2e/fixtures/make-pdfs.mjs";

const FIXTURES = join(tmpdir(), "novapdf-web-e2e");
mkdirSync(FIXTURES, { recursive: true });
writeFixtures(FIXTURES);
const fixture = (name: string) => readFileSync(join(FIXTURES, name));
const PARA1: string = (SAMPLE.para1 as string[]).join(" ");

// ---------- the page ----------

const docBar = (page: Page) => page.getByRole("toolbar", { name: "Document tools" });
const pageField = (page: Page) =>
  docBar(page).getByRole("group", { name: "Page" }).locator("[data-tip]", { has: page.getByRole("textbox", { name: "Page number" }) });
const docTab = (page: Page, name: string) => page.getByRole("tablist", { name: "Open documents" }).getByRole("tab").filter({ hasText: name });
const toast = (page: Page, text: string | RegExp) => page.locator(".toast", { hasText: text });
const unsavedDot = (page: Page) =>
  page.getByRole("tablist", { name: "Open documents" }).getByRole("tab", { selected: true }).getByRole("img", { name: "Unsaved" });
const surface = (page: Page, n: number) => page.locator(`.page-surface[data-page="${n}"]`);
const inlineEditor = (page: Page) => page.locator("textarea.inline-editor");

/** Drops files on the page, as a user dragging them from the desktop. */
async function drop(page: Page, files: { name: string; bytes: Buffer | Uint8Array }[]) {
  await page.evaluate((files) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: "application/pdf" }));
    for (const type of ["dragenter", "dragover", "drop"]) {
      window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }
  }, files.map((f) => ({ name: f.name, bytes: [...f.bytes] })));
}

/** Saves go to `window.__saved` instead of the browser's save dialog. */
async function catchSaves(page: Page) {
  await page.addInitScript(() => {
    const saved: number[][] = [];
    (window as unknown as { __saved: number[][] }).__saved = saved;
    (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (opts: { suggestedName: string }) => ({
      name: opts.suggestedName,
      createWritable: async () => {
        const parts: Blob[] = [];
        return {
          write: async (b: Blob) => void parts.push(b),
          close: async () => void saved.push([...new Uint8Array(await new Blob(parts).arrayBuffer())]),
        };
      },
    });
  });
}

async function lastSave(page: Page): Promise<Uint8Array> {
  return new Uint8Array(await page.evaluate(() => (window as unknown as { __saved: number[][] }).__saved.at(-1) ?? []));
}

async function showView(page: Page, name: "Read" | "Edit" | "Organize") {
  const button = page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** Texts of every editable paragraph on a page, as the engine's extractor sees them. */
async function paragraphTexts(page: Page, n: number): Promise<string[]> {
  const overlays = surface(page, n).locator(".ov-para");
  await expect(overlays.first()).toBeVisible();
  const texts: string[] = [];
  for (let i = 0; i < (await overlays.count()); i++) {
    await overlays.nth(i).click({ force: true });
    texts.push(await inlineEditor(page).inputValue());
    await inlineEditor(page).press("Escape");
    await page.keyboard.press("Escape");
  }
  return texts;
}

test.beforeEach(async ({ page }) => {
  await catchSaves(page);
  await page.goto("/");
});

test("opens a dropped PDF and renders its pages with the engine in WebAssembly", async ({ page }) => {
  const fonts: string[] = [];
  page.on("request", (r) => r.url().endsWith(".ttf") && fonts.push(r.url()));
  await drop(page, [{ name: "sample.pdf", bytes: fixture("sample.pdf") }]);
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  await expect.poll(() => page.getByAltText("Page 1").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100);
  // Reading needs no shipped font: they are fetched only for new text that needs one.
  expect(fonts).toEqual([]);
});

test("edits a paragraph, saves, and the saved PDF has the new text", async ({ page }) => {
  await drop(page, [{ name: "sample.pdf", bytes: fixture("sample.pdf") }]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  await showView(page, "Edit");

  const before = await paragraphTexts(page, 1);
  expect(before).toEqual(expect.arrayContaining([SAMPLE.heading, PARA1]));
  const overlays = surface(page, 1).locator(".ov-para");
  for (let i = 0; i < (await overlays.count()); i++) {
    await overlays.nth(i).click({ force: true });
    if ((await inlineEditor(page).inputValue()) === PARA1) break;
    await inlineEditor(page).press("Escape");
    await page.keyboard.press("Escape");
  }
  await inlineEditor(page).fill("Edited in the browser.");
  const img = surface(page, 1).locator("img.page-image");
  const oldSrc = await img.getAttribute("src");
  await inlineEditor(page).press("Control+Enter");
  await expect(img).not.toHaveAttribute("src", oldSrc!);
  await expect(unsavedDot(page)).toHaveCount(1);

  await page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(page, "Saved to sample-edited.pdf")).toBeVisible();
  await expect(unsavedDot(page)).toHaveCount(0);

  const saved = await lastSave(page);
  expect(new TextDecoder().decode(saved.subarray(0, 5))).toBe("%PDF-");
  await drop(page, [{ name: "edited.pdf", bytes: saved }]);
  await expect(docTab(page, "edited.pdf")).toBeVisible();
  await showView(page, "Edit");
  const after = await paragraphTexts(page, 1);
  expect(after).toContain("Edited in the browser.");
  expect(after).toContain(SAMPLE.heading);
  expect(after.join("\n")).not.toContain("survey team");
});

test("Vietnamese typed into a paragraph is set in a shipped font and saved", async ({ page }) => {
  const VIETNAMESE = "Đoàn khảo sát đã đến Hà Nội và Đà Nẵng.";
  const fonts: string[] = [];
  page.on("request", (r) => r.url().endsWith(".ttf") && fonts.push(r.url().split("/").pop()!));
  await drop(page, [{ name: "sample.pdf", bytes: fixture("sample.pdf") }]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  await showView(page, "Edit");
  const overlays = surface(page, 1).locator(".ov-para");
  await expect(overlays.first()).toBeVisible();
  for (let i = 0; i < (await overlays.count()); i++) {
    await overlays.nth(i).click({ force: true });
    if ((await inlineEditor(page).inputValue()) === PARA1) break;
    await inlineEditor(page).press("Escape");
    await page.keyboard.press("Escape");
  }
  await inlineEditor(page).fill(VIETNAMESE);
  await inlineEditor(page).press("Control+Enter");
  await expect(unsavedDot(page)).toHaveCount(1);
  // The paragraph is Helvetica, which can't write Vietnamese: Noto Sans stands in.
  await expect.poll(() => fonts.some((f) => /^NotoSans-Regular-.*\.ttf$/.test(f))).toBe(true);
  expect(fonts.filter((f) => !f.startsWith("NotoSans-Regular"))).toEqual([]);

  await page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(page, "Saved to sample-edited.pdf")).toBeVisible();
  const saved = await lastSave(page);
  // Embedded, cut down to the glyphs used (a subset tag before the name).
  expect(new TextDecoder("latin1").decode(saved)).toMatch(/\/[A-Z]{6}\+NotoSans-Regular/);
  await drop(page, [{ name: "vietnamese.pdf", bytes: saved }]);
  await expect(docTab(page, "vietnamese.pdf")).toBeVisible();
  await showView(page, "Edit");
  expect(await paragraphTexts(page, 1)).toContain(VIETNAMESE);
});

test("Japanese typed into a paragraph fetches only the Japanese font, and is saved", async ({ page }) => {
  const JAPANESE = "東京の会議は午後三時に始まります。";
  const fonts: string[] = [];
  page.on("request", (r) => r.url().endsWith(".ttf") && fonts.push(r.url().split("/").pop()!));
  await drop(page, [{ name: "sample.pdf", bytes: fixture("sample.pdf") }]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  await showView(page, "Edit");
  const overlays = surface(page, 1).locator(".ov-para");
  await expect(overlays.first()).toBeVisible();
  for (let i = 0; i < (await overlays.count()); i++) {
    await overlays.nth(i).click({ force: true });
    if ((await inlineEditor(page).inputValue()) === PARA1) break;
    await inlineEditor(page).press("Escape");
    await page.keyboard.press("Escape");
  }
  await inlineEditor(page).fill(JAPANESE);
  await inlineEditor(page).press("Control+Enter");
  await expect(unsavedDot(page)).toHaveCount(1);
  // Kana says Japanese: Noto Sans JP, and none of the other CJK fonts or a Latin one.
  await expect.poll(() => fonts.some((f) => /^NotoSansJP-Regular-.*\.ttf$/.test(f))).toBe(true);
  expect(fonts.filter((f) => !f.startsWith("NotoSansJP-Regular"))).toEqual([]);

  await page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(page, "Saved to sample-edited.pdf")).toBeVisible();
  const saved = await lastSave(page);
  // Embedded, cut down to the glyphs used: the saved file stays small.
  expect(new TextDecoder("latin1").decode(saved)).toMatch(/\/[A-Z]{6}\+NotoSansJP-Regular/);
  expect(saved.byteLength).toBeLessThan(fixture("sample.pdf").byteLength + 200_000);
  await drop(page, [{ name: "japanese.pdf", bytes: saved }]);
  await expect(docTab(page, "japanese.pdf")).toBeVisible();
  await showView(page, "Edit");
  expect(await paragraphTexts(page, 1)).toContain(JAPANESE);
});

test("asks for the password, and a save keeps it", async ({ page }) => {
  await drop(page, [{ name: "protected.pdf", bytes: fixture("protected.pdf") }]);
  const prompt = page.getByRole("dialog", { name: "Enter password" });
  await expect(prompt).toContainText("protected.pdf");
  const box = prompt.getByLabel("Password", { exact: true });
  await box.fill("not the password");
  await page.keyboard.press("Enter");
  await expect(prompt.getByRole("alert")).toHaveText("Wrong password");
  await box.fill(PROTECTED.password);
  await page.keyboard.press("Enter");
  await expect(prompt).toHaveCount(0);
  await expect(docTab(page, "protected.pdf")).toBeVisible();
  await expect.poll(() => page.getByAltText("Page 1").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100);

  await page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(page, "Saved to protected-edited.pdf")).toContainText("Opens with the same password");
  await drop(page, [{ name: "resaved.pdf", bytes: await lastSave(page) }]);
  const again = page.getByRole("dialog", { name: "Enter password" });
  await expect(again).toContainText("resaved.pdf");
  await again.getByLabel("Password", { exact: true }).fill(PROTECTED.password);
  await page.keyboard.press("Enter");
  await expect(docTab(page, "resaved.pdf")).toBeVisible();
});

test("refuses a file that is not a PDF", async ({ page }) => {
  await drop(page, [{ name: "not-a.pdf", bytes: fixture("not-a.pdf") }]);
  await expect(toast(page, "This file isn't a PDF.")).toBeVisible();
});
