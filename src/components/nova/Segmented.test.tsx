import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Segmented } from "./Segmented";

afterEach(() => vi.useRealTimers());

const opts = [
  { key: "a" as const, label: "Light" },
  { key: "b" as const, icon: "dark_mode" as const, title: "Dark" },
  { key: "c" as const, label: "All", square: true, tip: "Show all" },
  { key: "d" as const, label: "Off", disabled: true },
];

describe("Segmented", () => {
  it("picks, marks the pressed one and ignores disabled options", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(<Segmented value="a" onChange={onChange} options={opts} />);
    expect(screen.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("data-tip", "Dark");
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("data-tip", "Show all");
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(onChange).toHaveBeenCalledWith("b");
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".segmented-pill")).not.toBeNull();
    rerender(<Segmented value="b" onChange={onChange} options={opts} />);
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows no pill for a value no option has; equal, stretch and a pill colour", async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <Segmented value={"z" as "a"} onChange={onChange} options={opts} equal />,
    );
    expect(container.querySelector(".segmented-pill")).toBeNull();
    rerender(<Segmented value="a" onChange={onChange} options={opts} stretch pillColor="red" />);
    const pill = container.querySelector<HTMLElement>(".segmented-pill")!;
    expect(pill.style.background).toBe("red");
    // After the first frame the pill slides.
    await act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    rerender(<Segmented value="c" onChange={onChange} options={opts} equal />);
    expect(container.querySelector(".segmented-pill")).toHaveClass("segmented-pill-slide");
  });

  it("renders custom content", () => {
    render(<Segmented value="x" onChange={vi.fn()} options={[{ key: "x", title: "Dot", content: <i data-testid="dot" /> }]} />);
    expect(screen.getAllByTestId("dot").length).toBeGreaterThan(0);
  });
});
