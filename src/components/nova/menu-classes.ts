/* Callouts and menus (Nova › Callouts and menus). The box: elevated, an
   inset line edge, rounded-lg, no shadow; a menu has 4px inside padding and
   28px rows, a panel 10px. Callouts and menus sit at z-[100]. A context
   menu opens at the pointer, not from a control, so it has no triangle. */

export const MENU_BOX = 'bg-elevated ring-1 ring-inset ring-line rounded-lg p-1'
export const PANEL_BOX = 'bg-elevated ring-1 ring-inset ring-line rounded-lg p-2.5'

/** A menu row: 28px, 12px medium, a 16px icon, fg-secondary → fg with the
 *  elevated-hover fill under the pointer (or while the keyboard is on it:
 *  add MENU_ROW_ACTIVE). */
export const MENU_ROW =
  'w-full h-7 px-2.5 rounded-md flex items-center gap-2 text-xs font-medium text-left text-fg-secondary enabled:hover:bg-elevated-hover enabled:hover:text-fg disabled:text-fg-disabled'
export const MENU_ROW_ACTIVE = 'bg-elevated-hover text-fg'
/** A delete in a menu: grey at rest, danger-text under the pointer. */
export const MENU_ROW_DANGER =
  'w-full h-7 px-2.5 rounded-md flex items-center gap-2 text-xs font-medium text-left text-fg-secondary enabled:hover:bg-elevated-hover enabled:hover:text-danger-text disabled:text-fg-disabled'
/** A caption inside a menu ("Sort by"): the Meta rank. */
export const MENU_CAPTION = 'h-6 px-2.5 flex items-center text-[10px] font-medium text-fg-secondary'
/** A divider between menu groups. */
export const MENU_DIVIDER = 'my-1 mx-2.5 h-px bg-line-subtle'
