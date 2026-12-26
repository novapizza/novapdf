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

/** Drops files on the page, as a user dragging them from the desktop. The bytes
 *  cross as base64: megabytes as an array of numbers take tens of seconds. */
async function drop(page: Page, files: { name: string; bytes: Buffer | Uint8Array }[]) {
  await page.evaluate((files) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name, { type: "application/pdf" }));
    for (const type of ["dragenter", "dragover", "drop"]) {
      window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }
  }, files.map((f) => ({ name: f.name, base64: Buffer.from(f.bytes).toString("base64") })));
}

/** Saves go to `window.__saved` instead of the browser's save dialog; whether each
 *  dialog was asked to start near a file goes to `window.__savedNear`. */
async function catchSaves(page: Page) {
  await page.addInitScript(() => {
    const saved: number[][] = [];
    const near: boolean[] = [];
    (window as unknown as { __saved: number[][]; __savedNear: boolean[] }).__saved = saved;
    (window as unknown as { __savedNear: boolean[] }).__savedNear = near;
    (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (opts: { suggestedName: string; startIn?: unknown }) => (near.push(Boolean(opts.startIn)), {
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

type Named = { name: string; bytes: number[] };

/** The browser's open and folder dialogs answer with files the test names, written
 *  to the site's private storage (OPFS) first: real handles, which IndexedDB keeps
 *  across a reload as it keeps the ones a user picks. */
async function fakePickers(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __pick: Named[]; __pickFolder: { name: string; files: Named[] } | null };
    type Dir = FileSystemDirectoryHandle;
    const write = async (dir: Dir, f: Named) => {
      const h = await dir.getFileHandle(f.name, { create: true });
      const out = await h.createWritable();
      await out.write(new Uint8Array(f.bytes));
      await out.close();
      return h;
    };
    w.__pick = [];
    w.__pickFolder = null;
    // The installed app's launch queue: the test calls the consumer the page sets.
    Object.defineProperty(window, "launchQueue", {
      configurable: true,
      value: { setConsumer: (f: (p: object) => void) => void (w.__launch = f) },
    });
    w.showOpenFilePicker = async () => {
      if (!w.__pick.length) throw new DOMException("Cancelled", "AbortError");
      const root = await navigator.storage.getDirectory();
      return Promise.all(w.__pick.map((f) => write(root, f)));
    };
    w.showDirectoryPicker = async () => {
      const want = w.__pickFolder;
      if (!want) throw new DOMException("Cancelled", "AbortError");
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(want.name, { create: true });
      for (const f of want.files) await write(dir, f);
      return dir;
    };
  });
}

const named = (name: string): Named => ({ name, bytes: [...fixture(name)] });
const homeCard = (page: Page, name: string) => page.getByRole("list", { name: "Home" }).getByRole("button", { name, exact: true });
const homeButton = (page: Page) => page.getByRole("button", { name: "Home", exact: true });
const welcome = (page: Page) => page.getByRole("heading", { name: "Edit PDFs in your browser" });

async function lastSave(page: Page): Promise<Uint8Array> {
  const base64 = await page.evaluate(() => {
    const bytes = new Uint8Array((window as unknown as { __saved: number[][] }).__saved.at(-1) ?? []);
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  });
  return new Uint8Array(Buffer.from(base64, "base64"));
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
  await fakePickers(page);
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
  // Thumbnails render in a second engine worker, so they never hold up the page view.
  await expect.poll(() => page.workers().length).toBe(2);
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

test("a picked file is a recent file: Home shows its cover after a reload and opens it", async ({ page }) => {
  await page.evaluate((f) => ((window as unknown as { __pick: Named[] }).__pick = [f]), named("sample.pdf"));
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  // The save dialog starts where the file is, as on the desktop.
  await page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(page, "Saved to sample-edited.pdf")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __savedNear: boolean[] }).__savedNear)).toEqual([true]);

  await page.reload();
  const card = homeCard(page, "sample.pdf");
  await expect(card).toBeVisible();
  await expect(card).toContainText("3 pages");
  await expect(card.locator("img")).toBeVisible();
  // Flipping keeps the file open in the background worker.
  await card.hover();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(card).toContainText("2 / 3");

  await card.click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect.poll(() => page.getByAltText("Page 1").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100);
});

test("a Home folder lists its PDFs; a broken one gets the failed card and a protected one the lock", async ({ page }) => {
  await page.evaluate(
    (files) => ((window as unknown as { __pickFolder: unknown }).__pickFolder = { name: "Invoices", files }),
    [named("sample.pdf"), named("protected.pdf"), named("not-a.pdf")],
  );
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "A folder" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();

  await expect(homeCard(page, "sample.pdf").locator("img")).toBeVisible();
  await expect(homeCard(page, "not-a.pdf").getByRole("img", { name: "Couldn't render" })).toBeVisible();
  await expect(homeCard(page, "protected.pdf").getByRole("img", { name: "Protected" })).toBeVisible();

  // Kept across a reload.
  await page.reload();
  await expect(homeCard(page, "sample.pdf").locator("img")).toBeVisible();
  await homeCard(page, "protected.pdf").click();
  await expect(page.getByRole("dialog", { name: "Enter password" })).toBeVisible();
});

test("recent files off: nothing is kept, and Home stays the welcome", async ({ page }) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Remember recent files" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.evaluate((f) => ((window as unknown as { __pick: Named[] }).__pick = [f]), named("sample.pdf"));
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await page.reload();
  await expect(welcome(page)).toBeVisible();
  await expect(homeButton(page)).toBeVisible();
});

test("recent files turned off in another tab stay off: this tab keeps nothing more", async ({ page, context }) => {
  await page.evaluate((f) => ((window as unknown as { __pick: Named[] }).__pick = [f]), named("sample.pdf"));
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();

  const other = await context.newPage();
  await catchSaves(other);
  await fakePickers(other);
  await other.goto("/");
  await expect(homeCard(other, "sample.pdf")).toBeVisible();
  await other.getByRole("button", { name: "Settings" }).click();
  await other.getByRole("switch", { name: "Remember recent files" }).click();
  await other.close();

  // The first tab still had the list and the setting from before.
  await page.evaluate((f) => ((window as unknown as { __pick: Named[] }).__pick = [f]), named("protected.pdf"));
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(page.getByRole("dialog", { name: "Enter password" })).toBeVisible();
  await page.getByRole("dialog", { name: "Enter password" }).getByLabel("Password", { exact: true }).fill(PROTECTED.password);
  await page.keyboard.press("Enter");
  await expect(docTab(page, "protected.pdf")).toBeVisible();
  await page.reload();
  await expect(welcome(page)).toBeVisible();
  // On again: the list is empty (Home is still the welcome), so nothing was written while it was off.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Remember recent files" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(welcome(page)).toBeVisible();
});

test("works offline once loaded: the page, the UI and the engine are kept", async ({ page, context }) => {
  // The service worker has kept everything once it is active.
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
    return reg.active?.state;
  });
  await context.setOffline(true);
  await page.reload();
  await drop(page, [{ name: "sample.pdf", bytes: fixture("sample.pdf") }]);
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect.poll(() => page.getByAltText("Page 1").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100);
  await context.setOffline(false);
});

test("an installed app opens the PDFs the system hands it (launchQueue)", async ({ page }) => {
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __launch?: unknown }).__launch)).toBe("function");
  await page.evaluate(async (f) => {
    const root = await navigator.storage.getDirectory();
    const h = await root.getFileHandle(f.name, { create: true });
    const out = await h.createWritable();
    await out.write(new Uint8Array(f.bytes));
    await out.close();
    (window as unknown as { __launch: (p: object) => void }).__launch({ files: [h] });
  }, named("sample.pdf"));
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  // It came with a handle, so it is a recent file too.
  await page.reload();
  await expect(homeCard(page, "sample.pdf")).toBeVisible();
});

test("a first visit gets the welcome, and Settings has nothing a browser can't do", async ({ page }) => {
  await expect(welcome(page)).toBeVisible();
  await expect(page.getByText(/never leave this device/)).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByText("Files stay on this device. Nothing is uploaded.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check for updates" })).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "Auto-update NovaQuire" })).toHaveCount(0);
  await expect(page.getByText("Choose interface size")).toHaveCount(0);
  await page.getByRole("button", { name: "Close settings" }).click();

  // The welcome's Open PDF opens a file; it is then a recent file, so Home shows covers.
  await page.evaluate((f) => ((window as unknown as { __pick: Named[] }).__pick = [f]), named("sample.pdf"));
  await page.getByRole("button", { name: "Open PDF" }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await homeButton(page).click();
  await expect(homeCard(page, "sample.pdf")).toBeVisible();
  await expect(welcome(page)).toHaveCount(0);
});

/** The rendered page's colour at (x, y) in PDF points from its top-left. */
async function colourAt(page: Page, x: number, y: number): Promise<number[]> {
  return surface(page, 1).locator("img.page-image").evaluate(async (el: HTMLImageElement, [x, y]) => {
    await el.decode();
    const c = document.createElement("canvas");
    c.width = el.naturalWidth;
    c.height = el.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(el, 0, 0);
    const s = el.naturalWidth / 612;
    return [...g.getImageData(Math.round(x * s), Math.round(y * s), 1, 1).data].slice(0, 3);
  }, [x, y] as const);
}

test("replaces a picture with a picked one, and the save keeps it", async ({ page }) => {
  const isRed = ([r, g, b]: number[]) => r > 180 && g < 80 && b < 80;
  // The middle of the photo, in points from the page's top-left.
  const [x, y] = [216, 284];
  await drop(page, [{ name: "photo.pdf", bytes: fixture("photo.pdf") }]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 1\b/);
  await showView(page, "Edit");
  await expect(surface(page, 1).locator(".ov-para").first()).toBeVisible();
  const box = (await surface(page, 1).boundingBox())!;
  await page.mouse.click(box.x + (x * box.width) / 612, box.y + (y * box.width) / 612);
  const callout = page.locator(".text-callout");
  await expect(callout.getByRole("heading", { name: "Picture" })).toBeVisible();

  await page.evaluate((f) => ((window as unknown as { __pick: Named[] }).__pick = [f]), named("red.png"));
  await callout.getByRole("button", { name: "Replace picture…" }).click();
  await expect(callout.getByText("Picture (replaced)")).toBeVisible();
  await expect.poll(() => colourAt(page, x, y).then(isRed)).toBe(true);

  await page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(page, /^Saved to/)).toBeVisible();
  await drop(page, [{ name: "replaced.pdf", bytes: await lastSave(page) }]);
  await expect(docTab(page, "replaced.pdf")).toBeVisible();
  await expect.poll(() => colourAt(page, x, y).then(isRed)).toBe(true);
});
