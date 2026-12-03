import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useMemo, useReducer, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FIND_DELAY_MS, DocumentView } from "./DocumentView";
import { type Workspace, initialHistory, reducer } from "../state/workspace";
import type { AnnotInfo, LooseText, NewAnnot, Outline, PageEdits, PageText, TextChars } from "../lib/types";
import { EMPTY_EDITS } from "../lib/types";
import { DEFAULT_ANNOT_STYLE, type ReadTool } from "./AnnotationLayer";
import { clearAnnotCache, loadAuthor, saveAuthor } from "../lib/annotations";
import type { ZoomPref } from "../lib/prefs";
import { clearCharCache } from "../lib/textSelect";
import { tauriMock } from "../test/tauri";
import { JPEG_BYTES, annotInfo, doc, newHighlight, newNote, outlineItem, page, pageText, paragraph } from "../test/fixtures";

// jsdom has no layout: give the scroll area a real size so pages get a sensible scale.
const sizeProps = ["clientWidth", "clientHeight"] as const;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 2000 });
});
afterAll(() => {
  for (const p of sizeProps) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[p];
});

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
  mode?: "read" | "edit";
  text?: PageText[];
  layoutLines?: (args: { text: string; hScale?: number }) => number;
  extract?: (args: Record<string, unknown>) => unknown;
  /** A plain document of this many pages instead of the two-page default. */
  pages?: number;
  /** Comments in the file, per page index. */
  annots?: Record<number, AnnotInfo[]>;
  chars?: Record<number, TextChars>;
  tool?: ReadTool;
  /** Edits the pages start with, per page index. */
  edits?: Record<number, PageEdits>;
  /** The document's bookmarks. */
  outline?: Outline;
  /** Find in document is open. */
  find?: boolean;
  /** Settings: the zoom the view opens at, and whether the thumbnail strip starts shown. */
  zoom?: ZoomPref;
  strip?: boolean;
}

function setup(opts: Opts = {}) {
  const docId = docCounter++;
  const notify = vi.fn();
  const onExitEdit = vi.fn();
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
  tauriMock.handle("text_chars", (a) => opts.chars?.[a.pageIndex as number] ?? { codes: [], boxes: [] });
  tauriMock.handle("get_outline", () => opts.outline ?? { items: [], truncated: false });
  const tool: { current: ReadTool } = { current: opts.tool ?? "hand" };
  tauriMock.handle("extract_page", opts.extract ?? ((a) => (opts.text ?? TEXT)[a.pageIndex as number]));
  tauriMock.handle("layout_text", (a) => {
    const args = a.args as { text: string; hScale?: number };
    const n = opts.layoutLines?.(args) ?? 1;
    return { lineStarts: Array.from({ length: n }, (_, i) => Math.min(i * 5, Math.max(0, args.text.length - 1))) };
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
    const [readTool, setReadTool] = useState<ReadTool>(opts.tool ?? "hand");
    tool.current = readTool;
    setTool = setReadTool;
    const [mode, setMode] = useState(opts.mode ?? "edit");
    setModeOut = setMode;
    const docs = useMemo(() => new Map([[docId, doc(docId, opts.pages ?? 2)]]), []);
    const [author, setAuthor] = useState(loadAuthor);
    return (
      <DocumentView
        pages={h.present.pages}
        docs={docs}
        links={h.present.links}
        watermark={null}
        fonts={["Helvetica", "Times"]}
        mode={mode}
        initialPageId="A"
        onCurrentPage={() => {}}
        onChangeEdits={(updates, links) => dispatch({ type: "setEdits", updates, links })}
        onExitEdit={onExitEdit}
        onRemoveEverywhere={onRemoveEverywhere}
        onWatermark={onWatermark}
        findRequest={opts.find ? findRequest : 0}
        onFindClose={onFindClose}
        notify={notify}
        readTool={readTool}
        annotStyle={DEFAULT_ANNOT_STYLE}
        onReadTool={setReadTool}
        author={author}
        onAuthor={(name) => {
          setAuthor(name);
          saveAuthor(name);
        }}
        zoomPref={opts.zoom ?? "width"}
        showStrip={opts.strip ?? true}
      />
    );
  }
  let setTool: (t: ReadTool) => void = () => {};
  let setModeOut: (m: "read" | "edit") => void = () => {};
  const utils = render(<Harness />);
  const edits = (i: number) => state.ws.pages[i].edits;
  const useTool = (t: ReadTool) => act(() => setTool(t));
  const switchMode = (m: "read" | "edit") => act(async () => setModeOut(m));
  return { ...utils, docId, notify, onExitEdit, onRemoveEverywhere, onWatermark, onFindClose, state, edits, tool, useTool, switchMode };
}

const surface = (n: number) => document.querySelector<HTMLElement>(`.page-surface[data-page="${n}"]`)!;
const paraOverlay = async (n: number) => {
  await waitFor(() => expect(surface(n).querySelector(".ov-para")).not.toBeNull());
  return surface(n).querySelector<HTMLElement>(".ov-para")!;
};
const editor = () => screen.getByRole("textbox", { name: "" }) as HTMLTextAreaElement;
const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init);

describe("DocumentView: reading", () => {
  it("renders pages with the real page image and no edit overlays", async () => {
    setup({ mode: "read" });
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
      const pill = screen.getByRole("toolbar", { name: "Page and zoom" });
      expect(pill).toHaveTextContent("150%");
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
      expect(pill).toHaveTextContent("180%");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
    }
  });

  it("zoom buttons and keyboard shortcuts", async () => {
    setup({ mode: "read" });
    const pill = screen.getByRole("toolbar", { name: "Page and zoom" });
    // The readout is the size against the printed page, not against fit-width: a 792 pt
    // wide page fitted to 852 px is 81% of its real size.
    expect(pill).toHaveTextContent("81%");
    expect(within(pill).getByRole("button", { name: "Fit width" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(pill).getByRole("button", { name: "Zoom in" }));
    expect(pill).toHaveTextContent("97%");
    await userEvent.click(within(pill).getByRole("button", { name: "Zoom out" }));
    expect(pill).toHaveTextContent("81%");
    press({ key: "=", ctrlKey: true });
    expect(pill).toHaveTextContent("97%");
    press({ key: "0", ctrlKey: true });
    expect(pill).toHaveTextContent("81%");
    press({ key: "-", ctrlKey: true });
    expect(pill).toHaveTextContent("67%");
    await userEvent.click(within(pill).getByRole("button", { name: "Fit width" }));
    expect(pill).toHaveTextContent("81%");
    const scroll = document.querySelector(".doc-scroll")!;
    fireEvent.wheel(scroll, { deltaY: -100, ctrlKey: true });
    expect(pill).toHaveTextContent("89%");
    fireEvent.wheel(scroll, { deltaY: -100 }); // plain wheel scrolls, does not zoom
    expect(pill).toHaveTextContent("89%");
  });

  it("opens at the zoom chosen in Settings", async () => {
    // 100%: the printed size.
    setup({ mode: "read", zoom: "actual" });
    expect(screen.getByRole("toolbar", { name: "Page and zoom" })).toHaveTextContent("100%");
    cleanup();
    // Fit page in a short window: the whole first page (792 pt tall) fits in 600 - 48 px.
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
    try {
      setup({ mode: "read", zoom: "page" });
      const pill = screen.getByRole("toolbar", { name: "Page and zoom" });
      expect(pill).toHaveTextContent("52%");
      expect(within(pill).getByRole("button", { name: "Fit width" })).toHaveAttribute("aria-pressed", "false");
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 2000 });
    }
  });

  it("opens at exactly 100% whatever the window width", async () => {
    // The zoom is kept relative to fit-width; rounding it would land on 99% or 101% for
    // many widths.
    try {
      for (let width = 700; width <= 1700; width += 37) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
        setup({ mode: "read", zoom: "actual" });
        expect(screen.getByRole("toolbar", { name: "Page and zoom" }), `width ${width}`).toHaveTextContent("100%");
        cleanup();
      }
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 900 });
    }
  });

  it("starts without the thumbnail strip when Settings says so, and it can still be shown", async () => {
    setup({ mode: "read", strip: false });
    expect(screen.queryByRole("complementary", { name: "Pages" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Toggle page thumbnails" }));
    expect(screen.getByRole("complementary", { name: "Pages" })).toBeInTheDocument();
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
    await userEvent.click(within(strip).getByRole("tab", { name: "Outline" }));
    expect(await screen.findByText("No outline")).toBeInTheDocument();
    await userEvent.click(within(strip).getByRole("tab", { name: "Comments" }));
    expect(await screen.findByText("No comments yet")).toBeInTheDocument();
    await userEvent.click(within(strip).getByRole("tab", { name: /Pages/ }));
    await userEvent.click(screen.getByRole("button", { name: "Toggle page thumbnails" }));
    expect(screen.queryByRole("complementary", { name: "Pages" })).not.toBeInTheDocument();
  });

  it("outline: a bookmark scrolls its spot on the page to the top", async () => {
    const outline: Outline = {
      items: [outlineItem("Second page", 0, 1), outlineItem("Halfway down", 0, 1, { y: 300 })],
      truncated: false,
    };
    // Edit view shows page 2 unturned, so the bookmark's y is used.
    const { switchMode } = setup({ mode: "edit", outline });
    const scroll = document.querySelector<HTMLElement>(".doc-scroll")!;
    const strip = screen.getByRole("complementary", { name: "Pages" });
    await userEvent.click(within(strip).getByRole("tab", { name: "Outline" }));
    await userEvent.click(await screen.findByRole("button", { name: /^Second page/ }));
    const top = scroll.scrollTop;
    expect(top).toBeGreaterThan(500);
    await userEvent.click(screen.getByRole("button", { name: /^Halfway down/ }));
    const scale = (900 - 48) / 612;
    expect(scroll.scrollTop - top).toBeCloseTo(300 * scale, 0);
    // Read view turns page 2 a quarter: the bookmark goes to the top of the page.
    await switchMode("read");
    await userEvent.click(screen.getByRole("button", { name: /^Second page/ }));
    const readTop = scroll.scrollTop;
    await userEvent.click(screen.getByRole("button", { name: /^Halfway down/ }));
    expect(scroll.scrollTop).toBe(readTop);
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
    await userEvent.click(within(strip).getByRole("button", { name: "Go to page 20" }));
    fireEvent.scroll(scroll);
    await waitFor(() => expect(surface(20)).not.toBeNull());
    // The landing page goes to the worker right away, ahead of its neighbours.
    expect(views().slice(before)).toEqual([19]);
    // Until its image arrives, the filmstrip thumbnail stands in.
    expect(surface(20).querySelector("img.placeholder")).not.toBeNull();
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
    const { notify } = setup({ mode: "read" });
    tauriMock.handle("render_page", () => {
      throw "engine restarted";
    });
    // A zoom change triggers a new render at a new width.
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringContaining("engine restarted"), "error"));
  });
});

describe("DocumentView: editing text", () => {
  it("edits a paragraph in place: the original is removed and a block drawn", async () => {
    const { edits } = setup();
    expect(screen.getByRole("radiogroup", { name: "Edit tool" })).toBeInTheDocument();
    fireEvent.click(await paraOverlay(1));
    const ta = editor();
    expect(ta).toHaveValue("Bottom of page one");
    await userEvent.type(ta, " (revised)");
    fireEvent.keyDown(ta, { key: "Enter", ctrlKey: true });

    expect(edits(0).removedObjects).toEqual([10, 11]);
    expect(edits(0).blocks).toEqual([
      expect.objectContaining({ text: "Bottom of page one (revised)", x: 72, baseline: 700, width: 306, size: 12 }),
    ]);
    // The new block is selected in the inspector.
    expect(screen.getByRole("heading", { name: "Text box" })).toBeInTheDocument();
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
    const budget = await screen.findByText(/lines will overlap the text below/);
    expect(budget).toHaveTextContent("10 / 4 lines · 6 lines will overlap");
    await userEvent.click(screen.getByRole("button", { name: "Tighten to fit" }));
    expect(await screen.findByText("2 / 4 lines")).toBeInTheDocument();
    expect(editor().style.transform).toMatch(/scaleX\(0\.9/);
  });

  it("says when even narrower letters will not fit", async () => {
    const { notify } = setup({ layoutLines: () => 20 });
    fireEvent.click(await paraOverlay(1));
    await userEvent.click(await screen.findByRole("button", { name: "Tighten to fit" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringContaining("too long for the space"), "error"));
  });

  it("adds a text box with the text tool", async () => {
    const { edits } = setup();
    press({ key: "t" });
    expect(screen.getByRole("radio", { name: /Add text/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(surface(1), { clientX: 200, clientY: 100 });
    await userEvent.type(editor(), "New note");
    fireEvent.blur(editor());
    expect(edits(0).blocks).toEqual([expect.objectContaining({ text: "New note", font: expect.objectContaining({ family: "Helvetica" }) })]);
    expect(screen.getByRole("radio", { name: /Select/ })).toHaveAttribute("aria-checked", "true");
  });

  it("an empty new text box is discarded", async () => {
    const { edits } = setup();
    await userEvent.click(screen.getByRole("radio", { name: /Add text/ }));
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

  it("Delete key removes the selected block; Escape clears selection, then exits", async () => {
    const { edits, onExitEdit } = setup();
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), "!");
    fireEvent.blur(editor());
    fireEvent.pointerDown(surface(1).querySelector(".ov-block")!, { button: 0, pointerId: 1 });
    press({ key: "Delete" });
    expect(edits(0).blocks).toEqual([]);
    press({ key: "t" });
    press({ key: "Escape" }); // text tool → select tool
    expect(onExitEdit).not.toHaveBeenCalled();
    press({ key: "Escape" });
    expect(onExitEdit).toHaveBeenCalled();
  });

  it("watermark text: delete here, or remove on all pages", async () => {
    const { edits, onRemoveEverywhere, docId } = setup();
    await waitFor(() => expect(surface(1).querySelector(".ov-loose")).not.toBeNull());
    fireEvent.click(surface(1).querySelector(".ov-loose")!);
    expect(screen.getByRole("heading", { name: "Watermark" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove on all pages…" }));
    expect(onRemoveEverywhere).toHaveBeenCalledWith("DRAFT", docId);
    await userEvent.click(screen.getByRole("button", { name: "Delete here" }));
    expect(edits(0).removedObjects).toEqual([5]);
    expect(surface(1).querySelector(".ov-loose")).toBeNull();
  });

  it("deleting a selected paragraph, then restoring the page", async () => {
    const { edits } = setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(edits(0).removedObjects).toEqual([10, 11]);
    await userEvent.click(screen.getByRole("button", { name: "Restore page 1 to original" }));
    expect(edits(0).removedObjects).toEqual([]);
  });

  it("Watermark button", async () => {
    const { onWatermark } = setup();
    await userEvent.click(screen.getByRole("button", { name: /Watermark/ }));
    expect(onWatermark).toHaveBeenCalled();
  });

  it("edit mode shows pages unrotated with a badge", async () => {
    setup();
    await waitFor(() => expect(surface(2)).not.toBeNull());
    expect(within(surface(2)).getByText(/Shown unrotated · 90° on save/)).toBeInTheDocument();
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
    const notice = await within(surface(1)).findByText(/Text could not be read on this page: Text layer is damaged/);
    fail = false;
    await userEvent.click(within(notice).getByRole("button", { name: "Retry" }));
    expect(await paraOverlay(1)).toBeTruthy();
    expect(within(surface(1)).queryByText(/could not be read/)).not.toBeInTheDocument();
  });
});

describe("DocumentView: paragraph across a page break", () => {
  async function linkParagraphs() {
    const s = setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Paragraph" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continued from previous…" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Continues on next page…" }));
    expect(screen.getByText(/Click the paragraph on page 2 where this text continues/)).toBeInTheDocument();
    const target = await paraOverlay(2);
    expect(target).toHaveAttribute("title", "Link to this paragraph");
    fireEvent.click(target);
    expect(await screen.findByRole("heading", { name: "Paragraph across pages 1–2" })).toBeInTheDocument();
    return s;
  }

  it("links two halves, edits them as one and applies to both pages", async () => {
    const { edits, state } = await linkParagraphs();
    const ta = screen.getByRole("textbox", { name: "" });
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
    expect(screen.getByRole("heading", { name: "Linked paragraph · pages 1–2" })).toBeInTheDocument();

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
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(edits(0)).toEqual({ removedObjects: [], removedAnnots: [], blocks: [] });
  });

  it("the pick can be cancelled from the banner or by clicking elsewhere", async () => {
    setup();
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    await userEvent.click(screen.getByRole("button", { name: "Continues on next page…" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/Click the paragraph on page 2/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Continues on next page…" }));
    press({ key: "Escape" });
    expect(screen.queryByText(/Click the paragraph on page 2/)).not.toBeInTheDocument();
  });

  it("re-flow that does not fit is refused with a message", async () => {
    let lines = 1;
    const s = setup({ layoutLines: () => lines });
    fireEvent.click(await paraOverlay(1));
    fireEvent.keyDown(editor(), { key: "Escape" });
    await userEvent.click(screen.getByRole("button", { name: "Continues on next page…" }));
    fireEvent.click(await paraOverlay(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Link and apply" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Link and apply" }));
    lines = 500;
    const size = screen.getByLabelText("Size");
    await userEvent.clear(size);
    await userEvent.type(size, "40");
    await act(async () => fireEvent.blur(size));
    await waitFor(() => expect(s.notify).toHaveBeenCalledWith(expect.stringContaining("That change does not fit"), "error"));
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

  it("adds a note: click with the Note tool, type, Save; clicking away closes without adding another", async () => {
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
    expect(note.date).toMatch(/^D:\d{14}[+-]\d{2}'\d{2}'$/);
    // Saved and closed.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(s.edits(0).annotations).toHaveLength(1);

    // A new note, then a click elsewhere: the typed text is kept, and no second note opens.
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(300, 300) });
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "Second");
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(400, 400) });
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(s.edits(0).annotations!.map((a) => a.contents)).toEqual(["Check this", "Second"]);

    // An empty new note is dropped when clicked away.
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(300, 500) });
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(400, 600) });
    await act(async () => {});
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
    const s = setup({ mode: "read", pages: 1, tool: "select", chars: { 0: HELLO } });
    await charsLoaded();
    drag([75, 105], [115, 105]);
    expect(screen.getByRole("toolbar", { name: "Selected text" })).toBeInTheDocument();
    press({ key: "c", ctrlKey: true });
    expect(writeText).toHaveBeenCalledWith("Hello");
    await waitFor(() => expect(s.notify).toHaveBeenCalledWith("Copied"));

    press({ key: "Escape" });
    expect(screen.queryByRole("toolbar", { name: "Selected text" })).toBeNull();

    // Again, and highlight it this time.
    drag([75, 105], [115, 105]);
    await userEvent.click(screen.getByRole("button", { name: /Highlight/ }));
    expect(s.edits(0).annotations).toEqual([
      expect.objectContaining({ kind: "highlight", rects: [{ x: 72, y: 100, width: 50, height: 12 }] }),
    ]);
    expect(screen.getByRole("dialog", { name: "Highlight" })).toBeInTheDocument();
    press({ key: "Escape" }); // closes the card
    expect(screen.queryByRole("dialog")).toBeNull();
    press({ key: "Escape" }); // back to the hand
    expect(s.tool.current).toBe("hand");
  });

  it("copy failures are reported", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
    });
    const s = setup({ mode: "read", pages: 1, tool: "select", chars: { 0: HELLO } });
    await charsLoaded();
    drag([75, 105], [95, 105]);
    await userEvent.click(screen.getByRole("button", { name: /Copy/ }));
    await waitFor(() => expect(s.notify).toHaveBeenCalledWith("denied", "error"));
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
    await userEvent.click(within(strip).getByRole("tab", { name: "Comments" }));
    await userEvent.click(await screen.findByRole("button", { name: /On page three/ }));
    expect(s.tool.current).toBe("hand");
    expect(await screen.findByRole("dialog", { name: "Note" })).toBeInTheDocument();
    expect(document.querySelector<HTMLElement>(".doc-scroll")!.scrollTop).toBeGreaterThan(1000);
    // The author name typed there goes on new comments, and is remembered.
    await userEvent.type(screen.getByRole("textbox", { name: "Your name on new comments" }), "Linh");
    expect(localStorage.getItem("novapdf.author")).toBe("Linh");
    localStorage.removeItem("novapdf.author");
  });

  it("switching to edit mode saves a note being written; edit mode shows comments dimmed", async () => {
    const s = setup({ mode: "read", pages: 1, tool: "note" });
    fireEvent.pointerDown(capture(), { button: 0, ...pointAt(100, 100) });
    await userEvent.type(screen.getByRole("textbox", { name: "Comment text" }), "Half-written");
    await s.switchMode("edit");
    expect(s.edits(0).annotations).toEqual([expect.objectContaining({ kind: "note", contents: "Half-written" })]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(surface(1).querySelector(".annot-layer.dim [data-kind=note]")).not.toBeNull();
    expect(surface(1).querySelector(".annot-capture")).toBeNull();
    // Opening a comment from the Comments tab in edit mode only scrolls to it.
    const strip = screen.getByRole("complementary", { name: "Pages" });
    await userEvent.click(within(strip).getByRole("tab", { name: "Comments" }));
    await userEvent.click(await screen.findByRole("button", { name: /Half-written/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("warns when an edited paragraph sits under a highlight", async () => {
    const hl = newHighlight("h1", { rects: [{ x: 80, y: 695, width: 50, height: 12 }] });
    const s = setup({ edits: { 0: { ...EMPTY_EDITS, annotations: [hl] } } });
    fireEvent.click(await paraOverlay(1));
    await userEvent.type(editor(), " (revised)");
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });
    expect(s.notify).toHaveBeenCalledWith(expect.stringContaining("has a highlight on it"));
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
    const { onFindClose } = setup({
      mode: "read",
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
    setup({ mode: "read", pages: 1, find: true, chars: { 0: line("soil", 100) } });
    fireEvent.change(findBox(), { target: { value: "so" } });
    await type("soil");
    await waitFor(() => expect(findStatus()).toHaveTextContent("1 of 1"));
    expect(tauriMock.calls("text_chars")).toHaveLength(1);
  });

  it("is a read-view tool: edit mode has no find box", () => {
    setup({ mode: "edit", find: true });
    expect(screen.queryByRole("textbox", { name: "Find in document" })).not.toBeInTheDocument();
  });
});
