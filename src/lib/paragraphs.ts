// Paragraphs of the file as edits: the text box one becomes when it is typed into,
// and what taking one out of the file takes with it.
//
// Word writes a table row as one text object, its cells spaced apart in it, and the
// worker cuts it into a paragraph per cell (`cut_at_posts` in extract.rs). Edits
// remove whole objects, so taking one cell out of the file takes the row's object:
// the other cells are kept as blocks, unchanged, which the worker draws as the
// object drew them.

import { paragraphWidth } from "./links";
import type { PageEdits, PageText, Paragraph, TextBlock } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

let blockCounter = 0;
/** An id for a new block, unique in this session. */
export const newBlockId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++blockCounter}`;

/** The text box a paragraph from the file becomes as it is typed into. */
export function paragraphDraft(p: Paragraph, id = newBlockId("para")): TextBlock {
  // A line of a right-aligned or centred column (a table's numbers) keeps that
  // edge: its own width is the box it is aligned in, and it never wraps.
  const anchored = !p.wrap && (p.align === "right" || p.align === "center");
  const start = {
    x: round2(p.bounds.x),
    baseline: round2(p.firstBaseline),
    width: p.wrap ? paragraphWidth(p) : anchored ? round2(p.bounds.width) : null,
    text: p.text,
    font: p.font,
    size: round2(p.size),
    color: p.color,
    lineHeight: round2(p.lineHeight),
    align: p.align,
    indent: round2(p.indent ?? 0),
    hScale: p.hScale ?? 1,
  };
  return {
    id,
    ...start,
    // Keep the file's own font while it has the characters typed.
    ...(p.sourceObject != null ? { source: { object: p.sourceObject, font: p.font } } : {}),
    // And the lines the edit leaves alone, as the file drew them.
    ...(p.lines?.length ? { origin: { ...start, lines: p.lines } } : {}),
    ...(anchored ? { noWrap: true } : {}),
  };
}

/** The paragraphs of `text` that draw with an object `p` draws with, and in turn
 *  those that draw with one of theirs; `p` and paragraphs whose objects `edits`
 *  already remove left out. */
export function sharing(p: Paragraph, text: PageText, edits: PageEdits): Paragraph[] {
  const removed = new Set(edits.removedObjects);
  const rest = text.paragraphs.filter((q) => q.id !== p.id && !q.objectIndices.some((i) => removed.has(i)));
  const objects = new Set(p.objectIndices);
  const out: Paragraph[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const q of rest) {
      if (out.includes(q) || !q.objectIndices.some((i) => objects.has(i))) continue;
      out.push(q);
      for (const i of q.objectIndices) objects.add(i);
      grew = true;
    }
  }
  return out;
}

/** `edits` with paragraph `p` taken out of the file and `block` put in its place
 *  (none when it is deleted). Its objects go, and every other paragraph of `text`
 *  (the page as shown) that draws with them stays, as a block of its own with the
 *  id `idOf` gives it. */
export function takeParagraph(
  edits: PageEdits,
  p: Paragraph,
  text: PageText | undefined,
  block: TextBlock | null,
  idOf: (q: Paragraph) => string = () => newBlockId("para"),
): PageEdits {
  const others = text ? sharing(p, text, edits) : [];
  const removed = [...edits.removedObjects, ...p.objectIndices, ...others.flatMap((q) => q.objectIndices)];
  return {
    ...edits,
    removedObjects: [...new Set(removed)],
    blocks: [...edits.blocks, ...(block ? [block] : []), ...others.map((q) => paragraphDraft(q, idOf(q)))],
  };
}
