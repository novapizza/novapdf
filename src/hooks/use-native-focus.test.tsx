import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useNativeFocus } from "./use-native-focus";

function Host() {
  useNativeFocus();
  return (
    <div>
      <button>btn</button>
      <input aria-label="field" />
      <select aria-label="sel">
        <option>a</option>
        <option>b</option>
      </select>
    </div>
  );
}

afterEach(() => vi.useRealTimers());

describe("useNativeFocus", () => {
  it("Esc blurs a focused button but not a text field or with a modifier", () => {
    render(<Host />);
    const btn = screen.getByText("btn");
    btn.focus();
    fireEvent.keyDown(window, { key: "Escape", metaKey: true });
    expect(btn).toHaveFocus();
    fireEvent.keyDown(window, { key: "a" });
    expect(btn).toHaveFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(btn).not.toHaveFocus();
    const field = screen.getByLabelText("field");
    field.focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(field).toHaveFocus();
    field.blur();
    fireEvent.keyDown(window, { key: "Escape" }); // body: nothing to do
  });

  it("a mouse click or pointer release drops focus from a button; a keyboard click keeps it", () => {
    vi.useFakeTimers();
    render(<Host />);
    const btn = screen.getByText("btn");
    btn.focus();
    fireEvent.click(btn, { detail: 0 });
    expect(btn).toHaveFocus();
    fireEvent.click(btn, { detail: 1 });
    expect(btn).not.toHaveFocus();
    btn.focus();
    fireEvent.pointerUp(btn);
    expect(btn).not.toHaveFocus();
    btn.focus();
    fireEvent.focus(window);
    vi.runAllTimers();
    expect(btn).not.toHaveFocus();
    const field = screen.getByLabelText("field");
    field.focus();
    fireEvent.pointerUp(field);
    expect(field).toHaveFocus();
  });

  it("a select opened with the mouse is marked and gives up focus once picked", () => {
    render(<Host />);
    const sel = screen.getByLabelText("sel") as HTMLSelectElement;
    sel.focus();
    fireEvent.pointerDown(sel);
    expect(sel.dataset.mouseFocus).toBe("");
    fireEvent.change(sel, { target: { value: "b" } });
    expect(sel).not.toHaveFocus();
    expect(sel.dataset.mouseFocus).toBeUndefined();
    // From the keyboard it keeps focus.
    sel.focus();
    fireEvent.pointerDown(sel);
    fireEvent.keyDown(sel, { key: "ArrowDown" });
    fireEvent.change(sel, { target: { value: "a" } });
    expect(sel).toHaveFocus();
    fireEvent.pointerDown(document.body);
    fireEvent.change(screen.getByLabelText("field"), { target: { value: "x" } });
  });
});
