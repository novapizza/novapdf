import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let ch: typeof import("./coverHold");
let tauriMock: typeof import("../test/tauri").tauriMock;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ch = await import("./coverHold");
  tauriMock = (await import("../test/tauri")).tauriMock;
  tauriMock.handle("release_cover_hold", () => undefined);
});
afterEach(() => vi.useRealTimers());

const releases = () => tauriMock.calls("release_cover_hold").length;

describe("coverHold", () => {
  it("lets go after the linger", () => {
    ch.takeHold(1);
    ch.letGo(1);
    vi.advanceTimersByTime(ch.HOLD_LINGER_MS - 1);
    expect(releases()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(releases()).toBe(1);
    expect(ch.holder()).toBeNull();
  });

  it("taking it back cancels the let-go", () => {
    ch.takeHold(1);
    ch.letGo(1);
    ch.takeHold(1);
    vi.advanceTimersByTime(5000);
    expect(releases()).toBe(0);
    expect(ch.holder()).toBe(1);
  });

  it("another card's hold isn't dropped by a late let-go", () => {
    ch.takeHold(1);
    ch.letGo(1);
    ch.takeHold(2);
    vi.advanceTimersByTime(5000);
    expect(releases()).toBe(0);
    expect(ch.holder()).toBe(2);
  });

  it("ignores a let-go from a card that holds nothing", () => {
    ch.takeHold(1);
    ch.letGo(2);
    vi.advanceTimersByTime(5000);
    expect(releases()).toBe(0);
  });

  it("releaseNow releases once, and only when something is held", () => {
    ch.releaseNow();
    expect(releases()).toBe(0);
    ch.takeHold(1);
    ch.letGo(1);
    ch.releaseNow();
    ch.releaseNow();
    vi.advanceTimersByTime(5000);
    expect(releases()).toBe(1);
    expect(ch.holder()).toBeNull();
  });
});
