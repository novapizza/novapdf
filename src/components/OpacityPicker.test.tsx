import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OPACITIES, OpacityChoices, OpacityIcon } from "./OpacityPicker";

describe("OpacityChoices", () => {
  it("three circles, lowest to highest, cut through the callout, edged like a Lumia swatch", () => {
    render(<OpacityChoices value={0.6} color={[229, 57, 53]} onChange={() => {}} />);
    expect(OPACITIES).toEqual([0.3, 0.6, 1]);
    const group = screen.getByRole("radiogroup", { name: "Opacity" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("aria-label"))).toEqual(["30%", "60%", "100%"]);
    expect(within(group).getByRole("radio", { name: "60%" })).toHaveAttribute("aria-checked", "true");
    // Holes through the callout (data-hole): the ink at that opacity inside, so the page
    // shows through; the edge is the line colour stacked on the callout's fill, as
    // Lumia's swatches do.
    expect(radios[0]).toHaveAttribute("data-hole");
    expect(radios[0]).toHaveClass("border", "border-line");
    expect(radios[0].style.background).toContain("rgba(229, 57, 53, 0.3)");
    // Inside the edge only: the callout's own fill shows under the edge (the hole is
    // cut to the inside of the border), the page inside it.
    expect(radios[0].style.background).toContain("padding-box");
    expect(radios[0].style.background).not.toContain("var(--color-elevated)");
    expect(radios[0].className).not.toContain("shadow-[inset");
  });

  it("picking one reports its opacity", async () => {
    const onChange = vi.fn();
    render(<OpacityChoices value={1} color={[0, 0, 0]} onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "30%" }));
    expect(onChange).toHaveBeenCalledWith(0.3);
  });
});

describe("OpacityIcon", () => {
  const top = (v: number) => {
    const { container, unmount } = render(<OpacityIcon value={v} />);
    const fill = container.querySelector("rect")!;
    // White in dark mode, dark in light mode (Jasper, 2026-12-11), so it shows on either button.
    expect(fill).toHaveClass("fill-white", "[html.light_&]:fill-fg");
    // The droplet it was before (Lucide Droplet), outlined in the button's colour.
    expect(container.querySelector("path")!.getAttribute("d")).toMatch(/^M12 22a7 7 0 0 0 7-7/);
    const y = Number(fill.getAttribute("y"));
    unmount();
    return y;
  };

  it("fills the droplet with white from the bottom: 20% of it for 30%, 50% for 60%, all for 100%", () => {
    // The droplet runs from y 2.5 to 22 (24 grid). The icon sits 10 points under the
    // opacity (Jasper, 2026-12-11): these tops cover 20% and 50% of its area.
    expect(top(0.3)).toBeCloseTo(18.09, 1);
    expect(top(0.6)).toBeCloseTo(14.21, 1);
    expect(top(1)).toBeLessThanOrEqual(2.5);
  });
});
