// Editing round trips: edit in the app, save a real PDF, open it in a fresh app
// instance and check what PDFium reads back.
import type { Page } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { basename, dirname, join } from "node:path";
import { FIXTURES, WORK_DIR } from "./paths";
import { type App, docBar, docTab, expect, launchApp, pageCards, pageField, pickTool, showView, test, toast, unsavedDot } from "./app";
// @ts-expect-error plain .mjs helper without types
import { SAMPLE, STYLED, TABLE } from "./fixtures/make-pdfs.mjs";

const PARA1: string = (SAMPLE.para1 as string[]).join(" ");

function outPath(name: string) {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `${name}-${Date.now()}.pdf`);
}

async function openInEditor(app: App, file: string, pages: number) {
  await app.drop([file]);
  await expect(pageField(app.page)).toHaveAttribute("data-tip", new RegExp(` of ${pages}\\b`));
  await showView(app.page, "Edit");
  await pickTool(app.page, "Pointer");
  await expect(docBar(app.page).getByRole("button", { name: "Pointer", exact: true })).toHaveAttribute("aria-pressed", "true");
}

const surface = (page: Page, n: number) => page.locator(`.page-surface[data-page="${n}"]`);
const inlineEditor = (page: Page) => page.locator("textarea.inline-editor");
/** The picked or typed text's panel, a callout above the text. */
const textCallout = (page: Page) => page.locator(".text-callout");

/** Esc closes the typing box, a second Esc lets go of the paragraph, so its
 *  callout doesn't cover the next one. */
async function closeParagraph(page: Page) {
  await inlineEditor(page).press("Escape");
  await page.keyboard.press("Escape");
  await expect(textCallout(page)).toHaveCount(0);
}

/** The callout and the typing box don't overlap: the callout is wholly above or below it. */
async function expectClearOfTypingBox(page: Page) {
  const c = (await textCallout(page).boundingBox())!;
  const t = (await page.locator(".editor-box").boundingBox())!;
  expect(c.y + c.height <= t.y || c.y >= t.y + t.height).toBe(true);
}

/** Texts of every editable paragraph on a page, as the app's extractor sees them. */
async function paragraphTexts(page: Page, n: number): Promise<string[]> {
  const overlays = surface(page, n).locator(".ov-para");
  await expect(overlays.first()).toBeVisible();
  const texts: string[] = [];
  for (let i = 0; i < (await overlays.count()); i++) {
    // The outline doesn't take presses: the click lands on the page's text, as
    // a real one does, and the Pointer opens the paragraph under it.
    await overlays.nth(i).click({ force: true });
    texts.push(await inlineEditor(page).inputValue());
    await closeParagraph(page);
  }
  return texts;
}

/** Opens the inline editor on the paragraph whose text starts with `start`. */
async function editParagraph(page: Page, n: number, start: string) {
  const overlays = surface(page, n).locator(".ov-para");
  await expect(overlays.first()).toBeVisible();
  for (let i = 0; i < (await overlays.count()); i++) {
    // The outline doesn't take presses: the click lands on the page's text, as
    // a real one does, and the Pointer opens the paragraph under it.
    await overlays.nth(i).click({ force: true });
    if ((await inlineEditor(page).inputValue()).startsWith(start)) return;
    await closeParagraph(page);
  }
  throw new Error(`No paragraph starting with "${start}" on page ${n}`);
}

async function saveAs(app: App, expectedPath: string) {
  await app.page.getByRole("button", { name: /Save as/ }).click();
  await expect(toast(app.page, `Saved to ${basename(dirname(expectedPath))}`)).toBeVisible();
  await expect(unsavedDot(app.page)).toHaveCount(0);
}

async function reopen(file: string, fn: (app: App) => Promise<void>) {
  const app = await launchApp({ grants: [file] });
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

test.describe("text editing", () => {
  const saved = outPath("edited-paragraph");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  test("extracts wrapped lines as one paragraph, edits it, and the saved PDF has the new text", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.sample, 3);

    const before = await paragraphTexts(page, 1);
    expect(before).toEqual(expect.arrayContaining([SAMPLE.heading, PARA1]));

    await editParagraph(page, 1, "The survey team");
    await expect(inlineEditor(page)).toHaveValue(PARA1);
    // The paragraph's panel is a callout at the text, clear of the typing box.
    await expect(textCallout(page).getByRole("heading", { name: "Paragraph" })).toBeVisible();
    await expectClearOfTypingBox(page);
    await inlineEditor(page).fill("Edited by the end-to-end test.");
    const img = surface(page, 1).locator("img.page-image");
    const oldSrc = await img.getAttribute("src");
    await inlineEditor(page).press("Control+Enter");
    await expect(page.getByRole("heading", { name: "Paragraph" })).toBeVisible();
    // The page is re-rendered by PDFium with the edit applied.
    await expect(img).not.toHaveAttribute("src", oldSrc!);
    await expect(unsavedDot(page)).toHaveCount(1);

    await saveAs(app, saved);

    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 3);
      const after = await paragraphTexts(fresh.page, 1);
      expect(after).toContain("Edited by the end-to-end test.");
      expect(after).toContain(SAMPLE.heading);
      expect(after.join("\n")).not.toContain("survey team");
    });
  });
});

/** Everything a saved PDF's streams hold, unpacked where they are compressed: the
 *  page content among it, to look for operators in. */
function streamsOf(file: string): string {
  const pdf = readFileSync(file);
  let out = "";
  let at = 0;
  for (;;) {
    const start = pdf.indexOf("stream", at);
    if (start < 0) break;
    const end = pdf.indexOf("endstream", start);
    if (end < 0) break;
    let from = start + 6;
    if (pdf[from] === 13) from++;
    if (pdf[from] === 10) from++;
    const body = pdf.subarray(from, end);
    try {
      out += inflateSync(body).toString("latin1");
    } catch {
      out += body.toString("latin1");
    }
    out += "\n";
    at = end + 9;
  }
  return out;
}

test.describe("an edit keeps the lines it did not touch", () => {
  const saved = outPath("kept-lines");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  test("a word changed in the last line: the lines above it are saved as the file wrote them", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.sample, 3);
    await editParagraph(page, 1, "The survey team");
    const edited = PARA1.replace("laboratory analysis", "lab work");
    expect(edited).not.toBe(PARA1);
    await inlineEditor(page).fill(edited);
    const img = surface(page, 1).locator("img.page-image");
    const oldSrc = await img.getAttribute("src");
    await inlineEditor(page).press("Control+Enter");
    await expect(img).not.toHaveAttribute("src", oldSrc!);
    await saveAs(app, saved);

    // The first two lines are still the file's own operators; the third was drawn again.
    const content = streamsOf(saved);
    const [one, two, three] = SAMPLE.para1 as string[];
    expect(content).toContain(`(${one}) Tj`);
    expect(content).toContain(`(${two}) Tj`);
    expect(content).not.toContain(`(${three}) Tj`);

    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 3);
      const after = await paragraphTexts(fresh.page, 1);
      // Kept lines and the new one still read as one paragraph.
      expect(after).toContain(edited);
      expect(after).toContain(SAMPLE.heading);
    });
  });
});

test.describe("an edit keeps each part's style", () => {
  const saved = outPath("styled-runs");
  test.use({ appOptions: { grants: [FIXTURES.styled], saveTo: saved } });

  /** The font a saved file draws `text` in: the name before `Tf` on the line of
   *  page content that shows it (PDFium writes new text as hex, a run a line). */
  function fontOf(content: string, text: string): string {
    const hex = Buffer.from(text, "latin1").toString("hex").toUpperCase();
    const line = content.split("\n").find((l) => l.includes(`[<${hex}>] TJ`));
    if (!line) throw new Error(`No run "${text}" in the saved page`);
    const tokens = line.trim().split(/\s+/);
    return tokens[tokens.lastIndexOf("Tf") - 2];
  }

  test("a word changed beside a bold name: the name is still bold in the saved PDF", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.styled, 1);
    const whole = `${STYLED.before}${STYLED.bold}${STYLED.after}`;
    await editParagraph(page, 1, STYLED.before.trim());
    await expect(inlineEditor(page)).toHaveValue(whole);
    // The callout says the parts keep their styles.
    await expect(textCallout(page).getByText(/Mixed styles: each part keeps its own/)).toBeVisible();
    const edited = whole.replace("March", "April");
    await inlineEditor(page).fill(edited);
    // Once typing rests, the line as it will be saved shows under the typing box.
    const preview = page.getByRole("img", { name: "As it will be saved" });
    await expect(preview).toBeVisible();
    await expect(preview).not.toHaveClass(/opacity-50/);
    await inlineEditor(page).press("Control+Enter");
    await expect(preview).toHaveCount(0);
    await expect(unsavedDot(page)).toHaveCount(1);
    await saveAs(app, saved);

    // Three runs again: the name in another font than the text around it.
    const content = streamsOf(saved);
    const plain = fontOf(content, STYLED.before);
    expect(fontOf(content, `${STYLED.bold} `)).not.toBe(plain);
    expect(fontOf(content, "in April")).toBe(plain);

    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 1);
      expect(await paragraphTexts(fresh.page, 1)).toEqual([edited]);
    });
  });
});

test.describe("an edit that outgrows its room", () => {
  const saved = outPath("pushed-down");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  test("moves the paragraph below down, and the saved PDF has both, apart", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.sample, 3);
    const tops = async (p: Page) => {
      const overlays = surface(p, 1).locator(".ov-para");
      await expect(overlays.first()).toBeVisible();
      const ys = [];
      for (let i = 0; i < (await overlays.count()); i++) ys.push((await overlays.nth(i).boundingBox())!.y);
      return ys.sort((a, b) => a - b);
    };
    const before = await tops(page);

    // Enough text for many more lines than the paragraph's three and the room under them.
    await editParagraph(page, 1, "The survey team");
    const longer = `${PARA1} ${PARA1} ${PARA1}`;
    await inlineEditor(page).fill(longer);
    const pill = page.locator(".line-budget");
    await expect(pill).toContainText("overlap the text below");
    await pill.getByRole("button", { name: "Move it down" }).click();
    await expect(pill).toHaveCount(0);
    await expect(inlineEditor(page)).toHaveValue(longer);
    await inlineEditor(page).press("Control+Enter");
    await saveAs(app, saved);

    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 3);
      const texts = await paragraphTexts(fresh.page, 1);
      // Both paragraphs are whole and their own: nothing was drawn over.
      expect(texts).toEqual(expect.arrayContaining([longer, (SAMPLE.para2 as string[]).join(" ")]));
      const after = await tops(fresh.page);
      // The heading and the edited paragraph start where they did; the last one is lower.
      expect(Math.abs(after[0] - before[0])).toBeLessThan(2);
      expect(Math.abs(after[1] - before[1])).toBeLessThan(2);
      expect(after[2]).toBeGreaterThan(before[2] + 20);
    });
  });
});

test.describe("moving text", () => {
  const saved = outPath("moved-paragraph");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  /** Where the first two paragraphs of page 1 are on screen (the heading is the upper one). */
  async function firstTwo(page: Page) {
    const overlays = surface(page, 1).locator(".ov-para");
    await expect(overlays.first()).toBeVisible();
    const boxes = [];
    for (let i = 0; i < (await overlays.count()); i++) boxes.push((await overlays.nth(i).boundingBox())!);
    boxes.sort((a, b) => a.y - b.y);
    return { heading: boxes[0], para: boxes[1] };
  }

  test("drags a paragraph by its handle; the saved PDF has the same text in the new place", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.sample, 3);
    const before = await firstTwo(page);

    // The handle shows beside the paragraph under the pointer.
    const handle = surface(page, 1).locator(".move-handle");
    await expect(handle).toHaveCount(0);
    await page.mouse.move(before.heading.x + before.heading.width / 2, before.heading.y + before.heading.height / 2);
    await expect(handle).toBeVisible();
    const h = (await handle.boundingBox())!;
    const img = surface(page, 1).locator("img.page-image");
    const oldSrc = await img.getAttribute("src");
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2 + 30, h.y + h.height / 2 + 20, { steps: 4 });
    await expect(surface(page, 1).locator(".move-ghost")).toBeVisible();
    await page.mouse.move(h.x + h.width / 2 + 60, h.y + h.height / 2 + 40, { steps: 4 });
    await page.mouse.up();
    await expect(surface(page, 1).locator(".move-ghost")).toHaveCount(0);

    // The page is rendered again with the paragraph moved, and nothing was typed.
    await expect(img).not.toHaveAttribute("src", oldSrc!);
    await expect(unsavedDot(page)).toHaveCount(1);
    await expect(inlineEditor(page)).toHaveCount(0);
    const moved = await firstTwo(page);
    // Snapping may take up to 6 px.
    const shift = (a: Awaited<ReturnType<typeof firstTwo>>) => ({ x: a.heading.x - a.para.x, y: a.heading.y - a.para.y });
    const [was, now] = [shift(before), shift(moved)];
    expect(Math.abs(now.x - was.x - 60)).toBeLessThan(8);
    expect(Math.abs(now.y - was.y - 40)).toBeLessThan(8);

    // Undo puts it back, redo moves it again.
    await page.keyboard.press("Control+z");
    const undone = shift(await firstTwo(page));
    expect(Math.abs(undone.x - was.x)).toBeLessThan(1);
    await page.keyboard.press("Control+y");

    await saveAs(app, saved);
    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 3);
      // The file itself has the paragraph where it was dropped…
      const after = shift(await firstTwo(fresh.page));
      expect(Math.abs(after.x - now.x)).toBeLessThan(2);
      expect(Math.abs(after.y - now.y)).toBeLessThan(2);
      // …and its text is the text it had: it was moved, not written again.
      const texts = await paragraphTexts(fresh.page, 1);
      expect(texts).toEqual(expect.arrayContaining([SAMPLE.heading, PARA1]));
    });
  });
});

test.describe("a table cell that outgrows its column", () => {
  const saved = outPath("table-cell");
  test.use({ appOptions: { grants: [FIXTURES.table], saveTo: saved } });

  test("says the text runs into the next cell and shrinks it to fit; the saved cells do not overlap", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.table, 1);
    await editParagraph(page, 1, TABLE.code);
    const pill = page.locator(".width-budget");
    await expect(pill).toHaveCount(0);

    // About 160 pt at 12 pt, in a cell with 113 pt of room: too wide to narrow.
    const longer = `${TABLE.code} indirect injection, tool`;
    await inlineEditor(page).fill(longer);
    await expect(pill).toContainText("too wide: it runs into what is beside it");
    const fix = pill.getByRole("button", { name: /^Shrink to [\d.]+ pt$/ });
    await fix.click();
    // The typing box stays open, the text is smaller, and the warning is gone.
    await expect(pill).toHaveCount(0);
    await expect(inlineEditor(page)).toHaveValue(longer);
    await inlineEditor(page).press("Control+Enter");
    await expect(unsavedDot(page)).toHaveCount(1);

    await saveAs(app, saved);
    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 1);
      const texts = await paragraphTexts(fresh.page, 1);
      // Both cells are still cells of their own: the first ends before the second starts.
      expect(texts).toEqual(expect.arrayContaining([longer, TABLE.count]));
      const overlays = surface(fresh.page, 1).locator(".ov-para");
      const boxes = [];
      for (let i = 0; i < (await overlays.count()); i++) boxes.push((await overlays.nth(i).boundingBox())!);
      // Down the page: the heading, then the row's two cells, then the ruled table.
      const row = boxes.sort((a, b) => a.y - b.y).slice(1, 3).sort((a, b) => a.x - b.x);
      expect(row[0].x + row[0].width).toBeLessThan(row[1].x);
    });
  });
});

test.describe("a cell in a column of right-aligned numbers", () => {
  const saved = outPath("right-aligned-cell");
  test.use({ appOptions: { grants: [FIXTURES.table], saveTo: saved } });

  /** The right edges of the three cells furthest to the right: the numbers' column. */
  async function numberEdges(page: Page) {
    const overlays = surface(page, 1).locator(".ov-para");
    await expect(overlays.first()).toBeVisible();
    const edges = [];
    for (let i = 0; i < (await overlays.count()); i++) {
      const b = (await overlays.nth(i).boundingBox())!;
      edges.push(b.x + b.width);
    }
    return edges.sort((a, b) => b - a).slice(0, 3);
  }

  test("a longer number grows to the left: the column's right edge stays straight after a save", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.table, 1);
    const before = await numberEdges(page);
    expect(before[0] - before[2]).toBeLessThan(1.5);

    const last = (TABLE.rows as string[][])[2][1];
    await editParagraph(page, 1, last);
    await expect(inlineEditor(page)).toHaveValue(last);
    // The typing box is right-aligned, like the column.
    await expect(inlineEditor(page)).toHaveCSS("text-align", "right");
    await inlineEditor(page).fill("12900");
    await expect(page.locator(".width-budget")).toHaveCount(0);
    await inlineEditor(page).press("Control+Enter");
    await expect(unsavedDot(page)).toHaveCount(1);
    await saveAs(app, saved);

    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 1);
      const after = await numberEdges(fresh.page);
      // Still one straight right edge, where it was.
      expect(after[0] - after[2]).toBeLessThan(1.5);
      expect(Math.abs(after[0] - before[0])).toBeLessThan(1.5);
      expect(await paragraphTexts(fresh.page, 1)).toEqual(expect.arrayContaining(["12900", "600", "140"]));
    });
  });
});

test.describe("read and edit", () => {
  test.use({ appOptions: { grants: [FIXTURES.sample] } });

  test("Read never opens a paragraph; going back to Read keeps what was typed in Edit", async ({ app }) => {
    const { page } = app;
    await app.drop([FIXTURES.sample]);
    await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
    const read = page.getByRole("group", { name: "View" }).getByRole("button", { name: "Read", exact: true });
    await expect(read).toHaveAttribute("aria-pressed", "true");
    await expect(docBar(page).getByRole("button", { name: "Add text", exact: true })).toHaveCount(0);

    // Edit first, so the page's paragraphs are known; then Read takes the edit layer away.
    await showView(page, "Edit");
    const para = surface(page, 1).locator(".ov-para").first();
    await expect(para).toBeVisible();
    const box = (await para.boundingBox())!;
    await showView(page, "Read");
    await expect(surface(page, 1).locator(".edit-layer")).toHaveCount(0);
    // A click on that paragraph's text in Read opens nothing.
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(inlineEditor(page)).toHaveCount(0);
    await expect(unsavedDot(page)).toHaveCount(0);

    // Typing in Edit, then Read: the text is kept, the typing box closes.
    await showView(page, "Edit");
    await editParagraph(page, 1, "The survey team");
    await inlineEditor(page).press("Control+End");
    await inlineEditor(page).pressSequentially(" (kept)");
    await showView(page, "Read");
    await expect(inlineEditor(page)).toHaveCount(0);
    await expect(unsavedDot(page)).toHaveCount(1);
    await showView(page, "Edit");
    await surface(page, 1).locator(".ov-block").first().dblclick();
    await expect(inlineEditor(page)).toHaveValue(/\(kept\)$/);
  });
});

test.describe("editing a turned page", () => {
  const saved = outPath("turned-page");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  test("a page turned in Organize is edited turned, and saves turned with the new text", async ({ app }) => {
    const { page } = app;
    await app.drop([FIXTURES.sample]);
    await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
    await showView(page, "Organize");
    await page.getByLabel("Page 1", { exact: true }).click();
    await page.keyboard.press("r");
    await showView(page, "Edit");
    await pickTool(page, "Pointer");
    // Shown turned: the edit layer turned with the page, no "shown unrotated" badge.
    await expect(surface(page, 1).locator(".edit-layer")).toHaveAttribute("style", /rotate\(90deg\)/);
    await expect(page.getByText(/Shown unrotated/)).toHaveCount(0);

    await editParagraph(page, 1, "The survey team");
    await expectClearOfTypingBox(page);
    await inlineEditor(page).fill("Edited on a turned page.");
    await inlineEditor(page).press("Control+Enter");
    await expect(unsavedDot(page)).toHaveCount(1);
    await saveAs(app, saved);

    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 3);
      await expect(pageField(fresh.page)).toHaveAttribute("data-tip", /, Letter Landscape$/);
      expect(await paragraphTexts(fresh.page, 1)).toContain("Edited on a turned page.");
    });
  });

  // The save keeps the turn in the file's /Rotate; on reopening the page starts turned
  // and its text is still paragraphs, edited on the turned page.
  test("a page saved turned still has paragraphs to edit after reopening", async ({ app }) => {
    const { page } = app;
    await app.drop([FIXTURES.sample]);
    await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
    await showView(page, "Organize");
    await page.getByLabel("Page 1", { exact: true }).click();
    await page.keyboard.press("r");
    await saveAs(app, saved);
    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 3);
      await expect(pageField(fresh.page)).toHaveAttribute("data-tip", /, Letter Landscape$/);
      await expect(surface(fresh.page, 1).locator(".ov-para").first()).toBeVisible();
      await expect(surface(fresh.page, 1).locator(".edit-layer")).toHaveAttribute("style", /rotate\(90deg\)/);
      // Opening turned is not a change: no unsaved dot, no Rotated tag in Organize.
      await expect(unsavedDot(fresh.page)).toHaveCount(0);
      await showView(fresh.page, "Organize");
      await expect(fresh.page.getByRole("img", { name: /^Rotated/ })).toHaveCount(0);
    });
  });
});

test.describe("text boxes", () => {
  const saved = outPath("text-box");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  test("adds a text box with the T tool and it survives saving", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.sample, 3);
    await expect(surface(page, 1).locator(".ov-para").first()).toBeVisible();

    await page.keyboard.press("t");
    const box = (await surface(page, 1).boundingBox())!;
    // Page 1 is empty below its text. Click halfway down: in a maximized window the
    // page is fitted to width, so its lower part is below the fold.
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.5);
    await inlineEditor(page).fill("Added note");
    // The callout shows while typing; its buttons keep the typing box going.
    await expect(textCallout(page).getByRole("heading", { name: "Text box" })).toBeVisible();
    await expectClearOfTypingBox(page);
    await textCallout(page).getByRole("button", { name: "Italic" }).click();
    await expect(inlineEditor(page)).toBeFocused();
    await expect(inlineEditor(page)).toHaveCSS("font-style", "italic");
    await inlineEditor(page).press("Control+Enter");
    await expect(page.getByRole("heading", { name: "Text box" })).toBeVisible();
    // Picked, the callout sits above the box, its triangle pointing down at it.
    const picked = (await surface(page, 1).locator(".ov-block.selected").boundingBox())!;
    const panel = (await textCallout(page).boundingBox())!;
    expect(panel.y + panel.height).toBeLessThanOrEqual(picked.y);

    // Make it bold from the callout.
    await textCallout(page).getByRole("button", { name: "Bold" }).click();
    await expect(page.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");

    await saveAs(app, saved);
    await reopen(saved, async (fresh) => {
      await openInEditor(fresh, saved, 3);
      expect(await paragraphTexts(fresh.page, 1)).toContain("Added note");
    });
  });
});

test.describe("CJK text", () => {
  const first = outPath("cjk-typed");
  const second = outPath("cjk-edited");
  test.use({ appOptions: { grants: [FIXTURES.second], saveTo: first } });

  // CJK system fonts are font collections; the app must embed one of their faces, read
  // the text back without spaces between characters, and edit it again.
  test("Chinese typed into a text box saves, reads back as typed, and edits again", async ({ app }) => {
    const { page } = app;
    const typed = "中文编辑测试：这一段文字没有空格。";
    await openInEditor(app, FIXTURES.second, 2);
    await expect(surface(page, 1).locator(".ov-para").first()).toBeVisible();
    await page.keyboard.press("t");
    const box = (await surface(page, 1).boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.3);
    await inlineEditor(page).fill(typed);
    await inlineEditor(page).press("Control+Enter");
    await saveAs(app, first);

    const fresh = await launchApp({ grants: [first], saveTo: second });
    try {
      await openInEditor(fresh, first, 2);
      await editParagraph(fresh.page, 1, "中文");
      await expect(inlineEditor(fresh.page)).toHaveValue(typed);
      // A fix that uses characters already in the file.
      await inlineEditor(fresh.page).fill("中文测试：这一段文字。");
      await inlineEditor(fresh.page).press("Control+Enter");
      await saveAs(fresh, second);
    } finally {
      await fresh.close();
    }
    await reopen(second, async (again) => {
      await openInEditor(again, second, 2);
      const texts = await paragraphTexts(again.page, 1);
      expect(texts).toContain("中文测试：这一段文字。");
      expect(texts.join("\n")).not.toContain("没有空格");
    });
  });
});

test.describe("rotation and page order", () => {
  const saved = outPath("organized");
  test.use({ appOptions: { grants: [FIXTURES.sample, FIXTURES.second], saveTo: saved } });

  test("merged, reordered and rotated pages are saved as shown", async ({ app }) => {
    const { page } = app;
    await app.drop([FIXTURES.sample]);
    await expect(docTab(page, "sample.pdf")).toBeVisible();
    app.pick([FIXTURES.second]);
    await page.keyboard.press("Control+Shift+O"); // Merge into this document
    await expect(toast(page, "Merged second.pdf (2 pages)")).toBeVisible();
    await expect(pageField(page)).toHaveAttribute("data-tip", / of 5\b/);
    await showView(page, "Organize");
    // Delete sample pages 2-3, rotate the first second.pdf page.
    await page.getByLabel("Page 2", { exact: true }).click();
    await page.getByLabel("Page 3", { exact: true }).click({ modifiers: ["Shift"] });
    await page.keyboard.press("Delete");
    await page.getByLabel("Page 2", { exact: true }).click();
    await page.keyboard.press("r");
    await expect(pageCards(page)).toHaveCount(3);

    await saveAs(app, saved);
    await reopen(saved, async (fresh) => {
      await fresh.drop([saved]);
      await expect(pageField(fresh.page)).toHaveAttribute("data-tip", / of 3\b/);
      await showView(fresh.page, "Organize");
      await expect(fresh.page.getByLabel("Page 1", { exact: true }).getByText("Letter Portrait")).toBeVisible();
      // Rotation is baked into the saved page: A4 shown landscape with no app rotation.
      await expect(fresh.page.getByLabel("Page 2", { exact: true }).getByText("A4 Landscape")).toBeVisible();
      await expect(fresh.page.getByText("90° CW")).toHaveCount(0);
      await expect(fresh.page.getByLabel("Page 3", { exact: true }).getByText("A4 Portrait")).toBeVisible();
    });
  });
});

test.describe("paragraph across a page break", () => {
  test.use({ appOptions: { grants: [FIXTURES.sample] } });

  test("links a paragraph on page 1 with one on page 2 and re-flows it with the real fonts", async ({ app }) => {
    const { page } = app;
    await openInEditor(app, FIXTURES.sample, 3);
    await editParagraph(page, 1, "Results will be shared");
    await inlineEditor(page).press("Escape");
    // Linking is in the callout's More section.
    await textCallout(page).getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Link to next page…" }).click();
    await expect(page.getByText(/Click where this text continues on page 2/)).toBeVisible();
    await surface(page, 2).locator(".ov-para").first().click();

    await expect(page.getByRole("heading", { name: "Linked paragraph (pages 1–2)" })).toBeVisible();
    const text = page.locator("textarea.link-text");
    await expect(text).toHaveValue(/before the end of the next quarter\. This is page 2 of the sample\./);
    // Real line measurement from the worker.
    await expect(page.getByText(/Page 1: \d+ \/ 2 lines/)).toBeVisible();
    await page.getByRole("button", { name: "Link and apply" }).click();
    await expect(page.getByRole("heading", { name: "Linked paragraph (pages 1–2)" })).toBeVisible();
  });
});
