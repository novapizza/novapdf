import { keyParts } from "../../lib/keys";

/** Key caps (Nova › Keyboard and focus): min-w-8 h-8 px-2 rounded-lg,
 *  elevated with a line edge, 12px medium fg-secondary, tabular-nums, 4px
 *  apart. `small`: the 20px caps inside a search field (Nova › Window chrome
 *  › Middle). `shortcut` as in lib/keys.ts ("Mod+K"). */
export function Kbd({ shortcut, small }: { shortcut: string; small?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1" aria-hidden>
      {keyParts(shortcut).map((k, i) => (
        <kbd
          key={i}
          className={`${
            small ? "min-w-5 h-5 px-1 rounded-md text-[11px]" : "min-w-8 h-8 px-2 rounded-lg text-xs"
          } inline-flex items-center justify-center bg-elevated border border-line font-body font-medium text-fg-secondary tabular-nums`}
        >
          {k}
        </kbd>
      ))}
    </span>
  );
}
