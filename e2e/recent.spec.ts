// Recent files: the list lives in Rust and survives a relaunch; the UI opens an
// entry by id only. It shows in the menu behind the Open button's chevron
// (Jasper, 2026-12-14: the Library went; on macOS File › Open Recent too).
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { FIXTURES, WORK_DIR } from "./paths";
import { docTab, expect, homeCard, launchApp, pageField, test, toast } from "./app";

function dataDir() {
  mkdirSync(WORK_DIR, { recursive: true });
  return mkdtempSync(join(WORK_DIR, "data-"));
}

const chevron = (page: Page) => page.getByRole("button", { name: "Recent files" });
/** Opens the Open button's menu and returns it. */
async function openMenu(page: Page) {
  await chevron(page).click();
  const menu = page.getByRole("menu", { name: "Recent files" });
  await expect(menu).toBeVisible();
  return menu;
}

test("files opened in one session are listed in the next, and reopen from the Open menu", async () => {
  const data = dataDir();
  try {
    const first = await launchApp({ dataDir: data });
    try {
      first.pick([FIXTURES.sample, FIXTURES.second]);
      await first.page.getByRole("button", { name: /^Open$/ }).click();
      await expect(docTab(first.page, "second.pdf")).toBeVisible();
    } finally {
      await first.close();
    }

    const next = await launchApp({ dataDir: data });
    try {
      const { page } = next;
      // The empty window is Home: a card per recent file; the list is also in the menu.
      await expect(homeCard(page, "second.pdf")).toBeVisible();
      await expect(homeCard(page, "sample.pdf")).toBeVisible();
      let menu = await openMenu(page);
      const entries = menu.getByRole("menuitem");
      // Newest first (second.pdf was opened last), then Clear list, then Import Word file….
      await expect(entries).toHaveCount(4);
      await expect(entries.nth(0)).toContainText("second.pdf");
      await expect(entries.nth(1)).toContainText("sample.pdf");
      await expect(entries.nth(2)).toHaveText("Clear list");
      await expect(entries.nth(3)).toHaveText("Import Word file…");

      // No grant and no dialog: Rust opens it from its own list.
      await entries.nth(1).click();
      await expect(menu).toHaveCount(0);
      await expect(docTab(page, "sample.pdf")).toBeVisible();
      await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 3\b/);
      await expect(page.getByAltText("Page 1")).toBeVisible();

      // Reopening moved it to the top.
      menu = await openMenu(page);
      await expect(menu.getByRole("menuitem").nth(0)).toContainText("sample.pdf");

      // Keyboard: the first entry has focus, arrows move, Enter opens.
      await expect(menu.getByRole("menuitem").nth(0)).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(docTab(page, "second.pdf")).toBeVisible();

      // Esc closes the menu and puts focus back on the chevron.
      menu = await openMenu(page);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(chevron(page)).toBeFocused();

      // Remove one with its × under the pointer, then clear the rest.
      menu = await openMenu(page);
      await menu.getByRole("menuitem").nth(1).hover();
      await menu.getByRole("button", { name: "Remove sample.pdf from the list" }).click();
      // second.pdf, Clear list, Import Word file….
      await expect(menu.getByRole("menuitem")).toHaveCount(3);
      await menu.getByRole("menuitem", { name: "Clear list" }).click();
      menu = await openMenu(page);
      await expect(menu.getByRole("menuitem", { name: "No recent files" })).toBeDisabled();
    } finally {
      await next.close();
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test("a file that was deleted is reported and taken off the list", async () => {
  const data = dataDir();
  const copy = join(data, "temporary.pdf");
  copyFileSync(FIXTURES.sample, copy);
  try {
    const first = await launchApp({ dataDir: data });
    try {
      first.pick([copy]);
      await first.page.getByRole("button", { name: /^Open$/ }).click();
      await expect(docTab(first.page, "temporary.pdf")).toBeVisible();
    } finally {
      await first.close();
    }
    rmSync(copy);

    const next = await launchApp({ dataDir: data });
    try {
      const { page } = next;
      const menu = await openMenu(page);
      await menu.getByRole("menuitem", { name: /^temporary\.pdf/ }).click();
      await expect(toast(page, /Couldn't open temporary\.pdf/)).toBeVisible();
      await expect(page.getByRole("tablist", { name: "Open documents" })).toHaveCount(0);
      await expect((await openMenu(page)).getByRole("menuitem", { name: "No recent files" })).toBeDisabled();
    } finally {
      await next.close();
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test("turning the list off forgets it, and nothing is recorded while off", async () => {
  const data = dataDir();
  try {
    const app = await launchApp({ dataDir: data });
    try {
      const { page } = app;
      app.pick([FIXTURES.sample]);
      await page.getByRole("button", { name: /^Open$/ }).click();
      await expect(docTab(page, "sample.pdf")).toBeVisible();
      await page.getByRole("button", { name: "Settings" }).click();
      // Settings is a page now; its toggles are switches.
      const remember = page.getByRole("switch", { name: "Remember recent files" });
      await expect(remember).toBeChecked();
      await remember.click();
      await expect(remember).not.toBeChecked();
      await page.keyboard.press("Escape");
      // Off, the Open button stands alone.
      await expect(chevron(page)).toHaveCount(0);
      app.pick([FIXTURES.second]);
      await page.getByRole("button", { name: /^Open$/ }).click();
      await expect(docTab(page, "second.pdf")).toBeVisible();
      await expect(chevron(page)).toHaveCount(0);
    } finally {
      await app.close();
    }
    // Off is remembered across launches.
    const next = await launchApp({ dataDir: data });
    try {
      await expect(next.page.getByText("Recent files are off in Settings")).toBeVisible();
      await expect(chevron(next.page)).toHaveCount(0);
    } finally {
      await next.close();
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test("Commands opens a recent file and turns recent files off", async () => {
  const data = dataDir();
  try {
    const first = await launchApp({ dataDir: data });
    try {
      first.pick([FIXTURES.sample, FIXTURES.second]);
      await first.page.getByRole("button", { name: /^Open$/ }).click();
      await expect(docTab(first.page, "second.pdf")).toBeVisible();
    } finally {
      await first.close();
    }

    const next = await launchApp({ dataDir: data });
    try {
      const { page } = next;
      const search = page.getByRole("textbox", { name: "Search commands" });
      await page.keyboard.press("Control+k");
      await search.fill("open recent");
      // Newest first, as in the Open menu.
      const options = page.getByRole("option");
      await expect(options).toHaveCount(2);
      await expect(options.nth(0)).toContainText("Open recent: second.pdf");
      await expect(options.nth(1)).toContainText("Open recent: sample.pdf");
      await options.nth(1).click();
      await expect(docTab(page, "sample.pdf")).toBeVisible();
      await expect(pageField(page)).toHaveAttribute("data-tip", /^Page 1 of 3\b/);

      // Off clears the list, as the Settings toggle does.
      await page.keyboard.press("Control+k");
      await search.fill("turn off recent");
      await page.keyboard.press("Enter");
      await expect(chevron(page)).toHaveCount(0);
      await page.keyboard.press("Control+k");
      await search.fill("open recent");
      await expect(page.getByText("No commands found")).toBeVisible();
      await search.fill("turn on recent");
      await page.keyboard.press("Enter");
      await expect(chevron(page)).toBeVisible();
      await expect((await openMenu(page)).getByRole("menuitem", { name: "No recent files" })).toBeDisabled();
    } finally {
      await next.close();
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});
