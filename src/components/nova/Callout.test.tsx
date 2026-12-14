import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Callout } from "./Callout";

const rect = (r: Partial<DOMRect>) => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {}, ...r }) as DOMRect;

function setup(anchorRect: Partial<DOMRect>, boxSize = { width: 100, height: 50 }) {
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  anchor.getBoundingClientRect = () => rect(anchorRect);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this === anchor ? rect(anchorRect) : rect(boxSize);
  });
  return anchor;
}

describe("Callout", () => {
  it("opens below the control, centred, with the triangle", () => {
    const anchor = setup({ left: 200, top: 10, bottom: 42, width: 32, height: 32 });
    const onClose = vi.fn();
    render(<Callout anchor={anchor} onClose={onClose}><p>menu</p></Callout>);
    const box = screen.getByText("menu").parentElement!;
    expect(box.style.left).toBe(`${216 - 50}px`);
    expect(box.style.top).toBe("54px");
    expect(box).toHaveClass("p-1");
    expect(box.querySelector("svg")).not.toBeNull();
    anchor.remove();
  });

  it("flips above when there's no room below; a panel with a width", () => {
    const anchor = setup({ left: 5, top: window.innerHeight - 40, bottom: window.innerHeight - 8, width: 32, height: 32 });
    render(<Callout anchor={anchor} onClose={vi.fn()} panel width={240}><p>panel</p></Callout>);
    const box = screen.getByText("panel").parentElement!;
    expect(box).toHaveClass("p-2.5");
    expect(box.style.width).toBe("240px");
    expect(box.style.left).toBe("8px");
    expect(box.style.top).toBe(`${window.innerHeight - 40 - 12 - 50}px`);
    anchor.remove();
  });

  it("above: opens above the control even with room below (a bar at the bottom); flips below only without room", () => {
    const anchor = setup({ left: 200, top: 300, bottom: 332, width: 32, height: 32 });
    const { unmount } = render(<Callout anchor={anchor} onClose={vi.fn()} above><p>up</p></Callout>);
    expect(screen.getByText("up").parentElement!.style.top).toBe(`${300 - 12 - 50}px`);
    unmount();
    anchor.remove();
    const top = setup({ left: 200, top: 10, bottom: 42, width: 32, height: 32 });
    render(<Callout anchor={top} onClose={vi.fn()} above><p>down</p></Callout>);
    expect(screen.getByText("down").parentElement!.style.top).toBe("54px");
    top.remove();
  });

  it("places itself again when its size changes (a row that wraps grows upward, above the control)", () => {
    let observed: (() => void) | null = null;
    const RO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        observed = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    try {
      const anchor = setup({ left: 200, top: 300, bottom: 332, width: 32, height: 32 });
      render(<Callout anchor={anchor} onClose={vi.fn()} above><p>grows</p></Callout>);
      const box = screen.getByText("grows").parentElement!;
      expect(box.style.top).toBe(`${300 - 12 - 50}px`);
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        return this === anchor ? rect({ left: 200, top: 300, bottom: 332, width: 32, height: 32 }) : rect({ width: 100, height: 90 });
      });
      act(() => observed!());
      expect(box.style.top).toBe(`${300 - 12 - 90}px`);
      anchor.remove();
    } finally {
      globalThis.ResizeObserver = RO;
    }
  });

  it("holes: the panel's fill is its own layer, cut open under each [data-hole] so the content behind shows", () => {
    const anchor = setup({ left: 200, top: 300, bottom: 332, width: 32, height: 32 });
    render(
      <Callout anchor={anchor} onClose={vi.fn()} panel above holes>
        <span data-hole="">a</span>
        <span data-hole="">b</span>
      </Callout>,
    );
    const box = screen.getByText("a").parentElement!;
    // No fill on the box itself; the backdrop carries it, with one hole per circle.
    expect(box.className).not.toMatch(/\bbg-elevated\b/);
    const backdrop = box.querySelector<HTMLElement>(".callout-backdrop")!;
    expect(backdrop).toHaveClass("bg-elevated", "ring-1", "ring-inset", "ring-line");
    expect(backdrop).toHaveAttribute("data-holes", "2");
    anchor.remove();
  });

  it("without an anchor it waits off screen", () => {
    render(<Callout anchor={null} onClose={vi.fn()}><p>x</p></Callout>);
    expect(screen.getByText("x").parentElement!.style.left).toBe("-9999px");
  });

  it("closes on a press outside, Esc and a resize, not on itself or its control", () => {
    const anchor = setup({ left: 0, top: 0, bottom: 32, width: 32, height: 32 });
    const onClose = vi.fn();
    render(<Callout anchor={anchor} onClose={onClose}><p>menu</p></Callout>);
    fireEvent.pointerDown(screen.getByText("menu"));
    fireEvent.pointerDown(anchor);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "a" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    anchor.focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent(window, new Event("resize"));
    expect(onClose).toHaveBeenCalledTimes(4);
    anchor.remove();
  });
});
