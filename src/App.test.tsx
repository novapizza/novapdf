// Integration tests: the whole UI against a fake backend (src/test/tauri.ts).
// The real backend + PDFium is exercised by the E2E suite in e2e/.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { UPDATE_CHECK_INTERVAL_MS } from "./lib/autoUpdate";
import type { RecentView, WatermarkScan } from "./lib/types";
import { tauriMock } from "./test/tauri";
import { APP_NAME } from "./lib/brand";
import { keyParts } from "./lib/keys";
import { JPEG_BYTES, doc, opened, pageText } from "./test/fixtures";
import { dismissToast } from "./lib/nova/toast";
import { folderName } from "./App";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("0.3.0") }));

let nextDoc = 1;
function backend() {
  tauriMock.handle("list_fonts", () => ["Helvetica", "Times", "Courier", "Arial"]);
  tauriMock.handle("render_page", () => JPEG_BYTES);
  tauriMock.handle("extract_page", () => pageText());
  tauriMock.handle("close_document", () => null);
  tauriMock.handle("layout_text", () => ({ lineStarts: [0] }));
  tauriMock.handle("take_launch_files", () => []);
  tauriMock.handle("list_annotations", (a) =>
    Array.from({ length: a.count as number }, (_, i) => ({ pageIndex: (a.first as number) + i, annots: [], more: 0 })),
  );
  tauriMock.handle("text_chars", () => ({ codes: [], boxes: [] }));
  tauriMock.handle("list_recent", () => recentList);
  tauriMock.handle("set_menu_state", () => null);
  tauriMock.handle("find_watermarks", () => ({ pages: [], markedObjects: 0, annotations: 0, matchingText: 0 }));
  // Home lists the recent files the fake backend reports.
  tauriMock.handle("list_home", () => ({
    source: "recent",
    folderName: null,
    state: recentList.enabled ? "ok" : "off",
    items: recentList.items.map((r) => ({ id: r.id, fileName: r.fileName, stamp: "1", open: false })),
  }));
  tauriMock.handle("render_cover", () => new Uint8Array([1, 0, 0, 0, ...new Uint8Array(JPEG_BYTES)]).buffer);
  tauriMock.handle("release_cover_hold", () => null);
  tauriMock.handle("open_home", (a) => opened(doc(nextDoc++, 2, recentList.items.find((r) => r.id === a.id)?.fileName ?? "home.pdf")));
}
/** What the fake backend reports as the recent files list. */
let recentList: RecentView = { enabled: true, items: [] };
const openReturns = (...docs: ReturnType<typeof doc>[]) =>
  tauriMock.handle("open_with_dialog", () => docs.map(opened));

/** The page field's tooltip in the document bar: "Page 1 of 3, Letter Portrait". */
const pageTip = () => screen.getByRole("textbox", { name: "Page number" }).closest("[data-tip]")!.getAttribute("data-tip");
/** The page cards in Organize. */
const cardCount = () => document.querySelectorAll(".thumb[data-id]").length;
/** How many pages are selected in Organize, read from the Delete button ("Delete 3 pages",
 *  not the bar's hidden measuring copy), or null with nothing selected. */
const selectedCount = () => {
  const name = within(screen.getByRole("toolbar", { name: "Page tools" }))
    .queryAllByRole("button", { name: /^Delete \d+ pages?$/ })
    .find((el) => !el.closest("[aria-hidden]"))
    ?.getAttribute("aria-label");
  return name ? Number(name.split(" ")[1]) : null;
};
/** The unsaved dot on the tab in front. */
const unsavedDot = () => within(within(tabList()!).getByRole("tab", { selected: true })).queryByRole("img", { name: "Unsaved" });
/** A key press as the browser delivers it: on the focused element, bubbling to window. */
const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init);
/** Switches the view with the Read | Edit | Organize control in the top bar. */
const nav = (name: "Read" | "Edit" | "Organize") =>
  userEvent.click(within(screen.getByRole("group", { name: "View" })).getByRole("button", { name }));
/** Home's empty state with no recent files. */
const homeEmpty = () => screen.queryByText("No recent files");
/** Home's cards. */
const homeList = () => screen.queryByRole("list", { name: "Home" });
/** A command in the open palette by its title (its name goes on with its key caps). */
const option = (title: string) =>
  screen.queryAllByRole("option").find((o) => o.querySelector(".truncate")!.textContent === title) ?? null;
/** The titles of the commands the open palette lists. */
const optionNames = () => screen.queryAllByRole("option").map((o) => o.querySelector(".truncate")!.textContent);
/** A click in the macOS menu bar: Rust sends the UI a "menu" event. */
const menuClick = (payload: unknown) => act(() => tauriMock.emit("menu", payload));
/** Opens the Settings page with the gear, if it is not showing. */
const openSettings = async () => {
  if (screen.queryByRole("button", { name: "Settings" })) await userEvent.click(screen.getByRole("button", { name: "Settings" }));
};
const toggle = (name: string) => screen.getByRole("switch", { name });
/** The unsaved-changes prompt, by its title. */
const prompt = (title: string | RegExp) => screen.findByRole("dialog", { name: title });
const tabList = () => screen.queryByRole("tablist", { name: "Open documents" });
const docTab = (name: RegExp) => within(tabList()!).getByRole("tab", { name });
const tabNames = () => (tabList() ? within(tabList()!).queryAllByRole("tab") : []).map((t) => t.querySelector(".name")!.textContent);
/** Waits for a tab: opening a file shows its tab, and no toast. */
const findTab = (name: string) => waitFor(() => expect(tabNames()).toContain(name));
const activeTabName = () => within(tabList()!).getByRole("tab", { selected: true }).querySelector(".name")!.textContent;

async function openDoc(pages = 3, name = "report.pdf") {
  const d = doc(nextDoc++, pages, name);
  openReturns(d);
  await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
  await findTab(name);
  return d;
}

beforeEach(() => {
  recentList = { enabled: true, items: [] };
  backend();
});
afterEach(() => {
  act(() => dismissToast());
  document.documentElement.classList.remove("light");
});

describe("App: start and open", () => {
  it("starts on Home: nothing open, the recent files as covers", async () => {
    recentList = { enabled: true, items: [{ id: 1, fileName: "a.pdf", folder: "/docs", openedAt: Date.now() }] };
    render(<App />);
    expect(await within(await screen.findByRole("list", { name: "Home" })).findByRole("button", { name: "a.pdf" })).toBeInTheDocument();
    // Only covers: the top bar's Open and its recent files menu do the rest (Jasper, 2026-12-14).
    await waitFor(() => expect(screen.getByRole("button", { name: "Recent files" })).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Open PDF" })).not.toBeInTheDocument();
    // No Library any more (Jasper, 2026-12-14).
    expect(screen.queryByRole("button", { name: "Library" })).not.toBeInTheDocument();
    expect(tabList()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save as/ })).toBeDisabled();
    await waitFor(() => expect(tauriMock.calls("list_fonts")).toHaveLength(1));
  });

  it("opening a PDF shows it in the document workspace", async () => {
    render(<App />);
    await openDoc(3, "report.pdf");
    expect(screen.queryByText(/Opened/)).not.toBeInTheDocument(); // the tab says it opened
    expect(screen.getByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    expect(pageTip()).toBe("Page 1 of 3, Letter Portrait");
    // Sanitize is on by default; the switch is on the Settings page.
    expect(document.querySelector(".doc-tab .name")).toHaveTextContent("report.pdf");
    await openSettings();
    expect(toggle("Sanitize on save")).toHaveAttribute("aria-checked", "true");
  });

  it("reports files that failed to open, and opens the rest", async () => {
    render(<App />);
    tauriMock.handle("open_with_dialog", () => [
      { fileName: "bad.pdf", document: null, error: "This file is not a PDF." },
      opened(doc(50, 1, "good.pdf")),
      opened(doc(51, 2, "also.pdf")),
    ]);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    // One toast: the failure, counted against the files picked.
    expect((await screen.findByText("Couldn't open bad.pdf (1 of 3)")).closest(".toast")).toHaveClass("error");
    expect(screen.getByText("This file is not a PDF.")).toBeInTheDocument();
    // Each file gets its own tab; the last one is in front.
    expect(tabNames()).toEqual(["good.pdf", "also.pdf"]);
    expect(activeTabName()).toBe("also.pdf");
    expect(pageTip()).toMatch(/^Page 1 of 2,/);
  });

  it("an empty pick or a failing dialog changes nothing", async () => {
    render(<App />);
    openReturns();
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(tabList()).not.toBeInTheDocument();
    // The wait's toast goes with nothing to replace it.
    await waitFor(() => expect(screen.queryByText("Opening…")).not.toBeInTheDocument());
    tauriMock.handle("open_with_dialog", () => {
      throw "Dialog failed";
    });
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByText("Couldn't open files")).toBeInTheDocument();
    expect(screen.getByText("Dialog failed")).toBeInTheDocument();
  });

  it("dropped files open in new tabs", async () => {
    render(<App />);
    tauriMock.handle("open_dropped", (a) =>
      (a.paths as string[]).map((p, i) => opened(doc(100 + i + nextDoc++, 2, p))),
    );
    await act(async () => tauriMock.emit("files-dropped", ["first.pdf"]));
    await findTab("first.pdf");
    await act(async () => tauriMock.emit("files-dropped", ["second.pdf"]));
    await findTab("second.pdf");
    expect(tabNames()).toEqual(["first.pdf", "second.pdf"]);
    expect(pageTip()).toMatch(/^Page 1 of 2,/);
  });

  it("overlapping drops keep both files, even when the second opens first", async () => {
    render(<App />);
    const pending = new Map<string, () => void>();
    tauriMock.handle("open_dropped", (a) => {
      const [name] = a.paths as string[];
      const d = doc(200 + nextDoc++, name === "big.pdf" ? 3 : 2, name);
      return new Promise((resolve) => pending.set(name, () => resolve([opened(d)])));
    });
    await act(async () => tauriMock.emit("files-dropped", ["big.pdf"]));
    await act(async () => tauriMock.emit("files-dropped", ["small.pdf"]));
    await act(async () => pending.get("small.pdf")!());
    expect(tabNames()).toEqual([]); // waits for big.pdf
    await act(async () => pending.get("big.pdf")!());
    await findTab("small.pdf");
    expect(tabNames()).toEqual(["big.pdf", "small.pdf"]); // drop order, not finish order
    expect(tauriMock.calls("close_document")).toEqual([]);
  });

  it("when the first of two overlapping drops fails, the second still opens", async () => {
    render(<App />);
    tauriMock.handle("open_dropped", (a) => {
      const [name] = a.paths as string[];
      return [name === "bad.pdf" ? { fileName: name, document: null, error: "This file is not a PDF." } : opened(doc(300 + nextDoc++, 2, name))];
    });
    await act(async () => {
      tauriMock.emit("files-dropped", ["bad.pdf"]);
      tauriMock.emit("files-dropped", ["good.pdf"]);
    });
    // The failure stays up: the second batch opens without a toast.
    await findTab("good.pdf");
    expect(screen.getByText("Couldn't open bad.pdf")).toBeInTheDocument();
    expect(tabNames()).toEqual(["good.pdf"]);
  });

  it("a failed drop shows an error", async () => {
    render(<App />);
    tauriMock.handle("open_dropped", () => {
      throw "This file was not dropped onto the window.";
    });
    await act(async () => tauriMock.emit("files-dropped", ["x.pdf"]));
    expect(await screen.findByText("This file was not dropped onto the window.")).toBeInTheDocument();
  });

  it("shows the drop overlay while files are dragged over the window", async () => {
    render(<App />);
    const overlay = () => screen.queryByText("Drop to open");
    expect(overlay()).not.toBeInTheDocument();
    await act(async () => tauriMock.emit("drag-hover", true));
    expect(overlay()).toBeInTheDocument();
    expect(screen.getByText("Each file opens in its own tab.")).toBeInTheDocument();
    await act(async () => tauriMock.emit("drag-hover", false));
    expect(overlay()).not.toBeInTheDocument();
  });

  it("opens the file the app was launched with", async () => {
    tauriMock.handle("take_launch_files", () => ["C:\\docs\\clicked.pdf"]);
    tauriMock.handle("open_dropped", (a) => (a.paths as string[]).map(() => opened(doc(400 + nextDoc++, 2, "clicked.pdf"))));
    render(<App />);
    await findTab("clicked.pdf");
    expect(tauriMock.calls("open_dropped")).toEqual([{ paths: ["C:\\docs\\clicked.pdf"] }]);
    expect(tabNames()).toEqual(["clicked.pdf"]);
  });

  it("opens files a later launch hands to the running app", async () => {
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("take_launch_files")).toHaveLength(1));
    expect(tauriMock.calls("open_dropped")).toEqual([]); // nothing queued at startup
    tauriMock.handle("take_launch_files", () => ["C:\\docs\\later.pdf"]);
    tauriMock.handle("open_dropped", () => [opened(doc(450 + nextDoc++, 1, "later.pdf"))]);
    await act(async () => tauriMock.emit("launch-files", null));
    await findTab("later.pdf");
    expect(tabNames()).toEqual(["later.pdf"]);
  });

  it("a failure to fetch launch files shows an error", async () => {
    tauriMock.handle("take_launch_files", () => {
      throw "Backend gone";
    });
    render(<App />);
    expect(await screen.findByText("Backend gone")).toBeInTheDocument();
  });

  it("opening another file keeps the first one open in its tab", async () => {
    render(<App />);
    await openDoc(1, "a.pdf");
    await openDoc(3, "b.pdf");
    expect(tabNames()).toEqual(["a.pdf", "b.pdf"]);
    expect(tauriMock.calls("close_document")).toEqual([]);
    expect(pageTip()).toMatch(/^Page 1 of 3,/);
    await userEvent.click(docTab(/a\.pdf/));
    expect(activeTabName()).toBe("a.pdf");
    expect(pageTip()).toMatch(/^Page 1 of 1,/);
  });
});

describe("App: tabs", () => {
  it("opening a file that is already open switches to its tab", async () => {
    render(<App />);
    const a = await openDoc(2, "a.pdf");
    await openDoc(1, "b.pdf");
    openReturns(a); // the backend hands back the same document for the same file
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByText("a.pdf already open")).toBeInTheDocument();
    expect(tabNames()).toEqual(["a.pdf", "b.pdf"]);
    expect(activeTabName()).toBe("a.pdf");
  });

  it("each tab keeps its own pages and undo history", async () => {
    render(<App />);
    await openDoc(3, "a.pdf");
    await nav("Organize");
    press({ key: "Delete" }); // the organizer selects the current page: page 1
    expect(cardCount()).toBe(2);
    await openDoc(4, "b.pdf");
    expect(cardCount()).toBe(4);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    press({ key: "Tab", ctrlKey: true }); // wraps to a.pdf
    expect(activeTabName()).toBe("a.pdf");
    expect(cardCount()).toBe(2);
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
    press({ key: "Tab", ctrlKey: true, shiftKey: true });
    expect(activeTabName()).toBe("b.pdf");
  });

  it("merge appends files to the current tab only", async () => {
    render(<App />);
    await openDoc(2, "a.pdf");
    openReturns(doc(700, 3, "extra.pdf"));
    press({ key: "O", ctrlKey: true, shiftKey: true });
    expect(await screen.findByText("Merged extra.pdf (3 pages)")).toBeInTheDocument();
    expect(tabNames()).toEqual(["a.pdf"]);
    expect(docTab(/a\.pdf/)).toHaveTextContent("+1");
    expect(pageTip()).toMatch(/ of 5,/);
  });

  it("Merge PDFs with nothing open combines the files into one tab in the document view", async () => {
    render(<App />);
    openReturns(doc(701, 1, "one.pdf"), doc(702, 2, "two.pdf"));
    // The macOS File › Merge PDFs… (Ctrl+Shift+O and the palette run the same).
    menuClick({ action: "merge" });
    expect(await screen.findByText("Merged 2 files (3 pages)")).toBeInTheDocument();
    expect(tabNames()).toEqual(["one.pdf"]);
    expect(docTab(/one\.pdf/)).toHaveTextContent("+1");
    expect(screen.getByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    expect(pageTip()).toMatch(/^Page 1 of 3,/);
    // Opening one of the merged files on its own gives it its own tab.
    openReturns(doc(702, 2, "two.pdf"));
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await findTab("two.pdf");
    expect(tabNames()).toEqual(["one.pdf", "two.pdf"]);
  });

  it("Ctrl+Shift+O with nothing open merges into a new tab", async () => {
    render(<App />);
    openReturns(doc(703, 1, "solo.pdf"));
    press({ key: "O", ctrlKey: true, shiftKey: true });
    expect(await screen.findByText("Merged solo.pdf (1 page)")).toBeInTheDocument();
    expect(tabNames()).toEqual(["solo.pdf"]);
    expect(docTab(/solo\.pdf/)).not.toHaveTextContent("+");
  });

  it("Merge PDFs from the palette appends to the current tab", async () => {
    render(<App />);
    await openDoc(2, "a.pdf");
    openReturns(doc(704, 3, "extra.pdf"));
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "add pages from other files");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), { key: "Enter" });
    expect(await screen.findByText("Merged extra.pdf (3 pages)")).toBeInTheDocument();
    expect(tabNames()).toEqual(["a.pdf"]);
    expect(screen.getByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    await waitFor(() => expect(pageTip()).toMatch(/^Page 1 of 5,/));
  });

  it("clicking a tab shows its document in the view on screen", async () => {
    render(<App />);
    await openDoc(1, "a.pdf");
    await openDoc(2, "b.pdf");
    await userEvent.click(docTab(/a\.pdf/));
    expect(activeTabName()).toBe("a.pdf");
    expect(screen.getByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    expect(pageTip()).toMatch(/^Page 1 of 1,/);
    // The Page Organizer stays where it is.
    await nav("Organize");
    await userEvent.click(docTab(/b\.pdf/));
    expect(activeTabName()).toBe("b.pdf");
    expect(screen.getByRole("toolbar", { name: "Page tools" })).toBeInTheDocument();
  });

  it("closing a tab frees documents no other tab uses", async () => {
    render(<App />);
    const a = await openDoc(2, "a.pdf");
    const b = await openDoc(1, "b.pdf");
    // Merge a.pdf's document into b.pdf's tab as well.
    openReturns(a);
    press({ key: "O", ctrlKey: true, shiftKey: true });
    await screen.findByText("Merged a.pdf (2 pages)");
    await userEvent.click(screen.getByRole("button", { name: "Close a.pdf" }));
    await waitFor(() => expect(tabNames()).toEqual(["b.pdf"]));
    expect(tauriMock.calls("close_document")).toEqual([]); // b.pdf's tab still uses it
    press({ key: "w", ctrlKey: true }); // the merge left b.pdf unsaved
    await prompt("Close b.pdf without saving?");
    await userEvent.click(screen.getByRole("button", { name: "Close without saving" }));
    await waitFor(() => expect(tabList()).not.toBeInTheDocument());
    expect(tauriMock.calls("close_document")).toEqual(
      expect.arrayContaining([{ docId: a.docId }, { docId: b.docId }]),
    );
    expect(homeEmpty()).toBeInTheDocument();
  });

  it("middle-click closes a tab; other buttons do not", async () => {
    render(<App />);
    await openDoc(1, "a.pdf");
    await openDoc(1, "b.pdf");
    fireEvent(docTab(/a\.pdf/), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await waitFor(() => expect(tabNames()).toEqual(["b.pdf"]));
    fireEvent(docTab(/b\.pdf/), new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    expect(tabNames()).toEqual(["b.pdf"]);
  });

  it("tabs can be switched from the keyboard and the palette", async () => {
    render(<App />);
    await openDoc(1, "a.pdf");
    await openDoc(1, "b.pdf");
    fireEvent.keyDown(docTab(/a\.pdf/), { key: "Enter" });
    expect(activeTabName()).toBe("a.pdf");
    await userEvent.click(screen.getByRole("button", { name: /Commands/ }));
    await userEvent.click(screen.getByText("Next tab"));
    expect(activeTabName()).toBe("b.pdf");
    await userEvent.click(screen.getByRole("button", { name: /Commands/ }));
    await userEvent.click(screen.getByText("Close tab"));
    await waitFor(() => expect(tabNames()).toEqual(["a.pdf"]));
  });
});

describe("App: organize pages", () => {
  it("select, rotate, delete, undo and redo", async () => {
    render(<App />);
    await openDoc(4);
    await nav("Organize");
    expect(screen.getByRole("toolbar", { name: "Page tools" })).toBeInTheDocument();
    // The page shown in the reader (page 1) comes in selected.
    expect(selectedCount()).toBe(1);

    fireEvent.click(screen.getByLabelText("Page 3"), { shiftKey: true });
    expect(selectedCount()).toBe(3);

    await userEvent.click(screen.getByRole("button", { name: "Rotate right" }));
    expect(screen.getAllByRole("img", { name: "Rotated 90°" })).toHaveLength(3);
    expect(unsavedDot()).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Delete 3 pages" }));
    expect(cardCount()).toBe(1);
    expect(selectedCount()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(cardCount()).toBe(4);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByRole("img", { name: "Rotated 90°" })).not.toBeInTheDocument();
    expect(unsavedDot()).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(screen.getAllByRole("img", { name: "Rotated 90°" })).toHaveLength(3);
  });

  it("keyboard shortcuts in the organizer", async () => {
    render(<App />);
    await openDoc(3);
    await nav("Organize");
    press({ key: "a", ctrlKey: true });
    expect(selectedCount()).toBe(3);
    press({ key: "r" });
    expect(screen.getAllByRole("img", { name: "Rotated 90°" })).toHaveLength(3);
    press({ key: "R", shiftKey: true });
    expect(screen.queryByRole("img", { name: "Rotated 90°" })).not.toBeInTheDocument();
    press({ key: "Escape" });
    expect(selectedCount()).toBeNull();
    fireEvent.click(screen.getByLabelText("Page 2"));
    press({ key: "Delete" });
    expect(cardCount()).toBe(2);
    press({ key: "z", ctrlKey: true });
    expect(cardCount()).toBe(3);
    press({ key: "y", ctrlKey: true });
    expect(cardCount()).toBe(2);
    press({ key: "z", ctrlKey: true });
    press({ key: "Z", ctrlKey: true, shiftKey: true });
    expect(cardCount()).toBe(2);
  });

  it("ctrl-click toggles; Enter and a double-click open the document on that page", async () => {
    render(<App />);
    await openDoc(3);
    await nav("Organize");
    fireEvent.click(screen.getByLabelText("Page 3"), { ctrlKey: true });
    fireEvent.click(screen.getByLabelText("Page 1"), { ctrlKey: true });
    expect(selectedCount()).toBe(1);
    press({ key: "Enter" });
    expect(await screen.findByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    expect(pageTip()).toMatch(/^Page 3 of 3,/);

    await nav("Organize");
    // No Edit page button any more: a double-click opens the page.
    expect(within(screen.getByRole("toolbar", { name: "Page tools" })).queryByRole("button", { name: /Edit page/ })).not.toBeInTheDocument();
    fireEvent.doubleClick(screen.getByLabelText("Page 2"));
    expect(await screen.findByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
  });

  it("a click on empty grid space clears the selection and turns the tools off", async () => {
    render(<App />);
    await openDoc(2);
    await nav("Organize");
    expect(selectedCount()).toBe(1);
    const grid = screen.getByRole("listbox");
    fireEvent.pointerDown(grid, { button: 0, clientX: 5, clientY: 5, pointerId: 1 });
    fireEvent.pointerUp(grid, { clientX: 5, clientY: 5, pointerId: 1 });
    expect(selectedCount()).toBeNull();
    const bar = screen.getByRole("toolbar", { name: "Page tools" });
    expect(within(bar).queryByRole("button", { name: "Deselect all" })).not.toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Rotate right" })).toBeDisabled();
  });

  it("thumbnail size slider", async () => {
    render(<App />);
    await openDoc(1);
    await nav("Organize");
    fireEvent.change(within(screen.getByRole("toolbar", { name: "Page tools" })).getByRole("slider"), { target: { value: "300" } });
    expect(screen.getByLabelText("Page 1")).toHaveStyle({ width: "300px" });
  });
});

describe("App: save", () => {
  it("sends the workspace to the backend and marks it saved", async () => {
    render(<App />);
    const d = await openDoc(2, "Report.PDF");
    await nav("Organize");
    // Save is the accent button only while there is something to save: the
    // same isDirty flag the unsaved-changes prompts read.
    const saveButton = () => screen.getByRole("button", { name: "Save as…" });
    expect(saveButton()).not.toHaveClass("enabled:bg-accent");
    await userEvent.click(screen.getByRole("button", { name: "Rotate right" }));
    expect(saveButton()).toHaveClass("enabled:bg-accent");
    tauriMock.handle("save_with_dialog", () => ({ path: "C:\\out\\Report-edited.pdf", warnings: ["Page 2 was copied without edits"] }));

    press({ key: "s", ctrlKey: true });
    // Saved, with a warning: one toast, the warning on its second line.
    expect(await screen.findByText("Saved to out")).toBeInTheDocument();
    expect(screen.getByText("Page 2 was copied without edits").closest(".toast")).toHaveClass("warning");
    expect(tauriMock.calls("save_with_dialog")).toEqual([
      {
        args: {
          pages: [
            { docId: d.docId, pageIndex: 0, rotation: 90, edits: null },
            { docId: d.docId, pageIndex: 1, rotation: 0, edits: null },
          ],
          watermark: null,
          sanitize: true,
          suggestedName: "Report-edited.pdf",
        },
      },
    ]);
    expect(unsavedDot()).not.toBeInTheDocument();
    expect(saveButton()).not.toHaveClass("enabled:bg-accent");
  });

  it("a cancelled save keeps the changes unsaved; an error is shown", async () => {
    render(<App />);
    await openDoc(1);
    await nav("Organize");
    press({ key: "r" });
    tauriMock.handle("save_with_dialog", () => null);
    await userEvent.click(screen.getByRole("button", { name: /Save as/ }));
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")).toHaveLength(1));
    expect(unsavedDot()).toBeInTheDocument();
    tauriMock.handle("save_with_dialog", () => {
      throw "Disk full";
    });
    await userEvent.click(screen.getByRole("button", { name: /Save as/ }));
    expect(await screen.findByText("Disk full")).toBeInTheDocument();
    // A failed save stays until closed, and Retry saves again.
    expect(screen.getByText("Couldn't save").closest(".toast")).toHaveClass("error");
    tauriMock.handle("save_with_dialog", () => ({ path: "/Users/me/Documents/x.pdf", warnings: [] }));
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Saved to Documents")).toBeInTheDocument();
    expect(tauriMock.calls("save_with_dialog")).toHaveLength(3);
    expect(unsavedDot()).not.toBeInTheDocument();
  });

  it("the failed-save toast closes from its X", async () => {
    render(<App />);
    await openDoc(1);
    tauriMock.handle("save_with_dialog", () => {
      throw "Disk full";
    });
    press({ key: "s", ctrlKey: true });
    await screen.findByText("Couldn't save");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText("Couldn't save")).not.toBeInTheDocument());
  });

  it("names the folder a file was saved to", () => {
    expect(folderName("C:\\out\\a.pdf")).toBe("out");
    expect(folderName("/Users/me/Documents/a.pdf")).toBe("Documents");
    expect(folderName("a.pdf")).toBe("a.pdf");
  });

  it("sanitize can be turned off in settings", async () => {
    render(<App />);
    await openDoc(1);
    await openSettings();
    await userEvent.click(toggle("Sanitize on save"));
    expect(toggle("Sanitize on save")).toHaveAttribute("aria-checked", "false");
    tauriMock.handle("save_with_dialog", () => null);
    await userEvent.click(screen.getByRole("button", { name: /Save as/ }));
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")[0].args).toMatchObject({ sanitize: false }));
  });
});

describe("App: views and find", () => {
  const view = () => screen.queryByRole("group", { name: "View" });
  const checked = () => within(view()!).getByRole("button", { pressed: true });
  const findBox = () => screen.queryByRole("textbox", { name: "Find in document" });

  it("the view switch appears with a document and follows the view", async () => {
    render(<App />);
    expect(view()).not.toBeInTheDocument();
    await openDoc(2);
    // A file opens in Read.
    expect(checked()).toHaveAccessibleName("Read");
    await nav("Organize");
    expect(checked()).toHaveAccessibleName("Organize");
    await nav("Edit");
    expect(await screen.findByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    expect(checked()).toHaveAccessibleName("Edit");
    // Edit is kept through Organize and back.
    await nav("Organize");
    fireEvent.doubleClick(screen.getByLabelText("Page 2"));
    expect(checked()).toHaveAccessibleName("Edit");
    await nav("Read");
    expect(checked()).toHaveAccessibleName("Read");
  });

  it("each mode keeps its own tool; T goes to Edit with Add text", async () => {
    render(<App />);
    await openDoc(2);
    const bar = () => screen.getByRole("toolbar", { name: "Document tools" });
    const pressed = () => within(bar()).getAllByRole("button", { pressed: true }).map((b) => b.getAttribute("aria-label"));
    await userEvent.click(within(bar()).getByRole("button", { name: "Highlight" }));
    expect(pressed()).toContain("Highlight");
    await nav("Edit");
    expect(within(bar()).queryByRole("button", { name: "Highlight" })).not.toBeInTheDocument();
    expect(pressed()).toContain("Pointer");
    await userEvent.click(within(bar()).getByRole("button", { name: "Add text" }));
    await nav("Read");
    expect(pressed()).toContain("Highlight");
    await nav("Edit");
    expect(pressed()).toContain("Add text");
    // From Read, T picks Add text and goes to Edit.
    await nav("Read");
    await userEvent.click(within(bar()).getByRole("button", { name: "Pointer" }));
    press({ key: "t" });
    expect(checked()).toHaveAccessibleName("Edit");
    expect(pressed()).toContain("Add text");
  });

  it("Ctrl+F opens find in the document view, from any view, and Esc closes it", async () => {
    render(<App />);
    // Nothing to search with no document.
    press({ key: "f", ctrlKey: true });
    expect(findBox()).not.toBeInTheDocument();

    await openDoc(2);
    await nav("Organize");
    press({ key: "f", ctrlKey: true });
    expect(checked()).toHaveAccessibleName("Read");
    expect(findBox()).toHaveFocus();
    expect(screen.getByRole("button", { name: "Find" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.keyDown(findBox()!, { key: "Escape" });
    expect(findBox()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Find" })).toHaveAttribute("aria-pressed", "false");

    // The toolbar button and the palette open it too.
    await userEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(findBox()).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Close find" }));
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "find in document");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), { key: "Enter" });
    expect(findBox()).toBeInTheDocument();
  });
});

describe("App: recent files", () => {
  const item = (id: number, fileName: string) => ({ id, fileName, folder: "C:\\docs", openedAt: Date.now() });
  const openMenu = async () => {
    await userEvent.click(await screen.findByRole("button", { name: "Recent files" }));
    return screen.getByRole("menu", { name: "Recent files" });
  };
  const menuRows = () => within(screen.getByRole("menu", { name: "Recent files" })).getAllByRole("menuitem");

  it("the Open menu shows the list from Rust and opens an entry by id in a new tab", async () => {
    recentList = { enabled: true, items: [item(4, "report.pdf"), item(2, "old.pdf")] };
    render(<App />);
    tauriMock.handle("open_recent", (a) => opened(doc(nextDoc++, 3, a.id === 4 ? "report.pdf" : "old.pdf")));
    await openMenu();
    expect(menuRows().map((r) => r.textContent)).toEqual(["report.pdf" + "C:\\docs", "old.pdf" + "C:\\docs", "Clear list"]);
    await userEvent.click(menuRows()[0]);
    await findTab("report.pdf");
    expect(tauriMock.calls("open_recent")).toEqual([{ id: 4 }]);
    // The list is asked for again after an open: Rust moved the file to the top.
    expect(tauriMock.calls("list_recent").length).toBeGreaterThanOrEqual(2);
    await openMenu();
    await userEvent.click(menuRows()[1]);
    await findTab("old.pdf");
    expect(tauriMock.calls("open_recent")).toEqual([{ id: 4 }, { id: 2 }]);
    expect(tabNames()).toEqual(["report.pdf", "old.pdf"]);
  });

  it("a file that was moved or deleted is reported, and the list is refreshed", async () => {
    recentList = { enabled: true, items: [item(5, "gone.pdf")] };
    render(<App />);
    tauriMock.handle("open_recent", () => {
      recentList = { enabled: true, items: [] };
      return { fileName: "gone.pdf", document: null, error: "It was moved or deleted, so it's off the list now" };
    });
    await openMenu();
    await userEvent.click(menuRows()[0]);
    expect(await screen.findByText("Couldn't open gone.pdf")).toBeInTheDocument();
    expect(screen.getByText(/moved or deleted/)).toBeInTheDocument();
    expect(tabList()).not.toBeInTheDocument();
    await waitFor(() => expect(tauriMock.calls("list_recent")).toHaveLength(2));
    await openMenu();
    expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: "No recent files" })).toBeDisabled();
  });

  it("an entry Rust no longer knows is named from the list, not left blank", async () => {
    recentList = { enabled: true, items: [item(6, "stale.pdf")] };
    render(<App />);
    tauriMock.handle("open_recent", () => ({ fileName: "", document: null, error: "It's no longer in recent files." }));
    await openMenu();
    await userEvent.click(menuRows()[0]);
    expect(await screen.findByText("Couldn't open stale.pdf")).toBeInTheDocument();
  });

  it("remove, clear and the settings switch use the list Rust hands back", async () => {
    recentList = { enabled: true, items: [item(1, "a.pdf"), item(2, "b.pdf")] };
    render(<App />);
    await openMenu();
    tauriMock.handle("remove_recent", () => (recentList = { enabled: true, items: [item(2, "b.pdf")] }));
    await userEvent.click(screen.getByRole("button", { name: "Remove a.pdf from the list" }));
    expect(tauriMock.calls("remove_recent")).toEqual([{ id: 1 }]);
    await waitFor(() => expect(menuRows()).toHaveLength(2)); // b.pdf and Clear list

    tauriMock.handle("clear_recent", () => (recentList = { enabled: true, items: [] }));
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Clear list" }));
    expect(tauriMock.calls("clear_recent")).toHaveLength(1);
    await openMenu();
    expect(await within(screen.getByRole("menu")).findByRole("menuitem", { name: "No recent files" })).toBeInTheDocument();
    press({ key: "Escape" });

    tauriMock.handle("set_recent_enabled", (a) => (recentList = { enabled: a.enabled as boolean, items: [] }));
    await openSettings();
    expect(toggle("Remember recent files")).toHaveAttribute("aria-checked", "true");
    await userEvent.click(toggle("Remember recent files"));
    expect(tauriMock.calls("set_recent_enabled")).toEqual([{ enabled: false }]);
    await waitFor(() => expect(toggle("Remember recent files")).toHaveAttribute("aria-checked", "false"));
    // Esc leaves Settings. Off, the Open button stands alone and Home says recent files are off.
    press({ key: "Escape" });
    expect(await screen.findByText("Recent files are off in Settings")).toBeInTheDocument();
    expect(homeEmpty()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recent files" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
  });

  it("a change Rust refuses is reported; a list that cannot be read is simply not shown", async () => {
    tauriMock.handle("list_recent", () => {
      throw "unreadable";
    });
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("list_recent")).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Recent files" })).not.toBeInTheDocument();
    tauriMock.handle("set_recent_enabled", () => {
      throw "Could not change the setting.";
    });
    await openSettings();
    await userEvent.click(toggle("Remember recent files"));
    expect(await screen.findByText("Couldn't update recent files")).toBeInTheDocument();
    expect(screen.getByText("Could not change the setting.")).toBeInTheDocument();
  });

  it("an open that fails outright is reported", async () => {
    recentList = { enabled: true, items: [item(9, "x.pdf")] };
    render(<App />);
    tauriMock.handle("open_recent", () => {
      throw "Worker crashed.";
    });
    await openMenu();
    await userEvent.click(menuRows()[0]);
    expect(await screen.findByText("Worker crashed.")).toBeInTheDocument();
  });
});

describe("App: macOS menu bar", () => {
  const lastState = () => tauriMock.calls("set_menu_state").at(-1)?.state;

  it("tells Rust which File and View items can run", async () => {
    render(<App />);
    // No tab: Home shows.
    await waitFor(() => expect(lastState()).toEqual({ hasTab: false, canSave: false, modal: false, view: "home" }));
    await openDoc(2);
    await waitFor(() => expect(lastState()).toEqual({ hasTab: true, canSave: true, modal: false, view: "read" }));
    await nav("Edit");
    await waitFor(() => expect(lastState()).toMatchObject({ view: "edit" }));
    await nav("Organize");
    await waitFor(() => expect(lastState()).toMatchObject({ view: "grid" }));
    // A dialog has the keyboard: every item goes off.
    press({ key: "k", ctrlKey: true });
    await waitFor(() => expect(lastState()).toMatchObject({ modal: true }));
    press({ key: "Escape" });
    await waitFor(() => expect(lastState()).toMatchObject({ modal: false }));
    // Settings shows no view.
    await openSettings();
    await waitFor(() => expect(lastState()).toMatchObject({ hasTab: true, view: null }));
  });

  it("a menu click runs what the button or key runs", async () => {
    recentList = { enabled: true, items: [{ id: 7, fileName: "old.pdf", folder: "/docs", openedAt: Date.now() }] };
    render(<App />);
    // File › Open…
    openReturns(doc(nextDoc++, 2, "a.pdf"));
    menuClick({ action: "open" });
    await findTab("a.pdf");
    // File › Merge PDFs…
    openReturns(doc(nextDoc++, 1, "extra.pdf"));
    menuClick({ action: "merge" });
    expect(await screen.findByText("Merged extra.pdf (1 page)")).toBeInTheDocument();
    expect(tabNames()).toEqual(["a.pdf"]);
    // View › Organize Pages, View › Edit Document, View › Read Document.
    menuClick({ action: "showGrid" });
    expect(screen.getByRole("toolbar", { name: "Page tools" })).toBeInTheDocument();
    menuClick({ action: "showEdit" });
    expect(screen.getByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "View" })).getByRole("button", { pressed: true })).toHaveAccessibleName("Edit");
    menuClick({ action: "showRead" });
    expect(within(screen.getByRole("group", { name: "View" })).getByRole("button", { pressed: true })).toHaveAccessibleName("Read");
    // File › Save As…
    tauriMock.handle("save_with_dialog", () => null);
    menuClick({ action: "save" });
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")).toHaveLength(1));
    // File › Open Recent › old.pdf: the same open by id as the Open menu.
    tauriMock.handle("open_recent", () => opened(doc(nextDoc++, 1, "old.pdf")));
    menuClick({ action: "openRecent", id: 7 });
    await findTab("old.pdf");
    expect(tauriMock.calls("open_recent")).toEqual([{ id: 7 }]);
    // File › Open Recent › Clear Menu.
    tauriMock.handle("clear_recent", () => ({ enabled: true, items: [] }));
    menuClick({ action: "clearRecent" });
    await waitFor(() => expect(tauriMock.calls("clear_recent")).toHaveLength(1));
    // File › Close Tab closes the tab in front.
    menuClick({ action: "close" });
    await waitFor(() => expect(tabNames()).toEqual(["a.pdf"]));
  });

  it("does nothing while a dialog is open or with nothing to act on", async () => {
    render(<App />);
    // No tab: Close Tab and the views have nothing to act on.
    menuClick({ action: "close" });
    menuClick({ action: "showGrid" });
    expect(await screen.findByText("No recent files")).toBeInTheDocument();
    press({ key: "k", ctrlKey: true });
    await screen.findByRole("textbox", { name: "Search commands" });
    menuClick({ action: "open" });
    expect(tauriMock.calls("open_with_dialog")).toHaveLength(0);
  });
});

describe("App: Home", () => {
  const file = (id: number, fileName: string) => ({ id, fileName, folder: "/docs", openedAt: Date.now() });
  const homeButton = () => screen.getByRole("button", { name: "Home" });
  const card = (name: string) => within(homeList()!).getByRole("button", { name });
  const lastState = () => tauriMock.calls("set_menu_state").at(-1)?.state;
  const palette = async () => {
    press({ key: "k", ctrlKey: true });
    await screen.findByRole("textbox", { name: "Search commands" });
  };
  const closePalette = () => fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), { key: "Escape" });
  const docTools = () => screen.queryByRole("toolbar", { name: "Document tools" });

  it("the web version's first visit: the welcome's Open PDF opens a file", async () => {
    vi.stubEnv("VITE_PLATFORM", "web");
    try {
      openReturns(doc(nextDoc++, 2, "first.pdf"));
      render(<App />);
      await userEvent.click(await screen.findByRole("button", { name: "Open PDF" }));
      await findTab("first.pdf");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows Home with no tab, and again when the last tab closes", async () => {
    recentList = { enabled: true, items: [file(1, "a.pdf")] };
    render(<App />);
    expect(await screen.findByRole("button", { name: "a.pdf" })).toBeInTheDocument();
    expect(homeButton()).toHaveAttribute("aria-pressed", "true");
    await openDoc(2, "report.pdf");
    expect(homeList()).not.toBeInTheDocument();
    expect(homeButton()).toHaveAttribute("aria-pressed", "false");
    const asked = tauriMock.calls("list_home").length;
    press({ key: "w", ctrlKey: true });
    await waitFor(() => expect(tabList()).not.toBeInTheDocument());
    expect(await screen.findByRole("list", { name: "Home" })).toBeInTheDocument();
    // Home's list is asked for again each time it shows.
    expect(tauriMock.calls("list_home").length).toBeGreaterThan(asked);
  });

  it("reads Home's list only while Home shows", async () => {
    recentList = { enabled: true, items: [file(1, "a.pdf")] };
    render(<App />);
    await screen.findByRole("button", { name: "a.pdf" });
    await openDoc(2, "report.pdf");
    const asked = tauriMock.calls("list_home").length;
    // With a tab in front, opening or failing to open a file does not scan for Home.
    await openDoc(2, "second.pdf");
    tauriMock.handle("open_with_dialog", () => [{ fileName: "bad.pdf", document: null, error: "This file is not a PDF." }]);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByText("Couldn't open bad.pdf")).toBeInTheDocument();
    expect(tauriMock.calls("list_home")).toHaveLength(asked);
  });

  it("with no tab open, no Home card shows as open, whatever Rust says", async () => {
    recentList = { enabled: true, items: [file(1, "a.pdf")] };
    tauriMock.handle("list_home", () => ({
      source: "recent",
      folderName: null,
      state: "ok",
      items: [{ id: 1, fileName: "a.pdf", stamp: "1", open: true }],
    }));
    render(<App />);
    expect(await screen.findByRole("button", { name: "a.pdf" })).not.toHaveAttribute("aria-current");
    // With a tab open, Rust's word counts again.
    await openDoc(2, "b.pdf");
    await userEvent.click(homeButton());
    await waitFor(() => expect(card("a.pdf")).toHaveAttribute("aria-current", "true"));
  });

  it("closing a tab while Home shows reads Home again, after Rust let the file go", async () => {
    recentList = { enabled: true, items: [file(1, "a.pdf"), file(2, "b.pdf")] };
    render(<App />);
    await screen.findByRole("button", { name: "a.pdf" });
    const a = await openDoc(2, "a.pdf");
    await openDoc(2, "b.pdf");
    // Rust marks a file open until its document is closed.
    const open = new Set([a.docId]);
    tauriMock.handle("close_document", (args) => void open.delete(args.docId as number));
    tauriMock.handle("list_home", () => ({
      source: "recent",
      folderName: null,
      state: "ok",
      items: [{ id: 1, fileName: "a.pdf", stamp: "1", open: open.has(a.docId) }],
    }));
    await userEvent.click(screen.getByRole("tab", { name: /a\.pdf/ }));
    await userEvent.click(homeButton());
    await waitFor(() => expect(card("a.pdf")).toHaveAttribute("aria-current", "true"));
    press({ key: "w", ctrlKey: true });
    await waitFor(() => expect(tabNames()).toEqual(["b.pdf"]));
    expect(homeList()).toBeInTheDocument();
    await waitFor(() => expect(card("a.pdf")).not.toHaveAttribute("aria-current"));
  });

  it("Allow access lists Home again, asking the browser (web version)", async () => {
    tauriMock.handle("list_home", (a) =>
      a?.ask
        ? { source: "folder", folderName: "Invoices", state: "ok", items: [{ id: 1, fileName: "a.pdf", stamp: "1", open: false }] }
        : { source: "folder", folderName: "Invoices", state: "ask", items: [] },
    );
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Allow access" }));
    expect(await screen.findByRole("button", { name: "a.pdf" })).toBeInTheDocument();
    expect(tauriMock.calls("list_home").some((c) => c?.ask === true)).toBe(true);
  });

  it("a slow Home reply never overwrites a newer one", async () => {
    const answers: ((names: string[]) => void)[] = [];
    tauriMock.handle(
      "list_home",
      () =>
        new Promise((resolve) =>
          answers.push((names) =>
            resolve({ source: "recent", folderName: null, state: "ok", items: names.map((fileName, id) => ({ id, fileName, stamp: "1", open: false })) }),
          ),
        ),
    );
    render(<App />);
    await waitFor(() => expect(answers).toHaveLength(1));
    // A failed open while Home shows reads the list again.
    tauriMock.handle("open_with_dialog", () => [{ fileName: "bad.pdf", document: null, error: "This file is not a PDF." }]);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1](["new.pdf"]));
    expect(await screen.findByRole("button", { name: "new.pdf" })).toBeInTheDocument();
    await act(async () => answers[0](["old.pdf"]));
    expect(screen.getByRole("button", { name: "new.pdf" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "old.pdf" })).toBeNull();
  });

  it("the Home button shows Home over the tab in front; a tab click goes back", async () => {
    recentList = { enabled: true, items: [file(1, "a.pdf")] };
    render(<App />);
    await openDoc(2, "report.pdf");
    await userEvent.click(homeButton());
    expect(await screen.findByRole("list", { name: "Home" })).toBeInTheDocument();
    expect(docTools()).not.toBeInTheDocument();
    expect(homeButton()).toHaveAttribute("aria-pressed", "true");
    // The tab in front stays current.
    expect(docTab(/report\.pdf/)).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(lastState()).toEqual({ hasTab: true, canSave: true, modal: false, view: "home" }));
    await userEvent.click(docTab(/report\.pdf/));
    expect(docTools()).toBeInTheDocument();
    expect(homeList()).not.toBeInTheDocument();
    await waitFor(() => expect(lastState()).toMatchObject({ view: "read" }));
    // Ctrl+Tab leaves Home too.
    await userEvent.click(homeButton());
    press({ key: "Tab", ctrlKey: true });
    expect(docTools()).toBeInTheDocument();
  });

  it("a card opens its file in a tab and leaves Home", async () => {
    recentList = { enabled: true, items: [file(4, "a.pdf"), file(5, "gone.pdf")] };
    render(<App />);
    await screen.findByRole("list", { name: "Home" });
    await userEvent.click(card("a.pdf"));
    await findTab("a.pdf");
    expect(tauriMock.calls("open_home")).toEqual([{ id: 4 }]);
    expect(homeList()).not.toBeInTheDocument();
    expect(docTools()).toBeInTheDocument();
    // A file Rust no longer knows is named from the card.
    tauriMock.handle("open_home", () => ({ fileName: "", document: null, error: "It's no longer on Home." }));
    await userEvent.click(homeButton());
    await userEvent.click(card("gone.pdf"));
    expect(await screen.findByText("Couldn't open gone.pdf")).toBeInTheDocument();
    expect(homeList()).toBeInTheDocument();
  });

  it("page-only commands are off on Home; Save as and Close tab still work", async () => {
    render(<App />);
    await openDoc(2, "report.pdf");
    await nav("Organize");
    press({ key: "r" }); // the current page comes in selected: one edit to undo
    expect(screen.getAllByRole("img", { name: "Rotated 90°" })).toHaveLength(1);
    await userEvent.click(homeButton());
    // Undo, the Organize keys and Find do nothing on Home.
    press({ key: "z", ctrlKey: true });
    press({ key: "Delete" });
    press({ key: "r" });
    press({ key: "f", ctrlKey: true });
    expect(homeEmpty()).toBeInTheDocument();
    await palette();
    const names = optionNames();
    for (const off of ["Undo", "Redo", "Find in document", "Zoom in", "Go to page…", "Rotate selected pages right", "Delete selected pages", "Show Home"])
      expect(names).not.toContain(off);
    for (const on of ["Save as…", "Close tab", "Add watermark…", "Read document", "Edit document", "Organize pages"]) expect(names).toContain(on);
    tauriMock.handle("save_with_dialog", () => null);
    await userEvent.click(option("Save as…")!);
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")).toHaveLength(1));
    expect(homeEmpty()).toBeInTheDocument();
    // Back on the tab: the rotation is still there, nothing undone or deleted.
    await userEvent.click(docTab(/report\.pdf/));
    expect(cardCount()).toBe(2);
    expect(screen.getAllByRole("img", { name: "Rotated 90°" })).toHaveLength(1);
    await userEvent.click(homeButton());
    await palette();
    await userEvent.click(option("Close tab")!);
    await prompt("Close report.pdf without saving?");
    await userEvent.click(screen.getByRole("button", { name: "Close without saving" }));
    await waitFor(() => expect(tabList()).not.toBeInTheDocument());
    expect(homeEmpty()).toBeInTheDocument();
  });

  it("Merge from Home makes a new tab", async () => {
    render(<App />);
    await openDoc(2, "a.pdf");
    await userEvent.click(homeButton());
    await palette();
    expect(option("Merge PDFs…")).toHaveAttribute("aria-description", "Combine files into one new tab");
    closePalette();
    openReturns(doc(nextDoc++, 3, "extra.pdf"));
    press({ key: "O", ctrlKey: true, shiftKey: true });
    expect(await screen.findByText("Merged extra.pdf (3 pages)")).toBeInTheDocument();
    expect(tabNames()).toEqual(["a.pdf", "extra.pdf"]);
    expect(activeTabName()).toBe("extra.pdf");
    expect(homeList()).not.toBeInTheDocument();
    await userEvent.click(docTab(/^a\.pdf/));
    expect(docTab(/^a\.pdf/)).not.toHaveTextContent("+");
    expect(pageTip()).toMatch(/^Page 1 of 2,/);
  });

  it("a protected file merged from Home also gets a new tab once unlocked", async () => {
    render(<App />);
    await openDoc(2, "a.pdf");
    await userEvent.click(homeButton());
    tauriMock.handle("open_with_dialog", () => [{ fileName: "secret.pdf", document: null, error: null, locked: 3 }]);
    tauriMock.handle("unlock_file", () => opened({ ...doc(nextDoc++, 1, "secret.pdf"), protected: true }));
    menuClick({ action: "merge" });
    await userEvent.type(await screen.findByLabelText("Password"), "pw{Enter}");
    await findTab("secret.pdf");
    expect(tabNames()).toEqual(["a.pdf", "secret.pdf"]);
  });

  it("the menu's Home and the Show Home command show Home", async () => {
    recentList = { enabled: true, items: [file(1, "a.pdf")] };
    render(<App />);
    await openDoc(2, "report.pdf");
    menuClick({ action: "showHome" });
    expect(await screen.findByRole("list", { name: "Home" })).toBeInTheDocument();
    await waitFor(() => expect(lastState()).toMatchObject({ view: "home" }));
    // View › Read Document goes back to the tab.
    menuClick({ action: "showRead" });
    expect(docTools()).toBeInTheDocument();
    await palette();
    expect(option("Show Home")).toHaveAttribute("aria-description", "Your recent files as covers");
    await userEvent.click(option("Show Home")!);
    expect(await screen.findByRole("list", { name: "Home" })).toBeInTheDocument();
    // From Settings it leaves Settings.
    await openSettings();
    menuClick({ action: "showHome" });
    expect(await screen.findByRole("list", { name: "Home" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "General" })).not.toBeInTheDocument();
  });

  it("Settings › Home shows a folder: Home lists it and the button icon follows", async () => {
    const folderView = { source: "folder", folderName: "Invoices", state: "ok", items: [{ id: 1, fileName: "inv.pdf", stamp: "1" }] };
    tauriMock.handle("choose_home_folder", () => {
      tauriMock.handle("list_home", () => folderView);
      return folderView;
    });
    render(<App />);
    await openSettings();
    const general = () => screen.getByRole("region", { name: "General" });
    await userEvent.click(within(general()).getByRole("button", { name: "A folder" }));
    expect(await within(general()).findByText("Invoices")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(await screen.findByRole("button", { name: "inv.pdf" })).toBeInTheDocument();
    expect(homeButton().querySelector("svg")).toHaveClass("lucide-folder");
    // With a tab in front, Show Home names the folder.
    await openDoc(1, "report.pdf");
    await palette();
    expect(option("Show Home")).toHaveAttribute("aria-description", "The PDFs in Invoices");
    closePalette();
    // A cancelled pick changes nothing; a failed one says so.
    await openSettings();
    tauriMock.handle("choose_home_folder", () => null);
    await userEvent.click(within(general()).getByRole("button", { name: "Choose…" }));
    await waitFor(() => expect(tauriMock.calls("choose_home_folder")).toHaveLength(2));
    expect(within(general()).getByText("Invoices")).toBeInTheDocument();
    tauriMock.handle("choose_home_folder", () => {
      throw "No access";
    });
    await userEvent.click(within(general()).getByRole("button", { name: "Choose…" }));
    expect(await screen.findByText("Couldn't choose the folder")).toBeInTheDocument();
    // Back to recent files: a failed switch says so and keeps the folder.
    tauriMock.handle("set_home_recent", () => {
      throw "Disk full";
    });
    await userEvent.click(within(general()).getByRole("button", { name: "Recent files" }));
    expect(await screen.findByText("Couldn't change Home")).toBeInTheDocument();
    expect(within(general()).getByText("Invoices")).toBeInTheDocument();
    const recentView = { source: "recent", folderName: null, state: "ok", items: [] };
    tauriMock.handle("set_home_recent", () => {
      tauriMock.handle("list_home", () => recentView);
      return recentView;
    });
    await userEvent.click(within(general()).getByRole("button", { name: "Recent files" }));
    await waitFor(() => expect(within(general()).queryByText("Invoices")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(homeButton().querySelector("svg")).toHaveClass("lucide-list-clock");
  });

  it("the Edit / Organize switch is hidden while Home shows, and back in a document", async () => {
    render(<App />);
    await openDoc(2);
    const view = () => screen.queryByRole("group", { name: "View" });
    expect(view()).toBeInTheDocument();
    await userEvent.click(homeButton());
    expect(view()).toBeNull();
    // Back in the document, the switch is back and works.
    await userEvent.click(screen.getAllByRole("tab")[0]);
    await userEvent.click(within(view()!).getByRole("button", { name: "Organize" }));
    expect(screen.getByRole("toolbar", { name: "Page tools" })).toBeInTheDocument();
  });
});

describe("App: password-protected files", () => {
  const lockedOutcome = (fileName: string, locked: number, error: string | null = null) => ({
    fileName,
    document: null,
    error,
    locked,
  });
  const dialog = () => screen.queryByRole("dialog", { name: "Enter password" });
  const passwordBox = () => screen.getByLabelText("Password");

  it("asks for the password, retries a wrong one, then opens the file with a lock on its tab", async () => {
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("secret.pdf", 7)]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByRole("dialog", { name: "Enter password" })).toHaveTextContent("secret.pdf");
    // A locked file is not an error.
    expect(document.querySelector(".toast.error")).toBeNull();

    tauriMock.handle("unlock_file", (a) =>
      a.password === "right"
        ? { ...opened({ ...doc(901, 2, "secret.pdf"), protected: true }) }
        : lockedOutcome("secret.pdf", 7, "Wrong password"),
    );
    await userEvent.type(passwordBox(), "wrong{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong password");
    expect(tabList()).not.toBeInTheDocument();

    await userEvent.type(passwordBox(), "right{Enter}");
    await findTab("secret.pdf");
    expect(dialog()).not.toBeInTheDocument();
    expect(tauriMock.calls("unlock_file")).toEqual([
      { lockedId: 7, password: "wrong" },
      { lockedId: 7, password: "right" },
    ]);
    expect(within(docTab(/secret\.pdf/)).getByRole("img", { name: "Protected" })).toBeInTheDocument();
  });

  it("several protected files are asked for one after another; Cancel skips one", async () => {
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("a.pdf", 1), opened(doc(902, 1, "plain.pdf")), lockedOutcome("b.pdf", 2)]);
    tauriMock.handle("discard_locked", () => null);
    tauriMock.handle("unlock_file", () => opened({ ...doc(903, 3, "b.pdf"), protected: true }));
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    // The plain file opens at once.
    await findTab("plain.pdf");
    expect(dialog()).toHaveTextContent("a.pdf");
    expect(dialog()).toHaveTextContent("1 more file waiting");

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(tauriMock.calls("discard_locked")).toEqual([{ lockedId: 1 }]);
    expect(dialog()).toHaveTextContent("b.pdf");
    await userEvent.type(passwordBox(), "pw{Enter}");
    await findTab("b.pdf");
    expect(tabNames()).toEqual(["plain.pdf", "b.pdf"]);
  });

  it("app shortcuts are off while the prompt is open", async () => {
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("a.pdf", 1)]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await screen.findByRole("dialog", { name: "Enter password" });
    press({ key: "k", ctrlKey: true });
    press({ key: "o", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument();
    expect(tauriMock.calls("open_with_dialog")).toHaveLength(1);
  });

  it("a file that fails for another reason, or an unlock that throws, is reported and the prompt moves on", async () => {
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("a.pdf", 1), lockedOutcome("b.pdf", 2)]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    tauriMock.handle("unlock_file", () => ({ fileName: "a.pdf", document: null, error: "This file is damaged." }));
    await userEvent.type(await screen.findByLabelText("Password"), "pw{Enter}");
    expect(await screen.findByText("Couldn't open a.pdf")).toBeInTheDocument();
    expect(screen.getByText("This file is damaged.")).toBeInTheDocument();
    expect(dialog()).toHaveTextContent("b.pdf");

    tauriMock.handle("unlock_file", () => {
      throw "Worker crashed.";
    });
    await userEvent.type(passwordBox(), "pw{Enter}");
    expect(await screen.findByText("Couldn't open b.pdf")).toBeInTheDocument();
    expect(screen.getByText("Worker crashed.")).toBeInTheDocument();
    expect(dialog()).not.toBeInTheDocument();
  });

  it("merging a protected file appends it once unlocked", async () => {
    render(<App />);
    await openDoc(2, "main.pdf");
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("extra.pdf", 4)]);
    press({ key: "o", ctrlKey: true, shiftKey: true });
    await screen.findByRole("dialog", { name: "Enter password" });
    tauriMock.handle("unlock_file", () => opened({ ...doc(904, 3, "extra.pdf"), protected: true }));
    await userEvent.type(passwordBox(), "pw{Enter}");
    expect(await screen.findByText("Merged extra.pdf (3 pages)")).toBeInTheDocument();
    expect(tabNames()).toEqual(["main.pdf"]);
  });

  it("a password wait that expired names the file the dialog showed", async () => {
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("secret.pdf", 7)]);
    tauriMock.handle("unlock_file", () => ({ fileName: "", document: null, error: "Open the file again." }));
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await userEvent.type(await screen.findByLabelText("Password"), "pw{Enter}");
    expect(await screen.findByText("Couldn't open secret.pdf")).toBeInTheDocument();
  });

  it("a nameless failure among several says file, with no stray colon", async () => {
    tauriMock.handle("open_with_dialog", () => [
      { fileName: "", document: null, error: "Gone" },
      { fileName: "", document: null, error: "Also gone" },
    ]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByText("Couldn't open 2 files")).toBeInTheDocument();
    expect(screen.getByText("Gone Also gone")).toBeInTheDocument();
    tauriMock.handle("open_with_dialog", () => [{ fileName: "", document: null, error: "Gone" }]);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByText("Couldn't open file")).toBeInTheDocument();
  });

  it("a save from files with different passwords says which one, not 'the same'", async () => {
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("secret.pdf", 7)]);
    tauriMock.handle("unlock_file", () => opened({ ...doc(906, 1, "secret.pdf"), protected: true }));
    const warning = "Opens with the first page's password (the files had different ones)";
    tauriMock.handle("save_with_dialog", () => ({ path: "C:\\out\\secret-edited.pdf", warnings: [warning], protected: true, mixedPasswords: true }));
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await userEvent.type(await screen.findByLabelText("Password"), "pw{Enter}");
    await findTab("secret.pdf");
    await userEvent.click(screen.getByRole("button", { name: /Save as/ }));
    expect(await screen.findByText("Saved to out")).toBeInTheDocument();
    expect(screen.getByText(warning)).toBeInTheDocument();
    expect(screen.queryByText(/same password/)).toBeNull();
  });

  it("a save of a protected document says it keeps the password", async () => {
    tauriMock.handle("open_with_dialog", () => [lockedOutcome("secret.pdf", 7)]);
    tauriMock.handle("unlock_file", () => opened({ ...doc(905, 1, "secret.pdf"), protected: true }));
    tauriMock.handle("save_with_dialog", () => ({ path: "C:\\out\\secret-edited.pdf", warnings: [], protected: true }));
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await userEvent.type(await screen.findByLabelText("Password"), "pw{Enter}");
    await findTab("secret.pdf");
    await userEvent.click(screen.getByRole("button", { name: /Save as/ }));
    expect(await screen.findByText("Saved to out")).toBeInTheDocument();
    expect(screen.getByText("Opens with the same password")).toBeInTheDocument();
  });
});

describe("App: unsaved-changes guards", () => {
  async function dirtyApp() {
    render(<App />);
    await openDoc(2, "a.pdf");
    await nav("Organize");
    press({ key: "Delete" });
  }
  const keep = () => userEvent.click(screen.getByRole("button", { name: "Keep editing" }));

  it("opening another file never asks: the unsaved tab stays open", async () => {
    await dirtyApp();
    openReturns(doc(900, 1, "other.pdf"));
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    await findTab("other.pdf");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(tabNames()).toEqual(["a.pdf", "other.pdf"]);
  });

  describe("closing a tab with changes", () => {
    it("Keep editing keeps it; Close without saving closes it", async () => {
      await dirtyApp();
      press({ key: "w", ctrlKey: true });
      expect(await prompt("Close a.pdf without saving?")).toBeInTheDocument();
      await keep();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(tabNames()).toEqual(["a.pdf"]);
      expect(tauriMock.calls("close_document")).toEqual([]);
      await userEvent.click(screen.getByRole("button", { name: "Close a.pdf" }));
      await prompt("Close a.pdf without saving?");
      await userEvent.click(screen.getByRole("button", { name: "Close without saving" }));
      await waitFor(() => expect(tabList()).not.toBeInTheDocument());
    });

    it("Esc and a click on the scrim keep it", async () => {
      await dirtyApp();
      press({ key: "w", ctrlKey: true });
      const box = await prompt("Close a.pdf without saving?");
      fireEvent.keyDown(box, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      press({ key: "w", ctrlKey: true });
      fireEvent.mouseDown((await prompt("Close a.pdf without saving?")).parentElement!);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(tabNames()).toEqual(["a.pdf"]);
    });

    it("Enter on open discards nothing: the box has the focus, and the app no keys", async () => {
      await dirtyApp();
      press({ key: "w", ctrlKey: true });
      const box = await prompt("Close a.pdf without saving?");
      expect(box).toHaveFocus();
      press({ key: "Enter" });
      press({ key: "w", ctrlKey: true });
      expect(screen.getByRole("dialog")).toBe(box);
      expect(tabNames()).toEqual(["a.pdf"]);
      expect(screen.queryByRole("toolbar", { name: "Document tools" })).not.toBeInTheDocument(); // Enter didn't open the editor
    });
  });

  describe("closing the window", () => {
    it("asks, counting every unsaved tab; Keep editing stops the close", async () => {
      await dirtyApp();
      await openDoc(2, "b.pdf"); // stays in the organizer; switching tabs clears the selection
      fireEvent.click(screen.getByLabelText("Page 1"));
      press({ key: "Delete" });
      const closing = tauriMock.requestClose();
      expect(await prompt("Quit without saving?")).toHaveTextContent("2 documents have unsaved changes.");
      await keep();
      expect(await closing).toBe(true);
    });

    it("Esc and the scrim stop it; Quit without saving lets it close", async () => {
      await dirtyApp();
      let closing = tauriMock.requestClose();
      fireEvent.keyDown(await prompt("Quit without saving?"), { key: "Escape" });
      expect(await closing).toBe(true);
      closing = tauriMock.requestClose();
      fireEvent.mouseDown((await prompt("Quit without saving?")).parentElement!);
      expect(await closing).toBe(true);
      closing = tauriMock.requestClose();
      const box = await prompt("Quit without saving?");
      expect(box).toHaveTextContent("1 document has unsaved changes.");
      expect(box).toHaveFocus();
      await userEvent.click(screen.getByRole("button", { name: "Quit without saving" }));
      expect(await closing).toBe(false);
    });

    it("closes without asking when there is nothing unsaved", async () => {
      render(<App />);
      await openDoc(1);
      expect(await tauriMock.requestClose()).toBe(false);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  describe("closing the browser tab (web version)", () => {
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it("asks the browser to confirm while something is unsaved", async () => {
      await dirtyApp();
      expect(leave()).toBe(true);
    });

    it("leaves at once with nothing unsaved", async () => {
      render(<App />);
      await openDoc(1);
      expect(leave()).toBe(false);
    });

    it("leaves the desktop app's window to its own close guard", async () => {
      Object.assign(window, { __TAURI_INTERNALS__: {} });
      try {
        await dirtyApp();
        expect(leave()).toBe(false);
      } finally {
        delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      }
    });
  });

  describe("Quit from the menu (macOS)", () => {
    it("quits at once with nothing unsaved", async () => {
      tauriMock.handle("quit_app", () => null);
      render(<App />);
      await openDoc(1);
      await act(async () => tauriMock.emit("quit-requested", null));
      await waitFor(() => expect(tauriMock.calls("quit_app")).toHaveLength(1));
    });

    it("asks first; Keep editing stays, Quit without saving quits", async () => {
      tauriMock.handle("quit_app", () => null);
      await dirtyApp();
      await act(async () => tauriMock.emit("quit-requested", null));
      await prompt("Quit without saving?");
      await keep();
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(tauriMock.calls("quit_app")).toHaveLength(0);
      await act(async () => tauriMock.emit("quit-requested", null));
      await userEvent.click(await screen.findByRole("button", { name: "Quit without saving" }));
      await waitFor(() => expect(tauriMock.calls("quit_app")).toHaveLength(1));
    });
  });
});

describe("App: updates", () => {
  const status = (s: Partial<{ configured: boolean; available: boolean; version: string | null; downloaded: boolean }>) => ({
    currentVersion: "0.1.0",
    configured: true,
    available: false,
    version: null,
    notes: null,
    downloaded: false,
    ...s,
  });
  const found = status({ available: true, version: "0.2.0" });
  const downloaded = "New update downloaded";
  const available = `${APP_NAME} 0.2.0 available`;
  const manual = () => localStorage.setItem("novapdf.autoUpdate", "0");
  async function runCommand(text: string) {
    press({ key: "k", ctrlKey: true });
    const box = await screen.findByRole("textbox", { name: "Search commands" });
    await userEvent.type(box, text);
    fireEvent.keyDown(box, { key: "Enter" });
  }
  const gearDot = () => screen.queryByRole("img", { name: "Update downloaded" });

  describe("automatic (the default)", () => {
    it("downloads an update found at launch; its toast's Restart installs it now", async () => {
      tauriMock.handle("check_update", () => found);
      tauriMock.handle("download_update", () => null);
      tauriMock.handle("install_update", () => null);
      render(<App />);
      await screen.findByText(downloaded);
      expect(tauriMock.calls("download_update")).toHaveLength(1);
      expect(gearDot()).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Restart" }));
      await waitFor(() => expect(tauriMock.calls("install_update")).toHaveLength(1));
    });

    it("the downloaded toast stays until closed; the palette installs too", async () => {
      tauriMock.handle("check_update", () => found);
      tauriMock.handle("download_update", () => null);
      tauriMock.handle("install_update", () => null);
      render(<App />);
      await screen.findByText(downloaded);
      await userEvent.click(within(screen.getByText(downloaded).closest(".toast")! as HTMLElement).getByRole("button", { name: "Close" }));
      expect(screen.queryByText(downloaded)).not.toBeInTheDocument();
      await runCommand(`restart to install ${APP_NAME.toLowerCase()} 0.2.0`);
      await waitFor(() => expect(tauriMock.calls("install_update")).toHaveLength(1));
    });

    it("re-checks periodically and announces a version only once", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        tauriMock.handle("check_update", () => found);
        tauriMock.handle("download_update", () => null);
        render(<App />);
        await vi.waitFor(() => expect(screen.getByText(downloaded)).toBeInTheDocument());
        await userEvent.click(screen.getByRole("button", { name: "Close" }));
        tauriMock.handle("check_update", () => ({ ...found, downloaded: true }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS);
        });
        expect(tauriMock.calls("check_update")).toHaveLength(2);
        expect(tauriMock.calls("download_update")).toHaveLength(1);
        expect(screen.queryByText(downloaded)).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("stops checking in a build that can't update itself", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        tauriMock.handle("check_update", () => status({ configured: false }));
        render(<App />);
        await waitFor(() => expect(tauriMock.calls("check_update")).toHaveLength(1));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2 * UPDATE_CHECK_INTERVAL_MS);
        });
        expect(tauriMock.calls("check_update")).toHaveLength(1);
        expect(document.querySelector(".toast")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("a failed background download stays quiet and leaves the update to install by hand", async () => {
      tauriMock.handle("check_update", () => found);
      render(<App />); // download_update has no handler, so it fails
      await screen.findByText(available);
      expect(document.querySelector(".toast.error")).toBeNull();
      // A check the user asks for reports the failure.
      await runCommand("check for updates");
      await screen.findByText("Couldn't download update");
      expect(screen.getByText(/Unexpected Tauri command/)).toBeInTheDocument();
    });

    it("turning it off discards the download; turning it on downloads again", async () => {
      tauriMock.handle("check_update", () => found);
      tauriMock.handle("download_update", () => null);
      tauriMock.handle("discard_update", () => null);
      render(<App />);
      await screen.findByText(downloaded);

      await runCommand("turn off automatic updates");
      await screen.findByText("Automatic updates turned off");
      await waitFor(() => expect(tauriMock.calls("discard_update")).toHaveLength(1));
      expect(localStorage.getItem("novapdf.autoUpdate")).toBe("0");
      expect(screen.queryByText(downloaded)).not.toBeInTheDocument();
      expect(gearDot()).not.toBeInTheDocument();
      press({ key: "k", ctrlKey: true });
      await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), `install ${APP_NAME.toLowerCase()}`);
      expect(screen.getByRole("option", { name: new RegExp(`^Install ${APP_NAME} 0\\.2\\.0`) })).not.toHaveAttribute("aria-disabled", "true");
      press({ key: "Escape" });

      await runCommand("turn on automatic updates");
      await screen.findByText("Automatic updates turned on");
      await waitFor(() => expect(tauriMock.calls("download_update")).toHaveLength(2));
      expect(await screen.findByText(downloaded)).toBeInTheDocument();
    });
  });

  describe("manual", () => {
    it("reports an update found at launch and installs it from the palette", async () => {
      manual();
      tauriMock.handle("check_update", () => found);
      tauriMock.handle("install_update", () => null);
      render(<App />);
      await screen.findByText(available);
      expect(tauriMock.calls("download_update")).toHaveLength(0);
      await runCommand(`install ${APP_NAME.toLowerCase()} 0.2.0`);
      await waitFor(() => expect(tauriMock.calls("install_update")).toHaveLength(1));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("stays quiet at launch when the check fails, and offers no install", async () => {
      render(<App />);
      await waitFor(() => expect(tauriMock.calls("check_update")).toHaveLength(1));
      expect(document.querySelector(".toast")).toBeNull();
      press({ key: "k", ctrlKey: true });
      await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), `install ${APP_NAME.toLowerCase()}`);
      expect(screen.queryByRole("option", { name: new RegExp(`Install ${APP_NAME} update`) })).toBeNull();
    });

    it("Check for updates reports each outcome", async () => {
      manual();
      tauriMock.handle("check_update", () => status({ configured: false }));
      render(<App />);
      await waitFor(() => expect(tauriMock.calls("check_update")).toHaveLength(1));
      await runCommand("check for updates");
      expect((await screen.findByText("This build can't update itself")).closest(".toast")).toHaveClass("warning");

      tauriMock.handle("check_update", () => status({}));
      await runCommand("check for updates");
      await screen.findByText(`${APP_NAME} is up to date`);

      tauriMock.handle("check_update", () => found);
      await runCommand("check for updates");
      await screen.findByText(available);

      tauriMock.handle("check_update", () => {
        throw new Error("offline");
      });
      await runCommand("check for updates");
      await screen.findByText("Couldn't check for updates");
      expect(screen.getByText("offline")).toBeInTheDocument();
    });

    it("no update toasts while Settings › About shows the same in its version row", async () => {
      manual();
      tauriMock.handle("check_update", () => status({}));
      tauriMock.handle("download_update", () => null);
      render(<App />);
      await waitFor(() => expect(tauriMock.calls("check_update")).toHaveLength(1));
      const toastOf = (text: string) => screen.queryAllByText(text).find((el) => el.closest(".toast")) ?? null;
      await runCommand("settings: about");
      const check = await screen.findByRole("button", { name: "Check for updates" });

      await userEvent.click(check);
      await waitFor(() => expect(tauriMock.calls("check_update")).toHaveLength(2));
      expect(await screen.findByText(`${APP_NAME} is up to date`)).toBeInTheDocument();
      expect(toastOf(`${APP_NAME} is up to date`)).toBeNull();

      tauriMock.handle("check_update", () => found);
      await userEvent.click(check);
      expect(await screen.findByText("Version 0.2.0 is available")).toBeInTheDocument();
      expect(toastOf(available)).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Update" }));
      expect(await screen.findByText("Version 0.2.0 is ready to install")).toBeInTheDocument();
      expect(toastOf(downloaded)).toBeNull();

      // Away from About, a check toasts again.
      tauriMock.handle("check_update", () => status({}));
      await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
      await runCommand("check for updates");
      await waitFor(() => expect(toastOf(`${APP_NAME} is up to date`)).not.toBeNull());
    });

    it("asks before installing over unsaved changes, and reports a failed install", async () => {
      manual();
      tauriMock.handle("check_update", () => found);
      tauriMock.handle("install_update", () => {
        throw new Error("bad signature");
      });
      render(<App />);
      await openDoc(2, "a.pdf");
      await nav("Organize");
      press({ key: "Delete" });

      await runCommand(`install ${APP_NAME.toLowerCase()} 0.2.0`);
      expect(await prompt("Restart without saving?")).toHaveTextContent(
        `1 document has unsaved changes. ${APP_NAME} restarts to install the update.`,
      );
      await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
      expect(tauriMock.calls("install_update")).toHaveLength(0);

      await runCommand(`install ${APP_NAME.toLowerCase()} 0.2.0`);
      await userEvent.click(await screen.findByRole("button", { name: "Restart without saving" }));
      await screen.findByText("Couldn't install update");
      expect(screen.getByText("bad signature")).toBeInTheDocument();
      expect(tauriMock.calls("install_update")).toHaveLength(1);
    });
  });

  describe("Settings › About", () => {
    const about = () => screen.getByRole("region", { name: "About" });

    it("shows the version, checks, downloads and restarts", async () => {
      manual();
      tauriMock.handle("check_update", () => status({}));
      tauriMock.handle("download_update", () => null);
      tauriMock.handle("install_update", () => null);
      render(<App />);
      await waitFor(() => expect(tauriMock.calls("check_update")).toHaveLength(1));
      await openSettings();
      await waitFor(() => expect(about()).toHaveTextContent("0.3.0"));
      // Settings hides the tab and tool bars; the gear closes it.
      expect(screen.queryByRole("button", { name: "Open in new tab" })).not.toBeInTheDocument();

      tauriMock.handle("check_update", () => found);
      await userEvent.click(within(about()).getByRole("button", { name: "Check for updates" }));
      await screen.findByText(available);
      await userEvent.click(within(about()).getByRole("button", { name: /^Update/ }));
      await screen.findByText(downloaded);
      expect(tauriMock.calls("download_update")).toHaveLength(1);
      await userEvent.click(within(about()).getByRole("button", { name: /^Restart/ }));
      await waitFor(() => expect(tauriMock.calls("install_update")).toHaveLength(1));

      await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
      expect(homeEmpty()).toBeInTheDocument();
    });

    it("an unsupported build, a failed check and a failed download", async () => {
      manual();
      tauriMock.handle("check_update", () => status({ configured: false }));
      render(<App />);
      await waitFor(() => expect(tauriMock.calls("check_update")).toHaveLength(1));
      await openSettings();
      tauriMock.handle("check_update", () => {
        throw new Error("offline");
      });
      await userEvent.click(within(about()).getByRole("button", { name: "Check for updates" }));
      await screen.findByText("Couldn't check for updates");
      tauriMock.handle("check_update", () => found);
      await userEvent.click(within(about()).getByRole("button", { name: "Check for updates" }));
      await screen.findByText(available);
      await userEvent.click(within(about()).getByRole("button", { name: /^Update/ }));
      await screen.findByText("Couldn't download update");
      // The automatic-updates switch is the same setting as the palette's.
      await userEvent.click(toggle(`Auto-update ${APP_NAME}`));
      expect(localStorage.getItem("novapdf.autoUpdate")).toBe("1");
    });
  });
});

describe("App: navigation and command palette", () => {
  it("a document with every page deleted says so, and offers Open PDF", async () => {
    render(<App />);
    await openDoc(1);
    await nav("Organize");
    press({ key: "Delete" });
    expect(screen.getByRole("heading", { name: "No pages to show" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open PDF" })).toBeInTheDocument();
    // Nothing unbuilt is offered anywhere in the shell.
    expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
  });

  it("the web version's palette leaves out interface size and updates", async () => {
    vi.stubEnv("VITE_PLATFORM", "web");
    try {
      render(<App />);
      press({ key: "k", ctrlKey: true });
      const box = await screen.findByRole("textbox", { name: "Search commands" });
      const dialog = screen.getByRole("dialog", { name: "Command palette" });
      await userEvent.type(box, "interface");
      expect(within(dialog).queryByText("Make interface larger")).toBeNull();
      await userEvent.clear(box);
      await userEvent.type(box, "update");
      expect(within(dialog).queryByText("Check for updates")).toBeNull();
      await userEvent.clear(box);
      await userEvent.type(box, "settings");
      expect(within(dialog).getByText("Saving, recent files, documents, comments and appearance")).toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("Ctrl+K opens the palette; running a command closes it", async () => {
    render(<App />);
    await openDoc(2);
    press({ key: "k", ctrlKey: true });
    const box = await screen.findByRole("textbox", { name: "Search commands" });
    await userEvent.type(box, "organize pages");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "Page tools" })).toBeInTheDocument();

    // One command for each mode of the document view.
    const viewNow = () => within(screen.getByRole("group", { name: "View" })).getByRole("button", { pressed: true });
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "edit document");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), { key: "Enter" });
    expect(screen.getByRole("toolbar", { name: "Document tools" })).toBeInTheDocument();
    expect(viewNow()).toHaveAccessibleName("Edit");
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "read document");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), { key: "Enter" });
    expect(viewNow()).toHaveAccessibleName("Read");
    await nav("Organize");

    // Palette commands that act on the selection.
    await userEvent.click(screen.getByRole("button", { name: /Commands/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Search commands" }), "rotate selected pages right");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), { key: "Enter" });
    expect(screen.getByRole("img", { name: "Rotated 90°" })).toBeInTheDocument();

    press({ key: "k", ctrlKey: true });
    await userEvent.type(screen.getByRole("textbox", { name: "Search commands" }), "light theme");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search commands" }), { key: "Enter" });
    expect(document.documentElement).toHaveClass("light");
    // The theme button switches back.
    await userEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(document.documentElement).not.toHaveClass("light");
  });

  it("palette commands that need a document are hidden without one", async () => {
    render(<App />);
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "save as");
    expect(screen.queryByRole("option", { name: /Save as…/ })).toBeNull();
  });

  it("global shortcuts are ignored while a dialog is open", async () => {
    render(<App />);
    await openDoc(1);
    press({ key: "k", ctrlKey: true });
    await screen.findByRole("dialog", { name: "Command palette" });
    press({ key: "s", ctrlKey: true });
    expect(tauriMock.calls("save_with_dialog")).toHaveLength(0);
  });

  it("document bar: one tool switch, with colours for the drawing tools", async () => {
    render(<App />);
    await openDoc(1);
    const tools = screen.getByRole("toolbar", { name: "Document tools" });
    const tool = (name: string) => within(tools).getByRole("button", { name: new RegExp(`^${name}$`) });
    // The Pointer first; no Hand, Select text or Edit text any more.
    expect(tool("Pointer")).toHaveAttribute("aria-pressed", "true");
    for (const gone of ["Hand", "Select text", "Edit text"]) expect(within(tools).queryByRole("button", { name: gone })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Colour" })).not.toBeInTheDocument();

    await userEvent.click(tool("Highlight"));
    const colours = screen.getByRole("radiogroup", { name: "Colour" });
    expect(within(colours).getByRole("radio", { name: "Yellow" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(colours).getByRole("radio", { name: "Green" }));
    expect(within(colours).getByRole("radio", { name: "Green" })).toHaveAttribute("aria-checked", "true");

    // Ink has its own colour, and an opacity instead of a marker.
    await userEvent.click(tool("Draw"));
    expect(within(screen.getByRole("radiogroup", { name: "Colour" })).getByRole("radio", { name: "Red" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByRole("button", { name: "Marker" })).not.toBeInTheDocument();
    await userEvent.click(within(tools).getByRole("button", { name: "Opacity" }));
    await userEvent.click(within(screen.getByRole("radiogroup", { name: "Opacity" })).getByRole("radio", { name: "30%" }));
    expect(within(screen.getByRole("radiogroup", { name: "Opacity" })).getByRole("radio", { name: "30%" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(tool("Note"));
    expect(within(tools).queryByRole("button", { name: "Opacity" })).not.toBeInTheDocument();

    // Esc never changes the tool: Note stays picked.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(tool("Note")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("App: watermarks", () => {
  it("the palette's Remove watermarks opens the Watermark dialog, which looks in the file", async () => {
    render(<App />);
    const d = await openDoc(2);
    press({ key: "k", ctrlKey: true });
    const box = await screen.findByRole("textbox", { name: "Search commands" });
    await userEvent.type(box, "remove watermarks");
    fireEvent.keyDown(box, { key: "Enter" });
    const dialog = screen.getByRole("dialog", { name: "Watermark" });
    expect(await within(dialog).findByText("No other watermarks in this file")).toBeInTheDocument();
    expect(tauriMock.calls("find_watermarks")).toEqual([{ docId: d.docId, text: null, first: 0, count: 2 }]);
  });

  it("applies a watermark from the Watermark tool and sends it on save", async () => {
    render(<App />);
    await openDoc(1);
    await userEvent.click(screen.getByRole("button", { name: /^Watermark$/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Add watermark" }));
    expect(screen.queryByRole("dialog", { name: "Watermark" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Watermark$/ })).toHaveAttribute("aria-pressed", "true");
    tauriMock.handle("save_with_dialog", () => null);
    press({ key: "s", ctrlKey: true });
    await waitFor(() =>
      expect(tauriMock.calls("save_with_dialog")[0].args).toMatchObject({ watermark: { text: "CONFIDENTIAL" } }),
    );
  });

  it("badges Watermark for watermarks in the file, removes them as page edits, and the badge follows undo", async () => {
    const scan: WatermarkScan = {
      pages: [
        { pageIndex: 0, objects: [4, 5], text: [], annots: [] },
        { pageIndex: 2, objects: [], text: [], annots: [1] },
      ],
      markedObjects: 2,
      annotations: 1,
      matchingText: 0,
    };
    tauriMock.handle("find_watermarks", () => scan);
    render(<App />);
    const d = await openDoc(3);
    // Scanned once in the background, after the first pages had their turn.
    expect(tauriMock.calls("find_watermarks")).toHaveLength(0);
    const badge = () => screen.queryByRole("img", { name: "3 found in this file" });
    await waitFor(() => expect(badge()).toBeInTheDocument(), { timeout: 3000 });
    expect(tauriMock.calls("find_watermarks")).toEqual([{ docId: d.docId, text: null, first: 0, count: 3 }]);
    expect(screen.getByRole("button", { name: /^Watermark$/ })).toHaveAttribute("data-tip", "Watermark (3 found)");

    // The dialog shows that scan instead of scanning again.
    await userEvent.click(screen.getByRole("button", { name: /^Watermark$/ }));
    const dialog = screen.getByRole("dialog", { name: "Watermark" });
    expect(within(dialog).getByText("3 watermarks from other apps")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove 3" }));
    expect(within(dialog).getByText("Removed 3 watermarks from other apps")).toBeInTheDocument();
    expect(badge()).not.toBeInTheDocument();
    // Cancel keeps the removal and adds no watermark of the app's own.
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Watermark" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Watermark$/ })).toHaveAttribute("aria-pressed", "false");
    expect(tauriMock.calls("find_watermarks")).toHaveLength(1);

    press({ key: "z", ctrlKey: true });
    expect(await screen.findByRole("img", { name: "3 found in this file" })).toBeInTheDocument();
    press({ key: "y", ctrlKey: true });
    await waitFor(() => expect(badge()).not.toBeInTheDocument());

    tauriMock.handle("save_with_dialog", () => null);
    press({ key: "s", ctrlKey: true });
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")).toHaveLength(1));
    const pages = (tauriMock.calls("save_with_dialog")[0].args as { pages: unknown[] }).pages;
    expect(pages).toEqual([
      { docId: d.docId, pageIndex: 0, rotation: 0, edits: { removedObjects: [4, 5], removedAnnots: [], blocks: [] } },
      { docId: d.docId, pageIndex: 1, rotation: 0, edits: null },
      { docId: d.docId, pageIndex: 2, rotation: 0, edits: { removedObjects: [], removedAnnots: [1], blocks: [] } },
    ]);
  });

  it("badges Watermark for large untagged text on two pages, not for one on a single page", async () => {
    const wm = (key: string) => [{ object: 0, key, lone: true }];
    tauriMock.handle("find_watermarks", () => ({
      pages: [
        { pageIndex: 0, objects: [], text: [], annots: [], candidates: wm("- preview -") },
        { pageIndex: 1, objects: [], text: [], annots: [], candidates: wm("cover title") },
        { pageIndex: 2, objects: [], text: [], annots: [], candidates: wm("- preview -") },
      ],
      markedObjects: 0,
      annotations: 0,
      matchingText: 0,
    }));
    render(<App />);
    await openDoc(3);
    expect(await screen.findByRole("img", { name: "2 found in this file" }, { timeout: 3000 })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Watermark$/ }));
    const dialog = screen.getByRole("dialog", { name: "Watermark" });
    expect(within(dialog).getByText("2 watermarks from other apps")).toBeInTheDocument();
    expect(within(dialog).getByText("2 in large text (2 pages)")).toBeInTheDocument();
  });
});

describe("App: more commands (2026-12-14)", () => {
  const box = () => screen.getByRole("textbox", { name: "Search commands" });
  /** Opens Commands and types a search. */
  const search = async (text: string) => {
    if (!screen.queryByRole("dialog", { name: "Command palette" })) press({ key: "k", ctrlKey: true });
    await screen.findByRole("textbox", { name: "Search commands" });
    await userEvent.clear(box());
    await userEvent.type(box(), text);
  };
  /** Searches for a command and runs it with a click. */
  const run = async (text: string, name: string = text) => {
    await search(text);
    await userEvent.click(option(name)!);
  };
  const closePalette = () => fireEvent.keyDown(box(), { key: "Escape" });
  const item = (id: number, fileName: string, folder = "docs") => ({ id, fileName, folder, openedAt: Date.now() });

  it("Open recent: one command per recent file, newest first, folder as description; runs what the Open menu's row runs", async () => {
    recentList = { enabled: true, items: Array.from({ length: 12 }, (_, i) => item(20 - i, `file${i}.pdf`, `folder${i}`)) };
    render(<App />);
    tauriMock.handle("open_recent", (a) => opened(doc(nextDoc++, 2, `file${20 - (a.id as number)}.pdf`)));
    await waitFor(() => expect(tauriMock.calls("list_recent")).toHaveLength(1));
    await search("open recent");
    // At most 10, as the menu shows.
    expect(optionNames()).toEqual(Array.from({ length: 10 }, (_, i) => `Open recent: file${i}.pdf`));
    expect(option("Open recent: file1.pdf")).toHaveAttribute("aria-description", "folder1");
    // The file name finds it too.
    await search("file3");
    expect(optionNames()).toEqual(["Open recent: file3.pdf"]);
    await userEvent.click(option("Open recent: file3.pdf")!);
    await findTab("file3.pdf");
    expect(tauriMock.calls("open_recent")).toEqual([{ id: 17 }]);
  });

  it("with no search, the 3 newest recent files are rows and More recent files… searches for the rest", async () => {
    recentList = { enabled: true, items: Array.from({ length: 5 }, (_, i) => item(20 - i, `file${i}.pdf`)) };
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("list_recent")).toHaveLength(1));
    press({ key: "k", ctrlKey: true });
    await screen.findByRole("textbox", { name: "Search commands" });
    const recentRows = () => optionNames().filter((n) => /^(Open recent|More recent)/.test(n ?? ""));
    expect(recentRows()).toEqual(["Open recent: file0.pdf", "Open recent: file1.pdf", "Open recent: file2.pdf", "More recent files…"]);
    expect(option("More recent files…")).toHaveAttribute("aria-description", "2 more");
    // It searches instead of closing: all five show.
    await userEvent.click(option("More recent files…")!);
    expect(box()).toHaveValue("open recent");
    expect(optionNames()).toEqual(Array.from({ length: 5 }, (_, i) => `Open recent: file${i}.pdf`));
  });

  it("Open recent is absent while recent files are off or the list is empty", async () => {
    recentList = { enabled: false, items: [item(1, "a.pdf")] };
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("list_recent")).toHaveLength(1));
    await search("open recent");
    expect(optionNames()).toEqual([]);
  });

  it("turns recent files off and on, as the Settings toggle does", async () => {
    recentList = { enabled: true, items: [item(1, "a.pdf")] };
    tauriMock.handle("set_recent_enabled", (a) => (a.enabled ? { enabled: true, items: [] } : { enabled: false, items: [] }));
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("list_recent")).toHaveLength(1));
    await search("recent files");
    expect(option("Turn on recent files")).toBeNull();
    await userEvent.click(option("Turn off recent files")!);
    expect(tauriMock.calls("set_recent_enabled")).toEqual([{ enabled: false }]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Recent files" })).not.toBeInTheDocument());
    await search("open recent");
    expect(optionNames()).toEqual([]);
    await search("recent files");
    expect(optionNames()).toContain("Turn on recent files");
    expect(optionNames()).not.toContain("Turn off recent files");
    await userEvent.click(option("Turn on recent files")!);
    expect(tauriMock.calls("set_recent_enabled")).toEqual([{ enabled: false }, { enabled: true }]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Recent files" })).toBeInTheDocument());
  });

  it("Previous tab mirrors Next tab, with its Ctrl+Shift+Tab; hidden with one tab", async () => {
    render(<App />);
    await openDoc(1, "a.pdf");
    await search("previous tab");
    expect(option("Previous tab")).toBeNull();
    closePalette();
    await openDoc(1, "b.pdf");
    await search("previous tab");
    expect(option("Previous tab")).toHaveTextContent(keyParts("Ctrl+Shift+Tab").join(""));
    await userEvent.click(option("Previous tab")!);
    expect(activeTabName()).toBe("a.pdf");
  });

  describe("in the document view", () => {
    beforeAll(() => {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
    });
    afterAll(() => {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    });
    const zoomValue = () => (screen.getByRole("textbox", { name: "Zoom" }) as HTMLInputElement).value;

    it("Zoom in, Zoom out, Fit width and Actual size do what the zoom group does", async () => {
      render(<App />);
      await openDoc(2);
      const fit = zoomValue();
      // At fit width, Fit width is off, as its button is.
      await search("fit width");
      expect(optionNames()).toEqual([]);
      await search("zoom");
      // Settings › Documents holds the default zoom.
      expect(optionNames()).toEqual(["Zoom in", "Zoom out", "Settings: Documents"]);
      expect(option("Zoom in")).toHaveTextContent(keyParts("Mod+Plus").join(""));
      await userEvent.click(option("Zoom in")!);
      expect(Number(zoomValue())).toBeGreaterThan(Number(fit));
      await run("fit width", "Fit width");
      expect(zoomValue()).toBe(fit);
      await run("zoom out", "Zoom out");
      expect(Number(zoomValue())).toBeLessThan(Number(fit));
      await run("actual size", "Actual size");
      expect(zoomValue()).toBe("100");
      await search("actual size");
      expect(optionNames()).toEqual([]);
      closePalette();
      // Not in Organize (only the Settings section with the default zoom).
      await nav("Organize");
      await search("zoom");
      expect(optionNames()).toEqual(["Settings: Documents"]);
      await search("go to page");
      expect(optionNames()).toEqual([]);
    });

    it("Go to page… puts the caret in the page field with its number selected", async () => {
      render(<App />);
      await openDoc(3);
      await run("go to page", "Go to page…");
      const field = screen.getByRole("textbox", { name: "Page number" }) as HTMLInputElement;
      await waitFor(() => expect(field).toHaveFocus());
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
    });
  });

  it("Go to page… is hidden while the page field is folded away", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.dataset.measure ? 500 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 100 : 0;
    });
    try {
      render(<App />);
      await openDoc(3);
      await search("go to page");
      expect(optionNames()).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("interface size: larger, smaller and reset step through Settings' sizes, each hidden at its end", async () => {
    tauriMock.handle("interface_size_set", (a) => a.factor);
    render(<App />);
    const sizes = () => optionNames().filter((n) => / interface( |$)/.test(n!));
    await search("interface");
    expect(sizes()).toEqual(["Make interface larger"]);
    expect(option("Make interface larger")).toHaveAttribute("aria-description", "Text, icons and controls at 110%");
    for (const z of [1.1, 1.25, 1.5]) {
      await run("interface larger", "Make interface larger");
      await waitFor(() => expect(tauriMock.calls("interface_size_set").at(-1)).toEqual({ factor: z }));
    }
    await search("interface");
    await waitFor(() => expect(sizes()).toEqual(["Make interface smaller", "Reset interface size"]));
    await userEvent.click(option("Make interface smaller")!);
    await waitFor(() => expect(tauriMock.calls("interface_size_set").at(-1)).toEqual({ factor: 1.25 }));
    await run("reset interface", "Reset interface size");
    await waitFor(() => expect(tauriMock.calls("interface_size_set").at(-1)).toEqual({ factor: 1 }));
    await search("interface");
    await waitFor(() => expect(sizes()).toEqual(["Make interface larger"]));
  });

  it("the sanitize command says what its click does, on and off", async () => {
    render(<App />);
    await search("sanitize");
    expect(option("Turn off sanitize on save")).toHaveAttribute("aria-description", "Keep everything in the file when saving");
    await userEvent.click(option("Turn off sanitize on save")!);
    await search("sanitize");
    expect(option("Turn on sanitize on save")).toHaveAttribute(
      "aria-description",
      "Remove scripts, media, attachments and unsafe links from saved files",
    );
  });

  it("Settings: one command per section opens Settings at it; the gear opens at the top again", async () => {
    render(<App />);
    await search("settings:");
    expect(optionNames()).toEqual(["Settings: General", "Settings: Documents", "Settings: Comments", "Settings: Appearance", "Settings: Shortcuts", "Settings: About"]);
    expect(option("Settings: Comments")).toHaveAttribute("aria-description", "Your name on new comments");
    // Found by what is in them.
    await search("keyboard");
    expect(optionNames()).toEqual(["Settings: Shortcuts"]);
    await search("updates");
    expect(optionNames()).toContain("Settings: About");
    await run("settings: appearance", "Settings: Appearance");
    const current = () =>
      within(screen.getByRole("navigation", { name: "Settings sections" }))
        .getAllByRole("button")
        .find((b) => b.getAttribute("aria-current") === "true");
    expect(current()).toHaveTextContent("Appearance");
    // Already open: it jumps.
    await run("settings: about", "Settings: About");
    expect(current()).toHaveTextContent("About");
    await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(current()).toHaveTextContent("General");
  });

  it("toasts hang under the tab bar, or under the top bar while Settings hides the tab bar", async () => {
    render(<App />);
    const host = () => document.querySelector<HTMLElement>(".toast-host")!;
    expect(host().style.top).toBe("94px");
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(host().style.top).toBe("53px");
    await userEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(host().style.top).toBe("94px");
  });
});

describe("App: Word import (v0.4.0)", () => {
  const word = () => tauriMock.handle("word_import_available", () => true);
  /** The Open button's chevron menu. */
  const openMenu = async () => {
    await userEvent.click(await screen.findByRole("button", { name: /^(Recent files|Import Word file)$/ }));
    return screen.getByRole("menu");
  };
  const importItem = async () => within(await openMenu()).getByRole("menuitem", { name: "Import Word file…" });

  it("says when a Word file was converted, and saves it as a PDF", async () => {
    render(<App />);
    const outcome = opened(doc(nextDoc++, 2, "plan.docx"));
    outcome.document!.converted = { missingFonts: ["Calibri"] };
    tauriMock.handle("open_with_dialog", () => [outcome]);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByText("Converted plan.docx from Word")).toBeInTheDocument();
    expect(screen.getByText(/replaced: Calibri$/).closest(".toast")).toHaveClass("warning");
    expect(tabNames()).toEqual(["plan.docx"]);

    tauriMock.handle("save_with_dialog", () => null);
    await userEvent.click(screen.getByRole("button", { name: /Save as/ }));
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")).toHaveLength(1));
    expect(tauriMock.calls("save_with_dialog")[0].args).toMatchObject({ suggestedName: "plan-edited.pdf" });
  });

  it("Import Word file in the Open menu converts the picked files one at a time", async () => {
    word();
    render(<App />);
    tauriMock.handle("pick_word_files", () => ["C:\\docs\\plan.docx", "C:\\docs\\notes.docx"]);
    const pending: (() => void)[] = [];
    tauriMock.handle("import_word", (a) => {
      const name = (a.path as string).split("\\").pop()!;
      const outcome = opened(doc(400 + nextDoc++, 2, name));
      outcome.document!.converted = { missingFonts: [] };
      return new Promise((resolve) => pending.push(() => resolve(outcome)));
    });
    await userEvent.click(await importItem());
    expect(await screen.findByText("Converting plan.docx…")).toBeInTheDocument();
    expect(screen.getByText("1 of 2. Large files can take up to half a minute")).toBeInTheDocument();
    // Save as waits while files convert.
    expect(screen.getByRole("button", { name: /Save as/ })).toBeDisabled();
    await act(async () => pending[0]());
    expect(await screen.findByText("Converting notes.docx…")).toBeInTheDocument();
    await act(async () => pending[1]());
    await waitFor(() => expect(tabNames()).toEqual(["plan.docx", "notes.docx"]));
    expect(tauriMock.calls("import_word")).toEqual([{ path: "C:\\docs\\plan.docx" }, { path: "C:\\docs\\notes.docx" }]);
    expect(await screen.findByText("Converted notes.docx from Word")).toBeInTheDocument();
    expect(screen.getByText("The layout may differ a little from Word's").closest(".toast")).toHaveClass("info");
  });

  it("several converted files are one toast", async () => {
    render(<App />);
    const a = opened(doc(nextDoc++, 1, "a.docx"));
    const b = opened(doc(nextDoc++, 1, "b.docx"));
    a.document!.converted = { missingFonts: [] };
    b.document!.converted = { missingFonts: [] };
    tauriMock.handle("open_with_dialog", () => [a, b]);
    await userEvent.click(screen.getByRole("button", { name: /^Open$/ }));
    expect(await screen.findByText("Converted 2 files from Word")).toBeInTheDocument();
  });

  it("a Word file that fails to import is reported, and the next one still converts", async () => {
    word();
    render(<App />);
    tauriMock.handle("pick_word_files", () => ["bad.docx", "good.docx"]);
    tauriMock.handle("import_word", (a) => {
      if (a.path === "bad.docx") throw "This Word file is damaged.";
      return opened(doc(450 + nextDoc++, 1, "good.docx"));
    });
    await userEvent.click(await importItem());
    await waitFor(() => expect(tabNames()).toEqual(["good.docx"]));
    expect(tauriMock.calls("import_word")).toHaveLength(2);
  });

  it("reports a failed conversion with its reason", async () => {
    word();
    render(<App />);
    tauriMock.handle("pick_word_files", () => ["bad.docx"]);
    tauriMock.handle("import_word", () => {
      throw "This Word file is damaged.";
    });
    await userEvent.click(await importItem());
    expect(await screen.findByText("Couldn't convert bad.docx")).toBeInTheDocument();
    expect(screen.getByText("This Word file is damaged.")).toBeInTheDocument();
  });

  it("a cancelled pick does nothing, and a failing one is reported", async () => {
    word();
    render(<App />);
    tauriMock.handle("pick_word_files", () => []);
    await userEvent.click(await importItem());
    expect(tauriMock.calls("import_word")).toEqual([]);
    tauriMock.handle("pick_word_files", () => {
      throw "Word files can't be opened in this version of the app.";
    });
    await userEvent.click(await importItem());
    expect(await screen.findByText("Couldn't import Word files")).toBeInTheDocument();
  });

  it("without Word import: no menu item, no command, and Open stands alone with recent files off", async () => {
    recentList = { enabled: false, items: [] };
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("list_recent").length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "Import Word file" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recent files" })).not.toBeInTheDocument();
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "word");
    expect(optionNames()).toEqual([]);
  });

  it("with recent files off the chevron holds only Import Word file", async () => {
    word();
    recentList = { enabled: false, items: [] };
    render(<App />);
    const menu = await openMenu();
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Import Word file…"]);
  });

  it("Commands and the macOS File menu import Word files too", async () => {
    word();
    render(<App />);
    await screen.findByRole("button", { name: "Recent files" });
    tauriMock.handle("pick_word_files", () => []);
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "import word");
    await userEvent.click(option("Import Word file…")!);
    await waitFor(() => expect(tauriMock.calls("pick_word_files")).toHaveLength(1));
    menuClick({ action: "importWord" });
    await waitFor(() => expect(tauriMock.calls("pick_word_files")).toHaveLength(2));
  });

  it("dropped Word files are converted and dropped PDFs opened, in the order of the drop", async () => {
    word();
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("word_import_available")).toHaveLength(1));
    tauriMock.handle("open_dropped", (a) => (a.paths as string[]).map((p) => opened(doc(500 + nextDoc++, 1, p))));
    tauriMock.handle("import_word", (a) => opened(doc(550 + nextDoc++, 1, a.path as string)));
    await act(async () => tauriMock.emit("drag-hover", true));
    expect(screen.getByText("Each file opens in its own tab. Word files are converted to PDF first.")).toBeInTheDocument();
    await act(async () => tauriMock.emit("drag-hover", false));
    await act(async () => tauriMock.emit("files-dropped", ["a.pdf", "b.DOCX", "c.pdf"]));
    await waitFor(() => expect(tabNames()).toEqual(["a.pdf", "b.DOCX", "c.pdf"]));
    expect(tauriMock.calls("open_dropped")).toEqual([{ paths: ["a.pdf"] }, { paths: ["c.pdf"] }]);
    expect(tauriMock.calls("import_word")).toEqual([{ path: "b.DOCX" }]);
  });

  it("a Word file the app is launched with waits until Word import is known to be available", async () => {
    let available!: (on: boolean) => void;
    tauriMock.handle("word_import_available", () => new Promise<boolean>((r) => (available = r)));
    tauriMock.handle("take_launch_files", () => ["C:\\docs\\plan.docx"]);
    tauriMock.handle("import_word", (a) => opened(doc(600 + nextDoc++, 1, (a.path as string).split("\\").pop()!)));
    tauriMock.handle("open_dropped", () => []);
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("take_launch_files")).toHaveLength(1));
    expect(tauriMock.calls("open_dropped")).toEqual([]);
    await act(async () => available(true));
    await waitFor(() => expect(tabNames()).toEqual(["plan.docx"]));
    expect(tauriMock.calls("open_dropped")).toEqual([]);
  });

  it("a Word file on the recent list is converted again, after an import already running", async () => {
    word();
    recentList = { enabled: true, items: [{ id: 7, fileName: "notes.docx", folder: "/docs", openedAt: Date.now() }] };
    render(<App />);
    let finishImport!: () => void;
    tauriMock.handle("pick_word_files", () => ["plan.docx"]);
    tauriMock.handle("import_word", () => new Promise((r) => (finishImport = () => r(opened(doc(700 + nextDoc++, 1, "plan.docx"))))));
    tauriMock.handle("open_recent", () => opened(doc(710 + nextDoc++, 2, "notes.docx")));
    await userEvent.click(await importItem());
    expect(await screen.findByText("Converting plan.docx…")).toBeInTheDocument();
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: /notes\.docx/ }));
    // The recent file waits its turn.
    expect(tauriMock.calls("open_recent")).toEqual([]);
    await act(async () => finishImport());
    await waitFor(() => expect(tabNames()).toEqual(["plan.docx", "notes.docx"]));
    expect(tauriMock.calls("open_recent")).toEqual([{ id: 7 }]);
  });
});

describe("App: settings from v0.4.0", () => {
  const setPrefs = (prefs: Record<string, unknown>) => localStorage.setItem("novapdf.prefs", JSON.stringify(prefs));
  const item = (id: number, fileName: string) => ({ id, fileName, folder: "/docs", openedAt: Date.now() });
  const settingsShown = () => screen.queryByRole("navigation", { name: "Settings sections" });
  afterEach(() => localStorage.removeItem("novapdf.prefs"));

  it("Mod+, opens Settings", async () => {
    render(<App />);
    expect(settingsShown()).not.toBeInTheDocument();
    press({ key: ",", ctrlKey: true });
    expect(settingsShown()).toBeInTheDocument();
  });

  it("sanitize on save is remembered across launches", async () => {
    const first = render(<App />);
    await openSettings();
    await userEvent.click(toggle("Sanitize on save"));
    first.unmount();
    render(<App />);
    await openDoc(1);
    tauriMock.handle("save_with_dialog", () => null);
    await userEvent.click(screen.getByRole("button", { name: /Save as/ }));
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")[0].args).toMatchObject({ sanitize: false }));
  });

  it("the first file opens in the view Settings names", async () => {
    setPrefs({ openView: "grid" });
    render(<App />);
    await openDoc(2);
    expect(screen.getByRole("toolbar", { name: "Page tools" })).toBeInTheDocument();
  });

  it("the first file opens in Edit when Settings says Edit", async () => {
    setPrefs({ openView: "edit" });
    render(<App />);
    await openDoc(2);
    expect(within(screen.getByRole("group", { name: "View" })).getByRole("button", { pressed: true })).toHaveAccessibleName("Edit");
    expect(screen.getByRole("button", { name: "Add text" })).toBeInTheDocument();
  });

  it("Replace tab: a new file takes the place of a clean front tab, never one with unsaved changes", async () => {
    setPrefs({ openIn: "replace" });
    render(<App />);
    const a = await openDoc(2, "a.pdf");
    await openDoc(2, "b.pdf");
    expect(tabNames()).toEqual(["b.pdf"]);
    await waitFor(() => expect(tauriMock.calls("close_document")).toEqual([{ docId: a.docId }]));
    await nav("Organize");
    press({ key: "r" });
    await openDoc(2, "c.pdf");
    expect(tabNames()).toEqual(["b.pdf", "c.pdf"]);
    expect(tauriMock.calls("close_document")).toHaveLength(1);
  });

  it("Replace tab leaves a tab alone while Home covers it", async () => {
    setPrefs({ openIn: "replace" });
    recentList = { enabled: true, items: [item(3, "home.pdf")] };
    render(<App />);
    await openDoc(2, "a.pdf");
    await userEvent.click(screen.getByRole("button", { name: "Home" }));
    await userEvent.click(await within(await screen.findByRole("list", { name: "Home" })).findByRole("button", { name: "home.pdf" }));
    await findTab("home.pdf");
    expect(tabNames()).toEqual(["a.pdf", "home.pdf"]);
  });

  it("Last file: reopens the newest recent file at launch", async () => {
    setPrefs({ startup: "last" });
    recentList = { enabled: true, items: [item(7, "last.pdf"), item(3, "older.pdf")] };
    tauriMock.handle("open_recent", () => opened(doc(nextDoc++, 2, "last.pdf")));
    render(<App />);
    await findTab("last.pdf");
    expect(tauriMock.calls("open_recent")).toEqual([{ id: 7 }]);
  });

  it("Last file: not when the OS opened a file, or when the list is off", async () => {
    setPrefs({ startup: "last" });
    recentList = { enabled: true, items: [item(7, "last.pdf")] };
    tauriMock.handle("take_launch_files", () => ["double-clicked.pdf"]);
    tauriMock.handle("open_dropped", () => [opened(doc(nextDoc++, 1, "double-clicked.pdf"))]);
    const launched = render(<App />);
    await findTab("double-clicked.pdf");
    expect(tauriMock.calls("open_recent")).toHaveLength(0);
    launched.unmount();

    tauriMock.handle("take_launch_files", () => []);
    recentList = { enabled: false, items: [] };
    render(<App />);
    await waitFor(() => expect(tauriMock.calls("list_recent").length).toBeGreaterThanOrEqual(4));
    expect(tauriMock.calls("open_recent")).toHaveLength(0);
  });

  it("Settings › General clears the recent list", async () => {
    recentList = { enabled: true, items: [item(7, "a.pdf")] };
    tauriMock.handle("clear_recent", () => (recentList = { enabled: true, items: [] }));
    render(<App />);
    await openSettings();
    const box = screen.getByRole("region", { name: "General" });
    await waitFor(() => expect(within(box).getByText("1 file on the list")).toBeInTheDocument());
    await userEvent.click(within(box).getByRole("button", { name: "Clear list" }));
    await waitFor(() => expect(within(box).getByText("The list is empty")).toBeInTheDocument());
  });
});

describe("App: print and compress (v0.5.0)", () => {
  /** Renders made for printing. */
  const printRenders = () =>
    tauriMock
      .calls("render_page")
      .map((c) => (c as { args: { width: number; pageIndex: number; rotation: number; priority: string } }).args)
      .filter((a) => a.priority === "print");
  const printImages = () => document.querySelectorAll("#print-root img.print-page");
  const ctrlP = () => {
    const ev = new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void document.body.dispatchEvent(ev));
    return ev;
  };
  afterEach(() => {
    window.dispatchEvent(new Event("afterprint"));
  });

  it("Ctrl+P prints the document's pages as they are, never the app", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<App />);
    await openDoc(2);
    await nav("Organize");
    press({ key: "r" }); // the current page, page 1, comes in selected

    expect(ctrlP().defaultPrevented).toBe(true);
    await waitFor(() => expect(print).toHaveBeenCalledOnce());
    expect(printImages()).toHaveLength(2);
    expect(printRenders()).toEqual([
      expect.objectContaining({ pageIndex: 0, rotation: 90, width: 1650 }),
      expect.objectContaining({ pageIndex: 1, rotation: 0, width: 1275 }),
    ]);
    expect(screen.queryByRole("dialog", { name: "Preparing to print" })).toBeNull();
    window.dispatchEvent(new Event("afterprint"));
    expect(printImages()).toHaveLength(0);
  });

  it("takes Ctrl+P on Home and with a dialog open, and prints nothing", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<App />);
    expect(ctrlP().defaultPrevented).toBe(true);
    await openDoc(1);
    press({ key: "k", ctrlKey: true });
    expect(ctrlP().defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(print).not.toHaveBeenCalled();
    expect(printRenders()).toEqual([]);
  });

  it("prints from the top bar, Commands and the macOS File menu", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<App />);
    expect(screen.getByRole("button", { name: "Print" })).toBeDisabled();
    await openDoc(1);
    await userEvent.click(screen.getByRole("button", { name: "Print" }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "print");
    await userEvent.click(option("Print…")!);
    await waitFor(() => expect(print).toHaveBeenCalledTimes(2));
    menuClick({ action: "print" });
    await waitFor(() => expect(print).toHaveBeenCalledTimes(3));
  });

  it("shows progress, keeps the keyboard, and Cancel stops before the print dialog", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<App />);
    await openDoc(3);
    const held: (() => void)[] = [];
    tauriMock.handle("render_page", () => new Promise((r) => held.push(() => r(JPEG_BYTES))));
    press({ key: "p", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Preparing to print" });
    expect(dialog).toHaveTextContent("Page 0 of 3.");
    await waitFor(() => expect(tauriMock.calls("set_menu_state").at(-1)?.state).toMatchObject({ modal: true }));
    press({ key: "k", ctrlKey: true });
    press({ key: "p", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();

    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    act(() => held.shift()!());
    await waitFor(() => expect(dialog).toHaveTextContent("Page 1 of 3."));
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    act(() => held.splice(0).forEach((r) => r()));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Preparing to print" })).toBeNull());
    expect(print).not.toHaveBeenCalled();
    expect(printImages()).toHaveLength(0);
    expect(screen.queryByText("Couldn't print")).toBeNull();
  });

  it("says when the pages couldn't be made ready", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<App />);
    await openDoc(1);
    tauriMock.handle("render_page", (a) => {
      if ((a.args as { priority: string }).priority === "print") throw "The PDF engine stopped.";
      return JPEG_BYTES;
    });
    press({ key: "p", ctrlKey: true });
    expect(await screen.findByText("Couldn't print")).toBeInTheDocument();
    expect(screen.getByText("The PDF engine stopped.")).toBeInTheDocument();
    expect(print).not.toHaveBeenCalled();
  });

  it("Compress PDF saves a smaller copy with the level picked and gives the sizes", async () => {
    render(<App />);
    const d = await openDoc(1, "Scan.pdf");
    tauriMock.handle("save_with_dialog", () => ({
      path: "/out/Scans/Scan-compressed.pdf",
      warnings: [],
      size: 3_100_000,
      originalSize: 12_400_000,
    }));
    press({ key: "k", ctrlKey: true });
    await userEvent.type(await screen.findByRole("textbox", { name: "Search commands" }), "compress");
    await userEvent.click(option("Compress PDF…")!);
    const dialog = screen.getByRole("dialog", { name: "Compress PDF" });
    await userEvent.click(within(dialog).getByRole("radio", { name: /Smallest file/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Compress and save…" }));
    expect(await screen.findByText("Saved to Scans")).toBeInTheDocument();
    expect(screen.getByText("12 MB → 3.1 MB (75% smaller)")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Compress PDF" })).not.toBeInTheDocument();
    expect(tauriMock.calls("save_with_dialog")).toEqual([
      {
        args: {
          pages: [{ docId: d.docId, pageIndex: 0, rotation: 0, edits: null }],
          watermark: null,
          sanitize: true,
          suggestedName: "Scan-compressed.pdf",
          compress: "smallest",
        },
      },
    ]);
  });

  it("a compressed copy of a protected file says both; the File menu opens Compress, Cancel saves nothing", async () => {
    render(<App />);
    await openDoc(1);
    menuClick({ action: "compress" });
    expect(screen.getByRole("dialog", { name: "Compress PDF" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(tauriMock.calls("save_with_dialog") ?? []).toHaveLength(0);
    tauriMock.handle("save_with_dialog", () => ({ path: "/out/s.pdf", warnings: [], protected: true, size: 2000 }));
    menuClick({ action: "compress" });
    await userEvent.click(screen.getByRole("button", { name: "Compress and save…" }));
    expect(await screen.findByText("2.0 KB. Opens with the same password")).toBeInTheDocument();
  });

  it("a failed compressed save retries with the same level", async () => {
    render(<App />);
    await openDoc(1);
    tauriMock.handle("save_with_dialog", () => {
      throw "Disk full";
    });
    menuClick({ action: "compress" });
    await userEvent.click(within(screen.getByRole("dialog", { name: "Compress PDF" })).getByRole("radio", { name: /Lossless/ }));
    await userEvent.click(screen.getByRole("button", { name: "Compress and save…" }));
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(tauriMock.calls("save_with_dialog")).toHaveLength(2));
    expect(tauriMock.calls("save_with_dialog")[1].args).toMatchObject({ compress: "lossless" });
  });
});
