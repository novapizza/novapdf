// The page's side of the engine workers, in the role the desktop host's worker pool
// plays (src-tauri/src/host.rs). Two lanes, as there: "view" (the page view, text,
// edits, saves) and "background" (thumbnails, prints and Home covers), so a flood of
// thumbnails never holds up the page being edited. It keeps each open document's
// bytes and password: documents open in a worker as it first needs them, and when
// the engine aborts (a panic in WebAssembly can't be caught) a new worker takes over
// and opens them again. The background worker stops when it has been idle a while,
// which frees the memory its copies of the documents took.

import type { EngineUrls } from "../engine-urls";
import pdfiumJs from "../../engine/pdfium.js?url";
import pdfiumWasm from "../../engine/pdfium.wasm?url";
import engineJs from "../../engine/novapdf_engine_wasm.js?url";
import engineWasm from "../../engine/novapdf_engine_wasm_bg.wasm?url";
import { faceBytes, facesFor } from "./fonts";

const urls: EngineUrls = { pdfiumJs, pdfiumWasm, engineJs, engineWasm };

/** A message for the user when the engine stopped while working on a request. */
export const ENGINE_STOPPED = "Something broke while reading this file";

export interface Reply {
  result: unknown;
  bytes: Uint8Array;
}

interface Held {
  bytes: Uint8Array;
  password: string | null;
}

interface Pending {
  resolve: (r: Reply) => void;
  reject: (message: string) => void;
}

interface Running {
  worker: Worker;
  ready: Promise<void>;
  pending: Map<number, Pending>;
  /** Documents open in this worker. */
  loaded: Set<number>;
  /** Pictures loaded in this worker. */
  images: Set<number>;
  /** Shipped fonts loaded in this worker, by file name. */
  fonts: Set<string>;
}

export type Lane = "view" | "background";

/** How long the background worker may sit idle before it is stopped. */
const BACKGROUND_IDLE_MS = 30_000;

const docs = new Map<number, Held>();
const pictures = new Map<number, Uint8Array>();
const lanes: Record<Lane, Running | null> = { view: null, background: null };
let nextRequest = 1;
/** Documents opened only to draw a Home cover: ids apart from the UI's. */
let nextCoverDoc = 1_000_000_000;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function startWorker(lane: Lane): Running {
  const worker = new Worker(new URL("../engine.worker.ts", import.meta.url));
  const pending = new Map<number, Pending>();
  const run: Running = { worker, pending, loaded: new Set(), images: new Set(), fonts: new Set(), ready: Promise.resolve() };
  let failStart: (message: string) => void = () => {};
  run.ready = new Promise<void>((resolve, reject) => {
    failStart = reject;
    const onReady = (e: MessageEvent) => {
      if (e.data?.type === "ready") resolve();
      else if (e.data?.type === "failed") reject(`The PDF engine could not start: ${e.data.message}`);
      else return;
      worker.removeEventListener("message", onReady);
    };
    worker.addEventListener("message", onReady);
  });
  // Nothing waits on it until the first request; this keeps a failed start from
  // being reported as unhandled before then.
  run.ready.catch(() => {});
  worker.addEventListener("message", (e: MessageEvent) => {
    const { id, json, bytes } = e.data ?? {};
    const p = id === undefined ? undefined : pending.get(id);
    if (!p) return;
    pending.delete(id);
    const res = JSON.parse(json) as { status: "ok"; result: unknown } | { status: "err"; message: string };
    if (res.status === "ok") p.resolve({ result: res.result, bytes });
    else p.reject(res.message);
  });
  worker.addEventListener("error", (e) => {
    // The engine aborted: everything in flight fails, and the next request starts a
    // new worker that opens documents again from the bytes kept here. An error while
    // it starts fails the requests waiting for it too.
    e.preventDefault();
    console.error("PDF engine stopped:", e.message);
    failStart(`The PDF engine could not start: ${e.message || "unknown error"}`);
    if (lanes[lane] === run) lanes[lane] = null;
    if (lane === "background" && held?.run === run) held = null;
    worker.terminate();
    for (const p of pending.values()) p.reject(ENGINE_STOPPED);
    pending.clear();
  });
  worker.postMessage({ type: "init", urls });
  return run;
}

function worker(lane: Lane): Running {
  clearTimeout(idleTimer);
  return (lanes[lane] ??= startWorker(lane));
}

/** Stops the background worker once nothing has used it for a while. */
function settle(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const run = lanes.background;
    if (!run || run.pending.size > 0) return;
    lanes.background = null;
    if (held?.run === run) held = null;
    run.worker.terminate();
  }, BACKGROUND_IDLE_MS);
}

async function send(run: Running, request: object, payload: Uint8Array = new Uint8Array()): Promise<Reply> {
  return post(run, (id) => ({ id, header: JSON.stringify(request), payload }));
}

async function post(run: Running, message: (id: number) => object): Promise<Reply> {
  await run.ready;
  const id = nextRequest++;
  const reply = new Promise<Reply>((resolve, reject) => {
    run.pending.set(id, { resolve, reject });
    // Bytes are copied, not moved: they stay here for a new worker.
    run.worker.postMessage(message(id));
  });
  if (run === lanes.background) reply.finally(settle).catch(() => {});
  return reply;
}

/** Documents a request needs open in the worker. */
function docsOf(request: Record<string, unknown>): number[] {
  if (typeof request.docId === "number") return [request.docId];
  if (Array.isArray(request.pages)) return [...new Set(request.pages.map((p: { docId: number }) => p.docId))];
  const source = request.source as { docId?: number } | undefined;
  if (source && typeof source.docId === "number") return [source.docId];
  return [];
}

/** Pictures a request needs loaded in the worker. */
function imagesOf(request: Record<string, unknown>): number[] {
  const edits: { replacedImages?: { image: number }[] }[] = [];
  if (request.edits) edits.push(request.edits as never);
  if (Array.isArray(request.pages)) for (const p of request.pages) if (p.edits) edits.push(p.edits);
  return [...new Set(edits.flatMap((e) => (e.replacedImages ?? []).map((r) => r.image)))];
}

/** Sends a request on a lane, after opening the documents and loading the pictures
 *  and shipped fonts it needs in that lane's worker. Rejects with a message for the
 *  user. */
export async function call(request: Record<string, unknown>, payload?: Uint8Array, lane: Lane = "view"): Promise<Reply> {
  const run = worker(lane);
  if (request.op !== "open" && request.op !== "close") {
    for (const docId of docsOf(request)) {
      const held = docs.get(docId);
      if (!held || run.loaded.has(docId)) continue;
      await send(run, { op: "open", docId, ...(held.password ? { password: held.password } : {}) }, held.bytes);
      run.loaded.add(docId);
    }
    for (const id of imagesOf(request)) {
      const bytes = pictures.get(id);
      if (!bytes || run.images.has(id)) continue;
      await send(run, { op: "loadImage", id }, bytes);
      run.images.add(id);
    }
    for (const file of facesFor(request)) {
      if (run.fonts.has(file)) continue;
      const font = await faceBytes(file);
      await post(run, (id) => ({ id, font }));
      run.fonts.add(file);
    }
  }
  return send(run, request, payload);
}

/** Opens a document in the engine and keeps its bytes for a new worker. */
export async function openDocument(docId: number, bytes: Uint8Array, password: string | null): Promise<unknown> {
  const run = worker("view");
  const reply = await send(run, { op: "open", docId, turns: true, ...(password ? { password } : {}) }, bytes);
  docs.set(docId, { bytes, password });
  run.loaded.add(docId);
  return reply.result;
}

export async function closeDocument(docId: number): Promise<void> {
  docs.delete(docId);
  for (const run of Object.values(lanes)) {
    if (run?.loaded.delete(docId)) await send(run, { op: "close", docId });
  }
}

export function passwordOf(docId: number): string | null {
  return docs.get(docId)?.password ?? null;
}

export function sizeOf(docId: number): number | null {
  return docs.get(docId)?.bytes.length ?? null;
}

/** Loads a picked picture into the engine, which checks and decodes it. */
export async function addPicture(id: number, bytes: Uint8Array): Promise<void> {
  const run = worker("view");
  await send(run, { op: "loadImage", id }, bytes);
  pictures.set(id, bytes);
  run.images.add(id);
}

export function releasePictures(ids: number[]): void {
  for (const id of ids) {
    pictures.delete(id);
    for (const run of Object.values(lanes)) run?.images.delete(id);
  }
}

// ---------- Home covers ----------

/** The Home file whose pages are being flipped, kept open in the background worker
 *  (the desktop's held file, `Lane::Thumb`). One at a time. */
let held: { key: number; docId: number; pages: number; run: Running } | null = null;

const pageCount = (result: unknown) => (Array.isArray(result) ? result.length : 0);

/** Draws one page of a file that is not open, as a JPEG `width` wide, and its page
 *  count. With `hold`, the file stays open under `key` for the next page asked for;
 *  without, it is closed again at once. */
export async function cover(key: number, bytes: () => Promise<Uint8Array>, pageIndex: number, width: number, hold: boolean): Promise<{ pages: number; jpeg: Uint8Array }> {
  const run = worker("background");
  const render = (docId: number) => send(run, { op: "render", docId, pageIndex, width, format: "jpeg", rotation: 0 });
  if (hold && held?.key === key && held.run === run) {
    return { pages: held.pages, jpeg: (await render(held.docId)).bytes };
  }
  const docId = nextCoverDoc++;
  const opened = await send(run, { op: "open", docId }, await bytes());
  const pages = pageCount(opened.result);
  if (hold) {
    await releaseCover();
    held = { key, docId, pages, run };
    return { pages, jpeg: (await render(docId)).bytes };
  }
  try {
    return { pages, jpeg: (await render(docId)).bytes };
  } finally {
    await send(run, { op: "close", docId }).catch(() => {});
  }
}

/** Closes the Home file kept open for flipping. */
export async function releaseCover(): Promise<void> {
  const h = held;
  held = null;
  if (h && lanes.background === h.run) await send(h.run, { op: "close", docId: h.docId }).catch(() => {});
}
