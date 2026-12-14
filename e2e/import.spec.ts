// Word import: a .docx is converted to PDF in the sandboxed worker (docxide-pdf) and
// opens in its own tab. Open stays PDF-only. Needs the `docx` feature (on by default).
import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { FIXTURES, WORK_DIR } from "./paths";
import { docTab, expect, launchApp, pageField, test, toast } from "./app";

const docTabs = (page: Page) => page.getByRole("tablist", { name: "Open documents" }).getByRole("tab");
/** Import Word file… in the Open button's menu. */
const importWord = async (page: Page) => {
  await page.getByRole("button", { name: "Recent files" }).click();
  await page.getByRole("menuitem", { name: "Import Word file…" }).click();
};

function outPath(name: string) {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `${name}-${Date.now()}.pdf`);
}

test.describe("Import Word file", () => {
  const saved = outPath("imported");
  test.use({ appOptions: { saveTo: saved } });

  test("converts a picked Word file, shows its pages, and saves it as a PDF", async ({ app }) => {
    const { page } = app;
    app.pick([FIXTURES.letter]);
    await importWord(page);

    await expect(toast(page, "Converted letter.docx from Word")).toBeVisible();
    await expect(docTabs(page)).toHaveText([/letter\.docx/]);
    await expect(pageField(page)).toHaveAttribute("data-tip", "Page 1 of 2, Letter Portrait");
    // PDFium renders the converted page: a real decoded image.
    const img = page.getByAltText("Page 1");
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(400);

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, `Saved to ${basename(dirname(saved))}`)).toBeVisible();

    // The saved file is an ordinary PDF: a second app opens it as one.
    const fresh = await launchApp({ grants: [saved] });
    try {
      await fresh.drop([saved]);
      await expect(docTab(fresh.page, basename(saved))).toBeVisible();
      await expect(pageField(fresh.page)).toHaveAttribute("data-tip", "Page 1 of 2, Letter Portrait");
    } finally {
      await fresh.close();
    }
  });
});

test.describe("Word files and the PDF paths", () => {
  test.use({ appOptions: { grants: [FIXTURES.letter, FIXTURES.sample] } });

  test("a dropped Word file is converted, and a dropped PDF opens as before", async ({ app }) => {
    const { page } = app;
    await app.dragHover(true);
    await expect(page.getByText("Word files are converted to PDF first.")).toBeVisible();
    await app.dragHover(false);
    await app.drop([FIXTURES.sample, FIXTURES.letter]);
    await expect(toast(page, "Converted letter.docx from Word")).toBeVisible();
    await expect(docTabs(page)).toHaveCount(2);
    await expect(docTab(page, "sample.pdf")).toBeVisible();
  });

  test("Open takes PDFs only and points a Word file to Import", async ({ app }) => {
    const { page } = app;
    app.pick([FIXTURES.letter]);
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(toast(page, "Couldn't open letter.docx")).toContainText("It's a Word file. Use Import Word file to convert it to PDF.");
    await expect(page.getByRole("tablist", { name: "Open documents" }).getByRole("tab")).toHaveCount(0);
  });
});
