import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ConvertingDialog } from "./ConvertingDialog";

describe("ConvertingDialog", () => {
  it("names the file, and counts only when there are several", () => {
    const { rerender } = render(<ConvertingDialog fileName="plan.docx" index={1} total={1} />);
    const dialog = screen.getByRole("dialog", { name: "Converting to PDF" });
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(dialog).toHaveTextContent("plan.docx is being converted from Word.");
    expect(screen.getByRole("progressbar", { name: "Converting plan.docx" })).toBeInTheDocument();

    rerender(<ConvertingDialog fileName="notes.docx" index={2} total={3} />);
    expect(screen.getByRole("dialog", { name: "Converting to PDF (2 of 3)" })).toHaveTextContent("notes.docx");
  });
});
