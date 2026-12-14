// A faked backend for design/preview/index.html: the real UI in a plain
// browser, for the restyle's computed-style audit and screenshots. Pages are
// drawn on a canvas (grey text lines on white), not by PDFium; everything
// else answers like the Rust side would. Not part of the app build.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { annotInfo, outlineItem, pageText, paragraph } from "../../src/test/fixtures";
import type { OpenOutcome, RecentView } from "../../src/lib/types";

const LETTER = { width: 612, height: 792 };
const docs = new Map<number, { fileName: string; pages: number; protected?: boolean }>();
let nextDoc = 1;
let recent: RecentView = {
  enabled: true,
  items: [
    { id: 1, fileName: "Annual report 2026.pdf", folder: "/Users/demo/Documents", openedAt: Date.now() - 3600_000 },
    { id: 2, fileName: "Lease agreement.pdf", folder: "/Users/demo/Downloads", openedAt: Date.now() - 86400_000 * 2 },
    { id: 3, fileName: "Invoice 1042.pdf", folder: "/Users/demo/Documents/Invoices", openedAt: Date.now() - 86400_000 * 9 },
  ],
};
/** ?isize=1.5: start at that interface size, for a page emulated at that
 *  zoom (a CSS viewport divided by it, device scale times it). */
let checks = 0;
let interfaceSize = Number(new URLSearchParams(location.search).get("isize") ?? 1);

/** The preview's scenario, from the URL: ?pages=12&update=downloaded&locked=1
 *  Slow or failing answers, for loading and error states:
 *  outline=slow|error, comments=slow|error, text=error, layout=over,
 *  check=slow|error. */
const q = new URLSearchParams(location.search);
/** An answer that never comes: the UI stays in its loading state. */
const never = () => new Promise<never>(() => {});

function open(fileName: string, pages: number, prot = false): OpenOutcome {
  const docId = nextDoc++;
  docs.set(docId, { fileName, pages, protected: prot });
  return {
    fileName,
    error: null,
    document: { docId, fileName, pages: Array.from({ length: pages }, () => ({ ...LETTER })), protected: prot },
  };
}

async function drawPage(args: { docId: number; pageIndex: number; width: number; format: string }): Promise<ArrayBuffer> {
  const w = Math.max(8, Math.round(args.width));
  const h = Math.round((w * LETTER.height) / LETTER.width);
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, w, h);
  const s = w / LETTER.width;
  g.fillStyle = "#222222";
  g.font = `${Math.round(22 * s)}px Georgia, serif`;
  g.fillText(`${docs.get(args.docId)?.fileName.replace(/\.pdf$/, "") ?? "Document"}`, 72 * s, 96 * s);
  g.font = `${Math.round(11 * s)}px Georgia, serif`;
  g.fillText(`Page ${args.pageIndex + 1}`, 72 * s, 120 * s);
  g.fillStyle = "#9a9a9a";
  for (let y = 160; y < 720; y += 16) {
    if ((y - 160) % 112 === 96) continue;
    const len = 468 - ((y * 37) % 90);
    g.fillRect(72 * s, y * s, len * s, Math.max(1, 6 * s));
  }
  const blob = await c.convertToBlob({ type: args.format === "jpeg" ? "image/jpeg" : "image/png" });
  return blob.arrayBuffer();
}

const PARAS = [
  paragraph(1, { bounds: { x: 72, y: 152, width: 468, height: 94 }, firstBaseline: 164, lineCount: 6, text: "The quick brown fox jumps over the lazy dog. ".repeat(8) }),
  paragraph(2, { bounds: { x: 72, y: 264, width: 468, height: 94 }, firstBaseline: 276, lineCount: 6, text: "Pack my box with five dozen liquor jugs. ".repeat(9) }),
];

mockWindows("main");
mockIPC(
  async (cmd, payload) => {
    const a = (payload ?? {}) as Record<string, any>;
    switch (cmd) {
      case "open_with_dialog":
        if (q.get("locked")) return [{ fileName: "Protected.pdf", document: null, error: null, locked: 7 }, { fileName: "Second.pdf", document: null, error: null, locked: 8 }];
        if (q.get("openFails")) return [open("Annual report 2026.pdf", 12), { fileName: "broken.pdf", document: null, error: "Not a PDF file" }];
        return [open("Annual report 2026.pdf", Number(q.get("pages") ?? 12))];
      case "open_dropped":
        return (a.paths as string[]).map((p) => open(p.split("/").pop()!, 4));
      case "take_launch_files":
        return [];
      case "close_document":
        return null;
      case "list_recent":
        return recent;
      case "open_recent":
        return open(recent.items.find((r) => r.id === a.id)?.fileName ?? "File.pdf", 6);
      case "remove_recent":
        recent = { ...recent, items: recent.items.filter((r) => r.id !== a.id) };
        return recent;
      case "clear_recent":
        recent = { ...recent, items: [] };
        return recent;
      case "set_recent_enabled":
        recent = { enabled: a.enabled, items: a.enabled ? recent.items : [] };
        return recent;
      case "unlock_file":
        return a.password === "secret" ? open("Protected.pdf", 3, true) : { fileName: "Protected.pdf", document: null, error: "Wrong password", locked: a.lockedId };
      case "discard_locked":
        return null;
      case "render_page":
        return drawPage(a.args);
      case "extract_page":
        if (q.get("text") === "error") return Promise.reject("The page's content stream is damaged");
        // ?loose=wm: a diagonal "DRAFT" watermark over most of each page.
        if (q.get("loose") === "wm")
          return pageText({
            paragraphs: PARAS,
            loose: [{ objectIndex: 9, bounds: { x: 90, y: 180, width: 430, height: 430 }, text: "DRAFT", rotated: true, transparent: true, watermarkMark: true }],
          });
        return pageText({ paragraphs: PARAS });
      case "find_watermarks": {
        // ?wm=none: a clean file; ?wm=slow: the scan never ends; otherwise one
        // tagged stamp, one watermark comment and large "SAMPLE COPY" text on
        // pages 1 to 4 (6 items on 4 pages).
        if (q.get("wm") === "slow") return never();
        if (q.get("wm") === "error") return Promise.reject("The page's content stream is damaged");
        const pages = [];
        if (q.get("wm") !== "none")
          for (let i = a.first; i < a.first + a.count && i < 4; i++)
            pages.push({
              pageIndex: i,
              objects: i === 0 ? [90] : [],
              text: a.text ? [92] : [],
              annots: i === 1 ? [5] : [],
              candidates: [{ object: 91, key: "sample copy", lone: false }],
            });
        return { pages, markedObjects: pages.length ? 1 : 0, annotations: pages.length ? 1 : 0, matchingText: a.text ? pages.length : 0 };
      }
      case "list_annotations":
        if (q.get("comments") === "slow") return never();
        if (q.get("comments") === "error") return Promise.reject("The comment list is damaged");
        return Array.from({ length: a.count }, (_, i) => ({
          pageIndex: a.first + i,
          annots: a.first + i === 0 ? [annotInfo(0, { rect: { x: 520, y: 60, width: 20, height: 20 }, contents: "Check these numbers", author: "Ann" }), annotInfo(1, { subtype: "Highlight", rect: { x: 72, y: 152, width: 300, height: 14 }, color: [255, 235, 59], contents: "Key point", author: "Ben" })] : [],
          more: 0,
        }));
      case "text_chars":
        return { codes: [], boxes: [] };
      case "get_outline":
        if (q.get("outline") === "slow") return never();
        if (q.get("outline") === "error") return Promise.reject("The bookmark tree loops");
        return {
          items: [outlineItem("Summary", 0, 0), outlineItem("Results", 0, 2, { open: true }), outlineItem("Revenue", 1, 3), outlineItem("Costs", 1, 4), outlineItem("Outlook", 0, 6), outlineItem("Missing page", 0, null)],
          truncated: false,
        };
      case "layout_text": {
        // ?layout=over: every text runs to 9 lines, past the paragraphs' 6.
        const n = q.get("layout") === "over" ? 9 : 1;
        return { lineStarts: Array.from({ length: n }, (_, i) => i * 10) };
      }
      case "save_with_dialog":
        return q.get("saveFails") ? Promise.reject("Disk full") : { path: "/Users/demo/Documents/Annual report 2026.pdf", warnings: [] };
      case "list_fonts":
        return ["Helvetica", "Times", "Courier", "Georgia", "Avenir Next"];
      case "check_update": {
        if (checks++ > 0 && q.get("check") === "slow") return never();
        if (checks > 1 && q.get("check") === "error") return Promise.reject("The update server didn't answer");
        const u = q.get("update");
        return { currentVersion: "0.3.0", configured: true, available: !!u, version: u ? "0.4.0" : null, notes: null, downloaded: u === "downloaded" };
      }
      case "download_update":
      case "discard_update":
      case "install_update":
        return null;
      case "interface_size_get":
        return interfaceSize;
      case "interface_size_set":
        interfaceSize = a.factor;
        document.documentElement.style.zoom = String(a.factor);
        await emit("interface-size", a.factor);
        return a.factor;
      case "quit_app":
        return null;
      case "plugin:app|version":
        return "0.3.0";
      case "plugin:window|set_theme":
      case "plugin:window|set_background_color":
      case "plugin:window|start_dragging":
        return null;
      default:
        console.warn("preview: unhandled command", cmd, a);
        return null;
    }
  },
  { shouldMockEvents: true },
);

/** For the audit script: fire a backend event. */
(window as unknown as { previewEmit: typeof emit }).previewEmit = emit;
