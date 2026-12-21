// Making room under an edit that grew: what is below it moves down, as it is
// (`movedObjects`), so added lines never sit on the text that followed.

import { estimateBlockBox } from "./fontCss";
import { withMove } from "./moves";
import type { PageEdits, PageText, Rect } from "./types";

/** Room kept clear at the page's bottom edge, in points. */
const BOTTOM_MARGIN = 18;
/** How far over the edit's bottom edge something may start and still be under it. */
const TOL = 1;

/** Something on the page that can move down: its box, and how to move it. */
interface Thing {
  r: Rect;
  move(e: PageEdits, dy: number): PageEdits;
}

function things(text: PageText, edits: PageEdits, ignore: { paragraphId?: number; blocks?: Set<string> }): Thing[] {
  const removed = new Set(edits.removedObjects);
  const file = (indices: number[]) => (e: PageEdits, dy: number) => withMove(e, indices, 0, dy);
  const out: Thing[] = [];
  for (const p of text.paragraphs) {
    if (p.id !== ignore.paragraphId && !p.objectIndices.some((i) => removed.has(i))) out.push({ r: p.bounds, move: file(p.objectIndices) });
  }
  for (const l of text.loose) {
    if (!removed.has(l.objectIndex) && !l.rotated && !l.watermarkMark && !l.transparent) out.push({ r: l.bounds, move: file([l.objectIndex]) });
  }
  for (const im of text.images ?? []) if (!removed.has(im.objectIndex)) out.push({ r: im.bounds, move: file([im.objectIndex]) });
  for (const eq of text.equations ?? []) {
    if (!eq.objectIndices.some((i) => removed.has(i))) out.push({ r: eq.bounds, move: file(eq.objectIndices) });
  }
  for (const b of edits.blocks) {
    if (ignore.blocks?.has(b.id)) continue;
    out.push({
      r: estimateBlockBox(b),
      move: (e, dy) => ({ ...e, blocks: e.blocks.map((x) => (x.id === b.id ? { ...x, baseline: Math.round((x.baseline + dy) * 100) / 100 } : x)) }),
    });
  }
  for (const q of edits.equations ?? []) {
    out.push({
      r: { x: q.x, y: q.y, width: q.width * q.size, height: q.height * q.size },
      move: (e, dy) => ({ ...e, equations: (e.equations ?? []).map((x) => (x.id === q.id ? { ...x, y: Math.round((x.y + dy) * 100) / 100 } : x)) }),
    });
  }
  return out;
}

const overlapX = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width;

/**
 * The edits with what is under `place` (the edited text as it was: its left edge,
 * width and bottom) moved down by `dy`. What moves: everything that starts under
 * it and is over or under it across the page, and in turn everything under one of
 * those, so a column moves as one and the column beside it stays. `text` is the
 * page's text where it is now (`movedText`).
 *
 * Null when there is nothing under it, or when something would leave the page.
 */
export function pushDown(
  place: { x: number; width: number; bottom: number },
  dy: number,
  text: PageText,
  edits: PageEdits,
  ignore: { paragraphId?: number; blocks?: Set<string> } = {},
): PageEdits | null {
  const all = things(text, edits, ignore).filter((t) => t.r.y >= place.bottom - TOL);
  const span: Rect = { x: place.x, y: place.bottom, width: place.width, height: 0 };
  const moving = new Set<Thing>(all.filter((t) => overlapX(t.r, span)));
  // What is under something that moves, moves with it.
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of all) {
      if (moving.has(t)) continue;
      if ([...moving].some((m) => overlapX(t.r, m.r) && t.r.y >= m.r.y - TOL)) {
        moving.add(t);
        grew = true;
      }
    }
  }
  if (!moving.size || !(dy > 0)) return null;
  const lowest = Math.max(...[...moving].map((m) => m.r.y + m.r.height));
  if (lowest + dy > text.height - BOTTOM_MARGIN) return null;
  let out = edits;
  for (const m of moving) out = m.move(out, dy);
  return out;
}
