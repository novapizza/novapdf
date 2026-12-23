// The web version's entry: the desktop app's UI (src/main.tsx), unchanged, with the
// browser stand-ins for Tauri (web/src/tauri, aliased in web/vite.config.ts).

import { watchDrops } from "./host/files";
import { watchLaunches } from "./host/launch";
import "../../src/main";

watchDrops();
watchLaunches();

// Offline use and installing: the service worker a build makes (web/vite.config.ts).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("No offline copy:", e));
}
