import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PEN_SIZES, SizeChoices } from "./PenSizePicker";

describe("SizeChoices", () => {
  it("Lumia's line-width control: a segmented control of growing dots in the text colour, thinnest first", () => {
    render(<SizeChoices value={2} onChange={() => {}} />);
    expect(PEN_SIZES).toEqual([1, 2, 4]);
    const group = screen.getByRole("group", { name: "Pen size" });
    const options = within(group).getAllByRole("button");
    expect(options.map((o) => o.getAttribute("aria-label"))).toEqual(["1 pt", "2 pt", "4 pt"]);
    expect(within(group).getByRole("button", { name: "2 pt" })).toHaveAttribute("aria-pressed", "true");
    // Lumia's dots: 4, 6 and 10px, bg-current, no border, no ink colour.
    const dots = options.map((o) => o.querySelector<HTMLElement>(".size-dot")!);
    expect(dots.map((d) => d.style.width)).toEqual(["4px", "6px", "10px"]);
    expect(dots[0]).toHaveClass("rounded-full", "bg-current");
    expect(dots[0].className).not.toMatch(/border/);
    expect(options[0].className).not.toMatch(/border-line/);
  });

  it("picking one reports its width", async () => {
    const onChange = vi.fn();
    render(<SizeChoices value={2} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "4 pt" }));
    expect(onChange).toHaveBeenCalledWith(4);
  });
});
