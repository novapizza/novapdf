import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Theme } from './theme-colors'

/** The native side of the theme: the window's appearance (traffic lights,
 *  system menus, scroll bars) and its background, so a resize never shows
 *  the wrong colour behind the page. Outside Tauri (a browser preview) it
 *  does nothing. */
export function applyNativeTheme(mode: Theme, background: string) {
  if (!('__TAURI_INTERNALS__' in window)) return
  const win = getCurrentWindow()
  win.setTheme(mode).catch(() => {})
  win.setBackgroundColor(background).catch(() => {})
}
