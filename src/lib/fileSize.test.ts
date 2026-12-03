import { describe, expect, it } from "vitest";
import { formatBytes, sizeChange } from "./fileSize";

describe("formatBytes", () => {
  it("uses the largest unit that keeps a short number", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1000)).toBe("1.0 KB");
    expect(formatBytes(840_000)).toBe("840 KB");
    expect(formatBytes(999_600)).toBe("1.0 MB");
    expect(formatBytes(12_400_000)).toBe("12 MB");
    expect(formatBytes(3_140_000)).toBe("3.1 MB");
    expect(formatBytes(2_500_000_000)).toBe("2.5 GB");
    expect(formatBytes(5_000_000_000_000)).toBe("5000 GB");
  });

  it("does not print nonsense for bad input", () => {
    expect(formatBytes(-1)).toBe("?");
    expect(formatBytes(Number.NaN)).toBe("?");
  });
});

describe("sizeChange", () => {
  it("gives both sizes and the saving", () => {
    expect(sizeChange(12_400_000, 3_100_000)).toBe("12 MB → 3.1 MB (75% smaller)");
  });

  it("says so when the file did not get smaller", () => {
    expect(sizeChange(4_100_000, 4_300_000)).toBe("4.1 MB → 4.3 MB (no smaller than the original)");
    expect(sizeChange(1000, 999)).toBe("1.0 KB → 999 B (no smaller than the original)");
  });

  it("gives only the new size when the original is unknown", () => {
    expect(sizeChange(undefined, 3_100_000)).toBe("3.1 MB");
    expect(sizeChange(0, 500)).toBe("500 B");
  });
});
