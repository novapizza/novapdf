import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { useModalEsc } from "./use-modal-esc";

function Modal({ open, onClose }: { open: boolean; onClose: () => void }) {
  useModalEsc(open, onClose);
  return null;
}

describe("useModalEsc", () => {
  it("closes only the topmost open modal, one per press", () => {
    const a = vi.fn();
    const b = vi.fn();
    const { rerender, unmount } = render(
      <>
        <Modal open onClose={a} />
        <Modal open onClose={b} />
      </>,
    );
    fireEvent.keyDown(window, { key: "x" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    rerender(
      <>
        <Modal open onClose={a} />
        <Modal open={false} onClose={b} />
      </>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(a).toHaveBeenCalledTimes(1);
    unmount();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(a).toHaveBeenCalledTimes(1);
  });
});
