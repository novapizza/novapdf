import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Group, Row, Select, Toggle } from "./SettingsRows";

describe("SettingsRows", () => {
  it("Group with and without a caption; Row with a description", () => {
    const { rerender } = render(
      <Group>
        <Row label="Sanitize on save" description="Removes scripts" />
      </Group>,
    );
    expect(screen.getByText("Sanitize on save")).toBeInTheDocument();
    expect(screen.getByText("Removes scripts")).toBeInTheDocument();
    rerender(
      <Group title="Files">
        <Row label="Plain" />
      </Group>,
    );
    expect(screen.getByText("Files")).toBeInTheDocument();
    expect(screen.queryByText("Removes scripts")).toBeNull();
  });

  it("Select picks an option; a placeholder shows while empty", () => {
    const onChange = vi.fn();
    const opts = [{ value: 1, label: "One" }, { value: 2, label: "Two" }];
    const { rerender, container } = render(<Select value={1} onChange={onChange} options={opts} label="Number" />);
    const sel = screen.getByRole("combobox", { name: "Number" });
    fireEvent.change(sel, { target: { value: "2" } });
    expect(onChange).toHaveBeenCalledWith(2);
    rerender(<Select value="" onChange={onChange} options={opts} label="Number" placeholder="Pick" full />);
    expect(screen.getByText("Pick")).toBeInTheDocument();
    expect(container.firstChild).toHaveClass("w-full");
    // A value outside the options is ignored.
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("Toggle flips its value", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Toggle checked={false} onChange={onChange} label="Auto" />);
    const sw = screen.getByRole("switch", { name: "Auto" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<Toggle checked onChange={onChange} label="Auto" />);
    expect(sw).toHaveClass("bg-accent");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });
});
