import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useMemo, useReducer, useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FIND_DELAY_MS, DocumentView } from "./DocumentView";
import { renderRatio } from "./PageSurface";
import { CALLOUT_W } from "./Inspector";
import { type Workspace, initialHistory, reducer } from "../state/workspace";
import type { AnnotInfo, FieldInfo, LayoutResult, LooseText, NewAnnot, Outline, PageEdits, PageText, TextChars } from "../lib/types";
import { EMPTY_EDITS } from "../lib/types";
import { DEFAULT_ANNOT_STYLE } from "./AnnotationLayer";
import { estimateBlockBox } from "../lib/fontCss";
import { type DocMode, type DocTool, MODE_TOOLS, modeFor } from "../lib/tools";
import { clearAnnotCache, saveAuthor } from "../lib/annotations";
import { clearFieldCache } from "../lib/forms";
import { setInterfaceSize } from "../lib/interfaceSize";
import { dismissToast } from "../lib/nova/toast";
import { ToastHost } from "./nova/Toast";
import { boxToRotated, clearCharCache } from "../lib/textSelect";
import { tauriMock } from "../test/tauri";
import { JPEG_BYTES, annotInfo, block, doc, fieldInfo, newHighlight, newInk, newNote, outlineItem, page, pageText, paragraph } from "../test/fixtures";

// jsdom has no layout: give the scroll area a real size so pages get a sensible scale.
const sizeProps = ["clientWidth", "clientHeight"] as const;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 2000 });
});
afterAll(() => {
  for (const p of sizeProps) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[p];
});
afterEach(() => act(() => dismissToast()));

/** The toast showing, as its text. */
const toastText = () => document.querySelector("[role=status], [role=alert]")?.textContent ?? "";

const WM_LOOSE: LooseText = {
  objectIndex: 5,
  bounds: { x: 100, y: 300, width: 300, height: 60 },
  text: "DRAFT",
  rotated: true,
  transparent: true,
  watermarkMark: true,
};
/** Page 1 ends with a two-line paragraph; page 2 starts with one. */
const TEXT: PageText[] = [
  pageText({
    paragraphs: [
      paragraph(1, {
        objectIndices: [10, 11],
        text: "Bottom of page one",
        firstBaseline: 700,
        lineCount: 2,
        lineHeight: 1.25,
        bounds: { x: 72, y: 690, width: 300, height: 30 },
      }),
    ],
    loose: [WM_LOOSE],
  }),
  pageText({
    paragraphs: [
      paragraph(2, {
        objectIndices: [20],
        text: "top of page two",
        firstBaseline: 80,
        lineCount: 1,
        bounds: { x: 72, y: 70, width: 300, height: 14 },
      }),
    ],
  }),
];

let docCounter = 1000; // page text is cached per doc id: a fresh id per test
interface Opts {
  /** Read or Edit; without it, the tool's own mode, and Edit for the Pointer. */
  mode?: DocMode;
  text?: PageText[];
  layoutLines?: (args: { text: string; hScale?: number }) => number;
  /** More of the layout reply: line widths, whether the file's font was kept. */
  layout?: (args: { text: string; size: number; hScale?: number }) => Partial<LayoutResult>;
  extract?: (args: Record<string, unknown>) => unknown;
  /** A plain document of this many pages instead of the two-page default. */
  pages?: number;
  /** Comments in the file, per page index. */
  annots?: Record<number, AnnotInfo[]>;
  /** Form fields in the file, per page index. */
  fields?: Record<number, FieldInfo[]>;
  chars?: Record<number, TextChars>;
  tool?: DocTool;
  /** Edits the pages start with, per page index. */
  edits?: Record<number, PageEdits>;
  /** The document's bookmarks. */
  outline?: Outline;
  /** Find in document is open. */
  find?: boolean;
}

function setup(opts: Opts = {}) {
  const docId = docCounter++;
  const onFind = vi.fn();
  const onRemoveEverywhere = vi.fn();
  const onWatermark = vi.fn();
  const onFindClose = vi.fn();
  const findRequest = 1;
  const state: { ws: Workspace } = { ws: initialHistory.present };
  tauriMock.handle("render_page", () => JPEG_BYTES);
  tauriMock.handle("list_annotations", (a) =>
    Array.from({ length: a.count as number }, (_, i) => {
      const pageIndex = (a.first as number) + i;
      return { pageIndex, annots: opts.annots?.[pageIndex] ?? [], more: 0 };
    }),
  );
  // Without `fields` the document has no form: the worker lists no pages at all.
  tauriMock.handle("list_fields", (a) =>
    opts.fields ? [{ pageIndex: a.first, fields: opts.fields[a.first as number] ?? [], more: 0 }] : [],
  );
  tauriMock.handle("text_chars", (a) => opts.chars?.[a.pageIndex as number] ?? { codes: [], boxes: [] });
  tauriMock.handle("get_outline", () => opts.outline ?? { items: [], truncated: false });
  const startTool: DocTool = opts.tool ?? "pointer";
  const tool: { current: DocTool } = { current: startTool };
  const startMode: DocMode = opts.mode ?? modeFor(startTool, "edit");
  const mode: { current: DocMode } = { current: startMode };
  tauriMock.handle("extract_page", opts.extract ?? ((a) => (opts.text ?? TEXT)[a.pageIndex as number]));
  tauriMock.handle("layout_text", (a) => {
    const args = a.args as { text: string; size: number; hScale?: number };
    const n = opts.layoutLines?.(args) ?? 1;
    return {
      lineStarts: Array.from({ length: n }, (_, i) => Math.min(i * 5, Math.max(0, args.text.length - 1))),
      ...opts.layout?.(args),
    };
  });

  function Harness() {
    const [h, dispatch] = useReducer(reducer, undefined, () =>
      reducer(initialHistory, {
        type: "reset",
        pages: (opts.pages
          ? Array.from({ length: opts.pages }, (_, i) => page(i ? `P${i}` : "A", docId, i))
          : [page("A", docId, 0), page("B", docId, 1, { rotation: 90 })]
        ).map((p, i) => (opts.edits?.[i] ? { ...p, edits: opts.edits[i] } : p)),
      }),
    );
    state.ws = h.present;
    const [current, setCurrent] = useState<DocTool>(startTool);
    const [docMode, setDocMode] = useState<DocMode>(startMode);
    tool.current = current;
    mode.current = docMode;
    // As App: a tool picks its mode; the Pointer keeps the mode it is in.
    setTool = (t) => {
      setDocMode((m) => modeFor(t, m));
      setCurrent(t);
    };
    setMode = (m) => {
      setDocMode(m);
      setCurrent((t) => (MODE_TOOLS[m].some((x) => x.key === t) ? t : "pointer"));
    };
    const docs = useMemo(() => new Map([[docId, doc(docId, opts.pages ?? 2)]]), []);
    return (
      <>
      <ToastHost />
      <DocumentView
        pages={h.present.pages}
        docs={docs}
        links={h.present.links}
        watermark={null}
        fonts={["Helvetica", "Times"]}
        initialPageId="A"
        onCurrentPage={() => {}}
        onChangeEdits={(updates, links, merge) => dispatch({ type: "setEdits", updates, links, merge })}
        onRemoveEverywhere={onRemoveEverywhere}
        onWatermark={onWatermark}
        findRequest={opts.find ? findRequest : 0}
        onFindClose={onFindClose}
        mode={docMode}
        tool={current}
        onTool={setTool}
        annotStyle={DEFAULT_ANNOT_STYLE}
        onAnnotStyle={() => {}}
        watermarksFound={0}
        onFind={onFind}
        canUndo={h.past.length > 0}
        canRedo={h.future.length > 0}
        onUndo={() => dispatch({ type: "undo" })}
        onRedo={() => dispatch({ type: "redo" })}
      />
      </>
    );
  }
  let setTool: (t: DocTool) => void = () => {};
  let setMode: (m: DocMode) => void = () => {};
  const utils = render(<Harness />);
  const edits = (i: number) => state.ws.pages[i].edits;
  const useTool = (t: DocTool) => act(() => setTool(t));
  const switchMode = (m: DocMode) => act(async () => setMode(m));
  return { ...utils, docId, onFind, onRemoveEverywhere, onWatermark, onFindClose, state, edits, tool, mode, useTool, switchMode };
}

const surface = (n: number) => document.querySelector<HTMLElement>(`.page-surface[data-page="${n}"]`)!;
/** The zoom field's value in the document bar ("81" for 81%). */
const zoomValue = () => (screen.getByRole("textbox", { name: "Zoom" }) as HTMLInputElement).value;
const paraOverlay = async (n: number) => {
  await waitFor(() => expect(surface(n).querySelector(".ov-para")).not.toBeNull());
  return surface(n).querySelector<HTMLElement>(".ov-para")!;
};
const editor = () => screen.getByRole("textbox", { name: "" }) as HTMLTextAreaElement;
const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init);

describe("DocumentView: reading", () => {
  it("renders pages with the real page image; a drawing tool loads no page text", async () => {
    setup({ tool: "ink" });
    expect(await screen.findByAltText("Page 1")).toHaveAttribute("src", expect.stringMatching(/^blob:/));
    expect(document.querySelector(".ov-para")).toBeNull();
    expect(tauriMock.calls("extract_page")).toHaveLength(0);
    // Read mode applies the app-level rotation.
    await waitFor(() =>
      expect(tauriMock.calls("render_page").some((c) => (c.args as { rotation: number }).rotation === 90)).toBe(true),
    );
  });

  it("fit-width stops at 150% in a wide window, so pages stay light to render", async () => {
    // A 3000 px wide view would put a 792 pt page at 373% of its real size.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 3000 });
    try {
      setup({ mode: "read" });
      const pill = screen.getByRole("toolbar", { name: "Document tools" });
      expect(zoomValue()).toBe("150");
      // 792 pt at 150% is 1584 px: the render asked for is that wide, not 3000.
      const widest = () =>
        Math.max(
          0,
          ...tauriMock
            .calls("render_page")
            .map((c) => c.args as { width: number; priority: string })
            .filter((a) => a.priority === "view")
            .map((a) => a.width),
        );
      await waitFor(() => expect(widest()).toBe(1600));
      // Zooming in past it is still allowed.
      await userEvent.click(within(pill).getByRole("button", { name: "Zoom in" }));
      expect(zoomValue()).toBe("180");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
    }
  });

  it("never requests a render before the view width is measured", async () => {
    // At the old 900 px default the first page would be asked for at about 1700 px.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 3000 });
    try {
      setup({ mode: "read" });
      await waitFor(() => expect(tauriMock.calls("render_page").length).toBeGreaterThan(0));
      const views = tauriMock
        .calls("render_page")
        .map((c) => c.args as { pageIndex: number; width: number; priority: string })
        .filter((a) => a.priority === "view");
      expect(views.length).toBeGreaterThan(0);
      expect(views.map((a) => a.width)).toEqual(views.map(() => 1400));
      const idx = views.map((a) => a.pageIndex);
      expect(new Set(idx).size).toBe(idx.length);
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
    }
  });

  it("zoom buttons and keyboard shortcuts", async () => {
    setup({ mode: "read" });
    const pill = screen.getByRole("toolbar", { name: "Document tools" });
    // The readout is the size against the printed page, not against fit-width: a 792 pt
    // wide page fitted to 852 px is 81% of its real size.
    expect(zoomValue()).toBe("81");
    // At fit width there is nothing to do: Fit width is off.
    expect(within(pill).getByRole("button", { name: "Fit width" })).toBeDisabled();
    await userEvent.click(within(pill).getByRole("button", { name: "Zoom in" }));
    expect(zoomValue()).toBe("97");
    await userEvent.click(within(pill).getByRole("button", { name: "Zoom out" }));
    expect(zoomValue()).toBe("81");
    press({ key: "=", ctrlKey: true });
    expect(zoomValue()).toBe("97");
    press({ key: "0", ctrlKey: true });
    expect(zoomValue()).toBe("81");
    press({ key: "-", ctrlKey: true });
    expect(zoomValue()).toBe("67");
    await userEvent.click(within(pill).getByRole("button", { name: "Fit width" }));
    expect(zoomValue()).toBe("81");
    expect(within(pill).getByRole("button", { name: "Fit width" })).toBeDisabled();
    // Typing a zoom: Enter applies it, measured against the printed page.
    const field = screen.getByRole("textbox", { name: "Zoom" });
    await userEvent.clear(field);
    await userEvent.type(field, "200{Enter}");
    expect(zoomValue()).toBe("200");
    await userEvent.click(within(pill).getByRole("button", { name: "Fit width" }));
    expect(zoomValue()).toBe("81");
    const scroll = document.querySelector(".doc-scroll")!;
    fireEvent.wheel(scroll, { deltaY: -100, ctrlKey: true });
    expect(zoomValue()).toBe("89");
    fireEvent.wheel(scroll, { deltaY: -100 }); // plain wheel scrolls, does not zoom
    expect(zoomValue()).toBe("89");
  });

  it("100% stays the printed size at a larger interface size, and renders stay sharp", async () => {
    tauriMock.handle("interface_size_set", (a) => a.factor);
    const widest = () =>
      Math.max(
        0,
        ...tauriMock
          .calls("render_page")
          .map((c) => c.args as { width: number; priority: string })
          .filter((a) => a.priority === "view")
          .map((a) => a.width),
      );
    try {
      const { unmount } = setup({ mode: "read" });
      expect(zoomValue()).toBe("81");
      await waitFor(() => expect(widest()).toBe(1000));
      // The window zoomed to 125%: the page keeps its size on screen, so the readout
      // goes up, and WebKit (no zoom in devicePixelRatio) asks for 1.25× the pixels.
      await act(async () => setInterfaceSize(1.25));
      expect(zoomValue()).toBe("101");
      await waitFor(() => expect(widest()).toBe(1200));
      // Fit-width's cap is 150% of the printed size at every interface size.
      unmount();
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 3000 });
      await act(async () => setInterfaceSize(1.5));
      setup({ mode: "read" });
      expect(zoomValue()).toBe("150");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
      await act(async () => setInterfaceSize(1));
    }
  });

  it("render pixels: Chromium counts the window's zoom in devicePixelRatio, WebKit does not", () => {
    const chrome = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0";
    const webkit = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    expect(renderRatio(1.25, 2.5, chrome)).toBe(2.5);
    expect(renderRatio(1.25, 2, webkit)).toBe(2.5);
    expect(renderRatio(1)).toBe(window.devicePixelRatio || 1);
  });

  it("page number box: valid numbers jump, others reset", async () => {
    setup({ mode: "read" });
    const input = screen.getByRole("textbox", { name: "Page number" });
    const scroll = document.querySelector<HTMLElement>(".doc-scroll")!;
    await userEvent.click(input);
    await userEvent.keyboard("{Control>}a{/Control}2{Enter}");
    expect(scroll.scrollTop).toBeGreaterThan(500);
    await userEvent.click(input);
    await userEvent.keyboard("{Control>}a{/Control}99{Enter}");
    expect(input).toHaveValue("1");
    await userEvent.click(input);
    await userEvent.keyboard("{Control>}a{/Control}7{Escape}");
    expect(input).toHaveValue("1");
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(scroll.scrollTop).toBeGreaterThan(500);
  });

  it("filmstrip: tabs, thumbnails, and hiding it", async () => {
    setup({ mode: "read" });
    const strip = screen.getByRole("complementary", { name: "Pages" });
    expect(within(strip).getByRole("button", { name: "Go to page 1" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(within(strip).getByRole("button", { name: "Go to page 2" }));
    expect(document.querySelector<HTMLElement>(".doc-scroll")!.scrollTop).toBeGreaterThan(500);
    // Icon tabs; counts in their tooltips: pages always, bookmarks and comments once read.
    expect(within(strip).getByRole("button", { name: "Pages" })).toHaveAttribute("data-tip", "Pages: 2");
    await userEvent.click(within(strip).getByRole("button", { name: "Outline" }));
    expect(await screen.findByText("No outline")).toBeInTheDocument();
    await userEvent.click(within(strip).getByRole("button", { name: "Comments" }));
    expect(await screen.findByText("No comments yet")).toBeInTheDocument();
    expect(within(strip).getByRole("button", { name: "Outline" })).toHaveAttribute("data-tip", "Outline: 0");
    expect(within(strip).getByRole("button", { name: "Comments" })).toHaveAttribute("data-tip", "Comments: 0");
  });

  it("sidebar: Lumia's floating panel, always pinned: no pin, never fades, the document makes room", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      setup({ mode: "read" });
      const strip = screen.getByRole("complementary", { name: "Pages" });
      expect(strip).toHaveClass("absolute", "rounded-lg", "bg-toolbar", "ring-1", "ring-inset", "ring-line");
      expect(within(strip).queryByRole("button", { name: /pin/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Toggle page thumbnails" })).not.toBeInTheDocument();
      expect(document.querySelector<HTMLElement>(".doc-area")!.style.marginLeft).toBe("246px");
      act(() => vi.advanceTimersByTime(10_000));
      expect(strip).not.toHaveClass("opacity-0");
      expect(strip.style.bottom).toBe("20px");
    } finally {
      vi.useRealTimers();
    }
  });

  it("outline: a bookmark scrolls its spot on the page to the top", async () => {
    const outline: Outline = {
      items: [outlineItem("Second page", 0, 1), outlineItem("Halfway down", 0, 1, { y: 300 })],
      truncated: false,
    };
    // Page 1 is upright: the bookmark's y is used.
    setup({ mode: "edit", outline: { items: [outlineItem("First page", 0, 0), outlineItem("Lower on one", 0, 0, { y: 300 }), ...outline.items], truncated: false } });
    const scroll = document.querySelector<HTMLElement>(".doc-scroll")!;
    const strip = screen.getByRole("complementary", { name: "Pages" });
    await userEvent.click(within(strip).getByRole("button", { name: "Outline" }));
    await userEvent.click(await screen.findByRole("button", { name: /^First page/ }));
    const first = scroll.scrollTop;
    await userEvent.click(screen.getByRole("button", { name: /^Lower on one/ }));
    expect(scroll.scrollTop - first).toBeGreaterThan(200);
    // Page 2 is turned a quarter, with every tool: the bookmark goes to the top of the page.
    await userEvent.click(screen.getByRole("button", { name: /^Second page/ }));
    const top = scroll.scrollTop;
    expect(top).toBeGreaterThan(500);
    await userEvent.click(screen.getByRole("button", { name: /^Halfway down/ }));
    expect(scroll.scrollTop).toBe(top);
  });

  it("jumping far renders the landing page first; pages seen before show at once", async () => {
    setup({ mode: "read", pages: 30 });
    const views = () =>
      tauriMock
        .calls("render_page")
        .map((c) => c.args as { pageIndex: number; format: string })
        .filter((a) => a.format === "png")
        .map((a) => a.pageIndex);
    expect(await screen.findByAltText("Page 1")).toBeInTheDocument();
    // Page 1 went first, at once; the pages below it follow after a short delay.
    expect(views()[0]).toBe(0);
    await waitFor(() => expect(views()).toEqual([0, 1, 2, 3]));
    const before = views().length;
    const scroll = document.querySelector<HTMLElement>(".doc-scroll")!;
    const strip = screen.getByRole("complementary", { name: "Pages" });
    // Its thumbnail is in (thumbnails render in the background lane).
    await waitFor(() => expect(within(strip).getByRole("button", { name: "Go to page 20" }).querySelector("img")).not.toBeNull());
    // Page 20's own render waits until the placeholder was seen.
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    tauriMock.handle("render_page", async (a) => {
      const r = a.args as { pageIndex: number; format: string };
      if (r.pageIndex === 19 && r.format === "png") await gate;
      return JPEG_BYTES;
    });
    await userEvent.click(within(strip).getByRole("button", { name: "Go to page 20" }));
    fireEvent.scroll(scroll);
    await waitFor(() => expect(surface(20)).not.toBeNull());
    // The landing page goes to the worker right away, ahead of its neighbours.
    expect(views().slice(before)).toEqual([19]);
    // Until its image arrives, the filmstrip thumbnail stands in.
    expect(surface(20).querySelector("img.placeholder")).not.toBeNull();
    release();
    expect(await screen.findByAltText("Page 20")).toBeInTheDocument();
    await waitFor(() => expect(views().length).toBeGreaterThan(before + 1));

    // Back to page 1: its image is cached, so it shows with no spinner and no render.
    await userEvent.click(within(strip).getByRole("button", { name: "Go to page 1" }));
    fireEvent.scroll(scroll);
    await waitFor(() => expect(surface(1)).not.toBeNull());
    expect(within(surface(1)).getByAltText("Page 1")).toBeInTheDocument();
    expect(surface(1).querySelector(".page-spinner")).toBeNull();
    expect(views().filter((i) => i === 0)).toHaveLength(1);
  });

  it("reports render failures", async () => {
    setup({ mode: "read" });
    tauriMock.handle("render_page", () => {
      throw "engine restarted";
    });
    // A zoom change triggers a new render at a new width.
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(toastText()).toMatch(/^Couldn't render page \dengine restarted$/));
  });
});

describe("DocumentView: Read and Edit", () => {
  it("switching from the Pointer to a drawing tool commits the open typing box", async () => {
    const { edits, useTool } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), " (kept)");
    await useTool("ink");
    expect(edits(0).blocks).toEqual([expect.objectContaining({ text: "Bottom of page one (kept)" })]);
    expect(document.querySelector(".ov-para")).toBeNull();
  });

  it("T goes to Edit with Add text, from a Read tool too; V picks the Pointer and keeps the mode", () => {
    const { tool, mode } = setup({ tool: "ink" });
    expect(mode.current).toBe("read");
    press({ key: "v" });
    expect([mode.current, tool.current]).toEqual(["read", "pointer"]);
    press({ key: "T" });
    expect([mode.current, tool.current]).toEqual(["edit", "text"]);
    press({ key: "v" });
    expect([mode.current, tool.current]).toEqual(["edit", "pointer"]);
  });

  it("switching from Edit to Read saves the text being typed and closes the typing box", async () => {
    const s = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), " (kept)");
    await s.switchMode("read");
    expect(s.edits(0).blocks).toEqual([expect.objectContaining({ text: "Bottom of page one (kept)" })]);
    expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
    expect(document.querySelector(".ov-para")).toBeNull();
    expect([s.mode.current, s.tool.current]).toEqual(["read", "pointer"]);
  });

  it("Pointer: one click on a paragraph opens it for typing; a click on no text does nothing", async () => {
    setup();
    await paraOverlay(1); // page text loaded
    await waitFor(() => expect(tauriMock.calls("text_chars").length).toBeGreaterThan(0));
    const capture = () => surface(1).querySelector<HTMLElement>('[data-testid="annot-capture"]')!;
    const scale = parseFloat(surface(1).style.width) / 612;
    // Off the text: nothing opens.
    fireEvent.pointerDown(capture(), { button: 0, clientX: 10 * scale, clientY: 10 * scale, pointerId: 1 });
    fireEvent.pointerUp(capture(), { pointerId: 1 });
    expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
    // On the paragraph (x 72–372, y 690–720 on page 1): one click and it opens.
    fireEvent.pointerDown(capture(), { button: 0, clientX: 200 * scale, clientY: 705 * scale, pointerId: 1 });
    fireEvent.pointerUp(capture(), { pointerId: 1 });
    expect(editor()).toHaveValue("Bottom of page one");
  });

  describe("pictures", () => {
    // Page 1: a picture alone at (300, 100), and one under the paragraph (x 72–372,
    // y 690–720).
    const PICS = [
      { objectIndex: 7, bounds: { x: 50, y: 650, width: 400, height: 120 }, rotated: false },
      { objectIndex: 8, bounds: { x: 300, y: 100, width: 200, height: 100 }, rotated: false },
    ];
    const text = () => [{ ...TEXT[0], images: PICS }, TEXT[1]];
    const callout = () => document.querySelector<HTMLElement>(".text-callout");
    const capture = () => surface(1).querySelector<HTMLElement>('[data-testid="annot-capture"]')!;
    const clickAt = (x: number, y: number) => {
      const scale = parseFloat(surface(1).style.width) / 612;
      fireEvent.pointerDown(capture(), { button: 0, clientX: x * scale, clientY: y * scale, pointerId: 1 });
      fireEvent.pointerUp(capture(), { pointerId: 1 });
    };
    const ready = async () => {
      await paraOverlay(1);
      await waitFor(() => expect(tauriMock.calls("text_chars").length).toBeGreaterThan(0));
    };

    it("a click on a picture picks it; text over a picture still opens", async () => {
      setup({ text: text() });
      await ready();
      expect(surface(1).querySelector(".ov-image")).toBeNull();
      clickAt(400, 150);
      expect(surface(1).querySelectorAll(".ov-image")).toHaveLength(1);
      expect(within(callout()!).getByRole("heading", { name: "Picture" })).toBeInTheDocument();
      // On the paragraph drawn over picture 7: the paragraph opens, not the picture.
      clickAt(200, 705);
      expect(editor()).toHaveValue("Bottom of page one");
    });

    it("Replace swaps it for a picked picture, once per picture; cancelling changes nothing", async () => {
      const { edits } = setup({ text: text() });
      await ready();
      clickAt(400, 150);
      let next: number | null = 41;
      tauriMock.handle("pick_image", () => next);
      await userEvent.click(within(callout()!).getByRole("button", { name: "Replace picture…" }));
      await waitFor(() => expect(edits(0).replacedImages).toEqual([{ index: 8, image: 41 }]));
      expect(within(callout()!).getByText("Picture (replaced)")).toBeInTheDocument();
      next = 42;
      await userEvent.click(within(callout()!).getByRole("button", { name: "Replace picture…" }));
      await waitFor(() => expect(edits(0).replacedImages).toEqual([{ index: 8, image: 42 }]));
      next = null;
      await userEvent.click(within(callout()!).getByRole("button", { name: "Replace picture…" }));
      expect(edits(0).replacedImages).toEqual([{ index: 8, image: 42 }]);
      // Deleting it drops the replacement too.
      press({ key: "Delete" });
      expect(edits(0).removedObjects).toContain(8);
      expect(edits(0).replacedImages).toBeUndefined();
      expect(surface(1).querySelector(".ov-image")).toBeNull();
    });

    it("a picture that can't be used says so", async () => {
      const { edits } = setup({ text: text() });
      await ready();
      clickAt(400, 150);
      tauriMock.handle("pick_image", () => {
        throw new Error("This file isn't a PNG or JPEG picture.");
      });
      await userEvent.click(within(callout()!).getByRole("button", { name: "Replace picture…" }));
      await waitFor(() => expect(toastText()).toContain("Couldn't use that picture"));
      expect(edits(0).replacedImages).toBeUndefined();
    });
  });

  it("Pointer: text boxes stay above the text layer, so they can be picked and dragged", async () => {
    setup({ edits: { 0: { ...EMPTY_EDITS, blocks: [block("b1", { x: 100, baseline: 200 })] } } });
    await waitFor(() => expect(surface(1).querySelector(".ov-block")).not.toBeNull());
    const layer = surface(1).querySelector<HTMLElement>(".edit-layer")!;
    expect(layer).toHaveClass("z-[4]", "pointer-events-none");
    expect(surface(1).querySelector<HTMLElement>(".ov-block")!.style.pointerEvents).toBe("auto");
  });

  it("V typed into the typing box types, it doesn't switch tools", async () => {
    const { tool } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), "vt");
    expect(editor().value).toMatch(/vt$/);
    expect(tool.current).toBe("pointer");
  });

  it("Esc with nothing open leaves the tool alone (only the user picks a tool)", () => {
    const { tool } = setup({ tool: "text" });
    press({ key: "Escape" });
    expect(tool.current).toBe("text");
  });
});

describe("DocumentView: overlay boxes", () => {
  it("paragraph, object and text box overlays are positioned on the page (absolute)", async () => {
    setup({ edits: { 0: { ...EMPTY_EDITS, blocks: [block("b1", { x: 100, baseline: 200 })] } } });
    await paraOverlay(1);
    await waitFor(() => expect(surface(1).querySelector(".ov-block")).not.toBeNull());
    const boxes = [...document.querySelectorAll<HTMLElement>(".ov")];
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    for (const el of boxes) expect(el).toHaveClass("absolute");
  });
});

describe("DocumentView: the text callout, the side panel and Restore page", () => {
  const withBlock = { edits: { 0: { ...EMPTY_EDITS, blocks: [block("b1", { x: 100, baseline: 200 })] } } };
  const callout = () => document.querySelector<HTMLElement>(".text-callout");
  const px = (v: string) => parseFloat(v);
  /** The callout's triangle tip, in the content's px. */
  const tipX = () => px(callout()!.style.left) + px(callout()!.querySelector("svg")!.style.left) + 8;
  /** The text box's overlay in the content's px (an upright page). */
  const overlay = (n = 1) => {
    const el = surface(n).querySelector<HTMLElement>(".ov-block")!;
    const x = px(surface(n).style.left) + px(el.style.left);
    const y = px(surface(n).style.top) + px(el.style.top);
    return { x, y, width: px(el.style.width), height: px(el.style.height) };
  };
  const pick = async (n = 1) => {
    const el = await waitFor(() => surface(n).querySelector<HTMLElement>(".ov-block")!);
    fireEvent.pointerDown(el, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(el, { pointerId: 1 });
  };
  /** The callout's height before it's measured (jsdom has no layout). */
  const H = 96;

  it("a picked text box gets its panel as a callout above it, in the document, so pages keep their size", async () => {
    setup({ edits: { 0: { ...EMPTY_EDITS, blocks: [block("b1", { x: 100, baseline: 400 })] } } });
    await waitFor(() => surface(1).querySelector(".ov-block"));
    expect(callout()).toBeNull();
    const width = surface(1).style.width;
    await pick();
    const box = callout()!;
    expect(within(box).getByRole("heading", { name: "Text box" })).toBeInTheDocument();
    // In the scrolled content beside the pages (a page clips what it holds), not a side panel.
    expect(box.closest(".doc-scroll")).not.toBeNull();
    expect(box.closest(".page-surface")).toBeNull();
    expect(document.querySelector(".inspector")).toBeNull();
    expect(surface(1).style.width).toBe(width);
    // 12px above the text, the triangle on its bottom edge at the text's centre.
    const o = overlay();
    expect(px(box.style.top)).toBeCloseTo(o.y - 12 - H, 2);
    expect(box.querySelector("svg")!.style.top).toBe("calc(100% - 1px)");
    expect(tipX()).toBeCloseTo(o.x + o.width / 2, 2);
  });

  it("flips below a text box with no room above it on screen", async () => {
    setup({ edits: { 0: { ...EMPTY_EDITS, blocks: [block("b1", { x: 100, baseline: 30 })] } } });
    await pick();
    const o = overlay();
    expect(px(callout()!.style.top)).toBeCloseTo(o.y + o.height + 12, 2);
    expect(callout()!.querySelector("svg")!.style.bottom).toBe("calc(100% - 1px)");
  });

  it("stays inside the document area from side to side", async () => {
    setup({ edits: { 0: { ...EMPTY_EDITS, blocks: [block("b1", { x: 580, baseline: 200, width: 20 })] } } });
    await pick();
    // 900px wide, 8px kept to the edge.
    expect(px(callout()!.style.left)).toBe(900 - CALLOUT_W - 8);
    // The triangle still points at the text.
    const o = overlay();
    expect(tipX()).toBeCloseTo(o.x + o.width / 2, 2);
  });

  it("turns with the page: on a turned page it points at the text where it shows", async () => {
    const b = block("b2", { x: 100, baseline: 200 });
    setup({ edits: { 1: { ...EMPTY_EDITS, blocks: [b] } } });
    await pick(2);
    // Page 2 is turned 90°: Letter shown 792 wide.
    const scale = px(surface(2).style.width) / 792;
    const d = boxToRotated(estimateBlockBox(b), 90, 612, 792);
    const top = px(surface(2).style.top) + d.y * scale;
    expect(px(callout()!.style.top)).toBeCloseTo(top - 12 - H, 2);
    expect(tipX()).toBeCloseTo(px(surface(2).style.left) + (d.x + d.width / 2) * scale, 2);
  });

  it("a one-page document's paragraph gets the toolbar callout, with no split-across-pages row", async () => {
    setup({ pages: 1 });
    fireEvent.click(await paraOverlay(1));
    expect(editor()).toBeInTheDocument();
    const box = callout()!;
    expect(within(box).getByRole("heading", { name: "Paragraph" })).toBeInTheDocument();
    expect(within(box).getByRole("button", { name: "Bold" })).toBeInTheDocument();
    await userEvent.click(within(box).getByRole("button", { name: "More" }));
    expect(within(box).getByLabelText("Baseline")).toBeInTheDocument();
    expect(within(box).queryByText("Split across pages")).toBeNull();
    expect(within(box).queryByRole("button", { name: "Link to next page…" })).toBeNull();
  });

  it("an opened paragraph shows its panel in the callout, at the typing box", async () => {
    setup();
    fireEvent.click(await paraOverlay(1));
    const box = callout()!;
    expect(within(box).getByRole("heading", { name: "Paragraph" })).toBeInTheDocument();
    // The split-across-pages row is behind More.
    expect(within(box).queryByRole("button", { name: "Link to next page…" })).toBeNull();
    await userEvent.click(within(box).getByRole("button", { name: "More" }));
    expect(within(box).getByRole("button", { name: "Link to next page…" })).toBeInTheDocument();
    // Page 1's paragraph sits at y 690: room above it.
    expect(box.querySelector("svg")!.style.top).toBe("calc(100% - 1px)");
  });

  it("presses inside it keep the typing going, and what it changes goes into the typed text", async () => {
    const { edits } = setup(withBlock);
    const el = await waitFor(() => surface(1).querySelector<HTMLElement>(".ov-block")!);
    fireEvent.doubleClick(el);
    expect(editor()).toHaveValue("Hello");
    editor().focus();
    // A button: the typing box keeps focus, the draft turns bold, nothing is saved yet.
    await userEvent.click(within(callout()!).getByRole("button", { name: "Bold" }));
    expect(editor()).toHaveFocus();
    expect(editor().style.fontWeight).toBe("700");
    expect(edits(0).blocks[0].font.bold).toBe(false);
    // A field takes focus without ending the typing; Enter goes back to the typing box.
    const size = within(callout()!).getByLabelText("Size");
    await userEvent.click(size);
    expect(editor()).toBeInTheDocument();
    await userEvent.clear(size);
    await userEvent.type(size, "20{Enter}");
    expect(editor()).toHaveFocus();
    expect(edits(0).blocks[0].size).toBe(12);
    // A font pick goes back to the typing box too.
    await userEvent.selectOptions(within(callout()!).getByRole("combobox", { name: "Font" }), "Times");
    expect(editor()).toHaveFocus();
    fireEvent.blur(editor());
    expect(edits(0).blocks[0]).toMatchObject({ size: 20, font: { family: "Times", bold: true } });
  });

  it("a press elsewhere while a field in it has focus saves the field and the typed text", async () => {
    const { edits } = setup(withBlock);
    fireEvent.doubleClick(await waitFor(() => surface(1).querySelector<HTMLElement>(".ov-block")!));
    await userEvent.type(editor(), "!");
    const size = within(callout()!).getByLabelText("Size");
    await userEvent.click(size);
    await userEvent.clear(size);
    await userEvent.type(size, "18");
    fireEvent.pointerDown(document.querySelector<HTMLElement>(".doc-scroll")!);
    expect(screen.queryByRole("textbox", { name: "" })).toBeNull();
    expect(edits(0).blocks[0]).toMatchObject({ text: "Hello!", size: 18 });
    expect(callout()).toBeNull();
  });

  it("a field that has focus while a box is only picked is saved by a press on the page", async () => {
    const { edits } = setup(withBlock);
    await pick();
    const size = within(callout()!).getByLabelText("Size");
    await userEvent.click(size);
    await userEvent.clear(size);
    await userEvent.type(size, "16");
    fireEvent.pointerDown(surface(1));
    expect(edits(0).blocks[0].size).toBe(16);
  });

  it("Tab from a field on to something else ends the typing", async () => {
    const { edits } = setup(withBlock);
    fireEvent.doubleClick(await waitFor(() => surface(1).querySelector<HTMLElement>(".ov-block")!));
    await userEvent.type(editor(), "?");
    const size = within(callout()!).getByLabelText("Size");
    size.focus();
    fireEvent.blur(size, { relatedTarget: screen.getByRole("button", { name: "Pointer" }) });
    expect(edits(0).blocks[0].text).toBe("Hello?");
  });

  it("a paragraph's callout edits its draft: a style change alone is saved, and a picked paragraph opens with it", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.click(within(callout()!).getByRole("button", { name: "Bold" }));
    fireEvent.blur(editor());
    expect(edits(0).removedObjects).toEqual([10, 11]);
    expect(edits(0).blocks).toEqual([expect.objectContaining({ text: "Bottom of page one", font: expect.objectContaining({ bold: true }) })]);
  });

  it("Esc and Ctrl+Enter that belong to an input method leave the typing box open", async () => {
    setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape", isComposing: true });
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true, keyCode: 229 });
    expect(document.querySelector(".inline-editor")).not.toBeNull();
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(document.querySelector(".inline-editor")).toBeNull();
  });

  it("a picked paragraph (typing ended unchanged) shows its callout; a change opens it for typing", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(document.querySelector(".inline-editor")).toBeNull();
    await userEvent.click(within(callout()!).getByRole("button", { name: "Italic" }));
    expect(editor()).toBeInTheDocument();
    fireEvent.blur(editor());
    expect(edits(0).blocks).toEqual([expect.objectContaining({ font: expect.objectContaining({ italic: true }) })]);
  });

  it("a new text box gets the callout while it's typed, and keeps what was picked there", async () => {
    const { edits } = setup({ tool: "text" });
    fireEvent.click(surface(1), { clientX: 200, clientY: 300 });
    expect(within(callout()!).getByRole("heading", { name: "Text box" })).toBeInTheDocument();
    await userEvent.click(within(callout()!).getByRole("button", { name: "Italic" }));
    await userEvent.type(editor(), "Hi");
    fireEvent.blur(editor());
    expect(edits(0).blocks).toEqual([expect.objectContaining({ text: "Hi", font: expect.objectContaining({ italic: true }) })]);
  });

  describe("equations", () => {
    const latexBox = () => screen.getByRole("textbox", { name: "LaTeX" });
    const insert = () => screen.getByRole("button", { name: /^(Insert|Update)$/ });
    /** Types LaTeX and waits for the preview (MathJax typesets it for real). */
    const typeLatex = async (latex: string) => {
      fireEvent.change(latexBox(), { target: { value: latex } });
      await waitFor(() => expect(screen.getByRole("img", { name: "Preview" })).toBeInTheDocument(), { timeout: 10_000 });
    };

    it("the Equation tool opens the editor where the page is clicked and inserts it there", async () => {
      const { edits } = setup({ tool: "equation" });
      expect(surface(1)).toHaveClass("cursor-add");
      fireEvent.click(surface(1), { clientX: 200, clientY: 300 });
      expect(latexBox()).toHaveFocus();
      expect(insert()).toBeDisabled();
      await typeLatex("\\frac{a}{b}");
      expect(insert()).toBeEnabled();
      await userEvent.click(insert());
      const [eq] = edits(0).equations!;
      expect(eq).toMatchObject({ latex: "\\frac{a}{b}", size: 14, color: [0, 0, 0] });
      expect(eq.cmds.length).toBeGreaterThan(10);
      expect(eq.width).toBeGreaterThan(0);
      expect(latexBox).toThrow();
      expect(surface(1).querySelectorAll(".ov-eq")).toHaveLength(1);
    }, 20_000);

    it("a mistake in the LaTeX is shown and nothing can be inserted; Esc cancels", async () => {
      const { edits } = setup({ tool: "equation" });
      fireEvent.click(surface(1), { clientX: 200, clientY: 300 });
      fireEvent.change(latexBox(), { target: { value: "\\frac{1}{" } });
      expect(await screen.findByRole("alert", {}, { timeout: 10_000 })).toHaveTextContent("Missing close brace");
      expect(insert()).toBeDisabled();
      fireEvent.keyDown(latexBox(), { key: "Escape" });
      expect(latexBox).toThrow();
      expect(edits(0).equations).toBeUndefined();
    }, 20_000);

    it("a click on an added equation edits it in place; a drag moves it; Delete removes it", async () => {
      const eq = { id: "eq-1", latex: "x", x: 100, y: 100, size: 20, color: [0, 0, 0] as [number, number, number], width: 1, height: 1, cmds: [0, 0, 0, 1, 1, 0, 3] };
      const { edits } = setup({ edits: { 0: { ...EMPTY_EDITS, equations: [eq] } } });
      const box = () => surface(1).querySelector<HTMLElement>(".ov-eq")!;
      await waitFor(() => expect(box()).not.toBeNull());
      fireEvent.pointerDown(box(), { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
      fireEvent.pointerUp(box(), { pointerId: 1 });
      expect(latexBox()).toHaveValue("x");
      await typeLatex("y^2");
      await userEvent.click(insert());
      expect(edits(0).equations).toEqual([expect.objectContaining({ id: "eq-1", latex: "y^2", x: 100, y: 100, size: 20 })]);
      // A drag moves it.
      const scale = parseFloat(surface(1).style.width) / 612;
      fireEvent.pointerDown(box(), { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
      fireEvent.pointerMove(box(), { clientX: 50 * scale, clientY: 10 * scale, pointerId: 1 });
      fireEvent.pointerUp(box(), { pointerId: 1 });
      expect(edits(0).equations![0].x).toBeCloseTo(150, 0);
      expect(edits(0).equations![0].y).toBeCloseTo(110, 0);
      expect(latexBox).toThrow();
      press({ key: "Delete" });
      expect(edits(0).equations).toEqual([]);
    }, 20_000);

    it("an equation in the file opens with its LaTeX; updating it replaces its objects", async () => {
      const fileEq = { objectIndices: [30, 31], bounds: { x: 300, y: 400, width: 40, height: 20 }, latex: "x^2", size: 18, color: [0, 0, 255] as [number, number, number] };
      const text = [{ ...TEXT[0], equations: [fileEq] }, TEXT[1]];
      const { edits } = setup({ text });
      const box = await waitFor(() => {
        const el = surface(1).querySelector<HTMLElement>(".ov-eq");
        if (!el) throw new Error("no equation yet");
        return el;
      });
      fireEvent.click(box);
      expect(latexBox()).toHaveValue("x^2");
      await typeLatex("x^3");
      await userEvent.click(screen.getByRole("button", { name: "Update" }));
      expect(edits(0).removedObjects).toEqual(expect.arrayContaining([30, 31]));
      expect(edits(0).equations).toEqual([expect.objectContaining({ latex: "x^3", x: 300, y: 400, size: 18, color: [0, 0, 255] })]);
      // The one in the file is gone from the page's overlays; the new one shows.
      expect(surface(1).querySelectorAll(".ov-eq")).toHaveLength(1);
    }, 20_000);

    it("an equation Word drew opens with its rebuilt LaTeX and a note; updating it keeps its baseline", async () => {
      const fileEq = {
        objectIndices: [40, 41, 42],
        bounds: { x: 300, y: 400, width: 60, height: 20 },
        latex: "x^2",
        size: 10,
        color: [0, 0, 0] as [number, number, number],
        rebuilt: true,
        baseline: 415,
      };
      const { edits } = setup({ text: [{ ...TEXT[0], equations: [fileEq] }, TEXT[1]] });
      await waitFor(() => expect(surface(1).querySelector(".ov-eq")).not.toBeNull());
      fireEvent.click(surface(1).querySelector(".ov-eq")!);
      expect(latexBox()).toHaveValue("x^2");
      expect(screen.getByText(/Read from the page/)).toBeInTheDocument();
      await typeLatex("x^3");
      await userEvent.click(screen.getByRole("button", { name: "Update" }));
      expect(edits(0).removedObjects).toEqual(expect.arrayContaining([40, 41, 42]));
      const [eq] = edits(0).equations!;
      // The new one's baseline (its top plus its typeset baseline) is the old one's.
      expect(eq.x).toBe(300);
      expect(eq.y).toBeLessThan(415);
      expect(eq.y).toBeGreaterThan(400);
    }, 20_000);

    it("an equation NovaQuire added shows no note", async () => {
      const fileEq = { objectIndices: [30], bounds: { x: 300, y: 400, width: 40, height: 20 }, latex: "x", size: 18, color: [0, 0, 0] as [number, number, number] };
      setup({ text: [{ ...TEXT[0], equations: [fileEq] }, TEXT[1]] });
      await waitFor(() => expect(surface(1).querySelector(".ov-eq")).not.toBeNull());
      fireEvent.click(surface(1).querySelector(".ov-eq")!);
      expect(screen.queryByText(/Read from the page/)).toBeNull();
    });

    it("an equation in the file can be deleted from its editor", async () => {
      const fileEq = { objectIndices: [30], bounds: { x: 300, y: 400, width: 40, height: 20 }, latex: "x", size: 18, color: [0, 0, 0] as [number, number, number] };
      const { edits } = setup({ text: [{ ...TEXT[0], equations: [fileEq] }, TEXT[1]] });
      await waitFor(() => expect(surface(1).querySelector(".ov-eq")).not.toBeNull());
      fireEvent.click(surface(1).querySelector(".ov-eq")!);
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(edits(0).removedObjects).toContain(30);
      expect(latexBox).toThrow();
    });

    it("E picks the Equation tool", () => {
      const s = setup();
      press({ key: "e" });
      expect(s.tool.current).toBe("equation");
    });
  });

  it("Link to next page while typing: unchanged text starts the pick, changed text is saved instead", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Link to next page…" }));
    expect(screen.getByText(/Click where this text continues on page 2/)).toBeInTheDocument();
    press({ key: "Escape" });
    await waitFor(() => expect(screen.queryByText(/Click where this text continues/)).toBeNull());

    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), " changed");
    await userEvent.click(screen.getByRole("button", { name: "Link to next page…" }));
    expect(screen.queryByText(/Click where this text continues/)).toBeNull();
    expect(edits(0).blocks[0].text).toBe("Bottom of page one changed");
  });

  it("a text object gets its panel as a callout at the object, not a side panel", async () => {
    setup({ text: [pageText({ loose: [{ ...WM_LOOSE, bounds: { x: 200, y: 300, width: 60, height: 60 } }] }), TEXT[1]] });
    await waitFor(() => expect(surface(1).querySelector(".ov-loose")).not.toBeNull());
    fireEvent.click(surface(1).querySelector<HTMLElement>(".ov-loose")!);
    const box = callout()!;
    expect(within(box).getByRole("heading", { name: "Watermark" })).toBeInTheDocument();
    // One compact row, as wide as it needs.
    expect(box.style.width).toBe("max-content");
    expect(within(box).getByRole("button", { name: "Delete" })).toHaveAttribute("data-tip", "Delete");
    expect(box.closest(".doc-scroll")).not.toBeNull();
    expect(document.querySelector(".inspector")).toBeNull();
  });

  it("a watermark taller than the screen keeps its callout on screen", async () => {
    setup({ text: [pageText({ loose: [{ ...WM_LOOSE, bounds: { x: 50, y: 10, width: 500, height: 770 } }] }), TEXT[1]] });
    await waitFor(() => expect(surface(1).querySelector(".ov-loose")).not.toBeNull());
    fireEvent.click(surface(1).querySelector<HTMLElement>(".ov-loose")!);
    expect(px(callout()!.style.top)).toBeGreaterThanOrEqual(8);
  });

  it("the filmstrip no longer hides on narrow windows with a text tool", () => {
    setup();
    expect(screen.getByRole("complementary", { name: "Pages" }).className).not.toMatch(/max-\[1100px\]:hidden/);
  });

  it("Restore page in the bar: off for an unedited page, and it clears the page's edits", async () => {
    const { edits } = setup({ ...withBlock, mode: "read" });
    const bar = screen.getByRole("toolbar", { name: "Document tools" });
    const restore = within(bar).getByRole("button", { name: "Restore page 1" });
    expect(restore).toBeEnabled();
    await userEvent.click(restore);
    expect(edits(0)).toEqual(EMPTY_EDITS);
    expect(restore).toBeDisabled();
  });
});

describe("DocumentView: editing a turned page", () => {
  // Page 2 is turned 90° in the app; edits stay in the file's unrotated space.
  const W = 612;
  const H = 792;
  const scaleOf = (n: number) => parseFloat(surface(n).style.width) / H; // turned: 792 wide

  it("renders the page turned and draws the edit layer turned with it; no 'shown unrotated' badge", async () => {
    setup();
    await waitFor(() =>
      expect(
        tauriMock.calls("render_page").some((c) => (c.args as { pageIndex: number; rotation: number }).pageIndex === 1 && (c.args as { rotation: number }).rotation === 90),
      ).toBe(true),
    );
    const layer = surface(2).querySelector<HTMLElement>(".edit-layer")!;
    expect(layer.style.transform).toMatch(/rotate\(90deg\)/);
    expect(parseFloat(layer.style.width)).toBeCloseTo(W * scaleOf(2), 0);
    expect(screen.queryByText(/Shown unrotated/)).not.toBeInTheDocument();
  });

  it("Add text places the box where you click, mapped back to the unrotated page", async () => {
    const { edits } = setup({ tool: "text" });
    const s = scaleOf(2);
    fireEvent.click(surface(2), { clientX: 100, clientY: 50 });
    await userEvent.type(editor(), "Here");
    fireEvent.blur(editor());
    const b = edits(1).blocks[0];
    // toUnrotated at 90°: x = screen y, y = H - screen x.
    expect(Math.abs(b.x - 50 / s)).toBeLessThan(1);
    expect(Math.abs(b.baseline - (H - 100 / s + 12 * 0.8))).toBeLessThan(1);
  });

  it("dragging a text box moves it the way the pointer goes", async () => {
    const { edits } = setup({ edits: { 1: { ...EMPTY_EDITS, blocks: [block("b1", { x: 100, baseline: 200 })] } } });
    const s = scaleOf(2);
    const el = await waitFor(() => surface(2).querySelector<HTMLElement>(".ov-block")!);
    fireEvent.pointerDown(el, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 30, clientY: 10, pointerId: 1 });
    // While dragging, the box follows in the turned layer's own axes.
    expect(el.style.transform).toBe("translate(10px, -30px)");
    fireEvent.pointerUp(el, { pointerId: 1 });
    // 30 px right and 10 px down on screen is +10 x and -30 y on the unrotated page.
    expect(edits(1).blocks[0].x).toBeCloseTo(100 + 10 / s, 1);
    expect(edits(1).blocks[0].baseline).toBeCloseTo(200 - 30 / s, 1);
  });
});

describe("DocumentView: editing text", () => {
  it("edits a paragraph in place: the original is removed and a block drawn", async () => {
    const { edits } = setup();
    const bar = screen.getByRole("toolbar", { name: "Document tools" });
    expect(within(bar).getByRole("button", { name: "Pointer" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await paraOverlay(1));
    const ta = editor();
    expect(ta).toHaveValue("Bottom of page one");
    await userEvent.type(ta, " (revised)");
    // Closed by a blur (macOS takes its autocomplete pop-up down only then).
    const blur = vi.spyOn(ta, "blur");
    fireEvent.keyDown(ta, { key: "Enter", ctrlKey: true });
    expect(blur).toHaveBeenCalled();

    expect(edits(0).removedObjects).toEqual([10, 11]);
    expect(edits(0).blocks).toEqual([
      expect.objectContaining({ text: "Bottom of page one (revised)", x: 72, baseline: 700, width: 306, size: 12 }),
    ]);
    // The new block is selected in the inspector, named as the paragraph it came from.
    expect(screen.getByRole("heading", { name: "Paragraph" })).toBeInTheDocument();
  });

  it("Escape cancels, and committing unchanged text changes nothing", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), "xyz");
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
    fireEvent.click(await paraOverlay(1));
    fireEvent.blur(editor());
    expect(edits(0).removedObjects).toEqual([]);
    expect(edits(0).blocks).toEqual([]);
  });

  it("clearing a paragraph deletes it", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.clear(editor());
    fireEvent.blur(editor());
    expect(edits(0).removedObjects).toEqual([10, 11]);
    expect(edits(0).blocks).toEqual([]);
  });

  it("shows the line budget and can tighten letters to fit", async () => {
    // Too long at normal width; fits when narrowed below 95%.
    setup({ layoutLines: (a) => ((a.hScale ?? 1) < 0.95 ? 2 : 10) });
    fireEvent.click(await paraOverlay(1));
    const budget = await screen.findByText(/overlap the text below/);
    expect(budget).toHaveTextContent("6 lines overlap the text below");
    // Only the typing box and the pill take presses; the wrapper around them lets
    // them through to the text beside the pill.
    expect(document.querySelector(".editor-box")).toHaveClass("pointer-events-none");
    expect(editor()).toHaveClass("pointer-events-auto");
    expect(document.querySelector(".line-budget")).toHaveClass("pointer-events-auto");
    await userEvent.click(screen.getByRole("button", { name: "Tighten to fit" }));
    // Fits with room to spare: the pill goes.
    await waitFor(() => expect(document.querySelector(".line-budget")).toBeNull());
    expect(editor().style.transform).toMatch(/scaleX\(0\.9/);
  });

  it("a paragraph in one font keeps it: the block names its source, and its lines are measured in it", async () => {
    const text = TEXT.map((t, i) =>
      i === 0 ? { ...t, paragraphs: t.paragraphs.map((p) => ({ ...p, sourceObject: 11 })) } : t,
    );
    const { edits } = setup({ text });
    fireEvent.click(await paraOverlay(1));
    await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
    const font = text[0].paragraphs[0].font;
    const args = tauriMock.calls("layout_text").at(-1)!.args as { source?: unknown };
    expect(args.source).toEqual({ object: 11, font, docId: expect.any(Number), pageIndex: 0 });
    fireEvent.change(editor(), { target: { value: "Bottom of page 1" } });
    fireEvent.blur(editor());
    expect(edits(0).blocks[0].source).toEqual({ object: 11, font });
  });

  it("a paragraph's block carries the paragraph as it was, so untouched lines can stay", async () => {
    const lines = [
      { start: 0, baseline: 700, objects: [10] },
      { start: 10, baseline: 715, objects: [11] },
    ];
    const text = TEXT.map((t, i) => (i === 0 ? { ...t, paragraphs: t.paragraphs.map((p) => ({ ...p, lines })) } : t));
    const { edits } = setup({ text });
    fireEvent.click(await paraOverlay(1));
    fireEvent.change(editor(), { target: { value: "Bottom of page 1" } });
    fireEvent.blur(editor());
    const b = edits(0).blocks[0];
    // The place and style the block started with, and the lines of the file.
    expect(b.origin).toEqual({
      text: "Bottom of page one",
      lines,
      x: 72,
      baseline: 700,
      width: 306,
      font: b.font,
      size: 12,
      color: [0, 0, 0],
      lineHeight: 1.25,
      align: "left",
      indent: 0,
      hScale: 1,
    });
    // Every object of the paragraph is still named as removed: the worker keeps
    // the lines it can.
    expect(edits(0).removedObjects).toEqual([10, 11]);
    // It stays with the block when the block is restyled or moved.
    await userEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(edits(0).blocks[0].origin).toEqual(b.origin);
    expect(edits(0).blocks[0].font.bold).toBe(true);
  });

  it("a paragraph without listed lines (an older worker) has no origin", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.change(editor(), { target: { value: "Bottom of page 1" } });
    fireEvent.blur(editor());
    expect("origin" in edits(0).blocks[0]).toBe(false);
  });

  it("a paragraph in mixed fonts has no source: its lines are measured in the installed font", async () => {
    setup();
    fireEvent.click(await paraOverlay(1));
    await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
    expect((tauriMock.calls("layout_text").at(-1)!.args as { source?: unknown }).source).toBeUndefined();
  });

  it("the line pill shows only once the text overlaps what's below", async () => {
    let lines = 1;
    setup({ layoutLines: () => lines });
    fireEvent.click(await paraOverlay(1));
    await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
    expect(document.querySelector(".line-budget")).toBeNull();
    lines = 4;
    fireEvent.change(editor(), { target: { value: "Bottom of page one, longer" } });
    await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(1));
    expect(document.querySelector(".line-budget")).toBeNull();
    lines = 5;
    fireEvent.change(editor(), { target: { value: "Bottom of page one, longer still" } });
    expect(await screen.findByText("1 line overlaps the text below")).toBeInTheDocument();
  });

  describe("a line that grows into what is beside it", () => {
    // A table row: two cells on one line, 72–112 and 200–240. The first has 113 pt:
    // up to the second, less the gap that keeps them two cells.
    const cell = (id: number, x: number, text: string) =>
      paragraph(id, { objectIndices: [id], text, wrap: false, lineCount: 1, firstBaseline: 110, bounds: { x, y: 100, width: 40, height: 12 } });
    const row = [pageText({ paragraphs: [cell(1, 72, "PI-04"), cell(2, 200, "56")] })];
    const firstCell = async () => {
      await paraOverlay(1);
      return [...surface(1).querySelectorAll<HTMLElement>(".ov-para")].find((o) => parseFloat(o.style.left) < 200)!;
    };

    it("offers smaller text when it is much too wide, and the pill goes once it fits", async () => {
      // 150 pt wide at 12 pt; narrower in step with the size.
      const { edits } = setup({ text: row, pages: 1, layout: (a) => ({ lineWidths: [(150 * a.size) / 12] }) });
      fireEvent.click(await firstCell());
      const pill = await screen.findByText("37 pt too wide: it runs into what is beside it");
      expect(pill.closest(".width-budget")).toHaveClass("pointer-events-auto");
      await userEvent.click(screen.getByRole("button", { name: "Shrink to 9 pt" }));
      await waitFor(() => expect(document.querySelector(".width-budget")).toBeNull());
      fireEvent.change(editor(), { target: { value: "PI-04 and more" } });
      fireEvent.blur(editor());
      expect(edits(0).blocks[0]).toMatchObject({ text: "PI-04 and more", size: 9, width: null });
    });

    it("narrows the letters when it is only a little too wide", async () => {
      const { edits } = setup({ text: row, pages: 1, layout: (a) => ({ lineWidths: [116 * (a.hScale ?? 1)] }) });
      fireEvent.click(await firstCell());
      await screen.findByText("3 pt too wide: it runs into what is beside it");
      await userEvent.click(screen.getByRole("button", { name: "Tighten to fit" }));
      await waitFor(() => expect(document.querySelector(".width-budget")).toBeNull());
      fireEvent.change(editor(), { target: { value: "PI-04x" } });
      fireEvent.blur(editor());
      expect(edits(0).blocks[0]).toMatchObject({ hScale: 0.974, size: 12 });
    });

    it("a cell of a right-aligned column keeps its right edge and grows to the left", async () => {
      // Labels from 72, numbers that end at 400; the number's cell is 386–400.
      const number = paragraph(2, {
        objectIndices: [2], text: "90", wrap: false, lineCount: 1, align: "right", firstBaseline: 110,
        bounds: { x: 386, y: 100, width: 14, height: 12 },
      });
      const table = [pageText({ paragraphs: [cell(1, 72, "Violation"), number] })];
      // Its room is 273 pt: from 400 back to the label, which ends at 112, less the
      // 15 pt kept between two cells. The text is 500 pt wide at 12 pt.
      const { edits } = setup({ text: table, pages: 1, layout: (a) => ({ lineWidths: [(500 * a.size) / 12] }) });
      await paraOverlay(1);
      fireEvent.click([...surface(1).querySelectorAll<HTMLElement>(".ov-para")].find((o) => parseFloat(o.style.left) > 300)!);
      // The layout is asked for one line, however wide the cell is.
      await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
      expect((tauriMock.calls("layout_text").at(-1)!.args as { width: number | null }).width).toBeNull();
      expect(editor().style.whiteSpace).toBe("pre");
      expect(editor().style.textAlign).toBe("right");
      // The typing box ends where the cell does and has its spare room on the left.
      const boxEl = document.querySelector<HTMLElement>(".editor-box")!;
      const scale = parseFloat(surface(1).style.width) / 612;
      expect(parseFloat(boxEl.style.left)).toBeLessThan(386 * scale - 3);
      await screen.findByText("227 pt too wide: it runs into what is beside it");
      await userEvent.click(screen.getByRole("button", { name: "Shrink to 6.5 pt" }));
      await waitFor(() => expect(document.querySelector(".width-budget")).toBeNull());
      fireEvent.change(editor(), { target: { value: "1290" } });
      fireEvent.blur(editor());
      // The block is the cell: its width is the box it is right-aligned in.
      expect(edits(0).blocks[0]).toMatchObject({ text: "1290", x: 386, width: 14, align: "right", noWrap: true, size: 6.5 });
    });

    it("only says so when no size would do, and says nothing when the line fits or wraps", async () => {
      const { unmount } = setup({ text: row, pages: 1, layout: () => ({ lineWidths: [400] }) });
      fireEvent.click(await firstCell());
      await screen.findByText("287 pt too wide: it runs into what is beside it");
      expect(document.querySelector(".width-budget button")).toBeNull();
      unmount();
      // Fits.
      const fits = setup({ text: row, pages: 1, layout: () => ({ lineWidths: [100] }) });
      fireEvent.click(await firstCell());
      await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
      await act(async () => {});
      expect(document.querySelector(".width-budget")).toBeNull();
      fits.unmount();
      // Columns set closer than the gap kept: the cell's own width is always allowed.
      const close = [pageText({ paragraphs: [cell(1, 72, "PI-04"), cell(2, 116, "56")] })];
      const tight = setup({ text: close, pages: 1, layout: () => ({ lineWidths: [40] }) });
      fireEvent.click(await firstCell());
      await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
      await act(async () => {});
      expect(document.querySelector(".width-budget")).toBeNull();
      tight.unmount();
      // A wrapped paragraph breaks at its width: it has no room to measure.
      setup({ layout: () => ({ lineWidths: [900] }) });
      fireEvent.click(await paraOverlay(1));
      await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
      await act(async () => {});
      expect(document.querySelector(".width-budget")).toBeNull();
    });
  });

  it("says when the file's font lacks a character typed, and stops when it has them all", async () => {
    const text = TEXT.map((t, i) =>
      i === 0 ? { ...t, paragraphs: t.paragraphs.map((p) => ({ ...p, sourceObject: 11 })) } : t,
    );
    setup({ text, layout: (a) => ({ sourceFont: a.text.includes("é") ? { kept: false, missing: "é" } : { kept: true, missing: "" } }) });
    fireEvent.click(await paraOverlay(1));
    await waitFor(() => expect(tauriMock.calls("layout_text").length).toBeGreaterThan(0));
    expect(document.querySelector(".font-notice")).toBeNull();
    fireEvent.change(editor(), { target: { value: "Bottom of pagé one" } });
    expect(await screen.findByText("The file's font has no “é”: drawn in Helvetica")).toHaveClass("font-notice");
    fireEvent.change(editor(), { target: { value: "Bottom of page one" } });
    await waitFor(() => expect(document.querySelector(".font-notice")).toBeNull());
  });

  it("moves the text below down to make room for lines an edit added", async () => {
    // Two paragraphs, the second right under the first: the first has no room to grow.
    const text = [
      pageText({
        paragraphs: [
          paragraph(1, { objectIndices: [1], text: "First", lineCount: 2, lineHeight: 1.25, firstBaseline: 110, bounds: { x: 72, y: 100, width: 300, height: 30 } }),
          paragraph(2, { objectIndices: [2, 3], text: "Second", lineCount: 1, firstBaseline: 150, bounds: { x: 72, y: 140, width: 300, height: 14 } }),
        ],
      }),
    ];
    const { edits } = setup({ text, pages: 1, layoutLines: () => 4 });
    await paraOverlay(1);
    fireEvent.click([...surface(1).querySelectorAll<HTMLElement>(".ov-para")].find((o) => parseFloat(o.style.height) > 20 * (parseFloat(surface(1).style.width) / 612))!);
    await screen.findByText("2 lines overlap the text below");
    await userEvent.click(screen.getByRole("button", { name: "Move it down" }));
    // Two lines of 15 pt: the paragraph under it moves by 30, as it is.
    await waitFor(() => expect(edits(0).movedObjects).toEqual([{ indices: [2, 3], dx: 0, dy: 30 }]));
    // The typing box is still open, and the lines have their room now.
    await waitFor(() => expect(document.querySelector(".line-budget")).toBeNull());
    fireEvent.change(editor(), { target: { value: "First, and more" } });
    fireEvent.blur(editor());
    expect(edits(0)).toMatchObject({ removedObjects: [1], movedObjects: [{ indices: [2, 3], dx: 0, dy: 30 }] });
    expect(edits(0).blocks[0].text).toBe("First, and more");
  });

  describe("a table row the file drew as one object", () => {
    // Three cells, each a paragraph that draws with object 60.
    const cell = (id: number, text: string, x: number) =>
      paragraph(id, { objectIndices: [60], text, wrap: false, lineCount: 1, firstBaseline: 110, bounds: { x, y: 100, width: 40, height: 12 } });
    const text = [pageText({ paragraphs: [cell(1, "Alpha", 80), cell(2, "Beta", 140), cell(3, "Gamma", 200)] })];
    const overlay = (x: number) =>
      [...surface(1).querySelectorAll<HTMLElement>(".ov-para")].find((o) => Math.abs(parseFloat(o.style.left) - x * (parseFloat(surface(1).style.width) / 612)) < 1)!;

    it("typing into one cell keeps the others, as blocks of their own", async () => {
      const { edits } = setup({ text, pages: 1 });
      await paraOverlay(1);
      fireEvent.click(overlay(140));
      fireEvent.change(editor(), { target: { value: "Delta" } });
      fireEvent.blur(editor());
      expect(edits(0).removedObjects).toEqual([60]);
      expect(edits(0).blocks.map((b) => [b.text, b.x])).toEqual([
        ["Delta", 140],
        ["Alpha", 80],
        ["Gamma", 200],
      ]);
    });

    it("deleting one cell keeps the others", async () => {
      const { edits } = setup({ text, pages: 1 });
      await paraOverlay(1);
      fireEvent.click(overlay(80));
      fireEvent.blur(editor()); // unchanged: it stays picked
      press({ key: "Delete" });
      expect(edits(0).removedObjects).toEqual([60]);
      expect(edits(0).blocks.map((b) => b.text)).toEqual(["Beta", "Gamma"]);
    });

    it("moving one cell by its handle draws it again where it goes, and the others where they are", async () => {
      const { edits } = setup({ text, pages: 1 });
      await paraOverlay(1);
      const scale = parseFloat(surface(1).style.width) / 612;
      const at = (x: number, y: number) => ({ clientX: x * scale, clientY: y * scale });
      const handle = () => surface(1).querySelector<HTMLElement>(".move-handle")!;
      fireEvent.pointerMove(surface(1), at(150, 106));
      // 40 pt down, Alt held so it does not snap.
      fireEvent.pointerDown(handle(), { button: 0, ...at(130, 106), pointerId: 1 });
      fireEvent.pointerMove(handle(), { ...at(130, 146), pointerId: 1, altKey: true });
      fireEvent.pointerUp(handle(), { pointerId: 1, altKey: true });
      expect(edits(0).movedObjects).toBeUndefined();
      expect(edits(0).removedObjects).toEqual([60]);
      expect(edits(0).blocks.map((b) => [b.text, b.x, b.baseline])).toEqual([
        ["Beta", 140, expect.closeTo(150, 0)],
        ["Alpha", 80, 110],
        ["Gamma", 200, 110],
      ]);
    });
  });

  it("says when there is nothing below to move, or no room on the page for it", async () => {
    // The default paragraph is the last thing on its page.
    setup({ layoutLines: () => 20 });
    fireEvent.click(await paraOverlay(1));
    await userEvent.click(await screen.findByRole("button", { name: "Move it down" }));
    await waitFor(() => expect(toastText()).toBe("No room to move the text belowShorten the text or tighten it"));
    expect(editor()).toBeInTheDocument();
  });

  it("shows a paragraph in several styles as it will be saved, under the typing box", async () => {
    const text = TEXT.map((t, i) => (i === 0 ? { ...t, paragraphs: t.paragraphs.map((p) => ({ ...p, mixedStyles: true })) } : t));
    setup({ text });
    fireEvent.click(await paraOverlay(1));
    fireEvent.change(editor(), { target: { value: "Bottom of page one, edited" } });
    // Once typing rests the page is rendered with the draft on it…
    await waitFor(() =>
      expect(
        tauriMock.calls("render_page").some((c) => {
          const e = (c.args as { edits: PageEdits | null }).edits;
          return e?.blocks.some((b) => b.text === "Bottom of page one, edited") && e.removedObjects.includes(10);
        }),
      ).toBe(true),
    );
    // …and the part where the draft is shows under the typing box.
    const preview = await screen.findByRole("img", { name: "As it will be saved" });
    expect(preview).toHaveClass("draft-preview");
    expect(preview.style.backgroundImage).toMatch(/^url\(/);
    expect(preview).not.toHaveClass("opacity-50");
    // While typing goes on the last one stays, dimmed, until the next is ready.
    fireEvent.change(editor(), { target: { value: "Bottom of page one, edited again" } });
    expect(screen.getByRole("img", { name: "As it will be saved" })).toHaveClass("opacity-50");
    await waitFor(() => expect(screen.getByRole("img", { name: "As it will be saved" })).not.toHaveClass("opacity-50"));
    // A press on it does not close the typing box; emptied text has nothing to show.
    fireEvent.change(editor(), { target: { value: "" } });
    await waitFor(() => expect(document.querySelector(".draft-preview")).toBeNull());
    // Nothing of the draft is in the document until typing ends.
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(document.querySelector(".draft-preview")).toBeNull();
  });

  it("shows no preview for a paragraph the typing box already shows as it is", async () => {
    setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.change(editor(), { target: { value: "Bottom of page one, edited" } });
    // Longer than typing has to rest for a preview.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 450));
    });
    expect(document.querySelector(".draft-preview")).toBeNull();
  });

  it("says when even narrower letters will not fit", async () => {
    setup({ layoutLines: () => 20 });
    fireEvent.click(await paraOverlay(1));
    await userEvent.click(await screen.findByRole("button", { name: "Tighten to fit" }));
    await waitFor(() => expect(toastText()).toBe("Text doesn't fitShorten it or let it overlap"));
  });

  it("adds a text box with the text tool", async () => {
    const { edits } = setup();
    press({ key: "t" });
    expect(screen.getByRole("button", { name: "Add text" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(surface(1), { clientX: 200, clientY: 100 });
    await userEvent.type(editor(), "New note");
    fireEvent.blur(editor());
    expect(edits(0).blocks).toEqual([expect.objectContaining({ text: "New note", font: expect.objectContaining({ family: "Helvetica" }) })]);
    // The tool stays until the user picks another (Lumia's rule): still Add text.
    const bar = screen.getByRole("toolbar", { name: "Document tools" });
    expect(within(bar).getByRole("button", { name: "Add text" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Add text shows the add cursor, the same as Note (the pointer with an add badge)", () => {
    setup({ tool: "text" });
    expect(surface(1)).toHaveClass("cursor-add");
    expect(surface(1)).not.toHaveClass("cursor-text");
  });

  it("an empty new text box is discarded", async () => {
    const { edits } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Add text" }));
    fireEvent.click(surface(1), { clientX: 10, clientY: 10 });
    fireEvent.blur(editor());
    expect(edits(0).blocks).toEqual([]);
  });

  it("selects, restyles, drags, re-edits and deletes a text block", async () => {
    const { edits } = setup();
    // Create a block by editing the paragraph.
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), "!");
    fireEvent.blur(editor());
    const blockEl = () => surface(1).querySelector<HTMLElement>(".ov-block")!;

    // Restyle from the inspector.
    await userEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(edits(0).blocks[0].font.bold).toBe(true);

    // Drag it 30 px right.
    const x0 = edits(0).blocks[0].x;
    fireEvent.pointerDown(blockEl(), { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(blockEl(), { clientX: 30, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(blockEl(), { pointerId: 1 });
    expect(edits(0).blocks[0].x).toBeGreaterThan(x0);
    // A click without movement is not a move.
    const x1 = edits(0).blocks[0].x;
    fireEvent.pointerDown(blockEl(), { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerUp(blockEl(), { pointerId: 1 });
    expect(edits(0).blocks[0].x).toBe(x1);

    // Enter re-opens it; Escape-free edit with Ctrl+Enter.
    press({ key: "Enter" });
    await userEvent.type(editor(), "?");
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });
    expect(edits(0).blocks[0].text).toMatch(/!\?$/);

    // Double-click edits too; clearing removes the block.
    fireEvent.doubleClick(blockEl());
    await userEvent.clear(editor());
    fireEvent.blur(editor());
    expect(edits(0).blocks).toEqual([]);
  });

  it("moves a paragraph of the file by its handle, and edits it where it now is", async () => {
    const { edits } = setup();
    await paraOverlay(1);
    const scale = parseFloat(surface(1).style.width) / 612;
    const at = (x: number, y: number) => ({ clientX: x * scale, clientY: y * scale });
    const handle = () => surface(1).querySelector<HTMLElement>(".move-handle");
    // Pointer positions are whole screen pixels, so distances are near, not exact.
    const near = (n: number) => expect.closeTo(n, 1);
    // No handle until the pointer is on the paragraph; none over empty page.
    expect(handle()).toBeNull();
    fireEvent.pointerMove(surface(1), at(100, 300));
    expect(handle()).toBeNull();
    fireEvent.pointerMove(surface(1), at(100, 700));
    expect(handle()).not.toBeNull();

    // A press without a drag moves nothing.
    fireEvent.pointerDown(handle()!, { button: 0, ...at(60, 695), pointerId: 1 });
    fireEvent.pointerUp(handle()!, { pointerId: 1 });
    expect(edits(0).movedObjects).toBeUndefined();
    // Other buttons do not start a drag.
    fireEvent.pointerDown(handle()!, { button: 2, ...at(60, 695), pointerId: 1 });
    fireEvent.pointerMove(handle()!, { ...at(90, 655), pointerId: 1 });
    expect(surface(1).querySelector(".move-ghost")).toBeNull();
    // That pointer went off the paragraph, and the handle with it.
    expect(handle()).toBeNull();
    fireEvent.pointerMove(surface(1), at(100, 700));

    // 30 pt right and 40 pt up: the objects move, nothing is removed or redrawn.
    fireEvent.pointerDown(handle()!, { button: 0, ...at(60, 695), pointerId: 1 });
    fireEvent.pointerMove(handle()!, { ...at(90, 655), pointerId: 1 });
    expect(surface(1).querySelector(".move-ghost")).not.toBeNull();
    fireEvent.pointerUp(handle()!, { pointerId: 1 });
    expect(surface(1).querySelector(".move-ghost")).toBeNull();
    expect(edits(0)).toMatchObject({ movedObjects: [{ indices: [10, 11], dx: near(30), dy: near(-40) }], removedObjects: [], blocks: [] });
    // The page is rendered with the move.
    await waitFor(() =>
      expect(tauriMock.calls("render_page").some((c) => (c.args as { edits: PageEdits | null }).edits?.movedObjects?.length === 1)).toBe(true),
    );

    // Shift keeps the drag straight; a cancelled drag moves nothing.
    fireEvent.pointerDown(handle()!, { button: 0, ...at(90, 655), pointerId: 1 });
    fireEvent.pointerMove(handle()!, { ...at(110, 660), pointerId: 1, shiftKey: true });
    fireEvent.pointerUp(handle()!, { pointerId: 1, shiftKey: true });
    expect(edits(0).movedObjects).toEqual([{ indices: [10, 11], dx: near(50), dy: near(-40) }]);
    fireEvent.pointerDown(handle()!, { button: 0, ...at(110, 655), pointerId: 1 });
    fireEvent.pointerMove(handle()!, { ...at(300, 300), pointerId: 1 });
    fireEvent.pointerCancel(handle()!, { pointerId: 1 });
    fireEvent.pointerUp(handle()!, { pointerId: 1 });
    expect(edits(0).movedObjects).toEqual([{ indices: [10, 11], dx: near(50), dy: near(-40) }]);

    // The overlay is where the paragraph now is, and an edit starts from there.
    const ov = await paraOverlay(1);
    expect(parseFloat(ov.style.left)).toBeCloseTo(122 * scale, 0);
    fireEvent.click(ov);
    await userEvent.type(editor(), "!");
    fireEvent.blur(editor());
    expect(edits(0).blocks[0]).toMatchObject({ x: near(122), baseline: near(660) });
    expect(edits(0).removedObjects).toEqual([10, 11]);
    // The pointer leaving the page takes the handle away.
    fireEvent.pointerLeave(surface(1));
    expect(handle()).toBeNull();
  });

  it("a moved paragraph snaps to its neighbours, with guides and the room around it", async () => {
    const text = [
      pageText({
        paragraphs: [
          paragraph(1, { objectIndices: [1], bounds: { x: 72, y: 100, width: 200, height: 12 }, firstBaseline: 110 }),
          paragraph(2, { objectIndices: [2], bounds: { x: 150, y: 300, width: 200, height: 12 }, firstBaseline: 310 }),
          paragraph(3, { objectIndices: [3], bounds: { x: 150, y: 500, width: 200, height: 12 }, firstBaseline: 510 }),
        ],
        images: [{ objectIndex: 7, bounds: { x: 400, y: 600, width: 100, height: 50 }, rotated: false }],
      }),
    ];
    const { edits } = setup({ text, pages: 1 });
    await paraOverlay(1);
    const scale = parseFloat(surface(1).style.width) / 612;
    const at = (x: number, y: number) => ({ clientX: x * scale, clientY: y * scale });
    const handle = () => surface(1).querySelector<HTMLElement>(".move-handle")!;
    fireEvent.pointerMove(surface(1), at(200, 305));
    // Dragged 76 pt left and 100 up: 2 pt short of the first paragraph's left edge.
    fireEvent.pointerDown(handle(), { button: 0, ...at(140, 305), pointerId: 1 });
    fireEvent.pointerMove(handle(), { ...at(64, 205), pointerId: 1 });
    expect(surface(1).querySelectorAll(".move-guide")).toHaveLength(1);
    const gaps = [...surface(1).querySelectorAll(".move-gap")].map((g) => g.textContent);
    expect(gaps).toEqual(["88.0 pt", "288.0 pt"]);
    // Alt lets go of the edge.
    fireEvent.pointerMove(handle(), { ...at(64, 205), pointerId: 1, altKey: true });
    expect(surface(1).querySelectorAll(".move-guide")).toHaveLength(0);
    fireEvent.pointerMove(handle(), { ...at(64, 205), pointerId: 1 });
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(edits(0).movedObjects).toEqual([{ indices: [2], dx: -78, dy: expect.closeTo(-100, 1) }]);

    // A picture gets its handle when it is picked, and moves the same way.
    fireEvent.pointerLeave(surface(1));
    const capture = surface(1).querySelector<HTMLElement>(".annot-capture")!;
    fireEvent.pointerDown(capture, { button: 0, ...at(450, 620), pointerId: 1 });
    fireEvent.pointerUp(capture, { ...at(450, 620), pointerId: 1 });
    await waitFor(() => expect(surface(1).querySelector(".ov-image")).not.toBeNull());
    fireEvent.pointerDown(handle(), { button: 0, ...at(390, 600), pointerId: 1 });
    fireEvent.pointerMove(handle(), { ...at(390, 640), pointerId: 1, altKey: true });
    fireEvent.pointerUp(handle(), { pointerId: 1, altKey: true });
    expect(edits(0).movedObjects).toContainEqual({ indices: [7], dx: 0, dy: expect.closeTo(40, 1) });
  });

  it("Delete key removes the selected block; Escape clears the selection and keeps the tool", async () => {
    const { edits, tool } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), "!");
    fireEvent.blur(editor());
    fireEvent.pointerDown(surface(1).querySelector(".ov-block")!, { button: 0, pointerId: 1 });
    press({ key: "Delete" });
    expect(edits(0).blocks).toEqual([]);
    press({ key: "t" });
    expect(tool.current).toBe("text");
    press({ key: "Escape" }); // Esc closes things; it never changes the tool
    expect(tool.current).toBe("text");
  });

  it("watermark text: delete here, or remove on all pages", async () => {
    const { edits, onRemoveEverywhere, docId } = setup();
    await waitFor(() => expect(surface(1).querySelector(".ov-loose")).not.toBeNull());
    fireEvent.click(surface(1).querySelector(".ov-loose")!);
    expect(screen.getByRole("heading", { name: "Watermark" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Delete from all pages" }));
    // Straight to the removal, no dialog: the picked object goes with the matches.
    expect(onRemoveEverywhere).toHaveBeenCalledWith("DRAFT", docId, { pageId: expect.any(String), objectIndex: 5 });
    expect(screen.queryByRole("heading", { name: "Watermark" })).toBeNull();
    fireEvent.click(surface(1).querySelector(".ov-loose")!);
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(edits(0).removedObjects).toEqual([5]);
    expect(surface(1).querySelector(".ov-loose")).toBeNull();
  });

  it("deleting a selected paragraph, then restoring the page", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    press({ key: "Delete" });
    expect(edits(0).removedObjects).toEqual([10, 11]);
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Document tools" })).getByRole("button", { name: "Restore page 1" }));
    expect(edits(0).removedObjects).toEqual([]);
  });

  it("Watermark button", async () => {
    const { onWatermark } = setup();
    await userEvent.click(screen.getByRole("button", { name: /Watermark/ }));
    expect(onWatermark).toHaveBeenCalled();
  });
});

describe("DocumentView: text extraction failure", () => {
  it("shows the error on the page and retries", async () => {
    let fail = true;
    setup({
      extract: (a) => {
        if (fail) throw "Text layer is damaged";
        return TEXT[a.pageIndex as number];
      },
    });
    expect(await within(surface(1)).findByText("Couldn't read text on this page")).toBeInTheDocument();
    expect(within(surface(1)).getByText("Text layer is damaged")).toBeInTheDocument();
    fail = false;
    await userEvent.click(within(surface(1)).getByRole("button", { name: "Retry" }));
    expect(await paraOverlay(1)).toBeTruthy();
    expect(within(surface(1)).queryByText(/Couldn't read text/)).not.toBeInTheDocument();
  });
});

describe("DocumentView: paragraph across a page break", () => {
  async function linkParagraphs() {
    const s = setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Paragraph" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Link to previous page…" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Link to next page…" }));
    expect(screen.getByText(/Click where this text continues on page 2/)).toBeInTheDocument();
    const target = await paraOverlay(2);
    expect(target).toHaveAttribute("data-tip", "Link");
    fireEvent.click(target);
    expect(await screen.findByRole("heading", { name: "Linked paragraph (pages 1–2)" })).toBeInTheDocument();
    return s;
  }

  it("links two halves, edits them as one and applies to both pages", async () => {
    const { edits, state } = await linkParagraphs();
    const ta = screen.getByRole("textbox", { name: "Paragraph text" });
    expect(ta).toHaveValue("Bottom of page one top of page two");
    await userEvent.type(ta, " more");
    const apply = screen.getByRole("button", { name: "Link and apply" });
    await waitFor(() => expect(apply).toBeEnabled());
    await userEvent.click(apply);

    expect(state.ws.links).toHaveLength(1);
    expect(edits(0).removedObjects).toEqual([10, 11]);
    expect(edits(1).removedObjects).toEqual([20]);
    expect(edits(0).blocks[0].text).toBe("Bottom of page one top of page two more");
    // The first half is selected and shown as linked.
    expect(screen.getByRole("heading", { name: "Linked paragraph (pages 1–2)" })).toBeInTheDocument();

    // Restyle re-flows both halves.
    await userEvent.click(screen.getByRole("button", { name: "Align center" }));
    await waitFor(() => expect(edits(1).removedObjects).toEqual([20]));
    expect(edits(0).blocks[0].align).toBe("center");

    // Unlink keeps the text boxes but drops the link.
    await userEvent.click(screen.getByRole("button", { name: "Unlink" }));
    expect(state.ws.links).toEqual([]);
    expect(edits(0).blocks).toHaveLength(1);
  });

  it("deleting a linked half removes both halves", async () => {
    const { edits, state } = await linkParagraphs();
    await waitFor(() => expect(screen.getByRole("button", { name: "Link and apply" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Link and apply" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete paragraph" }));
    expect(state.ws.links).toEqual([]);
    expect(edits(0).blocks).toEqual([]);
  });

  it("cancel leaves the page untouched", async () => {
    const { edits } = await linkParagraphs();
    await userEvent.click(within(document.querySelector<HTMLElement>(".link-editor")!).getByRole("button", { name: "Cancel" }));
    expect(edits(0)).toEqual({ removedObjects: [], removedAnnots: [], blocks: [] });
  });

  it("the pick can be cancelled from the banner or by clicking elsewhere", async () => {
    setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Link to next page…" }));
    // An info toast while picking, with Cancel.
    expect(screen.getByRole("status")).toHaveTextContent("Click where this text continues on page 2");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText(/Click where this text continues on page 2/)).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Link to next page…" }));
    press({ key: "Escape" });
    await waitFor(() => expect(screen.queryByText(/Click where this text continues on page 2/)).not.toBeInTheDocument());
  });

  it("re-flow that does not fit is refused with a message", async () => {
    let lines = 1;
    const s = setup({ layoutLines: () => lines });
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Link to next page…" }));
    fireEvent.click(await paraOverlay(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Link and apply" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Link and apply" }));
    lines = 500;
    const size = screen.getByLabelText("Size");
    await userEvent.clear(size);
    await userEvent.type(size, "40");
    await act(async () => fireEvent.blur(size));
    await waitFor(() => expect(toastText()).toMatch(/^Text doesn't fit\d+ lines too long for page 2$/));
    expect(s.state.ws.links).toHaveLength(1);
  });
});

describe("DocumentView: comments in read view", () => {
  afterEach(() => {
    clearAnnotCache();
    clearCharCache();
  });

  /** Page 1 is 612 pt wide in a 900 px view with 24 px padding. */
  const SCALE = (900 - 48) / 612;
  const capture = (n = 1) => surface(n).querySelector<HTMLElement>(".annot-capture")!;
  const pointAt = (x: number, y: number) => ({ clientX: x * SCALE, clientY: y * SCALE, pointerId: 1 });
  const drag = (from: [number, number], to: [number, number]) => {
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(...from) });
    fireEvent.pointerMove(capture(), pointAt(...to));
    fireEvent.pointerUp(capture(), { pointerId: 1 });
  };
  const HELLO: TextChars = {
    codes: [..."Hello world"].map((c) => c.charCodeAt(0)),
    boxes: [..."Hello world"].flatMap((_, i) => [72 + i * 10, 100, 10, 12]),
  };
  const charsLoaded = async () => {
    await waitFor(() => expect(tauriMock.calls("text_chars")).toHaveLength(1));
    await act(async () => {});
  };

  it("adds a note: click with the Note tool, type, Save; clicking elsewhere places the next one there", async () => {
    act(() => saveAuthor("Linh"));
    const s = setup({ mode: "read", pages: 1, tool: "note" });
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(110, 210) });
    const box = screen.getByRole("textbox", { name: "Comment text" });
    expect(box).toHaveFocus();
    await userEvent.type(box, "Check this");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => {});
    const [note] = s.edits(0).annotations!;
    expect(note).toMatchObject({ kind: "note", contents: "Check this", color: DEFAULT_ANNOT_STYLE.note, opacity: 1 });
    expect(note.kind === "note" && note.x).toBeCloseTo(100, 0);
    expect(note.kind === "note" && note.y).toBeCloseTo(200, 0);
    expect(note.id).toMatch(/^nova-note-/);
    // The name from Settings › Comments.
    expect(note.author).toBe("Linh");
    expect(note.date).toMatch(/^D:\d{14}[+-]\d{2}'\d{2}'$/);
    // Saved and closed.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(s.edits(0).annotations).toHaveLength(1);

    // A new note, then a click elsewhere: the typed text is kept, and a new note
    // opens where the click was (like Add text).
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(300, 300) });
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "Second");
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(400, 400) });
    await act(async () => {});
    expect(s.edits(0).annotations!.map((a) => a.contents)).toEqual(["Check this", "Second"]);
    expect(screen.getByRole("dialog", { name: "New note" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Comment text" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Comment text" })).toHaveFocus();

    // An empty new note is dropped when the next click places another.
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(300, 500) });
    await act(async () => {});
    expect(screen.getAllByRole("dialog", { name: "New note" })).toHaveLength(1);
    expect(s.edits(0).annotations).toHaveLength(2);
    press({ key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(s.edits(0).annotations).toHaveLength(2);

    // Esc drops a note being written.
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(300, 300) });
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "x");
    press({ key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "New note" })).toBeNull();
    await act(async () => {});
    expect(s.edits(0).annotations).toHaveLength(2);
  });

  it("new comments never re-render the page view; thumbnails show them", async () => {
    const s = setup({ mode: "read", pages: 1, tool: "ink" });
    await screen.findByAltText("Page 1");
    const views = () => tauriMock.calls("render_page").filter((c) => (c.args as { format: string }).format === "png").length;
    const before = views();
    drag([100, 100], [150, 120]);
    expect(s.edits(0).annotations).toEqual([expect.objectContaining({ kind: "ink", width: 2 })]);
    await waitFor(() =>
      expect(
        tauriMock
          .calls("render_page")
          .map((c) => c.args as { format: string; edits: PageEdits | null })
          .some((a) => a.format === "jpeg" && a.edits?.annotations?.length === 1),
      ).toBe(true),
    );
    expect(views()).toBe(before);
  });

  it("edits a comment in the file in place, and deletes it with its popup and replies", async () => {
    const annots = { 0: [annotInfo(0, { popup: 1 }), annotInfo(2, { inReplyTo: 0, contents: "A reply" }), annotInfo(3)] };
    const s = setup({ mode: "read", pages: 1, annots });
    await userEvent.click(await screen.findByTestId("file-annot-0"));
    const box = screen.getByRole("textbox", { name: "Comment text" });
    expect(screen.getByRole("list", { name: "Replies" })).toHaveTextContent("A reply");
    await userEvent.type(box, " (edited)");
    fireEvent.blur(box);
    expect(s.edits(0).changedAnnots).toEqual([{ index: 0, contents: "Comment 0 (edited)", date: expect.stringMatching(/^D:/) }]);
    // Typing again replaces the change rather than adding another.
    await userEvent.type(box, "!");
    fireEvent.blur(box);
    expect(s.edits(0).changedAnnots).toEqual([expect.objectContaining({ contents: "Comment 0 (edited)!" })]);

    act(() => box.blur());
    press({ key: "Delete" });
    expect(s.edits(0).removedAnnots).toEqual([0, 1, 2]);
    expect(s.edits(0).changedAnnots).toEqual([]);
    expect(screen.queryByTestId("file-annot-0")).toBeNull();
    expect(screen.getByTestId("file-annot-3")).toBeInTheDocument();
  });

  it("with the Note tool on, notes reopen for editing, drag to move and nudge with the arrow keys", async () => {
    const s = setup({
      mode: "read",
      pages: 1,
      tool: "note",
      edits: { 0: { ...EMPTY_EDITS, annotations: [newNote("n1")] } },
      annots: { 0: [annotInfo(0)] },
    });
    // Clicking a note opens it instead of placing another one.
    await userEvent.click(screen.getByTestId("annot-n1"));
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "Edited");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(s.edits(0).annotations).toEqual([expect.objectContaining({ id: "n1", contents: "Edited" })]);
    expect(screen.queryByRole("dialog")).toBeNull();

    // Drag the new note (its corner is at 50, 60).
    const hit = screen.getByTestId("annot-n1");
    fireEvent.pointerDown(hit, { button: 0, ...pointAt(55, 65) });
    fireEvent.pointerMove(hit, pointAt(155, 165));
    fireEvent.pointerUp(hit, pointAt(155, 165));
    const n1 = s.edits(0).annotations![0] as NewAnnot & { kind: "note" };
    expect(n1.x).toBeCloseTo(150, 1);
    expect(n1.y).toBeCloseTo(160, 1);

    // Drag the note in the file (at 100, 100): moved in place, left out of the page render.
    const fileHit = await screen.findByTestId("file-annot-0");
    fireEvent.pointerDown(fileHit, { button: 0, ...pointAt(105, 105) });
    fireEvent.pointerMove(fileHit, pointAt(305, 405));
    fireEvent.pointerUp(fileHit, pointAt(305, 405));
    const [change] = s.edits(0).changedAnnots!;
    expect(change.index).toBe(0);
    expect(change.contents).toBeUndefined();
    expect(change.at!.x).toBeCloseTo(300, 1);
    expect(change.at!.y).toBeCloseTo(400, 1);
    await waitFor(() =>
      expect(
        tauriMock
          .calls("render_page")
          .map((c) => c.args as { format: string; edits: PageEdits | null })
          .some((a) => a.format === "png" && a.edits?.removedAnnots.includes(0)),
      ).toBe(true),
    );

    // Editing its text keeps the move; the arrow keys nudge it (Shift: 10 pt).
    await userEvent.click(screen.getByTestId("file-annot-0"));
    const box = screen.getByRole("textbox", { name: "Comment text" });
    await userEvent.type(box, "!");
    act(() => box.blur());
    expect(s.edits(0).changedAnnots).toEqual([
      expect.objectContaining({ index: 0, contents: "Comment 0!", at: change.at }),
    ]);
    press({ key: "ArrowRight" });
    press({ key: "ArrowDown", shiftKey: true });
    const nudged = s.edits(0).changedAnnots![0];
    expect(nudged.at!.x).toBeCloseTo(change.at!.x + 1, 1);
    expect(nudged.at!.y).toBeCloseTo(change.at!.y + 10, 1);
    expect(nudged.contents).toBe("Comment 0!");
  });

  it("drawings drag to move and nudge with the arrow keys, like notes", async () => {
    const ink = { strokes: [[{ x: 102, y: 104 }, { x: 118, y: 110 }]], width: 2, opacity: 1 };
    const s = setup({
      mode: "read",
      pages: 1,
      tool: "pointer",
      edits: { 0: { ...EMPTY_EDITS, annotations: [newInk("i1")] } },
      annots: { 0: [annotInfo(0, { subtype: "Ink", ink })] },
    });
    // The new drawing: points (10, 10) to (30, 20), its bounds from (9, 9).
    const hit = screen.getByTestId("annot-i1");
    fireEvent.pointerDown(hit, { button: 0, ...pointAt(20, 15) });
    fireEvent.pointerMove(hit, pointAt(120, 115));
    fireEvent.pointerUp(hit, pointAt(120, 115));
    const i1 = () => s.edits(0).annotations![0] as NewAnnot & { kind: "ink" };
    expect(i1().strokes[0][0].x).toBeCloseTo(110, 1);
    expect(i1().strokes[0][0].y).toBeCloseTo(110, 1);
    await userEvent.click(screen.getByTestId("annot-i1"));
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    press({ key: "ArrowLeft", shiftKey: true });
    expect(i1().strokes[0][0].x).toBeCloseTo(100, 1);

    // The drawing in the file (rect at 100, 100) moves by its rect and nudges too.
    const fileHit = await screen.findByTestId("file-annot-0");
    fireEvent.pointerDown(fileHit, { button: 0, ...pointAt(105, 105) });
    fireEvent.pointerMove(fileHit, pointAt(305, 405));
    fireEvent.pointerUp(fileHit, pointAt(305, 405));
    const [change] = s.edits(0).changedAnnots!;
    expect(change.index).toBe(0);
    expect(change.at!.x).toBeCloseTo(300, 1);
    await userEvent.click(screen.getByTestId("file-annot-0"));
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    press({ key: "ArrowUp" });
    expect(s.edits(0).changedAnnots![0].at!.y).toBeCloseTo(change.at!.y - 1, 1);
  });

  it("arrow keys leave markup alone, and do nothing with no comment open", async () => {
    const edits = { 0: { ...EMPTY_EDITS, annotations: [newHighlight("h1")] } };
    const s = setup({ mode: "read", pages: 1, edits });
    press({ key: "ArrowLeft" });
    await userEvent.click(screen.getByTestId("annot-h1"));
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    press({ key: "ArrowLeft" });
    expect(s.edits(0).annotations).toEqual([newHighlight("h1")]);
  });

  it("edits and deletes a new comment from its card", async () => {
    const s = setup({ mode: "read", pages: 1, edits: { 0: { ...EMPTY_EDITS, annotations: [newHighlight("h1")] } } });
    await userEvent.click(screen.getByTestId("annot-h1"));
    const box = screen.getByRole("textbox", { name: "Comment text" });
    await userEvent.type(box, "Key point");
    fireEvent.blur(box);
    expect(s.edits(0).annotations![0]).toMatchObject({ id: "h1", contents: "Key point" });
    await userEvent.click(screen.getByRole("button", { name: "Delete comment" }));
    expect(s.edits(0).annotations).toEqual([]);
  });

  it("selects text to copy or highlight; Esc steps back to the hand", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const s = setup({ mode: "read", pages: 1, tool: "pointer", chars: { 0: HELLO } });
    await charsLoaded();
    drag([75, 105], [115, 105]);
    expect(screen.getByRole("toolbar", { name: "Selected text" })).toBeInTheDocument();
    press({ key: "c", ctrlKey: true });
    expect(writeText).toHaveBeenCalledWith("Hello");
    await waitFor(() => expect(toastText()).toBe("Text copied"));

    press({ key: "Escape" });
    expect(screen.queryByRole("toolbar", { name: "Selected text" })).toBeNull();

    // Again, and highlight it this time.
    drag([75, 105], [115, 105]);
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Selected text" })).getByRole("button", { name: /Highlight/ }));
    expect(s.edits(0).annotations).toEqual([
      expect.objectContaining({ kind: "highlight", rects: [{ x: 72, y: 100, width: 50, height: 12 }] }),
    ]);
    expect(screen.getByRole("dialog", { name: "Highlight" })).toBeInTheDocument();
    press({ key: "Escape" }); // closes the card
    expect(screen.queryByRole("dialog")).toBeNull();
    press({ key: "Escape" }); // nothing else open: the tool stays
    expect(s.tool.current).toBe("pointer");
  });

  it("a press anywhere lets go of selected text, and the press still does its own thing", async () => {
    setup({ mode: "edit", pages: 1, tool: "pointer", chars: { 0: HELLO } });
    await paraOverlay(1);
    await charsLoaded();
    const bar = () => screen.queryByRole("toolbar", { name: "Selected text" });
    drag([75, 105], [115, 105]);
    expect(bar()).toBeInTheDocument();
    // On a paragraph: the selection goes and the paragraph opens.
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(200, 705) });
    fireEvent.pointerUp(capture(), { pointerId: 1 });
    expect(bar()).toBeNull();
    expect(editor()).toHaveValue("Bottom of page one");
    press({ key: "Escape" });

    // On white space of the page, and off the pages: the selection goes.
    drag([75, 105], [115, 105]);
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(300, 400) });
    fireEvent.pointerUp(capture(), { pointerId: 1 });
    expect(bar()).toBeNull();
    drag([75, 105], [115, 105]);
    fireEvent.pointerDown(document.body);
    expect(bar()).toBeNull();
    // Its own buttons keep it.
    drag([75, 105], [115, 105]);
    fireEvent.pointerDown(within(bar()!).getByRole("button", { name: "Copy" }));
    expect(bar()).toBeInTheDocument();
  });

  it("a press in the document off the typing box ends the typing and saves it; the press still picks what it hits", async () => {
    const s = setup({ mode: "edit", pages: 1, tool: "pointer", edits: { 0: { ...EMPTY_EDITS, blocks: [block("b1", { x: 100, baseline: 200 })] } } });
    await paraOverlay(1);
    await charsLoaded();
    const open = () => {
      fireEvent.pointerDown(capture(), { button: 0, ...pointAt(200, 705) });
      fireEvent.pointerUp(capture(), { pointerId: 1 });
      act(() => editor().focus());
    };
    // A press inside the typing box keeps it open.
    open();
    fireEvent.pointerDown(editor());
    expect(editor()).toHaveFocus();
    // White space: the typing ends, the text is kept.
    fireEvent.change(editor(), { target: { value: "Changed once" } });
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(300, 400) });
    // Gone in one step: no outline around the saved box while the button is down.
    expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
    expect(surface(1).querySelector(".ov-block.selected")).toBeNull();
    fireEvent.pointerUp(capture(), { pointerId: 1 });
    expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
    expect(s.edits(0).blocks.map((b) => b.text)).toContain("Changed once");
    // Typing in a text box, then a press on another one: the typing ends and the
    // other box is picked.
    fireEvent.doubleClick(surface(1).querySelectorAll<HTMLElement>(".ov-block")[0]);
    act(() => editor().focus());
    expect(surface(1).querySelectorAll(".ov-block")).toHaveLength(1);
    fireEvent.pointerDown(surface(1).querySelector<HTMLElement>(".ov-block")!, { button: 0, pointerId: 1 });
    expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
    expect(surface(1).querySelector(".ov-block.selected")).not.toBeNull();
  });

  it("one thing is picked at a time: a press elsewhere lets go of a comment or a text box", async () => {
    setup({
      mode: "edit",
      pages: 1,
      tool: "pointer",
      edits: { 0: { ...EMPTY_EDITS, annotations: [newNote("n1")], blocks: [block("b1", { x: 100, baseline: 200 })] } },
    });
    await waitFor(() => expect(surface(1).querySelector(".ov-block")).not.toBeNull());
    const card = () => screen.queryByRole("dialog", { name: "Note" });
    const box = () => surface(1).querySelector<HTMLElement>(".ov-block")!;
    const picked = () => surface(1).querySelector(".ov-block.selected");
    // An open comment, then a press on a text box: the card closes, the box is picked.
    await userEvent.click(screen.getByTestId("annot-n1"));
    expect(card()).toBeInTheDocument();
    fireEvent.pointerDown(box(), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(box(), { pointerId: 1 });
    expect(card()).toBeNull();
    expect(picked()).not.toBeNull();
    // A picked box, then a press on a comment: the box lets go, the card opens.
    await userEvent.click(screen.getByTestId("annot-n1"));
    expect(card()).toBeInTheDocument();
    expect(picked()).toBeNull();
    // Its own card keeps it open; a press outside the document closes it.
    fireEvent.pointerDown(within(card()!).getByRole("textbox", { name: "Comment text" }));
    expect(card()).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(card()).toBeNull();
    // A picked box stays picked for presses outside the document (the Inspector
    // changes it), and lets go on a press in the document off the pages.
    fireEvent.pointerDown(box(), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(box(), { pointerId: 1 });
    fireEvent.pointerDown(document.body);
    expect(picked()).not.toBeNull();
    fireEvent.pointerDown(document.querySelector<HTMLElement>(".doc-scroll")!);
    expect(picked()).toBeNull();
  });

  it("copy failures are reported", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
    });
    setup({ mode: "read", pages: 1, tool: "pointer", chars: { 0: HELLO } });
    await charsLoaded();
    drag([75, 105], [95, 105]);
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(toastText()).toBe("Couldn't copy textdenied"));
  });

  it("clicking the page with the hand closes a card", async () => {
    setup({ mode: "read", pages: 1, edits: { 0: { ...EMPTY_EDITS, annotations: [newNote("n1")] } } });
    await userEvent.click(screen.getByTestId("annot-n1"));
    expect(screen.getByRole("dialog", { name: "Note" })).toBeInTheDocument();
    fireEvent.click(surface(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the Comments tab lists comments and opens one", async () => {
    const s = setup({ mode: "read", pages: 3, tool: "ink", annots: { 2: [annotInfo(0, { contents: "On page three" })] } });
    const strip = screen.getByRole("complementary", { name: "Pages" });
    await userEvent.click(within(strip).getByRole("button", { name: "Comments" }));
    await userEvent.click(await screen.findByRole("button", { name: /On page three/ }));
    // Draw keeps working with comments: the card opens, the tool stays.
    expect(s.tool.current).toBe("ink");
    expect(await screen.findByRole("dialog", { name: "Note" })).toBeInTheDocument();
    expect(document.querySelector<HTMLElement>(".doc-scroll")!.scrollTop).toBeGreaterThan(1000);
    // The author field moved to Settings › Comments.
    expect(screen.queryByRole("textbox", { name: "Your name on new comments" })).toBeNull();
  });

  it("switching to Add text saves a note being written and shows comments dimmed; with Add text the Comments tab only scrolls to a comment", async () => {
    const s = setup({ mode: "read", pages: 1, tool: "note" });
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(100, 100) });
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "Half-written");
    await s.useTool("text");
    expect(s.edits(0).annotations).toEqual([expect.objectContaining({ kind: "note", contents: "Half-written" })]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(surface(1).querySelector(".annot-layer.dim [data-kind=note]")).not.toBeNull();
    expect(surface(1).querySelector(".annot-capture")).toBeNull();
    // With Add text, opening a comment from the Comments tab only scrolls to it:
    // the tool stays, and Add text doesn't open comments.
    const strip = screen.getByRole("complementary", { name: "Pages" });
    await userEvent.click(within(strip).getByRole("button", { name: "Comments" }));
    await userEvent.click(await screen.findByRole("button", { name: /Half-written/ }));
    expect(s.tool.current).toBe("text");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Read's Pointer selects text and opens comments; it never loads page text, and a click on a paragraph opens nothing", async () => {
    setup({ mode: "read", pages: 1, tool: "pointer", chars: { 0: HELLO }, edits: { 0: { ...EMPTY_EDITS, annotations: [newNote("n1")] } } });
    await charsLoaded();
    expect(tauriMock.calls("extract_page")).toHaveLength(0);
    expect(document.querySelector(".ov-para, .edit-layer")).toBeNull();
    // Where page one's last paragraph is (Edit would open it): nothing opens.
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(200, 705) });
    fireEvent.pointerUp(capture(), { pointerId: 1 });
    expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
    // A drag selects text; its bar copies and highlights.
    drag([75, 105], [115, 105]);
    const bar = screen.getByRole("toolbar", { name: "Selected text" });
    expect(within(bar).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Copy", "Highlight"]);
    await userEvent.click(screen.getByTestId("annot-n1"));
    expect(screen.getByRole("dialog", { name: "Note" })).toBeInTheDocument();
    expect(tauriMock.calls("extract_page")).toHaveLength(0);
  });

  it("Edit's Pointer selects text, but its bar only copies: Edit adds no comments", async () => {
    setup({ mode: "edit", pages: 1, tool: "pointer", chars: { 0: HELLO } });
    await paraOverlay(1);
    await charsLoaded();
    drag([75, 105], [115, 105]);
    const bar = screen.getByRole("toolbar", { name: "Selected text" });
    expect(within(bar).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Copy"]);
  });

  it("switching to Edit saves a note being written", async () => {
    const s = setup({ mode: "read", pages: 1, tool: "note" });
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(100, 100) });
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "Half-written");
    await s.switchMode("edit");
    expect(s.edits(0).annotations).toEqual([expect.objectContaining({ kind: "note", contents: "Half-written" })]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect([s.mode.current, s.tool.current]).toEqual(["edit", "pointer"]);
  });

  it("warns when an edited paragraph sits under a highlight", async () => {
    const hl = newHighlight("h1", { rects: [{ x: 80, y: 695, width: 50, height: 12 }] });
    setup({ edits: { 0: { ...EMPTY_EDITS, annotations: [hl] } } });
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), " (revised)");
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });
    expect(toastText()).toBe("Highlight kept in place");
  });
});

describe("DocumentView: find in document", () => {
  /** One 10×12 pt box per character on one line, starting at (50, y). */
  const line = (text: string, y: number): TextChars => ({
    codes: [...text].map((ch) => ch.charCodeAt(0)),
    boxes: [...text].flatMap((_, i) => [50 + i * 10, y, 10, 12]),
  });
  const findBox = () => screen.getByRole("textbox", { name: "Find in document" });
  const findStatus = () => document.querySelector(".find-status")!;
  const hits = (n: number) => surface(n).querySelectorAll(".find-hit");
  const type = async (text: string) => {
    fireEvent.change(findBox(), { target: { value: text } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, FIND_DELAY_MS + 20));
    });
  };

  it("marks every match, shows the count, and steps through them with wrap-around", async () => {
    // A drawing tool: no Pointer reading characters for its I-beam, so the
    // count below is Find's own.
    const { onFindClose } = setup({
      tool: "ink",
      pages: 3,
      find: true,
      chars: { 0: line("soil and soil", 100), 2: line("more soil", 300) },
    });
    expect(findBox()).toHaveFocus();
    await type("Soil");
    await waitFor(() => expect(findStatus()).toHaveTextContent("1 of 3"));
    expect(hits(1)).toHaveLength(2);
    expect(surface(1).querySelectorAll(".find-hit.active")).toHaveLength(1);
    // Each page was read once, straight from the worker.
    expect(tauriMock.calls("text_chars")).toHaveLength(3);

    fireEvent.keyDown(findBox(), { key: "Enter" });
    expect(findStatus()).toHaveTextContent("2 of 3");
    await userEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(findStatus()).toHaveTextContent("3 of 3");
    // The third match is on page 3: the view scrolled there.
    const scroll = document.querySelector<HTMLElement>(".doc-scroll")!;
    expect(scroll.scrollTop).toBeGreaterThan(0);
    fireEvent.keyDown(findBox(), { key: "Enter" });
    expect(findStatus()).toHaveTextContent("1 of 3");
    fireEvent.keyDown(findBox(), { key: "Enter", shiftKey: true });
    expect(findStatus()).toHaveTextContent("3 of 3");

    fireEvent.keyDown(findBox(), { key: "Escape" });
    expect(onFindClose).toHaveBeenCalledTimes(1);
  });

  it("no match, then an emptied box clears the marks", async () => {
    setup({ mode: "read", pages: 2, find: true, chars: { 0: line("soil", 100) } });
    await type("soil");
    await waitFor(() => expect(hits(1)).toHaveLength(1));
    await type("granite");
    await waitFor(() => expect(findStatus()).toHaveTextContent("No results"));
    expect(hits(1)).toHaveLength(0);
    // Stepping with nothing found does nothing.
    fireEvent.keyDown(findBox(), { key: "Enter" });
    expect(findStatus()).toHaveTextContent("No results");
    await type("");
    expect(findStatus()).toHaveTextContent("");
  });

  it("a new query replaces a search that has not started yet", async () => {
    setup({ tool: "ink", pages: 1, find: true, chars: { 0: line("soil", 100) } });
    fireEvent.change(findBox(), { target: { value: "so" } });
    await type("soil");
    await waitFor(() => expect(findStatus()).toHaveTextContent("1 of 1"));
    expect(tauriMock.calls("text_chars")).toHaveLength(1);
  });

  it("works with every tool, Edit text included", () => {
    setup({ mode: "edit", find: true });
    expect(screen.getByRole("textbox", { name: "Find in document" })).toBeInTheDocument();
  });
});

describe("DocumentView: form fields", () => {
  afterEach(() => clearFieldCache());
  const FIELDS = { 0: [fieldInfo(1, { name: "name", value: "Old" }), fieldInfo(2, { name: "agree", kind: "checkbox" })] };
  const viewRenders = () =>
    tauriMock.calls("render_page").map((c) => c.args as { pageIndex: number; priority: string; edits: PageEdits | null });

  it("are filled in with the Pointer in Read; typing is one undo step and never re-renders the page", async () => {
    const user = userEvent.setup();
    const { edits } = setup({ mode: "read", fields: FIELDS });
    const name = (await screen.findByLabelText("name")) as HTMLInputElement;
    await waitFor(() => expect(viewRenders().some((r) => r.priority === "view" && r.pageIndex === 0)).toBe(true));
    const pageViews = () => viewRenders().filter((r) => r.priority === "view" && r.pageIndex === 0);
    const before = pageViews().length;
    await user.clear(name);
    await user.type(name, "Linh");
    expect(edits(0).fields).toEqual([{ index: 1, text: "Linh" }]);
    await user.click(screen.getByRole("checkbox", { name: "agree" }));
    expect(edits(0).fields).toEqual([{ index: 1, text: "Linh" }, { index: 2, checked: true }]);
    // The page view was not rendered again: the form layer draws what was filled in.
    expect(pageViews()).toHaveLength(before);
    expect(pageViews().every((r) => !r.edits?.fields)).toBe(true);
    // The filmstrip's thumbnail does carry the values, as a save does.
    await waitFor(() => expect(viewRenders().some((r) => r.priority === "thumb" && r.edits?.fields?.length === 2)).toBe(true));
    // Undo: the tick, then everything typed.
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(edits(0).fields).toEqual([{ index: 1, text: "Linh" }]);
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    expect(edits(0).fields).toBeUndefined();
    expect((screen.getByLabelText("name") as HTMLInputElement).value).toBe("Old");
  });

  it("take presses with the Pointer only: a comment tool or Add text leaves them alone", async () => {
    const { useTool } = setup({ mode: "read", fields: FIELDS });
    await screen.findByLabelText("name");
    const layer = () => surface(1).querySelector(".form-layer")!;
    expect(layer().className).toContain("active");
    useTool("highlight");
    expect(layer().className).not.toContain("active");
    useTool("pointer");
    expect(layer().className).toContain("active");
    useTool("text");
    expect(layer().className).not.toContain("active");
    // The Pointer in Edit fills them in too.
    useTool("pointer");
    expect(layer().className).toContain("active");
  });

  it("a document without a form is asked once and gets no layer", async () => {
    setup({ mode: "read" });
    await screen.findByAltText("Page 1");
    await waitFor(() => expect(tauriMock.calls("list_fields").length).toBeGreaterThan(0));
    expect(document.querySelector(".form-layer")).toBeNull();
  });
});
