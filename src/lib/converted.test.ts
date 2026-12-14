import { describe, expect, it } from "vitest";
import { baseName, convertedNotice, isWordFile, runsByKind } from "./converted";

describe("convertedNotice", () => {
  it("says the file was converted", () => {
    expect(convertedNotice("a.docx", [])).toEqual({
      message: "Converted a.docx from Word",
      detail: "The layout may differ a little from Word's",
      kind: "info",
    });
  });

  it("names the fonts that were replaced, as a warning", () => {
    const n = convertedNotice("a.docx", ["Calibri", "Cambria"]);
    expect(n.kind).toBe("warning");
    expect(n.detail).toMatch(/were replaced: Calibri, Cambria$/);
  });
});

describe("isWordFile and baseName", () => {
  it("tells Word files by name, in any case", () => {
    expect(isWordFile("a.docx")).toBe(true);
    expect(isWordFile("C:\\x\\B.DOCX")).toBe(true);
    expect(isWordFile("a.doc")).toBe(false);
    expect(isWordFile("a.docx.pdf")).toBe(false);
  });

  it("takes the name from either kind of path", () => {
    expect(baseName("C:\\Users\\me\\plan.docx")).toBe("plan.docx");
    expect(baseName("/home/me/plan.docx")).toBe("plan.docx");
    expect(baseName("plan.docx")).toBe("plan.docx");
  });
});

describe("runsByKind", () => {
  it("groups neighbouring files of one kind, in order", () => {
    const runs = runsByKind(["a.pdf", "b.docx", "c.docx", "d.pdf"], isWordFile);
    expect(runs).toEqual([
      { word: false, paths: ["a.pdf"] },
      { word: true, paths: ["b.docx", "c.docx"] },
      { word: false, paths: ["d.pdf"] },
    ]);
    expect(runsByKind([], isWordFile)).toEqual([]);
  });
});
