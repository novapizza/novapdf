import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { errorMessage } from "../lib/api";
import { requestRender } from "../lib/renderCache";
import type { Watermark } from "../lib/types";
import { editsAreEmpty } from "../lib/types";
import type { DocInfo, PageItem } from "../state/workspace";
import type { ScanResult } from "../lib/watermarkScan";
import { FileWatermarks } from "./FileWatermarks";
import { Icon } from "./nova/Icon";
import { OnStrip } from "./nova/OnStrip";
import { Select } from "./nova/SettingsRows";
import { MessageBox } from "./nova/MessageBox";
import { ACCENT_BUTTON, BUTTON, DANGER_BUTTON, ICON_BUTTON } from "./nova/button-classes";
import { Callout } from "./nova/Callout";
import { MENU_ROW } from "./nova/menu-classes";
import { useModalEsc } from "../hooks/use-modal-esc";

type Rgb = [number, number, number];

const DEFAULT: Watermark = {
  text: "CONFIDENTIAL",
  font: { family: "Helvetica", bold: true, italic: false },
  size: 64,
  color: [186, 26, 26],
  opacity: 0.25,
  angle: 55, // A4's diagonal (atan(842 / 595) ≈ 54.7°), corner to corner
};

const PRESETS = ["CONFIDENTIAL", "DRAFT", "DO NOT COPY", "INTERNAL USE", "PREVIEW ONLY"];

/** The form's label column: every row's label 64px wide at the Control rank. */
const LABEL = "w-16 flex-shrink-0 text-xs font-medium text-fg-secondary";

/** Watermark pigments: content colours, so raw values (Nova › Colour). */
const PIGMENTS: { name: string; rgb: Rgb }[] = [
  { name: "Blue", rgb: [9, 76, 178] },
  { name: "Red", rgb: [186, 26, 26] },
  { name: "Slate", rgb: [66, 71, 75] },
  { name: "Gold", rgb: [109, 94, 0] },
  { name: "Graphite", rgb: [115, 119, 132] },
];

export const toHex = (c: Rgb) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string): Rgb => [
  parseInt(h.slice(1, 3), 16) || 0,
  parseInt(h.slice(3, 5), 16) || 0,
  parseInt(h.slice(5, 7), 16) || 0,
];
const sameColor = (a: Rgb, b: Rgb) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Nova's colour swatch (Nova › Colour swatches): a 24px circle on
 *  `elevated` with a `line` edge, the colour inside the border, the pick a
 *  1.5px accent ring 1px out. */
function swatchClass(picked: boolean): string {
  return `relative w-6 h-6 rounded-full border border-line flex-shrink-0 flex items-center justify-center overflow-hidden ${
    picked ? "outline-[1.5px] outline-solid outline-accent outline-offset-1" : ""
  }`;
}

/** Swatches for a content colour (text, watermark): the presets, then
 *  Custom, which opens the native colour input. A colour that matches no
 *  preset shows on Custom, picked. */
export function ContentSwatches(props: { colors: { name: string; rgb: Rgb }[]; value: Rgb; onChange: (c: Rgb) => void }) {
  const custom = !props.colors.some((c) => sameColor(c.rgb, props.value));
  return (
    <div className="flex items-center gap-1.5">
      {props.colors.map((c) => {
        const picked = sameColor(c.rgb, props.value);
        return (
          <button
            key={c.name}
            type="button"
            className={swatchClass(picked)}
            style={{ backgroundColor: toHex(c.rgb), backgroundClip: "padding-box" }}
            onClick={() => props.onChange(c.rgb)}
            data-tip={c.name}
            aria-label={c.name}
            aria-pressed={picked}
          />
        );
      })}
      <span
        className={`${swatchClass(custom)} bg-elevated`}
        style={custom ? { backgroundColor: toHex(props.value), backgroundClip: "padding-box" } : undefined}
        data-tip="Custom"
      >
        {!custom && <Icon name="plus" className="text-[14px] text-fg-secondary" />}
        {/* The native picker opens from the swatch: the input covers it and
            draws nothing of its own. */}
        <input
          type="color"
          value={toHex(props.value)}
          onChange={(e) => props.onChange(fromHex(e.target.value))}
          aria-label="Custom colour"
          className="absolute inset-0 w-full h-full opacity-0"
        />
      </span>
    </div>
  );
}

/** Nova's slider (Nova › Sliders): a flat 4px line-strong track, the accent
 *  up to a 14px white knob with a line-strong edge (edit.css `.nova-range`).
 *  Label left at the Control rank, the value right in 11px tabular-nums
 *  with its unit and no space ("48pt"). A 32px row, like the dialog's
 *  others. */
export function Slider(props: { label: string; value: number; unit: string; min: number; max: number; onChange: (v: number) => void }) {
  const id = useId();
  const share = (props.value - props.min) / (props.max - props.min);
  return (
    <div className="h-8 flex items-center gap-3">
      <label htmlFor={id} className={LABEL}>
        {props.label}
      </label>
      <div className="relative flex-1 h-3.5">
        <span className="absolute inset-x-0 top-[5px] h-1 rounded-full bg-line-strong" />
        {/* The accent reaches the knob's centre: the knob travels 14px less
            than the track. */}
        <span
          className="absolute left-0 top-[5px] h-1 rounded-full bg-accent"
          style={{ width: `calc(7px + (100% - 14px) * ${share})` }}
        />
        <input
          id={id}
          type="range"
          min={props.min}
          max={props.max}
          value={props.value}
          onChange={(e) => props.onChange(Number(e.target.value))}
          className="nova-range absolute inset-0 w-full h-3.5"
        />
      </div>
      <span className="w-10 flex-shrink-0 text-right text-[11px] font-medium text-fg-secondary tabular-nums">
        {props.value}
        {props.unit}
      </span>
    </div>
  );
}

/** Bold / Italic: a framed icon button with the on strip while on. */
export function StyleToggle(props: { icon: "bold" | "italic"; label: string; on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`${ICON_BUTTON} relative group/on`}
      onClick={props.onToggle}
      data-tip={props.label}
      aria-label={props.label}
      aria-pressed={props.on}
    >
      <Icon name={props.icon} className="text-[16px]" />
      {props.on && <OnStrip />}
    </button>
  );
}

/** The text field's chevron and the presets menu it opens (Nova › Callouts and
 *  menus): a menu of the five, the current one checked. Arrow keys, Home and End
 *  move through it; Esc closes it and leaves the dialog open; a pick closes it
 *  and puts the cursor back in the field. */
function PresetMenu(props: { value: string; onPick: (text: string) => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useModalEsc(open, () => {
    setOpen(false);
    btn.current?.focus();
  });

  useEffect(() => {
    if (!open) return;
    const rows = [...menu.current!.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")];
    (rows.find((r) => r.getAttribute("aria-checked") === "true") ?? rows[0]).focus({ preventScroll: true });
  }, [open]);

  const onKey = (e: KeyboardEvent) => {
    const rows = [...menu.current!.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const to =
      e.key === "ArrowDown" ? (at + 1) % rows.length
      : e.key === "ArrowUp" ? (at - 1 + rows.length) % rows.length
      : e.key === "Home" ? 0
      : e.key === "End" ? rows.length - 1
      : null;
    if (to !== null) {
      e.preventDefault();
      rows[to].focus();
    } else if (e.key === "Tab") {
      e.preventDefault();
      setOpen(false);
      btn.current?.focus();
    }
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className="relative group/on self-stretch w-[30px] inline-flex items-center justify-center rounded-r-[7px] text-fg-secondary hover:bg-elevated-hover hover:text-fg"
        onClick={() => setOpen((o) => !o)}
        data-tip={open ? undefined : "Presets"}
        aria-label="Presets"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Icon name="chevron_down" className="text-[16px]" />
        {open && <OnStrip />}
      </button>
      {open && (
        <Callout anchor={btn.current} onClose={close}>
          <div ref={menu} role="menu" aria-label="Presets" className="w-40" onKeyDown={onKey}>
            {PRESETS.map((t) => (
              <button
                key={t}
                type="button"
                role="menuitemradio"
                aria-checked={props.value === t}
                className={`${MENU_ROW} ${props.value === t ? "text-fg" : ""}`}
                onClick={() => {
                  setOpen(false);
                  props.onPick(t);
                }}
              >
                <span className="flex-1">{t}</span>
                {props.value === t && <Icon name="check" className="text-[16px]" />}
              </button>
            ))}
          </div>
        </Callout>
      )}
    </>
  );
}

/** The app's own watermark (add, change, remove), and over it the status row for
 *  the watermarks other tools left in the file (`FileWatermarks`). The two are
 *  independent: Remove there applies at once, as page edits, and the dialog stays
 *  open. 480px wide, the preview at the left of the form (Jasper, 2026-12-14: the
 *  narrower control column keeps the form's controls from running wide; this departs
 *  from Nova › Dialogs › A picture's dialog). */
export function WatermarkDialog(props: {
  current: Watermark | null;
  fonts: string[];
  previewPage: PageItem | null;
  pageCount: number;
  /** The documents to look in for other watermarks, and the workspace's pages. */
  docs: DocInfo[];
  pages: PageItem[];
  /** A phrase to look for in the file too ("Remove everywhere" on a text). */
  findText?: string;
  onApply: (w: Watermark | null) => void;
  onRemoveFound: (results: ScanResult[]) => void;
  onClose: () => void;
}) {
  const [wm, setWm] = useState<Watermark>(props.current ?? DEFAULT);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const valid = wm.text.trim().length > 0 && wm.text.length <= 500;
  const titleId = useId();

  // The preview follows the controls while they move: one render at a time, and as
  // soon as it lands the next one starts with the values as they are by then. (A
  // pause before each render left the preview still until a slider stopped.)
  const latest = useRef({ wm, page: props.previewPage, valid });
  latest.current = { wm, page: props.previewPage, valid };
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const renderPreview = () => {
    const { wm: w, page, valid: ok } = latest.current;
    if (busy.current || !page || !ok) return;
    busy.current = true;
    requestRender({
      docId: page.docId,
      pageIndex: page.pageIndex,
      width: 420,
      format: "jpeg",
      rotation: page.rotation,
      edits: editsAreEmpty(page.edits) ? null : page.edits,
      watermark: w,
      priority: "view",
    })
      .then(
        // Shown even if the controls moved on: one render runs at a time, so this
        // is never older than what is on screen.
        (u) => alive.current && (setPreview(u), setError(null)),
        (e) => alive.current && latest.current.wm === w && setError(errorMessage(e)),
      )
      .finally(() => {
        busy.current = false;
        // The controls moved on while this one rendered: show where they are now.
        if (alive.current && latest.current.wm !== w) renderPreview();
      });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(renderPreview, [JSON.stringify(wm), props.previewPage, valid]);

  useModalEsc(true, props.onClose);

  const set = (patch: Partial<Watermark>) => setWm({ ...wm, ...patch });
  const fonts = props.fonts.includes(wm.font.family) ? props.fonts : [wm.font.family, ...props.fonts];

  return (
    <div
      className="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-scrim"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-[480px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-32px)] overflow-y-auto rounded-lg bg-elevated border border-line p-3 flex flex-col gap-3"
      >
        <div className="flex flex-col gap-2">
          <h2 id={titleId} className="text-sm font-semibold text-fg">
            Watermark
          </h2>
          <p className="text-xs text-fg-secondary">
            Text on every page, tagged so you can remove it later.
          </p>
        </div>

        <FileWatermarks docs={props.docs} pages={props.pages} initialText={props.findText ?? ""} onRemove={props.onRemoveFound} />

        {/* The preview at the left, the form at the right: the field, then even
            32px rows with one label column and one right edge. */}
        <div className="flex items-start gap-3">
          <div className="w-[180px] h-[220px] p-2 rounded-md bg-content ring-1 ring-inset ring-line flex items-center justify-center overflow-hidden flex-shrink-0">
            {preview && <img src={preview} alt="Watermark preview" className="max-w-full max-h-full object-contain" />}
          </div>
          <div className="flex-1 min-w-0 flex flex-col gap-3">
            {/* The text field: clear, then the presets behind the chevron. */}
            <div className="h-8 flex items-center rounded-lg bg-elevated border border-line has-[input:focus]:border-accent">
              <input
                ref={field}
                className="flex-1 min-w-0 h-full px-2.5 bg-transparent text-xs font-medium text-fg placeholder:text-fg-tertiary outline-none focus-visible:outline-none"
                value={wm.text}
                maxLength={500}
                onChange={(e) => set({ text: e.target.value })}
                placeholder="Watermark text"
                aria-label="Watermark text"
                autoFocus
              />
              {wm.text && (
                <button
                  type="button"
                  className="mr-1 w-5 h-5 inline-flex items-center justify-center rounded-md text-fg-secondary hover:text-fg"
                  onClick={() => set({ text: "" })}
                  data-tip="Clear"
                  aria-label="Clear"
                >
                  <Icon name="close" className="text-[14px]" />
                </button>
              )}
              <span className="self-stretch w-px bg-line-subtle" />
              <PresetMenu
                value={wm.text}
                onPick={(text) => {
                  set({ text });
                  field.current?.focus();
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <div className="h-8 flex items-center gap-3">
                <span className={LABEL}>Typeface</span>
                <div className="flex-1 min-w-0">
                  <Select
                    value={wm.font.family}
                    onChange={(family) => set({ font: { ...wm.font, family } })}
                    options={fonts.map((f) => ({ value: f, label: f }))}
                    label="Typeface"
                    full
                  />
                </div>
                <StyleToggle icon="bold" label="Bold" on={wm.font.bold} onToggle={() => set({ font: { ...wm.font, bold: !wm.font.bold } })} />
                <StyleToggle
                  icon="italic"
                  label="Italic"
                  on={wm.font.italic}
                  onToggle={() => set({ font: { ...wm.font, italic: !wm.font.italic } })}
                />
              </div>
              <Slider label="Size" value={wm.size} unit="pt" min={8} max={200} onChange={(v) => set({ size: v })} />
              <Slider label="Angle" value={wm.angle} unit="°" min={-90} max={90} onChange={(v) => set({ angle: v })} />
              <Slider
                label="Opacity"
                value={Math.round(wm.opacity * 100)}
                unit="%"
                min={5}
                max={100}
                onChange={(v) => set({ opacity: v / 100 })}
              />
              <div className="h-8 flex items-center gap-3">
                <span className={LABEL}>Colour</span>
                <ContentSwatches colors={PIGMENTS} value={wm.color} onChange={(color) => set({ color })} />
              </div>
            </div>
          </div>
        </div>
        {error && <MessageBox kind="error" message="Couldn't show preview" detail={error} />}

        <div className="flex items-center justify-end gap-3">
          {props.current && (
            <button type="button" className={`${DANGER_BUTTON} mr-auto`} onClick={() => props.onApply(null)}>
              Remove watermark
            </button>
          )}
          <button type="button" className={BUTTON} onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" className={ACCENT_BUTTON} disabled={!valid} onClick={() => props.onApply(wm)}>
            {props.current ? "Change watermark" : "Add watermark"}
          </button>
        </div>
      </div>
    </div>
  );
}
