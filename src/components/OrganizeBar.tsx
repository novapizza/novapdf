import { CalloutButton, FloatingBar, HistoryButtons, type BarSlot, type HistoryProps, type Stage } from "./FloatingBar";
import { Icon, type IconName } from "./nova/Icon";
import { DANGER_ICON_BUTTON, ICON_BUTTON } from "./nova/button-classes";
import { withKey } from "../lib/keys";

/* Organize's floating bar (design/STYLEGUIDE.md › Organize; Lumia's bar):
   rotate and delete for the selected pages and how many there are, the
   thumbnail size at the right end. Esc or a click on empty space deselects, Enter or a double-click
   opens a page, so neither has a button. */

export const THUMB_MIN = 110;
export const THUMB_MAX = 320;

const STAGES: Stage[] = [{}, { size: 1 }];

/** The thumbnail size (Nova › Sliders, no label): a 4px line-strong track, the
 *  accent up to a 14px white knob with a line-strong edge, a grid icon at each end. */
function ThumbSlider(props: { value: number; onChange: (v: number) => void }) {
  const pct = ((props.value - THUMB_MIN) / (THUMB_MAX - THUMB_MIN)) * 100;
  return (
    <span className="h-8 flex items-center gap-2 text-fg-secondary">
      <Icon name="grid" className="text-[14px]" />
      <input
        type="range"
        aria-label="Thumbnail size"
        min={THUMB_MIN}
        max={THUMB_MAX}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="w-24 h-1 rounded-full appearance-none bg-line-strong outline-offset-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-line-strong [&::-webkit-slider-thumb]:box-border"
        style={{ background: `linear-gradient(to right, var(--color-accent) ${pct}%, var(--color-line-strong) ${pct}%)` }}
      />
      <Icon name="grid" className="text-[16px]" />
    </span>
  );
}

function Button(p: { icon: IconName; label: string; tip: string; disabled: boolean; danger?: boolean; onClick: () => void; children?: React.ReactNode }) {
  return (
    <button
      type="button"
      className={`${p.danger ? DANGER_ICON_BUTTON : ICON_BUTTON} relative group`}
      onClick={p.onClick}
      disabled={p.disabled}
      data-tip={p.tip}
      aria-label={p.label}
    >
      <Icon name={p.icon} className="text-[16px]" />
      {p.children}
    </button>
  );
}

export function OrganizeBar(props: HistoryProps & {
  selected: number;
  onRotate: (delta: 90 | -90) => void;
  onDelete: () => void;
  thumbWidth: number;
  onThumbWidth: (w: number) => void;
}) {
  const none = props.selected === 0;
  const del = none ? "Delete pages" : `Delete ${props.selected} page${props.selected === 1 ? "" : "s"}`;
  const slider = <ThumbSlider value={props.thumbWidth} onChange={props.onThumbWidth} />;
  const slots: BarSlot[] = [
    // Undo and Redo first, as in the document bar.
    { key: "history", variants: [<HistoryButtons key="h" {...props} />] },
    {
      key: "pages",
      variants: [
        <>
          <Button icon="rotate_left" label="Rotate left" tip={withKey("Rotate left", "Shift+R")} disabled={none} onClick={() => props.onRotate(-90)} />
          <Button icon="rotate_right" label="Rotate right" tip={withKey("Rotate right", "R")} disabled={none} onClick={() => props.onRotate(90)} />
          <Button icon="trash" label={del} tip={withKey("Delete", "Delete")} disabled={none} danger onClick={props.onDelete}>
            {!none && (
              <span className="absolute -top-1 -right-1.5 min-w-3.5 h-3.5 px-0.75 pt-px rounded-full ring-2 ring-toolbar bg-fg-secondary text-toolbar group-hover:bg-danger-text font-mono text-[8px] font-semibold leading-none flex items-center justify-center">
                {props.selected}
              </span>
            )}
          </Button>
        </>,
      ],
    },
    {
      key: "size",
      right: true,
      variants: [
        slider,
        <CalloutButton key="s" icon="grid" label="Thumbnail size">
          {slider}
        </CalloutButton>,
      ],
    },
  ];
  return <FloatingBar label="Page tools" slots={slots} stages={STAGES} />;
}
