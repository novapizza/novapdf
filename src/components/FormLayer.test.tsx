import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FormLayer } from "./FormLayer";
import { clearFieldCache } from "../lib/forms";
import { EMPTY_EDITS, type FieldInfo, type PageEdits, type Rotation } from "../lib/types";
import { tauriMock } from "../test/tauri";
import { fieldInfo, page } from "../test/fixtures";

afterEach(() => clearFieldCache());

const FIELDS: FieldInfo[] = [
  fieldInfo(1, { name: "name", value: "Old", maxLen: 20, fontSize: 10, align: 2 }),
  fieldInfo(2, { name: "notes", multiline: true }),
  fieldInfo(3, { name: "pin", password: true }),
  fieldInfo(4, { name: "agree", kind: "checkbox", rect: { x: 10, y: 20, width: 14, height: 14 } }),
  fieldInfo(5, { name: "sex", kind: "radio", checked: true }),
  fieldInfo(6, { name: "sex", kind: "radio" }),
  fieldInfo(7, { name: "country", kind: "combo", options: ["Vietnam", "Japan"] }),
  fieldInfo(8, { name: "locked", readOnly: true }),
  fieldInfo(9, { name: "" }),
];

/** Mounts the layer over page 0 of a fresh document and waits for its fields. The
 *  edits are kept as App would keep them, so a field shows what was filled in. */
async function setup(
  opts: { fields?: FieldInfo[]; active?: boolean; rotation?: Rotation; edits?: PageEdits; onPage?: () => void } = {},
) {
  const fields = opts.fields ?? FIELDS;
  tauriMock.handle("list_fields", (a) => [{ pageIndex: a.first, fields, more: 0 }]);
  const item = page("A", docId++, 0);
  const state = { edits: opts.edits ?? EMPTY_EDITS, merges: [] as string[] };
  const onFill = vi.fn((_: string, edits: PageEdits, merge: string) => {
    state.edits = edits;
    state.merges.push(merge);
    show();
  });
  const layer = () => (
    <div onClick={opts.onPage}>
      <FormLayer
        page={item}
        width={612}
        height={792}
        scale={2}
        rotation={opts.rotation ?? 0}
        edits={state.edits}
        active={opts.active ?? true}
        onFill={onFill}
      />
    </div>
  );
  const utils = render(layer());
  const show = () => utils.rerender(layer());
  await act(async () => {});
  return { ...utils, state, onFill };
}
let docId = 500;

describe("FormLayer", () => {
  it("places a control on each field that can be filled in, turned with the page", async () => {
    await setup({ rotation: 90 });
    const layer = document.querySelector<HTMLElement>(".form-layer")!;
    expect(layer.style.transform).toContain("rotate(90deg)");
    expect(layer.className).toContain("active");
    expect(document.querySelectorAll(".form-field")).toHaveLength(8);
    expect(screen.queryByLabelText("locked")).toBeNull();
    const name = screen.getByLabelText("name") as HTMLInputElement;
    expect(name.value).toBe("Old");
    expect(name.maxLength).toBe(20);
    // 1 pt inside its box (2 px at this scale), clear of the field's own border.
    expect(name.style).toMatchObject({ left: "202px", top: "402px", width: "236px", height: "28px", fontSize: "20px", textAlign: "right" });
    expect(screen.getByRole("checkbox", { name: "agree" }).style).toMatchObject({ left: "20px", top: "40px", width: "28px", height: "28px" });
    expect(name.className).not.toContain("edited");
    expect(screen.getByLabelText("notes").tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("pin")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Form field")).toBeInTheDocument();
  });

  it("renders nothing for a page without fields, or when they cannot be listed", async () => {
    await setup({ fields: [] });
    expect(document.querySelector(".form-layer")).toBeNull();
    clearFieldCache();
    tauriMock.handle("list_fields", () => {
      throw new Error("no worker");
    });
    render(<FormLayer page={page("B", docId++, 0)} width={1} height={1} scale={1} rotation={0} edits={EMPTY_EDITS} active onFill={() => {}} />);
    await act(async () => {});
    expect(document.querySelector(".form-layer")).toBeNull();
  });

  it("typing fills in a text field; one visit to a field is one undo step", async () => {
    const user = userEvent.setup();
    const { state } = await setup();
    const name = screen.getByLabelText("name") as HTMLInputElement;
    await user.clear(name);
    await user.type(name, "Linh");
    expect(name.value).toBe("Linh");
    expect(state.edits.fields).toEqual([{ index: 1, text: "Linh" }]);
    expect(name.className).toContain("edited");
    expect(new Set(state.merges).size).toBe(1);
    // Enter leaves a one-line field; coming back is a new step.
    await user.keyboard("{Enter}");
    expect(name).not.toHaveFocus();
    await user.type(name, "!");
    expect(new Set(state.merges).size).toBe(2);
    // Back to the file's value: no edit is left.
    await user.clear(name);
    await user.type(name, "Old");
    expect(state.edits.fields).toBeUndefined();
    expect(name.className).not.toContain("edited");
  });

  it("Enter adds a line in a multi-line field; Esc leaves it", async () => {
    const user = userEvent.setup();
    const { state } = await setup();
    const notes = screen.getByLabelText("notes");
    await user.type(notes, "a{Enter}b");
    expect(state.edits.fields).toEqual([{ index: 2, text: "a\nb" }]);
    expect(notes).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(notes).not.toHaveFocus();
  });

  it("a check box toggles, and draws its own tick once it differs from the file", async () => {
    const user = userEvent.setup();
    const { state } = await setup();
    const box = screen.getByRole("checkbox", { name: "agree" });
    expect(box).toHaveAttribute("aria-checked", "false");
    expect(box.querySelector("svg")).toBeNull();
    await user.click(box);
    expect(state.edits.fields).toEqual([{ index: 4, checked: true }]);
    expect(box).toHaveAttribute("aria-checked", "true");
    expect(box.querySelector(".form-mark path")).not.toBeNull();
    await user.click(box);
    expect(state.edits.fields).toBeUndefined();
    expect(box.querySelector(".form-mark")).toBeNull();
  });

  it("a radio button turns on and its group off; a press on a field is not one on the page", async () => {
    const user = userEvent.setup();
    const onPage = vi.fn();
    const { state } = await setup({ onPage });
    const [m, f] = screen.getAllByRole("radio", { name: "sex" });
    expect(m).toHaveAttribute("aria-checked", "true");
    await user.click(f);
    expect(state.edits.fields).toEqual([{ index: 6, checked: true }]);
    expect(f.querySelector("circle")).not.toBeNull();
    expect(m).toHaveAttribute("aria-checked", "false");
    // The button the file has on is covered, with no dot.
    expect(m.querySelector(".form-mark")).not.toBeNull();
    expect(m.querySelector("svg")).toBeNull();
    // Pressing it again leaves it on.
    await user.click(f);
    expect(f).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByLabelText("name"));
    expect(onPage).not.toHaveBeenCalled();
  });

  it("a dropdown picks one of the file's options", async () => {
    const user = userEvent.setup();
    const { state } = await setup();
    const country = screen.getByLabelText("country") as HTMLSelectElement;
    expect(country.value).toBe("");
    expect(country.options).toHaveLength(3);
    await user.selectOptions(country, "Japan");
    expect(state.edits.fields).toEqual([{ index: 7, selected: 1 }]);
    // Something is picked: the empty choice is gone.
    expect(country.options).toHaveLength(2);
    expect(country.value).toBe("1");
  });

  it("while another tool has the page, fields show what was filled in but take no keys", async () => {
    await setup({ active: false, edits: { ...EMPTY_EDITS, fields: [{ index: 1, text: "Kept" }] } });
    expect(document.querySelector(".form-layer")!.className).not.toContain("active");
    const name = screen.getByLabelText("name") as HTMLInputElement;
    expect(name.value).toBe("Kept");
    expect(name.tabIndex).toBe(-1);
    fireEvent.focus(name);
  });
});
