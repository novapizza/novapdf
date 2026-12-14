// Home: the page shown with no tab open, or over the tab in front when the Home
// button is pressed. It lists the recent files or a chosen folder as covers.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { FIXTURES, WORK_DIR } from "./paths";
import { docTab, expect, homeCard, test } from "./app";

function tempFolder(...files: string[]) {
  mkdirSync(WORK_DIR, { recursive: true });
  const dir = mkdtempSync(join(WORK_DIR, "home-"));
  for (const f of files) copyFileSync(f, join(dir, basename(f)));
  return dir;
}

const homeButton = (page: import("@playwright/test").Page) => page.getByRole("button", { name: "Home", exact: true });

test("Home shows recent covers and opens one in a tab", async ({ app }) => {
  const { page } = app;
  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await docTab(page, "sample.pdf").getByRole("button", { name: /^Close/ }).click();

  const card = homeCard(page, "sample.pdf");
  await expect(card).toBeVisible();
  await expect(card).toContainText("3 pages");
  await expect(card.locator("img")).toBeVisible();

  // Flip with the hover arrows: the meta line counts the page.
  await card.hover();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(card).toContainText("2 / 3");

  await card.click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();
  await expect(page.getByRole("list", { name: "Home" })).toHaveCount(0);
});

test("A home folder lists its PDFs; a broken one gets the failed card and a protected one the lock", async ({ app }) => {
  const { page } = app;
  const dir = tempFolder(FIXTURES.sample, FIXTURES.protected, FIXTURES.notPdf);
  try {
    app.pickFolder(dir);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "A folder" }).click();
    await page.getByRole("button", { name: "Close settings" }).click();

    await expect(homeCard(page, "sample.pdf")).toBeVisible();
    await expect(homeCard(page, "protected.pdf")).toBeVisible();
    await expect(homeCard(page, "not-a.pdf")).toBeVisible();
    await expect(homeCard(page, "not-a.pdf").getByRole("img", { name: "Couldn't render" })).toBeVisible();
    await expect(homeCard(page, "protected.pdf").getByRole("img", { name: "Protected" })).toBeVisible();

    await homeCard(page, "protected.pdf").click();
    await expect(page.getByRole("dialog", { name: "Enter password" })).toBeVisible();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A home folder that disappears offers Choose folder…", async ({ app }) => {
  const { page } = app;
  const dir = tempFolder(FIXTURES.sample);
  const next = tempFolder(FIXTURES.second);
  try {
    app.pickFolder(dir);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "A folder" }).click();
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(homeCard(page, "sample.pdf")).toBeVisible();

    rmSync(dir, { recursive: true, force: true });
    // Showing Home again lists the folder again.
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.getByText("Can't find this folder")).toBeVisible();

    app.pickFolder(next);
    await page.getByRole("button", { name: "Choose folder…" }).click();
    await expect(homeCard(page, "second.pdf")).toBeVisible();
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(next, { recursive: true, force: true });
  }
});

test("Home sits over the tab in front", async ({ app }) => {
  const { page } = app;
  app.pick([FIXTURES.sample]);
  await page.getByRole("button", { name: /^Open$/ }).click();
  await expect(docTab(page, "sample.pdf")).toBeVisible();

  await homeButton(page).click();
  await expect(page.getByRole("list", { name: "Home" })).toBeVisible();
  // The front tab keeps its selection while Home covers it.
  await expect(docTab(page, "sample.pdf")).toHaveAttribute("aria-selected", "true");

  // Merge with no document on screen combines the picked files into a new tab.
  app.pick([FIXTURES.second]);
  await page.keyboard.press("Control+Shift+O");
  await expect(docTab(page, "second.pdf")).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(2);
});
