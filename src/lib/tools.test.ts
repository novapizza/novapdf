import { describe, expect, it } from "vitest";
import { DOC_TOOLS, type DocTool, commentsOn, editsOn } from "./tools";

describe("document tools", () => {
  it("lists the five tools in the bar's order: one Pointer instead of Hand, Select text and Edit text", () => {
    // Jasper, 2026-12-11: Pointer, Add text, Note, Highlight, Draw.
    expect(DOC_TOOLS.map((t) => t.key)).toEqual(["pointer", "text", "note", "highlight", "ink"]);
    expect(DOC_TOOLS.map((t) => t.label)).toEqual(["Pointer", "Add text", "Note", "Highlight", "Draw"]);
  });

  it("the Pointer edits and comments; Add text only edits; the drawing tools only comment", () => {
    const all: DocTool[] = ["pointer", "text", "highlight", "note", "ink"];
    expect(all.filter(editsOn)).toEqual(["pointer", "text"]);
    expect(all.filter(commentsOn)).toEqual(["pointer", "highlight", "note", "ink"]);
  });

  it("tooltips name the keys: V for the Pointer, T for Add text", () => {
    const tip = (k: DocTool) => DOC_TOOLS.find((t) => t.key === k)!.tip;
    expect(tip("pointer")).toMatch(/Pointer.*V/);
    expect(tip("text")).toMatch(/Add text.*T/);
    expect(tip("note")).toBe("Note");
  });
});
