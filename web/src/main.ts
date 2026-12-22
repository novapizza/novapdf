// The web version's entry: the desktop app's UI (src/main.tsx), unchanged, with the
// browser stand-ins for Tauri (web/src/tauri, aliased in web/vite.config.ts).

import { watchDrops } from "./host/files";
import "../../src/main";

watchDrops();
