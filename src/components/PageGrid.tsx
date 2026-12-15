import { memo, useEffect, useRef, useState } from "react";
import { type MarqueeMode, applyMarquee, hitIds, marqueeRect } from "../lib/marquee";
import type { Point, Rect } from "../lib/types";
import {
  DndContext,
  type DragEndEvent,
  type DragStartEvent,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { requestRender, cached } from "../lib/renderCache";
import type { RenderRequest } from "../lib/api";
import type { Watermark } from "../lib/types";
import { editsAreEmpty } from "../lib/types";
import { type DocInfo, type PageItem, displaySize, turnedInApp } from "../state/workspace";
import { paperName } from "./Shell";
import { Icon } from "./nova/Icon";

interface Props {
  pages: PageItem[];
  docs: Map<number, DocInfo>;
  watermark: Watermark | null;
  selection: Set<string>;
  thumbWidth: number;
  onSelect: (id: string, mode: "single" | "toggle" | "range") => void;
  onMove: (ids: string[], overId: string) => void;
  onOpenEditor: (id: string) => void;
  /** The selection rectangle and a click on empty space set the whole selection. */
  onSetSelection: (ids: Set<string>) => void;
}

/** Pointer travel before a press on empty space becomes a rectangle (dnd-kit's). */
const MARQUEE_START = 6;
/** Near the grid's top or bottom edge the grid scrolls while dragging. */
const EDGE = 40;
const EDGE_SPEED = 12;

/** Device pixels, rounded up to 60 px steps so nearby sizes share cache entries
 *  without rendering (and decoding) far more pixels than the thumbnail shows. */
export function renderWidth(cssWidth: number): number {
  const px = cssWidth * (window.devicePixelRatio || 1);
  return Math.min(1200, Math.ceil(px / 60) * 60);
}

export function thumbRequest(page: PageItem, cssWidth: number, watermark: Watermark | null): RenderRequest {
  return {
    docId: page.docId,
    pageIndex: page.pageIndex,
    width: renderWidth(cssWidth),
    format: "jpeg",
    rotation: page.rotation,
    edits: editsAreEmpty(page.edits) ? null : page.edits,
    watermark,
    priority: "thumb",
  };
}

export function useThumbnail(req: RenderRequest, visible: boolean) {
  const [url, setUrl] = useState<string | undefined>(() => cached(req));
  const [error, setError] = useState(false);
  const key = JSON.stringify(req);
  useEffect(() => {
    if (!visible) return;
    const hit = cached(req);
    if (hit) {
      setUrl(hit);
      return;
    }
    const ctrl = new AbortController();
    requestRender(req, ctrl.signal).then(
      (u) => {
        if (!ctrl.signal.aborted) {
          setUrl(u);
          setError(false);
        }
      },
      (e) => {
        if (!(e instanceof DOMException && e.name === "AbortError") && !ctrl.signal.aborted) setError(true);
      },
    );
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, visible]);
  return { url, error };
}

// One IntersectionObserver for every thumbnail (grid and filmstrip) instead of one
// each: a 1000-page document would otherwise create 2000 observers.
const watchers = new Map<Element, (visible: boolean) => void>();
let sharedObserver: IntersectionObserver | null = null;

function observe(el: Element, onChange: (visible: boolean) => void): () => void {
  sharedObserver ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) watchers.get(e.target)?.(e.isIntersecting);
    },
    { rootMargin: "400px 0px" },
  );
  const io = sharedObserver;
  watchers.set(el, onChange);
  io.observe(el);
  return () => {
    watchers.delete(el);
    io.unobserve(el);
  };
}

/** Whether the element is on screen or within 400 px of it. */
export function useVisible<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return observe(el, setVisible);
  }, []);
  return [ref, visible];
}

interface ThumbProps {
  page: PageItem;
  number: number;
  doc: DocInfo | undefined;
  showFile: boolean;
  watermark: Watermark | null;
  selected: boolean;
  /** Part of the drag under way: drawn in place with a line-strong edge. */
  dragged: boolean;
  width: number;
  onSelect: Props["onSelect"];
  onOpenEditor: Props["onOpenEditor"];
}

/** The card's edge, laid over the page so the page never covers it (Nova ›
 *  Lines and depth): line, line-strong under the pointer, the selection
 *  ring when selected. Cards being dragged stay in place at line-strong. */
/** A merged page's file name gets its tooltip only while it is cut short (as a
 *  tab's name does). Set on pointerover, which React handles before the tooltip
 *  layer's document listener looks for [data-tip]; measuring here keeps the
 *  grid free of a ResizeObserver per card. */
export function tipIfCut(e: React.PointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  if (el.scrollWidth > el.clientWidth) el.dataset.tip = el.textContent ?? "";
  else delete el.dataset.tip;
}

export function edgeClass(selected: boolean, dragged: boolean): string {
  if (dragged) return "ring-1 ring-inset ring-line-strong";
  if (selected) return "shadow-[inset_0_0_0_var(--selection-ring)_var(--color-accent)]";
  return "ring-1 ring-inset ring-line group-hover/card:ring-line-strong";
}

/** The card's well and the line under it, shared by Organize's cards, their drag
 *  copy and Home's cards. `extra` sits in the well (Home's lock icon). */
export function CardBody(p: {
  boxRef?: React.Ref<HTMLDivElement>;
  height: number;
  url: string | undefined;
  error: boolean;
  extra?: React.ReactNode;
  title: string;
  /** Organize's merged page: its file, cut short before the title is. */
  middle?: string | null;
  meta?: string | null;
}) {
  return (
    <>
      <div className="thumb-img relative bg-content" ref={p.boxRef} style={{ height: p.height }}>
        {p.url ? (
          <img src={p.url} alt="" draggable={false} decoding="async" className="block w-full h-full object-contain" />
        ) : (
          p.extra ??
          (p.error && (
            <span
              className="absolute inset-0 flex items-center justify-center"
              role="img"
              aria-label="Couldn't render"
              data-tip="Couldn't render"
            >
              <Icon name="file_x" className="text-[20px] text-fg-tertiary" />
            </span>
          ))
        )}
      </div>
      {/* One line (Jasper, 2026-12-14): the title, a merged page's file (cut short
          first), the meta at the right. */}
      <div className="border-t border-line px-2.5 py-2 flex items-baseline gap-2 min-w-0">
        <span
          className={`text-[11px] font-semibold text-fg ${p.middle ? "whitespace-nowrap flex-shrink-0" : "min-w-0 truncate"}`}
          onPointerOver={p.middle ? undefined : tipIfCut}
        >
          {p.title}
        </span>
        {p.middle && (
          <span className="thumb-file min-w-0 text-[10px] font-medium text-fg-secondary truncate" onPointerOver={tipIfCut}>
            {p.middle}
          </span>
        )}
        {p.meta && (
          <span className="ml-auto text-[10px] font-medium text-fg-secondary whitespace-nowrap flex-shrink-0">{p.meta}</span>
        )}
      </div>
    </>
  );
}

/** Every card's well has A4's portrait shape (Jasper, 2026-12-14), so the grid
 *  lines up; a page of another shape sits centred in it (object-contain). */
export const A4_RATIO = 297 / 210;

function pageHeight(page: PageItem, doc: DocInfo | undefined, width: number) {
  const info = doc?.pages[page.pageIndex] ?? { width: 612, height: 792 };
  const size = displaySize(info, page.rotation);
  return { size, height: Math.round(width * A4_RATIO) };
}

const Thumb = memo(function Thumb(p: ThumbProps) {
  // No glide (Nova › Motion): cards jump to their new places.
  const { attributes, listeners, setNodeRef, transform } = useSortable({ id: p.page.id, transition: null });
  const [boxRef, visible] = useVisible<HTMLDivElement>();
  const { size, height } = pageHeight(p.page, p.doc, p.width);
  const { url, error } = useThumbnail(thumbRequest(p.page, p.width, p.watermark), visible);
  const edited = !editsAreEmpty(p.page.edits);
  // Only turns made here: a page the file already turns opens at that rotation.
  const turned = turnedInApp(p.page.rotation, p.doc?.pages[p.page.pageIndex]);

  return (
    <div
      ref={setNodeRef}
      className={`thumb${p.selected ? " selected" : ""} group/card relative flex-shrink-0 rounded-lg bg-toolbar overflow-hidden touch-none`}
      style={{ transform: CSS.Transform.toString(transform), width: p.width }}
      {...attributes}
      {...listeners}
      onClick={(e) => p.onSelect(p.page.id, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single")}
      onDoubleClick={() => p.onOpenEditor(p.page.id)}
      aria-label={`Page ${p.number}`}
      data-id={p.page.id}
    >
      <CardBody
        boxRef={boxRef}
        height={height}
        url={url}
        error={error}
        title={`Page ${p.number}`}
        middle={p.showFile && p.doc ? p.doc.fileName : null}
        meta={paperName(size.width, size.height)}
      />
      <span
        className={`absolute top-2 left-2 z-[2] w-5 h-5 rounded-full border flex items-center justify-center ${
          // Unpicked, the check is one of the card's hover buttons (Nova ›
          // Cards): shown under the pointer or with keyboard focus, so a grid
          // of dark circles doesn't sit on every white page.
          p.selected
            ? "bg-accent border-accent text-on-accent"
            : "bg-toolbar border-line-strong invisible group-hover/card:visible focus-visible:visible"
        }`}
        role="checkbox"
        aria-checked={p.selected}
        aria-label={`Select page ${p.number}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          p.onSelect(p.page.id, "toggle");
        }}
      >
        {p.selected && <Icon name="check" className="text-[14px]" />}
      </span>
      {(edited || turned !== 0) && (
        // Status tags on a small pill: bare icons would vanish on the white page.
        <span className="absolute top-2 right-2 z-[2] h-5 px-1 rounded-full bg-toolbar border border-line-strong flex items-center gap-1">
          {edited && (
            <span role="img" aria-label="Edited" data-tip="Edited" className="inline-flex">
              <Icon name="edit" className="text-[14px] text-accent-text" />
            </span>
          )}
          {turned !== 0 && (
            <span role="img" aria-label={`Rotated ${turned}°`} data-tip={`${turned}°`} className="inline-flex">
              <Icon name="rotate_right" className="text-[14px] text-fg-secondary" />
            </span>
          )}
        </span>
      )}
      <span className={`absolute inset-0 z-[1] rounded-lg pointer-events-none ${edgeClass(p.selected, p.dragged)}`} />
    </div>
  );
});

/** What follows the pointer while dragging: the top card on `elevated` with
 *  a line-strong edge, and a count badge when it carries several pages. */
function DragCard(p: { page: PageItem; number: number; doc: DocInfo | undefined; showFile: boolean; watermark: Watermark | null; width: number; count: number }) {
  const { size, height } = pageHeight(p.page, p.doc, p.width);
  return (
    <div className="relative cursor-grabbing" style={{ width: p.width }}>
      <div className="relative rounded-lg bg-elevated overflow-hidden">
        <CardBody
          height={height}
          url={cached(thumbRequest(p.page, p.width, p.watermark))}
          error={false}
          title={`Page ${p.number}`}
          middle={p.showFile && p.doc ? p.doc.fileName : null}
          meta={paperName(size.width, size.height)}
        />
        <span className="absolute inset-0 rounded-lg ring-1 ring-inset ring-line-strong pointer-events-none" />
      </div>
      {p.count > 1 && (
        <span
          className="count absolute -top-1 -right-1.5 min-w-3.5 h-3.5 px-0.75 pt-px rounded-full ring-2 ring-content bg-accent text-on-accent font-mono text-[8px] font-semibold flex items-center justify-center"
          aria-label={`${p.count} pages`}
        >
          {p.count}
        </span>
      )}
    </div>
  );
}

export function PageGrid(props: Props) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [dragId, setDragId] = useState<string | null>(null);
  const multiDoc = props.docs.size > 1;

  const onDragStart = (e: DragStartEvent) => setDragId(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setDragId(null);
    if (!e.over || e.active.id === e.over.id) return;
    const active = String(e.active.id);
    const ids = props.selection.has(active)
      ? props.pages.filter((p) => props.selection.has(p.id)).map((p) => p.id)
      : [active];
    props.onMove(ids, String(e.over.id));
  };

  // ---- selection rectangle ----
  const gridRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ start: Point; base: Set<string>; mode: MarqueeMode; active: boolean; last: Point } | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const scrollTimer = useRef<number | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  /** A pointer position in the grid's scrolled content. */
  const toContent = (x: number, y: number): Point => {
    const g = gridRef.current!;
    const r = g.getBoundingClientRect();
    return { x: x - r.left + g.scrollLeft, y: y - r.top + g.scrollTop };
  };
  const update = () => {
    const pr = press.current;
    const g = gridRef.current;
    if (!pr || !g) return;
    const end = toContent(pr.last.x, pr.last.y);
    const rect = marqueeRect(pr.start, end);
    const gr = g.getBoundingClientRect();
    const cards = [...g.querySelectorAll<HTMLElement>("[data-id]")].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.id!, rect: { x: r.left - gr.left + g.scrollLeft, y: r.top - gr.top + g.scrollTop, width: r.width, height: r.height } };
    });
    setMarquee(rect);
    propsRef.current.onSetSelection(applyMarquee(pr.base, hitIds(rect, cards), pr.mode));
  };
  const stopScroll = () => {
    if (scrollTimer.current != null) cancelAnimationFrame(scrollTimer.current);
    scrollTimer.current = null;
  };
  /** While the pointer sits near the top or bottom edge, scroll and keep selecting. */
  const edgeScroll = () => {
    const pr = press.current;
    const g = gridRef.current;
    if (!pr?.active || !g) return stopScroll();
    const r = g.getBoundingClientRect();
    const dy = pr.last.y < r.top + EDGE ? -EDGE_SPEED : pr.last.y > r.bottom - EDGE ? EDGE_SPEED : 0;
    if (dy === 0) return stopScroll();
    g.scrollTop += dy;
    update();
    scrollTimer.current = requestAnimationFrame(edgeScroll);
  };
  useEffect(() => stopScroll, []);

  const onGridDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only empty space: a press on a card is dnd-kit's (reorder) or a click.
    if (e.target !== e.currentTarget || e.button !== 0) return;
    // A press on the grid's own scrollbar is the scrollbar's.
    const g = e.currentTarget;
    const r = g.getBoundingClientRect();
    if (g.clientWidth > 0 && (e.clientX - r.left >= g.clientWidth || e.clientY - r.top >= g.clientHeight)) return;
    // No text selection across the cards while the rectangle is drawn.
    e.preventDefault();
    const mode: MarqueeMode = e.shiftKey ? "add" : e.metaKey || e.ctrlKey ? "flip" : "replace";
    press.current = { start: toContent(e.clientX, e.clientY), base: new Set(props.selection), mode, active: false, last: { x: e.clientX, y: e.clientY } };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onGridMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pr = press.current;
    if (!pr) return;
    // The button was let go somewhere we didn't hear about: the drag is over.
    if ((e.buttons & 1) === 0) return onGridUp();
    pr.last = { x: e.clientX, y: e.clientY };
    const start = gridRef.current!.getBoundingClientRect();
    const sx = pr.start.x + start.left - gridRef.current!.scrollLeft;
    const sy = pr.start.y + start.top - gridRef.current!.scrollTop;
    if (!pr.active && Math.hypot(e.clientX - sx, e.clientY - sy) <= MARQUEE_START) return;
    pr.active = true;
    update();
    if (scrollTimer.current == null) edgeScroll();
  };
  const onGridUp = () => {
    const pr = press.current;
    press.current = null;
    stopScroll();
    setMarquee(null);
    // A click on empty space (no rectangle) clears the selection.
    if (pr && !pr.active && pr.mode === "replace") props.onSetSelection(new Set());
  };

  const groupDrag = dragId != null && props.selection.has(dragId);
  const dragCount = groupDrag ? props.selection.size : 1;
  const dragIndex = dragId == null ? -1 : props.pages.findIndex((p) => p.id === dragId);
  const dragPage = dragIndex >= 0 ? props.pages[dragIndex] : null;

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragId(null)}>
      <SortableContext items={props.pages.map((p) => p.id)} strategy={rectSortingStrategy}>
        <div
          ref={gridRef}
          className="relative h-full overflow-y-auto bg-content p-5 pb-[92px] flex flex-wrap content-start items-start gap-3"
          role="listbox"
          aria-multiselectable
          onPointerDown={onGridDown}
          onPointerMove={onGridMove}
          onPointerUp={onGridUp}
          onPointerCancel={onGridUp}
          onLostPointerCapture={onGridUp}
        >
          {props.pages.map((page, i) => {
            const selected = props.selection.has(page.id);
            return (
              <Thumb
                key={page.id}
                page={page}
                number={i + 1}
                doc={props.docs.get(page.docId)}
                showFile={multiDoc}
                watermark={props.watermark}
                selected={selected}
                dragged={page.id === dragId || (groupDrag && selected)}
                width={props.thumbWidth}
                onSelect={props.onSelect}
                onOpenEditor={props.onOpenEditor}
              />
            );
          })}
          {marquee && (
            // See-through on purpose, so the cards show (Nova › Selection rectangle).
            <div
              className="marquee absolute z-[3] border border-accent bg-accent/15 pointer-events-none"
              style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }}
            />
          )}
        </div>
      </SortableContext>
      {/* No drop glide (Nova › Motion). */}
      <DragOverlay dropAnimation={null}>
        {dragPage ? (
          <DragCard
            page={dragPage}
            number={dragIndex + 1}
            doc={props.docs.get(dragPage.docId)}
            showFile={multiDoc}
            watermark={props.watermark}
            width={props.thumbWidth}
            count={dragCount}
          />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
