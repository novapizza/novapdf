import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Align, ImageInfo, LooseText, Paragraph, Rect, TextBlock } from "../lib/types";
import type { Split } from "../lib/links";
import { withKey, composing } from "../lib/keys";
import { Icon, type IconName } from "./nova/Icon";
import { OnStrip } from "./nova/OnStrip";
import { Segmented } from "./nova/Segmented";
import { Select } from "./nova/SettingsRows";
import { MessageBox } from "./nova/MessageBox";
import { ACCENT_BUTTON, BUTTON, DANGER_BUTTON, DANGER_ICON_BUTTON, ICON_BUTTON, TEXT_AREA } from "./nova/button-classes";
import { CALLOUT_GAP, CalloutArrow } from "./nova/CalloutArrow";
import { PANEL_BOX } from "./nova/menu-classes";
import { ContentSwatches, StyleToggle } from "./WatermarkDialog";

type Rgb = [number, number, number];

/** Text colours offered as swatches: content colours, so raw values. */
export const TEXT_COLORS: { name: string; rgb: Rgb }[] = [
  { name: "Black", rgb: [0, 0, 0] },
  { name: "Grey", rgb: [89, 89, 89] },
  { name: "Red", rgb: [192, 0, 0] },
  { name: "Blue", rgb: [0, 70, 180] },
  { name: "Green", rgb: [0, 120, 60] },
];

const ALIGNS: { key: Align; icon: "align_left" | "align_center" | "align_right" | "align_justify"; tip: string }[] = [
  { key: "left", icon: "align_left", tip: "Left" },
  { key: "center", icon: "align_center", tip: "Centre" },
  { key: "right", icon: "align_right", tip: "Right" },
  { key: "justify", icon: "align_justify", tip: "Justify" },
];

/** The side panel (the linked-paragraph editor): floats over the document's
 *  right edge (it comes and goes, so docking it would resize every page). */
const PANEL = "inspector w-[296px] max-h-full overflow-y-auto rounded-lg bg-toolbar ring-1 ring-inset ring-line p-3 space-y-4";
const TITLE = "text-sm font-semibold text-fg";
/** A callout's title: the Group rank, as the comment card's. */
const CALLOUT_TITLE = "text-xs font-semibold text-fg";
/** The text callout's columns (Jasper, 2026-12-14). Row 1: Font, then Size,
 *  Bold and Italic. Row 2, across all four: Align (segmented), the colour
 *  swatches and Custom, More. Every control is 32px, 6px apart. */
const CALLOUT_GRID = "grid grid-cols-[1fr_88px_32px_32px] gap-1.5 items-center";
/** More's rows (Jasper, 2026-12-14: "three options per row"), each setting a
 *  third of the row: Line height, Wrap width, First-line indent; Letter width,
 *  X, Y (Baseline); then for a paragraph with another page Split across pages
 *  with Next page… and Previous page…. */
const MORE_GRID = "col-span-4 grid grid-cols-3 gap-1.5 items-center";
/** A value in the callout (Nova › Floating bars › Values are fields): a framed
 *  32px group whose label (icon or letter) and borderless field sit 6px in, the
 *  unit right after the digits. The whole frame is the click area. */
const FIELD_FRAME =
  "h-8 min-w-0 px-1.5 flex items-center gap-1 rounded-lg bg-elevated border border-line focus-within:border-accent cursor-text";

interface Props {
  fonts: string[];
  /** Page number the selection is on, if any. */
  pageNumber: number | null;
  block: TextBlock | null;
  /** Set when the selected block is half of a paragraph linked across pages. */
  linked: { pageA: number; pageB: number } | null;
  paragraph: Paragraph | null;
  loose: LooseText | null;
  /** A picked picture, and whether it was replaced already. */
  image?: ImageInfo | null;
  imageReplaced?: boolean;
  onReplaceImage?: () => void;
  onUpdateBlock: (b: TextBlock) => void;
  onDelete: () => void;
  onUnlink: () => void;
  /** Start linking the selected paragraph with one on the next / previous page. */
  onLinkNext: (() => void) | null;
  onLinkPrev: (() => void) | null;
  onRemoveEverywhere: () => void;
  /** The text box's rarely used rows (indent, letter width, X, baseline) shown.
   *  Left out, the panel keeps it itself. */
  more?: boolean;
  onMore?: (open: boolean) => void;
  /** Enter in a number field, while the text is being typed: back to the typing
   *  box (the field commits as it loses focus). Left out, Enter leaves the field. */
  onFieldDone?: () => void;
}

interface NumberProps {
  /** The field's full name: its accessible name and tooltip. */
  label: string;
  value: number | null;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  placeholder?: string;
  onCommit: (v: number | null) => void;
  onDone?: () => void;
  /** Shown before the field: an icon, or a short label ("X"). */
  icon?: IconName;
  short?: string;
  /** Grid placement (a column span). */
  className?: string;
}

/** A number in a borderless field that commits on blur / Enter, so typing does
 *  not flood undo history. Up / Down step it like a number input. The field is
 *  as wide as its digits, the unit right after them. */
function NumberField(props: NumberProps) {
  const shown = (v: number | null) => (v == null ? "" : String(v));
  const [text, setText] = useState(shown(props.value));
  useEffect(() => setText(shown(props.value)), [props.value]);
  const clamp = (n: number) => Math.min(props.max, Math.max(props.min, n));
  const commit = () => {
    const revert = () => setText(shown(props.value));
    // A blank field means "none" only where that is allowed (a placeholder says what
    // none means); elsewhere it reverts, since Number("") is 0.
    if (text.trim() === "") return props.placeholder ? props.onCommit(null) : revert();
    const n = Number(text);
    if (!Number.isFinite(n)) return revert();
    const v = clamp(n);
    if (v !== props.value) props.onCommit(v);
    else setText(String(v));
  };
  const step = (dir: 1 | -1) => {
    const n = Number(text);
    const from = Number.isFinite(n) && text.trim() !== "" ? n : (props.value ?? props.min);
    const s = props.step ?? 1;
    setText(String(clamp(Math.round((from + dir * s) / s) * s)));
  };
  const empty = text === "";
  return (
    <label className={`${FIELD_FRAME} ${props.className ?? ""}`} data-tip={props.label}>
      {props.icon && <Icon name={props.icon} className="text-[16px] text-fg-secondary flex-shrink-0" />}
      {props.short && <span className="text-xs font-medium text-fg-secondary flex-shrink-0">{props.short}</span>}
      {/* As wide as its text: an invisible copy in the same grid cell sizes it
          (1px more for the caret). */}
      <span className="min-w-0 inline-grid">
        <span className="col-start-1 row-start-1 invisible whitespace-pre pr-px text-xs font-medium tabular-nums" aria-hidden>
          {empty ? props.placeholder : text}
        </span>
        <input
          type="text"
          inputMode="decimal"
          className="col-start-1 row-start-1 w-0 min-w-full bg-transparent outline-none text-xs font-medium text-fg tabular-nums placeholder:text-fg-tertiary"
          value={text}
          placeholder={props.placeholder}
          spellCheck={false}
          aria-label={props.label}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "Enter") {
              // Typing: back to the typing box, which commits this field as it blurs.
              if (props.onDone) props.onDone();
              else (e.target as HTMLInputElement).blur();
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              step(e.key === "ArrowUp" ? 1 : -1);
            }
          }}
        />
      </span>
      {props.unit && !empty && <span className="-ml-1 text-xs font-medium text-fg-secondary flex-shrink-0">{props.unit}</span>}
    </label>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-3">{children}</div>;
}

/** What a picked text box or paragraph from the file can change, laid out as a
 *  two-row toolbar (Jasper, 2026-12-14: "everything can live in 2 lines"). A
 *  paragraph's block is the draft it becomes as it is typed. More adds the
 *  rarely used values and, for a paragraph, linking it with its other half on
 *  the next or previous page (Jasper, 2026-12-14: "it should live in the 'more'
 *  section"). */
function BlockPanel(p: Props & { block: TextBlock }) {
  const b = p.block;
  const para = p.paragraph;
  const [ownMore, setOwnMore] = useState(false);
  const more = p.more ?? ownMore;
  const setMore = p.onMore ?? setOwnMore;
  const set = (patch: Partial<TextBlock>) => p.onUpdateBlock({ ...b, ...patch });
  const fonts = p.fonts.includes(b.font.family) ? p.fonts : [b.font.family, ...p.fonts];
  const done = p.onFieldDone;
  return (
    <div className="text-panel flex flex-col gap-2.5">
      {/* The title shows only for a linked paragraph (its pages and actions);
          otherwise the callout is controls alone, and the title is for screen
          readers. */}
      <h3 className={p.linked ? CALLOUT_TITLE : "sr-only"}>
        {p.linked
          ? `Linked paragraph (pages ${p.linked.pageA}–${p.linked.pageB})`
          : // An edited paragraph is a block too; DocumentView gives its id the "para" prefix.
            para || b.id.startsWith("para-")
            ? "Paragraph"
            : "Text box"}
      </h3>
      <div className={CALLOUT_GRID}>
        <div className="min-w-0">
          <Select
            value={b.font.family}
            onChange={(family) => set({ font: { ...b.font, family } })}
            options={fonts.map((f) => ({ value: f, label: f }))}
            label="Font"
            tip={b.font.family}
            full
          />
        </div>
        <NumberField label="Size" value={b.size} min={1} max={500} step={0.5} unit="pt" onCommit={(v) => v && set({ size: v })} onDone={done} />
        <StyleToggle icon="bold" label="Bold" on={b.font.bold} onToggle={() => set({ font: { ...b.font, bold: !b.font.bold } })} />
        <StyleToggle icon="italic" label="Italic" on={b.font.italic} onToggle={() => set({ font: { ...b.font, italic: !b.font.italic } })} />

        {/* Row 2 (Jasper, 2026-12-14): every alignment and colour inline, More at
            the right edge. */}
        <div className="col-span-4 flex items-center justify-between gap-1.5">
          <Segmented
            value={b.align}
            onChange={(align) => set({ align })}
            options={ALIGNS.map((a) => ({ key: a.key, icon: a.icon, title: `Align ${a.key}`, tip: a.tip }))}
          />
          <ContentSwatches colors={TEXT_COLORS} value={b.color} onChange={(color) => set({ color })} />
          <button
            type="button"
            className={`${ICON_BUTTON} group/on relative`}
            aria-label="More"
            aria-expanded={more}
            data-tip="More"
            onClick={() => setMore(!more)}
          >
            <Icon name="more" className="text-[16px]" />
            {more && <OnStrip />}
          </button>
        </div>

        {/* Not behind More: it says what any edit will do. */}
        {para?.mixedStyles && (
          <p className="mixed-styles col-span-4 flex items-center gap-1.5 text-xs text-fg-secondary">
            <Icon name="warning" className="text-[16px] text-warning-text flex-shrink-0" />
            {para.lines?.some((l) => l.runs?.length)
              ? "Mixed styles: each part keeps its own. A new font, size or colour gives the paragraph one style"
              : "Mixed styles: an edit gives the whole paragraph one style"}
          </p>
        )}

        {more && (
          <div className={MORE_GRID}>
            <NumberField
              label="Line height"
              icon="line_height"
              value={b.lineHeight}
              min={0.5}
              max={5}
              step={0.05}
              onCommit={(v) => v && set({ lineHeight: v })}
              onDone={done}
            />
            <NumberField
              label="Wrap width"
              icon="wrap_width"
              value={b.width == null ? null : Math.round(b.width)}
              min={10}
              max={5000}
              unit="pt"
              placeholder="None"
              onCommit={(v) => set({ width: v })}
              onDone={done}
            />
            <NumberField
              label="First-line indent"
              icon="indent"
              value={Math.round((b.indent ?? 0) * 10) / 10}
              min={0}
              max={500}
              step={0.5}
              unit="pt"
              onCommit={(v) => v != null && set({ indent: v })}
              onDone={done}
            />
            <NumberField
              label="Letter width"
              icon="letter_width"
              value={Math.round((b.hScale ?? 1) * 1000) / 10}
              min={50}
              max={200}
              step={0.5}
              unit="%"
              onCommit={(v) => v != null && set({ hScale: v / 100 })}
              onDone={done}
            />
            <NumberField label="X" short="X" value={Math.round(b.x * 10) / 10} min={-5000} max={5000} step={0.5} unit="pt" onCommit={(v) => v != null && set({ x: v })} onDone={done} />
            <NumberField
              label="Baseline"
              short="Y"
              value={Math.round(b.baseline * 10) / 10}
              min={-5000}
              max={5000}
              step={0.5}
              unit="pt"
              onCommit={(v) => v != null && set({ baseline: v })}
              onDone={done}
            />
            {/* A one-page document has no page to link to (Jasper, 2026-12-14).
                Each a third of the row; the full action stays the accessible
                name. */}
            {(p.onLinkNext || p.onLinkPrev) && (
              <>
                <span className="text-xs font-medium text-fg-secondary truncate">Split across pages</span>
                <button
                  type="button"
                  className={`${BUTTON} justify-center px-1.5`}
                  onClick={p.onLinkNext ?? undefined}
                  disabled={!p.onLinkNext}
                  aria-label="Link to next page…"
                >
                  Next page…
                </button>
                <button
                  type="button"
                  className={`${BUTTON} justify-center px-1.5`}
                  onClick={p.onLinkPrev ?? undefined}
                  disabled={!p.onLinkPrev}
                  aria-label="Link to previous page…"
                >
                  Previous page…
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {/* No Edit text or Delete (Jasper, 2026-12-14): the box is typed into on the
          page, and emptying it or the Delete key removes it. A linked paragraph
          keeps Unlink and Delete paragraph, which act on both pages. */}
      {p.linked && (
        <Actions>
          <button type="button" className={BUTTON} onClick={p.onUnlink}>
            Unlink
          </button>
          <button type="button" className={DANGER_BUTTON} onClick={p.onDelete}>
            Delete paragraph
          </button>
        </Actions>
      )}
    </div>
  );
}

/** What is picked in the document view, as the content of a callout at it
 *  (DocumentView puts it in a `TextCallout`): a text box or paragraph (with the
 *  draft it becomes as `block`), or a text object or watermark. */
export function Inspector(p: Props) {
  if (p.block) return <BlockPanel {...p} block={p.block} />;

  if (p.loose) {
    const l = p.loose;
    // A callout at the object (Jasper, 2026-12-14: "make the watermark side
    // panel a callout too"), one compact row: the text, cut to one line with
    // the whole of it as tooltip, then the two actions as icons ("make it
    // compact with icons inline with the text preview"). No Rotated /
    // Transparent tags: the object is on the page beside it, and nobody acts on
    // them. The title is for screen readers.
    const text = l.text || "(no text)";
    return (
      <div className="object-panel flex items-center gap-1.5">
        <h3 className="sr-only">{l.watermarkMark ? "Watermark" : "Text object"}</h3>
        <p
          className="quote h-8 min-w-0 max-w-[204px] px-2.5 flex items-center rounded-lg border border-line text-xs font-medium text-fg"
          data-tip={text}
        >
          <span className="truncate">{text}</span>
        </p>
        <button type="button" className={DANGER_ICON_BUTTON} onClick={p.onDelete} aria-label="Delete" data-tip="Delete">
          <Icon name="trash" className="text-[16px]" />
        </button>
        {l.text && (
          <button
            type="button"
            className={ICON_BUTTON}
            onClick={p.onRemoveEverywhere}
            aria-label="Delete from all pages"
            data-tip="Delete from all pages"
          >
            <Icon name="list_x" className="text-[16px]" />
          </button>
        )}
      </div>
    );
  }

  if (p.image) {
    // The same compact row as a text object's: what it is, then Replace and Delete.
    return (
      <div className="object-panel flex items-center gap-1.5">
        <h3 className="sr-only">Picture</h3>
        <p className="quote h-8 px-2.5 flex items-center rounded-lg border border-line text-xs font-medium text-fg">
          {p.imageReplaced ? "Picture (replaced)" : "Picture"}
        </p>
        <button
          type="button"
          className={ICON_BUTTON}
          onClick={p.onReplaceImage}
          aria-label="Replace picture…"
          data-tip="Replace picture… (keeps its place and size)"
        >
          <Icon name="image_replace" className="text-[16px]" />
        </button>
        <button type="button" className={DANGER_ICON_BUTTON} onClick={p.onDelete} aria-label="Delete" data-tip="Delete">
          <Icon name="trash" className="text-[16px]" />
        </button>
      </div>
    );
  }

  // Nothing selected: no panel (the help text it held is gone, Restore page
  // is in the document bar).
  return null;
}

/** The text callout's width: row 2 (the 118px Align control, five swatches and
 *  Custom at 24px, 6px apart, and More, 6px between them) plus the 10px padding.
 *  300px can't hold it: 24px is the guide's only swatch size. */
export const CALLOUT_W = 356;
/** Height the callout is placed with until it has been measured. */
const CALLOUT_H = 96;
/** Room kept between the callout and the document area's edges (Nova › Callouts
 *  and menus: 8px inside the window). */
const EDGE = 8;

/**
 * Places the text callout (`w` × `h` px) at the text it edits (`anchor`), both in
 * the document's scrolled content, in px: CALLOUT_GAP above it, centred on it and
 * kept EDGE inside the visible part of the document (`view`) from side to side.
 * Below the text when there is no room above it on screen, and on the side with
 * more room when neither has enough, kept EDGE inside the view (text or a
 * watermark taller than the screen): it never covers the text unless it has to,
 * and never leaves the screen. `side` is the box's edge the triangle sits on; `tip` its x from the
 * box's left.
 */
export function placeTextCallout(anchor: Rect, view: Rect, w: number, h: number) {
  const centre = anchor.x + anchor.width / 2;
  const left = Math.max(view.x + EDGE, Math.min(centre - w / 2, view.x + view.width - w - EDGE));
  const above = anchor.y - CALLOUT_GAP - h;
  const below = anchor.y + anchor.height + CALLOUT_GAP;
  // Text taller than the screen has room on neither side: the side with more.
  const fitsAbove = above >= view.y + EDGE;
  const fitsBelow = below + h <= view.y + view.height - EDGE;
  const goAbove = fitsAbove || (!fitsBelow && anchor.y - view.y > view.y + view.height - (anchor.y + anchor.height));
  let top = goAbove ? above : below;
  if (!fitsAbove && !fitsBelow) top = Math.max(view.y + EDGE, Math.min(top, view.y + view.height - h - EDGE));
  // The triangle stays inside the box near its ends (its 16px base plus the 8px corner).
  const tip = Math.max(16, Math.min(centre - left, w - 16));
  return { left, top, side: (goAbove ? "bottom" : "top") as "top" | "bottom", tip };
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

/**
 * The text box or paragraph's panel as a Nova callout above the text (Jasper,
 * 2026-12-14). It sits in the document's scrolled content, beside the pages (a
 * page clips what it holds), so it moves with the text as the document scrolls
 * and zooms. While the text is typed (`typing`) it points at the typing box as
 * drawn, line pill included, and its controls keep the typing going: buttons
 * don't take focus, a font pick and Enter in a field go back to the typing box,
 * and focus moving on to anything else ends the typing (`onLeave`).
 */
export function TextCallout(props: {
  anchor: Rect;
  view: Rect;
  typing: boolean;
  onLeave: () => void;
  onRefocus: () => void;
  /** Left out: CALLOUT_W. "fit": as wide as its content, measured. */
  width?: number | "fit";
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(CALLOUT_H);
  const [fitW, setFitW] = useState(CALLOUT_W);
  const [typed, setTyped] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    if (el.offsetHeight && el.offsetHeight !== height) setHeight(el.offsetHeight);
    if (props.width === "fit" && el.offsetWidth && el.offsetWidth !== fitW) setFitW(el.offsetWidth);
    // The typing box as drawn: it grows with the text and the line pill under it.
    const parent = el.parentElement!;
    const editor = props.typing ? parent.querySelector(".editor-box") : null;
    let next: Rect | null = null;
    const r = editor?.getBoundingClientRect();
    const pr = parent.getBoundingClientRect();
    if (r && r.width > 0 && pr.width > 0) {
      // Client px to the content's CSS px (the interface size zooms the page).
      const k = parent.offsetWidth / pr.width;
      next = { x: (r.left - pr.left) * k, y: (r.top - pr.top) * k, width: r.width * k, height: r.height * k };
    }
    if (JSON.stringify(next) !== JSON.stringify(typed)) setTyped(next);
  });
  const anchor = typed ? union(props.anchor, typed) : props.anchor;
  const fit = props.width === "fit";
  const width = props.width === "fit" ? fitW : (props.width ?? CALLOUT_W);
  const pos = placeTextCallout(anchor, props.view, width, height);
  return (
    <div
      ref={box}
      className={`text-callout absolute z-[5] ${PANEL_BOX}`}
      style={{ left: pos.left, top: pos.top, width: fit ? "max-content" : width }}
      // Only the text fields and the font select take focus: the rest keeps it in
      // the typing box (or wherever it is).
      onMouseDown={(e) => {
        if (!(e.target as Element).closest("input[type=text], textarea, select")) e.preventDefault();
      }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => {
        if (props.typing && e.target instanceof HTMLSelectElement) props.onRefocus();
      }}
      onBlur={(e) => {
        // Focus going on from a field to something else (Tab) ends the typing; a
        // press elsewhere is DocumentView's press listener's.
        const to = e.relatedTarget as Element | null;
        if (props.typing && to && !box.current!.contains(to) && !to.closest(".inline-editor")) props.onLeave();
      }}
    >
      <CalloutArrow side={pos.side} centre={pos.tip} />
      {props.children}
    </div>
  );
}

/** Side panel for editing a paragraph that runs across two pages. */
export function LinkEditor(props: {
  pageA: number;
  pageB: number;
  text: string;
  split: Split | null;
  capacityA: number;
  capacityB: number;
  busy: boolean;
  error: string | null;
  isNew: boolean;
  onChange: (text: string) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  const s = props.split;
  const overflow = s?.overflow ?? 0;
  const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
  return (
    <aside className={`${PANEL} link-editor`}>
      <h3 className={TITLE}>
        Linked paragraph (pages {props.pageA}–{props.pageB})
      </h3>
      <textarea
        ref={ref}
        className={`link-text ${TEXT_AREA} w-full min-h-[220px]`}
        value={props.text}
        spellCheck
        aria-label="Paragraph text"
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          // Blur first: macOS only takes down its autocomplete pop-up on a blur.
          if (composing(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.currentTarget.blur();
            props.onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            e.currentTarget.blur();
            props.onDone();
          }
          e.stopPropagation();
        }}
      />
      <div className="space-y-2">
        <Meter label={`Page ${props.pageA}: ${s ? s.linesA : "…"} / ${props.capacityA} lines`} used={s?.linesA} capacity={props.capacityA} over={false} />
        <Meter
          label={`Page ${props.pageB}: ${s ? s.linesB : "…"} / ${props.capacityB} lines`}
          used={s?.linesB}
          capacity={props.capacityB}
          over={overflow > 0}
        />
      </div>
      {overflow > 0 && (
        <MessageBox
          kind="error"
          message={`${lines(overflow)} too long`}
          detail={`Page ${props.pageB} is full. Shorten the text.`}
        />
      )}
      {props.error && <MessageBox kind="error" message="Couldn't lay out text" detail={props.error} />}
      <div className="flex items-center justify-end gap-3">
        {props.busy && <Icon name="spinner" className="mr-auto text-[16px] text-fg-secondary animate-spin" title="Measuring" />}
        <button type="button" className={BUTTON} onClick={props.onCancel} data-tip={withKey("Cancel", "Esc")}>
          Cancel
        </button>
        <button
          type="button"
          className={ACCENT_BUTTON}
          onClick={props.onDone}
          disabled={overflow > 0 || props.busy || !s}
          data-tip={withKey("Apply", "Mod+Enter")}
        >
          {props.isNew ? "Link and apply" : "Apply"}
        </button>
      </div>
    </aside>
  );
}

/** A line budget: Nova's slider track without its knob (`.meter`), the
 *  accent fill, danger-text when the text does not fit. */
function Meter(props: { label: string; used: number | undefined; capacity: number; over: boolean }) {
  const share = props.used == null || props.capacity <= 0 ? 0 : Math.min(1, props.used / props.capacity);
  return (
    <div className="space-y-1">
      <p className={`text-[10px] font-medium tabular-nums ${props.over ? "text-danger-text" : "text-fg-secondary"}`}>{props.label}</p>
      <div className="meter">
        <span className={props.over ? "bg-danger-text" : "bg-accent"} style={{ width: `${props.over ? 100 : share * 100}%` }} />
      </div>
    </div>
  );
}
