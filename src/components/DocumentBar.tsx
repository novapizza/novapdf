import { useEffect, useRef, useState } from "react";
import { OpacityChoices, OpacityIcon } from "./OpacityPicker";
import { SizeChoices } from "./PenSizePicker";
import { CalloutButton, FloatingBar, HistoryButtons, type BarSlot, type HistoryProps, type Stage } from "./FloatingBar";
import { Icon, type IconName } from "./nova/Icon";
import { OnStrip } from "./nova/OnStrip";
import { Segmented } from "./nova/Segmented";
import { GROUP, GROUP_DIVIDER, GROUP_PART, ICON_BUTTON } from "./nova/button-classes";
import { type AnnotStyle, SWATCHES, styleSlot } from "./AnnotationLayer";
import { type DocMode, type DocTool, MODE_TOOLS } from "../lib/tools";
import { withKey, composing } from "../lib/keys";

/* The document's floating bar (design/STYLEGUIDE.md › Document bar; Lumia's
   editor bar): Restore page, Undo and Redo (they never fold), the tool switch
   and the tool's colours, Watermark, then pages, zoom and Find at the right
   end. Folds as the room shrinks: colours, tools, the zoom %, the page field,
   zoom into one button, the page arrows, and last the colours into the Tools
   button. Watermark never folds: a More button would be as wide. */

export interface DocumentBarProps extends HistoryProps {
  /** Read or Edit: which tools the bar offers. */
  mode: DocMode;
  tool: DocTool;
  onTool: (t: DocTool) => void;
  style: AnnotStyle;
  onStyle: (s: AnnotStyle) => void;
  watermark: boolean;
  onWatermark: () => void;
  /** Watermarks other tools left in the file: a dot on the Watermark button. */
  watermarksFound: number;
  /** Sets the current page's edits back to none (`page`: its number). */
  restore: { page: number; disabled: boolean; run: () => void };
  /** The current page, 1-based. */
  page: number;
  pageCount: number;
  /** The current page's paper ("A4 Portrait"), shown in the page field's tooltip. */
  paper?: string | null;
  onPage: (n: number) => void;
  zoomPercent: number;
  /** A zoom typed into the zoom field, in percent of the printed size. */
  onZoomTo: (percent: number) => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  atFit: boolean;
  onFit: () => void;
  findOpen: boolean;
  onFind: () => void;
  /** Commands › Go to page: a new number puts the caret in the page field,
   *  its number selected. 0 asks for nothing. */
  pageRequest?: number;
  /** Told whether the page field is in the bar (it folds away first in a
   *  narrow window), at first and on each change. */
  onPageField?: (shown: boolean) => void;
}

/** The page field inside the page group: no frame of its own, the group is it.
 *  As wide as the page count's digits (set inline), so the part's 6px padding
 *  is all the room around the number, as around the zoom %. */
const PAGE_FIELD =
  "h-6 p-0 rounded bg-transparent text-center text-xs font-medium text-fg tabular-nums outline-none cursor-text select-text";

const STAGES: Stage[] = [
  {},
  // First the swatches go behind Colour; Draw's sizes and Opacity stay inline.
  { options: 1 },
  { options: 2 },
  { options: 2, tools: 1 },
  { options: 2, tools: 1, zoom: 1 },
  { options: 2, tools: 1, zoom: 1, nav: 1 },
  { options: 2, tools: 1, zoom: 2, nav: 1 },
  { options: 2, tools: 1, zoom: 2, nav: 2 },
  { options: 3, tools: 1, zoom: 2, nav: 2 },
];

/** A swatch's fill inside its border, elevated under the edge (Nova ›
 *  Colour swatches). Comment colours are content, so raw values. */
const swatchStyle = (css: string) => ({
  background: `linear-gradient(${css}, ${css}) padding-box, linear-gradient(var(--color-elevated), var(--color-elevated)) border-box`,
});

/** A framed icon button, with the on strip when `on` and, when `dot` names
 *  something to see, the accent dot at its top right (as on the Settings gear). */
function BarButton(p: { icon: IconName; label: string; tip?: string; on?: boolean; dot?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`${ICON_BUTTON} group/on relative`}
      onClick={p.onClick}
      disabled={p.disabled}
      data-tip={p.tip ?? p.label}
      aria-label={p.label}
      aria-pressed={p.on}
    >
      <Icon name={p.icon} className="text-[16px]" />
      {p.on && <OnStrip />}
      {p.dot && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-accent pointer-events-none" role="img" aria-label={p.dot} />}
    </button>
  );
}

export function DocumentBar(p: DocumentBarProps) {
  const tools = (
    <Segmented<DocTool>
      value={p.tool}
      onChange={p.onTool}
      options={MODE_TOOLS[p.mode].map((t) => ({ key: t.key, icon: t.icon, title: t.label, tip: t.tip }))}
    />
  );
  const current = MODE_TOOLS[p.mode].find((t) => t.key === p.tool)!;

  const coloured = p.tool === "highlight" || p.tool === "note" || p.tool === "ink";
  const slot = coloured ? styleSlot(p.tool as "highlight" | "note" | "ink") : null;
  // Draw's opacity: always a callout from the Opacity button, whose icon fills
  // to the level picked. Inside a folded callout the choices sit in its row
  // instead (a callout can't open another).
  const opacityChoices = p.tool === "ink" && (
    <OpacityChoices value={p.style.inkOpacity} color={p.style.ink} onChange={(v) => p.onStyle({ ...p.style, inkOpacity: v })} />
  );
  // Draw's pen size: inline, Lumia's line-width control, before the opacity
  // (Lumia: Size, then Colour).
  const sizeChoices = p.tool === "ink" && (
    <SizeChoices value={p.style.inkWidth} onChange={(w) => p.onStyle({ ...p.style, inkWidth: w })} />
  );
  const opacity = opacityChoices && (
    <CalloutButton icon="more" iconNode={<OpacityIcon value={p.style.inkOpacity} />} label="Opacity" holes>
      {opacityChoices}
    </CalloutButton>
  );
  const swatches = slot && (
      <span className="flex items-center gap-1.5" role="radiogroup" aria-label="Colour">
        {SWATCHES.map((c) => {
          const css = `rgb(${c.rgb.join(",")})`;
          const on = p.style[slot].join() === c.rgb.join();
          return (
            <button
              key={c.name}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={c.name}
              data-tip={c.name}
              className={`w-5 h-5 rounded-full border border-line flex-shrink-0 ${
                on ? "outline-[1.5px] outline-solid outline-accent outline-offset-1" : ""
              }`}
              style={swatchStyle(css)}
              onClick={() => p.onStyle({ ...p.style, [slot]: c.rgb })}
            />
          );
        })}
      </span>
  );
  const colours = slot && (
    <>
      {sizeChoices}
      {opacity}
      {swatches}
    </>
  );
  /** A folded group's controls in its callout: one row, as in the bar, wrapping
   *  only when the window is narrower (8px edges plus the panel's 10px padding). */
  const CALLOUT_ROW = "callout-row flex flex-wrap items-center gap-3 max-w-[calc(100vw-36px)]";

  const restoreLabel = `Restore page ${p.restore.page}`;
  // One button for the app's watermark and the ones already in the file (Jasper, 2026-12-12).
  const found = p.watermarksFound > 0 ? `${p.watermarksFound} found in this file` : undefined;
  const watermark = (
    <BarButton
      icon="stamp"
      label="Watermark"
      tip={found ? `Watermark (${p.watermarksFound} found)` : undefined}
      on={p.watermark}
      dot={found}
      onClick={p.onWatermark}
    />
  );

  // Page navigation looks like the zoom group: one framed box of parts.
  const pages = (field: boolean) => (
    <div className={GROUP} role="group" aria-label="Page">
      <button type="button" className={GROUP_PART} onClick={() => p.onPage(p.page - 1)} disabled={p.page <= 1} data-tip="Previous" aria-label="Previous page">
        <Icon name="chevron_left" className="text-[16px]" />
      </button>
      {field && (
        <>
          <span className={GROUP_DIVIDER} />
          <BarNumber
            value={p.page}
            label="Page number"
            // The status bar's page line and paper size live here now (Jasper, 2026-12-14).
            tip={[`Page ${p.page} of ${p.pageCount}`, p.paper].filter(Boolean).join(", ")}
            digits={String(p.pageCount).length}
            suffix={`/ ${p.pageCount}`}
            gap
            quiet
            accept={(n) => n >= 1 && n <= p.pageCount}
            onCommit={p.onPage}
            focusRequest={p.pageRequest}
          />
        </>
      )}
      <span className={GROUP_DIVIDER} />
      <button type="button" className={GROUP_PART} onClick={() => p.onPage(p.page + 1)} disabled={p.page >= p.pageCount} data-tip="Next" aria-label="Next page">
        <Icon name="chevron_right" className="text-[16px]" />
      </button>
    </div>
  );
  // An action, not a toggle: off while the page already fits the width.
  const fit = <BarButton icon="fit_width" label="Fit width" tip={withKey("Fit width", "Mod+0")} disabled={p.atFit} onClick={p.onFit} />;
  const zoom = (pct: boolean) => (
    <div className={GROUP} role="group" aria-label="Zoom level">
      <button type="button" className={GROUP_PART} onClick={p.onZoomOut} data-tip={withKey("Zoom out", "Mod+Minus")} aria-label="Zoom out">
        <Icon name="zoom_out" className="text-[16px]" />
      </button>
      {pct && (
        <>
          <span className={GROUP_DIVIDER} />
          <BarNumber
            value={p.zoomPercent}
            label="Zoom"
            digits={3}
            suffix="%"
            accept={(n) => n > 0}
            onCommit={p.onZoomTo}
          />
        </>
      )}
      <span className={GROUP_DIVIDER} />
      <button type="button" className={GROUP_PART} onClick={p.onZoomIn} data-tip={withKey("Zoom in", "Mod+Plus")} aria-label="Zoom in">
        <Icon name="zoom_in" className="text-[16px]" />
      </button>
    </div>
  );

  const slots: BarSlot[] = [
    // Restore page, Undo and Redo first, Restore leftmost (Jasper, 2026-12-11).
    {
      key: "history",
      variants: [
        <>
          <BarButton icon="reset" label={restoreLabel} disabled={p.restore.disabled} onClick={p.restore.run} />
          <HistoryButtons {...p} />
        </>,
      ],
    },
    {
      key: "tools",
      variants: [
        tools,
        <CalloutButton key="t" icon={current.icon} label="Tools" holes={!!opacityChoices}>
          <div className={CALLOUT_ROW}>
            {tools}
            {sizeChoices}
            {opacityChoices}
            {swatches}
          </div>
        </CalloutButton>,
      ],
    },
    {
      key: "options",
      join: true,
      variants: colours
        ? [
            colours,
            <>
              {sizeChoices}
              {opacity}
              <CalloutButton icon="appearance" label="Colour">
                <div className={CALLOUT_ROW}>{swatches}</div>
              </CalloutButton>
            </>,
            <CalloutButton key="c" icon="appearance" label="Colour" holes={!!opacityChoices}>
              <div className={CALLOUT_ROW}>
                {sizeChoices}
                {opacityChoices}
                {swatches}
              </div>
            </CalloutButton>,
            null,
          ]
        : [null],
      // (Without Draw, stages 1 and 2 look the same: the colours behind Colour.)
    },
    { key: "document", variants: [watermark] },
    {
      key: "nav",
      right: true,
      variants: [pages(true), pages(false), null],
    },
    {
      key: "zoom",
      variants: [
        <>
          {zoom(true)}
          {fit}
        </>,
        <>
          {zoom(false)}
          {fit}
        </>,
        <CalloutButton key="z" icon="zoom_in" label="Zoom">
          <div className="flex items-center gap-3">
            {zoom(true)}
            {fit}
          </div>
        </CalloutButton>,
      ],
    },
    {
      key: "find",
      variants: [<BarButton key="s" icon="search" label="Find" tip={withKey("Find", "Mod+F")} on={p.findOpen} onClick={p.onFind} />],
    },
  ];
  return (
    <FloatingBar
      label="Document tools"
      slots={slots}
      stages={STAGES}
      onStage={(at) => p.onPageField?.((at.nav ?? 0) === 0)}
    />
  );
}

/** A value in a bar group (page number, zoom): a borderless field as wide as
 *  its digits, then its unit or count as a plain label ("/ 12", "%"). The click
 *  area runs from the divider up to that label. Enter applies a number the value
 *  accepts; anything else, and Esc, puts the value back. Tab selects it; a click
 *  only places the caret (selecting on mouse down flashed before mouse up). */
function BarNumber(props: {
  value: number;
  label: string;
  /** The tooltip over the field and its suffix. */
  tip?: string;
  digits: number;
  suffix: string;
  /** The suffix in fg-disabled instead of its usual fg-secondary ("/ 12"). */
  quiet?: boolean;
  /** A space before the suffix ("1 / 12"), none for a unit ("150%"). */
  gap?: boolean;
  accept: (n: number) => boolean;
  onCommit: (n: number) => void;
  /** A new number focuses the field with its number selected. */
  focusRequest?: number;
}) {
  const [text, setText] = useState(String(props.value));
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // A field that mounts later (the bar unfolds) leaves an old request alone.
  const seen = useRef(props.focusRequest);
  useEffect(() => {
    const el = input.current;
    if (props.focusRequest === seen.current) return;
    seen.current = props.focusRequest;
    // The bar's measuring copy is inert: only the field on screen takes it.
    if (!el || el.closest("[inert]")) return;
    el.focus();
    el.select();
  }, [props.focusRequest]);
  /** Focus came from a press: place the caret, don't select. */
  const pressed = useRef(false);
  useEffect(() => {
    if (!focused) setText(String(props.value));
  }, [props.value, focused]);
  const commit = () => {
    const n = Math.round(Number(text));
    if (text.trim() !== "" && Number.isFinite(n) && props.accept(n)) props.onCommit(n);
    else setText(String(props.value));
  };
  return (
    <span className="h-full flex items-center pr-1.5" data-tip={props.tip}>
      <label
        className={`h-full pl-1.5${props.gap ? " pr-1" : ""} flex items-center cursor-text`}
        onPointerDown={() => (pressed.current = true)}
        // Dragged off without a click: no focus follows, so a later Tab still selects.
        onPointerLeave={() => (pressed.current = false)}
      >
        <input
          ref={input}
          className={PAGE_FIELD}
          // 1px more each side for the caret, taken back by the margins: a field
          // exactly as wide as its digits scrolled them over by the caret's width
          // when it got focus.
          style={{ width: `calc(${props.digits}ch + 2px)`, margin: "0 -1px" }}
          value={text}
          inputMode="numeric"
          aria-label={props.label}
          onFocus={(e) => {
            setFocused(true);
            if (!pressed.current) e.target.select();
            pressed.current = false;
          }}
          onBlur={() => setFocused(false)}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "Enter") {
              commit();
              (e.target as HTMLInputElement).blur();
            } else if (e.key === "Escape") {
              setText(String(props.value));
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
      </label>
      <span className={`text-xs font-medium ${props.quiet ? "text-fg-disabled" : "text-fg-secondary"} tabular-nums whitespace-nowrap`}>
        {props.suffix}
      </span>
    </span>
  );
}
