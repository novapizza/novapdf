# One Document View, Floating Tool Bars: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge Read and Edit into one tool-driven document view, replace the docked tool bar with Lumia-style floating bars, edit rotated pages turned, and give Organize a selection rectangle and its own floating bar.

**Architecture:** One `DocTool` union replaces Read's `ReadTool` plus Edit's `"select" | "text"`; a tool's family (comment or text) replaces `mode`. A shared `FloatingBar` measures its groups and picks the first fold stage that fits; `DocumentBar` and `OrganizeBar` build on it. Edit overlays move into a layer turned with `rotationTransform`, like `AnnotationLayer`.

**Tech Stack:** React 19, TypeScript, Tailwind 4, Vitest + Testing Library (jsdom, `src/test/tauri.ts` fake backend), Playwright E2E (Windows only).

**Spec:** `docs/superpowers/specs/2026-12-11-merged-document-view-design.md`

## Global Constraints

- No commits. Jasper commits when he says so; tasks end with tests passing, not with a commit.
- Vitest needs Node 23: `export PATH=~/.nvm/versions/node/v23.11.0/bin:$PATH` before `npx vitest` / `npm run typecheck`.
- Coverage gates are per file and only go up (`vitest.config.ts`); `src/lib/**` needs ~98% lines/functions. A new untested file fails the gate.
- E2E runs on Windows only. On macOS, E2E edits are checked with the ad-hoc typecheck: `npx tsc --ignoreConfig --noEmit --module esnext --moduleResolution bundler --target es2022 --skipLibCheck --strict --noUnusedLocals --allowJs e2e/*.ts 2>&1 | grep -E "TS6133|TS6192|TS2305|TS2304|TS2339|TS2345"` (expect no output).
- Visual checks run in WebKit against the preview (`http://localhost:1420/design/preview/index.html`, Vite dev server on 1420) with Playwright's installed `webkit`. Measure first; screenshot only for what the eye must judge, cropped.
- Nova rules: colours from roles only; no motion except the segmented pill's 160ms slide; disabled controls are `text-fg-disabled`, never faded; no shadows (the tab-bar clip shadow is the one exception).
- Floating bar: `flex items-center p-2.5 rounded-lg bg-toolbar ring-1 ring-inset ring-line`, groups 40px apart, `gap-3` inside a group, framed `ICON_BUTTON`s (32px, 16px icons), 10px from the side panels/edges, 20px above the bottom.
- Product name rules from CLAUDE.md stand: never rename `novapdf.*` keys, ids or the crate.
- All copy for UI, docs and the style guides goes through the `stop-slop` skill before it is shown.

## Review Focus

1. Switching from a text tool to a comment tool (or the reverse) with a typing box or comment card open: the text commits / the card saves, nothing is lost. Test in Task 4.
2. A page rotated 90° or 270° with Edit text / Add text: a click places the text box where you clicked, and a drag moves it the way the pointer moves. Tests in Task 2 (helper) and Task 5 (surface).
3. Organize: a press on a card still starts a reorder drag; only a press on empty grid space starts the selection rectangle; a click on empty space clears the selection. Test in Task 7.
4. A 720px-wide window: the document bar and Organize bar never wrap or overflow; the last fold stage is used when nothing fits. Test in Task 3 (`pickStage`) and a WebKit measurement in Task 4.
5. Typing V or T inside the typing box, a text field or the page field must type the letter, not switch tools. Test in Task 4.

---

### Task 1: Spike: a turned textarea in WebKit and Chromium (throwaway)

**Files:**
- Create (scratchpad only, never in the repo): `<scratchpad>/turned-textarea.html`, `<scratchpad>/turned-textarea.mjs`

- [ ] **Step 1:** Write a static page with a 400×300 box turned by `translate(300px,0) rotate(90deg)` (origin top-left), holding a `<textarea>` with two lines of text.
- [ ] **Step 2:** With Playwright `webkit` (installed) and `chromium` (run `npx playwright install chromium` if missing), focus the textarea, type "abc", press Shift+ArrowLeft twice, read `selectionStart/End` and `value`, and check `document.activeElement`. Expected: value ends with "abc", selection length 2, focus kept.
- [ ] **Step 3:** One cropped screenshot per engine of the turned box with the caret, to judge that the caret draws turned with the text.
- [ ] **Step 4:** Record the result in the spec's section 4 (one line: works / falls back). If either engine fails, Task 5 uses the fallback: the typing box is drawn outside the turned layer, upright, at `boxToRotated` of the paragraph box.

### Task 2: Pure helpers: tools and rotated drag deltas

**Files:**
- Create: `src/lib/tools.ts`, `src/lib/tools.test.ts`
- Modify: `src/lib/textSelect.ts` (after `boxToRotated`), `src/lib/textSelect.test.ts`

**Interfaces:**
- Produces:
  - `export type DocTool = "hand" | "select" | "edit" | "text" | "highlight" | "note" | "ink"`
  - `export const DOC_TOOLS: { key: DocTool; label: string; icon: IconName; tip: string }[]`, in this order: hand "Hand" `hand` "Hand (Esc)"; select "Select text" `text_select`; edit "Edit text" `select` "Edit text (V)"; text "Add text" `text_box` "Add text (T)"; highlight "Highlight" `highlight`; note "Note" `note`; ink "Draw" `draw`. Tips built with `withKey`.
  - `export function isTextTool(t: DocTool): t is "edit" | "text"`
  - `export function deltaToUnrotated(dx: number, dy: number, rotation: Rotation): { dx: number; dy: number }`

- [ ] **Step 1: Failing tests.**

```ts
// tools.test.ts
expect(DOC_TOOLS.map((t) => t.key)).toEqual(["hand", "select", "edit", "text", "highlight", "note", "ink"]);
expect(isTextTool("edit")).toBe(true); expect(isTextTool("text")).toBe(true);
expect(["hand", "select", "highlight", "note", "ink"].some((t) => isTextTool(t as DocTool))).toBe(false);
// textSelect.test.ts
expect(deltaToUnrotated(3, 5, 0)).toEqual({ dx: 3, dy: 5 });
expect(deltaToUnrotated(3, 5, 90)).toEqual({ dx: 5, dy: -3 });
expect(deltaToUnrotated(3, 5, 180)).toEqual({ dx: -3, dy: -5 });
expect(deltaToUnrotated(3, 5, 270)).toEqual({ dx: -5, dy: 3 });
// Consistent with toUnrotated: moving a point by (dx,dy) on screen moves its unrotated image by the mapped delta.
for (const r of [0, 90, 180, 270] as const) {
  const a = toUnrotated(10, 20, r, 100, 200), b = toUnrotated(13, 25, r, 100, 200);
  expect(deltaToUnrotated(3, 5, r)).toEqual({ dx: b.x - a.x, dy: b.y - a.y });
}
```

- [ ] **Step 2:** `npx vitest run src/lib/tools.test.ts src/lib/textSelect.test.ts`: FAIL (missing exports).
- [ ] **Step 3:** Implement. `READ_TOOLS` in `AnnotationLayer.tsx` stays for now (removed in Task 4).
- [ ] **Step 4:** Same command: PASS.

### Task 3: `FloatingBar` primitive with measured fold stages

**Files:**
- Create: `src/components/FloatingBar.tsx`, `src/components/FloatingBar.test.tsx`

**Interfaces:**
- Produces:
  - `export const FLOATING_BAR = "flex items-center p-2.5 rounded-lg bg-toolbar ring-1 ring-inset ring-line"` (replaces the one in `FindBar.tsx`, which imports this one).
  - `export interface BarSlot { key: string; variants: ReactNode[]; right?: boolean }`: `variants[0]` is the widest form; later entries are folded forms; `null`-like empty fragments allowed for "hidden".
  - `export type Stage = Record<string, number>`: slot key → variant index; slots not named use 0.
  - `export function pickStage(slots: BarSlot[], stages: Stage[], widths: Map<string, number[]>, avail: number): number`: the first stage index whose total (variant widths + 40px between slots + 20px padding) is `<= avail`; the last index when none fits; 0 when `avail <= 0` (not measured yet).
  - `export function FloatingBar(props: { label: string; slots: BarSlot[]; stages: Stage[]; className?: string })`: renders `role="toolbar"` `aria-label={label}` with `FLOATING_BAR`, the first `right` slot gets `ml-auto`. Measuring copies of every variant sit in an `aria-hidden inert` invisible absolute box (Lumia's pattern), measured in a layout effect and a `ResizeObserver` on the bar.
  - `export function CalloutButton(props: { icon: IconName; label: string; children: ReactNode })`: an `ICON_BUTTON` with `group/on relative`, `aria-pressed` while open, `data-tip` only while closed, `<OnStrip />` while open; opens a `Callout` (`panel`) anchored to itself.

- [ ] **Step 1: Failing tests.**

```ts
const slots = [{ key: "a", variants: [<i />, <i />] }, { key: "b", variants: [<i />] }];
const w = new Map([["a", [200, 32]], ["b", [100]]]);
expect(pickStage(slots, [{}, { a: 1 }], w, 400)).toBe(0);   // 20 + 200 + 40 + 100 = 360
expect(pickStage(slots, [{}, { a: 1 }], w, 300)).toBe(1);   // 20 + 32 + 40 + 100 = 192
expect(pickStage(slots, [{}, { a: 1 }], w, 100)).toBe(1);   // nothing fits: last
expect(pickStage(slots, [{}, { a: 1 }], w, 0)).toBe(0);     // unmeasured
// FloatingBar renders role=toolbar with the label, variants[0] by default.
// CalloutButton: click opens a callout with its children, aria-pressed true, no data-tip; Esc closes.
```

- [ ] **Step 2:** `npx vitest run src/components/FloatingBar.test.tsx`: FAIL.
- [ ] **Step 3:** Implement. Hidden variants are not rendered in the live row (only in the measuring box), so they hold no focus.
- [ ] **Step 4:** PASS. `FindBar.tsx` imports `FLOATING_BAR` from here; `npx vitest run src/components/FindBar.test.tsx` PASS.

### Task 4: One document view, tool-driven; the document bar; the top-bar switch

**Files:**
- Create: `src/components/DocumentBar.tsx`, `src/components/DocumentBar.test.tsx`
- Modify: `src/components/Shell.tsx` (`Section`), `src/components/TopBar.tsx` (`VIEWS`), `src/App.tsx`, `src/components/DocumentView.tsx`, `src/components/AnnotationLayer.tsx` (drop `READ_TOOLS`, `ReadTool` re-exported from `tools.ts` as the comment subset or replaced by `DocTool`), `src/components/Library.tsx` (`onShow("read")` → `"doc"`), `src/components/ToolBar.tsx` (delete `ReadToolBar`, `EditToolBar`)
- Test: `src/App.test.tsx`, `src/components/TopBar.test.tsx`, `src/components/DocumentView.test.tsx`, `src/components/ToolBar.test.tsx`, `src/components/Library.test.tsx`

**Interfaces:**
- Consumes: `DocTool`, `DOC_TOOLS`, `isTextTool` (Task 2); `FloatingBar`, `BarSlot`, `Stage`, `CalloutButton` (Task 3).
- Produces:
  - `Section = "library" | "doc" | "grid"`; `DocMode` removed.
  - `DocumentViewProps`: drop `mode`, `onExitEdit`, `readTool`, `onReadTool`; add `tool: DocTool`, `onTool: (t: DocTool) => void`. Keep `annotStyle`, add `onAnnotStyle: (s: AnnotStyle) => void`, `onClean: () => void`.
  - `DocumentBar(props: { tool: DocTool; onTool; style: AnnotStyle; onStyle; watermark: boolean; onWatermark; onClean; restore: { page: number; disabled: boolean; run: () => void }; thumbnails: boolean; onThumbnails; page: number; pageCount: number; onPage: (n: number) => void; zoomPercent: number; onZoomOut; onZoomIn; atFit: boolean; onFit; findOpen: boolean; onFind })`, `aria-label="Document tools"`.
  - Slots and stages for `DocumentBar` (spec section 5 fold order): slots `tools` [Segmented, one CalloutButton "Tools"], `options` [inline Marker + swatches, CalloutButton "Colour" (`palette`)], `document` [Watermark + Remove watermarks + Restore page, CalloutButton "More" (`more`)], `nav` (right) [previous + PageJump + next, previous + next], `zoom` [group with %, group without %], `view` [Thumbnails], `find` [Find]. Stages: `{}`, `{options:1}`, `{options:1, tools:1}`, `{options:1, tools:1, document:1}`, `+{zoom:1}`, `+{nav:1}`.
  - Restore page is wired here: `restore.run` calls the existing `setPageEdits(focusPage.id, EMPTY_EDITS)` and clears the selection; `restore.disabled` is `editsAreEmpty(focusPage.edits)`. Task 6 removes the Inspector's copy.

- [ ] **Step 1: Failing tests** (new and changed):
  - `DocumentBar.test.tsx`: the tool Segmented shows the seven tools in `DOC_TOOLS` order with `aria-pressed` on `tool`; picking "Edit text" calls `onTool("edit")`; swatches show only for highlight / note / ink, Marker only for ink; Restore is disabled with `restore.disabled` and its tooltip is "Restore page 3"; Watermark carries the on strip when `watermark`.
  - `TopBar.test.tsx`: the `group` "View" has two buttons named "Edit" and "Organize" (icon segments, no visible text); clicking "Organize" calls `onNavigate("grid")`.
  - `DocumentView.test.tsx`: with `tool="hand"` a click on a paragraph creates nothing and `load_page_text` is not called; with `tool="edit"` page text loads and a click on a paragraph opens the typing box (`role="textbox"` "Paragraph text"); switching `tool` from `"edit"` to `"hand"` with the typing box open commits the text (an `onChangeEdits` call with the new text); Esc with nothing open calls `onTool("hand")`; V calls `onTool("edit")`, T calls `onTool("text")`, but V typed into the typing box types "v"; Find opens with `tool="edit"`.
  - `App.test.tsx`: replace every `Reader tools` / `Selection tools` navigation lookup with the `Document tools` toolbar; `showView` helper takes `"Edit" | "Organize"`; the command palette has "Edit document" and no "Read"; opening a file lands in the document view with Hand.
  - `Library.test.tsx`: the document card calls `onShow("doc")`.
- [ ] **Step 2:** `npx vitest run src/components/DocumentBar.test.tsx src/components/TopBar.test.tsx src/components/DocumentView.test.tsx src/App.test.tsx src/components/Library.test.tsx`: FAIL.
- [ ] **Step 3: Implement.**
  - App: `const [tool, setTool] = useState<DocTool>("hand")` replaces `readTool`; every `"read" | "edit"` target becomes `"doc"`; `openFind` navigates to `"doc"` without touching the tool; commands `v-read` and `v-edit` become one `{ id: "v-doc", title: "Edit document", description: "Change text, add comments and text boxes", icon: "edit" }`; remove the `ReadToolBar`, `EditToolBar` renders.
  - DocumentView: `const editMode = isTextTool(props.tool)`; remove the internal `tool` state and the `#edit-tools` portal; the family-switch effect (today `[editMode]`) stays keyed on `editMode`; `findOpen = props.findRequest > 0`; keyboard: in the text family Esc clears pick → selection → `onTool("hand")` (no more `onExitEdit`); V/T call `onTool` in both families, guarded by the existing `typing` check; replace the floating "Page and zoom" div with `<DocumentBar …/>` placed `absolute left-2.5 right-2.5 bottom-5 z-10`; the scroll content's bottom margin becomes `mb-[92px]`.
  - TopBar: `VIEWS = [{ key: "doc", icon: "edit", title: "Edit" }, { key: "grid", icon: "grid", title: "Organize" }]`.
- [ ] **Step 4:** Step 2's command: PASS. Then `npm run typecheck`: no errors. Then `npx vitest run`: PASS (fix any other spec that referenced `mode` or `Reader tools`).
- [ ] **Step 5: WebKit check.** Preview with `?pages=3`, viewport 720×600 and 1400×800: measure that the `Document tools` toolbar's `scrollWidth <= clientWidth` and its height is 52px at both widths, and that the stage at 720 has the tools folded. One cropped screenshot of the bar at both widths in one image.

### Task 5: Edit on the turned page

**Files:**
- Modify: `src/components/PageSurface.tsx`, `src/components/DocumentView.tsx` (lines that branch on `editMode` for rotation: `sizes` ~162, `openAnnot` ~792, `jumpTo` ~877)
- Test: `src/components/DocumentView.test.tsx`

**Interfaces:**
- Consumes: `deltaToUnrotated` (Task 2), `rotationTransform`, `toUnrotated` (existing).

- [ ] **Step 1: Failing tests** in `DocumentView.test.tsx`, a page with `rotation: 90` and `tool="edit"`:
  - the page-view `render_page` request carries `rotation: 90`;
  - the edit layer element (`.edit-layer`) has `style.transform` equal to `rotationTransform(90, W*scale, H*scale)`;
  - with `tool="text"`, a click at a screen point creates a text block whose `x` / `baseline - 12*0.8` equal `toUnrotated(point)` (rounded to 2 places);
  - dragging a text block by (30, 10) px at scale 1 calls `onChangeEdits` with the block moved by `deltaToUnrotated(30, 10, 90)`;
  - the "Shown unrotated" badge text is absent.
- [ ] **Step 2:** `npx vitest run src/components/DocumentView.test.tsx`: FAIL.
- [ ] **Step 3: Implement** in `PageSurface.tsx`: `rotation = page.rotation`; wrap paragraph outlines, loose objects, blocks, `InlineEditor` (or, per Task 1's result, everything but `InlineEditor`) and the line-budget pill in `<div className="edit-layer absolute top-0 left-0 origin-top-left" style={{ width: W*scale, height: H*scale, transform: rotationTransform(rotation, W*scale, H*scale) }}>` where `W×H` is the unrotated page; `toPage` maps through `toUnrotated`; block drag maps `dx,dy` through `deltaToUnrotated` for both the live `translate` and `moveBlock`; delete the rotation badge; the placeholder thumbnail no longer checks `editMode`. In `DocumentView.tsx` drop the three rotation branches.
- [ ] **Step 4:** Step 2's command: PASS; `npx vitest run`: PASS.
- [ ] **Step 5: WebKit check.** Preview, rotate page 1 in Organize, back to the document, Edit text: one cropped screenshot showing the page turned with its paragraph outlines lined up on the text.

### Task 6: Floating Inspector, no empty state, Restore in the bar

**Files:**
- Modify: `src/components/Inspector.tsx` (remove the nothing-selected branch, ~lines 327-350, and `onRestorePage`), `src/components/DocumentView.tsx` (Inspector placement ~1328; `Filmstrip`'s `editMode` prop and its `max-[1100px]:hidden` ~1535)
- Test: `src/components/Inspector.test.tsx`, `src/components/DocumentView.test.tsx`

- [ ] **Step 1: Failing tests:**
  - `Inspector.test.tsx`: the "Select text to edit it" state and the Restore button are gone (delete those tests; add none for them).
  - `DocumentView.test.tsx`: with `tool="edit"` and nothing selected, no `complementary` "Inspector" region exists; after clicking a text block, it exists and the page images keep their width (same `width` style before and after); the filmstrip `aside` "Pages" has no `max-[1100px]:hidden` class with `tool="edit"`; the bar's "Restore page 1" is disabled on an unedited page, enabled after an edit, and clicking it calls `onChangeEdits` with `EMPTY_EDITS` for that page.
- [ ] **Step 2:** `npx vitest run src/components/Inspector.test.tsx src/components/DocumentView.test.tsx`: FAIL.
- [ ] **Step 3: Implement:** render the Inspector (and `LinkEditor`) only when `sel || draft`, inside `absolute top-2.5 right-2.5 bottom-[92px] w-[296px] z-20 overflow-y-auto rounded-lg bg-toolbar ring-1 ring-inset ring-line` within the content area; it no longer takes flex width.
- [ ] **Step 4:** Step 2's command: PASS; `npx vitest run`: PASS.

### Task 7: Organize: selection rectangle, click to deselect, floating bar

**Files:**
- Create: `src/lib/marquee.ts`, `src/lib/marquee.test.ts`, `src/components/OrganizeBar.tsx`, `src/components/OrganizeBar.test.tsx`
- Modify: `src/components/PageGrid.tsx`, `src/App.tsx`
- Delete: `src/components/ToolBar.tsx`, `src/components/ToolBar.test.tsx` (move `ThumbSlider`, `THUMB_MIN = 110`, `THUMB_MAX = 320` and the delete button's count badge into `OrganizeBar.tsx`)
- Test: `src/components/PageGrid.test.tsx`, `src/App.test.tsx`

**Interfaces:**
- Produces:
  - `export type MarqueeMode = "replace" | "add" | "flip"`
  - `export function marqueeRect(a: Point, b: Point): Rect`
  - `export function hitIds(rect: Rect, cards: { id: string; rect: Rect }[]): Set<string>` (touching counts, edges inclusive)
  - `export function applyMarquee(base: Set<string>, hit: Set<string>, mode: MarqueeMode): Set<string>`
  - `PageGrid` props: add `onSetSelection: (ids: Set<string>) => void`.
  - `OrganizeBar(props: { selected: number; onRotate: (d: 90 | -90) => void; onDelete: () => void; thumbWidth: number; onThumbWidth: (w: number) => void })`, `aria-label="Page tools"`, placed `absolute left-2.5 right-2.5 bottom-5 z-10`; slots `edit` [rotate left, rotate right, delete], `size` (right) [slider, CalloutButton "Thumbnail size" (`grid`) holding the slider]; stages `{}`, `{size:1}`.

- [ ] **Step 1: Failing tests:**

```ts
// marquee.test.ts
expect(marqueeRect({ x: 10, y: 40 }, { x: 0, y: 0 })).toEqual({ x: 0, y: 0, width: 10, height: 40 });
const cards = [{ id: "a", rect: { x: 0, y: 0, width: 10, height: 10 } }, { id: "b", rect: { x: 20, y: 0, width: 10, height: 10 } }];
expect(hitIds({ x: 5, y: 5, width: 15, height: 1 }, cards)).toEqual(new Set(["a", "b"])); // touches b's edge at x=20
expect(applyMarquee(new Set(["a", "c"]), new Set(["a", "b"]), "replace")).toEqual(new Set(["a", "b"]));
expect(applyMarquee(new Set(["a", "c"]), new Set(["a", "b"]), "add")).toEqual(new Set(["a", "b", "c"]));
expect(applyMarquee(new Set(["a", "c"]), new Set(["a", "b"]), "flip")).toEqual(new Set(["b", "c"]));
```

  - `PageGrid.test.tsx`: a pointer-down on the listbox's empty space, move past 6px, up: `onSetSelection` called with the cards under the rectangle (stub `getBoundingClientRect` on cards); with Shift, the result adds; with Meta/Ctrl, it flips; the rectangle element (`.marquee`, `border-accent bg-accent/15`) shows while dragging and is gone after; a click (no move) on empty space calls `onSetSelection(new Set())`; a pointer-down on a card never calls `onSetSelection`.
  - `OrganizeBar.test.tsx`: with `selected=0` rotate left/right and delete are disabled; with 2, delete is labelled "Delete 2 pages" and shows the count; there is no "Edit page" or "Deselect all" button; the slider sets `onThumbWidth`.
  - `App.test.tsx`: Organize shows the `Page tools` toolbar; Enter on a selection and double-click a card still open the document.
- [ ] **Step 2:** `npx vitest run src/lib/marquee.test.ts src/components/PageGrid.test.tsx src/components/OrganizeBar.test.tsx src/App.test.tsx`: FAIL.
- [ ] **Step 3: Implement.** `PageGrid`: pointer handlers on the listbox that act only when `e.target === e.currentTarget` (empty space); live selection while dragging from the base selection at pointer-down; auto-scroll the listbox by up to 12px per frame within 40px of its top or bottom edge; the grid's padding-bottom becomes `pb-[92px]`. App renders `OrganizeBar` inside `main` over the grid and drops `OrganizeToolBar`.
- [ ] **Step 4:** Step 2's command: PASS; `npm run typecheck`; `npx vitest run`: PASS; `npm run test:coverage`: gate passes (raise thresholds in `vitest.config.ts` if coverage rose).
- [ ] **Step 5: WebKit check.** Preview `?pages=12`, Organize: drive a drag on empty space across two cards; measure that two cards carry `.selected`; one cropped screenshot mid-drag showing the rectangle.

### Task 8: E2E, project docs and the global style guide

**Files:**
- Modify: `e2e/app.ts` (`showView(page, "Edit" | "Organize")`, add `pickTool(page, name: string)` clicking the button in the `Document tools` toolbar), `e2e/comments.spec.ts:16`, `e2e/edit.spec.ts`, `e2e/open.spec.ts:104-143`, `e2e/organize.spec.ts:21-22`, `e2e/watermark.spec.ts:57`
- Modify: `CLAUDE.md` (the comments invariant: "with a comment tool only"; "Read and Edit" wording), `design/STYLEGUIDE.md` (Top bar, remove Tool bar, document bar, Organize, Inspector), `README.md` (any Read / Edit view wording), `~/Documents/SaaS/Nova/STYLEGUIDE.md` › Floating bars (the rules in spec section 5)

- [ ] **Step 1:** Update the E2E helpers and specs: `"Reader tools"` / `"Selection tools"` navigation lookups become the `Document tools` / `Page tools` toolbars; `showView(page, "Edit")` followed by `pickTool(page, "Edit text")` where a test edits text; `showView(page, "Read")` becomes `showView(page, "Edit")`. Add one E2E in `organize.spec.ts`: drag on empty grid space across the first two cards, then the status bar says "2 selected"; click empty space, then "2 selected" is gone. Add one E2E in `edit.spec.ts`: rotate page 1 right in Organize, open it, pick Edit text, click its first paragraph, type, save, reopen in a second instance: the text is there and the page is turned.
- [ ] **Step 2:** Run the E2E typecheck from Global Constraints: no output.
- [ ] **Step 3:** Update the four docs. Run each changed passage through `stop-slop`.
- [ ] **Step 4:** `npm run typecheck` and `npx vitest run`: PASS. Note in the hand-off that E2E needs a Windows run.
