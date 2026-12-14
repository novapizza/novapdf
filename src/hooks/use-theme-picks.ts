import { useEffect, useState } from 'react'
import { NO_PICKS, themeCss, validPick, windowBackground, type Theme, type ThemePicks } from '../lib/nova/theme-colors'
import { applyNativeTheme } from '../lib/nova/native-theme'

/* Custom theme picks (Nova › Custom themes; Settings › Appearance). Saved
   raw in localStorage; the CSS they make is cached next to them so
   index.html can write it before the first paint (no flash of the default
   purple). Every window follows through the storage event on the CSS key:
   a release in the picker saves both keys, a drag only rewrites the CSS. */

/** The picks as `{ accent, lightBase, darkBase }`, raw hex or null. */
export const PICKS_KEY = 'novapdf.themePicks'
/** The CSS made from the picks. index.html reads it before the first paint. */
export const CSS_KEY = 'novapdf.themeCss'
/** The <style> element holding it (index.html makes it first). */
const STYLE_ID = 'nova-theme'

export function loadPicks(): ThemePicks {
  try {
    const raw = JSON.parse(localStorage.getItem(PICKS_KEY) ?? 'null') as Partial<ThemePicks> | null
    if (!raw || typeof raw !== 'object') return NO_PICKS
    return { accent: validPick(raw.accent), lightBase: validPick(raw.lightBase), darkBase: validPick(raw.darkBase) }
  } catch {
    return NO_PICKS
  }
}

function currentMode(): Theme {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark'
}

/** Write the CSS into this window's <style>, and tell main the window
 *  background so the native chrome and new windows match. */
function applyCss(css: string, picks: ThemePicks) {
  let el = document.getElementById(STYLE_ID)
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  if (el.textContent !== css) el.textContent = css
  const mode = currentMode()
  applyNativeTheme(mode, windowBackground(mode, picks))
}

function safeCss(picks: ThemePicks): string {
  try { return themeCss(picks) } catch { return '' }
}

const listeners = new Set<(p: ThemePicks) => void>()

/** Save the picks: every window restyles. */
export function savePicks(picks: ThemePicks) {
  const css = safeCss(picks)
  try {
    localStorage.setItem(PICKS_KEY, JSON.stringify(picks))
    localStorage.setItem(CSS_KEY, css)
  } catch { /* the picks still apply to this window */ }
  applyCss(css, picks)
  for (const fn of listeners) fn(picks)
}

/** A drag in the Custom picker: every window restyles, nothing is saved
 *  (the release calls savePicks). */
export function previewPicks(picks: ThemePicks) {
  const css = safeCss(picks)
  try { localStorage.setItem(CSS_KEY, css) } catch { /* this window only */ }
  applyCss(css, picks)
}

/** The native window background for a mode with the saved picks
 *  (hooks/useTheme.ts sends it on every light / dark switch). */
export function savedWindowBackground(mode: Theme): string {
  return windowBackground(mode, loadPicks())
}

/** Once per window, at start: rewrite the cached CSS from the saved picks
 *  (a build that derives differently, or a drag cut short, leaves it
 *  stale) and follow other windows. */
export function initThemePicks() {
  const picks = loadPicks()
  const css = safeCss(picks)
  try { if (localStorage.getItem(CSS_KEY) !== css) localStorage.setItem(CSS_KEY, css) } catch { /* ignore */ }
  applyCss(css, picks)
  window.addEventListener('storage', (e) => {
    if (e.key === CSS_KEY) applyCss(e.newValue ?? '', loadPicks())
    if (e.key === PICKS_KEY) {
      const next = loadPicks()
      for (const fn of listeners) fn(next)
    }
  })
}

/** The saved picks, for Settings › Appearance. Follows other windows. */
export function useThemePicks(): ThemePicks {
  const [picks, setPicks] = useState<ThemePicks>(loadPicks)
  useEffect(() => {
    listeners.add(setPicks)
    return () => { listeners.delete(setPicks) }
  }, [])
  return picks
}
