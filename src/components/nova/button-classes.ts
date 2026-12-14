/* Copied from Lumia (lumia-app/src/components/button-classes.ts) on
   2026-12-02 for the Nova restyle; Nova › Buttons and controls. The examples
   in the comments below are Lumia's screens. Change a look in both apps. */

/* Shared button looks (2026-11-22; from Settings' BUTTON). Framed controls
   sit on elevated with a line edge; grey label or icon that turns fg under
   the pointer; disabled: fg-disabled, no hover, never faded. */

/** A framed text button, 32px tall (Settings' Browse / Disconnect, the
 *  editor's Copy / Save / Upload). */
export const BUTTON =
  'h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg bg-elevated border border-line text-xs font-medium text-fg-secondary flex-shrink-0 whitespace-nowrap enabled:hover:bg-elevated-hover enabled:hover:text-fg disabled:text-fg-disabled'

/** BUTTON for an action that deletes or disconnects (2026-11-27, Jasper,
 *  final: every delete rests in the grey of the buttons around it and turns
 *  red only under the pointer, in plain danger-text; red at rest was tried
 *  the same day). Settings' Disconnect, the Workflow page's Delete. */
export const DANGER_BUTTON =
  'h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg bg-elevated border border-line text-xs font-medium text-fg-secondary flex-shrink-0 whitespace-nowrap enabled:hover:bg-elevated-hover enabled:hover:text-danger-text disabled:text-fg-disabled'

/** The framed 32px box alone, without an icon colour or hover: for a button
 *  whose icon has colours of its own (the Dashboard's Select and missing
 *  files). Every framed icon button below starts from it. */
export const ICON_BUTTON_FRAME =
  'w-8 h-8 inline-flex items-center justify-center rounded-lg bg-elevated border border-line flex-shrink-0'

/** A framed 32px icon button with a 16px icon (the AppBar's buttons). */
export const ICON_BUTTON =
  `${ICON_BUTTON_FRAME} text-fg-secondary enabled:hover:bg-elevated-hover enabled:hover:text-fg disabled:text-fg-disabled`

/** ICON_BUTTON on a link (the AppBar's Back and Settings): `:enabled` never
 *  matches an `<a>`, so its hover is plain `hover:`. */
export const ICON_LINK =
  `${ICON_BUTTON_FRAME} text-fg-secondary hover:bg-elevated-hover hover:text-fg`

/** ICON_BUTTON for an action that deletes or discards (2026-11-27, Jasper,
 *  final): grey at rest like its neighbours, the icon in plain danger-text
 *  under the pointer. Clear edits, the recording's Clear and Discard, a
 *  workflow step's Remove. */
export const DANGER_ICON_BUTTON =
  `${ICON_BUTTON_FRAME} text-fg-secondary enabled:hover:bg-elevated-hover enabled:hover:text-danger-text disabled:text-fg-disabled`

/** A bare 32px icon button on a row (the History panel's eye; a list row's
 *  actions draw the same through ClipActionButton `bare`): no fill or edge
 *  at rest; under the pointer the toolbar-hover fill, a line-subtle border
 *  (there, transparent, at rest, so nothing moves) and an fg icon. */
export const BARE_ICON_BUTTON =
  'w-8 h-8 inline-flex items-center justify-center rounded-lg flex-shrink-0 border border-transparent text-fg-secondary hover:bg-toolbar-hover hover:border-line-subtle hover:text-fg'

/** A row's delete (Lumia's button-classes.ts, copied 2026-12-07):
 *  BARE_ICON_BUTTON whose icon turns danger-text under the pointer. */
export const BARE_DANGER_ICON_BUTTON =
  'w-8 h-8 inline-flex items-center justify-center rounded-lg flex-shrink-0 border border-transparent text-fg-secondary hover:bg-toolbar-hover hover:border-line-subtle hover:text-danger-text'

/** The one main action of a screen (Settings' Connect, the editor's Apply
 *  trim): accent fill; disabled it falls back to a plain framed button. */
export const ACCENT_BUTTON =
  'h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border text-xs font-medium flex-shrink-0 whitespace-nowrap enabled:bg-accent enabled:border-accent enabled:text-on-accent enabled:hover:bg-accent-hover disabled:bg-elevated disabled:border-line disabled:text-fg-disabled'

/** ICON_BUTTON for a main action (the trim bar's Trim): accent fill;
 *  disabled it falls back to a plain framed button. */
export const ACCENT_ICON_BUTTON =
  'w-8 h-8 inline-flex items-center justify-center rounded-lg border flex-shrink-0 enabled:bg-accent enabled:border-accent enabled:text-on-accent enabled:hover:bg-accent-hover disabled:bg-elevated disabled:border-line disabled:text-fg-disabled'

/* NovaFinder additions (not in Lumia's file). */

/** Nova's text field (Nova › Text fields): framed box, 12px medium fg,
 *  fg-tertiary placeholder; the edge turns accent while typing instead of
 *  the focus ring. No width: the caller sets it. */
export const TEXT_FIELD =
  'h-8 px-2.5 rounded-lg bg-elevated border border-line text-xs font-medium text-fg placeholder:text-fg-tertiary outline-none focus:border-accent focus-visible:outline-none'

/* NovaCirrus additions. */

/** BUTTON for a delete the user has already picked (Nova › Delete buttons:
 *  a delete stays red at rest once the user has picked what goes): the
 *  label in plain danger-text at rest, its *-text-hover under the pointer
 *  (Nova › Hover). The Delete dialog's Delete. */
export const DANGER_ARMED_BUTTON =
  'h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg bg-elevated border border-line text-xs font-medium text-danger-text flex-shrink-0 whitespace-nowrap enabled:hover:bg-elevated-hover enabled:hover:text-danger-text-hover disabled:text-fg-disabled'

/** A danger fill for a delete the user has already asked for (Nova ›
 *  Delete buttons: red at rest once a first click is given), e.g. Empty
 *  Trash in its confirm dialog. Nova has no shared class for it yet. */
export const DANGER_FILL_BUTTON =
  'h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-danger bg-danger text-on-danger text-xs font-medium flex-shrink-0 whitespace-nowrap hover:bg-danger-hover hover:border-danger-hover'

/* NovaCirrus additions. */

/** A dense row's own action (Nova › Dense lists: 24px bare buttons, shown
 *  while the row is under the pointer), e.g. a transfer's Cancel and Retry.
 *  BARE_ICON_BUTTON's colours at 24px, rounded-md; a 14px icon, like the
 *  toast's 24px X. */
export const BARE_ROW_BUTTON =
  'w-6 h-6 inline-flex items-center justify-center rounded-md flex-shrink-0 border border-transparent text-fg-secondary hover:bg-toolbar-hover hover:border-line-subtle hover:text-fg'

/** BARE_ROW_BUTTON for a row's delete: the icon turns danger-text under the
 *  pointer (a transfer's Remove). */
export const BARE_ROW_DANGER_BUTTON =
  'w-6 h-6 inline-flex items-center justify-center rounded-md flex-shrink-0 border border-transparent text-fg-secondary hover:bg-toolbar-hover hover:border-line-subtle hover:text-danger-text'

/** Lumia's zoom group: one framed box of parts with line-subtle dividers
 *  (NovaQuire's page and zoom groups, the Open button with its recent files
 *  chevron). A part's icon turns fg under the pointer, no fill. */
export const GROUP = 'h-8 inline-flex items-center py-0.5 rounded-lg bg-elevated border border-line'
export const GROUP_PART =
  'h-full min-w-7 inline-flex items-center justify-center rounded-md text-fg-secondary enabled:hover:text-fg disabled:text-fg-disabled'
export const GROUP_DIVIDER = 'w-px self-stretch -my-0.5 bg-line-subtle flex-shrink-0'
/** A 20px part for a chevron that opens a menu (the Open button's recent
 *  files). Needs `relative group/on` for the on strip while the menu is open. */
export const GROUP_CHEVRON =
  'h-full w-5 inline-flex items-center justify-center rounded-md text-fg-secondary enabled:hover:text-fg disabled:text-fg-disabled'

/* NovaQuire additions, copied from NovaPad's button-classes.ts and TabBar.tsx
   on 2026-12-11 (the compact bars, design/STYLEGUIDE.md › Layout). */

/** NovaPad's reduced tool bar button: 28px, no fill or edge at rest, a
 *  14px icon. Under the pointer the toolbar-hover fill and an fg icon. Needs
 *  `relative group/on` for the on strip (`<OnStrip rounded="rounded-md" />`). */
export const TOOL_BUTTON =
  'relative group/on w-7 h-7 inline-flex items-center justify-center rounded-md flex-shrink-0 text-fg-secondary enabled:hover:bg-toolbar-hover enabled:hover:text-fg disabled:text-fg-disabled'

/** TOOL_BUTTON with a label: 14px icon, 12px medium. */
export const TOOL_TEXT_BUTTON =
  'relative group/on h-7 px-2 inline-flex items-center gap-1.5 rounded-md flex-shrink-0 whitespace-nowrap text-xs font-medium text-fg-secondary enabled:hover:bg-toolbar-hover enabled:hover:text-fg disabled:text-fg-disabled'

/** A document tab (NovaPad's TAB): 28px framed, up to 220px; a longer name
 *  fades out at the padding (TabBar). Add `text-fg` for the current tab (with the on strip,
 *  `<OnStrip rounded="rounded-[5px]" />`), `text-fg-secondary` for others.
 *  Add the right padding: `pr-1` before an in-line close button, `pr-2.5`
 *  when the tab ends with its name. */
export const TAB =
  'group/on relative h-7 max-w-[220px] pl-2.5 inline-flex items-center gap-1.5 rounded-md bg-elevated border border-line text-xs font-medium flex-shrink-0 whitespace-nowrap hover:bg-elevated-hover hover:text-fg'

/** A multi-line text field, the same box as TEXT_FIELD. */
export const TEXT_AREA =
  'px-2.5 py-2 rounded-lg bg-elevated border border-line text-xs font-medium text-fg placeholder:text-fg-tertiary outline-none focus:border-accent focus-visible:outline-none resize-none'
