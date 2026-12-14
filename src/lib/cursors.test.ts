import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCursorCache, highlightCursor } from "./cursors";

// jsdom has no canvas: a stand-in that records what is drawn.
let drawn: { fillStyle: string[]; size: number[]; band: number[][]; rounded: number };
beforeEach(() => {
  drawn = { fillStyle: [], size: [], band: [], rounded: 0 };
  clearCursorCache();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    drawn.size.push(this.width);
    const ctx = {
      scale: vi.fn(),
      beginPath: vi.fn(),
      fillRect: (...a: number[]) => drawn.band.push(a),
      roundRect: () => drawn.rounded++,
      fill: vi.fn(),
      stroke: vi.fn(),
      set fillStyle(v: string) {
        drawn.fillStyle.push(v);
      },
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "",
      lineJoin: "",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetY: 0,
    };
    return ctx as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (this: HTMLCanvasElement) {
    return `data:image/png;base64,W${this.width}`;
  });
  vi.stubGlobal("Path2D", class {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("highlightCursor", () => {
  it("draws the I-beam over a band of the highlight colour, at 1x and 2x, hotspot in the I-beam", () => {
    const c = highlightCursor([255, 235, 59]);
    expect(drawn.size).toEqual([24, 48]);
    expect(drawn.fillStyle).toContain("rgb(255, 235, 59)");
    // The band: square corners, running vertically behind the I-beam's stem (x 7.4).
    expect(drawn.rounded).toBe(0);
    const [x, , w, h] = drawn.band[0];
    expect(h).toBeGreaterThan(w);
    expect(x).toBeLessThan(7.4);
    expect(x + w).toBeGreaterThan(7.4);
    expect(c).toBe('-webkit-image-set(url("data:image/png;base64,W24") 1x, url("data:image/png;base64,W48") 2x) 7 11, text');
  });

  it("draws each colour once", () => {
    highlightCursor([0, 200, 0]);
    highlightCursor([0, 200, 0]);
    expect(drawn.size).toEqual([24, 48]);
    highlightCursor([255, 0, 0]);
    expect(drawn.size).toEqual([24, 48, 24, 48]);
  });

  it("falls back to the plain text cursor where nothing can be drawn", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(highlightCursor([1, 2, 3])).toBe("text");
  });
});
