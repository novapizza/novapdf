import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CalloutButton, FloatingBar, pickStage, type BarSlot, type Stage } from "./FloatingBar";

describe("pickStage", () => {
  const slots: BarSlot[] = [
    { key: "a", variants: [<i key="0" />, <i key="1" />] },
    { key: "b", variants: [<i key="0" />] },
  ];
  const widths = new Map([
    ["a", [200, 32]],
    ["b", [100]],
  ]);
  const stages: Stage[] = [{}, { a: 1 }];

  it("takes the first stage that fits: padding, the slots and 40px between them", () => {
    expect(pickStage(slots, stages, widths, 360)).toBe(0); // 20 + 200 + 40 + 100
    expect(pickStage(slots, stages, widths, 359)).toBe(1); // 20 + 32 + 40 + 100 = 192
  });

  it("falls back to the last stage when nothing fits, and the first before it is measured", () => {
    expect(pickStage(slots, stages, widths, 100)).toBe(1);
    expect(pickStage(slots, stages, widths, 0)).toBe(0);
  });

  it("a joined slot sits 12px after the one before, in the same group", () => {
    const joined: BarSlot[] = [slots[0], { key: "b", join: true, variants: [<i key="0" />] }];
    expect(pickStage(joined, stages, widths, 332)).toBe(0); // 20 + 200 + 12 + 100
    expect(pickStage(joined, stages, widths, 331)).toBe(1);
  });

  it("a slot folded away to nothing takes no gap", () => {
    const hideable: BarSlot[] = [...slots, { key: "c", variants: [<i key="0" />, null] }];
    const w = new Map([...widths, ["c", [50, 0]]]);
    // Stage 1 folds a and hides c: 20 + 32 + 40 + 100.
    expect(pickStage(hideable, [{}, { a: 1, c: 1 }], w, 192)).toBe(1);
  });
});

describe("FloatingBar", () => {
  afterEach(() => vi.restoreAllMocks());

  const slots: BarSlot[] = [
    { key: "tools", variants: [<span key="w">wide tools</span>, <span key="n">narrow tools</span>] },
    { key: "zoom", right: true, variants: [<span key="z">zoom</span>] },
  ];

  it("a toolbar with its label, each slot in its widest form, the first right slot pushed right", () => {
    render(<FloatingBar label="Document tools" slots={slots} stages={[{}, { tools: 1 }]} />);
    const bar = screen.getByRole("toolbar", { name: "Document tools" });
    expect(bar).toHaveClass("p-2.5", "rounded-lg", "bg-toolbar", "ring-1", "ring-inset", "ring-line");
    const live = [...bar.children].filter((c) => !c.hasAttribute("aria-hidden"));
    expect(live.map((c) => c.textContent)).toEqual(["wide tools", "zoom"]);
    expect(live[1]).toHaveClass("ml-auto");
  });

  it("a joined slot's wrapper keeps the 12px group gap", () => {
    render(
      <FloatingBar
        label="Bar"
        slots={[
          { key: "a", variants: [<span key="a">a</span>] },
          { key: "b", join: true, variants: [<span key="b">b</span>] },
          { key: "c", variants: [<span key="c">c</span>] },
        ]}
        stages={[{}]}
      />,
    );
    const live = [...screen.getByRole("toolbar").children].filter((c) => !c.hasAttribute("aria-hidden"));
    expect(live[1]).toHaveClass("ml-3");
    expect(live[2]).toHaveClass("ml-10");
  });

  it("when the first right slot folds away, the next one is pushed right", () => {
    render(
      <FloatingBar
        label="Bar"
        slots={[
          { key: "a", variants: [<span key="a">a</span>] },
          { key: "b", right: true, variants: [<span key="b">b</span>, null] },
          { key: "c", variants: [<span key="c">c</span>] },
        ]}
        stages={[{ b: 1 }]}
      />,
    );
    const live = [...screen.getByRole("toolbar").children].filter((c) => !c.hasAttribute("aria-hidden"));
    expect(live.map((c) => c.textContent)).toEqual(["a", "c"]);
    expect(live[1]).toHaveClass("ml-auto");
  });

  it("runs the full width of its area (Jasper, 2026-12-11: not centred)", () => {
    const { container } = render(<FloatingBar label="Document tools" slots={slots} stages={[{}, { tools: 1 }]} />);
    const bar = screen.getByRole("toolbar", { name: "Document tools" });
    expect(bar.parentElement).toBe(container);
    expect(bar).not.toHaveClass("w-max");
  });

  it("its text can't be selected and shows the arrow (only fields inside take text)", () => {
    render(<FloatingBar label="Document tools" slots={slots} stages={[{}]} />);
    expect(screen.getByRole("toolbar", { name: "Document tools" })).toHaveClass("select-none", "cursor-default");
  });

  it("folds to the stage that fits the measured room", () => {
    // jsdom has no layout: the measuring copies and the bar report widths here.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      const m = this.dataset.measure;
      return m === "tools:0" ? 300 : m === "tools:1" ? 32 : m === "zoom:0" ? 100 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "toolbar" ? 250 : 0;
    });
    render(<FloatingBar label="Document tools" slots={slots} stages={[{}, { tools: 1 }]} />);
    const bar = screen.getByRole("toolbar", { name: "Document tools" });
    // Measuring copies are inert and hidden from assistive tech.
    const live = [...bar.children].filter((c) => !c.hasAttribute("aria-hidden"));
    expect(live.map((c) => c.textContent)).toEqual(["narrow tools", "zoom"]);
  });
});

describe("CalloutButton", () => {
  it("opens its panel, shows the on state and drops its tooltip; Esc closes", async () => {
    render(
      <CalloutButton icon="appearance" label="Colour">
        <p>swatches</p>
      </CalloutButton>,
    );
    const btn = screen.getByRole("button", { name: "Colour" });
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(btn).toHaveAttribute("data-tip", "Colour");
    await userEvent.click(btn);
    expect(screen.getByText("swatches")).toBeInTheDocument();
    expect(btn).toHaveAttribute("aria-pressed", "true");
    expect(btn).not.toHaveAttribute("data-tip");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("swatches")).not.toBeInTheDocument();
  });
});

describe("CalloutButton with its own icon", () => {
  it("draws the given icon in place of the named one", () => {
    render(
      <CalloutButton icon="more" iconNode={<svg data-testid="own" />} label="Opacity">
        <p>x</p>
      </CalloutButton>,
    );
    expect(screen.getByRole("button", { name: "Opacity" })).toContainElement(screen.getByTestId("own"));
  });
});

describe("CalloutButton with holes", () => {
  it("passes holes to its callout", async () => {
    render(
      <CalloutButton icon="more" label="Opacity" holes>
        <span data-hole="">x</span>
      </CalloutButton>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Opacity" }));
    expect(document.querySelector(".callout-backdrop")).not.toBeNull();
  });
});

describe("CalloutButton with a menu", () => {
  it("hands its children a close function, so a picked row closes the callout", async () => {
    render(
      <CalloutButton icon="more" label="More">
        {(close) => (
          <button type="button" onClick={close}>
            Watermark
          </button>
        )}
      </CalloutButton>,
    );
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Watermark" }));
    expect(screen.queryByRole("button", { name: "Watermark" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-pressed", "false");
  });
});
