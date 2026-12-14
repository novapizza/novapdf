import { describe, expect, it } from "vitest";
import {
  ACCENT_PRESETS, BANDS, DARK_BASE_PRESETS, DEFAULTS, LIGHT_BASE_PRESETS, NO_PICKS, PICKER_RANGES, PRESET_NAMES,
  WINDOW_BACKGROUND, clampAccent, clampBase, clampFor, contrast, deriveRoles, fieldToPick, formatColor, isLight,
  parseColor, pickToField, themeCss, toGamut, toRgb255, validPick, windowBackground,
  type Oklch, type Theme, type ThemePicks,
} from "./theme-colors";

// index.css read from disk: Vite blanks CSS imports in tests, `?raw` too.
// node:fs through a plain string import, since the app's tsconfig has no Node types.
const fs = (await import("node:" + "fs")) as { readFileSync(path: string, encoding: "utf8"): string };
const css = fs.readFileSync("src/index.css", "utf8") // Vitest runs from the repo root;

/** Relative luminance, as theme-colors works it out (WCAG 2). */
const lum = (hex: string) => {
  const [r, g, b] = toRgb255(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const close = (a: Oklch, b: Oklch) => {
  expect(a.l).toBeCloseTo(b.l, 3);
  expect(a.c).toBeCloseTo(b.c, 3);
  if (a.c > 0.001) expect(a.h).toBeCloseTo(b.h, 1);
  expect(a.alpha).toBeCloseTo(b.alpha, 3);
};

describe("theme-colors: one source (Nova › Colour)", () => {
  // index.css holds the role values; DEFAULTS is the copy for the maths.
  const vars = (block: string) =>
    Object.fromEntries([...block.matchAll(/--color-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const dark = vars(/@theme\s*\{([\s\S]*?)\n\}/.exec(css)![1]);
  const light = { ...dark, ...vars(/html\.light\s*\{([\s\S]*?)\n\}/.exec(css)![1]) };
  const blocks: Record<Theme, Record<string, string>> = { dark, light };

  for (const mode of ["dark", "light"] as const) {
    it(`DEFAULTS.${mode} equals index.css`, () => {
      for (const [role, value] of Object.entries(DEFAULTS[mode])) {
        const fromCss = blocks[mode][role];
        expect(fromCss, `--color-${role} in index.css`).toBeDefined();
        close(parseColor(value), parseColor(fromCss));
      }
    });
  }

  it("window backgrounds are the default backgrounds", () => {
    expect(WINDOW_BACKGROUND).toEqual({ dark: DEFAULTS.dark.background, light: DEFAULTS.light.background });
  });
});

describe("theme-colors: parse and format", () => {
  it("parses hex, rgb, rgba and oklch", () => {
    expect(parseColor("#ffffff").l).toBeCloseTo(1, 3);
    expect(parseColor("#000000")).toMatchObject({ l: 0, c: 0, h: 0, alpha: 1 });
    expect(parseColor("rgb(255, 255, 255)").alpha).toBe(1);
    expect(parseColor("rgba(0, 0, 0, 0.5)").alpha).toBe(0.5);
    expect(parseColor(" oklch(0.5 0.1 200) ")).toEqual({ l: 0.5, c: 0.1, h: 200, alpha: 1 });
    expect(() => parseColor("red")).toThrow(/can't parse red/);
  });

  it("formats opaque colours as hex and see-through ones as rgba", () => {
    expect(formatColor(parseColor("#7440d5"))).toBe("#7440d5");
    expect(formatColor(parseColor("rgba(255, 255, 255, 0.05)"))).toBe("rgba(255, 255, 255, 0.05)");
  });

  it("brings an out-of-gamut colour into sRGB, keeping L and h", () => {
    const wild: Oklch = { l: 0.7, c: 0.4, h: 150, alpha: 1 };
    const fit = toGamut(wild);
    expect(fit.c).toBeLessThan(0.4);
    expect(fit.l).toBe(0.7);
    expect(fit.h).toBe(150);
    const tame: Oklch = { l: 0.5, c: 0.01, h: 10, alpha: 1 };
    expect(toGamut(tame)).toBe(tame);
  });

  it("measures contrast, compositing a see-through colour first", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 1);
    expect(contrast("rgba(255, 255, 255, 0)", "#000000")).toBeCloseTo(1, 3);
    expect(contrast("rgba(255, 255, 255, 0.5)", "#000000")).toBeGreaterThan(1);
  });

  it("tells light from dark colours", () => {
    expect(isLight("#ffffff")).toBe(true);
    expect(isLight("#131313")).toBe(false);
  });

  it("reads 8-bit channels", () => {
    expect(toRgb255("#7440d5")).toEqual([0x74, 0x40, 0xd5]);
  });

  it("accepts only #rrggbb picks", () => {
    expect(validPick("#ABCDEF")).toBe("#abcdef");
    expect(validPick("#abc")).toBeNull();
    expect(validPick(12)).toBeNull();
    expect(validPick(null)).toBeNull();
  });
});

describe("theme-colors: clamps", () => {
  it("keeps every preset inside its band", () => {
    expect(PRESET_NAMES).toHaveLength(ACCENT_PRESETS.length);
    for (const p of ACCENT_PRESETS) expect(clampAccent(p)).toBe(p);
    for (const p of LIGHT_BASE_PRESETS) expect(clampBase(p, "light")).toBe(p);
    for (const p of DARK_BASE_PRESETS) expect(clampBase(p, "dark")).toBe(p);
    expect(clampAccent(DEFAULTS.dark.accent)).toBe(DEFAULTS.dark.accent);
  });

  it("holds a base inside its mode's band", () => {
    const dark = parseColor(clampBase("#ffffff", "dark"));
    expect(dark.l).toBeLessThanOrEqual(BANDS.dark.maxL);
    const light = parseColor(clampBase("#000000", "light"));
    expect(light.l).toBeGreaterThanOrEqual(BANDS.light.minL);
    // Too much colour: the chroma is capped.
    expect(parseColor(clampBase("#ff0000", "dark")).c).toBeLessThanOrEqual(BANDS.baseMaxC);
    expect(clampBase("#1A1A1A", "dark")).toBe("#1a1a1a");
  });

  it("holds the accent where white reads on it", () => {
    for (const pick of ["#ffff00", "#0000ff", "#808080", "#000000", "#ffffff", "#00ff00", "#ff00ff"]) {
      const out = clampAccent(pick);
      const y = lum(out);
      expect(y, pick).toBeGreaterThanOrEqual(0.105);
      expect(y, pick).toBeLessThanOrEqual(0.185);
      expect(contrast("#ffffff", out)).toBeGreaterThan(contrast("#080808", out));
    }
    // A grey has no hue: it takes the default accent's.
    expect(Math.abs(parseColor(clampAccent("#808080")).h - 293.5)).toBeLessThan(2);
  });

  it("clamps per picker kind", () => {
    expect(clampFor("accent", "#ffff00")).toBe(clampAccent("#ffff00"));
    expect(clampFor("light", "#000000")).toBe(clampBase("#000000", "light"));
    expect(clampFor("dark", "#ffffff")).toBe(clampBase("#ffffff", "dark"));
    expect(clampFor("content", "#ABCDEF")).toBe("#abcdef");
  });
});

describe("theme-colors: roles", () => {
  it("changes nothing with nothing picked", () => {
    expect(deriveRoles(NO_PICKS, "dark")).toEqual({});
    expect(deriveRoles(null as unknown as ThemePicks, "light")).toEqual({});
    expect(deriveRoles({ accent: "nope", lightBase: 3, darkBase: null } as unknown as ThemePicks, "dark")).toEqual({});
    expect(themeCss(NO_PICKS)).toBe("");
    expect(windowBackground("dark", NO_PICKS)).toBe(DEFAULTS.dark.background);
    expect(windowBackground("light", NO_PICKS)).toBe(DEFAULTS.light.background);
  });

  it("gives the defaults back for a default grey base", () => {
    const dark = deriveRoles({ ...NO_PICKS, darkBase: DEFAULTS.dark.background }, "dark");
    expect(dark.background).toBe(DEFAULTS.dark.background);
    expect(dark.fg).toBe(DEFAULTS.dark.fg);
    const light = deriveRoles({ ...NO_PICKS, lightBase: DEFAULTS.light.background }, "light");
    expect(light.background).toBe(DEFAULTS.light.background);
    expect(light.elevated).toBe(DEFAULTS.light.elevated);
  });

  it("tints every neutral from a base, text less than surfaces", () => {
    for (const [mode, base] of [["dark", DARK_BASE_PRESETS[0]], ["light", LIGHT_BASE_PRESETS[0]]] as const) {
      const roles = deriveRoles({ ...NO_PICKS, [mode === "dark" ? "darkBase" : "lightBase"]: base }, mode);
      expect(roles.background).toBe(clampBase(base, mode));
      expect(parseColor(roles.fg).c).toBeLessThan(parseColor(roles.toolbar).c);
      expect(roles["line"]).toMatch(/^rgba\(/);
      expect(roles.accent).toBeUndefined();
      expect(windowBackground(mode, { ...NO_PICKS, [mode === "dark" ? "darkBase" : "lightBase"]: base })).toBe(roles.background);
    }
    // Light: the white surfaces read as tinted, not as white.
    const light = deriveRoles({ ...NO_PICKS, lightBase: LIGHT_BASE_PRESETS[3] }, "light");
    expect(light.elevated).not.toBe("#ffffff");
  });

  it("moves the accent roles with the accent pick, white on it", () => {
    const roles = deriveRoles({ ...NO_PICKS, accent: ACCENT_PRESETS[0] }, "dark");
    expect(roles.accent).toBe(ACCENT_PRESETS[0]);
    expect(Object.keys(roles).sort()).toEqual(["accent", "accent-hover", "accent-text-hover", "on-accent"]);
    expect(roles["on-accent"]).toBe("#ffffff");
    expect(parseColor(roles["accent-hover"]).l).toBeLessThan(parseColor(roles.accent).l);
  });

  it("writes CSS for each mode that has picks", () => {
    const onlyDark = themeCss({ ...NO_PICKS, darkBase: DARK_BASE_PRESETS[1] });
    expect(onlyDark).toMatch(/^:root:not\(\.light\) \{ --color-background: #[0-9a-f]{6};/);
    expect(onlyDark).not.toContain("html.light.light");
    const both = themeCss({ accent: ACCENT_PRESETS[2], lightBase: null, darkBase: null });
    expect(both.split("\n")).toHaveLength(2);
    expect(both).toContain(`html.light.light { --color-accent: ${ACCENT_PRESETS[2]};`);
  });
});

describe("theme-colors: Custom picker field", () => {
  it("maps field points to picks inside the band and back", () => {
    for (const kind of ["accent", "light", "dark", "content"] as const) {
      const r = PICKER_RANGES[kind];
      const pick = fieldToPick(kind, 0.5, 0.5, 200);
      expect(pick).toMatch(/^#[0-9a-f]{6}$/);
      const back = pickToField(kind, pick);
      expect(back.x).toBeGreaterThanOrEqual(0);
      expect(back.x).toBeLessThanOrEqual(1);
      expect(back.y).toBeGreaterThanOrEqual(0);
      expect(back.y).toBeLessThanOrEqual(1);
      expect(parseColor(pick).l).toBeGreaterThanOrEqual(r.minL - 0.01);
    }
    // Points outside 0..1 are held at the edges.
    expect(fieldToPick("dark", -1, 2, 30)).toBe(fieldToPick("dark", 0, 1, 30));
    expect(pickToField("light", "#000000")).toMatchObject({ y: 1 });
    const white = pickToField("light", "#ffffff");
    expect(white.x).toBeCloseTo(0, 4);
    expect(white.y).toBe(0);
  });
});
