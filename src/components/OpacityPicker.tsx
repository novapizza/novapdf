import type { RGB } from "../lib/types";

/* Draw's opacity (Jasper, 2026-12-11): three states in a callout from an
   Opacity button. The button's icon is a droplet filled with white from the
   bottom (20%, 50% or all of it for 30%, 60%, 100%); in the callout each choice is a circle
   cut through the callout: the ink colour at that opacity over whatever is
   behind, the edge the line colour on the callout's fill (Lumia's swatches). */

export const OPACITIES = [0.3, 0.6, 1] as const;

/** The nearest of the three, so an opacity from before always shows a pick. */
function nearest(value: number): (typeof OPACITIES)[number] {
  return OPACITIES.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a));
}

const pct = (o: number) => `${Math.round(o * 100)}%`;

export function OpacityChoices(props: { value: number; color: RGB; onChange: (opacity: number) => void }) {
  const current = nearest(props.value);
  return (
    <span className="flex items-center gap-1.5" role="radiogroup" aria-label="Opacity">
      {OPACITIES.map((o) => {
        const ink = `rgba(${props.color.join(", ")}, ${o})`;
        const on = o === current;
        return (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={pct(o)}
            data-tip={pct(o)}
            // A hole through the callout (Callout holes): the ink at that opacity over
            // whatever is behind; its edge the line colour stacked on the callout's
            // fill (Lumia's swatches, Nova › Colour swatches).
            data-hole=""
            className={`w-5 h-5 rounded-full flex-shrink-0 border border-line ${
              on ? "outline-[1.5px] outline-solid outline-accent outline-offset-1" : ""
            }`}
            style={{
              background: `linear-gradient(${ink}, ${ink}) padding-box`,
            }}
            onClick={() => props.onChange(o)}
          />
        );
      })}
    </span>
  );
}

/** The Lucide droplet (24 grid), from y 2.5 to 22. */
const DROPLET = "M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z";
/** Where the white fill starts for 30%, 60% and 100%: tops that cover 20%, 50%
 *  and all of the droplet's area (the icon sits 10 points under the opacity,
 *  Jasper, 2026-12-11; the droplet is wider at the bottom). */
const FILL_TOP = { 0.3: 18.09, 0.6: 14.21, 1: 0 } as const;

/** The Opacity button's icon: the droplet, outlined in the button's colour and
 *  filled with white from the bottom (see FILL_TOP). */
export function OpacityIcon(props: { value: number }) {
  const top = FILL_TOP[nearest(props.value)];
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden className="block">
      <defs>
        <clipPath id="opacity-icon-drop">
          <path d={DROPLET} />
        </clipPath>
      </defs>
      {/* White in dark mode, dark in light mode: it shows on either button. */}
      <rect x="0" y={top} width="24" height={24 - top} className="fill-white [html.light_&]:fill-fg" clipPath="url(#opacity-icon-drop)" />
      <path d={DROPLET} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}
