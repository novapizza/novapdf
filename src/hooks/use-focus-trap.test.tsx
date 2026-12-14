import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useFocusTrap } from "./use-focus-trap";

function Trap({ open, empty, auto }: { open: boolean; empty?: boolean; auto?: boolean }) {
  const ref = useFocusTrap<HTMLDivElement>(open);
  return (
    <div>
      <button>outside</button>
      {open && (
        <div ref={ref} tabIndex={-1} data-testid="trap">
          {!empty && (
            <>
              <button>first</button>
              <input aria-label="mid" autoFocus={auto} />
              <button>last</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// jsdom has no layout, so offsetParent is null: give every element one.
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return this.parentNode;
  },
});

describe("useFocusTrap", () => {
  it("does nothing while closed", () => {
    render(<Trap open={false} />);
    expect(document.activeElement).toBe(document.body);
  });

  it("focuses the first control, cycles Tab and restores focus on close", () => {
    const outside = () => screen.getByText("outside");
    const { rerender } = render(<Trap open={false} />);
    outside().focus();
    rerender(<Trap open />);
    const first = screen.getByText("first");
    const last = screen.getByText("last");
    expect(first).toHaveFocus();
    const trap = screen.getByTestId("trap");
    fireEvent.keyDown(trap, { key: "a" });
    fireEvent.keyDown(trap, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(trap, { key: "Tab" });
    expect(first).toHaveFocus();
    // In the middle: Tab is left to the browser.
    screen.getByLabelText("mid").focus();
    fireEvent.keyDown(trap, { key: "Tab" });
    fireEvent.keyDown(trap, { key: "Tab", shiftKey: true });
    expect(screen.getByLabelText("mid")).toHaveFocus();
    rerender(<Trap open={false} />);
    expect(outside()).toHaveFocus();
  });

  it("keeps autoFocus inside, and focuses the box when it has no controls", () => {
    const { unmount } = render(<Trap open auto />);
    expect(screen.getByLabelText("mid")).toHaveFocus();
    unmount();
    render(<Trap open empty />);
    const trap = screen.getByTestId("trap");
    expect(trap).toHaveFocus();
    fireEvent.keyDown(trap, { key: "Tab" });
  });
});
