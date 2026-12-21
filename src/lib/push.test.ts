import { describe, expect, it } from "vitest";

import { block, pageText, paragraph } from "../test/fixtures";
import { pushDown } from "./push";
import { EMPTY_EDITS, type Equation, type PageEdits } from "./types";

const para = (id: number, x: number, y: number, width = 200, height = 30) =>
  paragraph(id, { objectIndices: [id * 10, id * 10 + 1], bounds: { x, y, width, height }, firstBaseline: y + 10 });

// The edited paragraph was at 72–272 across, ending at y 130.
const place = { x: 72, width: 200, bottom: 130 };

describe("pushDown", () => {
  it("moves what is under the edit down, and leaves what is beside or above it", () => {
    const text = pageText({
      paragraphs: [para(1, 72, 100), para(2, 72, 140), para(3, 72, 200), para(4, 320, 140), para(5, 72, 40)],
    });
    const out = pushDown(place, 28, text, EMPTY_EDITS, { paragraphId: 1 })!;
    // Paragraphs 2 and 3 are under it; 4 is the next column; 5 is above.
    expect(out.movedObjects).toEqual([
      { indices: [20, 21], dx: 0, dy: 28 },
      { indices: [30, 31], dx: 0, dy: 28 },
    ]);
    expect(out.removedObjects).toEqual([]);
  });

  it("takes along what is under something that moves: a figure across two columns", () => {
    const text = pageText({
      paragraphs: [para(1, 72, 100), para(2, 320, 100), para(3, 320, 300)],
      images: [{ objectIndex: 7, bounds: { x: 72, y: 200, width: 448, height: 80 }, rotated: false }],
    });
    const out = pushDown(place, 14, text, EMPTY_EDITS, { paragraphId: 1 })!;
    // The figure is under the edit; the paragraph under the figure goes with it.
    // The paragraph beside the edit, above the figure, stays.
    expect(out.movedObjects).toEqual([
      { indices: [7], dx: 0, dy: 14 },
      { indices: [30, 31], dx: 0, dy: 14 },
    ]);
  });

  it("moves loose text, equations, text boxes and equations added in the app", () => {
    const eq: Equation = { id: "q", latex: "x", x: 80, y: 400, size: 10, color: [0, 0, 0], width: 4, height: 2, cmds: [] };
    const text = pageText({
      paragraphs: [para(1, 72, 100)],
      loose: [
        { objectIndex: 50, bounds: { x: 80, y: 150, width: 20, height: 10 }, text: "x", rotated: false, transparent: false, watermarkMark: false },
        { objectIndex: 51, bounds: { x: 0, y: 0, width: 600, height: 780 }, text: "DRAFT", rotated: true, transparent: false, watermarkMark: false },
        { objectIndex: 52, bounds: { x: 80, y: 160, width: 20, height: 10 }, text: "w", rotated: false, transparent: false, watermarkMark: true },
        { objectIndex: 53, bounds: { x: 80, y: 170, width: 20, height: 10 }, text: "t", rotated: false, transparent: true, watermarkMark: false },
      ],
      equations: [{ objectIndices: [60, 61], bounds: { x: 80, y: 300, width: 40, height: 20 }, latex: "y", size: 10, color: [0, 0, 0] }],
    });
    const edits: PageEdits = {
      ...EMPTY_EDITS,
      blocks: [block("under", { x: 80, baseline: 500 }), block("beside", { x: 400, baseline: 500 }), block("self", { x: 80, baseline: 110 })],
      equations: [eq, { ...eq, id: "far", x: 500 }],
    };
    const out = pushDown(place, 20, text, edits, { paragraphId: 1, blocks: new Set(["self"]) })!;
    expect(out.movedObjects).toEqual([
      { indices: [50], dx: 0, dy: 20 },
      { indices: [60, 61], dx: 0, dy: 20 },
    ]);
    expect(out.blocks.map((b) => [b.id, b.baseline])).toEqual([["under", 520], ["beside", 500], ["self", 110]]);
    expect(out.equations!.map((q) => [q.id, q.y])).toEqual([["q", 420], ["far", 400]]);
  });

  it("leaves out what the edits removed", () => {
    const text = pageText({
      paragraphs: [para(1, 72, 100), para(2, 72, 140)],
      images: [{ objectIndex: 7, bounds: { x: 72, y: 200, width: 100, height: 50 }, rotated: false }],
      loose: [{ objectIndex: 50, bounds: { x: 80, y: 300, width: 20, height: 10 }, text: "x", rotated: false, transparent: false, watermarkMark: false }],
      equations: [{ objectIndices: [60], bounds: { x: 80, y: 400, width: 40, height: 20 }, latex: "y", size: 10, color: [0, 0, 0] }],
    });
    const edits = { ...EMPTY_EDITS, removedObjects: [20, 7, 50, 60] };
    expect(pushDown(place, 20, text, edits, { paragraphId: 1 })).toBeNull();
  });

  it("is nothing when there is nothing under it, no distance, or no room on the page", () => {
    const alone = pageText({ paragraphs: [para(1, 72, 100)] });
    expect(pushDown(place, 20, alone, EMPTY_EDITS, { paragraphId: 1 })).toBeNull();
    const text = pageText({ paragraphs: [para(1, 72, 100), para(2, 72, 700)] });
    expect(pushDown(place, 0, text, EMPTY_EDITS, { paragraphId: 1 })).toBeNull();
    // Paragraph 2 ends at 730; the page keeps 18 pt clear above 792.
    expect(pushDown(place, 44, text, EMPTY_EDITS, { paragraphId: 1 })).not.toBeNull();
    expect(pushDown(place, 45, text, EMPTY_EDITS, { paragraphId: 1 })).toBeNull();
  });

  it("adds to a move something already has", () => {
    const text = pageText({ paragraphs: [para(1, 72, 100), para(2, 72, 140)] });
    const edits = { ...EMPTY_EDITS, movedObjects: [{ indices: [20, 21], dx: 5, dy: 10 }] };
    expect(pushDown(place, 14, text, edits, { paragraphId: 1 })!.movedObjects).toEqual([{ indices: [20, 21], dx: 5, dy: 24 }]);
  });
});
