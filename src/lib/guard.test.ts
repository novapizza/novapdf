import { describe, expect, it } from "vitest";

import { block, pageText, paragraph } from "../test/fixtures";
import { fontNotice, lineRoom, roomLeft, roomRight, widthFix } from "./guard";
import { EMPTY_EDITS, type TextBlock } from "./types";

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

describe("roomLeft", () => {
  const cell = (id: number, x: number, y = 200) =>
    paragraph(id, { objectIndices: [id], bounds: { x, y, width: 40, height: 12 } });
  // A line that ends at 400.
  const row = { x: 400, top: 200, bottom: 212 };

  it("reaches the page's left margin when the row is empty", () => {
    expect(roomLeft(row, pageText(), EMPTY_EDITS)).toBe(382);
    expect(roomLeft({ ...row, x: 10 }, pageText(), EMPTY_EDITS)).toBe(0);
  });

  it("stops short of what ends before it on the row", () => {
    // Cells ending at 140 and 290; one on another row; one that starts after it.
    const text = pageText({ paragraphs: [cell(1, 100), cell(2, 250), cell(3, 300, 400), cell(4, 420), cell(5, 360)] });
    // 15 pt are kept after the 12 pt cell that ends at 290; its own paragraph does not count.
    expect(roomLeft(row, text, EMPTY_EDITS, { paragraphId: 5 })).toBe(95);
    expect(roomLeft(row, text, { ...EMPTY_EDITS, removedObjects: [2] }, { paragraphId: 5 })).toBe(245);
  });
});

describe("lineRoom", () => {
  const cell = (id: number, x: number, width = 40) => paragraph(id, { objectIndices: [id], bounds: { x, y: 200, width, height: 12 } });
  // Cells at 100–140, 300–340 and 500–540; the middle one is edited.
  const text = pageText({ paragraphs: [cell(1, 100), cell(2, 300), cell(3, 500)] });
  const place = { x: 300, y: 200, width: 40, height: 12 };
  const ignore = { paragraphId: 2 };
  const line = (extra: Partial<TextBlock>) => block("b", { x: 300, width: null, ...extra });

  it("is to the right of a left-aligned line", () => {
    expect(lineRoom(line({}), place, text, EMPTY_EDITS, ignore)).toBe(185);
  });

  it("is to the left of a right-aligned cell's end", () => {
    expect(lineRoom(line({ align: "right", width: 40, noWrap: true }), place, text, EMPTY_EDITS, ignore)).toBe(185);
  });

  it("is twice the nearer side's from a centred cell's middle", () => {
    // From 320: 165 to the right (500 − 15), 165 to the left (140 + 15).
    expect(lineRoom(line({ align: "center", width: 40, noWrap: true }), place, text, EMPTY_EDITS, ignore)).toBe(330);
    const near = pageText({ paragraphs: [cell(1, 100), cell(2, 300), cell(3, 360)] });
    expect(lineRoom(line({ align: "center", width: 40, noWrap: true }), place, near, EMPTY_EDITS, ignore)).toBe(50);
  });

  it("is never less than the line already has", () => {
    const tight = pageText({ paragraphs: [cell(1, 100), cell(2, 300), cell(3, 345)] });
    expect(lineRoom(line({}), place, tight, EMPTY_EDITS, ignore)).toBe(40);
  });

  it("is none for a line that wraps, or one with no edge to grow from", () => {
    expect(lineRoom(line({ width: 200 }), place, text, EMPTY_EDITS, ignore)).toBeNull();
    expect(lineRoom(line({ align: "right" }), place, text, EMPTY_EDITS, ignore)).toBeNull();
    expect(lineRoom(line({ align: "center" }), place, text, EMPTY_EDITS, ignore)).toBeNull();
    expect(lineRoom(line({ align: "justify", width: 40, noWrap: true }), place, text, EMPTY_EDITS, ignore)).toBeNull();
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
