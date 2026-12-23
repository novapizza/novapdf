// Mirrors src-tauri/src/protocol.rs (camelCase JSON).

export type DocId = number;
export type Rotation = 0 | 90 | 180 | 270;
export type Align = "left" | "center" | "right" | "justify";

export interface FontSpec {
  family: string;
  bold: boolean;
  italic: boolean;
}

/** Coordinates are PDF points in display space: origin top-left, y down. */
export interface TextBlock {
  id: string;
  x: number;
  baseline: number;
  width: number | null;
  text: string;
  font: FontSpec;
  size: number;
  color: [number, number, number];
  lineHeight: number;
  align: Align;
  /** First-line indent of each paragraph, in points. */
  indent?: number;
  /** Horizontal glyph scale (1 = normal), to match the original font's metrics. */
  hScale?: number;
  /** Text continues in another box: justify the last line too. */
  continues?: boolean;
  /** The original paragraph this block replaces: its own font is kept while it has
   *  every character typed and `font` is still the paragraph's. */
  source?: SourceFont;
  /** The mathematics in the text (`$…$`), typeset. Only on what is sent to the
   *  worker (`editsWithMath` in inlineMath.ts): the text is all the workspace keeps. */
  math?: InlineMath[];
  /** The paragraph of the file this block was made from, as it was. While the block
   *  keeps that paragraph's width and style, the worker leaves the lines the edit
   *  did not touch as the file drew them and draws only the rest again. */
  origin?: Origin;
  /** Lines break only at newlines though the block has a width: the width is the
   *  box lines are aligned in, and a longer line grows out of it away from the edge
   *  it is aligned to (a table cell in a right-aligned column grows to the left). */
  noWrap?: boolean;
}

/** A paragraph of the file as a text block was made from it (mirrors `Origin` in
 *  protocol.rs): its text and lines, and the place and style the block started with. */
export interface Origin {
  text: string;
  lines: ParaLine[];
  x: number;
  baseline: number;
  width: number | null;
  font: FontSpec;
  size: number;
  color: [number, number, number];
  lineHeight: number;
  align: Align;
  indent: number;
  hScale: number;
}

/** One line of a paragraph of the file. */
export interface ParaLine {
  /** Where the line starts in the paragraph's text, in characters (code points). */
  start: number;
  baseline: number;
  /** The text objects that draw it. */
  objects: number[];
  /** Which object drew which part of the line: each run starts at a character of
   *  the paragraph's text and reaches to the next run's start, or the line's end.
   *  With these, an edit draws each part as the run it came from. */
  runs?: { start: number; object: number }[];
}

/** One `$…$` of a text box, typeset: its box and baseline (down from the top) in
 *  ems, and its outlines as `Equation.cmds` has them. */
export interface InlineMath {
  latex: string;
  width: number;
  height: number;
  baseline: number;
  cmds: number[];
}

/** A font of the page to write a block with (`Paragraph.sourceObject`). */
export interface SourceFont {
  /** A text object of the original page drawn in that font. */
  object: number;
  /** The paragraph's font as shown when editing began. */
  font: FontSpec;
}

export type RGB = [number, number, number];

export interface Point {
  x: number;
  y: number;
}

interface NewAnnotBase {
  /** Unique id, also written as /NM. */
  id: string;
  color: RGB;
  opacity: number;
  contents: string;
  author: string;
  /** PDF date, see `pdfDate`. */
  date: string;
}

/** A comment created in the app. Geometry is in display space, like `TextBlock`. */
export type NewAnnot = NewAnnotBase &
  (
    | { kind: "note"; x: number; y: number }
    | { kind: "highlight"; rects: Rect[] }
    | { kind: "ink"; strokes: Point[][]; width: number }
  );

/** An in-place change to a comment already in the file. */
export interface AnnotChange {
  /** Index on the original page. */
  index: number;
  /** New text; left out, the text stays as it is. */
  contents?: string;
  /** New top-left corner of a moved note or drawing, in display space. */
  at?: Point;
  date: string;
}

export interface PageEdits {
  removedObjects: number[];
  removedAnnots: number[];
  blocks: TextBlock[];
  /** Changes to comments already in the file. */
  changedAnnots?: AnnotChange[];
  /** Comments created in the app. */
  annotations?: NewAnnot[];
  /** Values filled into form fields already in the file. */
  fields?: FieldEdit[];
  /** Pictures of the page swapped for pictures the user picked. */
  replacedImages?: ImageReplace[];
  /** Equations added in the app (LaTeX, typeset into outlines). */
  equations?: Equation[];
  /** Objects of the page moved as they are (see `lib/moves.ts`). */
  movedObjects?: ObjectMove[];
}

/** Objects of the original page (the indices `removedObjects` uses) moved together
 *  by a distance in display space. Nothing is drawn again. */
export interface ObjectMove {
  indices: number[];
  dx: number;
  dy: number;
}

/** An equation added in the app (mirrors `Equation` in protocol.rs; see
 *  lib/equation.ts). Geometry is in display space; `cmds` in ems. */
export interface Equation {
  id: string;
  latex: string;
  /** Top-left of its box. */
  x: number;
  y: number;
  /** Font size in points: one em. */
  size: number;
  color: RGB;
  /** The box, in ems. */
  width: number;
  height: number;
  /** 0 x y move, 1 x y line, 2 x1 y1 x2 y2 x y curve, 3 close, 4 next part. */
  cmds: number[];
}

/** An equation in the file that NovaQuire added, with its LaTeX. */
export interface EquationInfo {
  /** The objects that draw it, removed when it is edited or deleted. */
  objectIndices: number[];
  bounds: Rect;
  latex: string;
  size: number;
  color: RGB;
  /** An equation Word or LaTeX drew: its LaTeX was rebuilt from where its
   *  characters sit, a best guess for the user to check, and `baseline` is its
   *  main baseline, where an edit puts the new one's. */
  rebuilt?: boolean;
  baseline?: number;
}

/** A picture of the page swapped for one the user picked: it keeps the old one's
 *  place, box and drawing order, fitted inside the box. */
export interface ImageReplace {
  /** Index of the image object on the original page. */
  index: number;
  /** The picked picture, as the host holds it (`api.pickImage`). */
  image: number;
}

/** A picture on the page. Geometry is in display space. */
export interface ImageInfo {
  /** Index on the page, as `removedObjects` and `ImageReplace` use. */
  objectIndex: number;
  bounds: Rect;
  rotated: boolean;
}

/** A value filled into a form field: exactly one of `text`, `checked` and `selected`. */
export interface FieldEdit {
  /** Index of the field's widget among the annotations of the original page. */
  index: number;
  /** New text of a text field. */
  text?: string;
  /** New state of a check box; a radio button can only be turned on. */
  checked?: boolean;
  /** Index of the option picked in a dropdown or list. */
  selected?: number;
}

export type FieldKind = "text" | "checkbox" | "radio" | "combo" | "list";

/** A form field's widget on a page. Geometry is in display space. */
export interface FieldInfo {
  /** Index on the page, as used by `FieldEdit`. */
  index: number;
  kind: FieldKind;
  /** Full field name. Radio buttons of one group share it. */
  name: string;
  rect: Rect;
  /** Text of a text field. */
  value: string;
  /** State of a check box or radio button. */
  checked: boolean;
  /** Labels of a dropdown's or list's options. */
  options: string[];
  /** Index of the option picked. */
  selected: number | null;
  /** The file forbids changes, or the app cannot change it safely. */
  readOnly: boolean;
  multiline: boolean;
  password: boolean;
  maxLen: number | null;
  /** Font size in points; 0 when the field sizes its text to fit. */
  fontSize: number;
  /** 0 left, 1 centred, 2 right. */
  align: number;
}

export interface PageFields {
  pageIndex: number;
  fields: FieldInfo[];
  /** Fields beyond the per-page cap, not listed. */
  more: number;
}

/** How hard *Compress* shrinks a save (see `worker/compress.rs`). */
export type CompressLevel = "lossless" | "balanced" | "smallest";

export interface Watermark {
  text: string;
  font: FontSpec;
  size: number;
  color: [number, number, number];
  opacity: number;
  angle: number;
}

export interface PageInfo {
  /** Size in the PDF engine's display space for the page (points). */
  width: number;
  height: number;
  /** The rotation the page starts at, so it shows as in the file: the part of its
   *  /Rotate the engine's display space leaves out. Absent: 0. */
  rotation?: Rotation;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Paragraph {
  id: number;
  objectIndices: number[];
  bounds: Rect;
  text: string;
  font: FontSpec;
  sourceFont: string;
  size: number;
  color: [number, number, number];
  lineHeight: number;
  firstBaseline: number;
  align: Align;
  wrap: boolean;
  lineCount: number;
  indent: number;
  hScale: number;
  mixedStyles: boolean;
  /** Set when the paragraph is in one font: an edit keeps that font (`TextBlock.source`). */
  sourceObject?: number | null;
  /** Its lines, in order. Absent from older workers' replies. */
  lines?: ParaLine[];
}

export interface LooseText {
  objectIndex: number;
  bounds: Rect;
  text: string;
  rotated: boolean;
  transparent: boolean;
  watermarkMark: boolean;
}

/** A comment already in the file. Geometry is in display space. */
export interface AnnotInfo {
  /** Index on the page, as used by `removedAnnots` and `changedAnnots`. */
  index: number;
  /** PDF subtype, such as "Text" or "Highlight". */
  subtype: string;
  rect: Rect;
  /** Plain text (`/Contents`). */
  contents: string;
  /** The text was cut: it must not be edited or written back. */
  truncated: boolean;
  author: string;
  date: string;
  color: RGB | null;
  popup: number | null;
  inReplyTo: number | null;
  /** A drawing's strokes (Ink only). Left out when it has too many points to list;
   *  such a drawing cannot be moved. */
  ink?: InkInfo | null;
}

/** The strokes of a drawing in the file, in display space. */
export interface InkInfo {
  strokes: Point[][];
  /** Pen width in points. */
  width: number;
  opacity: number;
}

export interface PageAnnots {
  pageIndex: number;
  annots: AnnotInfo[];
  /** Comments beyond the per-page cap, not listed. */
  more: number;
}

/** One bookmark of a document's outline. The tree comes flat, in document order. */
export interface OutlineItem {
  title: string;
  /** 0 for top-level entries. */
  depth: number;
  /** Page in the source document, or null when the bookmark goes nowhere in this file. */
  pageIndex: number | null;
  /** Where on that page, in display space (0 = top), when the file says. */
  y: number | null;
  /** Whether the file shows this entry's children expanded. */
  open: boolean;
}

export interface Outline {
  items: OutlineItem[];
  /** Entries were left out (too many, too deep, or a loop in the file). */
  truncated: boolean;
}

/** Characters of a page: one UTF-16 code unit each, and x, y, width, height per character. */
export interface TextChars {
  codes: number[];
  boxes: number[];
}

export interface PageText {
  width: number;
  height: number;
  paragraphs: Paragraph[];
  loose: LooseText[];
  /** Pictures that are page objects. Absent from older workers' replies. */
  images?: ImageInfo[];
  /** Equations NovaQuire drew. */
  equations?: EquationInfo[];
}

export interface PageWatermarks {
  pageIndex: number;
  /** Page objects tagged as a watermark. */
  objects: number[];
  /** Untagged page objects whose text matches the search. */
  text: number[];
  annots: number[];
  /** Untagged text shaped like a watermark: large, spanning much of the page, and
   *  turned off the axes or see-through. Absent when there is none. The scan keeps only
   *  the ones `confirmCandidates` accepts. */
  candidates?: WatermarkCandidate[];
}

export interface WatermarkCandidate {
  object: number;
  /** Its text, lower-cased with spacing evened out: the same key on two pages is the
   *  same watermark. */
  key: string;
  /** Big enough to count without a second page (a one-page document). */
  lone: boolean;
}

export interface WatermarkScan {
  pages: PageWatermarks[];
  markedObjects: number;
  annotations: number;
  matchingText: number;
}

export interface OpenedDocument {
  docId: DocId;
  fileName: string;
  pages: PageInfo[];
  /** Opened with a password; a save keeps it. */
  protected?: boolean;
  /** Converted from a Word file on opening (not set when switching to its open tab). */
  converted?: { missingFonts: string[] };
}

export interface OpenOutcome {
  fileName: string;
  document: OpenedDocument | null;
  error: string | null;
  /** The file needs a password: send it with this id (`api.unlockFile`). With `error`
   *  set too, the password just tried was wrong. */
  locked?: number;
}

/** The recent files list (src-tauri/src/recent.rs). No paths: entries open by id. */
export interface RecentView {
  /** Off: nothing is recorded, and the list is empty. */
  enabled: boolean;
  /** Newest first. */
  items: RecentItem[];
}

export interface RecentItem {
  id: number;
  fileName: string;
  /** The folder the file is in, for display only. */
  folder: string;
  /** Milliseconds since the Unix epoch. */
  openedAt: number;
}

/** One file on Home. The id is only good for this list; the stamp changes when the file does. */
export interface HomeItem {
  id: number;
  fileName: string;
  stamp: string;
  /** The file is open in a tab. */
  open: boolean;
}

/** What Home shows: the recent files or the PDFs in a chosen folder. */
export interface HomeView {
  source: "recent" | "folder";
  folderName: string | null;
  /** "ask": the web version's Home folder, which the browser must be allowed to read
   *  again (after a reload); the desktop never sends it. */
  state: "ok" | "off" | "missing" | "ask";
  items: HomeItem[];
}

/** The error text for a password-protected PDF. Must match NEEDS_PASSWORD in src-tauri/src/protocol.rs. */
export const NEEDS_PASSWORD = "This PDF is protected with a password.";
/** The error a Home cover gives for a Word file. Must match WORD_COVER in src-tauri/src/protocol.rs. */
export const WORD_COVER = "This is a Word file.";

/** What the File and View menus can do now (src-tauri/src/menu.rs, macOS menu bar). */
export interface MenuState {
  hasTab: boolean;
  canSave: boolean;
  /** A dialog has the keyboard: every item is off. */
  modal: boolean;
  /** The view on screen; null with no tab or in Settings. */
  view: "home" | "read" | "edit" | "grid" | null;
}

/** A click in the native menu bar ("menu" event). */
export type MenuAction =
  | { action: "open" | "importWord" | "merge" | "close" | "save" | "print" | "compress" | "clearRecent" | "showHome" | "showRead" | "showEdit" | "showGrid" }
  | { action: "openRecent"; id: number };

export interface LayoutResult {
  /** Where each line starts, as code-point offsets into the text. */
  lineStarts: number[];
  /** How wide each line is as drawn, in points. */
  lineWidths?: number[];
  /** For a layout that named a font of the page: whether the text is drawn in it,
   *  and if not, the characters that font has no glyph for (none when it cannot be
   *  used for another reason). */
  sourceFont?: { kept: boolean; missing: string };
}

export interface UpdateStatus {
  currentVersion: string;
  /** False in builds without an updater endpoint, such as development builds. */
  configured: boolean;
  available: boolean;
  version: string | null;
  notes: string | null;
  /** Downloaded and set to install when the app quits. */
  downloaded: boolean;
}

export const EMPTY_EDITS: PageEdits = { removedObjects: [], removedAnnots: [], blocks: [] };

export function editsAreEmpty(e: PageEdits): boolean {
  return (
    e.removedObjects.length === 0 &&
    e.removedAnnots.length === 0 &&
    e.blocks.length === 0 &&
    !e.changedAnnots?.length &&
    !e.annotations?.length &&
    !e.fields?.length &&
    !e.replacedImages?.length &&
    !e.equations?.length &&
    !e.movedObjects?.length
  );
}

/**
 * Edits for a page-view render. Comments created or changed in the app are drawn by
 * the overlay, not by PDFium, so adding or typing into one never re-renders the page.
 * A note or drawing in the file that was moved is left out of the render (the overlay
 * draws it where it now is), so moving one re-renders the page once. Form fields that
 * were filled in are drawn by the form layer, so typing into one never re-renders the
 * page either. (Thumbnails, prints and saves use the full edits.)
 */
export function viewEdits(e: PageEdits): PageEdits {
  if (!e.changedAnnots?.length && !e.annotations?.length && !e.fields?.length) return e;
  const moved = (e.changedAnnots ?? []).filter((c) => c.at).map((c) => c.index);
  const removedAnnots = moved.length ? [...new Set([...e.removedAnnots, ...moved])] : e.removedAnnots;
  return {
    removedObjects: e.removedObjects,
    removedAnnots,
    blocks: e.blocks,
    ...(e.replacedImages?.length ? { replacedImages: e.replacedImages } : {}),
    ...(e.equations?.length ? { equations: e.equations } : {}),
    ...(e.movedObjects?.length ? { movedObjects: e.movedObjects } : {}),
  };
}

/** The edits without a replacement for the picture at `index`. */
export function withoutReplacement(e: PageEdits, index: number): PageEdits {
  if (!e.replacedImages?.some((r) => r.index === index)) return e;
  const rest = e.replacedImages.filter((r) => r.index !== index);
  const { replacedImages: _, ...others } = e;
  return rest.length ? { ...others, replacedImages: rest } : others;
}

/** Pictures the edits use, for keeping them held while any undo step needs them. */
export function editImages(e: PageEdits): number[] {
  return (e.replacedImages ?? []).map((r) => r.image);
}
