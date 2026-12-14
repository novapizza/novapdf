import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Callout } from "./nova/Callout";
import { Icon, type IconName } from "./nova/Icon";
import { OnStrip } from "./nova/OnStrip";
import { ICON_BUTTON } from "./nova/button-classes";
import { withKey } from "../lib/keys";

/* A floating bar over the content, Lumia's editor bar (Nova › Floating bars;
   lumia-app/src/components/AnnotationCanvas/ToolBar.tsx): 10px padding, an
   inset line edge, groups 40px apart. Each slot has a widest form and folded
   forms; the bar measures every form (hidden copies, as Lumia does) and
   shows the first stage that fits. Measured at every width, no breakpoints. */

export const FLOATING_BAR = "flex items-center p-2.5 rounded-lg bg-toolbar ring-1 ring-inset ring-line";

/** Between groups (Lumia's GAP), inside a group (gap-3), and the bar's
 *  padding, both sides. */
const GAP = 40;
const JOIN = 12;
const PAD = 20;

/** One group of the bar. `variants[0]` is its widest form, later entries
 *  folded forms; `null` folds it away. */
export interface BarSlot {
  key: string;
  variants: ReactNode[];
  /** The first right slot and those after it sit at the bar's right end. */
  right?: boolean;
  /** Part of the group before it: 12px after it instead of 40 (a tool's
   *  colours after the tools). */
  join?: boolean;
}

/** Which form each slot takes: slot key → variant index (0 when not named). */
export type Stage = Record<string, number>;

/** The first stage whose slots fit in `avail` (the bar's width with its
 *  padding); the last when none does, the first while nothing is measured. */
export function pickStage(slots: BarSlot[], stages: Stage[], widths: Map<string, number[]>, avail: number): number {
  if (avail <= 0) return 0;
  for (let i = 0; i < stages.length; i++) {
    const shown = slots.filter((s) => s.variants[stages[i][s.key] ?? 0] != null);
    const need = shown.reduce(
      (sum, s, n) => sum + (widths.get(s.key)?.[stages[i][s.key] ?? 0] ?? 0) + (n === 0 ? 0 : s.join ? JOIN : GAP),
      PAD,
    );
    if (need <= avail) return i;
  }
  return stages.length - 1;
}

export function FloatingBar(props: {
  label: string;
  slots: BarSlot[];
  stages: Stage[];
  className?: string;
  /** Told the stage shown, at first and on each change (what is folded away). */
  onStage?: (at: Stage) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const measures = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState(0);
  const latest = useRef(props);
  latest.current = props;

  const measure = useCallback(() => {
    const b = bar.current;
    const m = measures.current;
    if (!b || !m) return;
    const widths = new Map<string, number[]>();
    for (const el of m.querySelectorAll<HTMLElement>("[data-measure]")) {
      const [key, i] = el.dataset.measure!.split(":");
      const list = widths.get(key) ?? [];
      list[Number(i)] = el.offsetWidth;
      widths.set(key, list);
    }
    const next = pickStage(latest.current.slots, latest.current.stages, widths, b.clientWidth);
    setStage((s) => (s === next ? s : next));
  }, []);
  // After every render: a slot may have changed width (the swatches came).
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const b = bar.current;
    if (!b) return;
    const ro = new ResizeObserver(measure);
    ro.observe(b);
    return () => ro.disconnect();
  }, [measure]);

  const at = props.stages[Math.min(stage, props.stages.length - 1)] ?? {};
  useEffect(() => {
    const { stages, onStage } = latest.current;
    onStage?.(stages[Math.min(stage, stages.length - 1)] ?? {});
  }, [stage]);
  // The first slot shown from the first right slot on starts the right end
  // (the right slot itself may be folded away at this stage).
  const rightFrom = props.slots.findIndex((s) => s.right);
  const firstRight = rightFrom < 0 ? -1 : props.slots.findIndex((s, i) => i >= rightFrom && s.variants[at[s.key] ?? 0] != null);
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={props.label}
      // Labels ("150%", "/ 12") are not text to select: the arrow, no selection.
      className={`relative select-none cursor-default ${FLOATING_BAR} ${props.className ?? ""}`}
    >
      {/* Measuring copies of every form: out of the flow, invisible, inert,
          in a 0×0 clipped box so they never widen the bar or its parent. */}
      <div aria-hidden inert className="absolute left-0 top-0 w-0 h-0 overflow-hidden invisible pointer-events-none">
      <div ref={measures} className="w-max flex items-start">
        {props.slots.flatMap((s) =>
          s.variants.map((v, i) =>
            v == null ? null : (
              <div key={`${s.key}:${i}`} data-measure={`${s.key}:${i}`} className="flex-shrink-0 flex items-center gap-3">
                {v}
              </div>
            ),
          ),
        )}
      </div>
      </div>
      {props.slots.map((s, i) => {
        const v = s.variants[at[s.key] ?? 0];
        if (v == null) return null;
        const first = !props.slots.slice(0, i).some((x) => x.variants[at[x.key] ?? 0] != null);
        // ml-auto pushes the right end over; pl-10 keeps at least the group gap.
        const space = first ? "" : i === firstRight ? " ml-auto pl-10" : s.join ? " ml-3" : " ml-10";
        return (
          <div key={s.key} className={`flex-shrink-0 flex items-center gap-3${space}`}>
            {v}
          </div>
        );
      })}
    </div>
  );
}

/** A bar button that opens a callout (Colour, More, Tools): ICON_BUTTON, the
 *  on strip while open and no tooltip then (Lumia's CalloutButton). */
export function CalloutButton(props: {
  icon: IconName;
  /** Drawn instead of `icon` (an icon that shows a value, like Opacity's). */
  iconNode?: ReactNode;
  /** The callout is cut open under its `data-hole` children (see Callout). */
  holes?: boolean;
  /** Open below the button (a callout inside the document, not a bar at the
   *  bottom of the window). */
  below?: boolean;
  label: string;
  /** Extra classes on the callout box. */
  calloutClass?: string;
  /** A menu passes a function: it gets `close`, for a picked row. */
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`${ICON_BUTTON} group/on relative`}
        onClick={() => setOpen((o) => !o)}
        aria-pressed={open}
        aria-label={props.label}
        data-tip={open ? undefined : props.label}
      >
        {props.iconNode ?? <Icon name={props.icon} className="text-[16px]" />}
        {open && <OnStrip />}
      </button>
      {open && (
        <Callout anchor={btn.current} onClose={close} panel above={!props.below} holes={props.holes} className={props.calloutClass}>
          {typeof props.children === "function" ? props.children(close) : props.children}
        </Callout>
      )}
    </>
  );
}

/** Undo and Redo, the last group of both floating bars (Lumia's editor bar
 *  ends with them). */
export interface HistoryProps {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

export function HistoryButtons(p: HistoryProps) {
  return (
    <>
      <button type="button" className={ICON_BUTTON} onClick={p.onUndo} disabled={!p.canUndo} data-tip={withKey("Undo", "Mod+Z")} aria-label="Undo">
        <Icon name="undo" className="text-[16px]" />
      </button>
      <button type="button" className={ICON_BUTTON} onClick={p.onRedo} disabled={!p.canRedo} data-tip={withKey("Redo", "Mod+Y")} aria-label="Redo">
        <Icon name="redo" className="text-[16px]" />
      </button>
    </>
  );
}
