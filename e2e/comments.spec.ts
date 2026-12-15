// Comments: add a note, a highlight and a drawing, save a real PDF, then open it in
// a fresh app instance and check the comments are read back from the file.
import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { FIXTURES, WORK_DIR } from "./paths";
import { type App, docBar, expect, launchApp, pageField, showView, sidebar, test, toast, unsavedDot } from "./app";

function outPath(name: string) {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `${name}-${Date.now()}.pdf`);
}

const surface = (page: Page, n: number) => page.locator(`.page-surface[data-page="${n}"]`);
const tool = (page: Page, name: string) =>
  docBar(page).getByRole("button", { name: new RegExp(`^${name}$`) });

async function openInReader(app: App, file: string, pages: number) {
  await app.drop([file]);
  await expect(pageField(app.page)).toHaveAttribute("data-tip", new RegExp(` of ${pages}\\b`));
  await expect(tool(app.page, "Pointer")).toHaveAttribute("aria-pressed", "true");
}

/** Viewport position of a point on page `n`, given in PDF points from its top-left. */
async function at(page: Page, n: number, x: number, y: number) {
  const box = (await surface(page, n).boundingBox())!;
  const s = box.width / 612;
  return { x: box.x + x * s, y: box.y + y * s };
}

/** Scrolls so `y` (PDF points from the top of page `n`) is in the middle of the view:
 *  raw mouse clicks do not scroll, and how much of a page fits depends on the window. */
async function show(page: Page, n: number, y: number) {
  const box = (await surface(page, n).boundingBox())!;
  const target = box.y + y * (box.width / 612);
  await page.locator(".doc-scroll").evaluate((el, t) => {
    const r = el.getBoundingClientRect();
    el.scrollTop += t - (r.top + r.height / 2);
  }, target);
}

async function marks(page: Page) {
  // The left panel's segmented control: Pages | Outline | Comments.
  await (await sidebar(page)).getByRole("button", { name: "Comments", exact: true }).click();
  return page.getByRole("list", { name: "Comments" });
}

test.describe("comments", () => {
  const saved = outPath("comments");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  test("adds a note and a highlight in read view, and the saved PDF has them", async ({ app }) => {
    const { page } = app;
    await openInReader(app, FIXTURES.sample, 3);

    // A sticky note in the empty lower half of page 1.
    await tool(page, "Note").click();
    await show(page, 1, 420);
    const spot = await at(page, 1, 120, 400);
    await page.mouse.click(spot.x, spot.y);
    const text = page.getByRole("textbox", { name: "Comment text" });
    await expect(text).toBeFocused();
    await text.fill("Checked by the end-to-end test");
    // Clicking elsewhere with the Note tool still on keeps the note and places a new
    // one there, like Add text; Esc drops the new one while it is empty.
    const elsewhere = await at(page, 1, 400, 300);
    await page.mouse.click(elsewhere.x, elsewhere.y);
    await expect(page.getByRole("dialog", { name: "New note" })).toBeVisible();
    await expect(text).toBeFocused();
    await text.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId(/^annot-nova-note-/)).toHaveCount(1);
    await expect(unsavedDot(page)).toHaveCount(1);

    // With the Note tool still on, clicking the note reopens it for editing.
    await page.getByTestId(/^annot-nova-note-/).click();
    await expect(text).toHaveValue("Checked by the end-to-end test");
    await text.fill("Checked by the end-to-end test, edited");
    await page.getByRole("dialog", { name: "Note" }).getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Drag it 200 pt right and 60 pt down: its corner goes from (110, 390) to (310, 450).
    const grab = await at(page, 1, 120, 400);
    const drop = await at(page, 1, 320, 460);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Highlight the heading (baseline 72 pt from the top, 20 pt type).
    await page.locator(".doc-scroll").evaluate((el) => (el.scrollTop = 0));
    await tool(page, "Highlight").click();
    const from = await at(page, 1, 74, 64);
    const to = await at(page, 1, 260, 64);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    // A comment on the highlight marks it with a badge.
    const hlCard = page.getByRole("dialog", { name: "Highlight" });
    await expect(hlCard).toBeVisible();
    await expect(page.locator("[data-kind=badge]")).toHaveCount(0);
    await text.fill("Heading");
    await hlCard.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator("[data-kind=badge]")).toHaveCount(1);

    const list = await marks(page);
    await expect(list.getByRole("button")).toHaveCount(2);
    await expect(list.getByRole("button", { name: /edited/ })).toContainText("Unsaved");

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, `Saved to ${basename(dirname(saved))}`)).toBeVisible();

    const fresh = await launchApp({ grants: [saved] });
    try {
      await openInReader(fresh, saved, 3);
      const again = await marks(fresh.page);
      const note = again.getByRole("button", { name: /Checked by the end-to-end test, edited/ });
      await expect(note).toBeVisible();
      await expect(note).not.toContainText("Unsaved");
      await expect(again.getByRole("button", { name: /Highlight/ })).toBeVisible();
      // The highlight's comment is in the file, so it has its badge here too.
      await expect(fresh.page.locator("[data-kind=badge]")).toHaveCount(1);

      // The note is where it was dragged to.
      // Polled: the fresh window may still be settling to its maximized size, which
      // re-centres the page under the note between two measurements.
      const hit = fresh.page.locator('[data-testid^="file-annot-"][data-tip^="Checked by"]');
      await expect
        .poll(async () => {
          const box = (await hit.boundingBox())!;
          const corner = await at(fresh.page, 1, 310, 450);
          return Math.max(Math.abs(box.x - corner.x), Math.abs(box.y - corner.y));
        })
        .toBeLessThan(3);

      // Comments read from the file open in a card, and can be deleted.
      await note.click();
      await expect(fresh.page.getByRole("textbox", { name: "Comment text" })).toHaveValue("Checked by the end-to-end test, edited");
      await fresh.page.getByRole("button", { name: "Delete comment" }).click();
      await expect(again.getByRole("button")).toHaveCount(1);
      await expect(unsavedDot(fresh.page)).toHaveCount(1);
    } finally {
      await fresh.close();
    }
  });
});

test.describe("drawings", () => {
  const saved = outPath("drawings");
  test.use({ appOptions: { grants: [FIXTURES.sample], saveTo: saved } });

  test("a drawing over the watermark can be picked and dragged, and the saved PDF has it moved", async ({ app }) => {
    const { page } = app;
    await openInReader(app, FIXTURES.sample, 3);

    // A V drawn across page 1's "SAMPLE" watermark (a text object, on the edit layer).
    await tool(page, "Draw").click();
    await show(page, 1, 440);
    const stroke = [
      [230, 400],
      [280, 480],
      [330, 400],
    ];
    const first = await at(page, 1, stroke[0][0], stroke[0][1]);
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    for (const [x, y] of stroke.slice(1)) {
      const p = await at(page, 1, x, y);
      await page.mouse.move(p.x, p.y, { steps: 10 });
    }
    await page.mouse.up();
    await expect(unsavedDot(page)).toHaveCount(1);

    // With Draw on, drawings take no clicks, so another can be drawn over one; the
    // Pointer picks them.
    await tool(page, "Pointer").click();
    const drawing = page.getByTestId(/^annot-nova-ink-/);
    await expect(drawing).toHaveCount(1);

    // With Edit's Pointer, the drawing's strokes sit above the watermark's box;
    // between the strokes the watermark is still what is under the pointer.
    await showView(page, "Edit");
    await expect(tool(page, "Pointer")).toHaveAttribute("aria-pressed", "true");
    const topAt = async (x: number, y: number) => {
      const p = await at(page, 1, x, y);
      return page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return el?.closest(".annot-hit") ? "comment" : el?.closest(".ov-loose") ? "watermark" : "other";
      }, p);
    };
    // Polled: the watermark's box shows once the page's text has loaded.
    await expect.poll(() => topAt(280, 410)).toBe("watermark");
    expect(await topAt(255, 440)).toBe("comment");
    const onStroke = await at(page, 1, 255, 440);
    await page.mouse.click(onStroke.x, onStroke.y);
    const card = page.getByRole("dialog", { name: "Drawing" });
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Drag it 100 pt right and 150 pt down by its stroke.
    const grab = await at(page, 1, 255, 440);
    const drop = await at(page, 1, 355, 590);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(unsavedDot(page)).toHaveCount(1);

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, `Saved to ${basename(dirname(saved))}`)).toBeVisible();

    const fresh = await launchApp({ grants: [saved] });
    try {
      await openInReader(fresh, saved, 3);
      await show(fresh.page, 1, 590);
      // Read back from the file (display space, in points), the drawing starts where it
      // was dragged to: the V's left end at (330, 550).
      const hit = fresh.page.locator('g[data-testid^="file-annot-"]');
      await expect(hit).toHaveCount(1);
      const points = (await hit.locator("polyline").first().getAttribute("points"))!;
      const [x, y] = points.split(" ")[0].split(",").map(Number);
      expect(Math.abs(x - 330)).toBeLessThan(2);
      expect(Math.abs(y - 550)).toBeLessThan(2);
      // It is picked by its stroke there too.
      const p = await at(fresh.page, 1, 355, 590);
      await fresh.page.mouse.click(p.x, p.y);
      await expect(fresh.page.getByRole("dialog", { name: "Drawing" })).toBeVisible();
    } finally {
      await fresh.close();
    }
  });
});
