import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PrintingDialog } from "./PrintingDialog";

describe("PrintingDialog", () => {
  it("counts the pages ready and fills the meter to match", () => {
    const { rerender } = render(<PrintingDialog done={0} total={0} onCancel={() => {}} />);
    const fill = () => screen.getByRole("progressbar", { name: "Pages ready" }).firstElementChild;
    expect(fill()).toHaveStyle({ width: "0%" });

    rerender(<PrintingDialog done={3} total={12} onCancel={() => {}} />);
    expect(screen.getByRole("dialog", { name: "Preparing to print" })).toHaveTextContent("Page 3 of 12.");
    const bar = screen.getByRole("progressbar", { name: "Pages ready" });
    expect(bar).toHaveAttribute("aria-valuenow", "3");
    expect(bar).toHaveAttribute("aria-valuemax", "12");
    expect(fill()).toHaveStyle({ width: "25%" });
  });

  it("cancels with the button or Esc, never with a stray click", async () => {
    const onCancel = vi.fn();
    render(<PrintingDialog done={1} total={2} onCancel={onCancel} />);
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(onCancel).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
