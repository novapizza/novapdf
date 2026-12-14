import { useSyncExternalStore } from 'react'
import type { Theme } from '../lib/nova/theme-colors'
import { savedWindowBackground } from './use-theme-picks'
import { applyNativeTheme } from '../lib/nova/native-theme'

/* Light or dark, as `html.light`, from NovaFinder's useTheme. There is no
   System mode: the first launch takes the Mac's appearance once and saves
   it (index.html), and from then on the user's last pick stays. One store
   for the whole window, so the top bar and Settings never disagree. */

/** Where the theme is saved. index.html reads it before the first paint. */
export const THEME_KEY = 'novapdf.theme'

const listeners = new Set<() => void>()
const read = (): Theme => (document.documentElement.classList.contains('light') ? 'light' : 'dark')

export function setTheme(next: Theme) {
  document.documentElement.classList.toggle('light', next === 'light')
  try { localStorage.setItem(THEME_KEY, next) } catch { /* still applies to this window */ }
  applyNativeTheme(next, savedWindowBackground(next))
  listeners.forEach((l) => l())
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, read)
  return { theme, setTheme, toggle: () => setTheme(theme === 'dark' ? 'light' : 'dark') }
}
