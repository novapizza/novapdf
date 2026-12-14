// Watermarks other tools left in a file: scanning for them, a per-document cache of the
// plain scan (tagged watermarks, watermark comments, and large untagged text that
// repeats across pages) that the Watermark button's badge and the Watermark dialog
// share, and what of it the workspace still holds.
//
// Scans go to a thumbnail worker in short page ranges, so a long document never holds
// up viewing or editing, and thumbnails get a turn between chunks.

import { useSyncExternalStore } from "react";
import { api, errorMessage } from "./api";
import type { DocId, PageEdits, PageWatermarks, WatermarkCandidate, WatermarkScan } from "./types";

/** Pages per scan request. */
export const WM_SCAN_CHUNK = 20;
/** Wait after a document opens before its background scan starts, so the first pages
 *  and thumbnails render first. */
export const WM_SCAN_DELAY = 1500;
/** Pages the same untagged candidate text must be on to count as a watermark: one big
 *  rotated title is a design choice, the same one on every page is a stamp. */
export const WM_MIN_PAGES = 2;

export interface ScanResult {
  docId: DocId;
  scan: WatermarkScan;
}

export type ScanState = { status: "scanning" } | { status: "done"; scan: WatermarkScan } | { status: "error"; error: string };

export type ScanView = { status: "scanning" } | { status: "done"; results: ScanResult[] } | { status: "error"; error: string };

export const emptyScan = (): WatermarkScan => ({ pages: [], markedObjects: 0, annotations: 0, matchingText: 0 });

/** Scans every page of a document, a chunk at a time. Resolves `null` once `signal`
 *  aborts. `text`: also match untagged text (null for the plain scan). */
export async function scanWatermarks(
  docId: DocId,
  pageCount: number,
  text: string | null,
  signal?: AbortSignal,
): Promise<WatermarkScan | null> {
  const out = emptyScan();
  for (let first = 0; first < pageCount; first += WM_SCAN_CHUNK) {
    if (signal?.aborted) return null;
    const s = await api.findWatermarks(docId, text, first, Math.min(WM_SCAN_CHUNK, pageCount - first));
    out.pages.push(...s.pages);
    out.markedObjects += s.markedObjects;
    out.annotations += s.annotations;
    out.matchingText += s.matchingText;
  }
  return signal?.aborted ? null : confirmCandidates(out, pageCount);
}

/** Keeps the untagged candidates that are watermarks: the same text is one on at least
 *  `WM_MIN_PAGES` pages, or the document has one page and it covers much of it. Needs
 *  the whole document, as the worker sees a chunk of pages at a time. Pages left with
 *  nothing are dropped. */
export function confirmCandidates(scan: WatermarkScan, pageCount: number): WatermarkScan {
  const pagesOf = new Map<string, Set<number>>();
  for (const p of scan.pages) {
    for (const c of p.candidates ?? []) {
      const seen = pagesOf.get(c.key) ?? new Set<number>();
      pagesOf.set(c.key, seen.add(p.pageIndex));
    }
  }
  const keep = (c: WatermarkCandidate) =>
    (pagesOf.get(c.key)?.size ?? 0) >= WM_MIN_PAGES || (pageCount === 1 && c.lone);
  const pages = scan.pages
    .map((p) => ({ ...p, candidates: (p.candidates ?? []).filter(keep) }))
    .filter((p) => p.objects.length + p.text.length + p.annots.length + p.candidates.length > 0);
  return { ...scan, pages };
}

// ---------- the shared plain scan, per document ----------

let states: ReadonlyMap<DocId, ScanState> = new Map();
const controllers = new Map<DocId, AbortController>();
const listeners = new Set<() => void>();

function put(docId: DocId, s: ScanState | null) {
  const next = new Map(states);
  if (s) next.set(docId, s);
  else next.delete(docId);
  states = next;
  for (const l of listeners) l();
}

/** Starts the plain scan of a document unless it ran or is running. Documents never
 *  change for an id, so a finished scan holds while the document is open. */
export function ensureWatermarkScan(docId: DocId, pageCount: number) {
  if (states.has(docId)) return;
  const ctl = new AbortController();
  controllers.set(docId, ctl);
  put(docId, { status: "scanning" });
  scanWatermarks(docId, pageCount, null, ctl.signal).then(
    (scan) => {
      if (!scan) return;
      controllers.delete(docId);
      put(docId, { status: "done", scan });
    },
    (e) => {
      if (ctl.signal.aborted) return;
      controllers.delete(docId);
      put(docId, { status: "error", error: errorMessage(e) });
    },
  );
}

/** Forgets a document's scan and stops it if it is running: the document closed, or
 *  it is to be scanned again after an error. */
export function dropWatermarkScan(docId: DocId) {
  controllers.get(docId)?.abort();
  controllers.delete(docId);
  if (states.has(docId)) put(docId, null);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The plain scans, re-rendering when one changes. */
export function useWatermarkScans(): ReadonlyMap<DocId, ScanState> {
  return useSyncExternalStore(subscribe, () => states);
}

/** For tests. */
export function clearWatermarkScans() {
  for (const c of controllers.values()) c.abort();
  controllers.clear();
  states = new Map();
}

/** The finished scans of these documents. */
export function doneScans(all: ReadonlyMap<DocId, ScanState>, docIds: DocId[]): ScanResult[] {
  return docIds.flatMap((docId) => {
    const s = all.get(docId);
    return s?.status === "done" ? [{ docId, scan: s.scan }] : [];
  });
}

/** One outcome for several documents: an error if any failed, scanning until all are
 *  done (a document not started counts as scanning). */
export function viewScans(all: ReadonlyMap<DocId, ScanState>, docIds: DocId[]): ScanView {
  for (const id of docIds) {
    const s = all.get(id);
    if (s?.status === "error") return s;
  }
  const results = doneScans(all, docIds);
  return results.length === docIds.length ? { status: "done", results } : { status: "scanning" };
}

// ---------- against the workspace ----------

interface Page {
  id: string;
  docId: DocId;
  pageIndex: number;
  edits: PageEdits;
}

/** What one page still holds of what the scans found: found items its edits haven't removed. */
function remaining(found: PageWatermarks, edits: PageEdits) {
  const objects = new Set(edits.removedObjects);
  const annots = new Set(edits.removedAnnots);
  // A search can match a candidate too: it counts once, as matching text.
  const text = new Set(found.text);
  return {
    tagged: found.objects.filter((o) => !objects.has(o)),
    text: found.text.filter((o) => !objects.has(o)),
    large: (found.candidates ?? []).map((c) => c.object).filter((o) => !objects.has(o) && !text.has(o)),
    annots: found.annots.filter((a) => !annots.has(a)),
  };
}

function eachFound(results: ScanResult[], pages: Page[], f: (page: Page, left: ReturnType<typeof remaining>) => void) {
  const found = new Map<string, PageWatermarks>();
  for (const r of results) for (const p of r.scan.pages) found.set(`${r.docId}:${p.pageIndex}`, p);
  for (const page of pages) {
    const hit = found.get(`${page.docId}:${page.pageIndex}`);
    if (!hit) continue;
    const left = remaining(hit, page.edits);
    if (left.tagged.length + left.text.length + left.large.length + left.annots.length) f(page, left);
  }
}

export interface Pending {
  tagged: number;
  text: number;
  /** Large untagged text that repeats across pages (see `confirmCandidates`). */
  large: number;
  annots: number;
  /** Pages that hold any. */
  pages: number;
}

/** What the pages still hold of what the scans found: pages deleted from the
 *  workspace and items already removed don't count. */
export function pendingWatermarks(results: ScanResult[], pages: Page[]): Pending {
  const out: Pending = { tagged: 0, text: 0, large: 0, annots: 0, pages: 0 };
  eachFound(results, pages, (_, left) => {
    out.tagged += left.tagged.length;
    out.text += left.text.length;
    out.large += left.large.length;
    out.annots += left.annots.length;
    out.pages += 1;
  });
  return out;
}

export const pendingCount = (p: Pending) => p.tagged + p.text + p.large + p.annots;

/** The page edits that remove what the pages still hold of the scans' finds. */
export function watermarkRemovals(results: ScanResult[], pages: Page[]): { id: string; edits: PageEdits }[] {
  const updates: { id: string; edits: PageEdits }[] = [];
  eachFound(results, pages, (page, left) => {
    updates.push({
      id: page.id,
      edits: {
        ...page.edits,
        removedObjects: [...page.edits.removedObjects, ...left.tagged, ...left.text, ...left.large],
        removedAnnots: [...page.edits.removedAnnots, ...left.annots],
      },
    });
  });
  return updates;
}

/** Edits for "Delete from all pages": only the scan's text matches (not the other
 *  watermarks it also found), plus the picked object itself, which the scan may skip
 *  (upright, solid text only goes when picked). */
export function textRemovals(
  docId: DocId,
  scan: WatermarkScan,
  pages: Page[],
  at: { pageId: string; objectIndex: number },
): { id: string; edits: PageEdits }[] {
  const onlyText: WatermarkScan = {
    ...scan,
    pages: scan.pages.map((p) => ({ ...p, objects: [], annots: [], candidates: undefined })),
  };
  const updates = watermarkRemovals([{ docId, scan: onlyText }], pages);
  const picked = updates.find((u) => u.id === at.pageId);
  if (picked) {
    if (!picked.edits.removedObjects.includes(at.objectIndex)) {
      picked.edits = { ...picked.edits, removedObjects: [...picked.edits.removedObjects, at.objectIndex] };
    }
    return updates;
  }
  const page = pages.find((p) => p.id === at.pageId);
  if (page && !page.edits.removedObjects.includes(at.objectIndex)) {
    updates.push({ id: page.id, edits: { ...page.edits, removedObjects: [...page.edits.removedObjects, at.objectIndex] } });
  }
  return updates;
}
