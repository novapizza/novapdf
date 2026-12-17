/* Shortcut text (Nova › Keyboard and focus › Key caps): macOS writes
   symbols with Control before Shift ("⌘ K", "⌃ ⇧ 1"); Windows and Linux
   write "Ctrl". Shortcuts are written once as "Mod+Shift+O" and shown
   through these, so a tooltip, a key cap and Settings never disagree. */

const MAC_SYMBOLS: Record<string, string> = {
  Mod: "⌘",
  Ctrl: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Enter: "↩",
  Delete: "⌫",
  Esc: "Esc",
  Tab: "⇥",
  Plus: "+",
  Minus: "−",
};
const OTHER_NAMES: Record<string, string> = { Mod: "Ctrl", Plus: "+", Minus: "−", Delete: "Del" };
/** Modifier order on macOS: Control, Option, Shift, Command. */
const MAC_ORDER = ["Ctrl", "Alt", "Shift", "Mod"];

export function isMac(platform: string = navigator.platform): boolean {
  return /^Mac/i.test(platform);
}

/** The parts of a shortcut in display order, one per key cap. */
export function keyParts(shortcut: string, mac: boolean = isMac()): string[] {
  const parts = shortcut.split("+").filter(Boolean);
  if (mac) {
    const mods = parts.filter((p) => MAC_ORDER.includes(p)).sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    const keys = parts.filter((p) => !MAC_ORDER.includes(p));
    return [...mods, ...keys].map((p) => MAC_SYMBOLS[p] ?? p);
  }
  return parts.map((p) => OTHER_NAMES[p] ?? p);
}

/** One line of shortcut text: "⌘ K" on macOS, "Ctrl+K" elsewhere. */
export function keyText(shortcut: string, mac: boolean = isMac()): string {
  return keyParts(shortcut, mac).join(mac ? " " : "+");
}

/** A tooltip with its key: "Save as (⌘ S)". */
export function withKey(tip: string, shortcut: string, mac: boolean = isMac()): string {
  return `${tip} (${keyText(shortcut, mac)})`;
}

/** The key press belongs to an input method (Chinese, Japanese, Korean typing): Enter
 *  picks a candidate and Esc drops it, so the app must leave it alone. WebKit reports
 *  the press that ends a composition with keyCode 229 and `isComposing` false. */
export function composing(e: { nativeEvent?: KeyboardEvent; isComposing?: boolean; keyCode?: number }): boolean {
  const n = e.nativeEvent ?? e;
  return Boolean(n.isComposing) || n.keyCode === 229;
}
