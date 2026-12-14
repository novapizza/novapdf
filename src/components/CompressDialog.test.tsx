import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CompressDialog } from "./CompressDialog";

const radio = (name: RegExp) => screen.getByRole("radio", { name });

describe("CompressDialog", () => {
  it("offers three levels, Balanced first, and compresses with the one picked", async () => {
    const onCompress = vi.fn();
    render(<CompressDialog onCompress={onCompress} onClose={vi.fn()} />);
    expect(screen.getAllByRole("radio").map((r) => r.querySelector(".font-semibold")!.textContent)).toEqual([
      "Balanced",
      "Smallest file",
      "Lossless",
    ]);
    expect(radio(/Balanced/)).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/150 ppi/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Compress and save…" }));
    expect(onCompress).toHaveBeenLastCalledWith("balanced");

    await userEvent.click(radio(/Smallest file/));
    expect(radio(/Smallest file/)).toHaveAttribute("aria-checked", "true");
    expect(radio(/Balanced/)).toHaveAttribute("aria-checked", "false");
    await userEvent.click(screen.getByRole("button", { name: "Compress and save…" }));
    expect(onCompress).toHaveBeenLastCalledWith("smallest");

    await userEvent.click(screen.getByText("Lossless"));
    await userEvent.click(screen.getByRole("button", { name: "Compress and save…" }));
    expect(onCompress).toHaveBeenLastCalledWith("lossless");
  });

  it("closes on Cancel, Esc and a click on the scrim, not on a click inside", async () => {
    const onClose = vi.fn();
    render(<CompressDialog onCompress={vi.fn()} onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole("dialog", { name: "Compress PDF" });
    fireEvent.mouseDown(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
