import { describe, expect, it } from "vitest";
import { loadPageText, shownPageText } from "./pageText";
import { tauriMock } from "../test/tauri";
import { pageText, paragraph } from "../test/fixtures";
import { EMPTY_EDITS } from "./types";

// The cache is module state, so each test uses its own doc ids.

describe("loadPageText", () => {
  it("extracts once per page and serves repeats from the cache", async () => {
    tauriMock.handle("extract_page", () => pageText());
    const a = loadPageText(100, 0);
    const b = loadPageText(100, 0);
    expect(b).toBe(a);
    await a;
    await loadPageText(100, 1);
    expect(tauriMock.calls("extract_page")).toEqual([
      { docId: 100, pageIndex: 0 },
      { docId: 100, pageIndex: 1 },
    ]);
  });

  it("forgets failures so the next call retries", async () => {
    let fail = true;
    tauriMock.handle("extract_page", () => {
      if (fail) throw new Error("worker crashed");
      return pageText();
    });
    await expect(loadPageText(200, 0)).rejects.toThrow("worker crashed");
    fail = false;
    await expect(loadPageText(200, 0)).resolves.toEqual(pageText());
    expect(tauriMock.calls("extract_page")).toHaveLength(2);
  });

  it("serves a page that has arrived as it is shown, without asking for it", async () => {
    const p = paragraph(1, { objectIndices: [10], bounds: { x: 72, y: 90, width: 100, height: 10 } });
    tauriMock.handle("extract_page", () => pageText({ paragraphs: [p] }));
    expect(shownPageText(400, 0, EMPTY_EDITS)).toBeUndefined();
    const loading = loadPageText(400, 0);
    expect(shownPageText(400, 0, EMPTY_EDITS)).toBeUndefined();
    await loading;
    expect(shownPageText(400, 0, EMPTY_EDITS)?.paragraphs[0].bounds.x).toBe(72);
    // What a move moved is where it went.
    const moved = { ...EMPTY_EDITS, movedObjects: [{ indices: [10], dx: 5, dy: 0 }] };
    expect(shownPageText(400, 0, moved)?.paragraphs[0].bounds.x).toBe(77);
    expect(tauriMock.calls("extract_page")).toHaveLength(1);
  });

  it("forgets the text of pages it evicts", async () => {
    tauriMock.handle("extract_page", () => pageText());
    await loadPageText(500, 0);
    expect(shownPageText(500, 0, EMPTY_EDITS)).toBeDefined();
    for (let i = 1; i <= 500; i++) loadPageText(500, i);
    expect(shownPageText(500, 0, EMPTY_EDITS)).toBeUndefined();
  });

  it("evicts the least recently used entry beyond 500 pages", async () => {
    tauriMock.handle("extract_page", () => pageText());
    await loadPageText(300, 0);
    for (let i = 1; i <= 499; i++) loadPageText(300, i);
    loadPageText(300, 0); // touch: now most recent
    loadPageText(300, 500); // evicts page 1, not page 0
    tauriMock.invoke.mockClear();
    loadPageText(300, 0);
    expect(tauriMock.calls("extract_page")).toEqual([]);
    loadPageText(300, 1);
    expect(tauriMock.calls("extract_page")).toEqual([{ docId: 300, pageIndex: 1 }]);
  });
});
