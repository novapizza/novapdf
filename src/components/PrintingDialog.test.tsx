import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PrintingDialog } from "./PrintingDialog";

describe("PrintingDialog", () => {
  it("counts the pages ready and fills the bar to match", () => {
    const { rerender } = render(<PrintingDialog done={0} total={0} onCancel={() => {}} />);
    expect(document.querySelector(".progress-bar")).toHaveStyle({ width: "0%" });

    rerender(<PrintingDialog done={3} total={12} onCancel={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Preparing to print" });
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(dialog).toHaveTextContent("Page 3 of 12.");
    const bar = screen.getByRole("progressbar", { name: "Pages ready" });
    expect(bar).toHaveAttribute("aria-valuenow", "3");
    expect(bar).toHaveAttribute("aria-valuemax", "12");
    expect(bar.querySelector(".progress-bar")).toHaveStyle({ width: "25%" });
  });

  it("cancels", async () => {
    const onCancel = vi.fn();
    render(<PrintingDialog done={1} total={2} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
