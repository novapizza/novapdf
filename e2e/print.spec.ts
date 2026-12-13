// Printing: Ctrl+P prints the document's pages as the PDF engine renders them, never
// the app's own interface. The system print dialog cannot be driven from a test, so
// window.print is replaced by a recorder that checks what the dialog would get.
import { FIXTURES } from "./paths";
import { expect, statusBar, test, showView } from "./app";

test.use({ appOptions: { grants: [FIXTURES.sample] } });

declare global {
  interface Window {
    __printed?: { pages: number; widths: number[] }[];
  }
}

test("Ctrl+P prints every page, turned as in the workspace, and none of the app", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(statusBar(page)).toContainText("of 3");

  // Turn page 2 on its side: it must print turned, like a save would write it.
  await showView(page, "Organize");
  await page.getByLabel("Page 2", { exact: true }).click();
  await page.getByRole("button", { name: /Rotate \+90°/ }).click();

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
  expect(job.widths[0]).toBe(1275);
  expect(job.widths[1]).toBe(1650);
  expect(job.widths[2]).toBe(1275);

  // In print media only the page images show.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeHidden();
  await expect(page.locator("#print-root img.print-page").first()).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  // When printing ends the pages are taken down again.
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(page.locator("#print-root")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Preparing to print" })).toHaveCount(0);
});
