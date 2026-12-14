import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DropOverlay, EmptyNote, Placeholder, paperName } from "./Shell";

describe("paperName", () => {
  it.each([
    [595, 842, "A4 Portrait"],
    [842, 595, "A4 Landscape"],
    [612, 792, "Letter Portrait"],
    [612, 1008, "Legal Portrait"],
    [420, 595, "A5 Portrait"],
    [842, 1191, "A3 Portrait"],
    [597, 840, "A4 Portrait"], // within tolerance
    [500, 500.4, "500×500 pt Portrait"],
    [700, 300, "700×300 pt Landscape"],
  ])("%s × %s → %s", (w, h, name) => {
    expect(paperName(w, h)).toBe(name);
  });
});

describe("EmptyNote", () => {
  it("renders the message and an optional line under it", () => {
    const { rerender } = render(<EmptyNote icon="clock" title="Nothing" />);
    expect(screen.getByText("Nothing")).toBeInTheDocument();
    rerender(
      <EmptyNote icon="clock" title="Nothing">
        More
      </EmptyNote>,
    );
    expect(screen.getByText("More")).toBeInTheDocument();
  });
});

describe("Placeholder", () => {
  it("says there are no pages and offers to open a file", async () => {
    const onOpen = vi.fn();
    const { container } = render(<Placeholder onOpen={onOpen} />);
    expect(container.firstChild).toHaveClass("placeholder");
    expect(screen.getByRole("heading", { name: "No pages to show" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Open PDF" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("DropOverlay", () => {
  it("tells what a drop does", () => {
    render(<DropOverlay />);
    expect(screen.getByRole("status")).toHaveTextContent("Drop to open");
    expect(screen.getByRole("status")).toHaveTextContent("Each file opens in its own tab.");
  });
});
