import { useState } from "react";
import type { CompressLevel } from "../lib/types";
import { Dialog } from "./nova/Dialog";
import { ACCENT_BUTTON, BUTTON } from "./nova/button-classes";

/* Compress PDF (design/STYLEGUIDE.md › Dialogs › Compress PDF): v0.5.0's
   dialog in Nova's dialog box. Three levels as a radio list, Balanced first,
   then the Save dialog writes a compressed copy. */

const LEVELS: { key: CompressLevel; title: string; detail: string }[] = [
  {
    key: "balanced",
    title: "Balanced",
    detail: "Pictures over 150 ppi drop to 150 ppi. Good on screen and for home printing.",
  },
  {
    key: "smallest",
    title: "Smallest file",
    detail: "Pictures over 96 ppi drop to 96 ppi, with stronger compression. For email and upload limits.",
  },
  {
    key: "lossless",
    title: "Lossless",
    detail: "Pictures stay as they are. Only the file's structure is compressed, so it shrinks less.",
  },
];

/** Picks how hard to compress, then saves a compressed copy through the Save dialog. */
export function CompressDialog(props: { onCompress: (level: CompressLevel) => void; onClose: () => void }) {
  const [level, setLevel] = useState<CompressLevel>("balanced");
  return (
    <Dialog
      title="Compress PDF"
      body="Saves a smaller copy with your changes. The open document stays as it is."
      onCancel={props.onClose}
      width={440}
      buttons={
        <>
          <button type="button" className={BUTTON} onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" className={ACCENT_BUTTON} onClick={() => props.onCompress(level)} autoFocus>
            Compress and save…
          </button>
        </>
      }
    >
      <div role="radiogroup" aria-label="Compression" className="flex flex-col gap-2">
        {LEVELS.map((l) => {
          const on = level === l.key;
          return (
            <button
              key={l.key}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setLevel(l.key)}
              className={`px-3 py-2 flex items-start gap-2.5 rounded-lg border text-left ${
                on ? "border-accent bg-accent/10" : "border-line hover:bg-elevated-hover"
              }`}
            >
              {/* A radio's dot: a ring, filled with accent when picked. */}
              <span
                aria-hidden
                className={`mt-0.5 w-3.5 h-3.5 flex-shrink-0 rounded-full border ${
                  on ? "border-accent bg-accent ring-2 ring-inset ring-elevated" : "border-line-strong"
                }`}
              />
              <span className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-fg">{l.title}</span>
                <span className="text-[11px] font-medium text-fg-secondary">{l.detail}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
