import { api } from "./api";
import { pauseThumbnails } from "./renderCache";
import type { DocId, PageEdits, PageInfo, Rotation, Watermark } from "./types";

/** One page to print, as the workspace holds it. `size` is the page's own size in
 *  points, before the workspace rotation. */
export interface PrintPage {
  docId: DocId;
  pageIndex: number;
  rotation: Rotation;
  edits: PageEdits;
  size: PageInfo;
}

/** Print resolution. 150 dpi is draft quality (300 dpi is the usual print standard):
 *  text stays readable, and each page is about half the pixels of 200 dpi, so pages
 *  are ready sooner and the print preview builds faster. */
export const PRINT_DPI = 150;
/** Renders in flight at once: one per worker at most (the host runs 2 or 3). Printing
 *  is modal, so the host may use every worker, the interactive one included. */
const IN_FLIGHT = 3;
/** The worker's own render cap (`MAX_RENDER_WIDTH` in `worker/edit.rs`). */
const MAX_WIDTH = 4000;

export const PRINT_ROOT_ID = "print-root";

/** Pixel width to render a page at for printing, as it is shown (workspace rotation applied). */
export function printWidth(size: PageInfo, rotation: Rotation, dpi: number): number {
  const shown = rotation === 90 || rotation === 270 ? size.height : size.width;
  return Math.max(16, Math.min(MAX_WIDTH, Math.round((shown / 72) * dpi)));
}

export class PrintCanceled extends Error {
  constructor() {
    super("Printing was canceled.");
  }
}

/** Renders every page for print and returns one blob URL per page, in order. Every URL
 *  is revoked again if a render fails or `signal` aborts. Thumbnails wait meanwhile. */
export async function renderForPrint(
  pages: PrintPage[],
  watermark: Watermark | null,
  opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<string[]> {
  const urls: string[] = new Array(pages.length);
  let nextIndex = 0;
  let done = 0;
  let stopped = false;
  const worker = async () => {
    while (nextIndex < pages.length && !stopped) {
      if (opts.signal?.aborted) throw new PrintCanceled();
      const i = nextIndex++;
      const p = pages[i];
      const blob = await api.renderPage({
        docId: p.docId,
        pageIndex: p.pageIndex,
        width: printWidth(p.size, p.rotation, PRINT_DPI),
        format: "jpeg",
        rotation: p.rotation,
        // Full edits, comments included: what is printed is what a save would write.
        edits: p.edits,
        watermark,
        priority: "print",
      });
      if (stopped) return; // the other render failed meanwhile: drop this one
      urls[i] = URL.createObjectURL(blob);
      opts.onProgress?.(++done, pages.length);
    }
  };
  const resumeThumbnails = pauseThumbnails();
  try {
    await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, pages.length) }, worker));
    if (opts.signal?.aborted) throw new PrintCanceled();
    return urls;
  } catch (e) {
    stopped = true;
    for (const u of urls) if (u) URL.revokeObjectURL(u);
    throw e;
  } finally {
    resumeThumbnails();
  }
}

let cleanup: (() => void) | null = null;

/** Takes down the print pages, if any, and frees their images. */
export function clearPrintPages() {
  cleanup?.();
}

/**
 * Puts the page images in a print-only container and opens the system print dialog.
 * The app's own UI never prints: the print stylesheet (styles/print.css) shows only this
 * container. Takes ownership of `urls`; they are revoked when printing ends (the
 * `afterprint` event) or when the next print starts.
 */
export async function printPages(urls: string[], print: () => unknown = () => window.print()): Promise<void> {
  clearPrintPages();
  const root = document.createElement("div");
  root.id = PRINT_ROOT_ID;
  root.setAttribute("aria-hidden", "true");
  const imgs = urls.map((url) => {
    const img = document.createElement("img");
    img.className = "print-page";
    img.alt = "";
    img.src = url;
    root.appendChild(img);
    return img;
  });
  document.body.appendChild(root);
  const onAfter = () => clearPrintPages();
  cleanup = () => {
    cleanup = null;
    window.removeEventListener("afterprint", onAfter);
    root.remove();
    for (const u of urls) URL.revokeObjectURL(u);
  };
  window.addEventListener("afterprint", onAfter);
  // Decoded before the dialog opens, so its preview never shows blank pages.
  await Promise.all(imgs.map((img) => img.decode?.().catch(() => undefined)));
  if (!root.isConnected) return; // another print replaced this one meanwhile
  try {
    await print();
  } catch (e) {
    clearPrintPages();
    throw e;
  }
}
