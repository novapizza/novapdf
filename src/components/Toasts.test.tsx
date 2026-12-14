import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toasts } from "./Toasts";
import { dismissToast, toast, toastError } from "../lib/nova/toast";

afterEach(() => act(() => dismissToast()));

describe("Toasts", () => {
  it("shows the one current toast with its kind as a class", async () => {
    render(
      <Toasts>
        <p>update</p>
      </Toasts>,
    );
    expect(screen.getByText("update")).toBeInTheDocument();
    act(() => void toast("Saved to Documents"));
    expect(screen.getByRole("status")).toHaveTextContent("Saved to Documents");
    expect(screen.getByText("Saved to Documents").closest(".toast")).toHaveClass("success");
    // A new one replaces it.
    act(() => toastError("Couldn't save", "Disk full"));
    expect(screen.queryByText("Saved to Documents")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Disk full");
    expect(screen.getByRole("alert").closest(".toast")).toHaveClass("error");
  });

  it("a toast with an X closes from it", async () => {
    render(<Toasts />);
    act(() => void toast("Couldn't save", { kind: "error", duration: 0, onClose: dismissToast }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    // It fades out in place, then goes.
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });
});
