/* Colour values and custom-theme maths shared by main and the renderer
   (Nova › Custom themes; ported from Lumia's lumia-app/shared/theme-colors.ts,
   2026-12-05: change the maths in both apps). Imports nothing, so unit tests
   and both tsconfig projects load it directly. All colour work is in OKLCH.

   The user picks an accent (both modes), a light base and a dark base in
   Settings › Appearance; every role below is worked out from those picks.
   Nothing picked = index.css's values, untouched. */

export type Theme = 'light' | 'dark'

export type Oklch = { l: number; c: number; h: number; alpha: number }

/** Brightness bands per mode and the accent's limits (Lumia's values). */
export const BANDS = {
  dark: { minL: 0.12, maxL: 0.30 },
  // Top at the default light background (L .9703): above it elevated (white)
  // can't move up and the steps collapse at L 1.
  light: { minL: 0.90, maxL: 0.971 },
  /** A base is a tint, not a colour field. */
  baseMaxC: 0.06,
  accent: { minL: 0.45, maxL: 0.65, minC: 0.08 },
} as const

/** The accent's WCAG luminance window. Bottom: it reads at 2.7:1 or more as
 *  an icon on the dark toolbar. Top: white text reads better on it than
 *  black, so every accent takes white labels. #7440d5 sits at 0.12. */
const ACCENT_Y = { min: 0.11, max: 0.18 }

/** The default accent's hue: a grey pick has none, so it takes this one. */
const DEFAULT_ACCENT_HUE = 293.5

// ── sRGB <-> OKLab (Björn Ottosson's matrices) ──

type Rgb = { r: number; g: number; b: number } // 0..1, gamma-encoded

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)

function rgbToOklch({ r, g, b }: Rgb, alpha: number): Oklch {
  const lr = toLinear(r), lg = toLinear(g), lb = toLinear(b)
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  const c = Math.hypot(A, B)
  const h = c < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360
  return { l: L, c, h, alpha }
}

/** Unclamped sRGB (channels may fall outside 0..1 when out of gamut). */
function oklchToRgb({ l, c, h }: Oklch): Rgb {
  const hr = (h * Math.PI) / 180
  const A = c * Math.cos(hr), B = c * Math.sin(hr)
  const l_ = l + 0.3963377774 * A + 0.2158037573 * B
  const m_ = l - 0.1055613458 * A - 0.0638541728 * B
  const s_ = l - 0.0894841775 * A - 1.2914855480 * B
  const L3 = l_ ** 3, M3 = m_ ** 3, S3 = s_ ** 3
  return {
    r: fromLinear(4.0767416621 * L3 - 3.3077115913 * M3 + 0.2309699292 * S3),
    g: fromLinear(-1.2684380046 * L3 + 2.6097574011 * M3 - 0.3413193965 * S3),
    b: fromLinear(-0.0041960863 * L3 - 0.7034186147 * M3 + 1.7076147010 * S3),
  }
}

const EPS = 1e-4
const inGamut = ({ r, g, b }: Rgb) => [r, g, b].every(v => v >= -EPS && v <= 1 + EPS)

// ── Parse / format ──

/** `#rrggbb`, `rgba(r, g, b, a)` / `rgb(r, g, b)`, or `oklch(L C H)`. */
export function parseColor(css: string): Oklch {
  const s = css.trim()
  let m = /^#([0-9a-f]{6})$/i.exec(s)
  if (m) {
    const n = parseInt(m[1], 16)
    return rgbToOklch({ r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 }, 1)
  }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(s)
  if (m) return rgbToOklch({ r: +m[1] / 255, g: +m[2] / 255, b: +m[3] / 255 }, m[4] === undefined ? 1 : +m[4])
  m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/i.exec(s)
  if (m) return { l: +m[1], c: +m[2], h: +m[3], alpha: 1 }
  throw new Error(`theme-colors: can't parse ${css}`)
}

/** `#rrggbb` when opaque, else `rgba(r, g, b, a)` (a to 3 places). */
export function formatColor(c: Oklch): string {
  const { r, g, b } = oklchToRgb(toGamut(c))
  const to255 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  const [R, G, B] = [to255(r), to255(g), to255(b)]
  if (c.alpha >= 1) return '#' + [R, G, B].map(v => v.toString(16).padStart(2, '0')).join('')
  return `rgba(${R}, ${G}, ${B}, ${Math.round(c.alpha * 1000) / 1000})`
}

/** Lower the chroma until the colour fits sRGB (hue and lightness kept). */
export function toGamut(c: Oklch): Oklch {
  if (inGamut(oklchToRgb(c))) return c
  let lo = 0, hi = c.c
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (inGamut(oklchToRgb({ ...c, c: mid }))) lo = mid; else hi = mid
  }
  return { ...c, c: lo }
}

// ── Contrast (WCAG 2) ──

function luminance({ r, g, b }: Rgb) {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
}

const clampRgb = ({ r, g, b }: Rgb): Rgb => ({ r: Math.min(1, Math.max(0, r)), g: Math.min(1, Math.max(0, g)), b: Math.min(1, Math.max(0, b)) })

function hexRgb(css: string): { rgb: Rgb; alpha: number } {
  const c = parseColor(css)
  return { rgb: clampRgb(oklchToRgb(toGamut(c))), alpha: c.alpha }
}

/** WCAG contrast ratio of `fg` over `bg`; a see-through `fg` is composited
 *  over `bg` first. */
export function contrast(fg: string, bg: string): number {
  const B = hexRgb(bg).rgb
  const F = hexRgb(fg)
  const mix = (f: number, b: number) => f * F.alpha + b * (1 - F.alpha)
  const lf = luminance({ r: mix(F.rgb.r, B.r), g: mix(F.rgb.g, B.g), b: mix(F.rgb.b, B.b) })
  const lb = luminance(B)
  return (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05)
}

/** A colour light enough to need a dark icon on it (relative luminance):
 *  the × on a Custom swatch goes black on a light colour, white on a dark. */
export function isLight(hex: string): boolean {
  return luminance(hexRgb(hex).rgb) > 0.4
}

// ── Clamps ──

const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** Clamped picks aim this far inside a band edge: rounding to 8-bit hex
 *  moves L by up to ~0.002, which would land just outside it. */
const INSET = 0.003

/** A base pick held inside its mode's brightness band, chroma capped. An
 *  in-band pick comes back unchanged. */
export function clampBase(hex: string, mode: Theme): string {
  const c = parseColor(hex)
  const band = BANDS[mode]
  if (c.l >= band.minL && c.l <= band.maxL && c.c <= BANDS.baseMaxC) return hex.toLowerCase()
  return formatColor({ ...c, l: clampNum(c.l, band.minL + INSET, band.maxL - INSET), c: Math.min(c.c, BANDS.baseMaxC - INSET), alpha: 1 })
}

/** The accent pick held where white reads on it and it shows on both
 *  bases. An in-band pick comes back unchanged. */
export function clampAccent(hex: string): string {
  const c = parseColor(hex)
  const a = BANDS.accent
  const y = (x: Oklch) => luminance(clampRgb(oklchToRgb(toGamut(x))))
  const yOk = (x: Oklch) => y(x) >= ACCENT_Y.min && y(x) <= ACCENT_Y.max
  if (c.l >= a.minL && c.l <= a.maxL && c.c >= a.minC && yOk(c)) return hex.toLowerCase()
  const h = c.c < EPS ? DEFAULT_ACCENT_HUE : c.h
  let out: Oklch = { l: clampNum(c.l, a.minL + INSET, a.maxL - INSET), c: Math.max(c.c, a.minC + INSET), h, alpha: 1 }
  // Then move L (inside the band) until the luminance is in its window: a
  // saturated blue is too dark for the dark toolbar, a yellow too light for
  // white text.
  const target = y(out) < ACCENT_Y.min ? ACCENT_Y.min + 0.005 : y(out) > ACCENT_Y.max ? ACCENT_Y.max - 0.005 : null
  if (target !== null) {
    let lo = a.minL + INSET, hi = a.maxL - INSET
    if (y(out) < target) lo = out.l; else hi = out.l
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2
      if (y({ ...out, l: mid }) < target) lo = mid; else hi = mid
    }
    out = { ...out, l: (lo + hi) / 2 }
    // The band can be too narrow for the window at some hues: then leave
    // the band rather than the window (readability wins).
    // NovaQuire (2026-12-11): no input reaches this branch, so coverage skips
    // it. The luminance window (Y .11 to .18) always lies inside what the
    // band's lightness (.45 to .65 at chroma .08 or more) can reach at every
    // hue, so the search above always lands inside the window; full sweeps of
    // hex, OKLCH and rgb input never got here (theme-colors.test.ts). The
    // maths stays as in Lumia, NovaCirrus and NovaFinder; handle the same
    // lines the same way there.
    /* v8 ignore start */
    if (!yOk(out)) {
      let lo2 = 0, hi2 = 1
      for (let i = 0; i < 30; i++) {
        const mid = (lo2 + hi2) / 2
        if (y({ ...out, l: mid }) < target) lo2 = mid; else hi2 = mid
      }
      out = { ...out, l: (lo2 + hi2) / 2 }
    }
    /* v8 ignore stop */
  }
  return formatColor(out)
}

// ── Roles ──

/** The user's picks; null = the default. */
export type ThemePicks = { accent: string | null; lightBase: string | null; darkBase: string | null }

export const NO_PICKS: ThemePicks = { accent: null, lightBase: null, darkBase: null }

/** Neutral roles follow the base; text roles take less of its tint. */
const NEUTRAL_ROLES = [
  'background', 'content', 'toolbar', 'elevated', 'toolbar-hover', 'elevated-hover',
  'hover-overlay', 'scrim', 'line-subtle', 'line', 'line-strong',
  'fg', 'fg-secondary', 'fg-tertiary', 'fg-disabled', 'fg-faint',
] as const
const TEXT_ROLES = new Set(['fg', 'fg-secondary', 'fg-tertiary', 'fg-disabled', 'fg-faint'])
/** Share of the base's chroma the text roles take (surfaces and lines take
 *  all of it). */
const TEXT_TINT = 0.3
/** `accent-text` and `focus` are `var(--color-accent)` in index.css and
 *  follow the accent on their own. */
const ACCENT_ROLES = ['accent', 'accent-hover', 'accent-text-hover'] as const

/** The derived roles' default values per mode, exactly as in
 *  src/renderer/index.css (src/tests/lib/themeColors.test.ts keeps the two
 *  in step). */
export const DEFAULTS: Record<Theme, Record<string, string>> = {
  dark: {
    'background': '#131313',
    'content': '#0e0e0e',
    'toolbar': '#151515',
    'elevated': '#1d1d1d',
    'toolbar-hover': '#212121',
    'elevated-hover': '#282828',
    'hover-overlay': 'rgba(255, 255, 255, 0.05)',
    'scrim': 'rgba(8, 8, 8, 0.72)',
    'line-subtle': 'rgba(231, 231, 231, 0.07)',
    'line': 'rgba(231, 231, 231, 0.12)',
    'line-strong': 'rgba(231, 231, 231, 0.22)',
    'fg': '#e7e7e7',
    'fg-secondary': '#b4b4b4',
    'fg-tertiary': '#888888',
    'fg-disabled': '#535353',
    'fg-faint': '#464646',
    'accent': '#7440d5',
    'accent-hover': '#6931c8',
    'accent-text-hover': 'oklch(0.64 0.2 293.5)',
    'on-accent': '#ffffff',
  },
  light: {
    'background': '#f5f5f5',
    'content': '#f0f0f0',
    'toolbar': '#f7f7f7',
    'elevated': '#ffffff',
    'toolbar-hover': '#ececec',
    'elevated-hover': '#f4f4f4',
    'hover-overlay': 'rgba(0, 0, 0, 0.045)',
    'scrim': 'rgba(29, 29, 29, 0.45)',
    'line-subtle': 'rgba(29, 29, 29, 0.1)',
    'line': 'rgba(29, 29, 29, 0.14)',
    'line-strong': 'rgba(29, 29, 29, 0.22)',
    'fg': '#1d1d1d',
    'fg-secondary': '#575757',
    'fg-tertiary': '#6a6a6a',
    'fg-disabled': '#b1b1b1',
    'fg-faint': '#c1c1c1',
    'accent': '#7440d5',
    'accent-hover': '#6931c8',
    'accent-text-hover': 'oklch(0.40 0.21 293.5)',
    'on-accent': '#ffffff',
  },
}

/** The window background per mode with nothing picked (Nova › Window
 *  chrome: main paints it before the page loads). */
export const WINDOW_BACKGROUND: Record<Theme, string> = {
  dark: DEFAULTS.dark.background,
  light: DEFAULTS.light.background,
}

const DEFAULT_ACCENT = '#7440d5'

/** The highest lightness at which a colour of the base's hue keeps (nearly)
 *  all of the base's chroma inside sRGB. */
function tintCeiling(B: Oklch): number {
  if (B.c < EPS) return 1
  let lo = B.l, hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (toGamut({ l: mid, c: B.c, h: B.h, alpha: 1 }).c >= B.c * 0.95) lo = mid; else hi = mid
  }
  return lo
}

/** A saved pick as `#rrggbb`, else null: a hand-edited or malformed value
 *  means "default", never an exception. */
export function validPick(v: unknown): string | null {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null
}

/** The roles a mode's picks override (empty when nothing is picked). */
export function deriveRoles(raw: ThemePicks, mode: Theme): Record<string, string> {
  const picks: ThemePicks = { accent: validPick(raw?.accent), lightBase: validPick(raw?.lightBase), darkBase: validPick(raw?.darkBase) }
  const out: Record<string, string> = {}
  const defaults = DEFAULTS[mode]

  const basePick = mode === 'dark' ? picks.darkBase : picks.lightBase
  if (basePick) {
    // Every neutral keeps its step; the whole set moves by the base's
    // brightness against the default background, and takes the base's tint.
    const B = parseColor(clampBase(basePick, mode))
    const D = parseColor(defaults.background)
    // Light mode: white has no room for colour, so the steps above the
    // background are squeezed under the highest L that still holds the
    // base's tint (white itself for a grey base, so the default stays
    // exact). At most 0.985 once the base has a visible tint, so the white
    // surfaces read as tinted next to the rows, not as white.
    const cap = mode === 'light' ? Math.min(tintCeiling(B), 1 - 0.015 * clampNum(B.c / 0.008, 0, 1)) : 1
    const squeeze = (cap - B.l) / (1 - D.l)
    for (const role of NEUTRAL_ROLES) {
      const R = parseColor(defaults[role])
      const l = mode === 'light' && R.l > D.l ? B.l + (R.l - D.l) * squeeze : R.l + (B.l - D.l)
      out[role] = formatColor({
        l: clampNum(l, 0, 1),
        c: B.c * (TEXT_ROLES.has(role) ? TEXT_TINT : 1),
        h: B.h,
        alpha: R.alpha,
      })
    }
  }

  if (picks.accent) {
    // Each accent role keeps its chroma ratio and hue offset from the
    // default accent, and moves by the pick's lightness.
    const A = parseColor(clampAccent(picks.accent))
    const A0 = parseColor(DEFAULT_ACCENT)
    for (const role of ACCENT_ROLES) {
      const R = parseColor(defaults[role])
      out[role] = formatColor({
        l: clampNum(R.l + (A.l - A0.l), 0, 1),
        c: R.c * (A.c / A0.c),
        h: (R.h + (A.h - A0.h) + 360) % 360,
        alpha: R.alpha,
      })
    }
    out['on-accent'] = contrast('#ffffff', out.accent) >= contrast('#080808', out.accent) ? '#ffffff' : '#080808'
  }
  return out
}

/** The window background for a mode with the user's picks. */
export function windowBackground(mode: Theme, picks: ThemePicks): string {
  return deriveRoles(picks, mode).background ?? WINDOW_BACKGROUND[mode]
}

/** The CSS for a window: dark overrides on `:root:not(.light)`, light on
 *  `html.light.light` (both beat `@theme` and index.css's `html.light`
 *  without the dark block reaching light mode). Empty when nothing is
 *  picked. */
export function themeCss(picks: ThemePicks): string {
  const block = (selector: string, roles: Record<string, string>) => {
    const decls = Object.entries(roles).map(([k, v]) => `--color-${k}: ${v};`).join(' ')
    return decls ? `${selector} { ${decls} }` : ''
  }
  return [
    block(':root:not(.light)', deriveRoles(picks, 'dark')),
    block('html.light.light', deriveRoles(picks, 'light')),
  ].filter(Boolean).join('\n')
}

// ── Presets (Settings › Appearance), each inside its band (a test checks).
//    The default swatch (null) comes first in the UI and isn't listed.
//    Lumia's: one column per hue across the three rows (blue, cyan, green,
//    orange, pink); the bases take each accent's hue. ──

export const PRESET_NAMES = ['Blue', 'Cyan', 'Green', 'Orange', 'Pink']
export const ACCENT_PRESETS = ['#2563eb', '#007f9c', '#04872d', '#ca4a00', '#d6336c']
export const LIGHT_BASE_PRESETS = ['#eef3fb', '#eaf4f8', '#eef5ee', '#faf0ec', '#faeff1']
export const DARK_BASE_PRESETS = ['#131926', '#0b1c22', '#111d12', '#241510', '#241418']

// ── Custom picker: a field of tint strength (x) × brightness (y, top =
//    lightest) at one hue, holding only colours that can be had. Each point
//    is drawn as its clamped colour, so what is shown is what is picked. ──

/** `content` (NovaCirrus addition, 2026-12-07): a content colour the user
 *  picks for a connection's dot, raw like NovaFinder's tag colours and not
 *  a theme role. Any lightness from .35 to .85, chroma up to what sRGB
 *  holds (formatColor maps each point into the gamut), no clamp. */
export type PickerKind = 'accent' | Theme | 'content'

export const PICKER_RANGES: Record<PickerKind, { minL: number; maxL: number; minC: number; maxC: number }> = {
  accent: { minL: BANDS.accent.minL, maxL: BANDS.accent.maxL, minC: BANDS.accent.minC, maxC: 0.3 },
  light: { minL: BANDS.light.minL, maxL: BANDS.light.maxL, minC: 0, maxC: BANDS.baseMaxC },
  dark: { minL: BANDS.dark.minL, maxL: BANDS.dark.maxL, minC: 0, maxC: BANDS.baseMaxC },
  // NovaCirrus addition.
  content: { minL: 0.35, maxL: 0.85, minC: 0, maxC: 0.3 },
}

export const clampFor = (kind: PickerKind, hex: string) =>
  kind === 'accent' ? clampAccent(hex)
  // NovaCirrus addition: a content colour takes any pick (identity clamp).
  : kind === 'content' ? hex.toLowerCase()
  : clampBase(hex, kind)

/** The pick at field point (x, y) in 0..1 for hue `h`, already clamped. */
export function fieldToPick(kind: PickerKind, x: number, y: number, h: number): string {
  const r = PICKER_RANGES[kind]
  const raw = formatColor({ l: r.maxL - clampNum(y, 0, 1) * (r.maxL - r.minL), c: r.minC + clampNum(x, 0, 1) * (r.maxC - r.minC), h, alpha: 1 })
  return clampFor(kind, raw)
}

/** Where a pick sits in the field (for the marker), and its hue. */
export function pickToField(kind: PickerKind, hex: string): { x: number; y: number; h: number } {
  const r = PICKER_RANGES[kind]
  const c = parseColor(hex)
  return {
    x: clampNum((c.c - r.minC) / (r.maxC - r.minC), 0, 1),
    y: clampNum((r.maxL - c.l) / (r.maxL - r.minL), 0, 1),
    h: c.h,
  }
}

/** 0..255 channels of a colour (for drawing the field on a canvas). */
export function toRgb255(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
