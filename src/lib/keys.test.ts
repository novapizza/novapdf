import { describe, expect, it } from "vitest";
import { composing, isMac, keyParts, keyText, withKey } from "./keys";

describe("keys", () => {
  it("tells macOS from the rest by the platform string", () => {
    expect(isMac("MacIntel")).toBe(true);
    expect(isMac("Win32")).toBe(false);
    expect(isMac("Linux x86_64")).toBe(false);
    // Default argument: jsdom's navigator.platform is not a Mac.
    expect(isMac()).toBe(/^Mac/i.test(navigator.platform));
  });

  it("writes macOS symbols with Control, Option, Shift, Command first", () => {
    expect(keyParts("Mod+Shift+O", true)).toEqual(["⇧", "⌘", "O"]);
    expect(keyParts("Shift+Ctrl+Alt+1", true)).toEqual(["⌃", "⌥", "⇧", "1"]);
    expect(keyParts("Mod+Plus", true)).toEqual(["⌘", "+"]);
    expect(keyParts("Mod+Minus", true)).toEqual(["⌘", "−"]);
    expect(keyParts("Enter", true)).toEqual(["↩"]);
    expect(keyParts("Delete", true)).toEqual(["⌫"]);
    expect(keyParts("Esc", true)).toEqual(["Esc"]);
    expect(keyParts("Ctrl+Tab", true)).toEqual(["⌃", "⇥"]);
    expect(keyParts("R", true)).toEqual(["R"]);
  });

  it("writes Ctrl and names elsewhere, in the given order", () => {
    expect(keyParts("Mod+Shift+O", false)).toEqual(["Ctrl", "Shift", "O"]);
    expect(keyParts("Mod+Plus", false)).toEqual(["Ctrl", "+"]);
    expect(keyParts("Mod+Minus", false)).toEqual(["Ctrl", "−"]);
    expect(keyParts("Delete", false)).toEqual(["Del"]);
    expect(keyParts("Alt+F4", false)).toEqual(["Alt", "F4"]);
    expect(keyParts("Mod+K")).toEqual(keyParts("Mod+K", isMac()));
  });

  it("joins one line of text and puts it in a tooltip", () => {
    expect(keyText("Mod+K", true)).toBe("⌘ K");
    expect(keyText("Mod+K", false)).toBe("Ctrl+K");
    expect(keyText("Mod+K")).toBe(keyText("Mod+K", isMac()));
    expect(withKey("Save as", "Mod+S", true)).toBe("Save as (⌘ S)");
    expect(withKey("Save as", "Mod+S", false)).toBe("Save as (Ctrl+S)");
    expect(withKey("Save as", "Mod+S")).toBe(withKey("Save as", "Mod+S", isMac()));
  });

  it("tells an input method's key presses apart", () => {
    expect(composing({ isComposing: true })).toBe(true);
    // WebKit: the press that ends a composition.
    expect(composing({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(composing({ isComposing: false, keyCode: 13 })).toBe(false);
    expect(composing({ nativeEvent: new KeyboardEvent("keydown", { isComposing: true }) })).toBe(true);
    expect(composing({ nativeEvent: new KeyboardEvent("keydown", { key: "Escape" }) })).toBe(false);
  });
});
