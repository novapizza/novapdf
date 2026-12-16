import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PageGrid, thumbRequest, tipIfCut } from "./PageGrid";
import { EMPTY_EDITS } from "../lib/types";
import { tauriMock } from "../test/tauri";
import { JPEG_BYTES, block, doc, page } from "../test/fixtures";

const props = (extra: Partial<Omit<Parameters<typeof PageGrid>[0], "onSelect">> = {}) => ({
  pages: [page("a", 1, 0), page("b", 1, 1, { rotation: 90 as const }), page("c", 2, 0)],
  docs: new Map([
    [1, doc(1, 2, "one.pdf")],
    [2, doc(2, 1, "two.pdf")],
  ]),
  watermark: null,
  selection: new Set<string>(),
  thumbWidth: 170,
  onSelect: vi.fn(),
  onMove: vi.fn(),
  onOpenEditor: vi.fn(),
  onSetSelection: vi.fn(),
  ...extra,
});

describe("thumbRequest", () => {
  it("buckets the width for cache hits and drops empty edits", () => {
    const r = thumbRequest(page("a"), 170, null);
    expect(r).toMatchObject({ width: 180, format: "jpeg", priority: "thumb", edits: null });
    expect(thumbRequest(page("a"), 5000, null).width).toBe(1200);
    const edits = { ...EMPTY_EDITS, blocks: [block("x")] };
    expect(thumbRequest(page("a", 1, 0, { edits }), 170, null).edits).toBe(edits);
  });
});

describe("PageGrid", () => {
  it("renders numbered thumbnails with badges, sizes and file names", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const p = props({ pages: [page("a", 1, 0, { edits: { ...EMPTY_EDITS, removedObjects: [1] } }), ...props().pages.slice(1)] });
    const { container } = render(<PageGrid {...p} />);
    expect(screen.getByLabelText("Page 1")).toBeInTheDocument();
    expect(screen.getByText("Page 1")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Edited" })).toHaveAttribute("data-tip", "Edited");
    expect(screen.getByRole("img", { name: "Rotated 90°" })).toHaveAttribute("data-tip", "90°");
    expect(screen.getByText("Letter Landscape")).toBeInTheDocument();
    expect(screen.getAllByText("one.pdf")).toHaveLength(2); // several docs: file names shown
    await waitFor(() => expect(container.querySelectorAll("img")).toHaveLength(3));
    expect(tauriMock.calls("render_page")).toHaveLength(3);
  });

  it("tags only turns made in the app, not the turn a page opened with", () => {
    const one = doc(1, 2, "one.pdf");
    one.pages[1] = { ...one.pages[1], rotation: 90 };
    const docs = new Map([[1, one], [2, doc(2, 1, "two.pdf")]]);
    // Page b opened turned 90° by its file and is still at 90°: no tag.
    const { rerender } = render(<PageGrid {...props({ docs })} />);
    expect(screen.queryByRole("img", { name: /^Rotated/ })).toBeNull();
    // Turned once more in the app: the tag says by how much.
    rerender(<PageGrid {...props({ docs, pages: [page("a", 1, 0), page("b", 1, 1, { rotation: 180 }), page("c", 2, 0)] })} />);
    expect(screen.getByRole("img", { name: "Rotated 90°" })).toHaveAttribute("data-tip", "90°");
  });

  it("gives every card's well A4's portrait shape, landscape pages included", () => {
    const { container } = render(<PageGrid {...props()} />);
    const wells = [...container.querySelectorAll<HTMLElement>(".thumb-img")];
    expect(wells.length).toBeGreaterThan(1);
    const heights = new Set(wells.map((w) => w.style.height));
    // The page list holds a turned (landscape) page, yet every well is the same height.
    expect(heights.size).toBe(1);
    const width = parseFloat(wells[0].parentElement!.style.width || "0");
    if (width) expect(parseFloat(wells[0].style.height)).toBe(Math.round(width * (297 / 210)));
  });

  it("hides file names for a single document and shows render failures", async () => {
    tauriMock.handle("render_page", () => {
      throw "boom";
    });
    render(<PageGrid {...props({ pages: [page("a")], docs: new Map([[1, doc(1, 1, "solo.pdf")]]) })} />);
    expect(screen.queryByText("solo.pdf")).not.toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "Couldn't render" })).toHaveAttribute("data-tip", "Couldn't render");
  });

  it("click selects; ctrl toggles; shift ranges; checkbox toggles; double-click opens", () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const p = props({ selection: new Set(["b"]) });
    render(<PageGrid {...p} />);
    fireEvent.click(screen.getByLabelText("Page 1"));
    fireEvent.click(screen.getByLabelText("Page 2"), { ctrlKey: true });
    fireEvent.click(screen.getByLabelText("Page 3"), { shiftKey: true });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select page 1" }));
    fireEvent.doubleClick(screen.getByLabelText("Page 3"));
    expect(p.onSelect.mock.calls).toEqual([
      ["a", "single"],
      ["b", "toggle"],
      ["c", "range"],
      ["a", "toggle"],
    ]);
    expect(p.onOpenEditor).toHaveBeenCalledWith("c");
    expect(screen.getByRole("checkbox", { name: "Select page 2" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByLabelText("Page 2")).toHaveClass("selected");
    expect(screen.getByLabelText("Page 1")).not.toHaveClass("selected");
  });

  it("falls back to Letter size for pages of unknown documents", () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    render(<PageGrid {...props({ pages: [page("z", 99, 0)], docs: new Map() })} />);
    expect(screen.getByText("Letter Portrait")).toBeInTheDocument();
  });
});

describe("PageGrid dragging", () => {
  it("draws the dragged cards in place and a copy with the count under the pointer", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const p = props({ selection: new Set(["a", "b"]) });
    render(<PageGrid {...p} />);
    const card = screen.getByLabelText("Page 1");
    card.focus();
    fireEvent.keyDown(card, { key: " ", code: "Space" });
    await waitFor(() => expect(document.querySelector(".count")).toHaveTextContent("2"));
    // Both selected cards keep their place with a line-strong edge.
    expect(screen.getByLabelText("Page 2").querySelector(".ring-line-strong")).not.toBeNull();
    expect(screen.getByLabelText("Page 3").querySelector(".ring-line-strong")).toBeNull();
    fireEvent.keyDown(document.activeElement ?? card, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(document.querySelector(".count")).toBeNull());
    expect(p.onMove).not.toHaveBeenCalled();
  });

  it("a single page drags without a count", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const p = props();
    render(<PageGrid {...p} />);
    const card = screen.getByLabelText("Page 3");
    card.focus();
    fireEvent.keyDown(card, { key: " ", code: "Space" });
    await waitFor(() => expect(screen.getAllByText("Page 3")).toHaveLength(2));
    expect(document.querySelector(".count")).toBeNull();
    fireEvent.keyDown(document.activeElement ?? card, { key: " ", code: "Space" });
    await waitFor(() => expect(screen.getAllByText("Page 3")).toHaveLength(1));
  });
});

describe("PageGrid: selection rectangle", () => {
  afterEach(() => vi.restoreAllMocks());

  /** Cards a, b, c in a row, 100 px wide with 20 px between; the grid at (0, 0). */
  const layout = () => {
    // The grid: 800 × 600 with a 20px scrollbar at the right and bottom.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "listbox" ? 780 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "listbox" ? 580 : 0;
    });
    return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const i = ["Page 1", "Page 2", "Page 3"].indexOf(this.getAttribute("aria-label") ?? "");
      const r = i < 0 ? { x: 0, y: 0, width: 800, height: 600 } : { x: 20 + i * 120, y: 20, width: 100, height: 140 };
      return { ...r, left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height, toJSON: () => r } as DOMRect;
    });
  };
  const grid = () => screen.getByRole("listbox");
  const drag = (from: [number, number], to: [number, number], init: PointerEventInit = {}) => {
    fireEvent.pointerDown(grid(), { button: 0, clientX: from[0], clientY: from[1], pointerId: 1, ...init });
    fireEvent.pointerMove(grid(), { clientX: to[0], clientY: to[1], pointerId: 1, buttons: 1, ...init });
  };

  it("a drag on empty space selects the cards it touches, with the rectangle drawn while dragging", () => {
    layout();
    const p = props();
    render(<PageGrid {...p} />);
    drag([10, 300], [150, 100]);
    expect(p.onSetSelection).toHaveBeenLastCalledWith(new Set(["a", "b"]));
    const box = document.querySelector<HTMLElement>(".marquee")!;
    expect(box).toHaveClass("border-accent", "bg-accent/15");
    fireEvent.pointerUp(grid(), { pointerId: 1 });
    expect(document.querySelector(".marquee")).toBeNull();
  });

  it("Shift adds to the selection; Cmd or Ctrl flips it", () => {
    layout();
    const p = props({ selection: new Set(["a", "c"]) });
    render(<PageGrid {...p} />);
    drag([10, 300], [150, 100], { shiftKey: true });
    expect(p.onSetSelection).toHaveBeenLastCalledWith(new Set(["a", "b", "c"]));
    fireEvent.pointerUp(grid(), { pointerId: 1 });
    drag([10, 300], [150, 100], { metaKey: true });
    expect(p.onSetSelection).toHaveBeenLastCalledWith(new Set(["b", "c"]));
  });

  it("a press on empty space starts no text selection", () => {
    layout();
    render(<PageGrid {...props()} />);
    // fireEvent returns false when the handler called preventDefault.
    expect(fireEvent.pointerDown(grid(), { button: 0, clientX: 10, clientY: 300, pointerId: 1 })).toBe(false);
  });

  it("a click on empty space clears the selection", () => {
    layout();
    const p = props({ selection: new Set(["a"]) });
    render(<PageGrid {...p} />);
    fireEvent.pointerDown(grid(), { button: 0, clientX: 600, clientY: 400, pointerId: 1 });
    fireEvent.pointerUp(grid(), { clientX: 601, clientY: 400, pointerId: 1 });
    expect(p.onSetSelection).toHaveBeenCalledWith(new Set());
  });

  it("a press on the grid's scrollbar neither clears nor draws", () => {
    layout();
    const p = props({ selection: new Set(["a"]) });
    render(<PageGrid {...p} />);
    fireEvent.pointerDown(grid(), { button: 0, clientX: 790, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(grid(), { clientX: 100, clientY: 100, pointerId: 1, buttons: 1 });
    fireEvent.pointerUp(grid(), { pointerId: 1 });
    expect(p.onSetSelection).not.toHaveBeenCalled();
  });

  it("a lost button-up ends the rectangle: hovering afterwards selects nothing", () => {
    layout();
    const p = props();
    render(<PageGrid {...p} />);
    drag([10, 300], [150, 100], { buttons: 1 });
    expect(p.onSetSelection).toHaveBeenCalledTimes(1);
    // The button is no longer held (the up went elsewhere).
    fireEvent.pointerMove(grid(), { clientX: 400, clientY: 100, pointerId: 1, buttons: 0 });
    fireEvent.pointerMove(grid(), { clientX: 500, clientY: 100, pointerId: 1, buttons: 0 });
    expect(p.onSetSelection).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".marquee")).toBeNull();
    // Losing pointer capture ends it too.
    drag([10, 300], [150, 100], { buttons: 1 });
    fireEvent(grid(), new Event("lostpointercapture", { bubbles: true }));
    fireEvent.pointerMove(grid(), { clientX: 500, clientY: 100, pointerId: 1, buttons: 1 });
    expect(p.onSetSelection).toHaveBeenCalledTimes(2);
  });

  it("a press on a card never starts the rectangle", () => {
    layout();
    const p = props();
    render(<PageGrid {...p} />);
    fireEvent.pointerDown(screen.getByLabelText("Page 1"), { button: 0, clientX: 30, clientY: 30, pointerId: 1 });
    fireEvent.pointerMove(grid(), { clientX: 300, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(grid(), { pointerId: 1 });
    expect(p.onSetSelection).not.toHaveBeenCalled();
    expect(document.querySelector(".marquee")).toBeNull();
  });
});

describe("tipIfCut", () => {
  it("gives a file name its tooltip only while it is cut short", () => {
    const el = document.createElement("span");
    el.textContent = "a-long-file-name.pdf";
    const widths = (scroll: number, client: number) => {
      Object.defineProperty(el, "scrollWidth", { value: scroll, configurable: true });
      Object.defineProperty(el, "clientWidth", { value: client, configurable: true });
    };
    const over = () => tipIfCut({ currentTarget: el } as unknown as React.PointerEvent<HTMLElement>);
    widths(80, 80);
    over();
    expect(el).not.toHaveAttribute("data-tip");
    widths(120, 80);
    over();
    expect(el).toHaveAttribute("data-tip", "a-long-file-name.pdf");
    widths(80, 80);
    over();
    expect(el).not.toHaveAttribute("data-tip");
  });
});
