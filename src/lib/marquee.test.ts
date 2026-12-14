import { describe, expect, it } from "vitest";
import { applyMarquee, hitIds, marqueeRect } from "./marquee";

describe("selection rectangle", () => {
  it("spans two corners in any order", () => {
    expect(marqueeRect({ x: 10, y: 40 }, { x: 0, y: 0 })).toEqual({ x: 0, y: 0, width: 10, height: 40 });
    expect(marqueeRect({ x: 0, y: 0 }, { x: 10, y: 40 })).toEqual({ x: 0, y: 0, width: 10, height: 40 });
  });

  it("selects the cards it touches, edges included", () => {
    const cards = [
      { id: "a", rect: { x: 0, y: 0, width: 10, height: 10 } },
      { id: "b", rect: { x: 20, y: 0, width: 10, height: 10 } },
      { id: "c", rect: { x: 0, y: 30, width: 10, height: 10 } },
    ];
    expect(hitIds({ x: 5, y: 5, width: 15, height: 1 }, cards)).toEqual(new Set(["a", "b"]));
    expect(hitIds({ x: 11, y: 11, width: 5, height: 5 }, cards)).toEqual(new Set());
  });

  it("replaces, adds (Shift) or flips (Cmd) the selection it started from", () => {
    const base = new Set(["a", "c"]);
    const hit = new Set(["a", "b"]);
    expect(applyMarquee(base, hit, "replace")).toEqual(new Set(["a", "b"]));
    expect(applyMarquee(base, hit, "add")).toEqual(new Set(["a", "b", "c"]));
    expect(applyMarquee(base, hit, "flip")).toEqual(new Set(["b", "c"]));
  });
});
