import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { THEME_KEY, setTheme, useTheme } from "./use-theme";

describe("useTheme", () => {
  it("reads html.light, toggles it and saves the pick", () => {
    document.documentElement.classList.remove("light");
    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe("dark");
    act(() => result.current.toggle());
    expect(result.current.theme).toBe("light");
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(localStorage.getItem(THEME_KEY)).toBe("light");
    act(() => result.current.toggle());
    expect(result.current.theme).toBe("dark");
    act(() => setTheme("dark"));
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("still switches when storage throws", () => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("blocked");
    };
    try {
      setTheme("light");
      expect(document.documentElement.classList.contains("light")).toBe(true);
    } finally {
      Storage.prototype.setItem = orig;
      setTheme("dark");
    }
  });
});
