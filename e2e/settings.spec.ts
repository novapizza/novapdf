// The Settings dialog: each choice changes what the real app does, and stays after
// a reload (the WebView profile, and so localStorage, is kept for one launch).
import type { Page } from "@playwright/test";
import { FIXTURES } from "./paths";
import { expect, statusBar, test, toast } from "./app";

const openSettings = async (page: Page) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
};
const closeSettings = (page: Page) => page.getByRole("button", { name: "Close settings" }).click();
const choose = (page: Page, group: string, option: string) =>
  page.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option }).click();
const goTo = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Settings pages" }).getByRole("button", { name }).click();
const tabs = (page: Page) => page.getByRole("tablist", { name: "Open documents" }).getByRole("tab");

test("viewing settings: files open in the chosen view, at the chosen zoom, without thumbnails", async ({ app }) => {
  const { page } = app;
  await openSettings(page);
  await goTo(page, "Viewing");
  await choose(page, "Open documents in", "Organize");
  await choose(page, "Default zoom", "100%");
  await page.getByRole("checkbox", { name: "Show page thumbnails" }).uncheck();
  await closeSettings(page);

  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(toast(page, "Opened sample.pdf (3 pages)")).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "View" }).getByRole("radio", { checked: true })).toHaveAccessibleName("Organize");

  await page.getByRole("radiogroup", { name: "View" }).getByRole("radio", { name: "Read" }).click();
  await expect(page.getByRole("toolbar", { name: "Page and zoom" })).toContainText("100%");
  await expect(page.getByRole("complementary", { name: "Pages" })).toHaveCount(0);

  // Kept after a reload.
  await page.reload();
  await openSettings(page);
  await goTo(page, "Viewing");
  await expect(page.getByRole("radiogroup", { name: "Default zoom" }).getByRole("radio", { name: "100%" })).toHaveAttribute("aria-checked", "true");
});

test("Replace tab: a second file takes the place of the first", async ({ app }) => {
  const { page } = app;
  await openSettings(page);
  await choose(page, "Open files in", "Replace tab");
  await closeSettings(page);

  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(toast(page, "Opened sample.pdf")).toBeVisible();
  app.pick([FIXTURES.second]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(toast(page, "Opened second.pdf")).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
  await expect(tabs(page).first()).toContainText("second.pdf");
});

test("Last file: the app starts with the file opened last", async ({ app }) => {
  const { page } = app;
  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(toast(page, "Opened sample.pdf (3 pages)")).toBeVisible();
  await openSettings(page);
  await choose(page, "When the app starts", "Last file");
  await closeSettings(page);

  await page.reload();
  await expect(toast(page, "Opened sample.pdf (3 pages)")).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
  await expect(statusBar(page)).toContainText("Page 1 of 3");
});
