import { describe, expect, it } from "vitest";
import { EMPTY_EDITS, type PageEdits, editImages, editsAreEmpty, viewEdits, withoutReplacement } from "./types";

const replaced = (...pairs: [number, number][]): PageEdits => ({
  ...EMPTY_EDITS,
  replacedImages: pairs.map(([index, image]) => ({ index, image })),
});

describe("replaced pictures in the edits", () => {
  it("count as an edit", () => {
    expect(editsAreEmpty(replaced([1, 9]))).toBe(false);
    expect(editsAreEmpty({ ...EMPTY_EDITS, replacedImages: [] })).toBe(true);
  });

  it("stay in the page-view render, which draws them, also when fields are left out", () => {
    const e = { ...replaced([1, 9]), fields: [{ index: 0, text: "x" }] };
    expect(viewEdits(e)).toEqual({ ...EMPTY_EDITS, replacedImages: [{ index: 1, image: 9 }] });
    expect(viewEdits({ ...EMPTY_EDITS, fields: [{ index: 0, text: "x" }] })).toEqual(EMPTY_EDITS);
    const only = replaced([1, 9]);
    expect(viewEdits(only)).toBe(only);
  });

  it("withoutReplacement drops one picture's replacement, and the list when it empties", () => {
    const e = replaced([1, 9], [2, 10]);
    expect(withoutReplacement(e, 1).replacedImages).toEqual([{ index: 2, image: 10 }]);
    expect(withoutReplacement(replaced([1, 9]), 1)).toEqual(EMPTY_EDITS);
    expect("replacedImages" in withoutReplacement(replaced([1, 9]), 1)).toBe(false);
    expect(withoutReplacement(e, 5)).toBe(e);
    expect(withoutReplacement(EMPTY_EDITS, 1)).toBe(EMPTY_EDITS);
  });

  it("editImages lists the pictures used", () => {
    expect(editImages(replaced([1, 9], [2, 10]))).toEqual([9, 10]);
    expect(editImages(EMPTY_EDITS)).toEqual([]);
  });
});
