import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { cleanError, dismissToast, toast, toastError, updateToast, useToast } from "./toast";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  dismissToast();
  vi.useRealTimers();
});

describe("cleanError", () => {
  it("reads an AppError's summary and remediation", () => {
    expect(cleanError({ summary: "Disk full" })).toBe("Disk full");
    expect(cleanError({ summary: "Disk full", remediation: "Free some space" })).toBe("Disk full. Free some space");
    expect(cleanError({ summary: "Disk full", remediation: null })).toBe("Disk full");
  });

  it("strips IPC and error-class prefixes from errors and strings", () => {
    expect(cleanError(new Error("Error invoking remote method 'save': TypeError: bad path"))).toBe("bad path");
    expect(cleanError("RangeError: too big")).toBe("too big");
    expect(cleanError("plain")).toBe("plain");
  });

  it("gives nothing for empty or unknown reasons", () => {
    expect(cleanError(undefined)).toBeUndefined();
    expect(cleanError(42)).toBeUndefined();
    expect(cleanError("")).toBeUndefined();
    expect(cleanError("Error:   ")).toBeUndefined();
  });
});

describe("toast", () => {
  it("shows one toast at a time and hides a result after 2.5 seconds", () => {
    const { result } = renderHook(() => useToast());
    expect(result.current).toBeNull();
    let first = 0;
    act(() => {
      first = toast("Saved to Documents");
    });
    expect(result.current).toMatchObject({ id: first, kind: "success", icon: "success", message: "Saved to Documents" });
    expect(result.current?.detail).toBeUndefined();
    act(() => {
      toast("Text copied");
    });
    expect(result.current?.message).toBe("Text copied");
    act(() => vi.advanceTimersByTime(2499));
    expect(result.current).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBeNull();
  });

  it("keeps an error with a reason for 4 seconds, the reason on its own line", () => {
    const { result } = renderHook(() => useToast());
    act(() => toastError("Couldn't save", new Error("disk full")));
    expect(result.current).toMatchObject({ kind: "error", icon: "error", message: "Couldn't save", detail: "disk full" });
    act(() => vi.advanceTimersByTime(3999));
    expect(result.current).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBeNull();
  });

  it("drops a reason that repeats the message", () => {
    const { result } = renderHook(() => useToast());
    act(() => toastError("Couldn't save", "Couldn't save"));
    expect(result.current?.detail).toBeUndefined();
    act(() => toastError("Couldn't save"));
    expect(result.current?.detail).toBeUndefined();
  });

  it("keeps a wait until replaced and takes a custom icon, duration and buttons", () => {
    const { result } = renderHook(() => useToast());
    act(() => {
      toast("Saving…", { kind: "progress" });
    });
    expect(result.current).toMatchObject({ kind: "progress", icon: "spinner" });
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current?.message).toBe("Saving…");

    const onClose = vi.fn();
    act(() => {
      toast("New update downloaded", {
        kind: "info",
        icon: "download",
        duration: 0,
        action: "Restart",
        onClose,
        closeLabel: "Cancel",
        closeAria: "Cancel the download",
      });
    });
    expect(result.current).toMatchObject({
      kind: "info",
      icon: "download",
      action: "Restart",
      onClose,
      closeLabel: "Cancel",
      closeAria: "Cancel the download",
    });
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current).not.toBeNull();

    act(() => {
      toast("Text doesn't fit", { kind: "warning", duration: 100 });
    });
    expect(result.current?.icon).toBe("warning");
    act(() => vi.advanceTimersByTime(100));
    expect(result.current).toBeNull();
  });

  it("updates the shown toast in place, and not a replaced one", () => {
    const { result } = renderHook(() => useToast());
    let id = 0;
    act(() => {
      id = toast("Opening (1 of 3)…", { kind: "progress" });
    });
    act(() => updateToast(id, "Opening (2 of 3)…"));
    expect(result.current).toMatchObject({ id, message: "Opening (2 of 3)…" });
    act(() => {
      toast("Opened 3 files");
    });
    act(() => updateToast(id, "Opening (3 of 3)…"));
    expect(result.current?.message).toBe("Opened 3 files");
    act(() => dismissToast());
    act(() => updateToast(id, "late"));
    expect(result.current).toBeNull();
  });

  it("dismisses at once, and twice is harmless", () => {
    const { result, unmount } = renderHook(() => useToast());
    act(() => {
      toast("Saved");
    });
    act(() => dismissToast());
    expect(result.current).toBeNull();
    act(() => dismissToast());
    expect(result.current).toBeNull();
    unmount();
  });
});
