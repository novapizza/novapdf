import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  NOTE_SIZE,
  TEXT_MARKUP,
  annotBounds,
  formatAnnotDate,
  hasComment,
  isMovable,
  isNote,
  kindLabel,
  loadPageAnnots,
  repliesTo,
  shiftStrokes,
  visibleAnnots,
} from "../lib/annotations";
import { errorMessage } from "../lib/api";
import {
  type PageChars,
  boxToRotated,
  charAt,
  loadTextChars,
  rotationTransform,
  selectionRects,
  selectionText,
  toUnrotated,
} from "../lib/textSelect";
import type { AnnotInfo, NewAnnot, PageEdits, Point, RGB, Rect, Rotation } from "../lib/types";
import type { PageItem } from "../state/workspace";
import { Icon } from "./nova/Icon";
import { CALLOUT_GAP, CalloutArrow } from "./nova/CalloutArrow";
import { ACCENT_BUTTON, BARE_ROW_DANGER_BUTTON, BUTTON, TEXT_AREA, TOOL_BUTTON } from "./nova/button-classes";
import { MENU_BOX, PANEL_BOX } from "./nova/menu-classes";
import { withKey, composing } from "../lib/keys";
import { highlightCursor } from "../lib/cursors";

/** The comment layer's tools. The Pointer opens and moves comments, selects text
 *  by dragging, and hands a plain click on text to the page (which edits the
 *  paragraph there). */
export type ReadTool = "pointer" | "highlight" | "note" | "ink";

export interface AnnotStyle {
  highlight: RGB;
  note: RGB;
  ink: RGB;
  /** Draw's opacity, 0.3 / 0.6 / 1 (Jasper, 2026-12-11: instead of the marker). */
  inkOpacity: number;
  /** Draw's pen width in points, 1 / 2 / 4. */
  inkWidth: number;
}

/** A comment on a page: one already in the file (by index) or one made in the app. */
export type AnnotRef = { kind: "file"; index: number } | { kind: "new"; id: string };

export const sameRef = (a: AnnotRef | null, b: AnnotRef | null) =>
  !!a && !!b && (a.kind === "file" ? b.kind === "file" && a.index === b.index : b.kind === "new" && a.id === b.id);

export interface TextSel {
  a: number;
  b: number;
  rects: Rect[];
  text: string;
}

/** Callbacks from a page's comment layer to the document view. Stable across renders. */
export interface AnnotActions {
  select(pageId: string, ref: AnnotRef | null): void;
  /** Adds a comment made with a tool; `select` opens its card. */
  add(pageId: string, annot: NewAnnot, select: boolean): void;
  /** Starts a new note at `at` (its card opens to type into). */
  placeNote(pageId: string, at: Point): void;
  selectText(pageId: string, sel: TextSel | null): void;
  /** Saves the text typed into a comment's card. */
  commitText(pageId: string, ref: AnnotRef, text: string): void;
  /** Adds the new note `draft` with the text typed into it; an empty note is dropped. */
  commitDraft(pageId: string, draft: NewAnnot, text: string): void;
  /** Closes the card without saving (drops an unsaved new note). */
  cancel(): void;
  /** Closes whatever is open (a card, a new note, a text selection); an open card saves
   *  what was typed as it closes. True when something was open. */
  dismiss(): boolean;
  remove(pageId: string, ref: AnnotRef): void;
  /** Moves a note or drawing so its top-left corner is at `at` (display space). */
  move(pageId: string, ref: AnnotRef, at: Point): void;
  highlightSelection(): void;
  copySelection(): void;
  /** A failure: "Couldn't …", and the raw reason. */
  error(message: string, reason?: string): void;
}

/** The Read view's comment tools. `tip`: the one-word tooltip, with its key. */
export const SWATCHES: { name: string; rgb: RGB }[] = [
  { name: "Yellow", rgb: [255, 235, 59] },
  { name: "Green", rgb: [165, 214, 167] },
  { name: "Blue", rgb: [144, 202, 249] },
  { name: "Pink", rgb: [244, 143, 177] },
  { name: "Red", rgb: [229, 57, 53] },
  { name: "Black", rgb: [33, 33, 33] },
];

export const DEFAULT_ANNOT_STYLE: AnnotStyle = {
  highlight: [255, 235, 59],
  note: [255, 235, 59],
  ink: [229, 57, 53],
  inkOpacity: 1,
  inkWidth: 2,
};

/** Which colour of the style a tool uses. */
export function styleSlot(tool: ReadTool): "highlight" | "note" | "ink" {
  if (tool === "note") return "note";
  if (tool === "ink") return "ink";
  return "highlight";
}

export const PEN_WIDTH = 2;
const DELAY_MS = 90;
const CARD_W = 260;
/** Most points kept per ink stroke (validation allows more over all strokes). */
const MAX_STROKE_POINTS = 5000;
/** Narrowest a drawing's click target gets, in screen pixels, so thin lines can be grabbed. */
const INK_HIT_PX = 8;
/** A drawing's click target is this much wider than its line. */
const INK_HIT_GROW = 1.1;

interface Props {
  page: PageItem;
  /** Unrotated page size in points. */
  width: number;
  height: number;
  scale: number;
  rotation: Rotation;
  edits: PageEdits;
  /** Tools, click targets and the card. Off (Add text) it only shows new comments, dimmed. */
  interactive: boolean;
  /** New comments can be added (Read). Off (Edit), the selected text's bar only copies. */
  addable?: boolean;
  tool: ReadTool;
  /** Pointer: whether a point is on the page's text (a paragraph), for the I-beam. */
  isText?: (pt: Point) => boolean;
  /** Pointer: a click without a drag on the page. True if the page took it
   *  (it opened a paragraph); otherwise the click only closes what is open. */
  onTextClick?: (pt: Point) => boolean;
  style: AnnotStyle;
  author: string;
  selected: AnnotRef | null;
  /** A new note being written on this page. */
  draft: NewAnnot | null;
  textSel: TextSel | null;
  find?: FindMarks | null;
  rank: number;
  /** A text box on this page is being typed into: the comment targets drop under the
   *  edit layer, so presses inside the editor reach it. */
  under?: boolean;
  actions: AnnotActions;
}

/** Find matches on one page: the rectangles of each match, and which match is the
 *  one being shown (-1 when it is on another page). */
export interface FindMarks {
  rects: Rect[][];
  active: number;
}

const rgb = (c: RGB) => `rgb(${c[0]},${c[1]},${c[2]})`;

type Gesture =
  | { kind: "ink"; points: Point[] }
  | { kind: "text"; a: number; b: number; moved: boolean; pt: Point }
  /** Pointer: a press where there is no character; a click if it doesn't move. */
  | { kind: "click"; pt: Point };

/** A note or drawing being dragged: where its top-left corner started, where the
 *  pointer went down, where the corner is now. */
interface Drag {
  ref: AnnotRef;
  origin: Point;
  start: Point;
  at: Point;
  moved: boolean;
}

/** Pointer travel, in points, before a press on a note or drawing becomes a drag. */
const DRAG_START = 3;

export function AnnotationLayer(p: Props) {
  const { page, width, height, scale, rotation, edits, interactive, tool, actions } = p;
  const W = width * scale;
  const H = height * scale;
  const rank = useRef(p.rank);
  rank.current = p.rank;

  // ---- comments already in the file (read view only) ----
  const [fileList, setFileList] = useState<AnnotInfo[] | null>(null);
  useEffect(() => {
    if (!interactive) return;
    let alive = true;
    const start = () =>
      loadPageAnnots(page.docId, page.pageIndex).then(
        (r) => alive && setFileList(r.annots),
        (e) => alive && actions.error(`Couldn't read comments on page ${page.pageIndex + 1}`, errorMessage(e)),
      );
    const t = rank.current === 0 ? (start(), undefined) : setTimeout(start, DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [interactive, page.docId, page.pageIndex, actions]);
  const fileAnnots = useMemo(() => visibleAnnots(fileList ?? [], edits), [fileList, edits]);

  // ---- characters, only while a text tool is in use ----
  const wantsText = interactive && (tool === "pointer" || tool === "highlight");
  const [chars, setChars] = useState<PageChars | null>(null);
  useEffect(() => {
    if (!wantsText) return;
    let alive = true;
    const start = () =>
      loadTextChars(page.docId, page.pageIndex).then(
        (c) => alive && setChars(c),
        (e) => alive && actions.error(`Couldn't read text on page ${page.pageIndex + 1}`, errorMessage(e)),
      );
    const t = rank.current === 0 ? (start(), undefined) : setTimeout(start, DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [wantsText, page.docId, page.pageIndex, actions]);

  // ---- tools ----
  const [gesture, setGesture] = useState<Gesture | null>(null);
  /** Pointer position on the page, in unrotated display space, kept on the page. */
  const toPoint = (e: React.PointerEvent): Point => {
    const el = (e.currentTarget as Element).closest(".page-surface") ?? (e.currentTarget as Element);
    const r = el.getBoundingClientRect();
    const pt = toUnrotated((e.clientX - r.left) / scale, (e.clientY - r.top) / scale, rotation, width, height);
    const keep = (v: number, max: number) => Math.round(Math.min(Math.max(0, v), max) * 100) / 100;
    return { x: keep(pt.x, width), y: keep(pt.y, height) };
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    // No mouse-down default: it would move focus to the scroll area (blurring, and so
    // dropping, a note just placed) and start a native text selection while dragging.
    e.preventDefault();
    const pt = toPoint(e);
    if (tool === "note") {
      // Like Add text: a click closes what is open and places a new note there. An
      // empty note just placed goes; one with text keeps it (its card saves on close).
      actions.dismiss();
      const x = Math.min(Math.max(0, pt.x - NOTE_SIZE / 2), width - NOTE_SIZE);
      const y = Math.min(Math.max(0, pt.y - NOTE_SIZE / 2), height - NOTE_SIZE);
      actions.placeNote(page.id, { x, y });
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    if (tool === "ink") {
      actions.dismiss();
      setGesture({ kind: "ink", points: [pt] });
      return;
    }
    const at = chars ? charAt(chars, pt.x, pt.y) : null;
    if (at == null) {
      if (tool === "pointer") setGesture({ kind: "click", pt });
      else actions.dismiss();
      return;
    }
    setGesture({ kind: "text", a: at, b: at, moved: false, pt });
  };

  const onMove = (e: React.PointerEvent) => {
    if (!gesture) {
      // The I-beam where the tool works on text, the arrow elsewhere: for the
      // Pointer only over text that can be edited (a paragraph, when the page
      // says); for Highlight over any text.
      if (tool === "pointer" || tool === "highlight") {
        const pt = toPoint(e);
        const over =
          tool === "pointer" && p.isText ? p.isText(pt) : !!chars && charAt(chars, pt.x, pt.y, 2) != null;
        // Highlight's I-beam sits on a band of the colour it will highlight with.
        const beam = tool === "highlight" ? highlightCursor(p.style.highlight) : "text";
        (e.currentTarget as HTMLElement).style.cursor = over ? beam : "default";
      }
      return;
    }
    const pt = toPoint(e);
    if (gesture.kind === "click") return;
    if (gesture.kind === "ink") {
      const last = gesture.points[gesture.points.length - 1];
      if (gesture.points.length >= MAX_STROKE_POINTS || Math.hypot(pt.x - last.x, pt.y - last.y) < 0.75) return;
      setGesture({ kind: "ink", points: [...gesture.points, pt] });
    } else if (chars) {
      const b = charAt(chars, pt.x, pt.y);
      if (b != null && b !== gesture.b) setGesture({ ...gesture, b, moved: true });
    }
  };

  const onUp = () => {
    const g = gesture;
    setGesture(null);
    if (!g) return;
    if (g.kind === "ink") {
      const points = g.points.length === 1 ? [g.points[0], { ...g.points[0], x: g.points[0].x + 0.5 }] : g.points;
      actions.add(
        page.id,
        {
          id: "",
          kind: "ink",
          strokes: [points],
          width: p.style.inkWidth,
          opacity: p.style.inkOpacity,
          color: p.style.ink,
          contents: "",
          author: p.author,
          date: "",
        },
        false,
      );
      return;
    }
    // A click without a drag selects nothing. With the Pointer the page may
    // take it (a paragraph opens); otherwise it closes what is open.
    if (g.kind === "click" || !g.moved) {
      if (!(tool === "pointer" && p.onTextClick?.(g.pt))) actions.dismiss();
      return;
    }
    if (!chars) return;
    const rects = selectionRects(chars, g.a, g.b);
    if (tool === "highlight") {
      if (rects.length === 0) return;
      actions.add(
        page.id,
        { id: "", kind: "highlight", rects, opacity: 1, color: p.style.highlight, contents: "", author: p.author, date: "" },
        true,
      );
    } else {
      actions.selectText(page.id, { a: g.a, b: g.b, rects, text: selectionText(chars, g.a, g.b) });
    }
  };

  // ---- drawing ----
  const box = { width: W, height: H, transform: rotationTransform(rotation, W, H) };
  const vb = `0 0 ${width} ${height}`;
  const fresh = edits.annotations ?? [];
  const liveRects = gesture?.kind === "text" && chars ? selectionRects(chars, gesture.a, gesture.b) : [];
  const liveInk = gesture?.kind === "ink" ? gesture.points : null;
  const hand = interactive && tool === "pointer";
  // Click targets: every comment with the Pointer; notes with the Note tool too, so a
  // note can be opened, edited and moved without switching tools.
  const picks = (note: boolean) => hand || (interactive && tool === "note" && note);

  // ---- dragging notes and drawings ----
  const [drag, setDrag] = useState<Drag | null>(null);
  const pressAnnot = (ref: AnnotRef, origin: Point) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const start = toPoint(e);
    setDrag({ ref, origin, start, at: origin, moved: false });
  };
  const dragAnnot = (e: React.PointerEvent) => {
    if (!drag) return;
    const pt = toPoint(e);
    const dx = pt.x - drag.start.x;
    const dy = pt.y - drag.start.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_START) return;
    setDrag({ ...drag, moved: true, at: { x: drag.origin.x + dx, y: drag.origin.y + dy } });
  };
  const dropAnnot = (e: React.PointerEvent) => {
    const d = drag;
    setDrag(null);
    if (!d) return;
    e.stopPropagation();
    if (d.moved) actions.move(page.id, d.ref, d.at);
    else actions.select(page.id, d.ref);
  };
  const moveHandlers = (ref: AnnotRef, origin: Point) => ({
    onPointerDown: pressAnnot(ref, origin),
    onPointerMove: dragAnnot,
    onPointerUp: dropAnnot,
    onPointerCancel: () => setDrag(null),
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
  });
  const dragAt = (ref: AnnotRef) => (drag?.moved && sameRef(drag.ref, ref) ? drag.at : null);
  /** A comment made in the app as drawn: at the pointer while it is dragged. */
  const placed = (a: NewAnnot): NewAnnot => {
    const at = dragAt({ kind: "new", id: a.id });
    if (!at || a.kind === "highlight") return a;
    if (a.kind === "note") return { ...a, ...at };
    const b = annotBounds(a);
    return { ...a, strokes: shiftStrokes(a.strokes, at.x - b.x, at.y - b.y) };
  };
  /** A drawing's click target: 10% wider than the line, at least INK_HIT_PX on screen. */
  const hitWidth = (w: number) => Math.round(Math.max(w, INK_HIT_PX / scale) * INK_HIT_GROW * 100) / 100;

  /** Click and keyboard handlers for a comment that is not dragged. */
  const pickHandlers = (ref: AnnotRef) => ({
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      actions.select(page.id, ref);
    },
  });
  /** Tab reaches every click target; Enter or Space opens it. */
  const keyHandlers = (ref: AnnotRef) => ({
    tabIndex: 0,
    role: "button",
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      actions.select(page.id, ref);
    },
  });
  // Markup that blends with the page (highlights and see-through strokes) goes in a
  // multiply layer; everything else is drawn normally on top.
  const blends = (a: NewAnnot) => a.kind === "highlight" || (a.kind === "ink" && a.opacity < 1);
  const movedFile = new Set((edits.changedAnnots ?? []).filter((c) => c.at).map((c) => c.index));
  // Drawings in the file that were moved or are being dragged: the page render leaves
  // them out (`viewEdits`), so they are drawn here, where they are now.
  const fileInks = fileAnnots.flatMap((a) => {
    const at = dragAt({ kind: "file", index: a.index }) ?? (movedFile.has(a.index) ? a.rect : null);
    return a.ink && at ? [fileInkShape(a, at)] : [];
  });
  // Highlights that carry a comment get a small badge at their top-right corner as
  // seen on screen.
  const topRight = (box: Rect): Point => {
    const s = boxToRotated(box, rotation, width, height);
    return toUnrotated(s.x + s.width, s.y, rotation, width, height);
  };
  const badges = [
    ...fresh.filter((a) => a.kind === "highlight" && hasComment(a)).map((a) => ({ key: `b-${a.id}`, box: annotBounds(a) })),
    ...fileAnnots
      .filter((a) => a.inReplyTo == null && TEXT_MARKUP.has(a.subtype) && hasComment(a, fileAnnots))
      .map((a) => ({ key: `bf${a.index}`, box: a.rect })),
  ].map((b) => ({ key: b.key, at: topRight(b.box) }));

  const selectedNew = p.selected?.kind === "new" ? fresh.find((a) => a.id === (p.selected as { id: string }).id) : undefined;
  const selectedFile =
    p.selected?.kind === "file" ? fileAnnots.find((a) => a.index === (p.selected as { index: number }).index) : undefined;
  // Page size as shown (turned), for placing the card inside it.
  const shown = rotation % 180 ? { width: height, height: width } : { width, height };
  const outline = p.draft ? annotBounds(p.draft) : selectedNew ? annotBounds(selectedNew) : selectedFile?.rect;
  const clipBase = `find-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <>
      {interactive && (
        <div
          // One element per tool: the Pointer and Highlight set the cursor inline
          // as the pointer moves, which would otherwise outlive a switch to Note
          // or Draw and hide their cursors.
          key={tool}
          // Note: the arrow with an add badge; Draw: the pen (document.css); the Pointer and
          // Highlight: the I-beam over text, set in onMove.
          className={`annot-capture tool-${tool} absolute inset-0 z-[2] touch-none ${tool === "note" ? "cursor-add" : tool === "ink" ? "cursor-pen" : ""}`}
          data-testid="annot-capture"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={() => setGesture(null)}
          onClick={(e) => e.stopPropagation()}
        />
      )}
      <div className={`annot-layer blend${interactive ? "" : " dim"}`} style={box} aria-hidden>
        <svg viewBox={vb} width={W} height={H}>
          {[...fresh, ...fileInks].filter(blends).map((a) => (
            <Shape key={a.id} a={placed(a)} />
          ))}
          {liveRects.map((r, i) => (
            <rect
              key={i}
              x={r.x}
              y={r.y}
              width={r.width}
              height={r.height}
              className={tool === "highlight" ? undefined : "text-sel"}
              fill={tool === "highlight" ? rgb(p.style.highlight) : undefined}
            />
          ))}
          {p.textSel?.rects.map((r, i) => (
            <rect key={`s${i}`} className="text-sel" x={r.x} y={r.y} width={r.width} height={r.height} />
          ))}
          {p.find?.rects.map((match, m) =>
            match.map((r, i) => {
              const active = m === p.find!.active;
              // The current hit's 2px edge is clipped to it, so only its inner 1px shows.
              const clip = `${clipBase}-${i}`;
              return (
                <g key={`f${m}-${i}`}>
                  {active && (
                    <clipPath id={clip}>
                      <rect x={r.x} y={r.y} width={r.width} height={r.height} />
                    </clipPath>
                  )}
                  <rect
                    className={`find-hit${active ? " active" : ""}`}
                    x={r.x}
                    y={r.y}
                    width={r.width}
                    height={r.height}
                    clipPath={active ? `url(#${clip})` : undefined}
                  />
                </g>
              );
            }),
          )}
          {liveInk && p.style.inkOpacity < 1 && (
            <Stroke points={liveInk} color={p.style.ink} width={p.style.inkWidth} opacity={p.style.inkOpacity} />
          )}
        </svg>
      </div>
      <div className={`annot-layer${interactive ? "" : " dim"}${p.under ? " under" : ""}`} style={box}>
        <svg viewBox={vb} width={W} height={H}>
          {[...fresh, ...fileInks]
            .filter((a) => !blends(a))
            .map((a) => (
              <Shape key={a.id} a={placed(a)} rotation={rotation} />
            ))}
          {/* Notes in the file that were moved: the page render leaves them out
              (`viewEdits`), so they are drawn here, where they are now. */}
          {fileAnnots.filter(isNote).map((a) => {
            const ref: AnnotRef = { kind: "file", index: a.index };
            const at = dragAt(ref) ?? (movedFile.has(a.index) ? a.rect : null);
            return at ? <Shape key={`f${a.index}`} a={fileNoteShape(a, at)} rotation={rotation} /> : null;
          })}
          {p.draft && <Shape a={p.draft} rotation={rotation} />}
          {liveInk && p.style.inkOpacity >= 1 && <Stroke points={liveInk} color={p.style.ink} width={p.style.inkWidth} opacity={1} />}
          {badges.map((b) => (
            <Badge key={b.key} at={b.at} rotation={rotation} />
          ))}
          {fresh.map((a) => {
            const ref: AnnotRef = { kind: "new", id: a.id };
            if (!picks(a.kind === "note")) return null;
            const movable = isMovable(a);
            const start = annotBounds(a);
            const hit = {
              className: `annot-hit${a.kind === "ink" ? " ink" : a.kind === "note" ? " note" : ""}${movable ? " movable" : ""}${dragAt(ref) ? " dragging" : ""}`,
              "data-testid": `annot-${a.id}`,
              "aria-label": `${kindLabel(a.kind)}${a.contents ? `: ${a.contents.slice(0, 80)}` : ""}`,
              "data-tip": tipText(a.contents, kindLabel(a.kind)),
              ...keyHandlers(ref),
              ...(movable ? moveHandlers(ref, { x: start.x, y: start.y }) : pickHandlers(ref)),
            };
            const shown = placed(a);
            if (shown.kind === "ink") return <InkHit key={`hit-${a.id}`} {...hit} strokes={shown.strokes} width={hitWidth(shown.width)} />;
            const b = annotBounds(shown);
            return <rect key={`hit-${a.id}`} {...hit} x={b.x} y={b.y} width={b.width} height={b.height} />;
          })}
          {/* Drawings in the file whose strokes are listed: the strokes are the target. */}
          {fileAnnots
            .filter((a) => a.inReplyTo == null && a.ink && picks(false))
            .map((a) => {
              const ref: AnnotRef = { kind: "file", index: a.index };
              const at = dragAt(ref);
              const ink = a.ink!;
              return (
                <InkHit
                  key={`f${a.index}`}
                  className={`annot-hit ink movable${at ? " dragging" : ""}`}
                  data-testid={`file-annot-${a.index}`}
                  aria-label={`${kindLabel(a.subtype)}${a.contents ? `: ${a.contents.slice(0, 80)}` : ""}`}
                  data-tip={tipText(a.contents, kindLabel(a.subtype))}
                  strokes={at ? shiftStrokes(ink.strokes, at.x - a.rect.x, at.y - a.rect.y) : ink.strokes}
                  width={hitWidth(ink.width)}
                  {...keyHandlers(ref)}
                  {...moveHandlers(ref, { x: a.rect.x, y: a.rect.y })}
                />
              );
            })}
          {/* Not while a comment is dragged: it would stay behind at the old place. */}
          {outline && interactive && !drag?.moved && (
            <rect
              className="annot-outline"
              x={outline.x - 2}
              y={outline.y - 2}
              width={outline.width + 4}
              height={outline.height + 4}
            />
          )}
        </svg>
        {fileAnnots
          .filter((a) => a.inReplyTo == null && !a.ink && picks(isNote(a)))
          .map((a) => {
            const ref: AnnotRef = { kind: "file", index: a.index };
            const note = isNote(a);
            const r = { ...a.rect, ...(dragAt(ref) ?? {}) };
            return (
              <div
                key={`f${a.index}`}
                className={`annot-hit file absolute${note ? " note movable" : ""}${dragAt(ref) ? " dragging" : ""}`}
                data-testid={`file-annot-${a.index}`}
                aria-label={`${kindLabel(a.subtype)}${a.contents ? `: ${a.contents.slice(0, 80)}` : ""}`}
                style={{ left: r.x * scale, top: r.y * scale, width: r.width * scale, height: r.height * scale }}
                data-tip={tipText(a.contents, kindLabel(a.subtype))}
                {...keyHandlers(ref)}
                {...(note ? moveHandlers(ref, { x: a.rect.x, y: a.rect.y }) : pickHandlers(ref))}
              />
            );
          })}
      </div>

      {interactive && p.draft && (
        <AnnotCard
          key={`draft-${p.draft.id}`}
          anchor={boxToRotated(annotBounds(p.draft), rotation, width, height)}
          scale={scale}
          shown={shown}
          title="New note"
          author={p.author}
          date=""
          text=""
          editable
          draft
          replies={[]}
          onCommit={(text) => actions.commitDraft(page.id, p.draft!, text)}
          onClose={actions.cancel}
          onDelete={actions.cancel}
        />
      )}
      {interactive && !p.draft && selectedNew && (
        <AnnotCard
          key={`new-${selectedNew.id}`}
          anchor={boxToRotated(annotBounds(selectedNew), rotation, width, height)}
          scale={scale}
          shown={shown}
          title={kindLabel(selectedNew.kind)}
          author={selectedNew.author}
          date={formatAnnotDate(selectedNew.date)}
          text={selectedNew.contents}
          editable
          draft={false}
          replies={[]}
          onCommit={(text) => actions.commitText(page.id, { kind: "new", id: selectedNew.id }, text)}
          onClose={actions.cancel}
          onDelete={() => actions.remove(page.id, { kind: "new", id: selectedNew.id })}
        />
      )}
      {interactive && !p.draft && selectedFile && (
        <AnnotCard
          key={`file-${selectedFile.index}`}
          anchor={boxToRotated(selectedFile.rect, rotation, width, height)}
          scale={scale}
          shown={shown}
          title={kindLabel(selectedFile.subtype)}
          author={selectedFile.author}
          date={formatAnnotDate(selectedFile.date)}
          text={selectedFile.contents}
          editable={!selectedFile.truncated}
          draft={false}
          replies={repliesTo(fileAnnots, selectedFile.index)}
          onCommit={(text) => actions.commitText(page.id, { kind: "file", index: selectedFile.index }, text)}
          onClose={actions.cancel}
          onDelete={() => actions.remove(page.id, { kind: "file", index: selectedFile.index })}
        />
      )}
      {interactive && p.textSel && p.textSel.rects.length > 0 && (
        <SelectionBar
          anchor={boxToRotated(unionRect(p.textSel.rects), rotation, width, height)}
          scale={scale}
          shown={shown}
          onCopy={actions.copySelection}
          onHighlight={p.addable === false ? undefined : actions.highlightSelection}
        />
      )}
    </>
  );
}

/** A polyline's points; a lone point is drawn as a dot. */
function polyPoints(points: Point[]): string {
  const pts = points.length === 1 ? [points[0], { x: points[0].x + 0.01, y: points[0].y }] : points;
  return pts.map((q) => `${q.x},${q.y}`).join(" ");
}

function Stroke(props: { points: Point[]; color: RGB; width: number; opacity: number }) {
  return (
    <polyline
      points={polyPoints(props.points)}
      fill="none"
      stroke={rgb(props.color)}
      strokeWidth={props.width}
      strokeOpacity={props.opacity}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

/** A comment made in the app, drawn the way PDFium will draw it in the saved file. */
function Shape(props: { a: NewAnnot; rotation?: Rotation }) {
  const a = props.a;
  if (a.kind === "highlight") {
    return (
      <g data-kind="highlight" fill={rgb(a.color)} fillOpacity={a.opacity}>
        {a.rects.map((r, i) => (
          <rect key={i} x={r.x} y={r.y} width={r.width} height={r.height} />
        ))}
      </g>
    );
  }
  if (a.kind === "ink") {
    return (
      <g data-kind="ink">
        {a.strokes.map((s, i) => (
          <Stroke key={i} points={s} color={a.color} width={a.width} opacity={a.opacity} />
        ))}
      </g>
    );
  }
  // Notes keep their icon upright on a turned page (they are written with NoRotate).
  const c = NOTE_SIZE / 2;
  return (
    <g data-kind="note" transform={`translate(${a.x} ${a.y}) rotate(${-(props.rotation ?? 0)} ${c} ${c})`}>
      {/* A speech bubble, like the icon PDFium draws for the saved note. */}
      <path d="M1.5 2h17v12H9l-4.5 4v-4h-3z" fill={rgb(a.color)} stroke="rgba(0,0,0,0.7)" strokeWidth={0.9} strokeLinejoin="round" />
      <path d="M5 5.5h10M5 8h10M5 10.5h10" stroke="rgba(0,0,0,0.7)" strokeWidth={0.9} />
    </g>
  );
}

/** A drawing's click target: its strokes as an unpainted pen `width` wide, so the
 *  space between the strokes stays free for what is under it. */
function InkHit({ strokes, width, ...rest }: { strokes: Point[][]; width: number } & React.SVGProps<SVGGElement>) {
  return (
    <g {...rest}>
      {strokes.map((s, i) => (
        <polyline key={i} points={polyPoints(s)} strokeWidth={width} />
      ))}
    </g>
  );
}

/** A drawing in the file, drawn by the overlay with its top-left corner at `at`
 *  (while dragged, or once moved). */
function fileInkShape(a: AnnotInfo, at: Point): NewAnnot {
  const ink = a.ink!;
  return {
    id: `file-${a.index}`,
    kind: "ink",
    strokes: shiftStrokes(ink.strokes, at.x - a.rect.x, at.y - a.rect.y),
    width: ink.width,
    opacity: ink.opacity,
    color: a.color ?? [0, 0, 0],
    contents: "",
    author: "",
    date: "",
  };
}

/** A note in the file, drawn by the overlay at `at` (while dragged, or once moved). */
function fileNoteShape(a: AnnotInfo, at: Point): NewAnnot {
  return {
    id: `file-${a.index}`,
    kind: "note",
    x: at.x,
    y: at.y,
    color: a.color ?? DEFAULT_ANNOT_STYLE.note,
    opacity: 1,
    contents: "",
    author: "",
    date: "",
  };
}

/** Size of the "has a comment" badge on highlights, in points. */
const BADGE = 10;

/** A small speech bubble centred on `at`, kept upright on a turned page. */
function Badge(props: { at: Point; rotation: Rotation }) {
  const c = BADGE / 2;
  return (
    <g
      className="annot-badge"
      data-kind="badge"
      transform={`translate(${props.at.x - c} ${props.at.y - c}) rotate(${-props.rotation} ${c} ${c})`}
    >
      <path d="M0.75 1h8.5v6H4.5L2.25 9V7H0.75z" />
      <path d="M2.5 3h5M2.5 5h5" className="lines" />
    </g>
  );
}

/** A comment target's tooltip: its first words on one line, at most 40 characters. */
export function tipText(contents: string, fallback: string): string {
  const line = contents.replace(/\s+/g, " ").trim();
  if (!line) return fallback;
  return line.length <= 40 ? line : `${line.slice(0, 39).trimEnd()}…`;
}

/** The box around a selection's line rectangles. */
function unionRect(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x, y, width: right - x, height: bottom - y };
}

/** Room kept between a callout and the page's edge (Nova › Callouts and menus). */
const EDGE = 8;

/**
 * Places a callout of `w` × `h` CSS pixels at a comment or a selection (`anchor`, in
 * points on the page as shown), the way Nova places a callout at its control:
 * CALLOUT_GAP from it, centred on it, kept 8px inside the page (the page clips what is
 * outside it), on the `prefer` side and flipped to the other when there's no room.
 * `side` is the box's edge the triangle sits on; `tip` its x from the box's left.
 */
export function placeCallout(
  anchor: Rect,
  scale: number,
  page: { width: number; height: number },
  w: number,
  h: number,
  prefer: "below" | "above" = "below",
) {
  const ax = anchor.x * scale;
  const ay = anchor.y * scale;
  const aw = anchor.width * scale;
  const ah = anchor.height * scale;
  const pw = page.width * scale;
  const ph = page.height * scale;
  const centre = ax + aw / 2;
  const left = Math.max(EDGE, Math.min(centre - w / 2, pw - w - EDGE));
  const below = ay + ah + CALLOUT_GAP;
  const above = ay - CALLOUT_GAP - h;
  const fitsBelow = below + h <= ph - EDGE;
  const fitsAbove = above >= EDGE;
  const goBelow = prefer === "below" ? fitsBelow || !fitsAbove : fitsBelow && !fitsAbove;
  // Neither side has room (a small page): kept inside the page all the same.
  const top = Math.max(EDGE, Math.min(goBelow ? below : above, ph - h - EDGE));
  // The triangle stays inside the box near its ends (its 16px base plus the 8px corner).
  const tip = Math.max(16, Math.min(centre - left, w - 16));
  return { left, top, side: (goBelow ? "top" : "bottom") as "top" | "bottom", tip };
}

/** Height a card is placed with until it has been measured. */
const CARD_H = 180;

function AnnotCard(props: {
  anchor: Rect;
  scale: number;
  shown: { width: number; height: number };
  title: string;
  author: string;
  date: string;
  text: string;
  editable: boolean;
  /** A new note: focused at once, and always saved on close (an empty one is dropped). */
  draft: boolean;
  replies: AnnotInfo[];
  onCommit: (text: string) => void;
  /** Closes the card (Save, Cancel, Esc). */
  onClose: () => void;
  onDelete: () => void;
}) {
  const [text, setText] = useState(props.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(CARD_H);
  // Esc closes without saving; the blur that follows must not save either.
  const cancelled = useRef(false);
  // Text as last saved, and as typed: a card that closes without a blur (switching
  // mode, closing the tab) still saves what was typed.
  const saved = useRef<string | null>(props.draft ? null : props.text);
  const typed = useRef(text);
  typed.current = text;
  const onCommit = useRef(props.onCommit);
  onCommit.current = props.onCommit;
  const commit = () => {
    if (cancelled.current || typed.current === saved.current) return;
    saved.current = typed.current;
    onCommit.current(typed.current);
  };
  // Both blur the text first: macOS only takes down its autocomplete pop-up on a
  // blur, and a field removed while focused left it on screen.
  const save = () => {
    ref.current?.blur(); // saves (onBlur)
    commit();
    props.onClose();
  };
  const cancel = () => {
    cancelled.current = true;
    ref.current?.blur();
    props.onClose();
  };
  useEffect(() => {
    if (props.draft) ref.current?.focus({ preventScroll: true });
  }, [props.draft]);
  // Placed by its real height once drawn.
  useLayoutEffect(() => {
    const h = box.current?.offsetHeight;
    if (h && h !== height) setHeight(h);
  });
  // Save on close a moment later, and only if the card is really gone: React's
  // StrictMode unmounts and remounts every effect once in development, and saving then
  // would drop a new note before anything was typed into it.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current) commit();
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pos = placeCallout(props.anchor, props.scale, props.shown, CARD_W, height);
  const meta = [props.author, props.date].filter(Boolean).join(", ");
  // Mouse-down keeps focus in the text box, so its blur does not save first.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div
      ref={box}
      className={`annot-card absolute z-[6] flex flex-col gap-2.5 ${PANEL_BOX}`}
      role="dialog"
      aria-label={props.title}
      style={{ left: pos.left, top: pos.top, width: CARD_W }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <CalloutArrow side={pos.side} centre={pos.tip} />
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold text-fg truncate">{props.title}</p>
          {meta && <p className="mt-0.5 text-[10px] font-medium text-fg-secondary truncate tabular-nums">{meta}</p>}
        </div>
        <button
          className={BARE_ROW_DANGER_BUTTON}
          data-tip="Delete"
          aria-label="Delete comment"
          // Keep focus in the text box, so its blur does not save before deleting.
          onMouseDown={keepFocus}
          onClick={() => {
            cancelled.current = true;
            props.onDelete();
          }}
        >
          <Icon name="trash" className="text-[14px]" />
        </button>
      </div>
      {props.editable ? (
        <textarea
          ref={ref}
          className={`${TEXT_AREA} w-full h-[88px]`}
          value={text}
          placeholder="Add a comment…"
          aria-label="Comment text"
          maxLength={20_000}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (composing(e)) return;
            if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              save();
            }
          }}
        />
      ) : (
        <div className="max-h-[180px] overflow-auto whitespace-pre-wrap break-words text-xs text-fg-secondary">
          {props.text}
          <span className="text-fg-tertiary"> (too long to edit here)</span>
        </div>
      )}
      {props.editable && (
        <div className="flex justify-end gap-3">
          <button className={BUTTON} onMouseDown={keepFocus} onClick={cancel}>
            Cancel
          </button>
          <button className={ACCENT_BUTTON} onMouseDown={keepFocus} onClick={save} data-tip={withKey("Save", "Mod+Enter")}>
            Save
          </button>
        </div>
      )}
      {props.replies.length > 0 && (
        <ul className="pt-2.5 border-t border-line-subtle max-h-[140px] overflow-auto flex flex-col gap-2" aria-label="Replies">
          {props.replies.map((r) => (
            <li key={r.index} className="flex flex-col gap-0.5">
              <span className="text-[10px] font-medium text-fg-secondary truncate tabular-nums">
                {[r.author, formatAnnotDate(r.date)].filter(Boolean).join(", ")}
              </span>
              <span className="text-xs text-fg-secondary whitespace-pre-wrap break-words">{r.contents}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The selection bar's size: MENU_BOX's 4px around two 28px buttons 4px apart. */
const SEL_BAR_W = 68;
const SEL_BAR_H = 36;
/** One button and the gap before it. */
const SEL_BUTTON = 32;

function SelectionBar(props: {
  anchor: Rect;
  scale: number;
  /** Page size as shown, in points. */
  shown: { width: number; height: number };
  onCopy: () => void;
  /** Absent where comments can't be added (Edit): the bar only copies. */
  onHighlight?: () => void;
}) {
  // Above the selection; below it when there's no room.
  const w = props.onHighlight ? SEL_BAR_W : SEL_BAR_W - SEL_BUTTON;
  const pos = placeCallout(props.anchor, props.scale, props.shown, w, SEL_BAR_H, "above");
  return (
    <div
      className={`text-sel-bar absolute z-[6] flex items-center gap-1 ${MENU_BOX}`}
      role="toolbar"
      aria-label="Selected text"
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <CalloutArrow side={pos.side} centre={pos.tip} />
      <button className={TOOL_BUTTON} onClick={props.onCopy} data-tip={withKey("Copy", "Mod+C")} aria-label="Copy">
        <Icon name="copy" className="text-[14px]" />
      </button>
      {props.onHighlight && (
        <button className={TOOL_BUTTON} onClick={props.onHighlight} data-tip="Highlight" aria-label="Highlight">
          <Icon name="highlight" className="text-[14px]" />
        </button>
      )}
    </div>
  );
}
