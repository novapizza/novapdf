// Ported from Lumia (lumia-app/src/components/ColorSwatches.tsx, swatch.ts,
// CustomSwatchIcon.tsx), 2026-12-05. Change it in both apps.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icon'
import { ColorPicker } from './ColorPicker'
import { isLight, type PickerKind } from '../../lib/nova/theme-colors'

/** Nova's colour swatch: a 24px circle, a see-through `line` edge on the
 *  `elevated` fill, the colour inside the border only, the pick a 1.5px
 *  accent ring 1px out. */
function swatchClass(selected: boolean): string {
  return `relative w-6 h-6 rounded-full border border-line flex-shrink-0 flex items-center justify-center overflow-hidden ${
    selected ? 'outline-[1.5px] outline-solid outline-accent outline-offset-1' : ''
  }`
}

/** The swatch's `background`: the colour inside the border, `elevated`
 *  under it, so the edge reads as it does on a button. */
function swatchFill(fill: string): string {
  return `linear-gradient(${fill}, ${fill}) padding-box, linear-gradient(var(--color-elevated), var(--color-elevated)) border-box`
}

/** The icon on the Custom swatch: a grey + until a custom colour is in
 *  use, then an × in black or white, whichever reads on it. 12px: the 24px
 *  swatch's exception to the four icon sizes. */
function CustomSwatchIcon({ on }: { on?: string }) {
  if (!on) return <Icon name="plus" className="text-[14px] text-fg-secondary" />
  return (
    <Icon
      name="close"
      className={`text-[12px] ${isLight(on)
        ? 'text-black [--icon-line:var(--icon-stroke-sm-dark-ink)]'
        : 'text-white [--icon-line:var(--icon-stroke-sm)]'}`}
    />
  )
}

/** A row of colour swatches for Settings › Appearance: the default
 *  (`null`) first, then the presets, then Custom (ColorPicker: only colours
 *  the theme can take). `value` is the raw pick as saved; every swatch
 *  shows its colour through `clamp`, so a pick outside its band shows what
 *  the theme really uses. */
export function ColorSwatches({ kind, value, defaultColor, presets, onChange, onPreview, clamp, label }: {
  /** Which band the Custom picker shows. */
  kind: PickerKind
  value: string | null
  /** The colour the default swatch is drawn in. */
  defaultColor: string
  presets: { value: string; name: string }[]
  onChange: (next: string | null) => void
  /** The Custom picker being dragged: restyle live, don't save. */
  onPreview: (hex: string) => void
  clamp: (hex: string) => string
  /** What the row picks, for the aria labels ("accent"). */
  label: string
}) {
  // While the picker is open, Custom is the selected swatch and shows the
  // picker's colour live. A click on + takes the row to Custom at once, on
  // the colour the picker opens on, and saves it.
  const [draft, setDraft] = useState<string | null>(null)
  const closePicker = useCallback(() => setDraft(null), [])
  const current = value?.toLowerCase() ?? null
  const pickerOpen = draft !== null
  const isCustom = pickerOpen || (current !== null && !presets.some(p => p.value === current))
  // The last Default / preset value in use, for the Custom swatch's clear.
  const lastPresetRef = useRef<string | null>(isCustom ? null : current)
  useEffect(() => { if (!isCustom) lastPresetRef.current = current }, [isCustom, current])
  const openPicker = () => {
    if (pickerOpen) return
    const start = current !== null ? clamp(current) : clamp(defaultColor)
    setDraft(start)
    if (start !== current) onChange(start)
  }

  const swatch = (key: string, color: string, selected: boolean, name: string, onClick: () => void, children?: ReactNode) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      data-tip={name}
      aria-label={`${name} ${label}`}
      aria-pressed={selected}
      className={swatchClass(selected)}
      style={{ background: swatchFill(color) }}
    >
      {children}
    </button>
  )

  const customColor = isCustom ? draft ?? clamp(current!) : undefined
  return (
    <div className="relative flex items-center gap-1.5 flex-shrink-0">
      {swatch('default', defaultColor, !pickerOpen && current === null, 'Default', () => onChange(null))}
      {presets.map(p => swatch(p.value, clamp(p.value), !pickerOpen && current === p.value, p.name, () => onChange(p.value)))}
      {swatch(
        'custom',
        customColor ?? 'var(--color-elevated)',
        isCustom,
        isCustom ? 'Clear' : 'Custom',
        // × clears back to the swatch in use before it (Default when none).
        isCustom ? () => { closePicker(); onChange(lastPresetRef.current) } : openPicker,
        <CustomSwatchIcon on={customColor} />,
      )}
      {pickerOpen && (
        <ColorPicker
          kind={kind}
          initial={draft}
          onPreview={hex => { setDraft(hex); onPreview(hex) }}
          onPick={onChange}
          onClose={closePicker}
          label={label}
        />
      )}
    </div>
  )
}
