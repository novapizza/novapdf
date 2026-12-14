import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  CSS_KEY, PICKS_KEY, initThemePicks, loadPicks, previewPicks, savePicks, savedWindowBackground, useThemePicks,
} from "./use-theme-picks";
import { NO_PICKS, WINDOW_BACKGROUND, themeCss } from "../lib/nova/theme-colors";

const style = () => document.getElementById("nova-theme");

afterEach(() => {
  style()?.remove();
  document.documentElement.classList.remove("light");
});

describe("use-theme-picks", () => {
  it("loads saved picks, dropping malformed values", () => {
    expect(loadPicks()).toEqual(NO_PICKS);
    localStorage.setItem(PICKS_KEY, "not json");
    expect(loadPicks()).toEqual(NO_PICKS);
    localStorage.setItem(PICKS_KEY, "42");
    expect(loadPicks()).toEqual(NO_PICKS);
    localStorage.setItem(PICKS_KEY, JSON.stringify({ accent: "#2563EB", lightBase: "red", darkBase: null }));
    expect(loadPicks()).toEqual({ accent: "#2563eb", lightBase: null, darkBase: null });
  });

  it("saves picks, writes the CSS and tells listeners", () => {
    const { result } = renderHook(() => useThemePicks());
    expect(result.current).toEqual(NO_PICKS);
    const picks = { accent: "#2563eb", lightBase: null, darkBase: null };
    act(() => savePicks(picks));
    expect(result.current).toEqual(picks);
    expect(JSON.parse(localStorage.getItem(PICKS_KEY)!)).toEqual(picks);
    expect(localStorage.getItem(CSS_KEY)).toBe(themeCss(picks));
    expect(style()!.textContent).toBe(themeCss(picks));
    // Same CSS again leaves the element alone.
    act(() => savePicks(picks));
  });

  it("previews without saving the picks", () => {
    document.documentElement.classList.add("light");
    const picks = { accent: null, lightBase: "#eef3fb", darkBase: null };
    previewPicks(picks);
    expect(localStorage.getItem(PICKS_KEY)).toBeNull();
    expect(localStorage.getItem(CSS_KEY)).toBe(themeCss(picks));
    expect(style()!.textContent).toContain("html.light.light");
  });

  it("keeps working when storage or the maths fail", () => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("blocked");
    };
    try {
      savePicks({ accent: "#2563eb", lightBase: null, darkBase: null });
      previewPicks({ accent: "#2563eb", lightBase: null, darkBase: null });
      expect(style()!.textContent).toContain("--color-accent");
    } finally {
      Storage.prototype.setItem = orig;
    }
    // A pick themeCss can't take: no CSS, no throw.
    savePicks({ accent: { bad: true } as unknown as string, lightBase: null, darkBase: null });
  });

  it("gives the window background with the saved picks", () => {
    expect(savedWindowBackground("dark")).toBe(WINDOW_BACKGROUND.dark);
    localStorage.setItem(PICKS_KEY, JSON.stringify({ accent: null, lightBase: null, darkBase: "#131926" }));
    expect(savedWindowBackground("dark")).not.toBe(WINDOW_BACKGROUND.dark);
  });

  it("init rewrites stale CSS and follows other windows", () => {
    const picks = { accent: "#04872d", lightBase: null, darkBase: null };
    localStorage.setItem(PICKS_KEY, JSON.stringify(picks));
    localStorage.setItem(CSS_KEY, "stale");
    const add = vi.spyOn(window, "addEventListener");
    initThemePicks();
    expect(localStorage.getItem(CSS_KEY)).toBe(themeCss(picks));
    const onStorage = add.mock.calls.find((c) => c[0] === "storage")![1] as (e: Partial<StorageEvent>) => void;
    window.removeEventListener("storage", onStorage as EventListener);
    // Already current: not rewritten.
    initThemePicks();
    window.removeEventListener("storage", add.mock.calls.filter((c) => c[0] === "storage")[1][1] as EventListener);

    const { result } = renderHook(() => useThemePicks());
    onStorage({ key: CSS_KEY, newValue: "x" });
    expect(style()!.textContent).toBe("x");
    onStorage({ key: CSS_KEY, newValue: null });
    expect(style()!.textContent).toBe("");
    const next = { accent: null, lightBase: null, darkBase: "#241510" };
    localStorage.setItem(PICKS_KEY, JSON.stringify(next));
    act(() => onStorage({ key: PICKS_KEY }));
    expect(result.current).toEqual(next);
    onStorage({ key: "other" });
  });

  it("init survives storage that throws", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    initThemePicks();
    get.mockRestore();
  });
});
