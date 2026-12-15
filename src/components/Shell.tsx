import type { ReactNode } from "react";
import { Icon, type IconName } from "./nova/Icon";
import { ACCENT_BUTTON } from "./nova/button-classes";

/** Which view of the document in front shows: the document, or Organize (the page grid). */
export type Section = "doc" | "grid";
/** The top bar's switch: the document in Read or Edit, or Organize. */
export type View = "read" | "edit" | "grid";

/** Nova's empty state (Nova › Cards, lists and empty states): a bare 24px icon in
 *  fg-tertiary, 8px above the message at the Caption rank, an optional line under it. */
export function EmptyNote(props: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="py-6 flex flex-col items-center gap-2 text-center">
      <Icon name={props.icon} className="text-[24px] text-fg-tertiary" />
      <p className="text-xs font-medium text-fg-secondary">{props.title}</p>
      {props.children && <p className="text-[10px] font-medium text-fg-secondary">{props.children}</p>}
    </div>
  );
}

/** A view with no document behind it (every page deleted): Nova's empty state. */
export function Placeholder(props: { onOpen: () => void }) {
  return (
    <div className="placeholder h-full flex flex-col items-center justify-center gap-2 bg-content">
      <Icon name="file_text" className="text-[24px] text-fg-tertiary" />
      <h1 className="text-xs font-medium text-fg-secondary">No pages to show</h1>
      <button type="button" className={`${ACCENT_BUTTON} mt-2`} onClick={props.onOpen}>
        Open PDF
      </button>
    </div>
  );
}

/** Shown while files are dragged over the window: the scrim, and Nova's empty state
 *  in an elevated box. */
export function DropOverlay({ word = false }: { word?: boolean }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim pointer-events-none" role="status" aria-live="polite">
      <div className="px-10 py-8 rounded-lg bg-elevated border border-line flex flex-col items-center gap-2 text-center">
        <Icon name="upload" className="text-[24px] text-fg-tertiary" />
        <p className="text-xs font-semibold text-fg">Drop to open</p>
        <p className="text-xs font-medium text-fg-secondary">
          {word ? "Each file opens in its own tab. Word files are converted to PDF first." : "Each file opens in its own tab."}
        </p>
      </div>
    </div>
  );
}

/** "A4 Portrait", "Letter Landscape", or the size in points. */
export function paperName(w: number, h: number): string {
  const [a, b] = w < h ? [w, h] : [h, w];
  const near = (x: number, y: number) => Math.abs(x - y) < 4;
  const name =
    near(a, 595) && near(b, 842)
      ? "A4"
      : near(a, 612) && near(b, 792)
        ? "Letter"
        : near(a, 612) && near(b, 1008)
          ? "Legal"
          : near(a, 420) && near(b, 595)
            ? "A5"
            : near(a, 842) && near(b, 1191)
              ? "A3"
              : `${Math.round(w)}×${Math.round(h)} pt`;
  return `${name} ${w > h ? "Landscape" : "Portrait"}`;
}
