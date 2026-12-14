import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { SHOW_THEME_BUTTON_KEY, useShowThemeButton } from "./use-theme-button";

describe("useShowThemeButton", () => {
  it("is on by default", () => {
    const { result } = renderHook(() => useShowThemeButton());
    expect(result.current[0]).toBe(true);
  });

  it("saves a change and every user of the hook follows", () => {
    const a = renderHook(() => useShowThemeButton());
    const b = renderHook(() => useShowThemeButton());
    act(() => a.result.current[1](false));
    expect(localStorage.getItem(SHOW_THEME_BUTTON_KEY)).toBe("false");
    expect(a.result.current[0]).toBe(false);
    expect(b.result.current[0]).toBe(false);
    act(() => b.result.current[1](true));
    expect(a.result.current[0]).toBe(true);
    b.unmount();
    a.unmount();
  });

  it("reads a saved value", () => {
    localStorage.setItem(SHOW_THEME_BUTTON_KEY, "false");
    const { result } = renderHook(() => useShowThemeButton());
    expect(result.current[0]).toBe(false);
  });

  it("stays shown when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useShowThemeButton());
    expect(result.current[0]).toBe(true);
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(true);
  });
});
