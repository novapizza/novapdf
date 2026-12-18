import { useEffect, useRef } from "react";
import { Icon } from "./nova/Icon";
import { TEXT_FIELD, TOOL_BUTTON } from "./nova/button-classes";
import { withKey, composing } from "../lib/keys";
import { FLOATING_BAR } from "./FloatingBar";

/** Nova's search field: the 16px icon 7px in, a bare 20px × that clears it. */
export function SearchField(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
  className?: string;
  /** "searchbox" for a filter; the Find field stays a plain text box. */
  role?: "searchbox";
  inputRef?: React.Ref<HTMLInputElement>;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className={`relative ${props.className ?? ""}`}>
      <Icon
        name="search"
        className="absolute left-[7px] top-1/2 -translate-y-1/2 text-[16px] text-fg-tertiary pointer-events-none"
      />
      <input
        ref={props.inputRef}
        role={props.role}
        className={`${TEXT_FIELD} w-full pl-[30px] pr-7`}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={props.onKeyDown}
        placeholder={props.placeholder}
        aria-label={props.label}
        spellCheck={false}
      />
      {props.value && (
        <button
          type="button"
          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 inline-flex items-center justify-center rounded-md text-fg-secondary hover:text-fg"
          onClick={() => props.onChange("")}
          data-tip="Clear"
          aria-label="Clear"
        >
          <Icon name="close" className="text-[14px]" />
        </button>
      )}
    </div>
  );
}

/** Ctrl+F: the find bar at the page area's top right in read view. */
export function FindBar(props: {
  query: string;
  onQuery: (q: string) => void;
  /** Matches found so far, and which one is shown (0-based). */
  count: number;
  index: number;
  searching: boolean;
  /** The search stopped at its limit; there may be more matches. */
  capped: boolean;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  /** Changes each time find is asked for, so the box takes the focus again. */
  request: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [props.request]);

  const status = !props.query.trim()
    ? ""
    : props.count > 0
      ? `${props.index + 1} of ${props.count}${props.capped ? "+" : ""}`
      : props.searching
        ? "Searching…"
        : "No results";

  return (
    <div
      className={`absolute top-2.5 right-2.5 z-10 flex items-center gap-3 ${FLOATING_BAR}`}
      role="search"
      aria-label="Find in document"
    >
      <SearchField
        className="w-[200px]"
        inputRef={input}
        value={props.query}
        onChange={props.onQuery}
        placeholder="Find"
        label="Find in document"
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) props.onPrev();
            else props.onNext();
          } else if (e.key === "Escape") {
            e.preventDefault();
            props.onClose();
          }
        }}
      />
      <span
        className="find-status min-w-14 text-[10px] font-medium text-fg-secondary tabular-nums whitespace-nowrap"
        aria-live="polite"
      >
        {status}
      </span>
      <div className="flex items-center gap-3">
        <button
          className={TOOL_BUTTON}
          onClick={props.onPrev}
          disabled={props.count === 0}
          data-tip={withKey("Previous", "Shift+Enter")}
          aria-label="Previous match"
        >
          <Icon name="chevron_left" className="text-[14px]" />
        </button>
        <button
          className={TOOL_BUTTON}
          onClick={props.onNext}
          disabled={props.count === 0}
          data-tip={withKey("Next", "Enter")}
          aria-label="Next match"
        >
          <Icon name="chevron_right" className="text-[14px]" />
        </button>
        <button className={TOOL_BUTTON} onClick={props.onClose} data-tip={withKey("Close", "Esc")} aria-label="Close find">
          <Icon name="close" className="text-[14px]" />
        </button>
      </div>
    </div>
  );
}
