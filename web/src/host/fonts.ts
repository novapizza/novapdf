// The fonts the web version ships for new text: Noto Sans, Serif and Sans Mono (Latin,
// Greek, Cyrillic and Vietnamese) and Noto Sans JP, KR, SC and TC (Regular only), from
// scripts/build-web-engine.mjs. A browser has no
// installed fonts, so text PDFium's standard fonts can't write (anything outside
// WinAnsi) needs one of these in the engine. Each face is fetched and handed to the
// engine the first time a request needs it; the engine's own fallback rules then pick
// it (Noto is listed as a look-alike of Helvetica, Times and Courier).

const URLS = import.meta.glob("../../engine/fonts/*.ttf", { query: "?url", import: "default", eager: true }) as Record<string, string>;

/** The CJK faces, by script: 5.8 to 10.6 MB each, so one is fetched only when text
 *  in its script is drawn. The engine knows them by these family names
 *  (`Cjk::families` in fonts.rs). */
const CJK_FAMILIES = { ja: "Noto Sans JP", ko: "Noto Sans KR", "zh-Hans": "Noto Sans SC", "zh-Hant": "Noto Sans TC" } as const;
type Cjk = keyof typeof CJK_FAMILIES;
const cjkFile = (family: string) => `${family.replace(/ /g, "")}-Regular.ttf`;

/** Families the user can pick, besides the standard three. */
export const SHIPPED_FAMILIES = ["Noto Sans", "Noto Sans Mono", "Noto Serif", ...Object.values(CJK_FAMILIES)];

type Kind = "sans" | "serif" | "mono";

interface FontSpec {
  family: string;
  bold?: boolean;
  italic?: boolean;
}

const CP1252_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";

/** The engine's `fonts::is_win_ansi`: text the standard fonts can write. */
export function isWinAnsi(text: string): boolean {
  for (const c of text) {
    const n = c.codePointAt(0)!;
    const plain = c === "\n" || c === "\r" || c === "\t" || (n >= 0x20 && n <= 0x7e) || (n >= 0xa0 && n <= 0xff);
    if (!plain && !CP1252_EXTRA.includes(c)) return false;
  }
  return true;
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The kind of face a family name says it is, as the engine reads names
 *  (`kind_from_name`, `std_family_for`): sans unless it says mono or serif. */
export function kindOf(family: string): Kind {
  const name = squash(family);
  const has = (words: string[]) => words.some((w) => name.includes(w));
  if (has(["mono", "courier", "consol", "typewriter", "cmtt", "menlo", "fixed", "sourcecode", "inconsolata", "terminal"])) return "mono";
  // "sans" before "serif": "SansSerif" is a sans.
  if (has(["sans", "arial", "helvet", "calibri", "verdana", "tahoma", "gothic", "segoe", "roboto", "inter", "lato", "futura", "avenir", "gill", "myriad"])) return "sans";
  if (
    has(["times", "roman", "serif", "garamond", "georgia", "cambria", "minion", "palatin", "bookman", "century", "charter", "baskerville", "caslon", "didot", "bodoni", "stix", "cmr", "lmroman"])
  )
    return "serif";
  return "sans";
}

const isHan = (n: number) =>
  (n >= 0x2e80 && n <= 0x2fdf) || n === 0x3005 || n === 0x3007 || (n >= 0x3021 && n <= 0x3029) || (n >= 0x3400 && n <= 0x4dbf) ||
  (n >= 0x4e00 && n <= 0x9fff) || (n >= 0xf900 && n <= 0xfaff) || (n >= 0x20000 && n <= 0x3134f);
const isKana = (n: number) => (n >= 0x3040 && n <= 0x30ff) || (n >= 0x31f0 && n <= 0x31ff) || (n >= 0xff66 && n <= 0xff9f);
const isHangul = (n: number) =>
  (n >= 0x1100 && n <= 0x11ff) || (n >= 0x3130 && n <= 0x318f) || (n >= 0xa960 && n <= 0xa97f) || (n >= 0xac00 && n <= 0xd7ff);
/** The engine's `fonts::is_cjk`, less Han, kana and Hangul: CJK and full-width
 *  punctuation. */
const isOtherCjk = (n: number) => (n >= 0x3000 && n <= 0x303f) || (n >= 0xfe30 && n <= 0xfe4f) || (n >= 0xff00 && n <= 0xffef);

/** The scripts of the CJK characters in `text`, as the engine tells them
 *  (`fonts::cjk_script`): kana is Japanese and Hangul Korean; Han and CJK
 *  punctuation alone take the script the font's name says, else Simplified Chinese.
 *  Every script present is listed, so mixed text has a font for each part. */
export function cjkScripts(text: string, family: string): Cjk[] {
  const out = new Set<Cjk>();
  let han = false;
  for (const c of text) {
    const n = c.codePointAt(0)!;
    if (isKana(n)) out.add("ja");
    else if (isHangul(n)) out.add("ko");
    else if (isHan(n) || isOtherCjk(n)) han = true;
  }
  if (han && out.size === 0) out.add(scriptFromName(family));
  return [...out];
}

/** `cjk_script`'s reading of a font's name, for Han text. */
function scriptFromName(family: string): Cjk {
  const name = squash(family);
  const has = (keys: string[]) => keys.some((k) => name.includes(k));
  if (has(["malgun", "batang", "gulim", "dotum", "gungsuh", "myeongjo", "myungjo", "nanum", "korea", "adobegothic", "hysmyeong", "hygothic", "applesd", "kr"])) return "ko";
  if (has(["mincho", "gothic", "meiryo", "yugo", "hiragino", "kozmin", "kozgo", "heisei", "ipa", "jp", "japan"])) return "ja";
  if (has(["mingliu", "jhenghei", "msung", "adobeming", "tc", "hant", "big5"])) return "zh-Hant";
  return "zh-Hans";
}

const hasCjk = (text: string) => [...text].some((c) => {
  const n = c.codePointAt(0)!;
  return isHan(n) || isKana(n) || isHangul(n) || isOtherCjk(n);
});

/** The shipped file for text in `font`. Noto Sans Mono has no italic; the CJK faces
 *  are Regular only. */
export function faceFile(font: FontSpec): string {
  if ((Object.values(CJK_FAMILIES) as string[]).includes(font.family)) return cjkFile(font.family);
  const kind = kindOf(font.family);
  const base = kind === "mono" ? "NotoSansMono" : kind === "serif" ? "NotoSerif" : "NotoSans";
  const italic = font.italic && kind !== "mono";
  const style = font.bold ? (italic ? "BoldItalic" : "Bold") : italic ? "Italic" : "Regular";
  return `${base}-${style}.ttf`;
}

/** The shipped faces text in `font` needs: the family the user picked, if it is a
 *  shipped one; a CJK face for each script of CJK text; and a Latin face for other
 *  text outside WinAnsi. CJK text in a CJK face needs no Latin one: the CJK faces
 *  have Latin letters too. */
function facesOf(text: string, font: FontSpec): string[] {
  const out: string[] = [];
  if (SHIPPED_FAMILIES.includes(font.family)) out.push(faceFile(font));
  const scripts = cjkScripts(text, font.family);
  for (const s of scripts) out.push(cjkFile(CJK_FAMILIES[s]));
  const rest = scripts.length ? [...text].filter((c) => !hasCjk(c)).join("") : text;
  if (!isWinAnsi(rest)) out.push(faceFile(font));
  return out;
}

interface Drawn {
  text?: string;
  font?: FontSpec;
}

/** Text and its font everywhere a request draws new text: text blocks and the
 *  watermark of a render or a save, and the text a layout measures. */
function drawnText(request: Record<string, unknown>): Drawn[] {
  const out: Drawn[] = [];
  const editsOf = (e: unknown) => ((e as { blocks?: Drawn[] } | null)?.blocks ?? []).forEach((b) => out.push(b));
  if (request.op === "layout") out.push(request as Drawn);
  if (request.edits) editsOf(request.edits);
  if (Array.isArray(request.pages)) for (const p of request.pages) editsOf((p as { edits?: unknown }).edits);
  if (request.watermark) out.push(request.watermark as Drawn);
  return out;
}

/** The shipped faces a request needs in the engine before it runs. */
export function facesFor(request: Record<string, unknown>): string[] {
  const files = new Set<string>();
  for (const d of drawnText(request)) {
    if (typeof d.text === "string" && d.font) for (const f of facesOf(d.text, d.font)) files.add(f);
  }
  return [...files].filter((f) => urlOf(f) !== null);
}

export function urlOf(file: string): string | null {
  return Object.entries(URLS).find(([path]) => path.endsWith(`/${file}`))?.[1] ?? null;
}

const fetched = new Map<string, Promise<Uint8Array>>();

/** A face's bytes, fetched once per page. */
export function faceBytes(file: string): Promise<Uint8Array> {
  let p = fetched.get(file);
  if (!p) {
    const url = urlOf(file);
    p = url
      ? fetch(url).then(async (res) => {
          if (!res.ok) throw `The font ${file} could not be loaded.`;
          return new Uint8Array(await res.arrayBuffer());
        })
      : Promise.reject(`The font ${file} is not part of this build.`);
    // A failed fetch is tried again next time.
    p.catch(() => fetched.delete(file));
    fetched.set(file, p);
  }
  return p;
}
