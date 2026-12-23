/** Whether this UI runs as the web version: web/vite.config.ts sets VITE_PLATFORM to
 *  "web" at build time. The desktop app and the tests leave it unset. Read on each
 *  call, so a test can switch it with `vi.stubEnv`.
 *
 *  For what a browser can't do at all (interface size, updates) or does in its own
 *  way (Home's first visit). Not for telling Tauri apart at runtime: the tests run
 *  without Tauri too. */
export const isWeb = (): boolean => import.meta.env.VITE_PLATFORM === "web";
