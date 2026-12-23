// The web version: the desktop app's UI (src/) built for a browser. Imports of
// @tauri-apps/api go to the browser stand-ins in web/src/tauri, which answer the
// UI's commands with the PDF engine running as WebAssembly in a Web Worker.
//
// The engine's files (web/engine/) come from `npm run web:engine`.

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createHash } from "node:crypto";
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

/** Makes the site an app that can be installed and works offline (a build only):
 *  - manifest.webmanifest, with the app's icons, and a file handler so an installed
 *    app is offered to open PDFs ("Open with" on the desktop), which arrive through
 *    `launchQueue` (web/src/host/launch.ts);
 *  - sw.js, a service worker that keeps the page, the UI and the engine for offline
 *    use. They are fetched once, when it installs; the fonts for new text (up to
 *    11 MB each) only as they are used, as the page fetches them anyway.
 *  A new build's worker waits until no tab of the old one is open, so a page being
 *  edited never loses the files it was loaded with. */
function installable(): Plugin {
  const icons = [
    { src: "../src-tauri/icons/128x128@2x.png", out: "icons/256.png", size: "256x256" },
    { src: "../src-tauri/icons/icon.png", out: "icons/512.png", size: "512x512" },
  ];
  return {
    name: "novaquire-installable",
    apply: "build",
    transformIndexHtml() {
      return [
        { tag: "link", attrs: { rel: "manifest", href: "/manifest.webmanifest" }, injectTo: "head" },
        { tag: "link", attrs: { rel: "icon", href: "/icons/256.png" }, injectTo: "head" },
        { tag: "meta", attrs: { name: "theme-color", content: "#0e0e0e" }, injectTo: "head" },
      ];
    },
    generateBundle(_, bundle) {
      for (const i of icons) this.emitFile({ type: "asset", fileName: i.out, source: readFileSync(here(i.src)) });
      const manifest = {
        name: "NovaQuire",
        short_name: "NovaQuire",
        description: "Edit PDFs in your browser. Files never leave your device.",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#0e0e0e",
        theme_color: "#0e0e0e",
        icons: icons.map((i) => ({ src: `/${i.out}`, sizes: i.size, type: "image/png" })),
        file_handlers: [{ action: "/", accept: { "application/pdf": [".pdf"] } }],
      };
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify(manifest, null, 2) });

      const files = Object.keys(bundle).filter((f) => !f.endsWith(".map"));
      const fonts = files.filter((f) => f.endsWith(".ttf")).map((f) => `/${f}`);
      const precache = ["/", ...files.filter((f) => !f.endsWith(".ttf") && f !== "index.html").map((f) => `/${f}`), "/theme-boot.js", "/manifest.webmanifest", ...icons.map((i) => `/${i.out}`)];
      const version = createHash("sha256").update(JSON.stringify([precache, fonts])).digest("hex").slice(0, 12);
      this.emitFile({ type: "asset", fileName: "sw.js", source: serviceWorker(version, precache, fonts) });
    },
  };
}

/** The service worker's source. Plain script: it runs on its own, not in the bundle. */
function serviceWorker(version: string, precache: string[], fonts: string[]): string {
  return `// Generated by web/vite.config.ts (installable). Keeps the site for offline use.
const APP = "novaquire-app-${version}";
const FONTS = "novaquire-fonts";
const PRECACHE = ${JSON.stringify(precache)};
const SHIPPED_FONTS = new Set(${JSON.stringify(fonts)});

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("novaquire-app-") && key !== APP) await caches.delete(key);
      }
      // Fonts of older builds go; this build's stay.
      const fonts = await caches.open(FONTS);
      for (const req of await fonts.keys()) {
        if (!SHIPPED_FONTS.has(new URL(req.url).pathname)) await fonts.delete(req);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  // The page: the network first, so a new build shows when online; the kept copy offline.
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match("/", { cacheName: APP, ignoreVary: true })));
    return;
  }
  if (SHIPPED_FONTS.has(url.pathname)) {
    e.respondWith(
      caches.open(FONTS).then(async (c) => {
        const hit = await c.match(req, { ignoreVary: true });
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) await c.put(req, res.clone());
        return res;
      }),
    );
    return;
  }
  // ignoreVary: scripts are asked for with an Origin header, the kept copies without.
  e.respondWith(caches.match(req, { cacheName: APP, ignoreVary: true }).then((hit) => hit || fetch(req)));
});
`;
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
  plugins: [react(), tailwindcss(), notices(), installable(), rawEngine()],
  // VITE_PLATFORM: what the UI asks with isWeb() (src/lib/platform.ts).
  define: { __APP_VERSION__: JSON.stringify(version), "import.meta.env.VITE_PLATFORM": JSON.stringify("web") },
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
