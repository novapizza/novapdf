import { describe, expect, it } from "vitest";

import { block, pageText, paragraph } from "../test/fixtures";
import { previewRegion, wantsPreview, withDraft } from "./preview";
import { EMPTY_EDITS } from "./types";

// The test canvas (src/test/setup.ts) measures every character as 0.5 em.

describe("wantsPreview", () => {
  const plain = { draft: block("d"), paragraph: paragraph(1), isNew: true };

  it("is for text whose saved look may differ from the typing box", () => {
    expect(wantsPreview(plain)).toBe(false);
    expect(wantsPreview({ ...plain, paragraph: paragraph(1, { mixedStyles: true }) })).toBe(true);
    expect(wantsPreview({ ...plain, draft: block("d", { text: "so $x^2$ is" }) })).toBe(true);
    expect(wantsPreview({ ...plain, font: { kept: false, missing: "é" } })).toBe(true);
    expect(wantsPreview({ ...plain, font: { kept: true, missing: "" } })).toBe(false);
    expect(wantsPreview({ ...plain, font: null, paragraph: null })).toBe(false);
  });
});

describe("withDraft", () => {
  const edits = { ...EMPTY_EDITS, removedObjects: [1], blocks: [block("a"), block("b")] };

  it("removes a paragraph's objects and adds its block", () => {
    const d = block("d", { text: "new" });
    const out = withDraft(edits, { draft: d, paragraph: paragraph(3, { objectIndices: [30, 31] }), isNew: true })!;
    expect(out.removedObjects).toEqual([1, 30, 31]);
    expect(out.blocks.map((b) => b.id)).toEqual(["a", "b", "d"]);
  });

  it("keeps the other cells of a row the file drew as one object, with the same ids each time", () => {
    const row = [paragraph(1, { objectIndices: [60], text: "Alpha" }), paragraph(2, { objectIndices: [60], text: "Beta" })];
    const e = { draft: block("d", { text: "Delta" }), paragraph: row[1], isNew: true };
    const text = pageText({ paragraphs: row });
    const out = withDraft(edits, e, text)!;
    expect(out.removedObjects).toEqual([1, 60]);
    expect(out.blocks.map((b) => [b.id, b.text])).toEqual([["a", "Hello"], ["b", "Hello"], ["d", "Delta"], ["kept-1", "Alpha"]]);
    expect(withDraft(edits, e, text)).toEqual(out);
  });

  it("adds a new text box, and replaces one that was there", () => {
    const d = block("d", { text: "new" });
    expect(withDraft(edits, { draft: d, paragraph: null, isNew: true })!.blocks.map((b) => b.id)).toEqual(["a", "b", "d"]);
    const b = block("b", { text: "changed" });
    const out = withDraft(edits, { draft: b, paragraph: null, isNew: false })!;
    expect(out.blocks.map((x) => x.text)).toEqual(["Hello", "changed"]);
    expect(out.removedObjects).toEqual([1]);
  });

  it("is nothing for a draft with no text", () => {
    expect(withDraft(edits, { draft: block("d", { text: "  \n" }), paragraph: paragraph(3), isNew: true })).toBeNull();
  });
});

describe("previewRegion", () => {
  it("is the draft's box with room around it", () => {
    // One line of 10 pt: 11.5 tall; 8 characters are 40 wide.
    const d = block("d", { x: 100, baseline: 200, size: 10, width: null, text: "abcdefgh" });
    const r = previewRegion({ draft: d, paragraph: null, isNew: true });
    expect(r.x).toBe(97);
    expect(r.y).toBeCloseTo(200 - 8.8 - 3);
    expect(r.width).toBe(46);
    expect(r.height).toBeCloseTo(17.5);
  });

  it("is as many lines tall and as wide as the worker measured", () => {
    const d = block("d", { x: 100, baseline: 200, size: 10, lineHeight: 1.2, width: null, text: "abcdefgh" });
    const r = previewRegion({ draft: d, paragraph: null, isNew: true, budget: { lines: 3, width: 60 } });
    expect(r.height).toBeCloseTo(2 * 12 + 11.5 + 6);
    expect(r.width).toBe(66);
    // Fewer lines than the box was estimated to have: the box's height stands.
    const tall = block("d", { size: 10, lineHeight: 1.2, width: null, text: "a\nb\nc" });
    expect(previewRegion({ draft: tall, paragraph: null, isNew: true, budget: { lines: null } }).height).toBeCloseTo(2 * 12 + 11.5 + 6);
  });

  it("grows to the side a cell grows to", () => {
    // A right-aligned cell 20 wide whose text was measured 50 wide: 30 more to the left
    // than the estimate of 40 has it… the estimate already grew by 20.
    const cell = block("d", { x: 100, size: 10, width: 20, noWrap: true, align: "right", text: "abcdefgh" });
    expect(previewRegion({ draft: cell, paragraph: null, isNew: true, budget: { lines: 1, width: 50 } })).toMatchObject({ x: 67, width: 56 });
    const mid = block("d", { x: 100, size: 10, width: 20, noWrap: true, align: "center", text: "abcdefgh" });
    expect(previewRegion({ draft: mid, paragraph: null, isNew: true, budget: { lines: 1, width: 50 } })).toMatchObject({ x: 82, width: 56 });
  });
});
