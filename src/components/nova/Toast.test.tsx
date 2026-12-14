import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { TOAST_ACTION, ToastBox, ToastHost, ToastSlot, useLeaving } from "./Toast";
import { dismissToast, toast } from "../../lib/nova/toast";

afterEach(() => {
  act(() => dismissToast());
  vi.useRealTimers();
});

describe("ToastBox", () => {
  it("draws each kind with its fill and icon", () => {
    const { container, rerender } = render(<ToastBox kind="success" icon="success" message="Saved" />);
    expect(screen.getByRole("status")).toHaveClass("bg-success-subtle");
    rerender(<ToastBox kind="error" icon="error" message="Couldn't save" detail="disk full" />);
    expect(screen.getByRole("alert")).toHaveClass("bg-danger-subtle");
    expect(screen.getByText("disk full")).toBeInTheDocument();
    rerender(<ToastBox kind="warning" icon="warning" message="w" />);
    expect(screen.getByRole("status")).toHaveClass("bg-warning-subtle");
    rerender(<ToastBox kind="info" icon="info" message="i" />);
    expect(container.querySelector(".text-accent-text")).not.toBeNull();
    rerender(<ToastBox kind="progress" icon="spinner" message="Saving…" />);
    expect(container.querySelector(".animate-spin")).not.toBeNull();
  });

  it("has an X and an action when given", () => {
    const onClose = vi.fn();
    const { rerender } = render(<ToastBox kind="info" icon="info" message="New update downloaded" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
    rerender(
      <ToastBox
        kind="info"
        icon="info"
        message="m"
        action={<button className={TOAST_ACTION}>Restart</button>}
        onClose={onClose}
        closeLabel="Cancel"
        closeAria="Cancel download"
      />,
    );
    expect(screen.getByRole("button", { name: "Restart" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel download" })).toHaveAttribute("data-tip", "Cancel");
  });
});

describe("ToastHost", () => {
  it("shows the current toast, then lets it leave", () => {
    vi.useFakeTimers();
    render(<ToastHost><p>update</p></ToastHost>);
    expect(screen.getByText("update")).toBeInTheDocument();
    act(() => void toast("Saved to Documents"));
    expect(screen.getByText("Saved to Documents")).toBeInTheDocument();
    act(() => dismissToast());
    // Still there while it leaves.
    expect(screen.getByText("Saved to Documents").closest(".toast-out")).not.toBeNull();
    act(() => void vi.advanceTimersByTime(300));
    expect(screen.queryByText("Saved to Documents")).toBeNull();
  });

  it("ToastSlot plays the entrance or the exit", () => {
    const { container, rerender } = render(<ToastSlot>x</ToastSlot>);
    expect(container.firstChild).toHaveClass("toast-in");
    rerender(<ToastSlot leaving>x</ToastSlot>);
    expect(container.firstChild).toHaveClass("toast-out");
  });

  it("useLeaving leaves at once under reduced motion", () => {
    vi.useFakeTimers();
    const mm = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    const { result, rerender } = renderHook(({ v }: { v: { id: number } | null }) => useLeaving(v, (x) => x.id), {
      initialProps: { v: null as { id: number } | null },
    });
    expect(result.current).toEqual({ shown: null, leaving: false });
    rerender({ v: { id: 1 } });
    expect(result.current.shown).toEqual({ id: 1 });
    rerender({ v: null });
    expect(result.current.leaving).toBe(true);
    act(() => void vi.advanceTimersByTime(0));
    expect(result.current.shown).toBeNull();
    mm.mockRestore();
  });
});
