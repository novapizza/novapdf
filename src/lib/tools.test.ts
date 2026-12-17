import { describe, expect, it } from "vitest";
import { type DocMode, type DocTool, MODE_TOOLS, commentsAddable, commentsOn, editsOn, modeFor } from "./tools";

describe("document tools", () => {
  it("Read has the Pointer and the comment tools; Edit has the Pointer, Add text and Equation", () => {
    expect(MODE_TOOLS.read.map((t) => t.key)).toEqual(["pointer", "note", "highlight", "ink"]);
    expect(MODE_TOOLS.read.map((t) => t.label)).toEqual(["Pointer", "Note", "Highlight", "Draw"]);
    expect(MODE_TOOLS.edit.map((t) => t.key)).toEqual(["pointer", "text", "equation"]);
    expect(MODE_TOOLS.edit.map((t) => t.label)).toEqual(["Pointer", "Add text", "Equation"]);
  });

  it("a tool picks its mode; the Pointer keeps the mode it is picked in", () => {
    expect(modeFor("text", "read")).toBe("edit");
    expect(modeFor("equation", "read")).toBe("edit");
    for (const t of ["highlight", "note", "ink"] as DocTool[]) expect(modeFor(t, "edit")).toBe("read");
    expect(modeFor("pointer", "read")).toBe("read");
    expect(modeFor("pointer", "edit")).toBe("edit");
  });

  it("only Edit edits the page", () => {
    expect(editsOn("edit")).toBe(true);
    expect(editsOn("read")).toBe(false);
  });

  it("comments open with every Read tool and with Edit's Pointer; only Read adds them", () => {
    const all: DocTool[] = ["pointer", "text", "highlight", "note", "ink"];
    expect(all.filter((t) => commentsOn("read", t))).toEqual(all);
    expect(all.filter((t) => commentsOn("edit", t))).toEqual(["pointer"]);
    expect((["read", "edit"] as DocMode[]).filter(commentsAddable)).toEqual(["read"]);
  });

  it("tooltips name the keys: V for the Pointer, T for Add text", () => {
    const tip = (m: DocMode, k: DocTool) => MODE_TOOLS[m].find((t) => t.key === k)!.tip;
    expect(tip("read", "pointer")).toMatch(/Pointer.*V/);
    expect(tip("edit", "pointer")).toMatch(/Pointer.*V/);
    expect(tip("edit", "text")).toMatch(/Add text.*T/);
    expect(tip("read", "note")).toBe("Note");
  });
});
