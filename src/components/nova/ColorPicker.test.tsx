import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ColorPicker } from "./ColorPicker";

const box = { left: 0, top: 0, width: 200, height: 120, right: 200, bottom: 120, x: 0, y: 0, toJSON() {} } as DOMRect;

function stubCanvas() {
  const putImageData = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData,
      }) as unknown as CanvasRenderingContext2D,
  );
  return putImageData;
}

function setup(kind: "accent" | "dark" = "dark") {
  const onPreview = vi.fn();
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(<ColorPicker kind={kind} initial={kind === "dark" ? "#131926" : "#2563eb"} onPreview={onPreview} onPick={onPick} onClose={onClose} label="dark base" />);
  const field = screen.getByLabelText("Strength and brightness");
  const strip = screen.getByLabelText("Hue");
  field.getBoundingClientRect = () => box;
  strip.getBoundingClientRect = () => ({ ...box, height: 12, bottom: 12 });
  return { onPreview, onPick, onClose, field, strip };
}

describe("ColorPicker", () => {
  let put: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    put = stubCanvas();
  });

  it("draws the field and the hue strip", () => {
    setup();
    expect(put).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog", { name: "Custom dark base" })).toBeInTheDocument();
  });

  it("a drag on the field previews and the release picks", () => {
    const { field, onPreview, onPick } = setup();
    fireEvent.pointerDown(field, { clientX: 50, clientY: 30, pointerId: 1 });
    fireEvent.pointerMove(field, { clientX: 300, clientY: -10, buttons: 1 });
    const last = onPreview.mock.calls.at(-1)![0];
    expect(last).toMatch(/^#[0-9a-f]{6}$/);
    fireEvent.pointerUp(field);
    expect(onPick).toHaveBeenCalledWith(last);
    // Ended once only.
    fireEvent.pointerUp(field);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("a drag on the strip moves the hue; a move with no button ends it", () => {
    const { strip, onPreview, onPick } = setup("accent");
    fireEvent.pointerDown(strip, { clientX: 100, clientY: 6, pointerId: 1 });
    expect(onPreview).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(strip, { clientX: 150, buttons: 0 });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toBe(onPreview.mock.calls[0][0]);
  });

  it("a release lost outside ends the drag", () => {
    const { field, onPick } = setup();
    fireEvent.pointerDown(field, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(window, { buttons: 1 });
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.pointerMove(window, { buttons: 0 });
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("closes on a press outside, Esc and a resize", () => {
    const { onClose, field } = setup();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "a" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent(window, new Event("resize"));
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent.pointerDown(field, { pointerId: 1 });
    fireEvent(field, new Event("lostpointercapture"));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
