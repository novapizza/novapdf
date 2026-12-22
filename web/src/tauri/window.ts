// The browser stand-in for @tauri-apps/api/window. A tab has no native window: its
// close guard is the page's own `beforeunload` (see App.tsx), and there is no
// native theme to set.

type Unlisten = () => void;

const win = {
  async onCloseRequested(_handler: (event: { preventDefault(): void }) => unknown): Promise<Unlisten> {
    return () => {};
  },
  async setTheme(_theme: unknown): Promise<void> {},
  async setBackgroundColor(_color: unknown): Promise<void> {},
};

export function getCurrentWindow() {
  return win;
}
