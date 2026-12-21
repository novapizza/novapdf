import { describe, expect, it } from "vitest";

import { block, pageText, paragraph } from "../test/fixtures";
import { newBlockId, paragraphDraft, sharing, takeParagraph } from "./paragraphs";
import { EMPTY_EDITS } from "./types";

describe("newBlockId", () => {
  it("is new each time, with the prefix asked for", () => {
    const a = newBlockId("para");
    expect(a.startsWith("para-")).toBe(true);
    expect(newBlockId("para")).not.toBe(a);
  });
});

describe("paragraphDraft", () => {
  it("starts as the paragraph, with its font and lines kept", () => {
    const lines = [{ start: 0, baseline: 100, objects: [10] }];
    const d = paragraphDraft(paragraph(1, { sourceObject: 10, lines, indent: 3.333 }), "x");
    expect(d).toMatchObject({ id: "x", x: 72, baseline: 100, text: "Paragraph text", width: 306, indent: 3.33 });
    expect(d.source).toEqual({ object: 10, font: d.font });
    expect(d.origin).toMatchObject({ text: "Paragraph text", lines, x: 72, width: 306 });
    expect(d.noWrap).toBeUndefined();
  });

  it("keeps a table cell's aligned edge, and leaves out what the paragraph has not", () => {
    const cell = paragraph(1, { wrap: false, align: "right", bounds: { x: 200, y: 90, width: 40.554, height: 12 } });
    const d = paragraphDraft(cell);
    expect(d).toMatchObject({ width: 40.55, noWrap: true });
    expect(d.id.startsWith("para-")).toBe(true);
    expect(d.source).toBeUndefined();
    expect(d.origin).toBeUndefined();
    expect(paragraphDraft(paragraph(1, { wrap: false })).width).toBeNull();
  });
});

// A table row the file drew as one object (60): three cells, as the worker cuts it.
const row = [
  paragraph(1, { objectIndices: [60], text: "Alpha", bounds: { x: 80, y: 90, width: 25, height: 10 } }),
  paragraph(2, { objectIndices: [60], text: "Beta", bounds: { x: 135, y: 90, width: 20, height: 10 } }),
  paragraph(3, { objectIndices: [60], text: "Gamma", bounds: { x: 186, y: 90, width: 30, height: 10 } }),
];

describe("sharing", () => {
  it("finds the other cells of a row drawn as one object", () => {
    const text = pageText({ paragraphs: [...row, paragraph(4)] });
    expect(sharing(row[1], text, EMPTY_EDITS).map((p) => p.id)).toEqual([1, 3]);
    expect(sharing(paragraph(4), text, EMPTY_EDITS)).toEqual([]);
  });

  it("follows paragraphs that share with those that share", () => {
    // 1 and 2 share object 60; 2 and 3 share object 70.
    const chain = [
      paragraph(1, { objectIndices: [60] }),
      paragraph(2, { objectIndices: [60, 70] }),
      paragraph(3, { objectIndices: [70] }),
    ];
    expect(sharing(chain[2], pageText({ paragraphs: chain }), EMPTY_EDITS).map((p) => p.id).sort()).toEqual([1, 2]);
  });

  it("leaves out paragraphs whose objects are already gone", () => {
    const text = pageText({ paragraphs: [...row, paragraph(5, { objectIndices: [60, 90] })] });
    expect(sharing(row[0], text, { ...EMPTY_EDITS, removedObjects: [90] }).map((p) => p.id)).toEqual([2, 3]);
  });
});

describe("takeParagraph", () => {
  const edits = { ...EMPTY_EDITS, removedObjects: [5], blocks: [block("a")] };
  const text = pageText({ paragraphs: [...row, paragraph(4)] });

  it("removes a paragraph's objects and puts its block in", () => {
    const d = block("d", { text: "new" });
    const out = takeParagraph(edits, paragraph(4), text, d);
    expect(out.removedObjects).toEqual([5, 40, 41]);
    expect(out.blocks.map((b) => b.id)).toEqual(["a", "d"]);
  });

  it("keeps the other cells of the row as blocks, unchanged", () => {
    const d = block("d", { text: "Delta" });
    const out = takeParagraph(edits, row[1], text, d, (q) => `kept-${q.id}`);
    expect(out.removedObjects).toEqual([5, 60]);
    expect(out.blocks.map((b) => [b.id, b.text, b.x])).toEqual([
      ["a", "Hello", 72],
      ["d", "Delta", 72],
      ["kept-1", "Alpha", 80],
      ["kept-3", "Gamma", 186],
    ]);
  });

  it("deletes a cell and keeps the rest", () => {
    const out = takeParagraph(EMPTY_EDITS, row[0], text, null);
    expect(out.removedObjects).toEqual([60]);
    expect(out.blocks.map((b) => b.text)).toEqual(["Beta", "Gamma"]);
    expect(new Set(out.blocks.map((b) => b.id)).size).toBe(2);
  });

  it("takes only the paragraph when the page's text is not loaded", () => {
    const out = takeParagraph(EMPTY_EDITS, row[0], undefined, null);
    expect(out).toEqual({ ...EMPTY_EDITS, removedObjects: [60], blocks: [] });
  });
});
