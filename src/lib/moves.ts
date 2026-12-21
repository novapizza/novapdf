// Objects of a page moved as they are (`PageEdits.movedObjects`): the worker moves
// the original text, pictures and shapes without drawing them again. This file
// keeps the list of moves, shows the page's text where it now is, and snaps a drag
// to what is around it.

import type { ObjectMove, PageEdits, PageText, Rect } from "./types";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** How far the object at `index` has been moved (the first move that names it). */
export function moveOf(edits: PageEdits, index: number): { dx: number; dy: number } {
  const m = edits.movedObjects?.find((x) => x.indices.includes(index));
  return m ? { dx: m.dx, dy: m.dy } : { dx: 0, dy: 0 };
}

/**
 * The edits with the objects `indices` moved by a further (dx, dy). The objects move
 * as one group from where the first of them is now; an object is only ever in one
 * move, and a group back where it started is no move at all.
 */
export function withMove(edits: PageEdits, indices: number[], dx: number, dy: number): PageEdits {
  if (!indices.length) return edits;
  const from = moveOf(edits, indices[0]);
  const total = { dx: round2(from.dx + dx), dy: round2(from.dy + dy) };
  const group = new Set(indices);
  const moves: ObjectMove[] = (edits.movedObjects ?? [])
    .map((m) => ({ ...m, indices: m.indices.filter((i) => !group.has(i)) }))
    .filter((m) => m.indices.length);
  if (total.dx !== 0 || total.dy !== 0) moves.push({ indices: [...indices], ...total });
  const { movedObjects: _, ...rest } = edits;
  return moves.length ? { ...rest, movedObjects: moves } : rest;
}

function shifted(r: Rect, by: { dx: number; dy: number }): Rect {
  return { ...r, x: r.x + by.dx, y: r.y + by.dy };
}

/** The page's text, pictures and equations where the moves put them. */
export function movedText(text: PageText, edits: PageEdits): PageText {
  if (!edits.movedObjects?.length) return text;
  const still = (by: { dx: number; dy: number }) => by.dx === 0 && by.dy === 0;
  return {
    ...text,
    paragraphs: text.paragraphs.map((p) => {
      const by = moveOf(edits, p.objectIndices[0]);
      return still(by) ? p : { ...p, bounds: shifted(p.bounds, by), firstBaseline: p.firstBaseline + by.dy };
    }),
    loose: text.loose.map((l) => {
      const by = moveOf(edits, l.objectIndex);
      return still(by) ? l : { ...l, bounds: shifted(l.bounds, by) };
    }),
    ...(text.images
      ? {
          images: text.images.map((im) => {
            const by = moveOf(edits, im.objectIndex);
            return still(by) ? im : { ...im, bounds: shifted(im.bounds, by) };
          }),
        }
      : {}),
    ...(text.equations
      ? {
          equations: text.equations.map((eq) => {
            const by = moveOf(edits, eq.objectIndices[0]);
            if (still(by)) return eq;
            return { ...eq, bounds: shifted(eq.bounds, by), ...(eq.baseline != null ? { baseline: eq.baseline + by.dy } : {}) };
          }),
        }
      : {}),
  };
}

/** Something a drag can line up with: its box, and its first baseline if it is text. */
export interface SnapTarget {
  bounds: Rect;
  baseline?: number | null;
}

/** A line drawn where the dragged box lines up with another: across the page at
 *  `at` on its axis ("x": a vertical line at x = at), from `from` to `to` on the other. */
export interface Guide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}

export interface Snapped {
  dx: number;
  dy: number;
  guides: Guide[];
  /** Room to the nearest thing above and below that the box is over or under, in
   *  points; null when there is none (or they overlap). */
  above: number | null;
  below: number | null;
}

/**
 * A drag of `box` by (dx, dy), in points, lined up with what is around it. Within
 * `tolerance` its left edge, centre or right edge takes another's, and its baseline
 * (or top and bottom) another's. `straight` keeps the drag to the axis it has gone
 * furthest on; `free` turns the lining up off.
 */
export function snapMove(
  box: SnapTarget,
  others: SnapTarget[],
  dx: number,
  dy: number,
  tolerance: number,
  opts: { straight?: boolean; free?: boolean } = {},
): Snapped {
  if (opts.straight) {
    if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
    else dx = 0;
  }
  const guides: Guide[] = [];
  const b = box.bounds;
  if (!opts.free) {
    // The nearest alignment on each axis: [distance to it, where it is, the other box].
    type Hit = { by: number; at: number; other: Rect };
    const nearest = (mine: number[], theirs: (o: SnapTarget) => (number | null | undefined)[]): Hit | null => {
      let best: Hit | null = null;
      for (const o of others) {
        for (const t of theirs(o)) {
          if (t == null) continue;
          for (const m of mine) {
            const by = t - m;
            if (Math.abs(by) <= tolerance && (!best || Math.abs(by) < Math.abs(best.by))) best = { by, at: t, other: o.bounds };
          }
        }
      }
      return best;
    };
    const lockX = opts.straight && dx === 0;
    const lockY = opts.straight && dy === 0;
    if (!lockX) {
      const x = b.x + dx;
      const hit = nearest([x, x + b.width / 2, x + b.width], (o) => [o.bounds.x, o.bounds.x + o.bounds.width / 2, o.bounds.x + o.bounds.width]);
      if (hit) {
        dx += hit.by;
        const y = b.y + dy;
        guides.push({ axis: "x", at: hit.at, from: Math.min(y, hit.other.y), to: Math.max(y + b.height, hit.other.y + hit.other.height) });
      }
    }
    if (!lockY) {
      const y = b.y + dy;
      // Text lines up by its baseline with other text; boxes by their edges.
      const hit =
        (box.baseline != null ? nearest([box.baseline + dy], (o) => [o.baseline]) : null) ??
        nearest([y, y + b.height], (o) => [o.bounds.y, o.bounds.y + o.bounds.height]);
      if (hit) {
        dy += hit.by;
        const x = b.x + dx;
        guides.push({ axis: "y", at: hit.at, from: Math.min(x, hit.other.x), to: Math.max(x + b.width, hit.other.x + hit.other.width) });
      }
    }
  }
  dx = round2(dx);
  dy = round2(dy);
  const x0 = b.x + dx;
  const x1 = x0 + b.width;
  const top = b.y + dy;
  const bottom = top + b.height;
  let above: number | null = null;
  let below: number | null = null;
  for (const o of others) {
    const r = o.bounds;
    if (r.x >= x1 || r.x + r.width <= x0) continue;
    const over = top - (r.y + r.height);
    const under = r.y - bottom;
    if (over >= 0 && (above == null || over < above)) above = over;
    if (under >= 0 && (below == null || under < below)) below = under;
  }
  return { dx, dy, guides, above: above == null ? null : round2(above), below: below == null ? null : round2(below) };
}
