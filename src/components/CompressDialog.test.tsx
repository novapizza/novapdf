import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CompressDialog } from "./CompressDialog";

describe("CompressDialog", () => {
  it("offers three levels, Balanced first, and compresses with the one picked", async () => {
    const onCompress = vi.fn();
    render(<CompressDialog onCompress={onCompress} onClose={vi.fn()} />);
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(screen.getByRole("radio", { name: /Balanced/ })).toBeChecked();
    expect(screen.getByText(/150 ppi/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Compress and save/ }));
    expect(onCompress).toHaveBeenLastCalledWith("balanced");

    await userEvent.click(screen.getByRole("radio", { name: /Smallest file/ }));
    expect(screen.getByRole("radio", { name: /Smallest file/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Balanced/ })).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: /Compress and save/ }));
    expect(onCompress).toHaveBeenLastCalledWith("smallest");

    await userEvent.click(screen.getByText("Lossless"));
    await userEvent.click(screen.getByRole("button", { name: /Compress and save/ }));
    expect(onCompress).toHaveBeenLastCalledWith("lossless");
  });

  it("closes on Cancel and on a click outside, not on a click inside", async () => {
    const onClose = vi.fn();
    const { container } = render(<CompressDialog onCompress={vi.fn()} onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("dialog", { name: "Compress PDF" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(container.querySelector(".modal-backdrop")!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
