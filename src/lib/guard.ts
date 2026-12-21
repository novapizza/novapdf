// Guard rails for an edit that grows sideways: how much room a line has before it
// reaches what is beside it, and what to offer when the text is wider than that.

import { estimateBlockBox } from "./fontCss";
import type { PageEdits, PageText, Rect, TextBlock } from "./types";

/** Room kept clear at the page's right edge, and between a line and a picture or
 *  equation that follows it on its row, in points. */
const RIGHT_MARGIN = 18;
const GAP = 1;
/** Room kept before text that follows on the row, in multiples of that text's size
 *  (at least `MIN_TEXT_SIZE`): text closer than 1.2 of them reads as the same line
 *  (`build_lines` in extract.rs), and two cells of a table would become one. */
const TEXT_GAP = 1.25;
const MIN_TEXT_SIZE = 4;

/** Text this much wider than its room is narrowed to fit; wider text is made
 *  smaller. PDFs often set text a few percent tighter than its font's own widths. */
const SQUEEZE = 1.06;
/** Text is never offered smaller than this, or than half its size. */
const MIN_SIZE = 3;

/**
 * How wide a line that starts at `box.x` may be before it reaches the next thing on
 * its row (a table's next cell, a picture, the page's right margin). `box` is the
 * line's place: its left edge, top and bottom.
 */
export function roomRight(
  box: { x: number; top: number; bottom: number },
  text: PageText,
  edits: PageEdits,
  ignore: { paragraphId?: number; blocks?: Set<string> } = {},
): number {
  const removed = new Set(edits.removedObjects);
  let limit = text.width - RIGHT_MARGIN;
  const consider = (r: Rect, gap = GAP) => {
    // Beside the line, and starting after it does: what the line itself is drawn
    // over (a shaded band, a picture behind the text) is not in its way.
    if (r.y < box.bottom && r.y + r.height > box.top && r.x > box.x + GAP) limit = Math.min(limit, r.x - gap);
  };
  const textGap = (size: number) => TEXT_GAP * Math.max(size, MIN_TEXT_SIZE);
  for (const p of text.paragraphs) {
    if (p.id === ignore.paragraphId || p.objectIndices.some((i) => removed.has(i))) continue;
    consider(p.bounds, textGap(p.size));
  }
  for (const l of text.loose) {
    if (removed.has(l.objectIndex) || l.rotated || l.watermarkMark || l.transparent) continue;
    // A loose line's size is not listed: its height is about it.
    consider(l.bounds, textGap(l.bounds.height));
  }
  for (const im of text.images ?? []) if (!removed.has(im.objectIndex)) consider(im.bounds);
  for (const eq of text.equations ?? []) if (!eq.objectIndices.some((i) => removed.has(i))) consider(eq.bounds);
  for (const b of edits.blocks) if (!ignore.blocks?.has(b.id)) consider(estimateBlockBox(b), textGap(b.size));
  return Math.max(0, limit - box.x);
}

/** What makes a line `width` wide fit in `room`: the button's label and the change
 *  to the text block. Null when it fits, or when nothing sensible would make it. */
export function widthFix(d: TextBlock, width: number, room: number): { label: string; change: Partial<TextBlock> } | null {
  if (!(width > room) || !(room > 0)) return null;
  const ratio = room / width;
  if (width <= room * SQUEEZE) {
    return { label: "Tighten to fit", change: { hScale: Math.floor((d.hScale ?? 1) * ratio * 1000) / 1000 } };
  }
  const size = Math.floor(d.size * ratio * 10) / 10;
  if (size < MIN_SIZE || size < d.size / 2) return null;
  return { label: `Shrink to ${size} pt`, change: { size } };
}

/** What to say when text that asked for the file's own font is drawn in another:
 *  null when the font was kept, or was changed on purpose. */
export function fontNotice(d: TextBlock, used: { kept: boolean; missing: string } | null | undefined): string | null {
  if (!used || used.kept || !d.source) return null;
  const asked = d.source.font;
  if (asked.family !== d.font.family || asked.bold !== d.font.bold || asked.italic !== d.font.italic) return null;
  const missing = [...used.missing];
  if (!missing.length) return `The file's font can't write this text: drawn in ${d.font.family}`;
  return `The file's font has no ${missing.map((c) => `“${c}”`).join(" ")}: drawn in ${d.font.family}`;
}
