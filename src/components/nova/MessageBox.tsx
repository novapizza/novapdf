// Copied from Lumia (lumia-app/src/components/MessageBox.tsx), 2026-12-02, for the Nova restyle.
// Comments name Lumia's screens. Change it in both apps. NovaQuire added the
// `progress` and `plain` kinds, `icon`, `actions` and `className` on
// 2026-12-14 (the Watermark dialog's status row); Lumia's copy has none yet.
import type { ReactNode } from 'react'
import { Icon } from './Icon'

/** A message inside a dialog or a panel (STYLEGUIDE › Dialogs), drawn like a
 *  toast of its kind: rounded-lg, a line edge, px-3 py-2, the kind's pale
 *  fill, its 14px icon vertically centred however many lines, the message in
 *  12px medium fg, the reason (a raw error) on a second line in 11px medium
 *  fg-secondary. One definition since 2026-11-27 (the dialogs, the sticker
 *  sidebar and Settings › Wallpapers each drew their own).
 *
 *  `actions` (NovaQuire, 2026-12-14): framed 32px buttons at the right end,
 *  inside the box, which then keeps 8px at its right like its top and
 *  bottom (Nova › Dialogs › Messages inside). */
export function MessageBox({ kind, message, detail, icon, actions, className = '' }: {
  /** `info` and `success`: NovaCirrus additions (the connection dialog's
   *  host key note and test result), drawn like the toasts of those kinds.
   *  `progress` (a wait: the grey spinner, turning) and `plain` (a quiet
   *  note: no icon): NovaQuire additions. Both are `elevated` with the
   *  message in fg-secondary, as Nova › Dialogs › Waits writes a wait's
   *  label. */
  kind: 'error' | 'warning' | 'info' | 'success' | 'progress' | 'plain'
  message: string
  detail?: string
  /** Drawn in place of the kind's icon (the Watermark dialog's new-things
   *  dot). */
  icon?: ReactNode
  /** Buttons at the right end, inside the box. */
  actions?: ReactNode
  /** Layout extras from the caller (a fixed min height). */
  className?: string
}) {
  const look = LOOKS[kind]
  return (
    <div
      className={`flex items-center gap-2 rounded-lg border border-line py-2 ${actions ? 'pl-3 pr-2' : 'px-3'} ${look.fill} ${className}`}
    >
      {icon ?? (look.icon && <Icon name={look.icon} className={`text-[14px] ${look.iconColor} ${kind === 'progress' ? 'animate-spin' : ''}`} />)}
      <div className="flex-1 min-w-0">
        <p className={`text-xs font-medium leading-4 ${look.text}`}>{message}</p>
        {detail && <p className="mt-0.5 text-[11px] font-medium text-fg-secondary leading-4 break-words">{detail}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 flex-shrink-0">{actions}</div>}
    </div>
  )
}

/** Fill, icon and message colour per kind (Nova › Toasts › Fill by kind). */
const LOOKS = {
  error: { fill: 'bg-danger-subtle', icon: 'error', iconColor: 'text-danger-text', text: 'text-fg' },
  warning: { fill: 'bg-warning-subtle', icon: 'warning', iconColor: 'text-warning-text', text: 'text-fg' },
  info: { fill: 'bg-elevated', icon: 'info', iconColor: 'text-accent-text', text: 'text-fg' },
  success: { fill: 'bg-success-subtle', icon: 'success', iconColor: 'text-success-text', text: 'text-fg' },
  progress: { fill: 'bg-elevated', icon: 'spinner', iconColor: 'text-fg-secondary', text: 'text-fg-secondary' },
  plain: { fill: 'bg-elevated', icon: null, iconColor: '', text: 'text-fg-secondary' },
} as const
