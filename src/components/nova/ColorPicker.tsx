// Ported from Lumia (lumia-app/src/components/ColorPicker.tsx), 2026-12-05,
// without the image editor's free picker and eyedropper. Change it in both apps.
import { useEffect, useRef, useState } from 'react'
import { fieldToPick, pickToField, toRgb255, type PickerKind } from '../../lib/nova/theme-colors'
import { CalloutArrow, CALLOUT_GAP } from './CalloutArrow'

/* The Custom picker for Settings › Appearance. It holds only colours the
   theme can take: a field of tint strength (left to right) by brightness
   (top = lightest) inside the band, at the hue chosen on the strip below.
   Every point is drawn as the colour it gives, so what you see is what you
   pick. A release saves. */

/** How far a selected swatch's ring reaches past the swatch, in px: the 1px
 *  offset plus the 1.5px ring (ColorSwatches). The picker sits this much
 *  lower. */
const SWATCH_RING_OUT = 2.5

const FIELD_W = 200
const FIELD_H = 120
const STRIP_H = 12
/** Half the knobs' 12px (w-3). */
const KNOB_R = 6
/** The box's inside padding (p-2.5). */
const PAD = 10
/** Field canvas resolution, smoothed up by the browser: each point runs
 *  the clamp, and the accent's (a brightness search per point) costs ~20×
 *  a base's, so it draws coarser to keep hue dragging smooth. */
const RES: Record<PickerKind, number> = { accent: 0.25, light: 0.5, dark: 0.5, content: 0.5 }
/** Where the triangle points: the Custom swatch's centre, from the box's
 *  right edge (the swatch is the row's last, 24px wide). */
const SOURCE_FROM_RIGHT = 12

export function ColorPicker({ kind, initial, onPreview, onPick, onClose, label }: {
  kind: PickerKind
  /** The colour it opens on (the current pick, or the default). */
  initial: string
  /** Every move (the Custom swatch follows it). */
  onPreview: (hex: string) => void
  /** A release: save. */
  onPick: (hex: string) => void
  onClose: () => void
  label: string
}) {
  // Opens on `initial` only; later changes to it come from this picker.
  const [start] = useState(() => pickToField(kind, initial))
  const [hue, setHue] = useState(start.h)
  const [pos, setPos] = useState({ x: start.x, y: start.y })
  const fieldRef = useRef<HTMLCanvasElement>(null)
  const stripRef = useRef<HTMLCanvasElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const current = fieldToPick(kind, pos.x, pos.y, hue)

  // The field for the current hue.
  useEffect(() => {
    const cv = fieldRef.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    const w = cv.width, h = cv.height
    const img = ctx.createImageData(w, h)
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const [r, g, b] = toRgb255(fieldToPick(kind, (i + 0.5) / w, (j + 0.5) / h, hue))
      const k = (j * w + i) * 4
      img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = b; img.data[k + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
  }, [kind, hue])

  // The hue strip at full tint strength and the current brightness, so the
  // hues read even for a pale base.
  useEffect(() => {
    const cv = stripRef.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    const w = cv.width
    const img = ctx.createImageData(w, 1)
    for (let i = 0; i < w; i++) {
      const [r, g, b] = toRgb255(fieldToPick(kind, 1, pos.y, ((i + 0.5) / w) * 360))
      img.data[i * 4] = r; img.data[i * 4 + 1] = g; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
  }, [kind, pos.y])

  // Click outside, Esc or a window resize closes, like every callout. Esc
  // stops here so it doesn't also close Settings.
  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) onClose() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  // Drag on the field or the strip; the release saves. A release can go
  // missing (let go over the top bar's drag region, or outside the window):
  // a move with no button held, a cancel or a lost capture also ends the
  // drag, at the last position.
  const drag = (target: 'field' | 'strip') => (e: React.PointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    let x = pos.x, y = pos.y, h = hue
    let done = false
    const place = (ev: PointerEvent | React.PointerEvent) => {
      const r = el.getBoundingClientRect()
      // The strip's knob stays inside the strip; the field's reaches the edges.
      const fx = target === 'strip'
        ? Math.min(1, Math.max(0, (ev.clientX - r.left - KNOB_R) / (r.width - 2 * KNOB_R)))
        : Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width))
      const fy = Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))
      if (target === 'field') { x = fx; y = fy; setPos({ x, y }) } else { h = fx * 360; setHue(h) }
      onPreview(fieldToPick(kind, x, y, h))
    }
    const end = () => {
      if (done) return
      done = true
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
      el.removeEventListener('lostpointercapture', end)
      window.removeEventListener('pointermove', check)
      onPick(fieldToPick(kind, x, y, h))
    }
    const move = (ev: PointerEvent) => {
      if (ev.buttons === 0) { end(); return }
      place(ev)
    }
    const check = (ev: PointerEvent) => { if (ev.buttons === 0) end() }
    place(e)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
    el.addEventListener('lostpointercapture', end)
    window.addEventListener('pointermove', check)
  }

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label={`Custom ${label}`}
      // A callout under the swatch, right edges flush, the triangle on the
      // swatch, CALLOUT_GAP from the swatch's selection ring.
      className="absolute top-full right-0 z-[100] p-2.5 rounded-lg bg-elevated ring-1 ring-inset ring-line flex flex-col gap-2"
      style={{ marginTop: CALLOUT_GAP + SWATCH_RING_OUT }}
    >
      <CalloutArrow side="top" centre={FIELD_W + 2 * PAD - SOURCE_FROM_RIGHT} />
      <div className="relative" style={{ width: FIELD_W, height: FIELD_H }}>
        <canvas
          ref={fieldRef}
          width={FIELD_W * RES[kind]}
          height={FIELD_H * RES[kind]}
          onPointerDown={drag('field')}
          aria-label="Strength and brightness"
          className="block w-full h-full rounded-md border border-line bg-elevated"
        />
        <span
          className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border-2 border-white ring-1 ring-black/40 pointer-events-none"
          style={{ left: pos.x * FIELD_W, top: pos.y * FIELD_H, background: current }}
        />
      </div>
      <div className="relative" style={{ width: FIELD_W, height: STRIP_H }}>
        <canvas
          ref={stripRef}
          width={Math.round(FIELD_W / 2)}
          height={1}
          onPointerDown={drag('strip')}
          aria-label="Hue"
          className="block w-full h-full rounded-full border border-line bg-elevated"
        />
        <span
          className="absolute top-1/2 w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border-2 border-white ring-1 ring-black/40 pointer-events-none"
          style={{ left: KNOB_R + (hue / 360) * (FIELD_W - 2 * KNOB_R) }}
        />
      </div>
    </div>
  )
}
