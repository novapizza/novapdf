import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { tauriMock } from "../test/tauri";

type Mod = typeof import("./interfaceSize");
let mod: Mod;

beforeEach(async () => {
  // Module state (the current factor, started once per window) starts fresh.
  vi.resetModules();
  mod = await import("./interfaceSize");
});

afterEach(() => {
  vi.restoreAllMocks();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("interfaceSize", () => {
  it("lists the four steps", () => {
    expect(mod.INTERFACE_SIZES).toEqual([1, 1.1, 1.25, 1.5]);
  });

  it("steps up and down through the four steps, null at either end", () => {
    expect(mod.stepInterfaceSize(1, 1)).toBe(1.1);
    expect(mod.stepInterfaceSize(1.25, 1)).toBe(1.5);
    expect(mod.stepInterfaceSize(1.5, 1)).toBeNull();
    expect(mod.stepInterfaceSize(1.25, -1)).toBe(1.1);
    expect(mod.stepInterfaceSize(1, -1)).toBeNull();
    // A factor between steps goes to the nearest step that way.
    expect(mod.stepInterfaceSize(1.2, 1)).toBe(1.25);
    expect(mod.stepInterfaceSize(1.2, -1)).toBe(1.1);
  });

  it("starts at 1, reads the saved factor once and follows changes from Rust", async () => {
    tauriMock.handle("interface_size_get", () => 1.25);
    const { result } = renderHook(() => mod.useInterfaceSize());
    expect(result.current).toBe(1);
    mod.initInterfaceSize();
    mod.initInterfaceSize(); // a second call does nothing
    await waitFor(() => expect(result.current).toBe(1.25));
    expect(tauriMock.calls("interface_size_get")).toHaveLength(1);
    await flush();
    act(() => tauriMock.emit("interface-size", 1.5));
    expect(result.current).toBe(1.5);
  });

  it("keeps 1 when Rust can't be reached", async () => {
    // No handler: the fake rejects the command.
    mod.initInterfaceSize();
    await flush();
    const { result } = renderHook(() => mod.useInterfaceSize());
    expect(result.current).toBe(1);
  });

  it("ignores a listen that fails", async () => {
    const event = await import("@tauri-apps/api/event");
    vi.mocked(event.listen).mockRejectedValueOnce(new Error("no events"));
    tauriMock.handle("interface_size_get", () => 1.1);
    mod.initInterfaceSize();
    const { result } = renderHook(() => mod.useInterfaceSize());
    await waitFor(() => expect(result.current).toBe(1.1));
  });

  it("sets a size through Rust and shows what Rust kept", async () => {
    tauriMock.handle("interface_size_set", (args) => args.factor);
    const { result, unmount } = renderHook(() => mod.useInterfaceSize());
    mod.setInterfaceSize(1.1);
    await waitFor(() => expect(result.current).toBe(1.1));
    expect(tauriMock.calls("interface_size_set")).toEqual([{ factor: 1.1 }]);
    unmount();
  });

  it("keeps the size when setting fails", async () => {
    const { result } = renderHook(() => mod.useInterfaceSize());
    mod.setInterfaceSize(1.5);
    await flush();
    expect(result.current).toBe(1);
  });
});
