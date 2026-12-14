import { Segmented } from "./nova/Segmented";

/* Draw's pen size (Jasper, 2026-12-11): three widths, inline in the document
   bar as Lumia's line-width control, a segmented control of dots in the text
   colour that grow with the width. */

export const PEN_SIZES = [1, 2, 4] as const;

/** The nearest of the three, so a width from before always shows a pick. */
function nearest(value: number): (typeof PEN_SIZES)[number] {
  return PEN_SIZES.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a));
}

/** Lumia's line-width dots (StrokeControl): 4, 6 and 10px across. */
const DOT = { 1: 4, 2: 6, 4: 10 } as const;

/** Lumia's line-width control: a segmented control, each segment a dot in the
 *  text colour that grows with the width. */
export function SizeChoices(props: { value: number; onChange: (width: number) => void }) {
  return (
    <div role="group" aria-label="Pen size">
      <Segmented<string>
        value={String(nearest(props.value))}
        onChange={(k) => props.onChange(Number(k))}
        options={PEN_SIZES.map((w) => ({
          key: String(w),
          title: `${w} pt`,
          content: <span className="size-dot rounded-full bg-current" style={{ width: DOT[w], height: DOT[w] }} />,
        }))}
      />
    </div>
  );
}
