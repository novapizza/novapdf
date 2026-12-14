import { useEffect } from 'react'

/* Native focus manners (Nova › Keyboard and focus), copied from Lumia's
   App.tsx on 2026-12-02. Change them in both apps. */

const MOUSE_BLUR = 'button, a, [role="button"]'

function blurIfMatched() {
  const el = document.activeElement
  if (el instanceof HTMLElement && el.matches(MOUSE_BLUR)) el.blur()
}

export function useNativeFocus() {
  // Esc takes focus off the focused control (and its ring). Text fields
  // keep their own Esc.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement
      if (!(el instanceof HTMLElement) || el === document.body) return
      if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return
      el.blur()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A mouse click never leaves focus on a button or link. A mouse click has
  // detail ≥ 1; Enter and Space give 0, so keyboard use keeps its focus. A
  // press released off the control gives it up on pointer release. The
  // window becoming active drops focus it landed on; text fields keep theirs.
  useEffect(() => {
    const onClick = (e: MouseEvent) => { if (e.detail !== 0) blurIfMatched() }
    const onUp = () => blurIfMatched()
    const onWindowFocus = () => setTimeout(blurIfMatched, 0)
    document.addEventListener('click', onClick, true)
    document.addEventListener('pointerup', onUp, true)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [])

  // A select opened with the mouse shows no focus ring while its list is
  // open (data-mouse-focus, index.css) and gives up focus once an option is
  // picked. Opened from the keyboard, it keeps both.
  useEffect(() => {
    let mouseOpened: HTMLSelectElement | null = null
    const onDown = (e: PointerEvent) => {
      const sel = (e.target as Element | null)?.closest?.('select')
      mouseOpened = sel instanceof HTMLSelectElement ? sel : null
      if (mouseOpened) {
        const el = mouseOpened
        el.dataset.mouseFocus = ''
        el.addEventListener('blur', () => { delete el.dataset.mouseFocus }, { once: true })
      }
    }
    const onKey = () => { mouseOpened = null }
    const onChange = (e: Event) => {
      if (e.target instanceof HTMLSelectElement && e.target === mouseOpened) {
        e.target.blur()
        mouseOpened = null
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('change', onChange, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('change', onChange, true)
    }
  }, [])
}
