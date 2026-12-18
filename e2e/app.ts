// Launches the real NovaQuire debug build and connects Playwright to its WebView2.
//
// Debug-build hooks used here (both compiled out of release builds):
//   NOVAPDF_DEV_OPEN     ';'-separated paths pre-granted as if dropped on the window.
//                        Tests then emit the same "files-dropped" event the native
//                        drop handler emits, so opening goes through the real path.
//   NOVAPDF_DEV_SAVE_TO  "Save as…" writes here instead of showing the native dialog.
//   NOVAPDF_DEV_PICK     A text file of paths (one per line) that Open and Merge
//                        "pick" instead of showing the native dialog. `app.pick()`
//                        writes it before each pick.
//   NOVAPDF_DEV_PICK_FOLDER  A text file whose first line is the folder the "choose a Home
//                        folder" dialog returns; empty means cancel. `app.pickFolder()`
//                        writes it before each choice.
//   NOVAPDF_DEV_MULTI_INSTANCE  Turns off the one-app-at-a-time lock, so a test can
//                        open a second app to check a save. Set unless `singleInstance`.
import { test as base, chromium, expect, type Browser, type Page } from "@playwright/test";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_EXE, WORK_DIR } from "./paths";

export interface AppOptions {
  /** Files the app may open (as if dropped). */
  grants?: string[];
  /** Where Save as… writes. */
  saveTo?: string;
  /** Keep the release behaviour: a second launch focuses this app and exits. */
  singleInstance?: boolean;
  /** Command-line arguments, as the OS passes a double-clicked file. */
  args?: string[];
  /** The app's data folder (the recent files list). Pass the same folder to two
   *  launches to see what one left for the next; by default each launch gets its own,
   *  so tests never read or change the developer's own list. */
  dataDir?: string;
}

export interface App {
  page: Page;
  /** Opens files through the drop path. Each path must be in `grants`. */
  drop(paths: string[]): Promise<void>;
  /** Sends what the native handler sends when a file drag enters (true) or leaves (false). */
  dragHover(over: boolean): Promise<void>;
  /** Sets the files the next Open or Merge dialog returns. */
  pick(paths: string[]): void;
  /** Sets the folder the next Home folder dialog returns (null: the user cancels). */
  pickFolder(dir: string | null): void;
  /** Sets the picture the next Replace picture… dialog returns (null: the user cancels). */
  pickImage(path: string | null): void;
  close(): Promise<void>;
}

let nextPort = 9300 + Math.floor(Math.random() * 500);

/** Emits a backend event into the app, as the native window handlers do. */
async function emit(page: Page, event: string, payload: unknown) {
  await page.evaluate(
    async ([event, payload]) => {
      const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } })
        .__TAURI_INTERNALS__;
      await internals.invoke("plugin:event|emit", { event, payload });
    },
    [event, payload] as const,
  );
}

async function waitForDevtools(port: number, child: ChildProcess, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode != null) throw new Error(`App exited early with code ${child.exitCode}`);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`WebView2 DevTools did not come up on port ${port}`);
}

export async function launchApp(opts: AppOptions = {}): Promise<App> {
  const port = nextPort++;
  mkdirSync(WORK_DIR, { recursive: true });
  const profile = mkdtempSync(join(WORK_DIR, "profile-"));
  const pickFile = join(profile, "pick.txt");
  writeFileSync(pickFile, "");
  const folderFile = join(profile, "folder.txt");
  writeFileSync(folderFile, "");
  const imageFile = join(profile, "image.txt");
  writeFileSync(imageFile, "");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NOVAPDF_DEV_OPEN: (opts.grants ?? []).join(";"),
    NOVAPDF_DEV_SAVE_TO: opts.saveTo ?? "",
    NOVAPDF_DEV_PICK: pickFile,
    NOVAPDF_DEV_PICK_FOLDER: folderFile,
    NOVAPDF_DEV_PICK_IMAGE: imageFile,
    NOVAPDF_DEV_MULTI_INSTANCE: opts.singleInstance ? "" : "1",
    NOVAPDF_DEV_DATA_DIR: opts.dataDir ?? profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    // A fresh profile per launch: no theme or storage carried between tests.
    WEBVIEW2_USER_DATA_FOLDER: profile,
  };
  const child = spawn(APP_EXE, opts.args ?? [], { env, stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (d) => (stderr += d));

  let browser: Browser | undefined;
  const close = async () => {
    await browser?.close().catch(() => {});
    if (child.exitCode == null && child.pid) {
      try {
        // /T also ends the PDF workers and WebView2 processes the app started.
        execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        /* already gone */
      }
    }
    // WebView2 may hold the profile briefly after exit; leftovers are harmless.
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* still locked */
    }
  };

  try {
    await waitForDevtools(port, child);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page = await findAppPage(browser);
    await expect(page.locator(".app")).toBeVisible();
    return {
      page,
      close,
      async drop(paths) {
        await emit(page, "files-dropped", paths);
      },
      async dragHover(over) {
        await emit(page, "drag-hover", over);
      },
      pick(paths) {
        writeFileSync(pickFile, paths.join("\n"));
      },
      pickFolder(dir) {
        writeFileSync(folderFile, dir ?? "");
      },
      pickImage(path) {
        writeFileSync(imageFile, path ?? "");
      },
    };
  } catch (e) {
    await close();
    throw new Error(`${(e as Error).message}\n--- app stderr ---\n${stderr}`);
  }
}

async function findAppPage(browser: Browser): Promise<Page> {
  const until = Date.now() + 30_000;
  while (Date.now() < until) {
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) if (p.url().startsWith("http://localhost:1420")) return p;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("The NovaQuire window did not load http://localhost:1420");
}

/** `test` with an `app` fixture launched per test and closed after it. */
export const test = base.extend<{ appOptions: AppOptions; app: App }>({
  appOptions: [{}, { option: true }],
  app: async ({ appOptions }, use) => {
    const app = await launchApp(appOptions);
    try {
      await use(app);
    } finally {
      await app.close();
    }
  },
});
export { expect };

/** A document's tab, by file name. Opening a file shows its tab, and no toast. */
export const docTab = (page: Page, name: string) =>
  page.getByRole("tablist", { name: "Open documents" }).getByRole("tab").filter({ hasText: name });
/** A card on the Home page, by file name. */
export const homeCard = (page: Page, name: string) =>
  page.getByRole("list", { name: "Home" }).getByRole("button", { name, exact: true });
/** Toast messages. */
export const toast = (page: Page, text: string | RegExp) => page.locator(".toast", { hasText: text });

/** Switches the view with the Edit | Organize control in the top bar. */
/** Switches the top bar's Read | Edit | Organize, and waits until it shows the switch. */
export async function showView(page: Page, name: "Read" | "Edit" | "Organize") {
  const button = page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** The document's floating bar. */
export const docBar = (page: Page) => page.getByRole("toolbar", { name: "Document tools" });
/** The sidebar (Pages | Outline | Comments), always shown. */
export async function sidebar(page: Page) {
  const panel = page.getByRole("complementary", { name: "Pages" });
  await expect(panel).toBeVisible();
  return panel;
}
/** Organize's floating bar. */
export const pageBar = (page: Page) => page.getByRole("toolbar", { name: "Page tools" });
/** The page field in the document bar's page group. Its tooltip (`data-tip`)
 *  says "Page 1 of 3, A4 Portrait": the status bar's page line and paper size. */
export const pageField = (page: Page) =>
  docBar(page)
    .getByRole("group", { name: "Page" })
    .locator("[data-tip]", { has: page.getByRole("textbox", { name: "Page number" }) });
/** Organize's page cards. */
export const pageCards = (page: Page) => page.locator(".thumb[data-id]");
/** Organize's Delete button while pages are selected ("Delete 3 pages"), the one on show
 *  (not the bar's hidden measuring copy). Its name carries the selection count. */
export const deleteSelected = (page: Page) =>
  pageBar(page).getByRole("button", { name: /^Delete \d+ pages?$/ }).filter({ visible: true });
/** The unsaved dot on the tab in front. */
export const unsavedDot = (page: Page) =>
  page.getByRole("tablist", { name: "Open documents" }).getByRole("tab", { selected: true }).getByRole("img", { name: "Unsaved" });
/** Picks a tool in the document bar and waits until it is on: in Read "Pointer",
 *  "Note", "Highlight", "Draw"; in Edit "Pointer", "Add text". */
export async function pickTool(page: Page, name: string) {
  const button = docBar(page).getByRole("button", { name, exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}
