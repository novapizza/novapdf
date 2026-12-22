// The PDF engine's Web Worker: the only place PDF bytes are parsed in the web version,
// off the page's thread. A classic worker, because PDFium's Emscripten build and
// wasm-bindgen's `no-modules` glue are classic scripts it loads with importScripts.
//
// Messages in:  {type: "init", urls} once, then {id, header, payload} per request, or
//               {id, font: bytes} to add a font new text may be set in.
// Messages out: {type: "ready"} or {type: "failed", message}, then {id, json, bytes}.

// No imports or exports: a classic worker can't parse them, and Vite's dev server
// keeps an empty `export {}` in a module. The URLs it gets are `EngineUrls`
// (web/src/engine-urls.ts).
interface WorkerUrls {
  pdfiumJs: string;
  pdfiumWasm: string;
  engineJs: string;
  engineWasm: string;
}

interface WebEngine {
  handle(header: string, payload: Uint8Array): [string, Uint8Array];
  addFont(data: Uint8Array): void;
}

interface Bindgen {
  (init: { module_or_path: string }): Promise<object>;
  initialize_pdfium_render(pdfium: object, local: object, debug: boolean): boolean;
  WebEngine: new () => WebEngine;
}

// wasm-bindgen's glue declares this with a top-level `let`: a global binding of the
// worker, but not a property of `self`, so it is named directly.
declare const wasm_bindgen: Bindgen;

const scope = self as unknown as {
  importScripts(...urls: string[]): void;
  Module: Record<string, unknown>;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
};

// Long enough to show a Rust panic's whole call chain.
(Error as unknown as { stackTraceLimit: number }).stackTraceLimit = 60;

let engine: WebEngine | null = null;

async function start(urls: WorkerUrls): Promise<void> {
  // PDFium's script reads this global, and fills it in once its module runs.
  const ready = new Promise<void>((resolve) => {
    scope.Module = {
      locateFile: (file: string) => (file.endsWith(".wasm") ? urls.pdfiumWasm : file),
      onRuntimeInitialized: () => resolve(),
    };
  });
  scope.importScripts(urls.pdfiumJs);
  await ready;
  // pdfium-render starts PDFium with `PDFium_Init`, a helper of paulocoutinhox's
  // builds; bblanchon's (the one the desktop pins) exports FPDF_InitLibrary itself.
  scope.Module._PDFium_Init ??= scope.Module._FPDF_InitLibrary;
  scope.importScripts(urls.engineJs);
  const local = await wasm_bindgen({ module_or_path: urls.engineWasm });
  if (!wasm_bindgen.initialize_pdfium_render(scope.Module, local, false)) {
    throw new Error("PDFium could not be bound");
  }
  engine = new wasm_bindgen.WebEngine();
}

scope.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  if (msg.type === "init") {
    start(msg.urls).then(
      () => scope.postMessage({ type: "ready" }),
      (err) => scope.postMessage({ type: "failed", message: String(err?.message ?? err) }),
    );
    return;
  }
  const { id, header, payload, font } = msg as { id: number; header: string; payload: Uint8Array; font?: Uint8Array };
  if (!engine) {
    scope.postMessage({ id, json: JSON.stringify({ status: "err", message: "The PDF engine is not ready" }), bytes: new Uint8Array() });
    return;
  }
  if (font) {
    engine.addFont(font);
    scope.postMessage({ id, json: JSON.stringify({ status: "ok", result: null }), bytes: new Uint8Array() });
    return;
  }
  // A panic in WebAssembly aborts: the instance can't be used again. Throwing out
  // of here reaches the page as the worker's `error` event, and the page starts a
  // new worker (web/src/host/engine.ts).
  const [json, bytes] = engine.handle(header, payload);
  scope.postMessage({ id, json, bytes }, [bytes.buffer]);
};
