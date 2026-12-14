import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Dialog, Name } from "./Dialog";

describe("Dialog", () => {
  it("shows title, body, content and buttons; Esc and the scrim cancel", () => {
    const onCancel = vi.fn();
    const { container } = render(
      <Dialog title="Enter password" body={<>For <Name>a.pdf</Name></>} buttons={<button>Open</button>} onCancel={onCancel}>
        <input aria-label="pw" />
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Enter password" });
    expect(dialog.style.width).toBe("400px");
    expect(screen.getByText("a.pdf").tagName).toBe("STRONG");
    expect(screen.getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(container.firstChild).toHaveClass("z-[60]");
    fireEvent.keyDown(window, { key: "a" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(dialog);
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(container.firstChild as Element);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("nested, wider, and a scrim that doesn't cancel", () => {
    const onCancel = vi.fn();
    const { container } = render(<Dialog title="T" onCancel={onCancel} nested width={560} scrimCancels={false} />);
    expect(container.firstChild).toHaveClass("z-[70]");
    expect(screen.getByRole("dialog").style.width).toBe("560px");
    fireEvent.mouseDown(container.firstChild as Element);
    expect(onCancel).not.toHaveBeenCalled();
  });
});
