import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tauriMock } from "../test/tauri";
import { JPEG_BYTES } from "../test/fixtures";
import type { RenderRequest } from "./api";
import { EMPTY_EDITS } from "./types";
import { requestRender } from "./renderCache";
import {
  PRINT_DPI,
  PRINT_ROOT_ID,
  PrintCanceled,
  type PrintPage,
  clearPrintPages,
  printPages,
  printWidth,
  renderForPrint,
} from "./print";

const LETTER = { width: 612, height: 792 };
const page = (pageIndex: number, extra: Partial<PrintPage> = {}): PrintPage => ({
  docId: 1,
  pageIndex,
  rotation: 0,
  edits: EMPTY_EDITS,
  size: LETTER,
  ...extra,
});
const pages = (n: number) => Array.from({ length: n }, (_, i) => page(i));
const root = () => document.getElementById(PRINT_ROOT_ID);

let revoked: string[] = [];
let made = 0;
beforeEach(() => {
  revoked = [];
  made = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:print/${++made}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => void revoked.push(u));
});
afterEach(() => {
  clearPrintPages();
  vi.restoreAllMocks();
});

describe("printWidth", () => {
  it("is the shown width at the given resolution", () => {
    expect(printWidth(LETTER, 0, 200)).toBe(1700); // 8.5 in × 200
    expect(printWidth(LETTER, 180, 200)).toBe(1700);
  });
  it("uses the height for pages turned on their side", () => {
    expect(printWidth(LETTER, 90, 200)).toBe(2200);
    expect(printWidth(LETTER, 270, 100)).toBe(1100);
  });
  it("stays inside the worker's render limits", () => {
    expect(printWidth({ width: 5000, height: 100 }, 0, 200)).toBe(4000);
    expect(printWidth({ width: 1, height: 1 }, 0, 200)).toBe(16);
  });
});

describe("renderForPrint", () => {
  it("renders every page in order with edits and watermark, on any free worker", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const watermark = { text: "DRAFT" } as never;
    const edits = { ...EMPTY_EDITS, removedObjects: [3] };
    const progress: [number, number][] = [];
    const urls = await renderForPrint([page(0), page(4, { rotation: 90, edits })], watermark, {
      onProgress: (d, t) => progress.push([d, t]),
    });
    expect(urls).toHaveLength(2);
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
    const args = tauriMock.calls("render_page").map((c) => (c as { args: RenderRequest }).args);
    expect(args.map((a) => a.pageIndex).sort()).toEqual([0, 4]);
    const turned = args.find((a) => a.pageIndex === 4)!;
    expect(turned).toMatchObject({
      width: printWidth(LETTER, 90, PRINT_DPI),
      rotation: 90,
      edits,
      watermark,
      format: "jpeg",
      priority: "print",
    });
  });

  it("prints at 150 dpi, whatever the length", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    await renderForPrint(pages(250), null);
    const widths = new Set(tauriMock.calls("render_page").map((c) => (c as { args: RenderRequest }).args.width));
    expect(PRINT_DPI).toBe(150);
    expect([...widths]).toEqual([1275]); // Letter: 8.5 in × 150
  });

  it("holds thumbnails back until the pages are ready, then lets them go", async () => {
    const held: (() => void)[] = [];
    tauriMock.handle("render_page", (a) =>
      (a.args as RenderRequest).priority === "print"
        ? new Promise((r) => held.push(() => r(JPEG_BYTES)))
        : JPEG_BYTES,
    );
    const printing = renderForPrint(pages(1), null);
    const thumb = requestRender({ ...page(9), width: 120, format: "jpeg", edits: null, watermark: null, priority: "thumb" });
    await new Promise((r) => setTimeout(r, 0));
    const priorities = () => tauriMock.calls("render_page").map((c) => (c as { args: RenderRequest }).args.priority);
    expect(priorities()).toEqual(["print"]);

    held.shift()!();
    await printing;
    await thumb;
    expect(priorities()).toEqual(["print", "thumb"]);
  });

  it("keeps three renders in flight, one per worker", async () => {
    let inFlight = 0;
    let most = 0;
    tauriMock.handle("render_page", async () => {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 0));
      inFlight--;
      return JPEG_BYTES;
    });
    await renderForPrint(pages(7), null);
    expect(most).toBe(3);
  });

  it("returns nothing for no pages", async () => {
    expect(await renderForPrint([], null)).toEqual([]);
  });

  it("frees the images already made when a render fails, and any that finish after", async () => {
    let n = 0;
    let late: () => void = () => {};
    tauriMock.handle("render_page", () => {
      n += 1;
      if (n === 1) return JPEG_BYTES;
      if (n === 2) return new Promise((r) => (late = () => r(JPEG_BYTES)));
      throw "The PDF engine stopped.";
    });
    await expect(renderForPrint(pages(4), null)).rejects.toBe("The PDF engine stopped.");
    expect(revoked).toEqual(["blob:print/" + made]);
    late();
    await new Promise((r) => setTimeout(r, 0));
    // The render that finished after the failure never made an image.
    expect(revoked).toHaveLength(1);
    expect(made - revoked.length).toBe(0);
  });

  it("stops and frees the images when canceled", async () => {
    const abort = new AbortController();
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const p = renderForPrint(pages(6), null, {
      signal: abort.signal,
      onProgress: (done) => done === 2 && abort.abort(),
    });
    await expect(p).rejects.toBeInstanceOf(PrintCanceled);
    expect(tauriMock.calls("render_page").length).toBeLessThan(6);
    expect(revoked.length).toBe(made);
  });

  it("notices a cancel that comes with the last page", async () => {
    const abort = new AbortController();
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const p = renderForPrint(pages(1), null, { signal: abort.signal, onProgress: () => abort.abort() });
    await expect(p).rejects.toThrow("Printing was canceled.");
    expect(revoked).toHaveLength(1);
  });
});

describe("printPages", () => {
  it("shows one image per page, prints, and frees everything after printing", async () => {
    const print = vi.fn(() => {
      const imgs = root()!.querySelectorAll("img.print-page");
      expect([...imgs].map((i) => i.getAttribute("src"))).toEqual(["blob:a", "blob:b"]);
    });
    await printPages(["blob:a", "blob:b"], print);
    expect(print).toHaveBeenCalledOnce();
    expect(root()).not.toBeNull();
    expect(revoked).toEqual([]);

    window.dispatchEvent(new Event("afterprint"));
    expect(root()).toBeNull();
    expect(revoked).toEqual(["blob:a", "blob:b"]);
    // Only once.
    window.dispatchEvent(new Event("afterprint"));
    expect(revoked).toHaveLength(2);
  });

  it("replaces the pages of an earlier print that never reported its end", async () => {
    await printPages(["blob:old"], () => {});
    await printPages(["blob:new"], () => {});
    expect(revoked).toEqual(["blob:old"]);
    expect(document.querySelectorAll(`#${PRINT_ROOT_ID}`)).toHaveLength(1);
  });

  it("waits for the images to decode, and skips printing if replaced meanwhile", async () => {
    let release: () => void = () => {};
    // jsdom has no decode(); the WebView does.
    const decode = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
      .mockImplementation(() => Promise.reject(new Error("bad image")));
    Object.defineProperty(HTMLImageElement.prototype, "decode", { value: decode, configurable: true });
    const first = vi.fn();
    const pending = printPages(["blob:1"], first);
    const second = vi.fn();
    await printPages(["blob:2"], second); // a failed decode still prints
    release();
    await pending;
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
  });

  it("cleans up and passes the error on when the print call fails", async () => {
    await expect(printPages(["blob:x"], () => Promise.reject(new Error("no printer")))).rejects.toThrow("no printer");
    expect(root()).toBeNull();
    expect(revoked).toEqual(["blob:x"]);
  });

  it("uses the WebView's print by default", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    await printPages(["blob:w"]);
    expect(print).toHaveBeenCalledOnce();
  });
});
