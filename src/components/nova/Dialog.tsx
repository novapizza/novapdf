import { useEffect, useId, type ReactNode } from 'react'

/** A dialog (Nova › Dialogs): the scrim, then an elevated box with a line
 *  edge, rounded-lg, no shadow, p-3 and gap-3 between the title block, the
 *  content and the buttons. The title at the Section rank, the body at the
 *  Body rank, gap-2 between them. Buttons bottom right, gap-3, the main
 *  action an accent button. Esc does what Cancel does (`onCancel`); a click
 *  on the scrim does too, as NovaFinder's dialogs did before.
 *  `nested`: a dialog opened from a dialog (z-[70]). */
export function Dialog({ title, body, children, buttons, onCancel, width = 400, nested, scrimCancels = true }: {
  title: ReactNode
  body?: ReactNode
  children?: ReactNode
  buttons?: ReactNode
  onCancel: () => void
  width?: number
  nested?: boolean
  /** false: a click on the scrim does nothing (the conflict dialog never
   *  took one, so a stray click can't cancel a paste). */
  scrimCancels?: boolean
}) {
  const titleId = useId()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  return (
    <div
      className={`fixed inset-0 ${nested ? 'z-[70]' : 'z-[60]'} flex items-center justify-center bg-scrim`}
      onMouseDown={(e) => { if (scrimCancels && e.target === e.currentTarget) onCancel() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-w-[calc(100vw-32px)] max-h-[calc(100vh-32px)] rounded-lg bg-elevated border border-line p-3 flex flex-col gap-3"
        style={{ width }}
      >
        <div className="flex flex-col gap-2">
          <h2 id={titleId} className="text-sm font-semibold text-fg">{title}</h2>
          {body && <div className="text-xs text-fg-secondary">{body}</div>}
        </div>
        {children}
        {buttons && <div className="flex justify-end gap-3">{buttons}</div>}
      </div>
    </div>
  )
}

/** A name inside a dialog's body (a folder, a path): medium fg. */
export function Name({ children }: { children: ReactNode }) {
  return <strong className="font-medium text-fg break-all">{children}</strong>
}
