import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CalloutArrow, CALLOUT_GAP } from './CalloutArrow'
import { MENU_BOX, PANEL_BOX } from './menu-classes'

/** Room kept between a callout and the window's edge (Nova › Callouts and
 *  menus › Placement). */
const EDGE = 8

/** Something that opens from a control and points at it (Nova › Callouts
 *  and menus): below the control, CALLOUT_GAP from its visible edge, centred
 *  on it, kept 8px inside the window, flipped above when there's no room.
 *  The triangle points at the control. Closes on a press outside (the
 *  control itself excepted: its own click toggles), Esc, or a window
 *  resize. While open, the control shows the on-state strip (the caller
 *  draws it) and no tooltip. */
export function Callout({ anchor, onClose, children, panel, width, above, holes, className }: {
  anchor: HTMLElement | null
  onClose: () => void
  children: ReactNode
  /** A panel (10px padding) instead of a menu (4px). */
  panel?: boolean
  width?: number
  /** Open above the control, below only when there's no room (a callout from
   *  a bar at the bottom of the window, as Lumia's open above its toolbar). */
  above?: boolean
  /** Cut the panel open under each child marked `data-hole`, so the content
   *  behind it shows through (Draw's opacity choices). The fill moves to its
   *  own layer behind the children, masked with a clear circle per hole. */
  holes?: boolean
  /** Extra classes on the box (the text callout's colour popover marks itself
   *  so the document's press listener keeps the typing going). */
  className?: string
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; side: 'top' | 'bottom'; tip: number } | null>(null)
  const [cut, setCut] = useState<{ mask: string; count: number } | null>(null)

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || !anchor) return
    const place = () => {
      const a = anchor.getBoundingClientRect()
      const { width: w, height: h } = box.getBoundingClientRect()
      const centre = a.left + a.width / 2
      const left = Math.min(Math.max(EDGE, centre - w / 2), window.innerWidth - w - EDGE)
      const below = a.bottom + CALLOUT_GAP
      const over = a.top - CALLOUT_GAP - h
      const fitsBelow = below + h <= window.innerHeight - EDGE
      const fitsOver = over >= EDGE
      const up = above ? fitsOver || !fitsBelow : !fitsBelow && fitsOver
      const top = up ? over : below
      const side: 'top' | 'bottom' = up ? 'bottom' : 'top'
      // The triangle stays inside the box near its ends (its 16px base plus the 8px corner).
      const tip = Math.min(Math.max(16, centre - left), w - 16)
      setPos({ left, top, side, tip })
      if (holes) {
        const b = box.getBoundingClientRect()
        const circles = [...box.querySelectorAll<HTMLElement>('[data-hole]')].map((el) => {
          const r = el.getBoundingClientRect()
          const cx = r.left - b.left + r.width / 2
          const cy = r.top - b.top + r.height / 2
          // To the inside of its border: the panel's fill stays under the edge,
          // so a line-coloured edge sits on it as on a swatch.
          const rad = (el.clientWidth || r.width) / 2
          // Fully closed by the inner edge of the border, so none of the page
          // shows through the edge (the soft step sits inside it).
          return `radial-gradient(circle at ${cx}px ${cy}px, transparent ${rad - 0.3}px, #000 ${rad}px)`
        })
        setCut({ mask: circles.join(', '), count: circles.length })
      }
    }
    place()
    // Its size can change after it opens (a row that wraps): place it again,
    // so it still grows away from the control.
    const ro = new ResizeObserver(place)
    ro.observe(box)
    return () => ro.disconnect()
  }, [anchor, children, above, holes])

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (boxRef.current?.contains(t) || anchor?.contains(t)) return
      onClose()
    }
    // Esc closes the callout. When focus sits in the anchor (the search
    // field), the field keeps its own Esc too (it clears the search).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (!anchor?.contains(document.activeElement)) e.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onClose)
    }
  }, [anchor, onClose])

  return createPortal(
    <div
      ref={boxRef}
      className={`fixed z-[100] ${holes ? 'rounded-lg p-2.5' : panel ? PANEL_BOX : MENU_BOX} [-webkit-app-region:no-drag] ${className ?? ''}`}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width }}
    >
      {holes && (
        <div
          className="callout-backdrop absolute inset-0 -z-10 rounded-lg bg-elevated ring-1 ring-inset ring-line pointer-events-none"
          data-holes={cut?.count ?? 0}
          style={
            cut?.count
              ? { maskImage: cut.mask, WebkitMaskImage: cut.mask, maskComposite: 'intersect', WebkitMaskComposite: 'source-in' }
              : undefined
          }
        />
      )}
      {pos && <CalloutArrow side={pos.side} centre={pos.tip} />}
      {children}
    </div>,
    document.body,
  )
}
