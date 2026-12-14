import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ColorSwatches } from "./ColorSwatches";
import { clampAccent } from "../../lib/nova/theme-colors";

const presets = [{ value: "#2563eb", name: "Blue" }, { value: "#04872d", name: "Green" }];

function setup(value: string | null) {
  const onChange = vi.fn();
  const onPreview = vi.fn();
  const utils = render(
    <ColorSwatches kind="accent" label="accent" value={value} defaultColor="#7440d5" presets={presets} clamp={clampAccent} onChange={onChange} onPreview={onPreview} />,
  );
  return { ...utils, onChange, onPreview };
}

describe("ColorSwatches", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => {},
        }) as unknown as CanvasRenderingContext2D,
    );
  });

  it("marks the default and picks presets or the default", () => {
    const { onChange } = setup(null);
    expect(screen.getByRole("button", { name: "Default accent" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Blue accent" }));
    expect(onChange).toHaveBeenCalledWith("#2563eb");
    fireEvent.click(screen.getByRole("button", { name: "Default accent" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("a preset pick is pressed; Custom opens the picker on the current colour", () => {
    const { onChange } = setup("#2563EB");
    expect(screen.getByRole("button", { name: "Blue accent" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Custom accent" }));
    expect(screen.getByRole("dialog", { name: "Custom accent" })).toBeInTheDocument();
    // Opens on the preset itself: nothing new to save.
    expect(onChange).not.toHaveBeenCalled();
    // While open, Custom is the pick and reads Clear; Clear goes back to Blue.
    fireEvent.click(screen.getByRole("button", { name: "Clear accent" }));
    expect(onChange).toHaveBeenCalledWith("#2563eb");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Custom from the default saves the clamped default at once", () => {
    const { onChange } = setup(null);
    fireEvent.click(screen.getByRole("button", { name: "Custom accent" }));
    expect(onChange).toHaveBeenCalledWith(clampAccent("#7440d5"));
  });

  it("a custom value shows Clear, which falls back to the default", () => {
    const { onChange } = setup("#3355aa");
    expect(screen.getByRole("button", { name: "Clear accent" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Clear accent" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("a light custom colour gets a dark ×", () => {
    const onChange = vi.fn();
    const { container } = render(
      <ColorSwatches kind="light" label="light base" value="#f0f4ff" defaultColor="#f5f5f5" presets={[]} clamp={(h) => h} onChange={onChange} onPreview={vi.fn()} />,
    );
    expect(container.querySelector(".text-black")).not.toBeNull();
  });

  it("Esc closes the picker; picker previews and picks reach the row", () => {
    const { onChange, onPreview } = setup("#2563eb");
    fireEvent.click(screen.getByRole("button", { name: "Custom accent" }));
    const field = screen.getByLabelText("Strength and brightness");
    field.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 120, right: 200, bottom: 120, x: 0, y: 0, toJSON() {} }) as DOMRect;
    fireEvent.pointerDown(field, { clientX: 100, clientY: 60, pointerId: 1 });
    expect(onPreview).toHaveBeenCalled();
    fireEvent.pointerUp(field, { pointerId: 1 });
    expect(onChange).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
