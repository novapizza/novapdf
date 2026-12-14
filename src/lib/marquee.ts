import type { Point, Rect } from "./types";

/* Organize's selection rectangle (Nova › Selection rectangle): like Finder,
   it replaces the selection with what it touches, Shift adds, Cmd flips. */

export type MarqueeMode = "replace" | "add" | "flip";

/** The rectangle between two corners, in either order. */
export function marqueeRect(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** The cards the rectangle touches (touching an edge counts). */
export function hitIds(rect: Rect, cards: { id: string; rect: Rect }[]): Set<string> {
  const hit = new Set<string>();
  for (const c of cards) {
    const r = c.rect;
    if (r.x <= rect.x + rect.width && rect.x <= r.x + r.width && r.y <= rect.y + rect.height && rect.y <= r.y + r.height)
      hit.add(c.id);
  }
  return hit;
}

/** The selection while dragging: `base` is the selection when the drag began. */
export function applyMarquee(base: Set<string>, hit: Set<string>, mode: MarqueeMode): Set<string> {
  if (mode === "replace") return new Set(hit);
  const out = new Set(base);
  for (const id of hit) {
    if (mode === "flip" && base.has(id)) out.delete(id);
    else out.add(id);
  }
  return out;
}
