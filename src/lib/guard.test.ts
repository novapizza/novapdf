import { describe, expect, it } from "vitest";

import { block, pageText, paragraph } from "../test/fixtures";
import { fontNotice, roomRight, widthFix } from "./guard";
import { EMPTY_EDITS } from "./types";

describe("roomRight", () => {
  const row = { x: 100, top: 200, bottom: 212 };
  const cell = (id: number, x: number, y = 200) =>
    paragraph(id, { objectIndices: [id], bounds: { x, y, width: 40, height: 12 } });

  it("reaches the page's right margin when the row is empty", () => {
    expect(roomRight(row, pageText(), EMPTY_EDITS)).toBe(612 - 18 - 100);
    // Never less than nothing.
    expect(roomRight({ ...row, x: 700 }, pageText(), EMPTY_EDITS)).toBe(0);
  });

  it("stops short of the next thing on the row, by enough that text stays a line of its own", () => {
    const text = pageText({
      paragraphs: [cell(1, 100), cell(2, 300), cell(3, 180), cell(4, 150, 400), cell(5, 20)],
      loose: [
        { objectIndex: 50, bounds: { x: 170, y: 200, width: 5, height: 5 }, text: "x", rotated: false, transparent: false, watermarkMark: false },
        { objectIndex: 51, bounds: { x: 110, y: 0, width: 500, height: 700 }, text: "DRAFT", rotated: true, transparent: false, watermarkMark: false },
        { objectIndex: 52, bounds: { x: 110, y: 0, width: 500, height: 700 }, text: "DRAFT", rotated: false, transparent: true, watermarkMark: false },
        { objectIndex: 53, bounds: { x: 110, y: 0, width: 500, height: 700 }, text: "DRAFT", rotated: false, transparent: false, watermarkMark: true },
      ],
    });
    // Its own paragraph does not count, nor another row, nor what is left of it, nor watermarks.
    // The loose text at 170 is 5 pt tall: 1.25 of those are kept before it.
    expect(roomRight(row, text, EMPTY_EDITS, { paragraphId: 1 })).toBe(63.75);
    // Then the 12 pt cell at 180: 15 pt before it.
    expect(roomRight(row, text, { ...EMPTY_EDITS, removedObjects: [50] }, { paragraphId: 1 })).toBe(65);
    // Removed things are not in the way.
    expect(roomRight(row, text, { ...EMPTY_EDITS, removedObjects: [50, 3] }, { paragraphId: 1 })).toBe(185);
    // Tiny text still keeps a gap of five points.
    const tiny = pageText({ paragraphs: [{ ...cell(2, 300), size: 1 }] });
    expect(roomRight(row, tiny, EMPTY_EDITS)).toBe(195);
  });

  it("counts pictures, equations and text boxes beside it, not what it is drawn over", () => {
    const text = pageText({
      images: [
        { objectIndex: 7, bounds: { x: 0, y: 0, width: 612, height: 792 }, rotated: false }, // a background
        { objectIndex: 8, bounds: { x: 400, y: 190, width: 50, height: 50 }, rotated: false },
      ],
      equations: [{ objectIndices: [9], bounds: { x: 350, y: 205, width: 30, height: 20 }, latex: "x", size: 10, color: [0, 0, 0] }],
    });
    expect(roomRight(row, text, EMPTY_EDITS)).toBe(249);
    expect(roomRight(row, text, { ...EMPTY_EDITS, removedObjects: [9] })).toBe(299);
    expect(roomRight(row, text, { ...EMPTY_EDITS, removedObjects: [8, 9] })).toBe(494);
    const edits = { ...EMPTY_EDITS, blocks: [block("a", { x: 250, baseline: 210 }), block("self", { x: 200, baseline: 210 })] };
    expect(roomRight(row, text, edits, { blocks: new Set(["self"]) })).toBe(135);
    expect(roomRight(row, text, edits)).toBe(85);
  });
});

describe("widthFix", () => {
  const d = block("b", { size: 12 });

  it("offers nothing when the text fits or there is no room at all", () => {
    expect(widthFix(d, 100, 100)).toBeNull();
    expect(widthFix(d, 90, 100)).toBeNull();
    expect(widthFix(d, 100, 0)).toBeNull();
  });

  it("narrows text that is a little too wide", () => {
    expect(widthFix(d, 105, 100)).toEqual({ label: "Tighten to fit", change: { hScale: 0.952 } });
    // From the narrowing it already has.
    expect(widthFix({ ...d, hScale: 0.95 }, 103, 100)).toEqual({ label: "Tighten to fit", change: { hScale: 0.922 } });
  });

  it("makes wider text smaller, to a tenth of a point", () => {
    expect(widthFix(d, 150, 100)).toEqual({ label: "Shrink to 8 pt", change: { size: 8 } });
    expect(widthFix(d, 130, 100)).toEqual({ label: "Shrink to 9.2 pt", change: { size: 9.2 } });
  });

  it("never offers less than half the size, or tiny text", () => {
    expect(widthFix(d, 250, 100)).toBeNull();
    expect(widthFix({ ...d, size: 4 }, 6, 4)).toBeNull();
  });
});

describe("fontNotice", () => {
  const font = { family: "Garamond", bold: false, italic: false };
  const d = block("b", { font, source: { object: 3, font } });

  it("says nothing when the font was kept, not asked for, or changed on purpose", () => {
    expect(fontNotice(d, { kept: true, missing: "" })).toBeNull();
    expect(fontNotice(d, null)).toBeNull();
    expect(fontNotice(d, undefined)).toBeNull();
    expect(fontNotice(block("b", { font }), { kept: false, missing: "é" })).toBeNull();
    for (const other of [{ ...font, family: "Arial" }, { ...font, bold: true }, { ...font, italic: true }]) {
      expect(fontNotice({ ...d, font: other }, { kept: false, missing: "" })).toBeNull();
    }
  });

  it("names the characters the file's font lacks, and the font used", () => {
    expect(fontNotice(d, { kept: false, missing: "éß" })).toBe("The file's font has no “é” “ß”: drawn in Garamond");
    expect(fontNotice(d, { kept: false, missing: "" })).toBe("The file's font can't write this text: drawn in Garamond");
  });
});
