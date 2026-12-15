import { FIXTURES } from "./paths";
import type { Page } from "@playwright/test";
import { docBar, docTab, expect, pageBar, pageField, showView, sidebar, test, toast } from "./app";

const docTabs = (page: Page) => page.getByRole("tablist", { name: "Open documents" }).getByRole("tab");

test.use({ appOptions: { grants: [FIXTURES.sample, FIXTURES.second, FIXTURES.notPdf] } });

test("starts with the empty window: nothing open", async ({ app }) => {
  const { page } = app;
  await expect(page).toHaveTitle("NovaQuire");
  // Home is the empty window: no recent files yet.
  await expect(page.getByText("No recent files")).toBeVisible();
  // Opening goes through the top bar's Open button (Jasper, 2026-12-14).
  await expect(page.getByRole("button", { name: "Open PDF" })).toHaveCount(0);
  // No Library any more (Jasper, 2026-12-14).
  await expect(page.getByRole("button", { name: "Library", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tablist", { name: "Open documents" })).toHaveCount(0);
  // Real backend: the font list comes from the system.
  await page.getByRole("button", { name: /Commands/ }).click();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("opens a dropped PDF and renders its pages with PDFium", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect(pageField(page)).toHaveAttribute("data-tip", "Page 1 of 3, Letter Portrait");
  const img = page.getByAltText("Page 1");
  await expect(img).toBeVisible();
  // A real decoded image, not a placeholder.
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(400);
  await expect(page.getByRole("button", { name: "Go to page 3" })).toBeVisible();
});

test("dragging files over the window shows the drop overlay until they leave or drop", async ({ app }) => {
  const { page } = app;
  const overlay = page.getByText("Drop to open");
  await app.dragHover(true);
  await expect(overlay).toBeVisible();
  await app.dragHover(false);
  await expect(overlay).toBeHidden();
  // A drop: the native handler hides the overlay, then hands over the files.
  await app.dragHover(true);
  await app.dragHover(false);
  await app.drop([FIXTURES.sample]);
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect(overlay).toBeHidden();
});

test("each opened file gets its own tab with its own pages", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  await app.drop([FIXTURES.second]);
  await expect(docTab(page, "second.pdf")).toBeVisible();
  await expect(docTabs(page)).toHaveText([/sample\.pdf/, /second\.pdf/]);
  await expect(pageField(page)).toHaveAttribute("data-tip", "Page 1 of 2, A4 Portrait");

  await docTabs(page).filter({ hasText: "sample.pdf" }).click();
  await expect(pageField(page)).toHaveAttribute("data-tip", "Page 1 of 3, Letter Portrait");
  await page.keyboard.press("Control+Tab");
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 2\b/);

  await page.keyboard.press("Control+W");
  await expect(docTabs(page)).toHaveText([/sample\.pdf/]);
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 3\b/);
  await expect(page.getByAltText("Page 1")).toBeVisible();
});

test("Open picks files into new tabs; opening one again switches to its tab", async ({ app }) => {
  const { page } = app;
  app.pick([FIXTURES.sample, FIXTURES.second]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(docTabs(page)).toHaveText([/sample\.pdf/, /second\.pdf/]);
  // The backend recognises the same unchanged file and hands back its document.
  app.pick([FIXTURES.sample]);
  await page.keyboard.press("Control+O");
  await expect(toast(page, "sample.pdf already open")).toBeVisible();
  await expect(docTabs(page)).toHaveCount(2);
  await expect(docTabs(page).and(page.locator("[aria-selected=true]"))).toContainText("sample.pdf");
});

test("Merge appends another file to the current tab", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  app.pick([FIXTURES.second]);
  await page.getByRole("button", { name: /Commands/ }).click();
  await page.getByText("Merge PDFs…").click();
  await expect(toast(page, "Merged second.pdf (2 pages)")).toBeVisible();
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 5\b/);
  await expect(docTabs(page)).toHaveCount(1);
  await expect(page.locator(".doc-tab .count")).toHaveText("+1");
});

test("Merge PDFs with nothing open combines the picked files into one tab", async ({ app }) => {
  const { page } = app;
  // The Library and its Merge PDFs button went with the restyle: Commands has it.
  app.pick([FIXTURES.sample, FIXTURES.second]);
  await page.getByRole("button", { name: /Commands/ }).click();
  const merge = page.getByRole("option", { name: /^Merge PDFs…/ });
  await expect(merge).toHaveAttribute("aria-description", "Combine files into one new tab");
  await merge.click();
  await expect(toast(page, "Merged 2 files (5 pages)")).toBeVisible();
  // Straight into the document workspace, one tab holding both files.
  await expect(docBar(page)).toBeVisible();
  await expect(docTabs(page)).toHaveCount(1);
  await expect(page.locator(".doc-tab .count")).toHaveText("+1");
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 5\b/);
  // Jumping to a page from the other file renders it.
  await (await sidebar(page)).getByRole("button", { name: "Go to page 5" }).click();
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 5 of 5\b/);
  const img = page.getByAltText("Page 5");
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(400);
});

test("clicking a tab shows its document", async ({ app }) => {
  const { page } = app;
  app.pick([FIXTURES.sample, FIXTURES.second]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(docTabs(page)).toHaveCount(2);
  await docTabs(page).filter({ hasText: "sample.pdf" }).click();
  await expect(docBar(page)).toBeVisible();
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 3\b/);
  await expect(page.getByAltText("Page 1")).toBeVisible();
});

test("the view switch moves between the document and Organize", async ({ app }) => {
  const { page } = app;
  // No document, no views to switch between.
  await expect(page.getByRole("group", { name: "View" })).toHaveCount(0);
  await app.drop([FIXTURES.sample]);
  await expect(page.getByAltText("Page 1")).toBeVisible();
  const view = page.getByRole("group", { name: "View" });
  // A file opens in Read; Edit and Organize are one click away.
  await expect(view.getByRole("button")).toHaveCount(3);
  await expect(view.getByRole("button", { name: "Read" })).toHaveAttribute("aria-pressed", "true");
  await showView(page, "Edit");
  await expect(docBar(page).getByRole("button", { name: "Add text", exact: true })).toBeVisible();

  await showView(page, "Organize");
  await expect(pageBar(page)).toBeVisible();
  await expect(docBar(page)).toHaveCount(0);
  await showView(page, "Edit");
  await expect(docBar(page)).toBeVisible();
});

test("settings: the gear opens the Settings page; the top bar switches the theme", async ({ app }) => {
  const { page } = app;
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("switch", { name: "Sanitize on save" })).toBeChecked();
  await expect(page.getByRole("switch", { name: "Remember recent files" })).toBeChecked();
  // Settings hides the tab bar; the gear now closes it.
  await expect(page.getByRole("button", { name: "Open in new tab" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(page.getByRole("button", { name: "Open in new tab" })).toBeVisible();
  // A fresh profile starts dark on a dark system; the button flips it either way.
  const light = async () => (await page.locator("html").getAttribute("class"))?.includes("light") ?? false;
  const before = await light();
  await page.getByRole("button", { name: /^Switch to (light|dark) theme$/ }).click();
  await expect.poll(light).toBe(!before);
  await page.getByRole("button", { name: /^Switch to (light|dark) theme$/ }).click();
  await expect.poll(light).toBe(before);
  // Esc leaves Settings too.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Settings" })).toHaveAttribute("aria-pressed", "false");
});

test("Ctrl+F finds text in the document with real PDFium text", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(page.getByAltText("Page 1")).toBeVisible();
  await page.keyboard.press("Control+F");
  const box = page.getByRole("textbox", { name: "Find in document" });
  await expect(box).toBeFocused();
  // Case does not matter, and the phrase is found on page 1.
  await box.fill("QUARTERLY field");
  await expect(page.locator(".find-status")).toHaveText(/^1 of \d+$/);
  await expect(page.locator('.page-surface[data-page="1"] .find-hit.active')).not.toHaveCount(0);
  await box.fill("no such words here");
  await expect(page.locator(".find-status")).toHaveText("No results");
  await expect(page.locator(".find-hit")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
});

test("rejects a file that is not a PDF", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.notPdf]);
  await expect(toast(page, "Couldn't open not-a.pdf")).toContainText("This file isn't a PDF.");
  await expect(page.getByRole("tablist", { name: "Open documents" })).toHaveCount(0);
});

test("refuses paths the user never dropped (UI cannot read arbitrary files)", async ({ app }) => {
  const { page } = app;
  // A real PDF, but not granted by the native drop handler.
  const outcome = await page.evaluate(async () => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } })
      .__TAURI_INTERNALS__;
    return internals.invoke("open_dropped", { paths: ["C:\\Windows\\System32\\drivers\\etc\\hosts.pdf"] });
  });
  expect(outcome).toEqual([
    { fileName: "hosts.pdf", document: null, error: "This file was not dropped onto the window." },
  ]);
  // A grant is single-use.
  await app.drop([FIXTURES.sample]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  await app.drop([FIXTURES.sample]);
  await expect(toast(page, "This file was not dropped onto the window.")).toBeVisible();
});

// Overlapping drops are applied in drop order (App.tsx "files-dropped" handler).
test("a second drop while the first file is still opening opens both, in order", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await app.drop([FIXTURES.second]); // immediately, before sample.pdf has opened
  await expect(docTabs(page)).toHaveText([/sample\.pdf/, /second\.pdf/], { timeout: 8_000 });
});

/** Opens Commands, searches and runs the first match with Enter. */
async function command(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  await page.getByRole("textbox", { name: "Search commands" }).fill(text);
  await expect(page.getByRole("option").first()).toContainText(text, { ignoreCase: true });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toHaveCount(0);
}

test("Commands: previous tab, zoom, Go to page, interface size and Settings sections", async ({ app }) => {
  const { page } = app;
  await app.drop([FIXTURES.sample]);
  await expect(pageField(page)).toHaveAttribute("data-tip", / of 3\b/);
  await app.drop([FIXTURES.second]);
  await expect(docTab(page, "second.pdf")).toBeVisible();
  await command(page, "previous tab");
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 3\b/);

  // Zoom, as the zoom group: Fit width only once the page no longer fits.
  const zoom = docBar(page).getByRole("textbox", { name: "Zoom" });
  const fit = await zoom.inputValue();
  await command(page, "zoom in");
  await expect.poll(async () => Number(await zoom.inputValue())).toBeGreaterThan(Number(fit));
  await command(page, "fit width");
  await expect(zoom).toHaveValue(fit);
  await command(page, "actual size");
  await expect(zoom).toHaveValue("100");

  // Go to page: the page field has the caret, its number selected, so typing replaces it.
  await command(page, "go to page");
  const field = docBar(page).getByRole("textbox", { name: "Page number" });
  await expect(field).toBeFocused();
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 2 of 3\b/);

  // Interface size: the same steps as Settings › Appearance, which a section command opens.
  await command(page, "make interface larger");
  await command(page, "settings: appearance");
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(nav.getByRole("button", { name: "Appearance" })).toHaveAttribute("aria-current", "true");
  const appearance = page.getByRole("region", { name: "Appearance" });
  await expect(appearance.getByRole("button", { name: "110%" })).toHaveAttribute("aria-pressed", "true");
  await command(page, "reset interface size");
  await expect(appearance.getByRole("button", { name: "100%" })).toHaveAttribute("aria-pressed", "true");
  await command(page, "settings: about");
  await expect(nav.getByRole("button", { name: "About" })).toHaveAttribute("aria-current", "true");
});
