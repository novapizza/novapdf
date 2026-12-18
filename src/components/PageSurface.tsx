import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { errorMessage } from "../lib/api";
import { cssFamily, estimateBlockBox } from "../lib/fontCss";
import { loadPageText } from "../lib/pageText";
import type { RenderRequest } from "../lib/api";
import { cached, requestRender } from "../lib/renderCache";
import type { Equation, EquationInfo, ImageInfo, LooseText, NewAnnot, PageEdits, PageText, Paragraph, TextBlock, Watermark } from "../lib/types";
import { editsAreEmpty, viewEdits } from "../lib/types";
import type { PageItem } from "../state/workspace";
import {
  type AnnotActions,
  type AnnotRef,
  type AnnotStyle,
  AnnotationLayer,
  type FindMarks,
  type ReadTool,
  type TextSel,
} from "./AnnotationLayer";
import { FormLayer } from "./FormLayer";
import { thumbRequest } from "./PageGrid";
import { Icon } from "./nova/Icon";
import { MessageBox } from "./nova/MessageBox";
import { BUTTON } from "./nova/button-classes";
import { useInterfaceSize } from "../lib/interfaceSize";
import { deltaToUnrotated, rotationTransform, toUnrotated } from "../lib/textSelect";
import { composing } from "../lib/keys";

/**
 * Device pixels per CSS pixel for a page render. The window is zoomed by the interface
 * size `z` (Settings › Appearance). Chromium (WebView2) counts that zoom in
 * devicePixelRatio; WebKit (macOS, Linux) leaves it out, so the factor is added there
 * or pages would render blurry at 110% to 150%. Over-rendering is the safe side of a
 * wrong guess: the render cap still holds.
 */
export function renderRatio(z: number, dpr = window.devicePixelRatio || 1, ua = navigator.userAgent): number {
  return /\bChrome\//.test(ua) ? dpr : dpr * z;
}

/** Width of the filmstrip thumbnails, whose cached images double as placeholders. */
export const STRIP_W = 176;
/** Pages that mount further from the reader wait this long, so pages that fly past
 *  while scrolling never hit the worker. */
const RENDER_DELAY_MS = 90;

export type Selection =
  | { kind: "block"; id: string }
  | { kind: "para"; para: Paragraph }
  | { kind: "loose"; loose: LooseText }
  | { kind: "image"; image: ImageInfo }
  /** An equation added in the app (by id) or one in the file. */
  | { kind: "equation"; id: string }
  | { kind: "fileEquation"; eq: EquationInfo };

export interface Editing {
  draft: TextBlock;
  /** Set when the draft replaces an original paragraph that is not yet removed. */
  paragraph: Paragraph | null;
  isNew: boolean;
  /** Lines the text uses vs. lines available before it reaches the content below. */
  budget?: { lines: number | null; capacity: number | null };
}

/** Callbacks from a page to the document view. The object is stable across renders. */
export interface SurfaceActions {
  select(pageId: string, sel: Selection | null): void;
  clickParagraph(pageId: string, para: Paragraph): void;
  editBlock(pageId: string, block: TextBlock): void;
  clickEmpty(pageId: string, pt: { x: number; y: number }): void;
  moveBlock(pageId: string, block: TextBlock, dx: number, dy: number): void;
  changeDraft(draft: TextBlock): void;
  finishEditing(cancel: boolean): void;
  /** Narrow the glyphs slightly so the edited text fits its line budget. */
  fitDraft(): void;
  /** Opens the equation editor on an equation. */
  editEquation(pageId: string, target: { kind: "new"; eq: Equation } | { kind: "file"; eq: EquationInfo }): void;
  moveEquation(pageId: string, eq: Equation, dx: number, dy: number): void;
  /** A form field was filled in: the page's new edits. Changes with the same
   *  `merge` key are one undo step. */
  fillField(pageId: string, edits: PageEdits, merge: string): void;
  /** A failure: "Couldn't …", and the raw reason. */
  error(message: string, reason?: string): void;
}

interface Props {
  page: PageItem;
  number: number;
  /** Page size in points as laid out (rotated in read mode). */
  width: number;
  height: number;
  top: number;
  left: number;
  scale: number;
  mode: "read" | "edit";
  /** Comments can be opened and added (every tool but Add text). */
  comments: boolean;
  /** New comments can be added (Read only). */
  addable: boolean;
  tool: "select" | "text" | "equation";
  watermark: Watermark | null;
  edits: PageEdits;
  selection: Selection | null;
  editing: Editing | null;
  /** Blocks on this page that belong to a linked paragraph. */
  linkedBlocks: ReadonlySet<string> | null;
  /** In "pick" mode this page holds the paragraph to link to. */
  pickTarget: boolean;
  /** Render order: 0 is the page the reader is on, then visible pages, then the rest.
   *  A page that mounts with rank 0 (a jump to it) renders without delay. */
  rank: number;
  /** Overlays are shown but do not respond (for example while a linked paragraph is edited). */
  locked: boolean;
  actions: SurfaceActions;
  /** Comments: tools and state for read view (edit mode only draws new comments, dimmed). */
  readTool: ReadTool;
  annotStyle: AnnotStyle;
  author: string;
  annotSelected: AnnotRef | null;
  noteDraft: NewAnnot | null;
  textSel: TextSel | null;
  /** Find matches on this page (read view), or null. */
  find?: FindMarks | null;
  annotActions: AnnotActions;
}

export const PageSurface = memo(function PageSurface(p: Props) {
  const { page, mode, edits, scale, actions } = p;
  const cssW = Math.round(p.width * scale);
  const cssH = Math.round(p.height * scale);
  const editMode = mode === "edit";
  // Edits are edited on the turned page, as comments are: the edit layer turns
  // with it and pointer positions are mapped back.
  const rotation = page.rotation;
  /** The page as in the file, unturned (the edit layer's own size). */
  const uw = rotation % 180 ? p.height : p.width;
  const uh = rotation % 180 ? p.width : p.height;

  // ---- page image (real PDFium output, with edits) ----
  // Comments made in the app are drawn by the overlay, so they are left out here:
  // adding or typing into one never re-renders the page.
  const shown = viewEdits(edits);
  const rank = useRef(p.rank);
  rank.current = p.rank;
  const z = useInterfaceSize();
  const renderWidth = Math.min(4000, Math.ceil((cssW * renderRatio(z)) / 200) * 200);
  const viewRequest = (): RenderRequest => ({
    docId: page.docId,
    pageIndex: page.pageIndex,
    width: renderWidth,
    format: "png",
    rotation,
    edits: editsAreEmpty(shown) ? null : shown,
    watermark: p.watermark,
    priority: "view",
  });
  // A page rendered before (another tab, scrolling back) shows at once.
  const [imageUrl, setImageUrl] = useState<string | null>(() => cached(viewRequest()) ?? null);
  const [rendering, setRendering] = useState(imageUrl == null);
  // Until then, the filmstrip thumbnail (usually cached already) stands in, scaled up.
  const [placeholder] = useState(() =>
    imageUrl == null
      ? cached(thumbRequest(page, STRIP_W, p.watermark))
      : undefined,
  );
  const editsKey = JSON.stringify(shown);
  const wmKey = JSON.stringify(p.watermark);
  useEffect(() => {
    const req = viewRequest();
    const hit = cached(req);
    if (hit) {
      setImageUrl(hit);
      setRendering(false);
      return;
    }
    let alive = true;
    const ctrl = new AbortController();
    setRendering(true);
    const start = () =>
      requestRender(req, ctrl.signal, () => rank.current).then(
        (url) => {
          if (!alive) return;
          setImageUrl(url);
          setRendering(false);
        },
        (e) => {
          if (!alive) return;
          setRendering(false);
          actions.error(`Couldn't render page ${p.number}`, errorMessage(e));
        },
      );
    const t = rank.current === 0 ? (start(), undefined) : setTimeout(start, RENDER_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(t);
      ctrl.abort(); // not started yet: drop it, the reader moved on
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.docId, page.pageIndex, renderWidth, rotation, editsKey, wmKey]);

  // ---- text (edit mode only) ----
  const [pageText, setPageText] = useState<PageText | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!editMode) return;
    let alive = true;
    setTextError(null);
    const start = () =>
      loadPageText(page.docId, page.pageIndex).then(
        (t) => alive && setPageText(t),
        (e) => alive && setTextError(errorMessage(e)),
      );
    // Same rule as the image: pages scrolled past never ask the worker for text.
    const t = rank.current === 0 ? (start(), undefined) : setTimeout(start, RENDER_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [editMode, page.docId, page.pageIndex, attempt]);

  const removed = useMemo(() => new Set(edits.removedObjects), [edits.removedObjects]);
  const paragraphs = useMemo(
    () => (pageText?.paragraphs ?? []).filter((x) => !x.objectIndices.some((i) => removed.has(i))),
    [pageText, removed],
  );
  const images = useMemo(
    () => (pageText?.images ?? []).filter((im) => !removed.has(im.objectIndex)),
    [pageText, removed],
  );
  const fileEquations = useMemo(
    () => (pageText?.equations ?? []).filter((eq) => !eq.objectIndices.some((i) => removed.has(i))),
    [pageText, removed],
  );
  const loose = useMemo(
    () => (pageText?.loose ?? []).filter((l) => !removed.has(l.objectIndex)),
    [pageText, removed],
  );

  // ---- block dragging ----
  const [drag, setDrag] = useState<{ id: string; x0: number; y0: number; dx: number; dy: number } | null>(null);

  const toPage = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).closest(".page-surface")!.getBoundingClientRect();
    return toUnrotated((e.clientX - r.left) / scale, (e.clientY - r.top) / scale, rotation, uw, uh);
  };

  const px = (n: number) => `${n * scale}px`;
  const sel = p.selection;
  const interactive = editMode && !p.locked;
  // Form fields are filled in with the Pointer, in either mode.
  const fillable = !p.locked && !p.editing && (editMode ? p.tool === "select" : p.readTool === "pointer");
  const showParas = editMode && (p.tool === "select" || p.pickTarget);

  return (
    <div
      className={`page-surface absolute bg-white${
        editMode ? ` tool-${p.tool}` : ""
      }${(p.tool === "text" || p.tool === "equation") && editMode ? " cursor-add" : ""}${p.pickTarget ? " pick-target" : ""}`}
      style={{ top: p.top, left: p.left, width: cssW, height: cssH }}
      data-page={p.number}
      onClick={(e) => {
        if (p.comments) p.annotActions.select(page.id, null);
        if (!editMode) return;
        if (!interactive || p.editing) return;
        actions.clickEmpty(page.id, toPage(e));
      }}
    >
      {imageUrl ? (
        <img className={PAGE_IMAGE} src={imageUrl} alt={`Page ${p.number}`} draggable={false} />
      ) : (
        placeholder && <img className={`${PAGE_IMAGE} placeholder`} src={placeholder} alt="" draggable={false} />
      )}
      {rendering && (
        <Icon
          name="spinner"
          title="Rendering"
          className="page-spinner absolute top-2.5 right-2.5 z-[2] text-[16px] text-fg-tertiary animate-spin"
        />
      )}

      <AnnotationLayer
        page={page}
        width={rotation % 180 ? p.height : p.width}
        height={rotation % 180 ? p.width : p.height}
        scale={scale}
        rotation={rotation}
        edits={edits}
        interactive={p.comments}
        addable={p.addable}
        tool={p.readTool}
        isText={editMode ? (pt) => paragraphs.some((para) => inside(para.bounds, pt)) : undefined}
        onTextClick={
          editMode && interactive && p.tool === "select"
            ? (pt) => {
                const para = paragraphs.find((x) => inside(x.bounds, pt));
                if (para) {
                  actions.clickParagraph(page.id, para);
                  return true;
                }
                // Not on text: the topmost picture there (drawn last, listed last).
                const pic = [...images].reverse().find((im) => inside(im.bounds, pt));
                if (!pic) return false;
                actions.select(page.id, { kind: "image", image: pic });
                return true;
              }
            : undefined
        }
        style={p.annotStyle}
        author={p.author}
        selected={p.annotSelected}
        draft={p.noteDraft}
        textSel={p.textSel}
        find={p.find}
        rank={p.rank}
        under={!!p.editing}
        actions={p.annotActions}
      />

      <FormLayer
        page={page}
        width={uw}
        height={uh}
        scale={scale}
        rotation={rotation}
        edits={edits}
        active={fillable}
        onFill={actions.fillField}
      />

      {editMode && (
        <div
          // Above the comment layer's text capture (z 2), so text boxes and objects
          // take their own presses, and under the comments (z 5) unless a text box is
          // being typed into; the layer itself lets the rest through (paragraphs are
          // opened by the Pointer's click).
          className="edit-layer absolute top-0 left-0 z-[4] origin-top-left pointer-events-none"
          style={{ width: uw * scale, height: uh * scale, transform: rotationTransform(rotation, uw * scale, uh * scale) }}
        >
      {showParas &&
        paragraphs.map((para) => (
          <div
            key={`p${para.id}`}
            className={`ov ov-para ${ovLook(sel?.kind === "para" && sel.para.id === para.id, p.pickTarget)} ${
              p.pickTarget ? "" : "cursor-text"
            }`}
            style={{
              left: px(para.bounds.x),
              top: px(para.bounds.y),
              width: px(para.bounds.width),
              height: px(para.bounds.height),
              pointerEvents: p.pickTarget ? "auto" : "none",
            }}
            data-tip={p.pickTarget ? "Link" : para.mixedStyles ? "Mixed formatting" : undefined}
            onClick={(e) => {
              e.stopPropagation();
              actions.clickParagraph(page.id, para);
            }}
          />
        ))}

      {editMode &&
        p.tool === "select" &&
        !p.pickTarget &&
        images
          .filter((im) => sel?.kind === "image" && sel.image.objectIndex === im.objectIndex)
          .map((im) => (
            // Only the picked picture is outlined, so a page full of pictures stays
            // readable. It takes no presses: a click picks it through the page (see
            // `onTextClick`), so text drawn over a picture still opens and selects.
            <div
              key={`i${im.objectIndex}`}
              className={`ov ov-image ${ovLook(true, false)}`}
              style={{
                left: px(im.bounds.x),
                top: px(im.bounds.y),
                width: px(im.bounds.width),
                height: px(im.bounds.height),
                pointerEvents: "none",
              }}
            />
          ))}

      {editMode &&
        p.tool === "select" &&
        !p.pickTarget &&
        loose.map((l) => (
          <div
            key={`l${l.objectIndex}`}
            className={`ov ov-loose ${ovLook(sel?.kind === "loose" && sel.loose.objectIndex === l.objectIndex, false)}`}
            style={{
              left: px(l.bounds.x),
              top: px(l.bounds.y),
              width: px(l.bounds.width),
              height: px(l.bounds.height),
              pointerEvents: interactive ? "auto" : "none",
            }}
            data-tip={l.watermarkMark ? "Watermark" : undefined}
            onClick={(e) => {
              e.stopPropagation();
              actions.select(page.id, { kind: "loose", loose: l });
            }}
          />
        ))}

      {editMode &&
        edits.blocks.map((b) => {
          if (p.editing && p.editing.draft.id === b.id) return null;
          const box = estimateBlockBox(b);
          const moving = drag?.id === b.id;
          // The drag as a movement on the unrotated page (the layer's axes).
          const moved = moving ? deltaToUnrotated(drag!.dx, drag!.dy, rotation) : null;
          const linked = p.linkedBlocks?.has(b.id) ?? false;
          return (
            <div
              key={b.id}
              className={`ov ov-block touch-none ${ovLook(sel?.kind === "block" && sel.id === b.id, linked)} ${
                moving ? "cursor-grabbing" : "cursor-grab"
              }${linked ? " linked" : ""}${sel?.kind === "block" && sel.id === b.id ? " selected" : ""}`}
              style={{
                left: px(box.x),
                top: px(box.y),
                width: px(box.width),
                height: px(box.height),
                transform: moved ? `translate(${moved.dx}px, ${moved.dy}px)` : undefined,
                pointerEvents: interactive && p.tool === "select" ? "auto" : "none",
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                actions.select(page.id, { kind: "block", id: b.id });
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                setDrag({ id: b.id, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 });
              }}
              onPointerMove={(e) => drag && setDrag({ ...drag, dx: e.clientX - drag.x0, dy: e.clientY - drag.y0 })}
              onPointerUp={() => {
                if (!drag) return;
                const { dx, dy } = deltaToUnrotated(drag.dx, drag.dy, rotation);
                setDrag(null);
                if (Math.hypot(dx, dy) > 2) actions.moveBlock(page.id, b, dx / scale, dy / scale);
              }}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation();
                actions.editBlock(page.id, b);
              }}
              data-tip={linked ? "Linked" : undefined}
            />
          );
        })}

      {editMode &&
        p.tool === "select" &&
        !p.pickTarget &&
        fileEquations.map((eq) => (
          <div
            key={`fe${eq.objectIndices[0]}`}
            className={`ov ov-eq ${ovLook(sel?.kind === "fileEquation" && sel.eq.objectIndices[0] === eq.objectIndices[0], false)} cursor-pointer`}
            style={{
              left: px(eq.bounds.x),
              top: px(eq.bounds.y),
              width: px(eq.bounds.width),
              height: px(eq.bounds.height),
              pointerEvents: interactive ? "auto" : "none",
            }}
            data-tip="Equation"
            onClick={(e) => {
              e.stopPropagation();
              actions.select(page.id, { kind: "fileEquation", eq });
              actions.editEquation(page.id, { kind: "file", eq });
            }}
          />
        ))}

      {editMode &&
        (edits.equations ?? []).map((eq) => {
          const moving = drag?.id === eq.id;
          const moved = moving ? deltaToUnrotated(drag!.dx, drag!.dy, rotation) : null;
          const picked = sel?.kind === "equation" && sel.id === eq.id;
          return (
            <div
              key={eq.id}
              className={`ov ov-eq touch-none ${ovLook(picked, false)} ${moving ? "cursor-grabbing" : "cursor-grab"}${picked ? " selected" : ""}`}
              style={{
                left: px(eq.x),
                top: px(eq.y),
                width: px(eq.width * eq.size),
                height: px(eq.height * eq.size),
                transform: moved ? `translate(${moved.dx}px, ${moved.dy}px)` : undefined,
                pointerEvents: interactive && p.tool === "select" ? "auto" : "none",
              }}
              data-tip="Equation"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                actions.select(page.id, { kind: "equation", id: eq.id });
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                setDrag({ id: eq.id, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 });
              }}
              onPointerMove={(e) => drag && setDrag({ ...drag, dx: e.clientX - drag.x0, dy: e.clientY - drag.y0 })}
              onPointerUp={() => {
                if (!drag) return;
                const { dx, dy } = deltaToUnrotated(drag.dx, drag.dy, rotation);
                setDrag(null);
                // A drag moves it; a click opens it for editing.
                if (Math.hypot(dx, dy) > 2) actions.moveEquation(page.id, eq, dx / scale, dy / scale);
                else actions.editEquation(page.id, { kind: "new", eq });
              }}
              onClick={(e) => e.stopPropagation()}
            />
          );
        })}

      {p.editing && (
        <InlineEditor
          editing={p.editing}
          scale={scale}
          onChange={actions.changeDraft}
          onCommit={() => actions.finishEditing(false)}
          onCancel={() => actions.finishEditing(true)}
          onFit={actions.fitDraft}
        />
      )}
        </div>
      )}

      {editMode && textError && (
        <div
          className="page-notice absolute left-2 right-2 bottom-2 z-[3] flex items-center gap-3"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex-1 min-w-0">
            <MessageBox kind="error" message="Couldn't read text on this page" detail={textError} />
          </div>
          <button className={BUTTON} onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
    </div>
  );
});

function InlineEditor(props: {
  editing: Editing;
  scale: number;
  onChange: (b: TextBlock) => void;
  onCommit: () => void;
  onCancel: () => void;
  onFit: () => void;
}) {
  const { draft, budget } = props.editing;
  const ref = useRef<HTMLTextAreaElement>(null);
  /** Esc: the blur that closes the box must not save it. */
  const cancelling = useRef(false);
  const box = estimateBlockBox(draft);
  const s = props.scale;
  const hs = draft.hScale ?? 1;
  const cssWidth =
    (draft.width != null ? draft.width * s + 6 : Math.max(box.width + draft.size * 2, 120 / s) * s + 6) + CARET_ROOM;
  const over = budget?.lines != null && budget.capacity != null ? budget.lines - budget.capacity : 0;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  });

  return (
    // The wrapper lets presses through: only the typing box and the line pill take
    // them. As a press target it spread the box's width over the pill's row and
    // blocked the text under it.
    <div className="editor-box absolute z-[5] pointer-events-none" style={{ left: box.x * s - 3, top: box.y * s - 3, width: cssWidth }}>
    <textarea
      ref={ref}
      // The page's own white with a 1px accent edge (Nova › Text fields, typing).
      className="inline-editor pointer-events-auto block origin-top-left m-0 p-0.5 h-auto bg-white border border-accent rounded-none resize-none overflow-hidden outline-none focus-visible:outline-none select-text"
      value={draft.text}
      spellCheck
      onChange={(e) => props.onChange({ ...draft, text: e.target.value })}
      onBlur={(e) => {
        // On to a field in the text callout: still typing (Jasper, 2026-12-14).
        if ((e.relatedTarget as Element | null)?.closest?.(".text-callout")) return;
        if (!cancelling.current) props.onCommit();
      }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Both close the box by blurring it first: macOS only takes down its
        // autocomplete pop-up on a blur, and a box removed while focused left it
        // on screen.
        if (composing(e)) {
          // An input method's Enter or Esc: leave it to the input method.
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelling.current = true;
          e.currentTarget.blur();
          props.onCancel();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.currentTarget.blur(); // saves (onBlur)
        }
        e.stopPropagation();
      }}
      style={{
        // Narrowed glyphs are shown by scaling the editor horizontally.
        width: cssWidth / hs,
        // Room for the caret past the text's own width, so placing it never
        // scrolls the text over; the text keeps the width it wraps at.
        paddingRight: (2 + CARET_ROOM) / hs,
        transform: hs !== 1 ? `scaleX(${hs})` : undefined,
        textIndent: (draft.indent ?? 0) * s / hs,
        textAlignLast: draft.align === "justify" && draft.continues ? "justify" : undefined,
        fontFamily: cssFamily(draft.font.family),
        fontWeight: draft.font.bold ? 700 : 400,
        fontStyle: draft.font.italic ? "italic" : "normal",
        fontSize: draft.size * s,
        lineHeight: draft.lineHeight,
        color: `rgb(${draft.color.join(",")})`,
        textAlign: draft.align,
        whiteSpace: draft.width == null ? "pre" : "pre-wrap",
      }}
    />
      {/* Only when the text outgrows its room (Jasper, 2026-12-14): a line count, or
          a "full" note, told nothing worth acting on. */}
      {budget?.capacity != null && budget.lines != null && over > 0 && (
        <div
          className={`line-budget pointer-events-auto mt-1.5 w-max max-w-[420px] flex items-center gap-3 ${FLOATING_PILL} text-[10px] font-medium text-warning-text`}
          // Keep focus in the editor when using these controls.
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => e.stopPropagation()}
        >
          <span>{over === 1 ? "1 line overlaps" : `${over} lines overlap`} the text below</span>
          <button className={BUTTON.replace("h-8", "h-7")} onClick={props.onFit}>
            Tighten to fit
          </button>
        </div>
      )}
    </div>
  );
}

/** Extra room at the typing box's right for the caret, in screen px. */
const CARET_ROOM = 2;

const PAGE_IMAGE = "page-image absolute inset-0 w-full h-full pointer-events-none";

/** Edit view's floating pills on the page (line budget, rotation badge): Nova's
 *  floating-bar look, slimmer. */
const FLOATING_PILL = "bg-toolbar ring-1 ring-inset ring-line rounded-lg px-2.5 py-1.5";

/** An overlay box's edge: none at rest, line-strong under the pointer, 1px accent
 *  while selected, dashed accent when linked (or a pick target). */
function ovLook(selected: boolean, dashed: boolean): string {
  return [
    // Placed by left / top on the page (App.css's `.ov { position: absolute }`
    // went with the restyle).
    "absolute",
    selected ? "ring-1 ring-inset ring-accent" : "hover:ring-1 hover:ring-inset hover:ring-line-strong",
    dashed ? "outline-1 outline-dashed outline-accent -outline-offset-1" : "",
  ].join(" ");
}

/** Whether a point (unrotated page space) is inside a rectangle, edges included. */
function inside(r: { x: number; y: number; width: number; height: number }, pt: { x: number; y: number }): boolean {
  return pt.x >= r.x && pt.x <= r.x + r.width && pt.y >= r.y && pt.y <= r.y + r.height;
}
