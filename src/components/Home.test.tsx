import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HomeItem, HomeView } from "../lib/types";
import { NEEDS_PASSWORD, WORD_COVER } from "../lib/types";

// Covers and the hold live in module state, so each test loads fresh modules.
let Home: typeof import("./Home").Home;
let tauriMock: typeof import("../test/tauri").tauriMock;

/** The `render_cover` reply: page count (u32 LE), then the JPEG bytes. */
function coverReply(pages: number): ArrayBuffer {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setUint32(0, pages, true);
  new Uint8Array(buf, 4).set([0xff, 0xd8, 0xff, 0xe0]);
  return buf;
}

const item = (id: number, fileName: string, open = false): HomeItem => ({ id, fileName, stamp: `s${id}`, open });
const view = (items: HomeItem[], extra: Partial<HomeView> = {}): HomeView => ({
  source: "recent",
  folderName: null,
  state: "ok",
  items,
  ...extra,
});

/** Page counts by id; a string answers with that error instead. */
function covers(byId: Record<number, number | string>) {
  tauriMock.handle("render_cover", (a) => {
    const got = byId[(a.args as { id: number }).id];
    if (typeof got === "string") throw got;
    return coverReply(got);
  });
}
const coverCalls = () => tauriMock.calls("render_cover").map((c) => c.args as Record<string, unknown>);

beforeEach(async () => {
  vi.resetModules();
  ({ Home } = await import("./Home"));
  tauriMock = (await import("../test/tauri")).tauriMock;
  tauriMock.handle("release_cover_hold", () => undefined);
});
afterEach(() => {
  vi.useRealTimers();
});

function show(v: HomeView | null, onOpen = vi.fn(), onChooseFolder = vi.fn()) {
  const r = render(<Home view={v} onOpen={onOpen} onChooseFolder={onChooseFolder} />);
  return { ...r, onOpen, onChooseFolder };
}
const card = (name: string) => screen.getByRole("button", { name });
const cardItem = (name: string) => card(name).closest("[role=listitem]") as HTMLElement;

async function drawn(name: string) {
  await waitFor(() => expect(card(name).querySelector("img")).toHaveAttribute("src"));
}

describe("Home", () => {
  it("a card per file with its cover, name and page count", async () => {
    covers({ 1: 3, 2: 1 });
    show(view([item(1, "a.pdf"), item(2, "b.pdf")]));
    expect(screen.getByRole("list", { name: "Home" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    await drawn("a.pdf");
    await drawn("b.pdf");
    expect(card("a.pdf").querySelector("img")?.getAttribute("src")).toMatch(/^blob:/);
    expect(within(card("a.pdf")).getByText("3 pages")).toBeInTheDocument();
    expect(within(card("b.pdf")).getByText("1 page")).toBeInTheDocument();
    expect(coverCalls()).toEqual([
      expect.objectContaining({ id: 1, pageIndex: 0, hold: false }),
      expect.objectContaining({ id: 2, pageIndex: 0, hold: false }),
    ]);
  });

  it("cards take the width they are given, with an A4 well", () => {
    const r = render(<Home view={view([item(1, "a.pdf")])} width={220} onOpen={vi.fn()} onChooseFolder={vi.fn()} />);
    expect(cardItem("a.pdf")).toHaveStyle({ width: "220px" });
    expect(r.container.querySelector(".thumb-img")).toHaveStyle({ height: "311px" });
  });

  it("a file open in a tab gets the on strip (the toggle underline) and aria-current", () => {
    covers({ 1: 1, 2: 1 });
    show(view([item(1, "a.pdf", true), item(2, "b.pdf")]));
    expect(card("a.pdf")).toHaveAttribute("aria-current", "true");
    expect(card("b.pdf")).not.toHaveAttribute("aria-current");
    const strip = (name: string) => cardItem(name).querySelector(".bg-accent.bottom-0");
    expect(strip("a.pdf")).not.toBeNull();
    expect(strip("b.pdf")).toBeNull();
    // Both keep the card's usual edge; no selection ring.
    for (const name of ["a.pdf", "b.pdf"]) {
      expect(cardItem(name).querySelector(":scope > span.absolute")!.className).toContain("ring-line");
      expect(cardItem(name).innerHTML).not.toContain("--selection-ring");
    }
  });

  it("shows no page count until it is known", () => {
    tauriMock.handle("render_cover", () => new Promise(() => {}));
    show(view([item(1, "a.pdf")]));
    expect(within(card("a.pdf")).queryByText(/page/)).toBeNull();
    expect(card("a.pdf").querySelector("img")).toBeNull();
  });

  it("keeps the page count of a cover that finished while the card was off screen", async () => {
    // A controllable IntersectionObserver; the cards share one, made on first use.
    let report: IntersectionObserverCallback = () => {};
    const original = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) {
        report = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    try {
      vi.resetModules();
      ({ Home } = await import("./Home"));
      let finish = () => {};
      tauriMock.handle("render_cover", () => new Promise((resolve) => (finish = () => resolve(coverReply(3)))));
      show(view([item(1, "a.pdf")]));
      const well = card("a.pdf").firstElementChild!;
      const seen = (isIntersecting: boolean) =>
        act(() => report([{ target: well, isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver));

      seen(true);
      expect(coverCalls()).toHaveLength(1);
      seen(false);
      await act(async () => finish());
      expect(card("a.pdf").querySelector("img")).toBeNull();
      seen(true);
      await drawn("a.pdf");
      expect(within(card("a.pdf")).getByText("3 pages")).toBeInTheDocument();
      fireEvent.pointerEnter(cardItem("a.pdf"));
      expect(screen.getByRole("button", { name: "Next page" })).toBeInTheDocument();
      expect(coverCalls().filter((c) => c.pageIndex === 0)).toHaveLength(1);
    } finally {
      globalThis.IntersectionObserver = original;
    }
  });

  it("a click or Enter opens the file", async () => {
    covers({ 1: 3 });
    const a = item(1, "a.pdf");
    const { onOpen } = show(view([a]));
    fireEvent.click(card("a.pdf"));
    expect(onOpen).toHaveBeenCalledWith(a);
    fireEvent.keyDown(card("a.pdf"), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("the arrows flip on the card and never open it", async () => {
    covers({ 1: 3 });
    const { onOpen } = show(view([item(1, "a.pdf")]));
    await drawn("a.pdf");
    fireEvent.pointerEnter(cardItem("a.pdf"));
    // Page 2 renders in the background as soon as the pointer is on the card.
    expect(coverCalls()).toContainEqual(expect.objectContaining({ id: 1, pageIndex: 1, hold: true }));
    const prev = screen.getByRole("button", { name: "Previous page" });
    const next = screen.getByRole("button", { name: "Next page" });
    expect(prev).toBeDisabled();

    fireEvent.click(next);
    expect(within(card("a.pdf")).getByText("2 / 3")).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();
    // The pages either side render ahead; page 1 is already drawn.
    expect(coverCalls()).toContainEqual(expect.objectContaining({ id: 1, pageIndex: 2, hold: true }));
    expect(coverCalls().filter((c) => c.pageIndex === 0)).toHaveLength(1);
    expect(coverCalls().filter((c) => c.pageIndex === 1)).toHaveLength(1);
    await drawn("a.pdf");

    fireEvent.click(next);
    expect(within(card("a.pdf")).getByText("3 / 3")).toBeInTheDocument();
    expect(next).toBeDisabled();
    expect(prev).toBeEnabled();
    fireEvent.click(prev);
    fireEvent.click(prev);
    expect(within(card("a.pdf")).getByText("3 pages")).toBeInTheDocument();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("Left and Right flip a focused card and don't reach the window", async () => {
    covers({ 1: 3 });
    show(view([item(1, "a.pdf")]));
    await drawn("a.pdf");
    const spy = vi.fn();
    window.addEventListener("keydown", spy);
    try {
      fireEvent.keyDown(card("a.pdf"), { key: "ArrowRight" });
      expect(within(card("a.pdf")).getByText("2 / 3")).toBeInTheDocument();
      fireEvent.keyDown(card("a.pdf"), { key: "ArrowLeft" });
      expect(within(card("a.pdf")).getByText("3 pages")).toBeInTheDocument();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", spy);
    }
  });

  it("a key flip without the pointer lets go of the file after the linger", async () => {
    covers({ 1: 3 });
    show(view([item(1, "a.pdf")]));
    await drawn("a.pdf");
    vi.useFakeTimers();
    fireEvent.keyDown(card("a.pdf"), { key: "ArrowRight" });
    act(() => vi.advanceTimersByTime(3000));
    expect(tauriMock.calls("release_cover_hold")).toHaveLength(1);
  });

  it("a one-page file has no arrows", async () => {
    covers({ 1: 1 });
    show(view([item(1, "a.pdf")]));
    await drawn("a.pdf");
    fireEvent.pointerEnter(cardItem("a.pdf"));
    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Previous page" })).toBeNull();
    fireEvent.keyDown(card("a.pdf"), { key: "ArrowRight" });
    expect(within(card("a.pdf")).getByText("1 page")).toBeInTheDocument();
    expect(coverCalls()).toHaveLength(1);
  });

  it("a protected file shows the lock card and still opens", async () => {
    covers({ 1: NEEDS_PASSWORD });
    const a = item(1, "a.pdf");
    const { onOpen } = show(view([a]));
    const lock = await within(card("a.pdf")).findByRole("img", { name: "Protected" });
    expect(lock).toHaveAttribute("data-tip", "Protected");
    expect(within(card("a.pdf")).queryByText(/page/)).toBeNull();
    fireEvent.pointerEnter(cardItem("a.pdf"));
    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
    fireEvent.click(card("a.pdf"));
    expect(onOpen).toHaveBeenCalledWith(a);
  });

  it("a Word file shows the Word icon and still opens", async () => {
    covers({ 1: WORD_COVER });
    const a = item(1, "plan.docx");
    const { onOpen } = show(view([a]));
    const icon = await within(card("plan.docx")).findByRole("img", { name: "Word file" });
    expect(icon).toHaveAttribute("data-tip", "Word file");
    expect(within(card("plan.docx")).queryByText(/page/)).toBeNull();
    fireEvent.click(card("plan.docx"));
    expect(onOpen).toHaveBeenCalledWith(a);
  });

  it("one broken file gets the failed card and the others still draw", async () => {
    covers({ 1: "Not a PDF", 2: 2 });
    show(view([item(1, "a.pdf"), item(2, "b.pdf")]));
    const failed = await within(card("a.pdf")).findByRole("img", { name: "Couldn't render" });
    expect(failed).toHaveAttribute("data-tip", "Couldn't render");
    await drawn("b.pdf");
    expect(within(card("b.pdf")).getByText("2 pages")).toBeInTheDocument();
  });

  it("a failed card is not asked for again when Home shows again", async () => {
    covers({ 1: "Timed out" });
    const first = show(view([item(1, "a.pdf")]));
    await within(card("a.pdf")).findByRole("img", { name: "Couldn't render" });
    first.unmount();
    show(view([item(1, "a.pdf")]));
    expect(within(card("a.pdf")).getByRole("img", { name: "Couldn't render" })).toBeInTheDocument();
    await act(async () => {});
    expect(coverCalls()).toHaveLength(1);
  });

  it("a failed file that changed is tried again", async () => {
    covers({ 1: "Timed out" });
    const first = show(view([item(1, "a.pdf")]));
    await within(card("a.pdf")).findByRole("img", { name: "Couldn't render" });
    first.unmount();
    covers({ 1: 2 });
    show(view([{ ...item(1, "a.pdf"), stamp: "changed" }]));
    await drawn("a.pdf");
    expect(coverCalls()).toHaveLength(2);
  });

  it("leaving the card lets go of the file after the linger", async () => {
    covers({ 1: 3 });
    show(view([item(1, "a.pdf")]));
    await drawn("a.pdf");
    vi.useFakeTimers();
    fireEvent.pointerEnter(cardItem("a.pdf"));
    fireEvent.pointerLeave(cardItem("a.pdf"));
    act(() => vi.advanceTimersByTime(2999));
    expect(tauriMock.calls("release_cover_hold")).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1));
    expect(tauriMock.calls("release_cover_hold")).toHaveLength(1);
  });

  it("leaving the card drops preloads that haven't started", async () => {
    // Two covers in flight fill the cover lane, so the hover preload waits in the queue.
    const pending: (() => void)[] = [];
    tauriMock.handle(
      "render_cover",
      (a) =>
        new Promise((resolve) => {
          const { id } = a.args as { id: number };
          pending.push(() => resolve(coverReply(3)));
          if (id === 1) pending.pop()!();
        }),
    );
    show(view([item(1, "a.pdf"), item(2, "b.pdf"), item(3, "c.pdf")]));
    await drawn("a.pdf");
    expect(coverCalls()).toHaveLength(3);
    fireEvent.pointerEnter(cardItem("a.pdf"));
    fireEvent.pointerLeave(cardItem("a.pdf"));
    await act(async () => pending.splice(0).forEach((f) => f()));
    await drawn("c.pdf");
    expect(coverCalls().filter((c) => c.id === 1)).toHaveLength(1);
  });

  it("unmounting releases the held file at once", async () => {
    covers({ 1: 3 });
    const { unmount } = show(view([item(1, "a.pdf")]));
    await drawn("a.pdf");
    fireEvent.pointerEnter(cardItem("a.pdf"));
    unmount();
    expect(tauriMock.calls("release_cover_hold")).toHaveLength(1);
  });

  it("renders nothing while the list loads", () => {
    const { container } = show(null);
    expect(container).toBeEmptyDOMElement();
  });

  it("empty states: no recent files, recent files off, empty folder", () => {
    const { rerender } = show(view([]));
    expect(screen.getByText("No recent files")).toBeInTheDocument();
    expect(screen.queryByText("Recent files are off in Settings")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();

    rerender(<Home view={view([], { state: "off" })} onOpen={vi.fn()} onChooseFolder={vi.fn()} />);
    expect(screen.getByText("No recent files")).toBeInTheDocument();
    expect(screen.getByText("Recent files are off in Settings")).toBeInTheDocument();

    rerender(
      <Home view={view([], { source: "folder", folderName: "Invoices" })} onOpen={vi.fn()} onChooseFolder={vi.fn()} />,
    );
    expect(screen.getByText("No PDFs in this folder")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a folder the browser must allow again offers Allow access (web version)", () => {
    const onAllow = vi.fn();
    render(<Home view={view([], { source: "folder", folderName: "Invoices", state: "ask" })} onOpen={vi.fn()} onChooseFolder={vi.fn()} onAllow={onAllow} />);
    expect(screen.getByText("Allow access to this folder")).toBeInTheDocument();
    expect(screen.getByText("Invoices")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Allow access" }));
    expect(onAllow).toHaveBeenCalledTimes(1);
  });

  describe("the web version's first visit", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("with no recent files Home is the welcome, whose Open PDF opens files", () => {
      vi.stubEnv("VITE_PLATFORM", "web");
      const onOpenFile = vi.fn();
      render(<Home view={view([])} onOpen={vi.fn()} onChooseFolder={vi.fn()} onOpenFile={onOpenFile} />);
      expect(screen.getByRole("heading", { name: "Edit PDFs in your browser" })).toBeInTheDocument();
      expect(screen.getByText(/never leave this device/)).toBeInTheDocument();
      expect(within(screen.getByRole("list", { name: "What you can do" })).getAllByRole("listitem")).toHaveLength(3);
      fireEvent.click(screen.getByRole("button", { name: "Open PDF" }));
      expect(onOpenFile).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("No recent files")).toBeNull();
    });

    it("recent files off shows the welcome too; an empty folder and a list with files don't", () => {
      vi.stubEnv("VITE_PLATFORM", "web");
      const { rerender } = render(<Home view={view([], { state: "off" })} onOpen={vi.fn()} onChooseFolder={vi.fn()} />);
      // Without onOpenFile the button does nothing rather than fail.
      fireEvent.click(screen.getByRole("button", { name: "Open PDF" }));
      rerender(<Home view={view([], { source: "folder", folderName: "Invoices" })} onOpen={vi.fn()} onChooseFolder={vi.fn()} />);
      expect(screen.getByText("No PDFs in this folder")).toBeInTheDocument();
      rerender(<Home view={view([item(1, "a.pdf")])} onOpen={vi.fn()} onChooseFolder={vi.fn()} />);
      expect(screen.queryByRole("heading", { name: "Edit PDFs in your browser" })).toBeNull();
    });

    it("the desktop app keeps its empty state", () => {
      render(<Home view={view([])} onOpen={vi.fn()} onChooseFolder={vi.fn()} />);
      expect(screen.getByText("No recent files")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Edit PDFs in your browser" })).toBeNull();
    });
  });

  it("a missing folder offers Choose folder…", () => {
    const { onChooseFolder } = show(view([], { source: "folder", folderName: "Invoices", state: "missing" }));
    expect(screen.getByText("Can't find this folder")).toBeInTheDocument();
    expect(screen.getByText("Invoices")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose folder…" }));
    expect(onChooseFolder).toHaveBeenCalledTimes(1);
  });
});
