import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EquationEditor } from "./EquationEditor";

const initial = { latex: "x^2", size: 14, color: [0, 0, 0] as [number, number, number] };

function setup(extra: Partial<Parameters<typeof EquationEditor>[0]> = {}) {
  const props = { initial, isNew: true, onCommit: vi.fn(), onCancel: vi.fn(), ...extra };
  render(<EquationEditor {...props} />);
  return props;
}
const latex = () => screen.getByRole("textbox", { name: "LaTeX" });
const preview = () => screen.findByRole("img", { name: "Preview" }, { timeout: 10_000 });

describe("EquationEditor", () => {
  it("previews the LaTeX and inserts it with its size and colour", async () => {
    const p = setup();
    expect(latex()).toHaveFocus();
    expect(screen.getByText("Typesetting…")).toBeInTheDocument();
    const svg = await preview();
    expect(svg.querySelectorAll("path").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole("textbox", { name: "Size" }), { target: { value: "20" } });
    // Out of range: kept as it was.
    fireEvent.change(screen.getByRole("textbox", { name: "Size" }), { target: { value: "0" } });
    await userEvent.click(screen.getByRole("button", { name: "Red" }));
    // The preview takes the colour picked.
    expect(svg.getAttribute("fill")).not.toBe("rgb(0,0,0)");
    await userEvent.click(screen.getByRole("button", { name: "Insert" }));
    expect(p.onCommit).toHaveBeenCalledWith(
      expect.objectContaining({ latex: "x^2", size: 20 }),
      expect.objectContaining({ cmds: expect.any(Array) }),
    );
    expect(vi.mocked(p.onCommit).mock.calls[0][0].color).not.toEqual([0, 0, 0]);
  }, 20_000);

  it("shows a size read from the page to one decimal", () => {
    setup({ initial: { ...initial, size: 10.02 } });
    expect(screen.getByRole("textbox", { name: "Size" })).toHaveValue("10");
  });

  it("Ctrl+Enter inserts once typeset; Esc cancels; keys of an input method are left alone", async () => {
    const p = setup();
    fireEvent.keyDown(latex(), { key: "Enter", ctrlKey: true });
    expect(p.onCommit).not.toHaveBeenCalled(); // not typeset yet
    await preview();
    fireEvent.keyDown(latex(), { key: "Escape", isComposing: true });
    expect(p.onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(latex(), { key: "a" });
    fireEvent.keyDown(latex(), { key: "Enter", ctrlKey: true });
    expect(p.onCommit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(latex(), { key: "Escape" });
    expect(p.onCancel).toHaveBeenCalledTimes(1);
  }, 20_000);

  it("an equation already on the page says Update and can be deleted; Cancel cancels", async () => {
    const onDelete = vi.fn();
    const p = setup({ isNew: false, onDelete });
    await preview();
    expect(screen.getByRole("button", { name: "Update" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(p.onCancel).toHaveBeenCalled();
  }, 20_000);

  it("shows what is wrong, and only the latest LaTeX's result", async () => {
    setup({ initial: { ...initial, latex: "" } });
    expect(await screen.findByRole("alert", {}, { timeout: 10_000 })).toHaveTextContent("Type an equation");
    expect(screen.getByRole("button", { name: "Insert" })).toBeDisabled();
    fireEvent.change(latex(), { target: { value: "\\frac{1}{" } });
    // The old error is not shown for the new LaTeX while it typesets.
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Missing close brace"), { timeout: 10_000 });
  }, 20_000);
});
