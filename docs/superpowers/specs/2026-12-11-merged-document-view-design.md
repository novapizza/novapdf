# One document view, floating tool bars

Date: 2026-12-11. Branch: `style/nova-restyle` (uncommitted restyle work; this builds on it).

## Why

Jasper's review of the restyle:

- The docked tool bar under the tabs (`ToolBar.tsx`, 33px) is redundant: the document already has a floating bar.
- Read and Edit do the same thing from the user's side: you look at the document and change it. With two views you pick a mode before you can act.
- Organize needs Finder-like selection: drag on empty space to select pages, click empty space to deselect.

Done means: two places for a document instead of three (the document, and Organize), every tool one click away in a floating bar styled like Lumia's, and rotated pages edited the way they look.

## Goals

1. Remove the docked tool bar row in every view.
2. Merge Read and Edit into one document view. The tool you pick decides what a click does.
3. Top bar: the Read | Organize | Edit text switch becomes an icon-only switch with two options, the document (edit icon) and Organize (grid icon), Lumia's segmented look.
4. The document view's floating bar holds all its tools, styled like Lumia's editor bar.
5. Edit on the turned page: a page rotated in NovaQuire shows turned while you edit its text, as comments already do in Read.
6. Organize: drag on empty space draws a selection rectangle; a click on empty space deselects; a new floating bar with rotate and delete. Drop the Edit page and Deselect buttons.
7. Write Lumia's floating-bar rules into the global Nova style guide (`~/Documents/SaaS/Nova/STYLEGUIDE.md`), where they are missing.

## Non-goals

- No change to the edit model, save, the worker or the IPC protocol. Edits stay `{ removedObjects, removedAnnots, blocks, changedAnnots, annotations }` in the file's unrotated page space.
- No change to the Library, Settings, tab bar or status bar beyond what the view merge forces.
- No new tools. Every tool that exists today stays and nothing is added.
- Open and Save stay in the top bar. (Undo and Redo moved to the floating bars; see call 5.)

## Anti-goals

- A merged view that creates a comment when you meant to edit text, or the reverse. The active tool must always be visible and decide the outcome.
- Rotated pages that jump between orientations when you switch tools.
- A floating bar that clips or wraps on a narrow window.

## Constraints

- PDF input is hostile and memory is a product requirement (CLAUDE.md). Page text (`loadPageText`) is only loaded while a text-editing tool is active, as today in Edit; switching tools must not load text for every page.
- Comment-only edits must never set `changed` in `build` (CLAUDE.md invariant); unchanged.
- Coverage gates are per file and only go up. E2E tests run on Windows only; the WebKit preview (`design/preview/index.html`) is the macOS check.
- Nova rules: no motion except the listed ones (a segmented pill's slide is allowed), no opacity on disabled controls, roles only for colours.

## Approaches considered (editing on turned pages)

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Turn the edit layer like comments: edit overlays (paragraph outlines, loose objects, text boxes, the typing box, the line-budget pill) live in one layer sized to the unrotated page and turned with `rotationTransform`; pointer positions and drag distances are mapped back with `toUnrotated`. | Copies a pattern that already works (`AnnotationLayer.tsx:217, :316`). Block coordinates, the Inspector, save and undo stay as they are. Risk: the typing box (a textarea) turned 90° needs checking in WebKit and WebView2. |
| B | Convert every edit position to screen space with `boxToRotated` and back on every change. | Many more places to get wrong; the Inspector numbers need converting too. |
| C | Ask PDFium for text positions on the turned page. | Edits would no longer be in page space; save would need converting back. Breaks "edits are data". |

Jasper picked A ("handle it like the read function works now, where it edits in the rotated view"). Pages rotated in NovaQuire are always a fix to a wrong orientation, so editing must happen on the turned page.

## The design

### 1. Views and navigation

- `Section` becomes `"library" | "doc" | "grid"` (Read and Edit merge into `doc`). Everything that targeted `"read"` or `"edit"` targets `doc`: opening files (`addOutcomes`), the Library's document card, `openInDocument`, Find, the commands.
- Commands: "Read" and "Edit" become one, "Edit document" (`edit` icon), "Change text, add comments and text boxes". "Organize pages" stays.
- Top bar: the `Segmented` with two icon segments, `edit` (Lucide `SquarePen`, tooltip "Edit") and `grid` (Lucide `LayoutGrid`, tooltip "Organize"), in the same place as today's switch. Icon segments per the global guide: 28 × 26px, 16px icons. Shown only with a tab open and Settings closed, as today.
- Organize → document: the edit segment, Enter on a selection, or a double-click on a card opens the document at the first selected page (today's `openInDocument`).

### 2. The docked tool bar goes

- Remove `ReadToolBar`, `OrganizeToolBar`, `EditToolBar` and the `#edit-tools` portal from the layout. `foldCount` and the More-menu logic in `ToolBar.tsx` can be reused by the floating bars or removed; builder's choice.
- The tab bar sits on the content.

### 3. The document view's tools

One tool set, picked in one segmented control:

| Tool | Key | What a click does | Comes from |
|---|---|---|---|
| Hand | Esc | Select, open and move comments (no panning; the page scrolls with the wheel) | Read |
| Select text | | Select and copy text | Read |
| Edit text | V | One click on a paragraph opens the typing box (as today); text boxes and loose objects select on click, a double-click on a text box types | Edit "Select and edit" |
| Add text | T | Click to place a new text box | Edit "Text" |
| Highlight | | Highlight text | Read |
| Note | | Place a note | Read |
| Draw | | Ink | Read |

- The tool's family decides the behaviour that `mode` decides today. Comment tools (Hand, Select text, Highlight, Note, Draw) behave as Read does now: comments are created and selected, Find works. Text tools (Edit text, Add text) behave as Edit does now: page text loads, paragraphs outline, new comments are drawn dimmed and can't be created (the CLAUDE.md rule "comments are created in read view only" becomes "with a comment tool only").
- **Inspector** (Jasper: drop its help-text version, move Restore to the bar):
  - It shows only while a paragraph, text box or loose object is selected, or a paragraph link is being drawn (`LinkEditor`). With nothing selected it is gone. The empty state ("Select text to edit it", the Add text hint, Restore page) is removed.
  - It floats over the right of the document (10px from the edge, `bg-toolbar`, inset `line` ring, `rounded-lg`, 296px wide, scrolls inside when tall) instead of docking. A docked panel that comes and goes with the selection would resize every page on each click at fit width. When the selected paragraph or text box would sit under the panel, the document scrolls sideways or the panel moves to the left edge: builder's call.
  - Its contents for a selection stay as they are (format, fine layout, linking, Delete, Remove everywhere).
- Switching family finishes open work the way switching mode does today (`DocumentView.tsx:654`): an open comment card saves, an open text edit commits.
- Esc: as today within each family; when nothing is open, Esc goes back to Hand (today Edit's Esc leaves the view).
- Find (Mod+F) works with every tool. Today it forces Read.
- The tool persists per app session like `readTool` does today (state in `App.tsx`), so moving between Organize and the document keeps it.

### 4. Editing on the turned page (approach A)

In `PageSurface.tsx`:

- `rotation` is always `page.rotation` (today `editMode ? 0 : page.rotation`, line 114). The page image is rendered turned, as in Read.
- The edit overlays move into one layer box sized to the unrotated page (`W × H` points × scale) with `transform: rotationTransform(rotation, W, H)`, origin top-left, like `AnnotationLayer`'s box. Inside it, all positions stay in unrotated page coordinates (`px(...)` as today).
- `toPage` maps through `toUnrotated` (as `AnnotationLayer.tsx:217`), so `clickEmpty` gets unrotated points.
- Block drag: screen `dx, dy` are turned back by the page rotation before `moveBlock` (90°: `(dy, -dx)`; 180°: `(-dx, -dy)`; 270°: `(-dy, dx)`), and the live `translate` during the drag is applied inside the turned layer with the same mapped delta. A small pure helper in `lib/textSelect.ts` next to `toUnrotated`, tested there.
- `InlineEditor` lives inside the turned layer, so the textarea turns with the page and text typed into it reads upright on screen.
- The plan starts with a throwaway check of a turned textarea (caret, selection, IME, scroll into view) in WebKit (the macOS preview) and Chromium (WebView2's engine). If it misbehaves, the fallback: draw the typing box outside the turned layer, upright on screen at `boxToRotated` of the paragraph's box. The rest of the layer stays turned.
- Checked 2026-12-11 (Task 1): a textarea turned 90° types, selects with Shift+arrows and keeps focus in WebKit and Chrome; text and selection turn with the box. No fallback needed.
- Remove the "Shown unrotated, turned N° on save" badge (`PageSurface.tsx:379`).
- In `DocumentView.tsx`, drop the `editMode` branches that existed only for rotation: page sizes always use `displaySize` (line 162), `jumpTo` and `openAnnot` always map through rotation (lines 792, 877), the placeholder thumbnail is always allowed (`PageSurface.tsx:139`).
- The filmstrip's narrow-window rule (`max-[1100px]:hidden` in Edit, `DocumentView.tsx:1535`) goes: it made room for the docked Inspector, which now floats. The filmstrip shows or hides only with its Thumbnails toggle.
- The Inspector keeps showing X and Baseline in the file's unrotated page coordinates (builder's call to revisit; not asked).

### 5. Floating bars, Lumia's style

Global rules to add to `~/Documents/SaaS/Nova/STYLEGUIDE.md` › Floating bars (taken from Lumia's `components/AnnotationCanvas/ToolBar.tsx` and `windows/editor/Editor.tsx`):

- A bar that carries a tool set runs the width of its content area: `left`/`right` 10px from the panels or window edge beside it, 20px above the bottom (Lumia `EDGE_X = 10`, `EDGE_Y = 20`). It moves aside for docked side panels.
- Inside: `flex items-center p-2.5 rounded-lg bg-toolbar ring-1 ring-inset ring-line`, groups 40px apart, controls inside a group `gap-3`.
- Controls are framed `ICON_BUTTON`s (32px, `bg-elevated border-line`), not bare `TOOL_BUTTON`s.
- The tool set is one icon `Segmented` (sliding accent pill). The active tool's options (colours, Marker) follow it in the same group.
- Zoom is one framed group: `h-8 inline-flex items-center py-0.5 rounded-lg bg-elevated border border-line`, parts `h-full min-w-7 ... text-fg-secondary hover:text-fg`, `w-px bg-line-subtle` dividers between parts.
- Folding, measured at every width: first a tool's options fold into callout buttons (Colour, More), then the tool set folds into one "Tools" callout button. A callout button is an `ICON_BUTTON` with the on strip while open and no tooltip while open; the callout is `rounded-lg bg-elevated ring-1 ring-inset ring-line p-2.5`.
- Disabled: `text-fg-disabled`, no hover, no opacity.

NovaQuire's document bar, left to right:

1. **Tools group:** the tool `Segmented`, then the active comment tool's options (Draw's three opacities, 30/60/100%, later replacing the Marker toggle; colour swatches for Highlight / Note / Draw).
2. **Document group:** Watermark (on strip when a watermark is set), Remove watermarks, Restore page (from the Inspector's removed empty state: sets the current page's edits back to `EMPTY_EDITS`, clears the selection; disabled when the page has no edits; tooltip "Restore page N"; Lucide `RotateCcw`, the guide's reset icon). It works with every tool, and undo brings the edits back.
3. **Right side (pushed right):** Thumbnails toggle; page navigation (previous, page field, next); the zoom group (zoom out, percent, zoom in, fit width); Find.

Fold order when the bar runs short (smallest window 720px, `interface_size.rs`): (1) the tool's options into Colour / More callout buttons, (2) the tool set into one Tools button, (3) the Document group into More, (4) the zoom percent, (5) the page field (previous / next stay). Thumbnails, zoom buttons and Find never fold. At 720px with the filmstrip open the bar has about 460px.

The page's bottom margin (today `mb-[72px]`) grows to keep the last page clear of the taller bar. The filmstrip stays docked and the bar starts 10px right of it; the floating Inspector sits above the bar's right end and never covers it.

### 6. Organize

- **Selection rectangle** (global guide › Selection rectangle): `border-accent bg-accent/15`. Starts with a pointer-down on the grid's empty space (not on a card: a card drag still reorders through dnd-kit). Cards the rectangle touches are selected live. No modifier: it replaces the selection. Shift: adds. Cmd/Ctrl: flips. The grid auto-scrolls while the pointer is near its top or bottom edge.
- **Click on empty space** (pointer-down and up without moving past the dnd-kit 6px threshold) clears the selection.
- **Floating bar**, same style and placement as the document's: rotate left, rotate right, delete (danger hover, the count badge as today), all disabled with nothing selected; the thumbnail-size slider pushed right. No Edit page button, no Deselect button (Esc and a click on empty space deselect).
- The grid's bottom padding keeps the last row clear of the bar.

### 7. Docs and tests to update

- `CLAUDE.md`: the "Comments are created in read view only" invariant and "Read and Edit show..." wording.
- `design/STYLEGUIDE.md`: Top bar, Tool bar (removed), document bar, Organize sections.
- `README.md` if it names Read / Edit views.
- E2E: `showView(page, "Read" | "Organize" | "Edit")` (13 uses) becomes the two-way switch plus picking a tool; `ReadToolBar`/`OrganizeToolBar` selectors move to the floating bars.
- Unit: `ToolBar.test.tsx`, `TopBar.test.tsx`, `DocumentView.test.tsx`, `PageSurface` tests, `App.test.tsx` (view switch, Find, Organize buttons), new tests for the marquee and the rotated-edit mapping helper.

## Left to the builder

- Component split: one `FloatingBar` primitive with folding, used by both bars, is the expected shape. Whether to port Lumia's folding code or adapt `foldCount`.
- Exact tool icons for Edit text / Add text (today `select` and `text_box`) and the tooltip wording.
- The marquee's auto-scroll speed.
- Whether the turned edit layer and `AnnotationLayer`'s turned box share a component.

## Calls made without asking (for Jasper to check)

1. Section key `doc`; the command "Edit document".
2. Organize icon `LayoutGrid` (Lumia's Grid icon) rather than `LayoutDashboard`.
3. Tool order and keys in the table in section 3; Esc returns to Hand in both families. Superseded (Jasper, 2026-12-11, after the build): Hand, Select text and Edit text merged into one Pointer (V, default; Esc returns to it). Over a paragraph the text cursor; one click edits it; a drag selects text; a click on non-text does nothing. Tools: Pointer, Add text, Note, Highlight, Draw. Later (Jasper): the tool never switches by itself, as in Lumia; only a click on a tool, V or T changes it.
4. Find works with every tool.
5. Undo / Redo move to both floating bars (Jasper, 2026-12-11, after the build: "forward and back buttons should live on the floating toolbar, too. both modes"). Document bar: before Restore page, one group, 40px after the watermark buttons ("before reset, with unrelated gap to watermark"). Organize: their own group after Rotate and Delete. The top bar keeps Open and Save as.
6. The floating bars don't auto-hide (Lumia's editor bar fades when idle).
7. Selection rectangle modifiers from the global guide (Shift adds, Cmd flips); auto-scroll near the edges.
8. Inspector numbers stay in the file's unrotated coordinates.
9. The Inspector floats over the document instead of docking, so selecting never resizes pages; the filmstrip's 1100px rule goes with the docked panel. The fold order in section 5.
11. Restore page sits in the Document group, works with every tool, disabled when the page has no edits.
10. The turned-textarea check comes first, with the upright typing box as the fallback.
