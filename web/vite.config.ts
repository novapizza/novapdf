// The web version: the desktop app's UI (src/) built for a browser. Imports of
// @tauri-apps/api go to the browser stand-ins in web/src/tauri, which answer the
// UI's commands with the PDF engine running as WebAssembly in a Web Worker.
//
// The engine's files (web/engine/) come from `npm run web:engine`.

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import type { Plugin } from "vite";
import { fileURLToPath } from "node:url";

// Vite resolves the page's entry to its real path, whose drive letter on Windows is
// upper case, while this file's own URL has the case of the terminal it was started
// from ("c:" in Git Bash or VS Code). A module reached through paths of both cases
// is loaded twice, each copy with its own state (the event bus, the file grants), so
// every path here takes the real path's case.
const config = fileURLToPath(new URL(".", import.meta.url));
const real = realpathSync.native(config);
const here = (p: string) => {
  const path = fileURLToPath(new URL(p, import.meta.url));
  return /^[a-zA-Z]:/.test(path) && /^[a-zA-Z]:/.test(real) ? real[0] + path.slice(1) : path;
};
const version = JSON.parse(readFileSync(here("../package.json"), "utf8")).version as string;

/** Ships the license notices with the site, as the installers do: every Rust crate and
 *  npm package (src-tauri/THIRD-PARTY-NOTICES.txt, scripts/third-party-notices.mjs),
 *  PDFium's own (web/engine/licenses) and the shipped fonts' (web/engine/fonts/OFL*.txt),
 *  both from scripts/build-web-engine.mjs. */
function notices(): Plugin {
  return {
    name: "novaquire-notices",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "THIRD-PARTY-NOTICES.txt", source: readFileSync(here("../src-tauri/THIRD-PARTY-NOTICES.txt")) });
      const dir = here("engine/licenses");
      if (!existsSync(dir)) this.error("web/engine/licenses is missing: run npm run web:engine");
      for (const name of readdirSync(dir)) {
        this.emitFile({ type: "asset", fileName: `pdfium/licenses/${name}`, source: readFileSync(`${dir}/${name}`) });
      }
      // The fonts the site ships for new text (Noto, SIL Open Font License): the
      // Latin, Greek and Cyrillic ones, and the CJK ones (Adobe's copyright).
      for (const name of ["OFL.txt", "OFL-CJK.txt"]) {
        const ofl = here(`engine/fonts/${name}`);
        if (!existsSync(ofl)) this.error(`web/engine/fonts/${name} is missing: run npm run web:engine`);
        this.emitFile({ type: "asset", fileName: `fonts/${name}`, source: readFileSync(ofl) });
      }
    },
  };
}

/** In `web:dev`, serves the engine's files (web/engine/) as they are. Vite would run
 *  pdfium.js and wasm-bindgen's glue through its module transform, and they only
 *  work as the classic scripts the worker loads with importScripts. A build copies
 *  them untouched. */
function rawEngine(): Plugin {
  const types: Record<string, string> = { ".js": "text/javascript", ".wasm": "application/wasm" };
  return {
    name: "novaquire-raw-engine",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // Only plain fetches: `?url` imports of the same files are modules Vite answers.
        const m = /^\/engine\/([\w.-]+)$/.exec(req.url ?? "");
        const file = m && here(`engine/${m[1]}`);
        const ext = m ? m[1].slice(m[1].lastIndexOf(".")) : "";
        if (!file || !types[ext] || !existsSync(file)) return next();
        res.setHeader("Content-Type", types[ext]);
        res.end(readFileSync(file));
      });
    },
  };
}

export default defineConfig({
  root: here("."),
  // theme-boot.js and anything else the desktop UI serves.
  publicDir: here("../public"),
  plugins: [react(), tailwindcss(), notices(), rawEngine()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  resolve: {
    alias: [
      { find: "@tauri-apps/api/core", replacement: here("src/tauri/core.ts") },
      { find: "@tauri-apps/api/event", replacement: here("src/tauri/event.ts") },
      { find: "@tauri-apps/api/window", replacement: here("src/tauri/window.ts") },
      { find: "@tauri-apps/api/app", replacement: here("src/tauri/app.ts") },
    ],
  },
  // The engine worker is a classic script: PDFium's build is loaded with importScripts.
  worker: { format: "iife" },
  server: {
    port: 1430,
    strictPort: true,
    fs: { allow: [here("..")] },
  },
  build: {
    outDir: here("dist"),
    emptyOutDir: true,
  },
});
