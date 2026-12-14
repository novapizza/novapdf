import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TooltipLayer } from "./TooltipLayer";

const rect = { left: 100, top: 10, right: 132, bottom: 42, width: 32, height: 32, x: 100, y: 10, toJSON() {} } as DOMRect;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
});
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.classList.remove("mac");
});

function setup() {
  render(
    <>
      <TooltipLayer />
      <button data-tip="Save">a</button>
      <button data-tip="Open">b</button>
      <div data-tip-center>
        <button data-tip="Centre">c</button>
      </div>
      <div data-tip="Follow" data-tip-follow>d</div>
      <div data-tip="Name" data-tip-key>e</div>
      <span>plain</span>
    </>,
  );
}
const over = (el: Element, init: PointerEventInit = {}) => fireEvent.pointerOver(el, { clientX: 110, clientY: 20, ...init });
const tip = () => screen.queryByRole("tooltip");

describe("TooltipLayer", () => {
  it("shows after the delay, below the element, and switches at once along a row", () => {
    setup();
    over(screen.getByText("a"));
    expect(tip()).toBeNull();
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toHaveTextContent("Save");
    expect(tip()!.style.top).toBe("49px");
    fireEvent.pointerMove(document, { clientX: 120, clientY: 20 });
    over(screen.getByText("a")); // same element: nothing changes
    over(screen.getByText("b"));
    expect(tip()).toHaveTextContent("Open");
    over(screen.getByText("plain"));
    expect(tip()).toBeNull();
    // Shortly after hiding, the next shows at once.
    over(screen.getByText("a"));
    expect(tip()).toHaveTextContent("Save");
  });

  it("hides on a press, a scroll, a resize, leaving the window and blur", () => {
    setup();
    const show = () => {
      over(screen.getByText("plain"));
      act(() => void vi.advanceTimersByTime(1000));
      over(screen.getByText("a"));
      act(() => void vi.advanceTimersByTime(750));
      expect(tip()).not.toBeNull();
    };
    show();
    fireEvent.pointerDown(document);
    expect(tip()).toBeNull();
    fireEvent.pointerUp(document);
    show();
    fireEvent.scroll(document);
    expect(tip()).toBeNull();
    show();
    fireEvent(window, new Event("resize"));
    expect(tip()).toBeNull();
    show();
    fireEvent.pointerOut(document, { relatedTarget: null });
    expect(tip()).toBeNull();
    show();
    fireEvent.pointerOut(document, { relatedTarget: document.body });
    expect(tip()).not.toBeNull();
    fireEvent.blur(window);
    expect(tip()).toBeNull();
  });

  it("shows nothing while a button is held, as during a drag", () => {
    setup();
    over(screen.getByText("a"));
    act(() => void vi.advanceTimersByTime(750));
    fireEvent.pointerDown(screen.getByText("a"));
    expect(tip()).toBeNull();
    // A drag's pointer capture sends pointerover again, inside the switch window.
    over(screen.getByText("b"));
    over(screen.getByText("a"));
    act(() => void vi.advanceTimersByTime(1000));
    expect(tip()).toBeNull();
    // Let go over the same element: it stays away until the pointer moves on.
    fireEvent.pointerUp(document);
    over(screen.getByText("a"));
    act(() => void vi.advanceTimersByTime(1000));
    expect(tip()).toBeNull();
    over(screen.getByText("b"));
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toHaveTextContent("Open");
    // A cancelled press, and blur, end the hold too.
    fireEvent.pointerDown(document);
    fireEvent.pointerCancel(document);
    over(screen.getByText("a"));
    expect(tip()).toHaveTextContent("Save");
    fireEvent.pointerDown(document);
    fireEvent.blur(window);
    over(screen.getByText("b"));
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toHaveTextContent("Open");
  });

  it("stays away when a held drawing takes pointer capture after the switch window", () => {
    // WebKit, 2026-12-12: a press on a drawing's stroke, then capture on its
    // group at the first move sends pointerout (stroke) and pointerover (group).
    render(
      <>
        <TooltipLayer />
        <svg>
          <g data-tip="Drawing">
            <polyline data-testid="stroke" />
          </g>
        </svg>
      </>,
    );
    const stroke = screen.getByTestId("stroke");
    over(stroke);
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toHaveTextContent("Drawing");
    fireEvent.pointerDown(stroke, { buttons: 1 });
    expect(tip()).toBeNull();
    act(() => void vi.advanceTimersByTime(400));
    over(stroke.parentElement!, { buttons: 1 });
    act(() => void vi.advanceTimersByTime(2000));
    expect(tip()).toBeNull();
  });

  it("centres inside data-tip-center and follows the pointer for data-tip-follow", () => {
    setup();
    over(screen.getByText("c"));
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toHaveTextContent("Centre");
    fireEvent.pointerMove(document, { clientX: 300, clientY: 20 }); // pinned: no move
    over(screen.getByText("d"), { clientX: 50, clientY: 60 });
    expect(tip()).toHaveTextContent("Follow");
    fireEvent.pointerMove(document, { clientX: 60, clientY: 70 });
    expect(tip()!.style.top).toBe(`${70 + 16 + 7}px`);
  });

  it("flips above when there's no room below", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ ...rect, top: window.innerHeight - 20, bottom: window.innerHeight - 2 });
    setup();
    over(screen.getByText("a"));
    act(() => void vi.advanceTimersByTime(750));
    expect(parseFloat(tip()!.style.top)).toBeLessThan(window.innerHeight - 20);
  });

  it("a data-tip-key tip shows only while Ctrl (Cmd on a Mac) is held", () => {
    setup();
    const e = screen.getByText("e");
    over(e);
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toBeNull();
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
    expect(tip()).toHaveTextContent("Name");
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true }); // unchanged
    fireEvent.keyUp(window, { key: "Control", ctrlKey: false });
    expect(tip()).toBeNull();
    over(screen.getByText("plain"));
    over(e, { ctrlKey: true });
    expect(tip()).toHaveTextContent("Name");
    fireEvent.pointerMove(document, { clientX: 110, clientY: 20, ctrlKey: true });
  });

  it("uses Cmd on a Mac", () => {
    document.documentElement.classList.add("mac");
    setup();
    over(screen.getByText("e"), { metaKey: true });
    expect(tip()).toHaveTextContent("Name");
  });

  it("drops a tip whose element went away, and skips a gone element after the delay", () => {
    setup();
    const make = (text: string) => {
      const el = document.createElement("button");
      el.dataset.tip = text;
      el.textContent = text;
      document.body.appendChild(el);
      return el;
    };
    const a = make("Gone");
    over(a);
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toHaveTextContent("Gone");
    a.remove();
    fireEvent.pointerMove(document, { clientX: 1, clientY: 1 });
    expect(tip()).toBeNull();
    act(() => void vi.advanceTimersByTime(1000));
    const b = make("Later");
    over(b);
    b.remove();
    act(() => void vi.advanceTimersByTime(750));
    expect(tip()).toBeNull();
  });
});
