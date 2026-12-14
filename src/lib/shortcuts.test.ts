import { describe, expect, it } from "vitest";
import { SHORTCUTS } from "./shortcuts";
import { keyParts } from "./keys";

describe("SHORTCUTS", () => {
  it("groups the keys as Settings › Shortcuts lists them", () => {
    expect(SHORTCUTS.map((g) => g.group)).toEqual(["Files", "Views", "Pages", "Comments", "Edit"]);
  });

  it("gives every row a unique label in its group and at least one key", () => {
    for (const g of SHORTCUTS) {
      const labels = g.items.map((i) => i.label);
      expect(new Set(labels).size).toBe(labels.length);
      for (const item of g.items) {
        expect(item.keys.length).toBeGreaterThan(0);
        for (const k of item.keys) {
          // lib/keys.ts format: parts joined by "+", none empty.
          expect(k.split("+").every(Boolean)).toBe(true);
          expect(keyParts(k, true).length).toBe(k.split("+").length);
        }
      }
    }
  });

  it("keeps the app's main keys", () => {
    const all = Object.fromEntries(SHORTCUTS.flatMap((g) => g.items.map((i) => [`${g.group}/${i.label}`, i.keys])));
    expect(all["Files/Open PDF"]).toEqual(["Mod+O"]);
    expect(all["Files/Merge PDFs"]).toEqual(["Mod+Shift+O"]);
    expect(all["Files/Save as…"]).toEqual(["Mod+S"]);
    expect(all["Views/Open commands"]).toEqual(["Mod+K"]);
    expect(all["Views/Open settings"]).toEqual(["Mod+,"]);
    expect(all["Views/Fit width"]).toEqual(["Mod+0"]);
    expect(all["Edit/Redo"]).toEqual(["Mod+Y", "Mod+Shift+Z"]);
  });

  it("names what the keys do today: Esc never changes the tool", () => {
    const all = Object.fromEntries(SHORTCUTS.flatMap((g) => g.items.map((i) => [`${g.group}/${i.label}`, i.keys])));
    expect(all["Edit/Pointer"]).toEqual(["V"]);
    expect(all["Edit/Edit text box"]).toEqual(["Enter"]);
    expect(all["Edit/Deselect"]).toEqual(["Esc"]);
    expect(all["Comments/Move note or drawing"]).toEqual(["Arrows"]);
    expect(Object.keys(all).some((k) => /Hand|Leave Edit/.test(k))).toBe(false);
  });
});
