// Printing: Ctrl+P prints the document's pages as the PDF engine renders them, never
// the app's own interface. The system print dialog cannot be driven from a test, so
// window.print is replaced by a recorder that checks what the dialog would get.
import { FIXTURES } from "./paths";
import { expect, pageField, showView, test } from "./app";

test.use({ appOptions: { grants: [FIXTURES.sample] } });

declare global {
  interface Window {
    __printed?: { pages: number; widths: number[] }[];
  }
}

test("Ctrl+P prints every page, turned as in the workspace, and none of the app", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(pageField(page)).toHaveAttribute("data-tip", /of 3\b/);

  // Turn page 1 on its side (Organize comes in with the current page selected): it
  // must print turned, like a save would write it.
  await showView(page, "Organize");
  await page.keyboard.press("r");

  await page.evaluate(() => {
    window.__printed = [];
    window.print = () => {
      const imgs = [...document.querySelectorAll<HTMLImageElement>("#print-root img.print-page")];
      window.__printed!.push({ pages: imgs.length, widths: imgs.map((i) => i.naturalWidth) });
    };
  });
  await page.keyboard.press("Control+P");
  await expect.poll(() => page.evaluate(() => window.__printed!.length)).toBe(1);

  const [job] = await page.evaluate(() => window.__printed!);
  expect(job.pages).toBe(3);
  // Rendered at print resolution (Letter at 150 dpi is 1275 px wide; turned, 1650).
  expect(job.widths).toEqual([1650, 1275, 1275]);

  // In print media only the page images show.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeHidden();
  await expect(page.locator("#print-root img.print-page").first()).toBeVisible();
  // Every page flows past the first sheet: nothing clips the document to one
  // viewport (the app's own html/body are overflow: hidden on screen).
  const flow = await page.evaluate(() => {
    const html = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    return {
      overflow: [html.overflowY, body.overflowY],
      fits: document.body.scrollHeight <= document.body.clientHeight,
      pagesTall: document.querySelector("#print-root")!.getBoundingClientRect().height / window.innerHeight,
    };
  });
  expect(flow.overflow).toEqual(["visible", "visible"]);
  expect(flow.fits).toBe(true);
  expect(flow.pagesTall).toBeGreaterThanOrEqual(2.9);
  await page.emulateMedia({ media: "screen" });

  // When printing ends the pages are taken down again.
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.locator("#print-root")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Preparing to print" })).toHaveCount(0);
});
