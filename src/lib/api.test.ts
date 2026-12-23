import { describe, expect, it } from "vitest";
import { api, errorMessage, type RenderRequest } from "./api";
import { EMPTY_EDITS, editsAreEmpty } from "./types";
import { tauriMock } from "../test/tauri";
import { JPEG_BYTES, block } from "../test/fixtures";

const req = (extra: Partial<RenderRequest> = {}): RenderRequest => ({
  docId: 1,
  pageIndex: 0,
  width: 240,
  format: "jpeg",
  rotation: 0,
  edits: null,
  watermark: null,
  priority: "thumb",
  ...extra,
});

describe("api", () => {
  it("passes command names and argument names the Rust side expects", async () => {
    for (const cmd of ["open_with_dialog", "open_dropped", "word_import_available", "pick_word_files", "import_word", "take_launch_files", "close_document", "extract_page", "find_watermarks", "save_with_dialog", "layout_text", "list_fonts", "get_outline", "check_update", "download_update", "discard_update", "install_update", "set_menu_state", "list_home", "set_home_recent", "choose_home_folder", "open_home", "release_cover_hold", "pick_image", "release_images"]) {
      tauriMock.handle(cmd, () => "ok");
    }
    await api.openWithDialog();
    await api.openDropped(["a.pdf"]);
    await api.wordImportAvailable();
    await api.pickWordFiles();
    await api.importWord("a.docx");
    await api.takeLaunchFiles();
    await api.closeDocument(3);
    await api.extractPage(3, 4);
    await api.findWatermarks(3, "DRAFT", 20, 20);
    await api.listFonts();
    await api.outline(3);
    const font = { family: "Helvetica", bold: false, italic: false };
    await api.layoutText({ text: "hi", font, size: 12, width: 100 });
    const save = { pages: [], watermark: null, sanitize: true, suggestedName: "x.pdf" };
    await api.saveWithDialog(save);
    await api.checkUpdate();
    await api.downloadUpdate();
    await api.discardUpdate();
    await api.installUpdate();
    const menu = { hasTab: true, canSave: false, modal: false, view: "grid" as const };
    await api.setMenuState(menu);
    await api.listHome();
    await api.listHome(true);
    await api.setHomeRecent();
    await api.chooseHomeFolder();
    await api.openHome(5);
    await api.releaseCoverHold();
    await api.pickImage();
    await api.releaseImages([4, 5]);

    expect(tauriMock.calls("check_update")).toHaveLength(1);
    expect(tauriMock.calls("download_update")).toHaveLength(1);
    expect(tauriMock.calls("discard_update")).toHaveLength(1);
    expect(tauriMock.calls("install_update")).toHaveLength(1);
    expect(tauriMock.calls("open_dropped")).toEqual([{ paths: ["a.pdf"] }]);
    expect(tauriMock.calls("word_import_available")).toEqual([{}]);
    expect(tauriMock.calls("pick_word_files")).toEqual([{}]);
    expect(tauriMock.calls("import_word")).toEqual([{ path: "a.docx" }]);
    expect(tauriMock.calls("take_launch_files")).toEqual([{}]);
    expect(tauriMock.calls("close_document")).toEqual([{ docId: 3 }]);
    expect(tauriMock.calls("extract_page")).toEqual([{ docId: 3, pageIndex: 4 }]);
    expect(tauriMock.calls("get_outline")).toEqual([{ docId: 3 }]);
    expect(tauriMock.calls("find_watermarks")).toEqual([{ docId: 3, text: "DRAFT", first: 20, count: 20 }]);
    expect(tauriMock.calls("layout_text")).toEqual([{ args: { text: "hi", font, size: 12, width: 100 } }]);
    expect(tauriMock.calls("save_with_dialog")).toEqual([{ args: save }]);
    expect(tauriMock.calls("set_menu_state")).toEqual([{ state: menu }]);
    expect(tauriMock.calls("list_home")).toEqual([{}, { ask: true }]);
    expect(tauriMock.calls("set_home_recent")).toEqual([{}]);
    expect(tauriMock.calls("choose_home_folder")).toEqual([{}]);
    expect(tauriMock.calls("open_home")).toEqual([{ id: 5 }]);
    expect(tauriMock.calls("release_cover_hold")).toEqual([{}]);
    expect(tauriMock.calls("pick_image")).toEqual([{}]);
    expect(tauriMock.calls("release_images")).toEqual([{ ids: [4, 5] }]);
  });

  it("renderCover reads the page count before the image", async () => {
    tauriMock.handle("render_cover", () => new Uint8Array([7, 0, 0, 0, 0xff, 0xd8, 0xff, 1]).buffer);
    const { blob, pages } = await api.renderCover({ id: 3, stamp: "s", pageIndex: 0, width: 180, hold: false });
    expect(pages).toBe(7);
    expect(blob.type).toBe("image/jpeg");
    expect(blob.size).toBe(4);
    expect(tauriMock.calls("render_cover")[0]).toEqual({ args: { id: 3, pageIndex: 0, width: 180, hold: false } });
  });

  it("renderPage drops empty edits and wraps bytes in a typed Blob", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    const blob = await api.renderPage(req({ edits: EMPTY_EDITS }));
    expect(blob.type).toBe("image/jpeg");
    expect(blob.size).toBe(4);
    expect((tauriMock.calls("render_page")[0].args as RenderRequest).edits).toBeNull();

    const edits = { ...EMPTY_EDITS, blocks: [block("b")] };
    const png = await api.renderPage(req({ edits, format: "png" }));
    expect(png.type).toBe("image/png");
    expect((tauriMock.calls("render_page")[1].args as RenderRequest).edits).toBe(edits);
  });
});

describe("mathematics in a text box", () => {
  const maths = block("m", { text: "so $x_t$ is" });

  it("is typeset on its way to a render, a save and a layout", async () => {
    tauriMock.handle("render_page", () => JPEG_BYTES);
    tauriMock.handle("save_with_dialog", () => null);
    tauriMock.handle("layout_text", () => ({ lineStarts: [0] }));
    const edits = { ...EMPTY_EDITS, blocks: [maths] };

    await api.renderPage(req({ edits }));
    const drawn = (tauriMock.calls("render_page")[0].args as RenderRequest).edits!.blocks[0];
    expect(drawn.text).toBe("so $x_t$ is");
    expect(drawn.math).toHaveLength(1);
    expect(drawn.math![0].latex).toBe("x_t");
    expect(drawn.math![0].cmds.length).toBeGreaterThan(0);
    // What the workspace holds is the text alone.
    expect(maths.math).toBeUndefined();

    const page = { docId: 1, pageIndex: 0, rotation: 0 as const };
    await api.saveWithDialog({ pages: [{ ...page, edits }, { ...page, edits: null }], watermark: null, sanitize: true, suggestedName: "x.pdf" });
    const saved = (tauriMock.calls("save_with_dialog")[0].args as { pages: { edits: typeof edits | null }[] }).pages;
    expect(saved[0].edits!.blocks[0].math).toHaveLength(1);
    expect(saved[1].edits).toBeNull();

    const font = { family: "Helvetica", bold: false, italic: false };
    await api.layoutText({ text: maths.text, font, size: 12, width: 100 });
    await api.layoutText({ text: "costs $5", font, size: 12, width: 100 });
    const [withMath, plain] = tauriMock.calls("layout_text").map((c) => c.args as { math?: { latex: string; width: number }[] });
    expect(withMath.math).toEqual([{ latex: "x_t", width: drawn.math![0].width }]);
    expect(plain.math).toBeUndefined();
  }, 20_000);
});

describe("errorMessage", () => {
  it("reads strings, Errors and falls back otherwise", () => {
    expect(errorMessage("boom")).toBe("boom");
    expect(errorMessage(new Error("bad"))).toBe("bad");
    expect(errorMessage({ code: 1 })).toBe("No details");
  });
});

describe("editsAreEmpty", () => {
  it("is true only when nothing is removed or added", () => {
    expect(editsAreEmpty(EMPTY_EDITS)).toBe(true);
    expect(editsAreEmpty({ ...EMPTY_EDITS, removedObjects: [1] })).toBe(false);
    expect(editsAreEmpty({ ...EMPTY_EDITS, removedAnnots: [1] })).toBe(false);
    expect(editsAreEmpty({ ...EMPTY_EDITS, blocks: [block("b")] })).toBe(false);
  });
});
