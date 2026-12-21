import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { api, errorMessage } from "../lib/api";
import { estimateBlockBox } from "../lib/fontCss";
import {
  type Split,
  createLink,
  findLinkForBlock,
  linkUpdates,
  normalizeText,
  paragraphWidth,
  roomBelow,
  roomBelowBox,
  splitLink,
} from "../lib/links";
import { lineRoom, widthFix } from "../lib/guard";
import { movedText, withMove } from "../lib/moves";
import { pushDown } from "../lib/push";
import { loadPageText } from "../lib/pageText";
import { type ZoomPref, zoomFor } from "../lib/prefs";
import {
  annotBounds,
  cachedPageAnnots,
  deletionSet,
  isMovable,
  moveAnnot,
  newAnnotId,
  overlapsMarkup,
  pdfDate,
  useAuthor,
  visibleAnnots,
} from "../lib/annotations";
import { cachedOutline } from "../lib/outline";
import { useInterfaceSize } from "../lib/interfaceSize";
import { dismissToast, toast, toastError, useToast } from "../lib/nova/toast";
import { boxToRotated, toUnrotated } from "../lib/textSelect";
import { type DocMode, type DocTool, commentsAddable, commentsOn, editsOn } from "../lib/tools";
import type { NewAnnot, PageEdits, PageInfo, Paragraph, Point, Rect, TextBlock, Watermark } from "../lib/types";
import { EMPTY_EDITS, editsAreEmpty, withoutReplacement } from "../lib/types";
import type { Equation, EquationInfo, RGB } from "../lib/types";
import { type Typeset, makeEquation } from "../lib/equation";
import { type EquationDraft, EquationEditor } from "./EquationEditor";
import { type DocInfo, type PageItem, type ParagraphLink, displaySize } from "../state/workspace";
import { type FindResult, type Hit, findInPages } from "../lib/find";
import type { AnnotActions, AnnotRef, AnnotStyle, FindMarks, ReadTool, TextSel } from "./AnnotationLayer";
import { DocumentBar } from "./DocumentBar";
import type { HistoryProps } from "./FloatingBar";
import { FindBar } from "./FindBar";
import { Inspector, LinkEditor, TextCallout } from "./Inspector";
import { Icon, type IconName } from "./nova/Icon";
import { Segmented } from "./nova/Segmented";
import { MarksPanel } from "./MarksPanel";
import { OutlinePanel } from "./OutlinePanel";
import { paperName } from "./Shell";
import { type Editing, PageSurface, STRIP_W, type Selection, type SurfaceActions } from "./PageSurface";
import { thumbRequest, useThumbnail, useVisible } from "./PageGrid";

const PAD = 24;
/** The top of the document area the Find bar covers: its 10px inset and its
 *  52px. */
const FIND_ROOM = 62;
/** The bottom of the document area the document bar covers: its 20px inset and
 *  its 52px. */
const BAR_ROOM = 72;
/** The sidebar: 236px wide, 10px from the window's edge (Lumia's side panels).
 *  TabBar's TAB_MAX_W lines the first tab up with its right edge (the tab starts
 *  after the bar's 10px padding, the 28px Home button and the 8px gap, so it is
 *  SIDEBAR_W - 36 wide): change both. */
const SIDEBAR_W = 236;
/** The document starts this far in: the sidebar and its 10px inset. */
const SIDEBAR_ROOM = SIDEBAR_W + 10;
const GAP = 16;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Screen pixels per PDF point at actual size (96 px per inch, 72 pt per inch). */
const PX_PER_PT = 96 / 72;
/** The zoom the reader sees: 100% is the size of the printed page, whatever the
 *  window width. (`zoom` in state is relative to fit-width, which is not a size.)
 *  `z` is the interface size: the window is zoomed by it, so a CSS pixel is z
 *  screen pixels and the page scale is divided by it to stay at the printed size. */
export const zoomPercent = (scale: number, z = 1) => Math.round(((scale * z) / PX_PER_PT) * 100);
/** Fit-width never blows a page up past this (1.5 = 150% of the printed size). On a
 *  wide window a full-width page is uncomfortably large to read, and its render grows
 *  with the square of its width, which is what makes pages slow to appear. Zooming in
 *  past it is still the reader's choice. */
const MAX_FIT = 1.5;
/** Pause in typing before a find starts. */
export const FIND_DELAY_MS = 200;

interface Found extends FindResult {
  searching: boolean;
}
const NOTHING_FOUND: Found = { hits: [], capped: false, searching: false };
let blockCounter = 0;
const newBlockId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++blockCounter}`;

export interface DocumentViewProps extends HistoryProps {
  pages: PageItem[];
  docs: Map<number, DocInfo>;
  links: ParagraphLink[];
  watermark: Watermark | null;
  fonts: string[];
  /** Page to show first. */
  initialPageId: string | null;
  onCurrentPage: (id: string) => void;
  onChangeEdits: (updates: { id: string; edits: PageEdits }[], links?: ParagraphLink[], merge?: string) => void;
  onRemoveEverywhere: (text: string, docId: number, at: { pageId: string; objectIndex: number }) => void;
  /** Opens the watermark dialog. */
  onWatermark: () => void;
  /** Find in document: 0 while closed; a new number each time it is asked for. */
  findRequest: number;
  onFindClose: () => void;
  /** Read or Edit, the tool in use (with the mode, it decides what a click does)
   *  and the comment colours. */
  mode: DocMode;
  tool: DocTool;
  onTool: (tool: DocTool) => void;
  annotStyle: AnnotStyle;
  onAnnotStyle: (s: AnnotStyle) => void;
  /** Watermarks other tools left in the file that the pages still hold (the Watermark button's badge). */
  watermarksFound: number;
  /** Opens Find (the bar's button). */
  onFind: () => void;
  /** Commands that act on the view (zoom, Go to page): a new `n` runs `action`. */
  viewRequest?: ViewRequest | null;
  /** Told what those commands can do now, at first and on each change. */
  onViewState?: (v: ViewState) => void;
  /** How pages are sized when the view opens (Settings › Documents); fit width by default. */
  zoomPref?: ZoomPref;
}

/** What Commands can ask of the document view: the zoom group's actions,
 *  100% of the printed size, and the page field. */
export type ViewAction = "zoomIn" | "zoomOut" | "fit" | "actual" | "page";
export interface ViewRequest {
  action: ViewAction;
  n: number;
}
/** `atFit`: the page already fits the width (Fit width is off); `atActual`:
 *  the zoom is 100%; `pageField`: the bar shows the page field. */
export interface ViewState {
  atFit: boolean;
  atActual: boolean;
  pageField: boolean;
}

interface LinkDraft {
  link: ParagraphLink;
  isNew: boolean;
  text: string;
  split: Split | null;
  /** The text `split` was computed for. */
  splitFor: string | null;
  busy: boolean;
  error: string | null;
}

const FALLBACK_SIZE: PageInfo = { width: 612, height: 792 };

export function DocumentView(props: DocumentViewProps) {
  const { pages, docs, links } = props;
  // What the mode allows: Read comments and never changes the page; Edit
  // changes the page, and its Pointer still opens comments.
  const editMode = editsOn(props.mode);
  const comments = commentsOn(props.mode, props.tool);
  const addable = commentsAddable(props.mode);
  const mode = props.mode;
  /** What the page surfaces call the edit tools, and the comment tool they get. */
  const tool: "select" | "text" | "equation" =
    props.tool === "text" ? "text" : props.tool === "equation" ? "equation" : "select";
  const readTool: ReadTool = props.tool === "text" || props.tool === "equation" ? "pointer" : props.tool;

  const scrollRef = useRef<HTMLDivElement>(null);
  // Unknown until the scroll area is measured, so no page renders at a guessed width.
  const [measured, setVw] = useState<number | null>(null);
  const vw = measured ?? 0;
  const [vh, setVh] = useState(700);
  const [scrollTop, setScrollTop] = useState(0);
  // Keeps the text callout inside the part of the document on screen.
  const [scrollLeft, setScrollLeft] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [sel, setSel] = useState<{ pageId: string; sel: Selection } | null>(null);
  const [editing, setEditing] = useState<{ pageId: string; e: Editing } | null>(null);
  // The text being typed as it is now: a field in the text callout commits into it
  // and ends the typing in the same press, before React renders again.
  const editingNow = useRef(editing);
  editingNow.current = editing;
  // The text box's rarely used rows in the text callout, open or not.
  const [more, setMore] = useState(false);
  const [pick, setPick] = useState<{ fromPageId: string; para: Paragraph; dir: 1 | -1 } | null>(null);
  const [draft, setDraft] = useState<LinkDraft | null>(null);
  // The sidebar (pages, outline, comments) is always there, pinned (Jasper,
  // 2026-12-11): the document starts right of it.
  const [stripTab, setStripTab] = useState<StripTab>("pages");
  // Bumped when the Comments panel has read every page, so the tab shows its count.
  const [, setScanned] = useState(0);
  // Comments (read view).
  const [annotSel, setAnnotSel] = useState<{ pageId: string; ref: AnnotRef } | null>(null);
  const [noteDraft, setNoteDraft] = useState<{ pageId: string; annot: NewAnnot } | null>(null);
  const [textSel, setTextSel] = useState<{ pageId: string; sel: TextSel } | null>(null);
  // Settings › Comments sets it; new comments carry it.
  const author = useAuthor();
  const z = useInterfaceSize();

  // ---------- geometry ----------

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const measure = () => {
      setVw(el.clientWidth);
      setVh(el.clientHeight);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    el.focus({ preventScroll: true });
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const sizes: PageInfo[] = new Array(pages.length);
    let maxW = 1;
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const info = docs.get(p.docId)?.pages[p.pageIndex] ?? FALLBACK_SIZE;
      sizes[i] = displaySize(info, p.rotation);
      if (sizes[i].width > maxW) maxW = sizes[i].width;
    }
    // Fit-width caps at 150% of the printed size, which is MAX_FIT * PX_PER_PT / z CSS
    // pixels per point in a window zoomed by z.
    const fit = Math.min((vw - 2 * PAD) / maxW, (MAX_FIT * PX_PER_PT) / z);
    const scale = Math.max(0.05, fit * zoom);
    const tops: number[] = new Array(pages.length);
    const heights: number[] = new Array(pages.length);
    let y = PAD;
    for (let i = 0; i < pages.length; i++) {
      tops[i] = y;
      heights[i] = Math.round(sizes[i].height * scale);
      y += heights[i] + GAP;
    }
    const contentW = Math.max(vw, Math.round(maxW * scale) + 2 * PAD);
    return { sizes, scale, fit, tops, heights, total: y - GAP + PAD, contentW };
  }, [pages, docs, vw, zoom, z]);

  // Settings › Default zoom, once the viewport is measured. Zoom is relative to
  // fit-width (`geo.fit`).
  const zoomSet = useRef((props.zoomPref ?? "width") === "width");
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (zoomSet.current || !el || el.clientWidth !== vw || el.clientHeight !== vh) return;
    zoomSet.current = true;
    const start = pages.findIndex((p) => p.id === props.initialPageId);
    const page = geo.sizes[Math.max(0, start)];
    if (!page) return;
    // 100% is the printed size at every interface size, as the zoom field shows it.
    const startZoom = zoomFor(props.zoomPref ?? "width", geo.fit, page, { width: vw - 2 * PAD, height: vh - 2 * PAD }, PX_PER_PT / z);
    // Not rounded: a hundredth of fit-width is often more than 1% of the printed size,
    // so a rounded "Actual size" would show 99% or 101%.
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, startZoom)));
  }, [geo, vh]); // eslint-disable-line react-hooks/exhaustive-deps

  const pageAt = (y: number) => pageAtIn(geo, y);
  const live = useRef({ geo, pages });
  live.current = { geo, pages };

  const indexById = useMemo(() => new Map(pages.map((p, i) => [p.id, i])), [pages]);
  const currentIndex = pages.length ? pageAt(scrollTop + vh * 0.3) : 0;

  // Keep the page under the top of the viewport in place when the layout changes
  // (zoom, window size, mode switch, pages added or removed).
  const anchor = useRef<{ id: string | null; index: number; frac: number }>({
    id: props.initialPageId,
    index: 0,
    frac: 0,
  });
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || pages.length === 0) return;
    const a = anchor.current;
    let i = a.id != null ? indexById.get(a.id) ?? -1 : -1;
    if (i < 0) i = Math.min(a.index, pages.length - 1);
    const target = Math.max(0, geo.tops[i] + a.frac * geo.heights[i] - (a.frac === 0 ? PAD / 2 : 0));
    el.scrollTop = target;
    setScrollTop(el.scrollTop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo.scale, pages.length]);

  const scrollFrame = useRef(0);
  const onScroll = () => {
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      const el = scrollRef.current;
      const { geo: g, pages: ps } = live.current;
      if (!el || ps.length === 0) return;
      const st = el.scrollTop;
      setScrollTop(st);
      setScrollLeft(el.scrollLeft);
      const i = pageAtIn(g, st);
      anchor.current = { id: ps[i].id, index: i, frac: (st - g.tops[i]) / Math.max(1, g.heights[i]) };
    });
  };

  const scrollToIndex = (i: number, offset = PAD / 2) => {
    const el = scrollRef.current;
    if (!el || i < 0 || i >= pages.length) return;
    el.scrollTop = Math.max(0, geo.tops[i] - offset);
  };

  const onCurrentPage = props.onCurrentPage;
  const currentId = pages[currentIndex]?.id;
  // The page in view's paper ("A4 Portrait"), turned as shown, for the page
  // field's tooltip (it was the status bar's; Jasper, 2026-12-14).
  const shown = pages[currentIndex];
  const shownInfo = shown && docs.get(shown.docId)?.pages[shown.pageIndex];
  const shownSize = shownInfo ? displaySize(shownInfo, shown.rotation) : null;
  const paper = shownSize ? paperName(shownSize.width, shownSize.height) : null;
  useEffect(() => {
    if (currentId) onCurrentPage(currentId);
  }, [currentId, onCurrentPage]);

  // Ctrl + wheel zooms (needs a non-passive listener to stop the browser zoom).
  useEffect(() => {
    const el = scrollRef.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, round2(z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // ---------- helpers ----------

  const pageById = (id: string) => {
    const i = indexById.get(id);
    return i == null ? undefined : pages[i];
  };
  const latest = useRef({ pages, links });
  latest.current = { pages, links };

  const setPageEdits = (pageId: string, edits: PageEdits) => props.onChangeEdits([{ id: pageId, edits }]);

  // ---------- inline editing ----------

  /** The text box a paragraph from the file becomes as it is typed into. */
  const paragraphDraft = (p: Paragraph, id = newBlockId("para")): TextBlock => {
    // A line of a right-aligned or centred column (a table's numbers) keeps that
    // edge: its own width is the box it is aligned in, and it never wraps.
    const anchored = !p.wrap && (p.align === "right" || p.align === "center");
    const start = {
      x: round2(p.bounds.x),
      baseline: round2(p.firstBaseline),
      width: p.wrap ? paragraphWidth(p) : anchored ? round2(p.bounds.width) : null,
      text: p.text,
      font: p.font,
      size: round2(p.size),
      color: p.color,
      lineHeight: round2(p.lineHeight),
      align: p.align,
      indent: round2(p.indent ?? 0),
      hScale: p.hScale ?? 1,
    };
    return {
      id,
      ...start,
      // Keep the file's own font while it has the characters typed.
      ...(p.sourceObject != null ? { source: { object: p.sourceObject, font: p.font } } : {}),
      // And the lines the edit leaves alone, as the file drew them.
      ...(p.lines?.length ? { origin: { ...start, lines: p.lines } } : {}),
      ...(anchored ? { noWrap: true } : {}),
    };
  };
  /** Whether a paragraph's draft differs from the paragraph: its text, or a
   *  style or position the text callout changed. */
  const draftChanged = (d: TextBlock, p: Paragraph) => {
    const key = (b: TextBlock) =>
      JSON.stringify([b.text, b.x, b.baseline, b.width, b.font.family, b.font.bold, b.font.italic, b.size, b.color, b.lineHeight, b.align, b.indent ?? 0, b.hScale ?? 1]);
    return key(d) !== key(paragraphDraft(p, d.id));
  };

  const startEditParagraph = (pageId: string, p: Paragraph, draft = paragraphDraft(p)) => {
    setSel({ pageId, sel: { kind: "para", para: p } });
    setEditing({ pageId, e: { paragraph: p, isNew: true, draft } });
  };

  // ---------- line budget while editing ----------
  //
  // Lines the text may use before it runs into the content below: the lines it had,
  // plus any empty space under it. Shown under the editor so added text never
  // silently overlaps the next paragraph.

  /** Lines the draft takes, measured in the font it will be drawn in: the page's
   *  own (`source`, on `page`) or an installed one. */
  const measureLines = (d: TextBlock, page: PageItem | undefined) => measure(d, page).then((r) => r.lineStarts.length);
  /** The draft laid out as it will be drawn: its lines, how wide they are, and
   *  whether the page's own font is the one used. */
  const measure = (d: TextBlock, page: PageItem | undefined) =>
    api.layoutText({
        text: normalizeText(d.text),
        font: d.font,
        size: d.size,
        width: d.noWrap ? null : d.width,
        indent: d.indent ?? 0,
        hScale: d.hScale ?? 1,
        ...(d.source && page ? { source: { ...d.source, docId: page.docId, pageIndex: page.pageIndex } } : {}),
      });

  const editingId = editing ? `${editing.pageId}/${editing.e.draft.id}` : null;
  useEffect(() => {
    if (!editing) return;
    const { pageId, e } = editing;
    const page = pageById(pageId);
    if (!page || (e.isNew && !e.paragraph)) return; // a new text box has no budget
    let alive = true;
    (async () => {
      const text = movedText(await loadPageText(page.docId, page.pageIndex), page.edits);
      const d = e.draft;
      const step = d.size * d.lineHeight;
      const box = estimateBlockBox(d);
      // A line that does not wrap grows to the right: the room it has before it
      // reaches what is beside it (a table's next cell).
      const ignore = e.paragraph ? { paragraphId: e.paragraph.id } : { blocks: new Set([d.id]) };
      const place = e.paragraph?.bounds ?? box;
      const room = lineRoom(d, place, text, page.edits, ignore);
      if (e.paragraph) return { room, capacity: e.paragraph.lineCount + roomBelow(e.paragraph, text, page.edits, step, d.size) };
      const lines = await measureLines(d, page);
      const lastBaseline = d.baseline + (lines - 1) * step;
      const capacity =
        lines +
        roomBelowBox({ x: d.x, width: box.width, lastBaseline }, text, page.edits, step, d.size, {
          blocks: new Set([d.id]),
        });
      return { room, capacity };
    })().then(
      (found) =>
        alive &&
        found &&
        setEditing((cur) =>
          cur && `${cur.pageId}/${cur.e.draft.id}` === editingId
            ? { ...cur, e: { ...cur.e, budget: { ...cur.e.budget, lines: cur.e.budget?.lines ?? null, ...found } } }
            : cur,
        ),
      () => {},
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId]);

  const draftLayoutKey = editing ? layoutKey(editing.e.draft) : null;
  useEffect(() => {
    if (!editing || !draftLayoutKey) return;
    const d = editing.e.draft;
    let alive = true;
    const t = setTimeout(() => {
      measure(d, pageById(editing.pageId)).then(
        (r) =>
          alive &&
          setEditing((cur) =>
            cur && cur.e.draft.id === d.id
              ? {
                  ...cur,
                  e: {
                    ...cur.e,
                    font: r.sourceFont ?? null,
                    budget: {
                      ...cur.e.budget,
                      capacity: cur.e.budget?.capacity ?? null,
                      lines: r.lineStarts.length,
                      width: r.lineWidths?.length ? Math.max(...r.lineWidths) : null,
                    },
                  },
                }
              : cur,
          ),
        () => {},
      );
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftLayoutKey]);

  /** Narrows the glyphs slightly (down to 85%) so the text fits its line budget. */
  const fitDraft = async () => {
    const cur = editing;
    const capacity = cur?.e.budget?.capacity;
    if (!cur || capacity == null) return;
    const d = cur.e.draft;
    const MIN = 0.85;
    const page = pageById(cur.pageId);
    const fits = async (h: number) => (await measureLines({ ...d, hScale: h }, page)) <= capacity;
    try {
      if (!(await fits(MIN))) {
        toast("Text doesn't fit", { kind: "warning", detail: "Shorten it or let it overlap" });
        return;
      }
      let lo = MIN;
      let hi = d.hScale ?? 1;
      for (let i = 0; i < 7; i++) {
        const mid = (lo + hi) / 2;
        if (await fits(mid)) lo = mid;
        else hi = mid;
      }
      const hScale = Math.floor(lo * 1000) / 1000;
      setEditing((c) => (c && c.e.draft.id === d.id ? { ...c, e: { ...c.e, draft: { ...c.e.draft, hScale } } } : c));
    } catch (e) {
      toastError("Couldn't fit text", errorMessage(e));
    }
  };

  /** Moves what is under the text being typed down by the lines it has outgrown
   *  its room by, as it is (`pushDown`), so the new lines have a place. */
  const pushBelow = async () => {
    const cur = editing;
    const b = cur?.e.budget;
    const page = cur && pageById(cur.pageId);
    if (!cur || !page || b?.lines == null || b.capacity == null || b.lines <= b.capacity) return;
    const d = cur.e.draft;
    const over = b.lines - b.capacity;
    try {
      const text = movedText(await loadPageText(page.docId, page.pageIndex), page.edits);
      const box = cur.e.paragraph?.bounds ?? estimateBlockBox(d);
      const ignore = cur.e.paragraph ? { paragraphId: cur.e.paragraph.id } : { blocks: new Set([d.id]) };
      const pushed = pushDown({ x: box.x, width: box.width, bottom: box.y + box.height }, over * d.size * d.lineHeight, text, page.edits, ignore);
      if (!pushed) {
        toast("No room to move the text below", { kind: "warning", detail: "Shorten the text or tighten it" });
        return;
      }
      setPageEdits(cur.pageId, pushed);
      // The room it made is the draft's now.
      setEditing((c) =>
        c && c.e.draft.id === d.id && c.e.budget?.capacity != null
          ? { ...c, e: { ...c.e, budget: { ...c.e.budget, capacity: c.e.budget.capacity + over } } }
          : c,
      );
    } catch (e) {
      toastError("Couldn't move the text below", errorMessage(e));
    }
  };

  /** Makes a line that is wider than its room fit: narrower glyphs when it is a
   *  little over, smaller text when it is more (`widthFix`). */
  const fitWidth = () => {
    const b = editing?.e.budget;
    if (!editing || b?.width == null || b.room == null) return;
    const id = editing.e.draft.id;
    const fix = widthFix(editing.e.draft, b.width, b.room);
    if (fix) setEditing((c) => (c && c.e.draft.id === id ? { ...c, e: { ...c.e, draft: { ...c.e.draft, ...fix.change } } } : c));
  };

  const startEditBlock = (pageId: string, b: TextBlock) => {
    const found = findLinkForBlock(links, b.id);
    if (found) return openDraft(found.link, false);
    setSel({ pageId, sel: { kind: "block", id: b.id } });
    setEditing({ pageId, e: { draft: { ...b }, paragraph: null, isNew: false } });
  };

  const finishEditing = (cancel: boolean) => {
    const cur = editingNow.current;
    if (!cur) return;
    editingNow.current = null;
    const { pageId, e } = cur;
    setEditing(null);
    const page = pageById(pageId);
    if (cancel || !page) return;
    const { draft: d, paragraph, isNew } = e;
    const edits = page.edits;
    const empty = d.text.trim() === "";
    if (paragraph) {
      if (!draftChanged(d, paragraph)) return; // unchanged: keep the original text
      setPageEdits(pageId, {
        ...edits,
        removedObjects: [...edits.removedObjects, ...paragraph.objectIndices],
        blocks: empty ? edits.blocks : [...edits.blocks, d],
      });
      setSel(empty ? null : { pageId, sel: { kind: "block", id: d.id } });
      // A highlight stays where it was drawn, not with the rewritten text.
      if (overlapsMarkup(paragraph.bounds, edits, cachedPageAnnots(page.docId, page.pageIndex)?.annots)) {
        toast("Highlight kept in place", { kind: "warning" });
      }
    } else if (isNew) {
      if (empty) return;
      setPageEdits(pageId, { ...edits, blocks: [...edits.blocks, d] });
      setSel({ pageId, sel: { kind: "block", id: d.id } });
    } else {
      setPageEdits(pageId, {
        ...edits,
        blocks: empty ? edits.blocks.filter((b) => b.id !== d.id) : edits.blocks.map((b) => (b.id === d.id ? d : b)),
      });
      if (empty) setSel(null);
    }
  };

  // ---------- block changes (Inspector, dragging) ----------

  function layoutKey(b: TextBlock) {
    return JSON.stringify([b.text, b.size, b.lineHeight, b.width, b.font, b.indent ?? 0, b.hScale ?? 1, !!b.noWrap]);
  }


  const updateBlock = (pageId: string, block: TextBlock) => {
    const page = pageById(pageId);
    if (!page) return;
    const replaced: PageEdits = {
      ...page.edits,
      blocks: page.edits.blocks.map((x) => (x.id === block.id ? block : x)),
    };
    const found = findLinkForBlock(links, block.id);
    if (!found) return setPageEdits(pageId, replaced);

    const { link, side } = found;
    const old = page.edits.blocks.find((x) => x.id === block.id);
    const newSide = {
      ...link[side],
      x: block.x,
      baseline: block.baseline,
      width: block.width ?? link[side].width,
      indent: side === "a" ? block.indent ?? 0 : 0,
    };

    if (old && layoutKey(old) === layoutKey(block)) {
      // Position, colour or alignment: no re-flow needed, mirror onto the other half.
      const style = { ...link.style, color: block.color, align: block.align };
      const next: ParagraphLink = { ...link, style, [side]: newSide };
      const other = side === "a" ? next.b : next.a;
      const otherPage = pageById(other.pageId);
      const updates = [{ id: pageId, edits: replaced }];
      if (otherPage) {
        updates.push({
          id: otherPage.id,
          edits: {
            ...otherPage.edits,
            blocks: otherPage.edits.blocks.map((x) =>
              x.id === other.blockId ? { ...x, color: block.color, align: block.align } : x,
            ),
          },
        });
      }
      props.onChangeEdits(updates, links.map((l) => (l.id === link.id ? next : l)));
      return;
    }

    // Font, size, spacing or width changed: re-flow the whole paragraph.
    const style = {
      font: block.font,
      size: block.size,
      color: block.color,
      lineHeight: block.lineHeight,
      align: block.align,
      hScale: block.hScale ?? 1,
    };
    const next: ParagraphLink = { ...link, style, [side]: newSide };
    splitLink(next.text, style, next.a, next.b).then(
      (split) => {
        if (split.overflow > 0) {
          const pb = (indexById.get(next.b.pageId) ?? 0) + 1;
          toast("Text doesn't fit", {
            kind: "warning",
            detail: `${split.overflow} line${split.overflow === 1 ? "" : "s"} too long for page ${pb}`,
          });
          return;
        }
        const cur = latest.current;
        props.onChangeEdits(
          linkUpdates(cur.pages, next, split),
          cur.links.map((l) => (l.id === link.id ? next : l)),
        );
      },
      (e) => toastError("Couldn't lay out text", errorMessage(e)),
    );
  };

  const deleteSelection = () => {
    if (!sel) return;
    const page = pageById(sel.pageId);
    if (!page) return;
    const s = sel.sel;
    const edits = page.edits;
    if (s.kind === "block") {
      const found = findLinkForBlock(links, s.id);
      if (found) {
        // Deleting half a linked paragraph would leave the text inconsistent: remove both halves.
        const { link } = found;
        const updates = [link.a, link.b].flatMap((side) => {
          const pg = pageById(side.pageId);
          return pg ? [{ id: pg.id, edits: { ...pg.edits, blocks: pg.edits.blocks.filter((b) => b.id !== side.blockId) } }] : [];
        });
        props.onChangeEdits(updates, links.filter((l) => l.id !== link.id));
      } else {
        setPageEdits(page.id, { ...edits, blocks: edits.blocks.filter((b) => b.id !== s.id) });
      }
    } else if (s.kind === "para") {
      setPageEdits(page.id, { ...edits, removedObjects: [...edits.removedObjects, ...s.para.objectIndices] });
    } else if (s.kind === "equation") {
      setPageEdits(page.id, { ...edits, equations: (edits.equations ?? []).filter((q) => q.id !== s.id) });
    } else if (s.kind === "fileEquation") {
      setPageEdits(page.id, { ...edits, removedObjects: [...edits.removedObjects, ...s.eq.objectIndices] });
    } else if (s.kind === "image") {
      // A deleted picture needs no replacement any more.
      const index = s.image.objectIndex;
      setPageEdits(page.id, {
        ...withoutReplacement(edits, index),
        removedObjects: [...edits.removedObjects, index],
      });
    } else {
      setPageEdits(page.id, { ...edits, removedObjects: [...edits.removedObjects, s.loose.objectIndex] });
    }
    setSel(null);
  };

  // ---------- equations ----------

  /** The equation editor: where it opens, and the equation it edits (none: a new
   *  one, its box's top-left at `at`). */
  const [eqEdit, setEqEdit] = useState<{
    pageId: string;
    at: { x: number; y: number };
    target: { kind: "new"; eq: Equation } | { kind: "file"; eq: EquationInfo } | null;
  } | null>(null);

  const commitEquation = (draft: EquationDraft, t: Typeset) => {
    const open = eqEdit;
    const page = open && pageById(open.pageId);
    if (!open || !page) return setEqEdit(null);
    const { target } = open;
    const id = target?.kind === "new" ? target.eq.id : newBlockId("eq");
    // One Word or LaTeX drew is replaced on its own baseline, so the line it sits
    // in does not move.
    const baseline = target?.kind === "file" ? target.eq.baseline : undefined;
    const y = baseline != null ? baseline - t.baseline * draft.size : open.at.y;
    const eq = makeEquation(id, draft.latex, t, round2(open.at.x), round2(y), draft.size, draft.color);
    const edits = page.edits;
    const rest = (edits.equations ?? []).filter((q) => q.id !== id);
    setPageEdits(page.id, {
      ...edits,
      // One in the file is replaced: its path objects go, the new one is drawn.
      removedObjects: target?.kind === "file" ? [...edits.removedObjects, ...target.eq.objectIndices] : edits.removedObjects,
      equations: [...rest, eq],
    });
    setEqEdit(null);
    lastEqStyle.current = { size: draft.size, color: draft.color };
    setSel({ pageId: page.id, sel: { kind: "equation", id } });
  };

  // Leaving Edit closes the editor.
  useEffect(() => {
    if (!editMode) setEqEdit(null);
  }, [editMode]);

  /** What the editor starts with: the equation's own, or the last used style. */
  const eqInitial = (t: NonNullable<typeof eqEdit>["target"]): EquationDraft =>
    t ? { latex: t.eq.latex, size: t.eq.size, color: t.eq.color } : { latex: "", size: lastEqStyle.current.size, color: lastEqStyle.current.color };
  const lastEqStyle = useRef<{ size: number; color: RGB }>({ size: 14, color: [0, 0, 0] });

  /** Deletes the equation the editor is open on. */
  const deleteEquation = () => {
    const open = eqEdit;
    const page = open && pageById(open.pageId);
    if (!open?.target || !page) return;
    const e = page.edits;
    const { target } = open;
    if (target.kind === "new") setPageEdits(page.id, { ...e, equations: (e.equations ?? []).filter((q) => q.id !== target.eq.id) });
    else setPageEdits(page.id, { ...e, removedObjects: [...e.removedObjects, ...target.eq.objectIndices] });
    setEqEdit(null);
    setSel(null);
  };

  /** Swaps the picked picture for one the user chooses: same place and box, fitted
   *  inside it. One undo step. */
  const replaceImage = async () => {
    if (!sel || sel.sel.kind !== "image") return;
    const { pageId } = sel;
    const index = sel.sel.image.objectIndex;
    let image: number | null;
    try {
      image = await api.pickImage();
    } catch (e) {
      toastError("Couldn't use that picture", errorMessage(e));
      return;
    }
    const page = pageById(pageId);
    if (image == null || !page) return;
    const edits = withoutReplacement(page.edits, index);
    setPageEdits(pageId, { ...edits, replacedImages: [...(edits.replacedImages ?? []), { index, image }] });
  };

  const unlink = (link: ParagraphLink) => props.onChangeEdits([], links.filter((l) => l.id !== link.id));

  // ---------- linking paragraphs across a page break ----------

  const startPick = (dir: 1 | -1) => {
    if (!sel || sel.sel.kind !== "para") return;
    const i = indexById.get(sel.pageId);
    if (i == null || !pages[i + dir]) return;
    // The callout's buttons keep the paragraph open for typing. Typed changes are
    // saved and make it a text box, which has nothing to link; unchanged, it closes.
    const typing = editingNow.current;
    if (typing && typing.e.paragraph && draftChanged(typing.e.draft, typing.e.paragraph)) return finishEditing(false);
    setEditing(null);
    setPick({ fromPageId: sel.pageId, para: sel.sel.para, dir });
    // Show the page break between the two pages.
    const boundary = dir === 1 ? geo.tops[i + 1] : geo.tops[i];
    const el = scrollRef.current;
    if (el) el.scrollTop = Math.max(0, boundary - el.clientHeight / 2);
  };

  const pickTargetId = useMemo(() => {
    if (!pick) return null;
    const i = indexById.get(pick.fromPageId);
    return i == null ? null : pages[i + pick.dir]?.id ?? null;
  }, [pick, indexById, pages]);

  const completePick = async (targetPageId: string, target: Paragraph) => {
    if (!pick) return;
    const from = pageById(pick.fromPageId);
    const to = pageById(targetPageId);
    if (!from || !to) return setPick(null);
    const [pageA, paraA, pageB, paraB] =
      pick.dir === 1 ? [from, pick.para, to, target] : [to, target, from, pick.para];
    setPick(null);
    try {
      const textB = movedText(await loadPageText(pageB.docId, pageB.pageIndex), pageB.edits);
      openDraft(createLink(pageA, paraA, pageB, paraB, textB), true);
    } catch (e) {
      toastError("Couldn't link paragraphs", errorMessage(e));
    }
  };

  const openDraft = (link: ParagraphLink, isNew: boolean) => {
    setEditing(null);
    setSel(null);
    setPick(null);
    setDraft({ link, isNew, text: link.text, split: null, splitFor: null, busy: true, error: null });
  };

  // Re-measure the split shortly after typing stops.
  const draftLink = draft?.link;
  const draftText = draft?.text;
  useEffect(() => {
    if (!draftLink || draftText == null) return;
    let alive = true;
    const t = setTimeout(() => {
      splitLink(draftText, draftLink.style, draftLink.a, draftLink.b).then(
        (split) =>
          alive &&
          setDraft((d) =>
            d && d.link.id === draftLink.id && d.text === draftText
              ? { ...d, split, splitFor: draftText, busy: false, error: null }
              : d,
          ),
        (e) => alive && setDraft((d) => (d ? { ...d, busy: false, error: errorMessage(e) } : d)),
      );
    }, 160);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [draftLink, draftText]);

  const applyDraft = async () => {
    const d = draft;
    if (!d) return;
    let split = d.split;
    if (!split || d.splitFor !== d.text) {
      try {
        split = await splitLink(d.text, d.link.style, d.link.a, d.link.b);
      } catch (e) {
        setDraft({ ...d, error: errorMessage(e) });
        return;
      }
    }
    if (split.overflow > 0) {
      setDraft({ ...d, split, splitFor: d.text, busy: false });
      return;
    }
    const link: ParagraphLink = { ...d.link, text: normalizeText(d.text).trim() };
    const cur = latest.current;
    const others = cur.links.filter((l) => l.id !== link.id);
    props.onChangeEdits(linkUpdates(cur.pages, link, split), link.text ? [...others, link] : others);
    setDraft(null);
    if (split.partA) setSel({ pageId: link.a.pageId, sel: { kind: "block", id: link.a.blockId } });
  };

  // Live preview of a linked edit on both pages (rendered by PDFium, not committed).
  const preview = useMemo(() => {
    if (!draft?.split) return null;
    const map = new Map<string, PageEdits>();
    for (const u of linkUpdates(pages, draft.link, draft.split)) map.set(u.id, u.edits);
    return map;
  }, [draft?.split, draft?.link, pages]);

  const linkedByPage = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const add = (pageId: string, blockId: string) => {
      let s = map.get(pageId);
      if (!s) map.set(pageId, (s = new Set()));
      s.add(blockId);
    };
    for (const l of draftLink ? [...links, draftLink] : links) {
      add(l.a.pageId, l.a.blockId);
      add(l.b.pageId, l.b.blockId);
    }
    return map;
  }, [links, draftLink]);

  // Switching mode: finish what is open in the other one. (An open comment card
  // saves its text as it closes.)
  useEffect(() => {
    if (editMode) return;
    handlers.current.finishEditing(false);
    setDraft(null);
    setPick(null);
    setSel(null);
  }, [editMode]);
  // A press lets go of what it is not on, before it does its own thing (opens
  // another paragraph, picks a text box, an object or a comment):
  // - selected text, unless the press is on its Copy / Highlight bar;
  // - an open comment, unless the press is on its card or on a comment;
  // - in the document, the text being typed (saving it): the page's press handlers
  //   keep focus where it is, so without this the typing box never lost focus;
  // - in the document off the pages, a picked paragraph, text box or object.
  // Presses on the bars, the text callout and the side panel keep a picked text
  // box: they change it. Presses in the text callout keep the typing going.
  const pressState = useRef({ textSel, annotSel, sel, pick });
  pressState.current = { textSel, annotSel, sel, pick };
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest) return;
      const now = pressState.current;
      if (now.textSel && !t.closest(".text-sel-bar")) setTextSel(null);
      if (now.annotSel && !t.closest(".annot-card, .annot-hit")) setAnnotSel(null);
      const box = document.activeElement;
      const keep = !!t.closest(".inline-editor, .line-budget, .width-budget, .font-notice, .draft-preview, .text-callout, .text-callout-pop");
      // A field in the text callout: the press commits it (the page's presses keep
      // focus where it is, so it never blurred), and ends the typing it belongs to.
      const field = box instanceof HTMLElement && box.closest(".text-callout") ? box : null;
      if (field && !keep) {
        field.blur();
        if (editingNow.current) {
          handlers.current.finishEditing(false);
          if (t.closest(".doc-scroll")) setSel(null);
          return;
        }
      }
      if (!t.closest(".doc-scroll")) return;
      if (box instanceof HTMLElement && box.matches(".inline-editor") && !keep) {
        box.blur();
        // Saving picks the box just typed in; a press elsewhere lets go of it at
        // once, so its outline doesn't show until the press ends. What the press
        // hits picks itself after this.
        setSel(null);
      } else if (now.sel && !now.pick && !t.closest(".page-surface, .text-callout, .text-callout-pop")) {
        setSel(null);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, []);
  useEffect(() => {
    if (comments) return;
    setAnnotSel(null);
    setNoteDraft(null);
    setTextSel(null);
  }, [comments]);
  // Edit adds no comments: a note being written saves as its card closes.
  useEffect(() => {
    if (!addable) setNoteDraft(null);
  }, [addable]);

  // ---------- comments (read view) ----------

  const style = props.annotStyle;
  const now = () => pdfDate(new Date());
  /** Fills in what a tool leaves blank: a unique id, the date and the author. */
  const stamp = (a: NewAnnot): NewAnnot => ({
    ...a,
    id: a.id || newAnnotId(a.kind),
    date: a.date || now(),
    author: a.author || author,
  });
  /** The file's comments on a page as the edits leave them (cached once the page was shown). */
  const fileAnnots = (page: PageItem) =>
    visibleAnnots(cachedPageAnnots(page.docId, page.pageIndex)?.annots ?? [], page.edits);

  const addAnnot = (pageId: string, a: NewAnnot, select: boolean) => {
    const page = pageById(pageId);
    if (!page) return;
    const full = stamp(a);
    setPageEdits(pageId, { ...page.edits, annotations: [...(page.edits.annotations ?? []), full] });
    setTextSel(null);
    if (select) setAnnotSel({ pageId, ref: { kind: "new", id: full.id } });
  };

  const commitDraft = (pageId: string, d: NewAnnot, text: string) => {
    // Only close the note this card belongs to: a new one may already be open.
    if (noteDraft?.annot.id === d.id) setNoteDraft(null);
    if (text.trim()) addAnnot(pageId, { ...d, contents: text, date: now() }, false);
  };

  const commitAnnotText = (pageId: string, ref: AnnotRef, text: string) => {
    const page = pageById(pageId);
    if (!page) return;
    const edits = page.edits;
    if (ref.kind === "new") {
      const list = edits.annotations ?? [];
      const a = list.find((x) => x.id === ref.id);
      if (!a || a.contents === text) return;
      setPageEdits(pageId, {
        ...edits,
        annotations: list.map((x) => (x.id === ref.id ? { ...x, contents: text, date: now() } : x)),
      });
      return;
    }
    const info = fileAnnots(page).find((x) => x.index === ref.index);
    if (!info || info.truncated || info.contents === text) return;
    // Keeps a move made earlier.
    const prev = (edits.changedAnnots ?? []).find((c) => c.index === ref.index);
    setPageEdits(pageId, {
      ...edits,
      changedAnnots: [
        ...(edits.changedAnnots ?? []).filter((c) => c.index !== ref.index),
        { ...prev, index: ref.index, contents: text, date: now() },
      ],
    });
  };

  /** Moves a note or drawing so its top-left corner is at `at` (display space, kept on the page). */
  const moveComment = (pageId: string, ref: AnnotRef, at: Point) => {
    const page = pageById(pageId);
    if (!page) return;
    const info = docs.get(page.docId)?.pages[page.pageIndex] ?? FALLBACK_SIZE;
    const existing = cachedPageAnnots(page.docId, page.pageIndex)?.annots ?? [];
    const next = moveAnnot(page.edits, ref, at, info, existing, now());
    if (next) setPageEdits(pageId, next);
  };

  /** Arrow keys: nudges the selected note or drawing 1 pt (10 with Shift) as seen on screen. */
  const nudgeAnnot = (key: string, big: boolean) => {
    if (!annotSel) return false;
    const page = pageById(annotSel.pageId);
    if (!page) return false;
    const ref = annotSel.ref;
    const a =
      ref.kind === "new"
        ? (page.edits.annotations ?? []).find((x) => x.id === ref.id)
        : fileAnnots(page).find((x) => x.index === ref.index);
    if (!a || !isMovable(a)) return false;
    const pos = "rect" in a ? a.rect : annotBounds(a);
    const step = big ? 10 : 1;
    const [sx, sy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[key]!;
    const info = docs.get(page.docId)?.pages[page.pageIndex] ?? FALLBACK_SIZE;
    // A step on screen, turned back into the page's own (unrotated) space.
    const o = toUnrotated(0, 0, page.rotation, info.width, info.height);
    const d = toUnrotated(sx, sy, page.rotation, info.width, info.height);
    moveComment(annotSel.pageId, ref, { x: pos.x + d.x - o.x, y: pos.y + d.y - o.y });
    return true;
  };

  const removeAnnot = (pageId: string, ref: AnnotRef) => {
    const page = pageById(pageId);
    setAnnotSel(null);
    if (!page) return;
    const edits = page.edits;
    if (ref.kind === "new") {
      setPageEdits(pageId, { ...edits, annotations: (edits.annotations ?? []).filter((a) => a.id !== ref.id) });
      return;
    }
    // The note goes with its popup and its replies, or they would be left behind.
    const gone = deletionSet(cachedPageAnnots(page.docId, page.pageIndex)?.annots ?? [], ref.index);
    const drop = new Set(gone);
    setPageEdits(pageId, {
      ...edits,
      removedAnnots: [...new Set([...edits.removedAnnots, ...gone])],
      changedAnnots: (edits.changedAnnots ?? []).filter((c) => !drop.has(c.index)),
    });
  };

  const copySelection = () => {
    const t = textSel?.sel.text;
    if (!t) return;
    navigator.clipboard.writeText(t).then(
      () => toast("Text copied"),
      (e) => toastError("Couldn't copy text", errorMessage(e)),
    );
  };

  /** Shows a comment: scrolls its page so it is in view, and opens its card. */
  const openAnnot = (pageId: string, ref: AnnotRef, rect: Rect) => {
    const i = indexById.get(pageId);
    if (i == null) return;
    const page = pages[i];
    const info = docs.get(page.docId)?.pages[page.pageIndex] ?? FALLBACK_SIZE;
    const r = boxToRotated(rect, page.rotation, info.width, info.height);
    scrollToIndex(i, Math.max(PAD / 2, vh / 3 - r.y * geo.scale));
    // The tool stays (only the user picks a tool, as in Lumia): with Add text,
    // which doesn't work with comments, opening one only scrolls to it.
    if (!comments) return;
    setTextSel(null);
    setAnnotSel({ pageId, ref });
  };

  // ---------- find in document (read view) ----------

  const findOpen = props.findRequest > 0;
  const [findQuery, setFindQuery] = useState("");
  const [found, setFound] = useState<Found>(NOTHING_FOUND);
  const [hitIndex, setHitIndex] = useState(0);
  // The search reads the file's text, so it only restarts when the pages change,
  // not on every edit to one of them.
  const pageKey = useMemo(() => pages.map((p) => p.id).join(), [pages]);
  const findTerm = findOpen ? findQuery.trim() : "";
  useEffect(() => {
    setHitIndex(0);
    if (!findTerm) {
      setFound(NOTHING_FOUND);
      return;
    }
    const signal = { cancelled: false };
    setFound({ hits: [], capped: false, searching: true });
    // Wait for a pause in typing before asking the worker for text.
    const timer = setTimeout(() => {
      void findInPages(live.current.pages, findTerm, signal, (hits) => {
        if (!signal.cancelled) setFound({ hits, capped: false, searching: true });
      }).then((r) => {
        if (!signal.cancelled) setFound({ ...r, searching: false });
      });
    }, FIND_DELAY_MS);
    return () => {
      signal.cancelled = true;
      clearTimeout(timer);
    };
  }, [findTerm, pageKey]);

  /** Scrolls so a match is a third of the way down the view. */
  const showHit = (hit: Hit) => {
    const i = indexById.get(hit.pageId);
    if (i == null) return;
    const page = pages[i];
    const info = docs.get(page.docId)?.pages[page.pageIndex] ?? FALLBACK_SIZE;
    const r = boxToRotated(hit.rects[0], page.rotation, info.width, info.height);
    scrollToIndex(i, Math.max(PAD / 2, vh / 3 - r.y * geo.scale));
  };
  /** Next and previous wrap around. */
  const goToHit = (n: number) => {
    const count = found.hits.length;
    if (count === 0) return;
    const i = ((n % count) + count) % count;
    setHitIndex(i);
    showHit(found.hits[i]);
  };
  // The first matches to arrive: start at the first one on or after the page being read.
  const hasHits = found.hits.length > 0;
  useEffect(() => {
    if (!hasHits) return;
    const first = found.hits.findIndex((h) => (indexById.get(h.pageId) ?? -1) >= currentIndex);
    goToHit(Math.max(0, first));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasHits]);

  const findByPage = useMemo(() => {
    const byPage = new Map<string, FindMarks>();
    found.hits.forEach((hit, n) => {
      let marks = byPage.get(hit.pageId);
      if (!marks) byPage.set(hit.pageId, (marks = { rects: [], active: -1 }));
      if (n === hitIndex) marks.active = marks.rects.length;
      marks.rects.push(hit.rects);
    });
    return byPage;
  }, [found.hits, hitIndex]);

  /** Goes to a bookmark: its page, with `y` (display space of the page) near the top. */
  const jumpTo = (i: number, y: number | null) => {
    const page = pages[i];
    if (!page) return;
    const info = docs.get(page.docId)?.pages[page.pageIndex] ?? FALLBACK_SIZE;
    // Pages show turned; turned a quarter, the bookmark's y is across the page,
    // so it goes to the top.
    let r = y;
    if (r != null && page.rotation !== 0) {
      r = page.rotation === 180 ? info.height - r : null;
    }
    scrollToIndex(i, r == null ? PAD / 2 : PAD / 2 - r * geo.scale);
  };

  // ---------- page callbacks (one stable object, so pages can be memoised) ----------

  const h = {
    select(pageId: string, s: Selection | null) {
      if (pick) setPick(null);
      setSel(s ? { pageId, sel: s } : null);
    },
    clickParagraph(pageId: string, para: Paragraph) {
      if (pick) {
        if (pageId === pickTargetId) void completePick(pageId, para);
        else setPick(null);
        return;
      }
      startEditParagraph(pageId, para);
    },
    editBlock: startEditBlock,
    clickEmpty(pageId: string, pt: { x: number; y: number }) {
      if (pick) return setPick(null);
      if (tool === "equation") {
        setSel(null);
        setEqEdit({ pageId, at: pt, target: null });
        return;
      }
      if (tool === "text") {
        setEditing({
          pageId,
          e: {
            paragraph: null,
            isNew: true,
            draft: {
              id: newBlockId("text"),
              x: round2(pt.x),
              baseline: round2(pt.y + 12 * 0.8),
              width: null,
              text: "",
              font: { family: "Helvetica", bold: false, italic: false },
              size: 12,
              color: [0, 0, 0],
              lineHeight: 1.2,
              align: "left",
            },
          },
        });
        // Add text stays picked: the next click places another box.
        return;
      }
      setSel(null);
    },
    editEquation(pageId: string, target: { kind: "new"; eq: Equation } | { kind: "file"; eq: EquationInfo }) {
      const at = target.kind === "new" ? { x: target.eq.x, y: target.eq.y } : { x: target.eq.bounds.x, y: target.eq.bounds.y };
      setEqEdit({ pageId, at, target });
    },
    moveEquation(pageId: string, eq: Equation, dx: number, dy: number) {
      const page = pageById(pageId);
      if (!page) return;
      const moved = { ...eq, x: round2(eq.x + dx), y: round2(eq.y + dy) };
      setPageEdits(pageId, { ...page.edits, equations: (page.edits.equations ?? []).map((q) => (q.id === eq.id ? moved : q)) });
    },
    moveObjects(pageId: string, indices: number[], dx: number, dy: number) {
      const page = pageById(pageId);
      if (page) setPageEdits(pageId, withMove(page.edits, indices, dx, dy));
    },
    moveBlock(pageId: string, b: TextBlock, dx: number, dy: number) {
      updateBlock(pageId, { ...b, x: round2(b.x + dx), baseline: round2(b.baseline + dy) });
    },
    changeDraft(d: TextBlock) {
      const now = editingNow.current;
      if (now) editingNow.current = { ...now, e: { ...now.e, draft: d } };
      setEditing((cur) => (cur ? { ...cur, e: { ...cur.e, draft: d } } : cur));
    },
    finishEditing,
    fitDraft() {
      void fitDraft();
    },
    fitWidth,
    pushBelow() {
      void pushBelow();
    },
    fillField(pageId: string, edits: PageEdits, merge: string) {
      props.onChangeEdits([{ id: pageId, edits }], undefined, merge);
    },
    error(message: string, reason?: string) {
      toastError(message, reason);
    },
  };
  const handlers = useRef(h);
  handlers.current = h;

  const ah = {
    select(pageId: string, ref: AnnotRef | null) {
      // A new note being written is closed (its card saves what was typed), and a
      // picked text box or object lets go: one thing is picked at a time.
      if (ref) {
        setNoteDraft(null);
        if (!pick) setSel(null);
      }
      setAnnotSel(ref ? { pageId, ref } : null);
      setTextSel(null);
    },
    add: addAnnot,
    placeNote(pageId: string, at: Point) {
      setAnnotSel(null);
      setTextSel(null);
      setNoteDraft({
        pageId,
        annot: stamp({
          id: "",
          kind: "note",
          x: at.x,
          y: at.y,
          color: style.note,
          opacity: 1,
          contents: "",
          author,
          date: "",
        }),
      });
    },
    selectText(pageId: string, sel: TextSel | null) {
      setTextSel(sel ? { pageId, sel } : null);
      if (sel) setAnnotSel(null);
    },
    commitText: commitAnnotText,
    commitDraft,
    cancel() {
      setNoteDraft(null);
      setAnnotSel(null);
    },
    dismiss() {
      // A click on nothing with the Pointer also lets go of a text box or paragraph.
      const open = !!(noteDraft || annotSel || textSel || sel);
      setNoteDraft(null);
      setAnnotSel(null);
      setTextSel(null);
      // A click off the paragraphs while linking cancels the link, as before.
      if (pick) setPick(null);
      else setSel(null);
      return open;
    },
    remove: removeAnnot,
    move: moveComment,
    highlightSelection() {
      if (!textSel) return;
      const { pageId, sel: t } = textSel;
      addAnnot(
        pageId,
        { id: "", kind: "highlight", rects: t.rects, color: style.highlight, opacity: 1, contents: "", author, date: "" },
        true,
      );
    },
    copySelection,
    error(message: string, reason?: string) {
      toastError(message, reason);
    },
  };
  const annotHandlers = useRef(ah);
  annotHandlers.current = ah;
  const annotActions = useMemo<AnnotActions>(
    () => ({
      select: (a, b) => annotHandlers.current.select(a, b),
      add: (a, b, c) => annotHandlers.current.add(a, b, c),
      placeNote: (a, b) => annotHandlers.current.placeNote(a, b),
      selectText: (a, b) => annotHandlers.current.selectText(a, b),
      commitText: (a, b, c) => annotHandlers.current.commitText(a, b, c),
      commitDraft: (a, b, c) => annotHandlers.current.commitDraft(a, b, c),
      cancel: () => annotHandlers.current.cancel(),
      dismiss: () => annotHandlers.current.dismiss(),
      remove: (a, b) => annotHandlers.current.remove(a, b),
      move: (a, b, c) => annotHandlers.current.move(a, b, c),
      highlightSelection: () => annotHandlers.current.highlightSelection(),
      copySelection: () => annotHandlers.current.copySelection(),
      error: (m, r) => annotHandlers.current.error(m, r),
    }),
    [],
  );
  const actions = useMemo<SurfaceActions>(
    () => ({
      select: (a, b) => handlers.current.select(a, b),
      clickParagraph: (a, b) => handlers.current.clickParagraph(a, b),
      editEquation: (a, b) => handlers.current.editEquation(a, b),
      moveEquation: (a, b, c, d) => handlers.current.moveEquation(a, b, c, d),
      editBlock: (a, b) => handlers.current.editBlock(a, b),
      clickEmpty: (a, b) => handlers.current.clickEmpty(a, b),
      moveBlock: (a, b, c, d) => handlers.current.moveBlock(a, b, c, d),
      moveObjects: (a, b, c, d) => handlers.current.moveObjects(a, b, c, d),
      changeDraft: (d) => handlers.current.changeDraft(d),
      finishEditing: (c) => handlers.current.finishEditing(c),
      fitDraft: () => handlers.current.fitDraft(),
      fitWidth: () => handlers.current.fitWidth(),
      pushBelow: () => handlers.current.pushBelow(),
      fillField: (a, b, c) => handlers.current.fillField(a, b, c),
      error: (m, r) => handlers.current.error(m, r),
    }),
    [],
  );

  // ---------- keyboard ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (draft || editing) return;
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, select") || document.querySelector(".modal-backdrop")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        setZoom((z) => Math.min(MAX_ZOOM, round2(z * 1.2)));
        return;
      }
      if (mod && e.key === "-") {
        e.preventDefault();
        setZoom((z) => Math.max(MIN_ZOOM, round2(z / 1.2)));
        return;
      }
      if (mod && e.key === "0") {
        e.preventDefault();
        setZoom(1);
        return;
      }
      if (comments && mod && e.key.toLowerCase() === "c" && textSel) {
        e.preventDefault();
        copySelection();
        return;
      }
      if (mod || e.altKey) return;
      if ((e.key === "Delete" || e.key === "Backspace") && comments && annotSel) {
        e.preventDefault();
        removeAnnot(annotSel.pageId, annotSel.ref);
      } else if ((e.key === "Delete" || e.key === "Backspace") && editMode && sel) {
        e.preventDefault();
        deleteSelection();
      } else if (e.key.startsWith("Arrow") && comments && nudgeAnnot(e.key, e.shiftKey)) {
        e.preventDefault();
      } else if (e.key === "Escape") {
        // Close the innermost thing open; with nothing open, back to the Pointer.
        if (noteDraft) setNoteDraft(null);
        else if (textSel) setTextSel(null);
        else if (annotSel) setAnnotSel(null);
        else if (pick) setPick(null);
        else if (sel) setSel(null);
      } else if (e.key === "v" || e.key === "V") {
        props.onTool("pointer");
      } else if (e.key === "t" || e.key === "T") {
        props.onTool("text");
      } else if (e.key === "e" || e.key === "E") {
        props.onTool("equation");
      } else if (e.key === "Enter" && editMode && sel?.sel.kind === "block") {
        const id = sel.sel.id;
        const b = pageById(sel.pageId)?.edits.blocks.find((x) => x.id === id);
        if (b) startEditBlock(sel.pageId, b);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---------- render ----------

  const over = vh * 0.75;
  const mounted = new Set<number>();
  if (pages.length) {
    for (let i = pageAt(scrollTop - over); i < pages.length && geo.tops[i] <= scrollTop + vh + over; i++) mounted.add(i);
  }
  // Pages with open work stay mounted even when scrolled away.
  for (const id of [
    editing?.pageId,
    draft?.link.a.pageId,
    draft?.link.b.pageId,
    pickTargetId,
    annotSel?.pageId,
    noteDraft?.pageId,
    textSel?.pageId,
  ]) {
    const i = id ? indexById.get(id) : undefined;
    if (i != null) mounted.add(i);
  }

  const selPage = sel ? pageById(sel.pageId) : undefined;
  const focusPage = selPage ?? pages[currentIndex];
  const selBlock =
    sel?.sel.kind === "block" ? selPage?.edits.blocks.find((b) => b.id === (sel.sel as { id: string }).id) ?? null : null;
  const selLink = selBlock ? findLinkForBlock(links, selBlock.id) : null;
  const numberOf = (id: string) => (indexById.get(id) ?? -1) + 1;
  const selIndex = sel ? indexById.get(sel.pageId) ?? -1 : -1;

  /** A rectangle on a page (points, unrotated) in the scrolled content's px, as shown. */
  const shownRect = (pageId: string, rect: Rect) => {
    const i = indexById.get(pageId);
    if (i == null) return null;
    const page = pages[i];
    const info = docs.get(page.docId)?.pages[page.pageIndex] ?? FALLBACK_SIZE;
    const d = boxToRotated(rect, page.rotation, info.width, info.height);
    const left = Math.max(PAD, Math.round((geo.contentW - Math.round(geo.sizes[i].width * geo.scale)) / 2));
    return { x: left + d.x * geo.scale, y: geo.tops[i] + d.y * geo.scale, width: d.width * geo.scale, height: d.height * geo.scale };
  };

  // The text callout (Jasper, 2026-12-14): a text box or paragraph, picked or
  // being typed, gets its panel above it on the page. Typing, it edits the draft;
  // a picked paragraph shows the draft it would become, and a change opens it for
  // typing with that change.
  const calloutPara = editing ? editing.e.paragraph : sel?.sel.kind === "para" ? sel.sel.para : null;
  const calloutBlock = editing ? editing.e.draft : selBlock ?? (calloutPara ? paragraphDraft(calloutPara, "para-picked") : null);
  const textCallout =
    !editMode || draft
      ? null
      : editing
        ? shownRect(editing.pageId, estimateBlockBox(editing.e.draft))
        : sel && calloutBlock
          ? shownRect(sel.pageId, calloutPara ? calloutPara.bounds : estimateBlockBox(calloutBlock))
          : null;
  // A text object or watermark gets its panel the same way (Jasper, 2026-12-14),
  // at the object's box on screen; a diagonal watermark's box covers most of the
  // page, so the callout may sit over it, kept on screen.
  const calloutLoose = editMode && !draft && sel?.sel.kind === "loose" ? sel.sel.loose : null;
  const calloutImage = editMode && !draft && sel?.sel.kind === "image" ? sel.sel.image : null;
  const calloutReplaced =
    !!calloutImage && !!selPage?.edits.replacedImages?.some((r) => r.index === calloutImage.objectIndex);
  const callout =
    textCallout ??
    (calloutLoose && sel ? shownRect(sel.pageId, calloutLoose.bounds) : null) ??
    (calloutImage && sel ? shownRect(sel.pageId, calloutImage.bounds) : null);

  // The equation editor's callout, at the equation (or where a new one goes).
  const eqBox = (open: NonNullable<typeof eqEdit>): Rect => {
    const t = open.target;
    if (t?.kind === "file") return t.eq.bounds;
    if (t?.kind === "new") return { x: t.eq.x, y: t.eq.y, width: t.eq.width * t.eq.size, height: t.eq.height * t.eq.size };
    return { x: open.at.x, y: open.at.y, width: 1, height: 1 };
  };
  const eqCallout = editMode && eqEdit ? shownRect(eqEdit.pageId, eqBox(eqEdit)) : null;

  const atFit = zoom === 1;
  const zoomOut = () => setZoom((v) => Math.max(MIN_ZOOM, round2(v / 1.2)));
  const zoomIn = () => setZoom((v) => Math.min(MAX_ZOOM, round2(v * 1.2)));
  /** A zoom typed as a percentage of the printed size (what the field shows). */
  const zoomTo = (percent: number) =>
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (percent / 100) * PX_PER_PT / z / geo.fit)));
  const percent = zoomPercent(geo.scale, z);

  // Commands: run what was asked, and say what can run.
  const [pageRequest, setPageRequest] = useState(0);
  const [pageField, setPageField] = useState(true);
  const runView = useRef<(a: ViewAction) => void>(() => {});
  runView.current = (a) => {
    if (a === "zoomIn") zoomIn();
    else if (a === "zoomOut") zoomOut();
    else if (a === "fit") setZoom(1);
    else if (a === "actual") zoomTo(100);
    else setPageRequest((n) => n + 1);
  };
  // A view that mounts later (another tab, back from Organize) leaves the
  // last request alone.
  const requested = props.viewRequest;
  const seenRequest = useRef(requested);
  useEffect(() => {
    if (!requested || requested === seenRequest.current) return;
    seenRequest.current = requested;
    runView.current(requested.action);
  }, [requested]);
  const atActual = percent === 100;
  const onViewState = props.onViewState;
  useEffect(() => {
    onViewState?.({ atFit, atActual, pageField });
  }, [onViewState, atFit, atActual, pageField]);

  return (
    <div className="relative h-full min-h-0 flex">
      <Filmstrip
          pages={pages}
          docs={docs}
          watermark={props.watermark}
          current={currentIndex}
          onJump={(i) => scrollToIndex(i)}
          tab={stripTab}
          onTab={setStripTab}
          outline={<OutlinePanel pages={pages} docs={docs} current={currentIndex} onJump={jumpTo} />}
          marks={<MarksPanel pages={pages} docs={docs} onOpen={openAnnot} onScanned={() => setScanned((n) => n + 1)} />}
        />
      <div
        className="doc-area relative flex-1 min-w-0 min-h-0 flex bg-content"
        style={{ marginLeft: SIDEBAR_ROOM }}
      >
        <div className="doc-scroll relative flex-1 min-w-0 min-h-0 overflow-auto outline-none" ref={scrollRef} tabIndex={0} onScroll={onScroll}>
          {/* The bottom margin keeps the last page clear of the reading bar. */}
          <div className="relative mb-[92px]" style={{ height: geo.total, width: geo.contentW }}>
            {measured !== null && [...mounted].map((i) => {
              const page = pages[i];
              const size = geo.sizes[i];
              const w = Math.round(size.width * geo.scale);
              // The page being read first, then the rest on screen, then the overscan.
              const onScreen = geo.tops[i] < scrollTop + vh && geo.tops[i] + geo.heights[i] > scrollTop;
              const rank = Math.abs(i - currentIndex) + (onScreen ? 0 : pages.length);
              return (
                <PageSurface
                  key={page.id}
                  page={page}
                  number={i + 1}
                  width={size.width}
                  height={size.height}
                  top={geo.tops[i]}
                  left={Math.max(PAD, Math.round((geo.contentW - w) / 2))}
                  scale={geo.scale}
                  mode={mode}
                  comments={comments}
                  addable={addable}
                  tool={tool}
                  watermark={props.watermark}
                  edits={preview?.get(page.id) ?? page.edits}
                  selection={sel?.pageId === page.id ? sel.sel : null}
                  editing={editing?.pageId === page.id ? editing.e : null}
                  linkedBlocks={linkedByPage.get(page.id) ?? null}
                  pickTarget={pickTargetId === page.id}
                  rank={rank}
                  locked={!!draft}
                  actions={actions}
                  readTool={readTool}
                  annotStyle={style}
                  author={author}
                  annotSelected={annotSel?.pageId === page.id ? annotSel.ref : null}
                  noteDraft={noteDraft?.pageId === page.id ? noteDraft.annot : null}
                  textSel={textSel?.pageId === page.id ? textSel.sel : null}
                  find={findByPage.get(page.id) ?? null}
                  annotActions={annotActions}
                />
              );
            })}
            {eqCallout && eqEdit && (
              <TextCallout
                anchor={eqCallout}
                view={{
                  x: scrollLeft,
                  y: scrollTop + (findOpen ? FIND_ROOM : 0),
                  width: vw,
                  height: vh - (findOpen ? FIND_ROOM : 0) - BAR_ROOM,
                }}
                typing={false}
                onLeave={() => {}}
                onRefocus={() => {}}
                width="fit"
              >
                <EquationEditor
                  key={`${eqEdit.pageId}/${eqEdit.at.x},${eqEdit.at.y}`}
                  initial={eqInitial(eqEdit.target)}
                  isNew={!eqEdit.target}
                  onCommit={commitEquation}
                  onCancel={() => setEqEdit(null)}
                  onDelete={eqEdit.target ? deleteEquation : undefined}
                  rebuilt={eqEdit.target?.kind === "file" && !!eqEdit.target.eq.rebuilt}
                />
              </TextCallout>
            )}
            {callout && !eqEdit && (
              <TextCallout
                anchor={callout}
                // The part of the document on screen, between the Find bar (while it
                // shows) and the document bar.
                view={{
                  x: scrollLeft,
                  y: scrollTop + (findOpen ? FIND_ROOM : 0),
                  width: vw,
                  height: vh - (findOpen ? FIND_ROOM : 0) - BAR_ROOM,
                }}
                typing={!!editing}
                onLeave={() => handlers.current.finishEditing(false)}
                onRefocus={() => document.querySelector<HTMLElement>(".inline-editor")?.focus({ preventScroll: true })}
                width={calloutLoose ? "fit" : undefined}
              >
                <Inspector
                  fonts={props.fonts}
                  pageNumber={focusPage ? numberOf(focusPage.id) : null}
                  block={calloutBlock}
                  linked={
                    !editing && selLink
                      ? { pageA: numberOf(selLink.link.a.pageId), pageB: numberOf(selLink.link.b.pageId) }
                      : null
                  }
                  paragraph={calloutPara}
                  loose={calloutLoose}
                  image={calloutImage}
                  imageReplaced={calloutReplaced}
                  onReplaceImage={() => void replaceImage()}
                  onUpdateBlock={(b) => {
                    if (editing) handlers.current.changeDraft(b);
                    else if (sel && calloutPara) startEditParagraph(sel.pageId, calloutPara, { ...b, id: newBlockId("para") });
                    else if (sel) updateBlock(sel.pageId, b);
                  }}
                  onDelete={deleteSelection}
                  onUnlink={() => selLink && unlink(selLink.link)}
                  onLinkNext={calloutPara && sel?.sel.kind === "para" && pages[selIndex + 1] ? () => startPick(1) : null}
                  onLinkPrev={calloutPara && sel?.sel.kind === "para" && selIndex > 0 ? () => startPick(-1) : null}
                  onRemoveEverywhere={() => {
                    if (!calloutLoose || !selPage) return;
                    props.onRemoveEverywhere(calloutLoose.text, selPage.docId, { pageId: selPage.id, objectIndex: calloutLoose.objectIndex });
                    setSel(null);
                  }}
                  more={more}
                  onMore={setMore}
                  onFieldDone={
                    editing
                      ? () => document.querySelector<HTMLElement>(".inline-editor")?.focus({ preventScroll: true })
                      : undefined
                  }
                />
              </TextCallout>
            )}
          </div>
        </div>
        <div className="absolute left-2.5 right-2.5 bottom-5 z-10">
          <DocumentBar
            mode={props.mode}
            tool={props.tool}
            onTool={props.onTool}
            style={props.annotStyle}
            onStyle={props.onAnnotStyle}
            watermark={!!props.watermark}
            onWatermark={props.onWatermark}
            watermarksFound={props.watermarksFound}
            restore={{
              page: focusPage ? numberOf(focusPage.id) : 1,
              disabled: !focusPage || editsAreEmpty(focusPage.edits),
              run: () => {
                if (!focusPage) return;
                setPageEdits(focusPage.id, EMPTY_EDITS);
                setSel(null);
              },
            }}
            page={currentIndex + 1}
            pageCount={pages.length}
            paper={paper}
            onPage={(n) => scrollToIndex(n - 1)}
            zoomPercent={percent}
            onZoomTo={zoomTo}
            onZoomOut={zoomOut}
            onZoomIn={zoomIn}
            atFit={atFit}
            onFit={() => setZoom(1)}
            findOpen={findOpen}
            onFind={props.onFind}
            pageRequest={pageRequest}
            onPageField={setPageField}
            canUndo={props.canUndo}
            canRedo={props.canRedo}
            onUndo={props.onUndo}
            onRedo={props.onRedo}
          />
        </div>
        {findOpen && (
          <FindBar
            query={findQuery}
            onQuery={setFindQuery}
            count={found.hits.length}
            index={hitIndex}
            searching={found.searching}
            capped={found.capped}
            onNext={() => goToHit(hitIndex + 1)}
            onPrev={() => goToHit(hitIndex - 1)}
            onClose={props.onFindClose}
            request={props.findRequest}
          />
        )}
        {pick && pickTargetId && (
          <PickToast
            message={`Click where this text ${pick.dir === 1 ? "continues" : "starts"} on page ${numberOf(pickTargetId)}`}
            onCancel={() => setPick(null)}
          />
        )}
      </div>

      {draft && (
        <div
          className={`absolute z-20 flex ${findOpen ? "top-[72px] max-h-[calc(100%-174px)]" : "top-2.5 max-h-[calc(100%-112px)]"}`}
          style={{ right: 10 }}
        >
          <LinkEditor
            pageA={numberOf(draft.link.a.pageId)}
            pageB={numberOf(draft.link.b.pageId)}
            text={draft.text}
            split={draft.splitFor === draft.text ? draft.split : null}
            capacityA={draft.link.a.capacity}
            capacityB={draft.link.b.capacity}
            busy={draft.busy}
            error={draft.error}
            isNew={draft.isNew}
            onChange={(text) => setDraft({ ...draft, text, busy: true })}
            onDone={() => void applyDraft()}
            onCancel={() => setDraft(null)}
          />
        </div>
      )}
    </div>
  );
}

/** First page whose bottom edge is at or below `y`. */
function pageAtIn(g: { tops: number[]; heights: number[] }, y: number): number {
  let lo = 0;
  let hi = g.tops.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (g.tops[mid] + g.heights[mid] < y) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo);
}


/** While a paragraph link waits for its other half: an info toast that stays until
 *  the pick ends, with Cancel. Dismissed then, unless another toast replaced it. */
function PickToast(props: { message: string; onCancel: () => void }) {
  const shown = useToast();
  const id = useRef(0);
  const ours = useRef(false);
  ours.current = !!shown && shown.id === id.current;
  const cancel = useRef(props.onCancel);
  cancel.current = props.onCancel;
  useEffect(() => {
    id.current = toast(props.message, {
      kind: "info",
      duration: 0,
      action: (
        <button
          type="button"
          className="h-6 px-3 rounded-md bg-elevated border border-line text-xs font-medium text-fg-secondary hover:bg-elevated-hover hover:text-fg"
          onClick={() => cancel.current()}
        >
          Cancel
        </button>
      ),
    });
    ours.current = true;
    return () => {
      if (ours.current) dismissToast();
    };
  }, [props.message]);
  return null;
}

type StripTab = "pages" | "outline" | "marks";

/** Comments in the tab, once every page's have been read (the Comments panel reads
 *  them); null until then. */
function commentCount(pages: PageItem[]): number | null {
  let n = 0;
  for (const page of pages) {
    const listed = cachedPageAnnots(page.docId, page.pageIndex);
    if (!listed) return null;
    n += visibleAnnots(listed.annots, page.edits).filter((a) => a.inReplyTo == null).length;
    n += page.edits.annotations?.length ?? 0;
  }
  return n;
}

/** Bookmarks in the tab's documents, once each outline has been read; else null. */
function bookmarkCount(pages: PageItem[]): number | null {
  let n = 0;
  for (const id of new Set(pages.map((p) => p.docId))) {
    const o = cachedOutline(id);
    if (!o) return null;
    n += o.items.length;
  }
  return n;
}

/** Left panel: page thumbnails, the outline (bookmarks) and comments. */
function Filmstrip(props: {
  pages: PageItem[];
  docs: Map<number, DocInfo>;
  watermark: Watermark | null;
  current: number;
  onJump: (index: number) => void;
  tab: StripTab;
  onTab: (tab: StripTab) => void;
  outline: ReactNode;
  marks: ReactNode;
}) {
  const { tab, onTab: setTab } = props;
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the current page's thumbnail in view.
  useEffect(() => {
    const box = listRef.current;
    const el = box?.querySelector<HTMLElement>(`[data-index="${props.current}"]`);
    if (!box || !el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top - 12;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight + 12;
  }, [props.current, tab]);

  // Icon tabs (Lumia's History panel); the count rides in the tooltip.
  const tip = (title: string, n: number | null) => (n == null ? title : `${title}: ${n > 999 ? "999+" : n}`);
  const options: { key: StripTab; title: string; icon: IconName; tip: string }[] = [
    { key: "pages", title: "Pages", icon: "file_text", tip: tip("Pages", props.pages.length) },
    { key: "outline", title: "Outline", icon: "outline", tip: tip("Outline", bookmarkCount(props.pages)) },
    { key: "marks", title: "Comments", icon: "note", tip: tip("Comments", commentCount(props.pages)) },
  ];

  return (
    <aside
      // Lumia's side panel: floating, 10px in, its own frame, always pinned
      // (Jasper, 2026-12-11): it reaches the bar's bottom edge, 20px up.
      className="absolute z-30 left-2.5 top-2.5 min-h-0 flex flex-col bg-toolbar rounded-lg ring-1 ring-inset ring-line overflow-hidden"
      style={{ width: SIDEBAR_W, bottom: 20 }}
      aria-label="Pages"
    >
      <div className="flex items-center h-12 px-2.5 flex-shrink-0 border-b border-line">
        <Segmented stretch value={tab} onChange={setTab} options={options} />
      </div>
      {tab === "pages" ? (
        <div className="relative flex-1 min-h-0 overflow-y-auto px-2.5 pt-1 pb-4 flex flex-col items-center gap-3" ref={listRef}>
          {props.pages.map((page, i) => (
            <FilmThumb
              key={page.id}
              page={page}
              index={i}
              doc={props.docs.get(page.docId)}
              watermark={props.watermark}
              active={i === props.current}
              onJump={props.onJump}
            />
          ))}
        </div>
      ) : (
        <div className="relative flex-1 min-h-0 overflow-y-auto px-2.5 pt-1 pb-4">
          {tab === "outline" ? props.outline : props.marks}
        </div>
      )}
    </aside>
  );
}

/** A page in the left panel: Nova's thumbnail card. The page on a content well with
 *  an inset line edge (the selection ring on the current page), its number under it. */
const FilmThumb = memo(function FilmThumb(p: {
  page: PageItem;
  index: number;
  doc: DocInfo | undefined;
  watermark: Watermark | null;
  active: boolean;
  onJump: (index: number) => void;
}) {
  const [ref, visible] = useVisible<HTMLButtonElement>();
  const info = p.doc?.pages[p.page.pageIndex] ?? FALLBACK_SIZE;
  const size = displaySize(info, p.page.rotation);
  const height = Math.round((STRIP_W * size.height) / size.width);
  const { url, error } = useThumbnail(thumbRequest(p.page, STRIP_W, p.watermark), visible);
  const edited = !editsAreEmpty(p.page.edits);
  return (
    <button
      ref={ref}
      data-index={p.index}
      className="film-thumb group/thumb flex-shrink-0 flex flex-col items-center gap-1.5"
      onClick={() => p.onJump(p.index)}
      aria-label={`Go to page ${p.index + 1}`}
      aria-current={p.active ? "page" : undefined}
    >
      <span className="film-img relative bg-content flex items-center justify-center" style={{ width: STRIP_W, height }}>
        {/* Off-screen images stay mounted (CLAUDE.md › Memory). */}
        {url ? (
          <img className="block w-full h-full object-contain" src={url} alt="" draggable={false} decoding="async" />
        ) : (
          error && <Icon name="file_x" className="text-[20px] text-fg-tertiary" />
        )}
        <span
          className={`absolute inset-0 pointer-events-none ${
            p.active ? "selection-ring" : "ring-1 ring-inset ring-line group-hover/thumb:ring-line-strong"
          }`}
        />
      </span>
      <span className="h-4 flex items-center gap-1.5 text-[10px] font-medium text-fg-secondary tabular-nums">
        {p.index + 1}
        {edited && <span className="w-1.5 h-1.5 rounded-full bg-accent" data-tip="Edited" />}
      </span>
    </button>
  );
});
