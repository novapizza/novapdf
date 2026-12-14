// Copied from Lumia (lumia-app/src/components/OnStrip.tsx), 2026-12-02;
// the `rounded` option from NovaPad's copy, 2026-12-11.
/** The on state of a framed button (STYLEGUIDE › Buttons and controls): a
 *  straight 3px accent strip along its bottom edge, inside the frame and
 *  masked to its inner shape (8px corners minus the 1px border), so it never
 *  covers the border at the corners. The icon keeps its colour; no fill.
 *
 *  The button needs `relative`, and `group/on` so the strip steps to
 *  accent-text-hover with it under the pointer. */
export function OnStrip({ rounded = "rounded-[7px]" }: {
  /** The mask's corner: 7px inside a framed button; TOOL_BUTTON (no border,
   *  rounded-md) passes "rounded-md", a TAB "rounded-[5px]". */
  rounded?: string;
} = {}) {
  return (
    <span className={`absolute inset-0 overflow-hidden ${rounded} pointer-events-none`}>
      <span className="absolute inset-x-0 bottom-0 h-[3px] bg-accent group-hover/on:bg-accent-text-hover" />
    </span>
  );
}
