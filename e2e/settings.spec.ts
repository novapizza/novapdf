// Settings › General and Documents (from v0.4.0's Settings dialog): each choice
// changes what the real app does, and stays after a reload (the WebView profile,
// and so localStorage, is kept for one launch).
import type { Page } from "@playwright/test";
import { FIXTURES } from "./paths";
import { docTab, expect, pageBar, pageField, showView, test } from "./app";

const openSettings = async (page: Page) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
};
const closeSettings = (page: Page) => page.getByRole("button", { name: "Close settings" }).click();
/** A segmented control's option in one Settings section. */
const choose = (page: Page, section: string, option: string) =>
  page.getByRole("region", { name: section }).getByRole("button", { name: option, exact: true }).click();
const tabs = (page: Page) => page.getByRole("tablist", { name: "Open documents" }).getByRole("tab");

test("Documents: files open in the chosen view, at the chosen zoom", async ({ app }) => {
  const { page } = app;
  await openSettings(page);
  await choose(page, "Documents", "Organize");
  await choose(page, "Documents", "100%");
  await closeSettings(page);

  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect(pageBar(page)).toBeVisible();

  await showView(page, "Edit");
  await expect(page.getByRole("textbox", { name: "Zoom" })).toHaveValue("100");
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 3/);

  // Kept after a reload.
  await page.reload();
  await openSettings(page);
  await expect(page.getByRole("region", { name: "Documents" }).getByRole("button", { name: "100%", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("Replace tab: a second file takes the place of the first", async ({ app }) => {
  const { page } = app;
  await openSettings(page);
  await choose(page, "Documents", "Replace tab");
  await closeSettings(page);

  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  app.pick([FIXTURES.second]);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(docTab(page, "second.pdf")).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
});

test("Last file: the app starts with the file opened last", async ({ app }) => {
  const { page } = app;
  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await openSettings(page);
  await choose(page, "General", "Last file");
  await closeSettings(page);

  await page.reload();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
  await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 3/);
});
