// The page's side of the engine worker, in the role the desktop host's worker pool
// plays (src-tauri/src/host.rs). It keeps each open document's bytes and password,
// so when the engine aborts (a panic in WebAssembly can't be caught) a new worker
// takes over and documents are opened again in it as they are next used.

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

const docs = new Map<number, Held>();
const pictures = new Map<number, Uint8Array>();
let running: Running | null = null;
let nextRequest = 1;

function startWorker(): Running {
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
    if (running === run) running = null;
    worker.terminate();
    for (const p of pending.values()) p.reject(ENGINE_STOPPED);
    pending.clear();
  });
  worker.postMessage({ type: "init", urls });
  return run;
}

function worker(): Running {
  if (!running) running = startWorker();
  return running;
}

async function send(run: Running, request: object, payload: Uint8Array = new Uint8Array()): Promise<Reply> {
  return post(run, (id) => ({ id, header: JSON.stringify(request), payload }));
}

async function post(run: Running, message: (id: number) => object): Promise<Reply> {
  await run.ready;
  const id = nextRequest++;
  return new Promise<Reply>((resolve, reject) => {
    run.pending.set(id, { resolve, reject });
    // Bytes are copied, not moved: they stay here for a new worker.
    run.worker.postMessage(message(id));
  });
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

/** Sends a request, after opening the documents and loading the pictures and shipped
 *  fonts it needs in the current worker. Rejects with a message for the user. */
export async function call(request: Record<string, unknown>, payload?: Uint8Array): Promise<Reply> {
  const run = worker();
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
  const run = worker();
  const reply = await send(run, { op: "open", docId, turns: true, ...(password ? { password } : {}) }, bytes);
  docs.set(docId, { bytes, password });
  run.loaded.add(docId);
  return reply.result;
}

export async function closeDocument(docId: number): Promise<void> {
  docs.delete(docId);
  const run = running;
  if (run?.loaded.delete(docId)) await send(run, { op: "close", docId });
}

export function passwordOf(docId: number): string | null {
  return docs.get(docId)?.password ?? null;
}

export function sizeOf(docId: number): number | null {
  return docs.get(docId)?.bytes.length ?? null;
}

/** Loads a picked picture into the engine, which checks and decodes it. */
export async function addPicture(id: number, bytes: Uint8Array): Promise<void> {
  const run = worker();
  await send(run, { op: "loadImage", id }, bytes);
  pictures.set(id, bytes);
  run.images.add(id);
}

export function releasePictures(ids: number[]): void {
  for (const id of ids) {
    pictures.delete(id);
    running?.images.delete(id);
  }
}
