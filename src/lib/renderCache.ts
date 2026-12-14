// Page image cache and request queues.
//
// * Results are cached as object URLs keyed by everything that affects the pixels.
// * Thumbnails and full-page views have separate budgets, so a few large page
//   renders never push out the thumbnails of a long document (and vice versa).
// * Thumbnail requests are queued newest-first with limited concurrency and are
//   dropped if their thumbnail scrolls out of view before they start.
// * Page-view requests have their own lane (the backend gives them their own
//   worker, which renders one page at a time). Only a couple are sent at once, so
//   the lane can still reorder: the page with the lowest rank (the one the reader
//   is looking at) goes first, and pages that left the view before starting are
//   dropped. Jumping far into a document therefore never waits behind renders of
//   pages it scrolled past.
// * Home covers have a lane of their own, ranked the same way (covers on screen
//   before preloads), and share the thumbnail budget. A file that needs a password
//   or failed to render is remembered, so its card does not ask Rust again. The key
//   holds the file's stamp, so a changed file is tried again.

import { api, type CoverRequest, type RenderRequest } from "./api";
import { NEEDS_PASSWORD, WORD_COVER } from "./types";

/** Print renders bypass the cache (see lib/print.ts). */
type Kind = "view" | "thumb";
/** A request queue. Covers queue apart but are stored as thumbnails. */
type Lane = Kind | "cover";
const MB = 1024 * 1024;
/**
 * Encoded bytes kept alive per kind. Thumbnail JPEGs are ~20-40 KB, so the thumbnail
 * budget holds both sizes (grid and filmstrip) for a 1000-page document. Page views
 * are PNGs of 1-4 MB each, so only the pages around the reader are kept.
 */
export const BUDGET: Record<Kind, { entries: number; bytes: number }> = {
  thumb: { entries: 3000, bytes: 96 * MB },
  view: { entries: 48, bytes: 128 * MB },
};
/** Requests sent to the backend at once, per lane. Two views keep the worker busy
 *  (one rendering, one waiting in the pipe) while leaving the rest reorderable. */
export const CONCURRENCY: Record<Lane, number> = { thumb: 3, view: 2, cover: 2 };

/** Cover ranks: covers on screen go before preloads. */
export const COVER_RANK = { shown: 0, preload: 1 } as const;

export type Cover = { url: string; pages: number } | { locked: true } | { word: true } | { failed: true };

interface Entry {
  url: string;
  size: number;
  kind: Kind;
  /** Page count, for covers. */
  pages?: number;
}
const cache = new Map<string, Entry>(); // key -> entry (Map keeps LRU order)
const used: Record<Kind, { entries: number; bytes: number }> = {
  thumb: { entries: 0, bytes: 0 },
  view: { entries: 0, bytes: 0 },
};
const inflight = new Map<string, Promise<unknown>>();
/** Cover keys of files that need a password, oldest first. */
const locked = new Set<string>();
/** Cover keys of Word files, which have no cover until they are converted. */
const word = new Set<string>();
/** Cover keys that failed to render, oldest first. A file that hangs or crashes
 *  PDFium would otherwise hold a cover slot again each time its card shows. */
const failed = new Set<string>();

/** Lower runs sooner. Read when the job is picked, so it can change while it waits. */
export type Rank = () => number;

interface Job {
  key: string;
  /** Calls the backend and stores the result. */
  work: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (e: unknown) => void;
  signal?: AbortSignal;
  rank?: Rank;
}
const queues: Record<Lane, Job[]> = { thumb: [], view: [], cover: [] };
const active: Record<Lane, number> = { thumb: 0, view: 0, cover: 0 };
/** Holders of `pauseThumbnails`; queued thumbnails and covers wait while any is held. */
let thumbPauses = 0;

/**
 * Holds back thumbnail and Home cover renders (those already sent finish), so the
 * workers are free for something more urgent, like printing. Covers run on the
 * thumbnail workers too. Returns the function that resumes them; calling it again
 * does nothing.
 */
export function pauseThumbnails(): () => void {
  thumbPauses += 1;
  let resumed = false;
  return () => {
    if (resumed) return;
    resumed = true;
    thumbPauses -= 1;
    if (thumbPauses === 0) {
      pump("thumb");
      pump("cover");
    }
  };
}

function hash(str: string): string {
  // cyrb53
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

export function renderKey(req: RenderRequest): string {
  const { priority: _ignored, ...rest } = req;
  return hash(JSON.stringify(rest));
}

/** `hold` does not change the pixels. The ":" never appears in a render key. */
export function coverKey(req: CoverRequest): string {
  const { id, stamp, pageIndex, width } = req;
  return "c:" + hash(JSON.stringify({ id, stamp, pageIndex, width }));
}

/** Drops the least recently used entries of one kind until it fits its budget. */
function evict(kind: Kind) {
  const u = used[kind];
  const b = BUDGET[kind];
  while (u.entries > 1 && (u.entries > b.entries || u.bytes > b.bytes)) {
    for (const [key, e] of cache) {
      if (e.kind !== kind) continue;
      cache.delete(key);
      u.entries -= 1;
      u.bytes -= e.size;
      // Safe: an <img> that already loaded this URL keeps its image.
      URL.revokeObjectURL(e.url);
      break;
    }
  }
}

function store(key: string, blob: Blob, kind: Kind, pages?: number): string {
  const url = URL.createObjectURL(blob);
  cache.set(key, { url, size: blob.size, kind, pages });
  used[kind].entries += 1;
  used[kind].bytes += blob.size;
  evict(kind);
  return url;
}

/** Looks up an entry and marks it as recently used. */
function touch(key: string): Entry | undefined {
  const e = cache.get(key);
  if (e) {
    cache.delete(key);
    cache.set(key, e);
  }
  return e;
}

export function cached(req: RenderRequest): string | undefined {
  return touch(renderKey(req))?.url;
}

export function cachedCover(req: CoverRequest): Cover | undefined {
  const key = coverKey(req);
  if (locked.has(key)) return { locked: true };
  if (word.has(key)) return { word: true };
  if (failed.has(key)) return { failed: true };
  const e = touch(key);
  return e && { url: e.url, pages: e.pages ?? 0 };
}

function run(lane: Lane, job: Job) {
  active[lane] += 1;
  const p = job.work().finally(() => {
    inflight.delete(job.key);
    active[lane] -= 1;
    pump(lane);
  });
  inflight.set(job.key, p);
  p.then(job.resolve, job.reject);
}

/** Index of the next job: thumbnails newest first (what the user is looking at now),
 *  views and covers by rank, oldest first among equals. */
function next(lane: Lane, queue: Job[]): number {
  if (lane === "thumb") return queue.length - 1;
  let best = 0;
  let bestRank = Infinity;
  for (let i = 0; i < queue.length; i++) {
    const r = queue[i].rank?.() ?? 0;
    if (r < bestRank) {
      best = i;
      bestRank = r;
    }
  }
  return best;
}

function pump(lane: Lane) {
  if (lane !== "view" && thumbPauses > 0) return;
  const queue = queues[lane];
  while (active[lane] < CONCURRENCY[lane] && queue.length > 0) {
    const [job] = queue.splice(next(lane, queue), 1);
    if (job.signal?.aborted) {
      job.reject(new DOMException("Aborted", "AbortError"));
      continue;
    }
    const existing = inflight.get(job.key);
    if (existing) {
      existing.then(job.resolve, job.reject);
      continue;
    }
    run(lane, job);
  }
}

/** Queues a backend call on a lane; duplicates share the one in flight. */
function enqueue<T>(lane: Lane, key: string, work: () => Promise<T>, signal?: AbortSignal, rank?: Rank): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const queued = new Promise<T>((resolve, reject) => {
    const job: Job = { key, work, resolve: (v) => resolve(v as T), reject, signal, rank };
    queues[lane].push(job);
    signal?.addEventListener("abort", () => {
      const i = queues[lane].indexOf(job);
      if (i >= 0) {
        queues[lane].splice(i, 1);
        reject(new DOMException("Aborted", "AbortError"));
      }
    });
    pump(lane);
  });
  // Started right away: hand out the shared in-flight promise, like a duplicate would get.
  const started = inflight.get(key);
  if (!started) return queued;
  queued.catch(() => {}); // its outcome is reported through `started`
  return started as Promise<T>;
}

/**
 * Renders a page (or returns the cached image). `signal` drops the request if it is
 * aborted before it starts; `rank` orders queued page views (lower first).
 */
export function requestRender(req: RenderRequest, signal?: AbortSignal, rank?: Rank): Promise<string> {
  const hit = cached(req);
  if (hit) return Promise.resolve(hit);
  const key = renderKey(req);
  const kind = req.priority as Kind;
  return enqueue(kind, key, () => api.renderPage(req).then((blob) => store(key, blob, kind)), signal, rank);
}

const errorIs = (e: unknown, text: string) => (e instanceof Error ? e.message : e) === text;

/** Remembers a cover key, forgetting the oldest past the thumbnail entry budget. */
function remember(set: Set<string>, key: string) {
  set.add(key);
  if (set.size > BUDGET.thumb.entries) set.delete(set.values().next().value!);
}

/**
 * Renders a Home cover (or returns the cached one). A file that needs a password
 * gives `{ locked: true }`, a Word file `{ word: true }`, any other error
 * `{ failed: true }`. `signal` drops the
 * request if it is aborted before it starts; `rank` orders queued covers
 * (`COVER_RANK`, lower first).
 */
export function requestCover(req: CoverRequest, signal?: AbortSignal, rank?: Rank): Promise<Cover> {
  const hit = cachedCover(req);
  if (hit) return Promise.resolve(hit);
  const key = coverKey(req);
  const work = () =>
    api.renderCover(req).then(
      ({ blob, pages }): Cover => ({ url: store(key, blob, "thumb", pages), pages }),
      (e): Cover => {
        if (errorIs(e, NEEDS_PASSWORD)) {
          remember(locked, key);
          return { locked: true };
        }
        if (errorIs(e, WORD_COVER)) {
          remember(word, key);
          return { word: true };
        }
        remember(failed, key);
        return { failed: true };
      },
    );
  return enqueue("cover", key, work, signal, rank);
}
