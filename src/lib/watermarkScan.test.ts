import { describe, expect, it } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  WM_SCAN_CHUNK,
  clearWatermarkScans,
  confirmCandidates,
  doneScans,
  dropWatermarkScan,
  emptyScan,
  ensureWatermarkScan,
  pendingCount,
  pendingWatermarks,
  textRemovals,
  scanWatermarks,
  useWatermarkScans,
  viewScans,
  watermarkRemovals,
  type ScanResult,
  type ScanState,
} from "./watermarkScan";
import type { PageWatermarks, WatermarkCandidate, WatermarkScan } from "./types";
import { EMPTY_EDITS } from "./types";
import { tauriMock } from "../test/tauri";
import { page } from "../test/fixtures";

const scanOf = (extra: Partial<WatermarkScan> = {}): WatermarkScan => ({ ...emptyScan(), ...extra });

describe("scanWatermarks", () => {
  it("asks for the pages a chunk at a time and adds the chunks up", async () => {
    tauriMock.handle("find_watermarks", (a) =>
      scanOf({
        pages: [{ pageIndex: a.first as number, objects: [1], text: [2], annots: [3] }],
        markedObjects: 1,
        annotations: 1,
        matchingText: 1,
      }),
    );
    const scan = await scanWatermarks(4, WM_SCAN_CHUNK * 2 + 5, "DRAFT");
    expect(tauriMock.calls("find_watermarks")).toEqual([
      { docId: 4, text: "DRAFT", first: 0, count: WM_SCAN_CHUNK },
      { docId: 4, text: "DRAFT", first: WM_SCAN_CHUNK, count: WM_SCAN_CHUNK },
      { docId: 4, text: "DRAFT", first: WM_SCAN_CHUNK * 2, count: 5 },
    ]);
    expect(scan!.pages.map((p) => p.pageIndex)).toEqual([0, WM_SCAN_CHUNK, WM_SCAN_CHUNK * 2]);
    expect([scan!.markedObjects, scan!.annotations, scan!.matchingText]).toEqual([3, 3, 3]);
  });

  it("stops between chunks once aborted, and resolves null", async () => {
    const ctl = new AbortController();
    tauriMock.handle("find_watermarks", () => {
      ctl.abort();
      return scanOf();
    });
    expect(await scanWatermarks(1, WM_SCAN_CHUNK * 3, null, ctl.signal)).toBeNull();
    expect(tauriMock.calls("find_watermarks")).toHaveLength(1);
    expect(await scanWatermarks(1, 10, null, ctl.signal)).toBeNull();
    expect(tauriMock.calls("find_watermarks")).toHaveLength(1);
    // Aborted during the last chunk: still null.
    const late = new AbortController();
    tauriMock.handle("find_watermarks", () => {
      late.abort();
      return scanOf();
    });
    expect(await scanWatermarks(1, 10, null, late.signal)).toBeNull();
  });
});

describe("confirmCandidates", () => {
  const c = (object: number, key: string, lone = false): WatermarkCandidate => ({ object, key, lone });
  const at = (pageIndex: number, candidates?: WatermarkCandidate[], more: Partial<PageWatermarks> = {}): PageWatermarks => ({
    pageIndex,
    objects: [],
    text: [],
    annots: [],
    candidates,
    ...more,
  });

  it("keeps text that is a candidate on two pages or more, and drops pages left empty", () => {
    const scan = scanOf({
      pages: [
        at(0, [c(0, "draft"), c(3, "title")]),
        at(1, [c(5, "other")], { objects: [2] }),
        at(7, [c(1, "draft")]),
        at(9),
      ],
    });
    expect(confirmCandidates(scan, 10).pages).toEqual([
      at(0, [c(0, "draft")]),
      at(1, [], { objects: [2] }),
      at(7, [c(1, "draft")]),
    ]);
  });

  it("two candidates with the same text on one page are still one page", () => {
    expect(confirmCandidates(scanOf({ pages: [at(0, [c(0, "x"), c(1, "x")])] }), 3).pages).toEqual([]);
  });

  it("in a one-page document, a candidate that covers the page counts alone", () => {
    const scan = scanOf({ pages: [at(0, [c(0, "big", true), c(1, "small")])] });
    expect(confirmCandidates(scan, 1).pages).toEqual([at(0, [c(0, "big", true)])]);
    expect(confirmCandidates(scan, 2).pages).toEqual([]);
  });

  it("scanWatermarks groups candidates over all its chunks", async () => {
    tauriMock.handle("find_watermarks", (a) => scanOf({ pages: [at(a.first as number, [c(0, "draft")])] }));
    const scan = await scanWatermarks(1, WM_SCAN_CHUNK + 1, null);
    expect(scan!.pages.map((p) => p.pageIndex)).toEqual([0, WM_SCAN_CHUNK]);
    tauriMock.handle("find_watermarks", () => scanOf({ pages: [at(0, [c(0, "draft")])] }));
    expect((await scanWatermarks(1, 3, null))!.pages).toEqual([]);
  });
});

describe("the shared plain scan", () => {
  it("scans a document once, shares the result, and re-renders its users", async () => {
    tauriMock.handle("find_watermarks", () => scanOf({ markedObjects: 2 }));
    const { result } = renderHook(() => useWatermarkScans());
    expect(result.current.size).toBe(0);
    act(() => ensureWatermarkScan(1, 3));
    expect(result.current.get(1)).toEqual({ status: "scanning" });
    act(() => ensureWatermarkScan(1, 3));
    await waitFor(() => expect(result.current.get(1)?.status).toBe("done"));
    expect(result.current.get(1)).toEqual({ status: "done", scan: expect.objectContaining({ markedObjects: 2 }) });
    ensureWatermarkScan(1, 3);
    expect(tauriMock.calls("find_watermarks")).toEqual([{ docId: 1, text: null, first: 0, count: 3 }]);
  });

  it("keeps the error, and scans again once dropped", async () => {
    tauriMock.handle("find_watermarks", () => {
      throw "Document is not open";
    });
    const { result } = renderHook(() => useWatermarkScans());
    act(() => ensureWatermarkScan(2, 1));
    await waitFor(() => expect(result.current.get(2)).toEqual({ status: "error", error: "Document is not open" }));
    tauriMock.handle("find_watermarks", () => scanOf());
    act(() => dropWatermarkScan(2));
    expect(result.current.has(2)).toBe(false);
    act(() => ensureWatermarkScan(2, 1));
    await waitFor(() => expect(result.current.get(2)?.status).toBe("done"));
  });

  it("dropping a running scan stops it and ignores what it returns, result or error", async () => {
    let finish: (v: WatermarkScan) => void = () => {};
    let fail: (e: unknown) => void = () => {};
    tauriMock.handle("find_watermarks", (a) =>
      new Promise((res, rej) => (a.docId === 1 ? (finish = res) : (fail = rej))),
    );
    const { result } = renderHook(() => useWatermarkScans());
    act(() => {
      ensureWatermarkScan(1, WM_SCAN_CHUNK * 2);
      ensureWatermarkScan(2, 1);
    });
    act(() => {
      dropWatermarkScan(1);
      dropWatermarkScan(2);
    });
    await act(async () => {
      finish(scanOf({ markedObjects: 1 }));
      fail("This document has been closed.");
    });
    expect(result.current.size).toBe(0);
    // The rest of document 1 is never asked for.
    expect(tauriMock.calls("find_watermarks").filter((c) => c.docId === 1)).toHaveLength(1);
    // Dropping what was never scanned changes nothing.
    const before = result.current;
    act(() => dropWatermarkScan(9));
    expect(result.current).toBe(before);
  });

  it("clearWatermarkScans forgets everything and stops what runs", async () => {
    let calls = 0;
    tauriMock.handle("find_watermarks", () => (calls++, scanOf()));
    ensureWatermarkScan(1, WM_SCAN_CHUNK * 2);
    clearWatermarkScans();
    const { result } = renderHook(() => useWatermarkScans());
    expect(result.current.size).toBe(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    expect(result.current.size).toBe(0);
  });
});

describe("doneScans and viewScans", () => {
  const a = scanOf({ markedObjects: 1 });
  const all = new Map<number, ScanState>([
    [1, { status: "done", scan: a }],
    [2, { status: "scanning" }],
    [3, { status: "error", error: "bad" }],
  ]);

  it("doneScans keeps the finished ones", () => {
    expect(doneScans(all, [1, 2, 3, 4])).toEqual([{ docId: 1, scan: a }]);
  });

  it("viewScans: any error wins, then scanning until all are done", () => {
    expect(viewScans(all, [1, 2, 3])).toEqual({ status: "error", error: "bad" });
    expect(viewScans(all, [1, 2])).toEqual({ status: "scanning" });
    expect(viewScans(all, [1, 4])).toEqual({ status: "scanning" });
    expect(viewScans(all, [1])).toEqual({ status: "done", results: [{ docId: 1, scan: a }] });
    expect(viewScans(all, [])).toEqual({ status: "done", results: [] });
  });
});

describe("against the workspace", () => {
  const results: ScanResult[] = [
    {
      docId: 1,
      scan: scanOf({
        pages: [
          { pageIndex: 0, objects: [4, 5], text: [9], annots: [] },
          { pageIndex: 2, objects: [], text: [], annots: [1, 2] },
        ],
      }),
    },
    { docId: 2, scan: scanOf({ pages: [{ pageIndex: 0, objects: [7], text: [], annots: [] }] }) },
  ];

  it("counts what the pages still hold", () => {
    const pages = [page("a", 1, 0), page("b", 1, 1), page("c", 1, 2), page("d", 2, 0)];
    const p = pendingWatermarks(results, pages);
    expect(p).toEqual({ tagged: 3, text: 1, large: 0, annots: 2, pages: 3 });
    expect(pendingCount(p)).toBe(6);
  });

  it("leaves out removed items, deleted pages and documents not scanned", () => {
    const pages = [
      page("a", 1, 0, { edits: { ...EMPTY_EDITS, removedObjects: [5, 9] } }),
      page("c", 1, 2, { edits: { ...EMPTY_EDITS, removedAnnots: [1, 2] } }),
      page("e", 3, 0),
    ];
    expect(pendingWatermarks(results, pages)).toEqual({ tagged: 1, text: 0, large: 0, annots: 0, pages: 1 });
    expect(pendingWatermarks([], pages)).toEqual({ tagged: 0, text: 0, large: 0, annots: 0, pages: 0 });
  });

  it("textRemovals takes only the text matches, and the picked object even when the scan skipped it", () => {
    const pages = [page("a", 1, 0), page("b", 1, 1), page("c", 1, 2)];
    const scan: WatermarkScan = {
      pages: [
        { pageIndex: 0, objects: [9], text: [3], annots: [2] },
        { pageIndex: 2, objects: [], text: [7], annots: [] },
      ],
      markedObjects: 1,
      annotations: 1,
      matchingText: 2,
    };
    // Picked on page b, which the scan skipped: it goes too; tagged object 9 and annot 2 stay.
    const ups = textRemovals(1, scan, pages, { pageId: "b", objectIndex: 4 });
    expect(ups.map((u) => [u.id, u.edits.removedObjects, u.edits.removedAnnots])).toEqual([
      ["a", [3], []],
      ["c", [7], []],
      ["b", [4], []],
    ]);
    // Picked on a page the scan found: added once.
    const again = textRemovals(1, scan, pages, { pageId: "a", objectIndex: 3 });
    expect(again.find((u) => u.id === "a")!.edits.removedObjects).toEqual([3]);
    const other = textRemovals(1, scan, pages, { pageId: "a", objectIndex: 8 });
    expect(other.find((u) => u.id === "a")!.edits.removedObjects).toEqual([3, 8]);
    // Already removed, or an unknown page: nothing extra.
    const gone = [page("a", 1, 0, { edits: { ...EMPTY_EDITS, removedObjects: [4] } })];
    expect(textRemovals(1, emptyScan(), gone, { pageId: "a", objectIndex: 4 })).toEqual([]);
    expect(textRemovals(1, emptyScan(), pages, { pageId: "zz", objectIndex: 4 })).toEqual([]);
  });

  it("watermarkRemovals adds what is left to each page's edits, and skips pages with nothing left", () => {
    const pages = [
      page("a", 1, 0, { edits: { ...EMPTY_EDITS, removedObjects: [5, 1] } }),
      page("b", 1, 1),
      page("c", 1, 2, { edits: { ...EMPTY_EDITS, removedAnnots: [1, 2] } }),
      page("d", 2, 0),
    ];
    const updates = watermarkRemovals(results, pages);
    expect(updates).toEqual([
      { id: "a", edits: { ...EMPTY_EDITS, removedObjects: [5, 1, 4, 9], removedAnnots: [] } },
      { id: "d", edits: { ...EMPTY_EDITS, removedObjects: [7], removedAnnots: [] } },
    ]);
    // Applied, nothing is left.
    const after = pages.map((p) => ({ ...p, edits: updates.find((u) => u.id === p.id)?.edits ?? p.edits }));
    expect(pendingCount(pendingWatermarks(results, after))).toBe(0);
    expect(watermarkRemovals(results, after)).toEqual([]);
  });

  it("counts large text apart, once when a search matches it too, and removes it", () => {
    const large: ScanResult[] = [
      {
        docId: 1,
        scan: scanOf({
          pages: [
            { pageIndex: 0, objects: [], text: [3], annots: [], candidates: [{ object: 3, key: "x", lone: false }, { object: 8, key: "y", lone: false }] },
            { pageIndex: 1, objects: [], text: [], annots: [], candidates: [{ object: 0, key: "x", lone: false }] },
          ],
        }),
      },
    ];
    const pages = [page("a", 1, 0), page("b", 1, 1, { edits: { ...EMPTY_EDITS, removedObjects: [0] } })];
    expect(pendingWatermarks(large, pages)).toEqual({ tagged: 0, text: 1, large: 1, annots: 0, pages: 1 });
    expect(watermarkRemovals(large, pages)).toEqual([
      { id: "a", edits: { ...EMPTY_EDITS, removedObjects: [3, 8], removedAnnots: [] } },
    ]);
  });
});
