import { afterEach, describe, expect, it, vi } from "vitest";

const win = vi.hoisted(() => ({
  setTheme: vi.fn(async (_mode: string) => {}),
  setBackgroundColor: vi.fn(async (_color: string) => {}),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));

import { applyNativeTheme } from "./native-theme";

const w = window as unknown as Record<string, unknown>;

afterEach(() => {
  delete w.__TAURI_INTERNALS__;
});

describe("applyNativeTheme", () => {
  it("does nothing outside Tauri", () => {
    applyNativeTheme("dark", "#131313");
    expect(win.setTheme).not.toHaveBeenCalled();
    expect(win.setBackgroundColor).not.toHaveBeenCalled();
  });

  it("sets the window's appearance and background in Tauri", () => {
    w.__TAURI_INTERNALS__ = {};
    applyNativeTheme("light", "#f5f5f5");
    expect(win.setTheme).toHaveBeenCalledWith("light");
    expect(win.setBackgroundColor).toHaveBeenCalledWith("#f5f5f5");
  });

  it("swallows failures from the window", async () => {
    w.__TAURI_INTERNALS__ = {};
    win.setTheme.mockRejectedValueOnce(new Error("no"));
    win.setBackgroundColor.mockRejectedValueOnce(new Error("no"));
    applyNativeTheme("dark", "#131313");
    await new Promise((r) => setTimeout(r, 0));
    expect(win.setTheme).toHaveBeenCalledWith("dark");
  });
});
