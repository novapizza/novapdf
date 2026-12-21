import { describe, expect, it } from "vitest";

import { paragraph, pageText } from "../test/fixtures";
import { moveOf, movedText, snapMove, withMove } from "./moves";
import { EMPTY_EDITS, type PageEdits, editsAreEmpty, viewEdits } from "./types";

const moved = (...m: [number[], number, number][]): PageEdits => ({
  ...EMPTY_EDITS,
  movedObjects: m.map(([indices, dx, dy]) => ({ indices, dx, dy })),
});

describe("withMove", () => {
  it("adds a move, and adds further drags to it", () => {
    const once = withMove(EMPTY_EDITS, [3, 4], 10, -5);
    expect(once).toEqual(moved([[3, 4], 10, -5]));
    expect(editsAreEmpty(once)).toBe(false);
    expect(withMove(once, [3, 4], 2.5, 5)).toEqual(moved([[3, 4], 12.5, 0]));
    expect(moveOf(once, 4)).toEqual({ dx: 10, dy: -5 });
    expect(moveOf(once, 9)).toEqual({ dx: 0, dy: 0 });
  });

  it("drops a move that ends where it started, and the list when it is empty", () => {
    const back = withMove(moved([[1], 10, 10]), [1], -10, -10);
    expect(back).toEqual(EMPTY_EDITS);
    expect("movedObjects" in back).toBe(false);
    // Another group's move stays.
    expect(withMove(moved([[1], 10, 10], [[2], 1, 1]), [1], -10, -10)).toEqual(moved([[2], 1, 1]));
  });

  it("keeps an object in one move only", () => {
    // 2 leaves its old group and moves on from where the new group's first object is.
    const e = withMove(moved([[1, 2], 10, 0]), [5, 2], 0, 4);
    expect(e).toEqual(moved([[1], 10, 0], [[5, 2], 0, 4]));
    expect(withMove(e, [], 1, 1)).toBe(e);
  });

  it("rounds to hundredths of a point", () => {
    expect(withMove(EMPTY_EDITS, [1], 0.123456, 1 / 3).movedObjects).toEqual([{ indices: [1], dx: 0.12, dy: 0.33 }]);
  });

  it("is part of what a page view renders", () => {
    const e = { ...moved([[1], 5, 5]), fields: [{ index: 0, text: "x" }] };
    expect(viewEdits(e)).toEqual(moved([[1], 5, 5]));
  });
});

describe("movedText", () => {
  const text = pageText({
    paragraphs: [
      paragraph(1, { objectIndices: [0, 1], bounds: { x: 10, y: 20, width: 100, height: 12 }, firstBaseline: 30 }),
      paragraph(2, { objectIndices: [2], bounds: { x: 10, y: 50, width: 100, height: 12 }, firstBaseline: 60 }),
    ],
    loose: [
      { objectIndex: 5, bounds: { x: 0, y: 0, width: 5, height: 5 }, text: "w", rotated: false, transparent: false, watermarkMark: false },
      { objectIndex: 6, bounds: { x: 1, y: 1, width: 5, height: 5 }, text: "v", rotated: false, transparent: false, watermarkMark: false },
    ],
    images: [
      { objectIndex: 7, bounds: { x: 200, y: 200, width: 50, height: 50 }, rotated: false },
      { objectIndex: 8, bounds: { x: 300, y: 200, width: 50, height: 50 }, rotated: false },
    ],
    equations: [
      { objectIndices: [9, 10], bounds: { x: 0, y: 300, width: 40, height: 20 }, latex: "x", size: 10, color: [0, 0, 0], baseline: 315 },
      { objectIndices: [11], bounds: { x: 0, y: 400, width: 40, height: 20 }, latex: "y", size: 10, color: [0, 0, 0] },
      { objectIndices: [12], bounds: { x: 0, y: 500, width: 40, height: 20 }, latex: "z", size: 10, color: [0, 0, 0] },
    ],
  });

  it("is the same text when nothing moved", () => {
    expect(movedText(text, EMPTY_EDITS)).toBe(text);
    expect(movedText(text, { ...EMPTY_EDITS, movedObjects: [] })).toBe(text);
  });

  it("shows what moved where it now is and leaves the rest", () => {
    const out = movedText(text, moved([[0, 1], 5, -3], [[5], 1, 1], [[7], 10, 20], [[9, 10], 2, 2], [[11], 0, 7]));
    expect(out.paragraphs[0].bounds).toEqual({ x: 15, y: 17, width: 100, height: 12 });
    expect(out.paragraphs[0].firstBaseline).toBe(27);
    expect(out.paragraphs[1]).toBe(text.paragraphs[1]);
    expect(out.loose[0].bounds).toEqual({ x: 1, y: 1, width: 5, height: 5 });
    expect(out.loose[1]).toBe(text.loose[1]);
    expect(out.images![0].bounds).toEqual({ x: 210, y: 220, width: 50, height: 50 });
    expect(out.images![1]).toBe(text.images![1]);
    expect(out.equations![0]).toMatchObject({ bounds: { x: 2, y: 302 }, baseline: 317 });
    expect(out.equations![1].bounds.y).toBe(407);
    expect(out.equations![1].baseline).toBeUndefined();
    expect(out.equations![2]).toBe(text.equations![2]);
  });

  it("copes with a reply that has no pictures or equations", () => {
    const old = pageText({ paragraphs: [paragraph(1, { objectIndices: [0] })] });
    delete old.images;
    delete old.equations;
    const out = movedText(old, moved([[0], 1, 1]));
    expect(out.images).toBeUndefined();
    expect(out.equations).toBeUndefined();
  });
});

describe("snapMove", () => {
  const box = { bounds: { x: 100, y: 100, width: 50, height: 10 }, baseline: 108 };
  const other = { bounds: { x: 200, y: 300, width: 80, height: 10 }, baseline: 308 };

  it("moves freely when nothing is near", () => {
    expect(snapMove(box, [other], 7, 9, 4)).toEqual({ dx: 7, dy: 9, guides: [], above: null, below: null });
  });

  it("takes another's left edge, centre or right edge", () => {
    // Left to left: 98 short of it, 2 more are given.
    const left = snapMove(box, [other], 98, 0, 4);
    expect(left.dx).toBe(100);
    expect(left.guides).toEqual([{ axis: "x", at: 200, from: 100, to: 310 }]);
    // Centre (125) to centre (240).
    expect(snapMove(box, [other], 113, 0, 4).dx).toBe(115);
    // Right (150) to right (280).
    expect(snapMove(box, [other], 132, 0, 4).dx).toBe(130);
    // The nearest of several wins: left to left is 1 away, right to left 3.
    const two = snapMove(box, [other, { bounds: { x: 253, y: 0, width: 10, height: 10 } }], 101, 0, 4);
    expect(two.dx).toBe(100);
  });

  it("puts text on another text's baseline, and boxes on edges", () => {
    const line = snapMove(box, [other], 0, 198, 4);
    expect(line.dy).toBe(200);
    expect(line.guides).toEqual([{ axis: "y", at: 308, from: 100, to: 280 }]);
    // A picture has no baseline: its top takes the other's bottom.
    const picture = { bounds: box.bounds };
    const edge = snapMove(picture, [other], 0, 209, 4);
    expect(edge.dy).toBe(210);
    expect(edge.guides[0].at).toBe(310);
    // Text next to a picture (no baseline there) uses edges too.
    expect(snapMove(box, [{ bounds: other.bounds }], 0, 199, 4).dy).toBe(200);
    expect(snapMove(box, [{ bounds: other.bounds, baseline: null }], 0, 199, 4).dy).toBe(200);
  });

  it("Shift keeps to one axis and Alt turns snapping off", () => {
    expect(snapMove(box, [other], 98, 30, 4, { straight: true })).toMatchObject({ dx: 100, dy: 0 });
    expect(snapMove(box, [other], 30, 198, 4, { straight: true })).toMatchObject({ dx: 0, dy: 200 });
    // The axis that is held does not snap: left is 2 from the other's left.
    const held = snapMove({ bounds: { ...box.bounds, x: 198 }, baseline: 108 }, [other], 0, 50, 4, { straight: true });
    expect(held).toMatchObject({ dx: 0, dy: 50, guides: [] });
    expect(snapMove(box, [other], 98, 198, 4, { free: true })).toMatchObject({ dx: 98, dy: 198, guides: [] });
  });

  it("measures the room to what is above and below", () => {
    const over = { bounds: { x: 90, y: 60, width: 100, height: 10 } };
    const under = { bounds: { x: 120, y: 150, width: 100, height: 10 } };
    const far = { bounds: { x: 120, y: 400, width: 100, height: 10 } };
    const aside = { bounds: { x: 500, y: 112, width: 10, height: 10 } };
    const s = snapMove(box, [far, over, under, aside], 0, 10.5, 0);
    // The box is now 110.5..120.5.
    expect(s.above).toBe(40.5);
    expect(s.below).toBe(29.5);
    // What it overlaps is neither above nor below.
    expect(snapMove(box, [{ bounds: { x: 100, y: 105, width: 10, height: 10 } }], 0, 0, 0)).toMatchObject({ above: null, below: null });
  });
});
