import { useEffect, useRef, useState } from "react";
import type { RGB } from "../lib/types";
import { type Typeset, partPaths, typeset } from "../lib/equation";
import { composing, withKey } from "../lib/keys";
import { ACCENT_BUTTON, BUTTON, DANGER_ICON_BUTTON, TEXT_AREA } from "./nova/button-classes";
import { Icon } from "./nova/Icon";
import { ContentSwatches } from "./WatermarkDialog";
import { TEXT_COLORS } from "./Inspector";

/** How long typing pauses before the preview typesets again. */
export const PREVIEW_DELAY_MS = 200;
/** The preview's height for one em, in px. */
const PREVIEW_EM = 24;

export interface EquationDraft {
  latex: string;
  size: number;
  color: RGB;
}

/** The equation editor, in a callout at the equation: LaTeX, a live preview drawn
 *  from the same outlines the page gets, size and colour. Ctrl+Enter inserts or
 *  updates, Esc cancels. */
export function EquationEditor(props: {
  initial: EquationDraft;
  isNew: boolean;
  onCommit: (draft: EquationDraft, t: Typeset) => void;
  onCancel: () => void;
  /** An equation already on the page can be deleted from here. */
  onDelete?: () => void;
  /** The LaTeX was rebuilt from the page, for the user to check. */
  rebuilt?: boolean;
}) {
  // A size read from the page (10.02) shows to one decimal.
  const [draft, setDraft] = useState(() => ({ ...props.initial, size: Math.round(props.initial.size * 10) / 10 }));
  const [result, setResult] = useState<{ latex: string; t: Typeset } | { latex: string; error: string } | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const latex = draft.latex;
    let alive = true;
    const t = setTimeout(() => {
      typeset(latex).then(
        (t) => alive && setResult({ latex, t }),
        (e) => alive && setResult({ latex, error: e instanceof Error ? e.message : String(e) }),
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [draft.latex]);

  const current = result && result.latex === draft.latex ? result : null;
  const ready = current && "t" in current ? current.t : null;
  const error = current && "error" in current ? current.error : null;
  const commit = () => {
    if (ready) props.onCommit(draft, ready);
  };

  return (
    <div className="equation-editor w-[340px] space-y-2">
      <h3 className="sr-only">Equation</h3>
      <textarea
        ref={ref}
        className={`${TEXT_AREA} w-full min-h-[64px] font-mono text-xs`}
        aria-label="LaTeX"
        placeholder="\frac{a}{b}"
        spellCheck={false}
        value={draft.latex}
        onChange={(e) => setDraft({ ...draft, latex: e.target.value })}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (composing(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            props.onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            commit();
          }
        }}
      />
      <div className="equation-preview min-h-10 max-h-40 overflow-auto rounded-lg border border-line bg-white p-2 flex items-center justify-center">
        {ready ? (
          <svg
            role="img"
            aria-label="Preview"
            width={ready.width * PREVIEW_EM}
            height={ready.height * PREVIEW_EM}
            viewBox={`0 0 ${ready.width * PREVIEW_EM} ${ready.height * PREVIEW_EM}`}
            fill={`rgb(${draft.color.join(",")})`}
          >
            {partPaths(ready.cmds, PREVIEW_EM).map((d, k) => (
              <path key={k} d={d} />
            ))}
          </svg>
        ) : (
          <span className="text-xs text-fg-tertiary">{error ? "" : "Typesetting…"}</span>
        )}
      </div>
      {error && (
        <p role="alert" className="equation-error text-xs text-danger">
          {error}
        </p>
      )}
      {props.rebuilt && (
        <p className="equation-rebuilt text-xs text-fg-secondary">
          Read from the page. Check it against the equation before you update.
        </p>
      )}
      <div className="flex items-center gap-1.5">
        <label className="h-8 px-1.5 flex items-center gap-1 rounded-lg bg-elevated border border-line text-xs">
          <span className="sr-only">Size</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label="Size"
            className="w-8 bg-transparent outline-none text-right"
            value={draft.size}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n >= 1 && n <= 400) setDraft({ ...draft, size: n });
            }}
          />
          pt
        </label>
        <ContentSwatches colors={TEXT_COLORS.slice(0, 4)} value={draft.color} onChange={(color) => setDraft({ ...draft, color })} />
        <span className="flex-1" />
        {props.onDelete && (
          <button type="button" className={DANGER_ICON_BUTTON} onClick={props.onDelete} aria-label="Delete" data-tip="Delete">
            <Icon name="trash" className="text-[16px]" />
          </button>
        )}
      </div>
      {/* The actions get a row of their own: beside the size, colours and Delete
          they are wider than the editor. */}
      <div className="flex items-center justify-end gap-1.5">
        <button type="button" className={BUTTON} onClick={props.onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className={ACCENT_BUTTON}
          disabled={!ready}
          onClick={commit}
          data-tip={withKey(props.isNew ? "Insert" : "Update", "Mod+Enter")}
        >
          {props.isNew ? "Insert" : "Update"}
        </button>
      </div>
    </div>
  );
}
