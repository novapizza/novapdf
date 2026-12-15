import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { DEFAULT_PREFS, loadPrefs, usePrefs, zoomFor } from "./prefs";

const KEY = "novapdf.prefs";

describe("prefs", () => {
  it("defaults when nothing is stored", () => {
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    expect(DEFAULT_PREFS.sanitize).toBe(true);
  });

  it("reads stored values and drops ones it does not understand", () => {
    localStorage.setItem(KEY, JSON.stringify({ sanitize: false, startup: "last", openIn: "replace", zoom: "page", openView: "grid" }));
    expect(loadPrefs()).toEqual({ sanitize: false, startup: "last", openIn: "replace", zoom: "page", openView: "grid" });
    localStorage.setItem(KEY, JSON.stringify({ sanitize: "no", startup: "never", zoom: 3, openView: "library", showStrip: null }));
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    // Stored before the restyle: the Library is Home; Read and Edit stay as they were.
    localStorage.setItem(KEY, JSON.stringify({ startup: "library", openView: "read" }));
    expect(loadPrefs()).toMatchObject({ startup: "home", openView: "read" });
    localStorage.setItem(KEY, JSON.stringify({ openView: "edit" }));
    expect(loadPrefs().openView).toBe("edit");
    // Stored by 0.5.x's merged view: it opened files ready to read.
    localStorage.setItem(KEY, JSON.stringify({ openView: "doc" }));
    expect(loadPrefs().openView).toBe("read");
    for (const bad of ["not json", "[]", "null", "7"]) {
      localStorage.setItem(KEY, bad);
      expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    }
  });

  it("usePrefs merges a change and stores it", () => {
    const { result } = renderHook(() => usePrefs());
    expect(result.current[0]).toEqual(DEFAULT_PREFS);
    act(() => result.current[1]({ zoom: "actual" }));
    act(() => result.current[1]({ sanitize: false }));
    expect(result.current[0]).toEqual({ ...DEFAULT_PREFS, zoom: "actual", sanitize: false });
    expect(loadPrefs()).toEqual({ ...DEFAULT_PREFS, zoom: "actual", sanitize: false });
  });

  it("usePrefs keeps working when storage is blocked", () => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("blocked");
    };
    try {
      const { result } = renderHook(() => usePrefs());
      act(() => result.current[1]({ openIn: "replace" }));
      expect(result.current[0].openIn).toBe("replace");
    } finally {
      Storage.prototype.setItem = set;
    }
  });

  it("zoomFor: fit width is 1, actual size is the printed size, fit page shows the whole page", () => {
    const page = { width: 600, height: 800 };
    const room = { width: 1200, height: 800 };
    expect(zoomFor("width", 2, page, room, 4 / 3)).toBe(1);
    expect(zoomFor("actual", 2, page, room, 4 / 3)).toBeCloseTo(2 / 3);
    // The page fits at scale 1 (its height); fit-width is 2, so half of it.
    expect(zoomFor("page", 2, page, room, 4 / 3)).toBe(0.5);
    // Never larger than fit-width.
    expect(zoomFor("page", 0.5, page, room, 4 / 3)).toBe(1);
    // Nothing measured yet: fit width.
    expect(zoomFor("page", 0, page, room, 4 / 3)).toBe(1);
    expect(zoomFor("page", 2, page, { width: 0, height: 0 }, 4 / 3)).toBe(1);
  });
});
