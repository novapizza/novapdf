// The fonts the web version ships for new text: Noto Sans, Serif and Sans Mono (Latin,
// Greek, Cyrillic and Vietnamese), from scripts/build-web-engine.mjs. A browser has no
// installed fonts, so text PDFium's standard fonts can't write (anything outside
// WinAnsi) needs one of these in the engine. Each face is fetched and handed to the
// engine the first time a request needs it; the engine's own fallback rules then pick
// it (Noto is listed as a look-alike of Helvetica, Times and Courier).

const URLS = import.meta.glob("../../engine/fonts/*.ttf", { query: "?url", import: "default", eager: true }) as Record<string, string>;

/** Families the user can pick, besides the standard three. */
export const SHIPPED_FAMILIES = ["Noto Sans", "Noto Sans Mono", "Noto Serif"];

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

/** The shipped file for text in `font`. Noto Sans Mono has no italic. */
export function faceFile(font: FontSpec): string {
  const kind = kindOf(font.family);
  const base = kind === "mono" ? "NotoSansMono" : kind === "serif" ? "NotoSerif" : "NotoSans";
  const italic = font.italic && kind !== "mono";
  const style = font.bold ? (italic ? "BoldItalic" : "Bold") : italic ? "Italic" : "Regular";
  return `${base}-${style}.ttf`;
}

/** Whether text in `font` needs a shipped face: it isn't all WinAnsi, or the user
 *  picked a shipped family. */
function needs(text: string, font: FontSpec): boolean {
  return SHIPPED_FAMILIES.includes(font.family) || !isWinAnsi(text);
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
    if (typeof d.text === "string" && d.font && needs(d.text, d.font)) files.add(faceFile(d.font));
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
