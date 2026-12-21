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

type Ignore = { paragraphId?: number; blocks?: Set<string> };

/** What is on the page beside a line: each thing's box, and the room to keep before it. */
function neighbours(text: PageText, edits: PageEdits, ignore: Ignore): { r: Rect; gap: number }[] {
  const removed = new Set(edits.removedObjects);
  const textGap = (size: number) => TEXT_GAP * Math.max(size, MIN_TEXT_SIZE);
  const out: { r: Rect; gap: number }[] = [];
  for (const p of text.paragraphs) {
    if (p.id === ignore.paragraphId || p.objectIndices.some((i) => removed.has(i))) continue;
    out.push({ r: p.bounds, gap: textGap(p.size) });
  }
  for (const l of text.loose) {
    if (removed.has(l.objectIndex) || l.rotated || l.watermarkMark || l.transparent) continue;
    // A loose line's size is not listed: its height is about it.
    out.push({ r: l.bounds, gap: textGap(l.bounds.height) });
  }
  for (const im of text.images ?? []) if (!removed.has(im.objectIndex)) out.push({ r: im.bounds, gap: GAP });
  for (const eq of text.equations ?? []) if (!eq.objectIndices.some((i) => removed.has(i))) out.push({ r: eq.bounds, gap: GAP });
  for (const b of edits.blocks) if (!ignore.blocks?.has(b.id)) out.push({ r: estimateBlockBox(b), gap: textGap(b.size) });
  return out;
}

/**
 * How wide a line that starts at `box.x` may be before it reaches the next thing on
 * its row (a table's next cell, a picture, the page's right margin). `box` is the
 * line's place: its left edge, top and bottom.
 */
export function roomRight(box: { x: number; top: number; bottom: number }, text: PageText, edits: PageEdits, ignore: Ignore = {}): number {
  let limit = text.width - RIGHT_MARGIN;
  for (const { r, gap } of neighbours(text, edits, ignore)) {
    // Beside the line, and starting after it does: what the line itself is drawn
    // over (a shaded band, a picture behind the text) is not in its way.
    if (r.y < box.bottom && r.y + r.height > box.top && r.x > box.x + GAP) limit = Math.min(limit, r.x - gap);
  }
  return Math.max(0, limit - box.x);
}

/** `roomRight` the other way: how wide a line that ends at `box.x` may be before it
 *  reaches the thing before it on its row, or the page's left margin. */
export function roomLeft(box: { x: number; top: number; bottom: number }, text: PageText, edits: PageEdits, ignore: Ignore = {}): number {
  let limit = RIGHT_MARGIN;
  for (const { r, gap } of neighbours(text, edits, ignore)) {
    const end = r.x + r.width;
    if (r.y < box.bottom && r.y + r.height > box.top && end < box.x - GAP) limit = Math.max(limit, end + gap);
  }
  return Math.max(0, box.x - limit);
}

/**
 * The room a line that does not wrap has, by how it is aligned: to the right of a
 * left-aligned line's start, to the left of a right-aligned line's end, and twice
 * the nearer side's from a centred line's middle. `place` is where the line is now:
 * it always has at least its own width, so columns set closer than the gap kept
 * here never warn about text that was not touched. Null for a line that wraps, or
 * one with no edge to grow from.
 */
export function lineRoom(d: TextBlock, place: Rect, text: PageText, edits: PageEdits, ignore: Ignore = {}): number | null {
  if (d.width != null && !d.noWrap) return null;
  const row = { top: place.y, bottom: place.y + place.height };
  let room: number;
  if (d.align === "left") room = roomRight({ x: d.x, ...row }, text, edits, ignore);
  else if (d.width == null) return null;
  else if (d.align === "right") room = roomLeft({ x: d.x + d.width, ...row }, text, edits, ignore);
  else if (d.align === "center") {
    const mid = { x: d.x + d.width / 2, ...row };
    room = 2 * Math.min(roomRight(mid, text, edits, ignore), roomLeft(mid, text, edits, ignore));
  } else return null;
  return Math.max(place.width, room);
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
