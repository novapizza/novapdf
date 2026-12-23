import { afterEach, describe, expect, it, vi } from "vitest";
import { isWeb } from "./platform";

afterEach(() => vi.unstubAllEnvs());

describe("isWeb", () => {
  it("is false for the desktop app and the tests", () => {
    expect(isWeb()).toBe(false);
  });

  it("is true when the web build sets VITE_PLATFORM", () => {
    vi.stubEnv("VITE_PLATFORM", "web");
    expect(isWeb()).toBe(true);
  });
});
