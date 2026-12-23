# NovaQuire Style Guide

NovaQuire follows the Nova Style Guide (`~/Documents/SaaS/Nova/STYLEGUIDE.md`). This file holds only what that guide leaves to the app: NovaQuire's screens, its words, its extra colours, its sign-off, and where it differs from Nova and why. Started 2026-12-11.

**Status:** the CI monitor session directs this restyle and reviewed this guide on 2026-12-11; Jasper reviews it after. Its decisions are marked "(CI monitor, 2026-12-11, for Jasper's review)". Each is meant to be easy to reverse.

NovaQuire is Tauri 2, React 19 and Tailwind 4, added at build time for this restyle (CI monitor, 2026-12-11, for Jasper's review). Before it, the app had plain CSS (`src/App.css`, 2,936 lines, the "Alexandria" look: Inter, Noto Serif headings, blue primary, soft shadows). The Nova kit (`src/components/nova`, `src/lib/nova`, `src/hooks`, `src/index.css`) is copied from NovaCirrus, which runs the same stack; each file says where it came from. Where Nova has no rule for a screen, the section copies the closest rule and names it. NovaFinder (tabs) and NovaPad (tabs, sidebar panels) solved several of these first; NovaQuire copies them so the apps match.

## Words

- **Document:** a PDF open in a tab. **Page**, **pages**. **File** means the file on disk ("Open PDF", "Save as…").
- **Views:** Read, Organize, Edit. "Read" is the reader with comment tools, "Organize" the page grid, "Edit" the text editor.
- **Comment:** anything in a file's comment layer: a note, a highlight, ink. The tools that add them are Highlight, Note and Draw; the Pointer opens and moves them.
- **Watermark:** text on every page. "Add watermark", "Remove watermarks". Both live in the one Watermark dialog (Jasper, 2026-12-12).
- **Recent files:** the files opened last, in the Open button's menu ("Recent files", "Clear list", "No recent files") and on macOS in File › Open Recent ("Clear Menu", as macOS apps say). The Library went (Jasper, 2026-12-14); Home is back as covers only.
- **Word file:** a .docx. "Import Word file…" converts one to PDF and opens it in a tab; Open stays PDF-only. The toast says "Converting plan.docx…", then "Converted plan.docx from Word" (v0.4.0 merge, 2026-12-14, for Jasper's review).
- **Commands:** the command palette.
- Shortcut text follows the platform: ⌘ symbols on macOS (⌘ O, ⌃ ⇧ 1), "Ctrl" on Windows (`src/lib/keys.ts`). Before the restyle every label said "Ctrl", also on the Mac.
- **Dates:** a comment's date reads `YYYY-MM-DD HH:MM` (24-hour), whatever the system's locale.

## Extra colours

None planned. Comment colours (highlight, note and ink swatches) and the watermark's pigments are content and keep their raw values (Nova › Colour › Roles only). The page itself is white content on the `content` layer.

**Find hits:** no new role (CI monitor, 2026-12-11, for Jasper's review). A hit is `accent` at 20%, the current hit `accent` at 40% with an `accent` ring, the way Nova's selection rectangle is see-through accent. Measured (WCAG ratios, 2026-12-11): on a white page a hit is 1.35:1 against the page, the current hit 1.40:1 against a hit and its ring 3.2:1 against its fill; on a black page a hit is 1.13:1 against the page, the current hit 1.24:1 against a hit and its ring 3.4:1 against the page. The current hit stays apart on both through its ring. Plain hits are faint on dark pages; outlining every hit in a 1px accent ring would lift them to 3.4:1 there at the cost of a busier white page. Open for Jasper.

## Sign-off

"Made with love by devs in Hanoi and a pixel pusher in Berlin", the line Lumia, NovaFinder, NovaGitX, NovaPad and NovaCirrus use.

## Screens

One main window. A view of the document in front fills the content area under the bars:

- **Top bar** (Nova › Window chrome).
- **Tab bar** under it: one tab per document (NovaFinder › Tab bar).
- **Content:** a view of the document in front (the document, or Organize) with its floating bar, or Home (with no tab open, or from the Home button).
- Nova's 15px **bottom bar** with the sign-off.
- On macOS, the system **menu bar** (see Menu bar).

No status bar (Jasper, 2026-12-14). It repeated what other parts show: the page line is the page field, "Unsaved" is the tab's dot and the accent Save button, the file count is the tab's "+2". Its other three items: the paper size is in the page field's tooltip, the selection count in the page bar, and the linked-paragraph count is gone.

Over these: Settings (a page), the Watermark and Password dialogs, Commands, the unsaved-changes dialogs, the comment card, the text selection bar, the Find bar, toasts and tooltips.

### Levels

Nova's three layers as written.

| Level | Fill | Surfaces |
|---|---|---|
| Lowest | `content` | The page area behind the pages, the page grid, Home, the Settings page |
| Bars | `toolbar` | Top bar, side panels (thumbnails, outline, comments), floating bars and the floating Inspector |
| Top | `elevated` | Controls on bars, menus, callouts, dialogs, toasts, the bottom bar |

The tab bar sits on `content`, as in NovaFinder and NovaPad, so the tabs stand out.

### Layout

Two docked bars: the top bar 53px and the tab bar 41px with 28px tabs, 94px before the page. The tools float over the content in Lumia's floating bars (see Floating bars). The docked 33px tool bar went (Jasper, 2026-12-11): it repeated the floating bar.

### Top bar

- **Left:** the app name, "NovaQuire" (`APP_NAME`), at the Logo rank, no logo (CI monitor, 2026-12-11, for Jasper's review). The old top bar had no logo; its book icon was the Library button, which went (Jasper, 2026-12-14). The kit's mark isn't approved, so the name stands alone, as in NovaCirrus (Differs).
- **Middle:** the Commands field, Nova's search field with the key cap ⌘ K at its right, placeholder "Commands". A click or ⌘ K opens Commands.
- **Right, page slot:** the view switch while a document is open: three icon segments, Read (`BookOpen`), Edit (`SquarePen`) and Organize (`LayoutGrid`), Lumia's Grid / List look (Jasper, 2026-12-11, merged Read and Edit; split again 2026-12-15 so reading never edits by accident and Edit has room for image and equation tools), then Open and Save as icon buttons (Undo and Redo moved to the floating bars, Jasper, 2026-12-11) (Save as is the accent icon button only while the current document has unsaved changes, the same flag the unsaved-changes dialogs read, and a framed icon button otherwise, disabled with no document (CI monitor, 2026-12-11, for Jasper's review); tooltips "Open (⌘ O)", "Save as (⌘ S)"), then Print, a framed icon button with the 16px `Printer`, tooltip "Print (⌘ P)", off with no document, on Home and in Settings (v0.5.0 merge, 2026-12-14, for Jasper's review). Then the app's buttons: theme (moon / sun) and the Settings gear.
- Today's text buttons "Open" and "Save as…" become icon buttons (Nova › Icon first).
- **Open and its recent files** (Jasper, 2026-12-14): Open and a narrow chevron sit in one framed group, the page and zoom groups' look (`GROUP`: a 30px Open part, a `line-subtle` divider, a 20px chevron part with a 14px `ChevronDown`; a part's icon turns `fg` under the pointer). The chevron's tooltip is "Recent files"; it opens a Nova menu, 300px wide: a row per file (up to 10, newest first: the 16px file icon, the name, its folder at the Meta rank), a bare 24px × at the row's end under the pointer (tooltip "Remove"), a divider, "Clear list". With no files, one disabled row "No recent files". Arrow keys, Home and End move through the rows, Enter opens, Delete takes the row's file off, Esc or Tab closes the menu and puts focus back on the chevron. A pick opens the file in a new tab, as Open does. With "Remember recent files" off (or the list not read yet), the chevron goes and Open is a plain framed icon button.
- **Import Word file** (v0.4.0 merge, 2026-12-14, for Jasper's review): in builds that can import Word files the menu ends with a divider and an "Import Word file…" row (the 16px `FileInput` icon). With recent files off the chevron stays for it alone, and its tooltip and the menu's name read "Import Word file". Upstream put the action on the Library and in Commands; the Library is gone, so the Open menu is its button.

### Tab bar

NovaPad's compact tab bar (41px, `bg-content`, `px-2.5`, tabs `gap-2`, `h-7` framed tabs up to 200px (`TAB_MAX_W`: 246px less the 10px padding, the Home button and a gap; Jasper, 2026-12-14), the current one with the on strip, a bare 20px × on the current tab and under the pointer).

- **Home button** (Jasper, 2026-12-14): first in the bar, 28px, framed like a tab (`bg-elevated`, `line` border, `rounded-md`). While Home is on screen it wears the on strip and `fg`; otherwise `fg-secondary`. The icon is `ListClock` for recent files and `Folder` when Home shows a folder. Tooltip "Home". The tab in front keeps `aria-selected` while Home covers it, but loses its strip, since the window shows Home.
- **A tab** shows the name, then its marks (no file icon: every document is a PDF, so it says nothing): a 14px `Lock` in `fg-tertiary` for a password-protected file (tooltip "Protected"), "+2" at the Meta rank for merged files, the unsaved dot (NovaPad: 6px `fg-secondary` where the × sits, the × replaces it under the pointer). The tab on screen and a tab with unsaved changes keep a 20px slot at the end for the × or the dot. Any other tab gives that room to its name, and under the pointer the × lays over the name's end on the hover fill (a 12px fade before it), so the tab never changes width. A name longer than the tab fades out over its last 20px at the padding, no "…" (Jasper, 2026-12-11), and the tab's tooltip shows the full name (only then; Jasper, 2026-12-14): an ellipsis goes after the last whole letter and leaves the rest empty, so the right gap came out wider than the left.
- **Overflow:** the tabs scroll sideways. Each side with tabs out of view gets a 16px shadow over the tab height, `scrim` fading to transparent (full in dark, where black on near-black barely shows; half in light). An exception to Nova's no-shadow rule (Jasper, 2026-12-11).
- **New tab:** an icon button with a plus after the tabs, tooltip "Open (⌘ O)".
- **No tabs:** the bar keeps the Home button and New tab, and the window shows Home.
- Middle-click closes a tab, as today.

### Floating bars

Lumia's editor bar (global guide › Floating bars): full width over the content, 10px from the side panel or window edge, 20px above the bottom; `p-2.5 rounded-lg bg-toolbar` with an inset `line` ring; framed 32px `ICON_BUTTON`s with 16px icons; groups 40px apart, `gap-3` inside a group. Each bar measures itself and folds step by step, no breakpoints (`FloatingBar.tsx`).

- **Document bar** ("Document tools"): first Restore page (`RotateCcw`, off while the page has no edits), Undo and Redo as one group, Restore leftmost (Jasper, 2026-12-11); 40px on, the tool switch (one icon segmented control with the mode's tools: in Read Pointer, Note, Highlight, Draw; in Edit Pointer, Add text; Jasper, 2026-12-11: Hand, Select text and Edit text merged into the Pointer), then the tool's colours in the same group (swatches; for Draw the pen sizes and an Opacity button before them (Jasper, 2026-12-11). Pen size: 1, 2 or 4 pt, inline (no button): Lumia's line-width control, a segmented control of dots in the text colour, 4, 6 and 10px across. Opacity (instead of the Marker toggle): its icon is the Lucide `Droplet` filled with white from the bottom to cover 20%, 50% or all of its area for 30%, 60% and 100%; it opens a callout with three circles that are real holes through the callout (`Callout holes`: the panel's fill on its own layer, masked open under each circle), so the page shows through, tinted by the ink at that opacity; each edged like a Lumia swatch, the `line` colour stacked on the callout's `elevated` fill, the picked one ringed like a swatch. Folded, the three circles sit in the Colour or Tools callout's row). Then Watermark (on strip when set): one button for the app's watermark and the ones already in the file, which replaced Remove watermarks (Jasper, 2026-12-12). When the file holds watermarks from other tools, it carries the 6px accent dot at its top right (the gear's dot) and its tooltip reads "Watermark, 3 found in this file"; the dot goes once they are removed and comes back on undo. At the right: the page group, styled like the zoom group (one framed box: previous, the page field "3 / 12", next, with dividers; Jasper, 2026-12-11; the field's tooltip gives the page and its paper size, "Page 3 of 12, A4 Portrait" (Jasper, 2026-12-14: it was the status bar's); the "/ 12" in `fg-disabled`, well under the number's `fg` and the zoom field's "%" in `fg-secondary`; Jasper, 2026-12-14, was `fg-tertiary`); the zoom group (one framed box: zoom out, the zoom field "150%" (type a percentage, Enter applies it), zoom in); both numbers follow the global guide › Floating bars › Values are fields with Fit width (an action, not a toggle: disabled while the page fits the width; Jasper, 2026-12-11); Find. A folded group's callout lays its controls out in one row, as in the bar, wrapping only when the window is narrower (Jasper, 2026-12-11). Folds in this order: the colours into a Colour button, the tools into a Tools button, the zoom %, the page field, zoom into a Zoom button, the page arrows, and last the colours into the Tools button. Restore page, Undo, Redo and Watermark never fold: the More button that held the two watermark buttons went with the merge, since a More holding one button is as wide as the button (Jasper, 2026-12-12).
- **Page bar** ("Page tools", Organize): Undo and Redo first, as their own group at the left end; 40px on, Rotate left, Rotate right, Delete (grey, red under the pointer, the count as a badge), all off with nothing selected. The Delete badge is the only selection count: the "3 selected" line beside it said the same and went (Jasper, 2026-12-14). The thumbnail size slider at the right, folding into a Thumbnail size button. No Edit page or Deselect buttons: Enter or a double-click opens a page, Esc or a click on empty space deselects.

### Home

The page behind the tab bar's Home button, and the whole window when no tab is open (Jasper, 2026-12-14). It shows the recent files, or every PDF in a folder (500 at most), as covers.

- **Page:** `bg-content`, `p-5`, cards wrapping left to right with `gap-3`, scrolling down.
- **Card:** the same card as Organize's, built from the same component, and the same width, which follows Organize's Thumbnail size slider (Jasper, 2026-12-14). The footer shows the file name as the title and, at the right, the page count ("3 pages") at the Meta rank. A click or Enter opens the file in a new tab.
- **Open card:** a file open in a tab gets the on strip along its bottom edge (the 3px accent underline of a toggle or tab), keeps its `line` edge, and has `aria-current`, and Home reads its list again when a tab closes while it shows (Jasper, 2026-12-14).
- **Flipping:** under the pointer a card with more than one page shows 24px round arrows at the well's sides (`Previous page`, `Next page`; a disabled one greys). The left and right keys flip a focused card. The meta line then reads "2 / 3". The pages either side draw ahead. Arrows never open the file.
- **Lock card:** a protected file shows a 20px lock in the well, tooltip "Protected". A click opens the password dialog.
- **Failed card:** a file that won't render shows a 20px `FileX` in the well, tooltip "Couldn't render". Home tries that file again only after it changes.
- **Word card** (v0.4.0 merge, 2026-12-14, for Jasper's review): a Word file on the recent list has no cover until it is converted, and Home doesn't convert just to draw one (a conversion holds a worker for seconds). Its well shows a 20px `FileText` in `fg-tertiary`, tooltip "Word file", no page count. A click opens it, converting it again.
- **Empty states** (Lumia's: the 24px icon in `fg-tertiary`, `mb-2`, a Caption line): "No recent files"; "Recent files are off in Settings" under it at the Meta rank when the list is off; "No PDFs in this folder".
- **Missing folder:** "Can't find this folder", the folder's name under it, and a "Choose folder…" button.
- **Welcome (web version):** with no recent files, Home in a browser is the first-visit screen instead of "No recent files" (2026-12-23, for Jasper's review): the title "Edit PDFs in your browser" (21px, extrabold, as the app name), "Your files never leave this device: nothing is uploaded, and there's no account." at the Caption rank, an `elevated` box like the drop overlay's with the upload icon, "Drop a PDF here" and an accent "Open PDF", then three lines in a row (16px icon in `fg-tertiary`, a bold Caption title, a Meta line): Edit the text, Comment and fill in, Organize pages. A file dropped anywhere opens, as always. "Allow access" (a folder the browser must be allowed to read again) has the missing folder's layout.
- **View switch:** while Home shows, the top bar's Read / Edit / Organize switch is hidden; it comes back once a tab is picked (Jasper, 2026-12-14).
- **Setting:** Settings › General, "Home shows", a segmented "Recent files | A folder". Picking "A folder" opens the folder dialog and switches only if a folder comes back. With a folder chosen, a row named for the folder has a "Choose…" button.

### No pages

With no tab open the window shows Home (see Home). A tab whose pages were all deleted keeps Nova's empty state with a button: the icon, "No pages to show", an accent "Open PDF".

### Menu bar (macOS)

Tauri's default menu bar with a real File and View menu, laid out like Preview's (Jasper, 2026-12-14). Windows has no menu bar; the top bar, the shortcuts and Commands cover the same.

- **App menu:** as Tauri builds it; Quit (⌘ Q) asks about unsaved changes first.
- **File:** Open… (⌘ O), Open Recent ▸, Import Word File… (no key; only in builds with Word import, (v0.4.0 merge, 2026-12-14, for Jasper's review)), divider, Merge PDFs… (⇧ ⌘ O), divider, Close Tab (⌘ W), Save As… (⌘ S), Compress PDF…, divider, Print… (⌘ P) (v0.5.0 merge, 2026-12-14, for Jasper's review). Print is on only while a document is on screen (not Home or Settings). Open Recent lists the recent files by name, newest first, up to 10, then a divider and Clear Menu. A name that is on the list twice gets its folder after it, "report.pdf (Invoices)", or the whole folder path when the folders share a name too. With no files (or the list turned off) Open Recent is off.
- **View:** Edit Document and Organize Pages, the one on screen checked, then the system's Toggle Full Screen (⌃ ⌘ F).
- **Edit, Window, Help:** Tauri's. Window › Close Window has no key: ⌘ W closes the tab, and two items on one key would leave the pick to AppKit.
- **On and off:** each item is on exactly when its button or key can run (Close Tab with a tab open, Save As with pages and nothing busy, the views with a tab). While a dialog is open (Commands, Watermark, Password, the unsaved-changes prompt) every File and View item is off, as under a macOS sheet.
- **Keys:** the items show their keys, as in other apps. The page still handles them: WebKit hands a key to the page first, and the menu only gets the keys the page leaves alone (a dialog has the keyboard, where the items are off). So each key runs once.
- **Before:** File held only Close Window and View only Toggle Full Screen, and Help holds only the system's search field. Jasper saw File and View drawn like Help on macOS 27 (2026-12-14). Their attributes in the accessibility tree match Edit's and Window's; one visible row is the only thing the three shared, so File and View now carry their own items. Not yet checked on screen.

### Document view

One view with two modes, Read and Edit, picked in the top bar (2026-12-15; from 2026-12-11 they were one). A file opens in Read; each mode keeps its own tool while you are away from it. Read changes nothing on the page and never extracts its paragraphs. The mode and the picked tool decide what a click does. The Pointer (V) in Read: a drag over text selects it (Copy / Highlight popup); a click on a comment opens it. In Edit it also does this: over a paragraph the text cursor, and one click opens it for typing; a drag over text selects it (Copy only: Edit adds no comments); a click on a comment opens it and notes and drawings drag (a drawing is picked by its strokes); text boxes select on click, drag to move and type on double-click; a click on nothing does nothing but close what is open. Add text (T, from Read too: it switches to Edit) places text boxes. Highlight, Note and Draw (Read) add comments. Switching modes saves what is open. The tool only changes when you pick one (a click on it, V or T), as in Lumia (Jasper, 2026-12-11): placing a text box keeps Add text, Esc only closes what is open, and opening a comment from the Comments tab keeps the tool (with Add text it only scrolls there). Find works with every tool.

- **Sidebar** (global guide › Side panels; Jasper, 2026-12-11): a floating card 236px wide, 10px in, always pinned: no pin button, always shown, reaching the document bar's bottom edge; the document starts right of it and the bar 10px past it. Header: the tabs as icon segments filling the row (Pages `FileText`, Outline `ListTree`, Comments `MessageSquare`), each count in its tooltip ("Comments: 3"). The bar has no Thumbnails button.
  - **Pages:** thumbnails as Nova thumbnail cards: the page on a `bg-content` well, page number under it at the Meta rank. The current page gets the selection ring; "Active" and the shimmer go (a loading thumbnail is a blank well). An edited page gets the 6px accent dot (tooltip "Edited"). A failed render shows the `FileX` icon in `fg-tertiary`.
  - **Outline:** dense rows (28px, NovaPad's tree rows), depth indent `pl` steps of 12px, the chevron 14px, page numbers at the Meta rank right-aligned. A bookmark with no page is `fg-disabled` (today: opacity .55).
  - **Comments:** the filter field (Nova search field) at the top; rows grouped under "Page 3" captions; each row the kind's 14px icon in the comment's colour, text at the List rank, author and replies at the Meta rank. "Unsaved" becomes the unsaved dot. Scanning, errors and the overflow line follow Nova (spinner with label, `danger-text` line, Caption rank). The author field moves to Settings (see Settings).
- **Page area:** `bg-content`, pages white with an inset `line` edge and no shadow. Today's "paper" shadow goes. Overlays drawn on the page (paragraph boxes, comment outlines) use the light theme's `line-strong` in both themes, since the page is white in both (`styles/document.css`).
- **Document bar:** see Floating bars.
- **Comment card:** a Nova callout from the comment (box, triangle, 12px gap). Title at the Group rank, the text field, the Cancel / Save buttons (Save accent), Delete as a bare danger icon button at the head's right. "Ctrl+Enter" hint goes into Save's tooltip ("Save (⌘ ↩)").
- **Text selection bar:** a callout above the selection with two icon buttons, Copy and Highlight.
- **Find bar:** a floating bar at the page area's top right: Nova search field, the status ("3 of 12", "No results") at the Meta rank, previous, next and close as icon buttons.
- **Drag a note or drawing:** the open hand, closed while dragging.

### Organize view

- The heading row (today a serif title with a page-count chip and a hint line) goes; the count goes (the cards show the pages; Jasper, 2026-12-14: it had moved to the status bar, which went), the hint into the empty grid's tooltips.
- **Page cards:** Nova cards on `bg-content`, `gap-3`. The page on its well (every well A4's portrait shape, 210:297, a page of another shape centred in it; Jasper, 2026-12-14), under it one line (Jasper, 2026-12-14): "Page 3" (Item rank), a merged page's file name (Meta, cut short first, full name in its tooltip), the paper size at the right (Meta). Selected: the selection ring. The check (clicking it adds a page without ⌘, as today) is a 20px circle at the card's top left: unpicked it is one of the card's hover buttons (`bg-toolbar border-line-strong`, shown under the pointer), picked it stays, `bg-accent` with a white check. Tags (Edited, rotated) are 14px status icons at the top right on a small pill (`h-5 px-1 rounded-full bg-toolbar border-line-strong`), named by their tooltips (Differs).
- **Selection rectangle:** a drag on empty grid space draws the global guide's rectangle (`border-accent bg-accent/15`). It replaces the selection with the cards it touches; Shift adds, Cmd flips. The grid scrolls while the pointer is near its top or bottom edge. A click on empty space deselects.
- **Dragging:** the dragged cards stay in place at `line-strong`, the drag layer shows the top card on `elevated` with a count badge ("3"). Today: 40% opacity.
- A failed render: `FileX` in `fg-tertiary` on the well, tooltip "Couldn't render".

### Editing text (document view)

- **Turned pages:** a page turned in Organize is edited turned. The edit layer turns with the page, like the comment overlay; the "Shown unrotated" badge went.
- **Text callout** (Jasper, 2026-12-14): a picked or typed text box or paragraph gets its panel as a 356px Nova callout 12px above the text (below it when there's no room above on screen), in the scrolled document beside the pages, z 5. Text boxes and paragraphs share it: a paragraph's controls edit the text box it becomes. Row 1: Font (long names cut, the full name as tooltip), Size, Bold, Italic. Row 2: Align as an inline icon segmented control, the five colour swatches and Custom inline, and More at the right edge. 356px is what row 2 needs at the guide's 24px swatches 6px apart; 300px can't hold it. More adds three settings a row, each a third of the row (Jasper, 2026-12-14): Line height, Wrap width, First-line indent; Letter width, X, Y (Baseline); then for a paragraph with another page a "Split across pages" row with Next page… and Previous page… in the same thirds (they link it with its other half). Controls are 32px, 6px apart. A paragraph with mixed styles gets a warning line under row 2, outside More. Values are fields labelled by an icon or a letter, the unit after the digits and the full name as tooltip; the title shows only for a linked paragraph. Its presses keep the typing going. No Edit text or Delete buttons: text is typed on the page and emptying it deletes it. The side panel below now holds only the linked-paragraph editor.
- **Side panel** (`w-[296px]`, floating over the document's right edge, 10px in, `bg-toolbar`, inset `line` ring, `rounded-lg`): only the linked-paragraph editor now. A text object or watermark gets its panel as a callout at the object (Jasper, 2026-12-14: "make the watermark side panel a callout too"), placed like the text callout. It's one compact 32px row, as wide as it needs and at most 300px (Jasper, 2026-12-14: "make it compact with icons inline with the text preview"): the text framed and cut to one line (at most 204px, the whole text as tooltip), then Delete (`Trash2`, `DANGER_ICON_BUTTON`) and Delete from all pages (`Layers`, `ICON_BUTTON`), tooltips naming them. Its title (Watermark or Text object) is for screen readers; no Rotated / Transparent tags. A watermark taller than the screen has room on neither side, so its callout sits on the side with more room, kept 8px inside the document area, over the watermark.
  - **Object callout, Delete from all pages** (Jasper, 2026-12-14): no dialog and no "…". It finds the object's text on every page of its document and removes those matches and the picked object as one undo step; other watermarks the search turns up stay for the Watermark dialog. A "Deleted from N pages" toast follows when more than one page changed, since the others aren't on screen.
- The paragraph, object and linked-paragraph panels use the same group and row look. Notices become Nova message boxes (Dialogs › Messages inside).
- **No selection:** no panel. The help text went (Jasper, 2026-12-11); Restore page is in the document bar.
- **Link editor:** the line meter becomes a Nova slider-style meter (4px track, `accent` fill, `danger-text` when over), labels at the Meta rank.
- **Page overlays:** paragraph boxes keep a 1px `accent` edge while selected, `line-strong` under the pointer; linked ones a dashed `accent` edge. The text editor sits in a Nova text field look with its accent edge.
- **Line budget pill:** floating-bar look, no blur. "Tighten to fit" a framed text button.
- **Pick banner** ("Click where this text continues on page 4"): an info toast that stays while picking, with a Cancel text action.
- Moving a box shows the open / closed hand; today it shows the move cursor.

### Dialogs

Nova's dialog box for all of them: `bg-elevated`, `border-line`, no shadow, no blur, no pop-in, title at the Section rank, no icon tile.

- **Watermark** (Jasper, 2026-12-14: option A of `design/preview/watermark-options.html`, preview beside the form, at option B's 480px width, so the form's controls aren't overly wide): one screen for both jobs, the app's own watermark and the ones other apps left in the file (the Remove watermarks dialog merged in on 2026-12-12). From the top:
  - **Title and body:** "Watermark", then one Body line: "Text on every page, tagged so you can remove it later." The page count went, as the document bar shows it (Jasper, 2026-12-14), and so did the footer's "On all pages (1–12)" note.
  - **Status row:** watermarks from other apps, one message box with its actions inside (Nova › Dialogs › Messages inside), 52px in every state so the form never moves: found, the 6px accent dot (the Watermark button's dot), "6 watermarks from other apps" and the detail line naming only the kinds found and the pages ("1 tagged, 1 comment, 4 in large text (4 pages)"), then a search icon button (Find by text) and a framed "Remove 6"; a wait, the grey spinner and "Looking for other watermarks…"; none, a plain box (no icon, `fg-secondary`) "No other watermarks in this file" with a framed "Find by text" (search icon and label); removed, the success box "Removed 6 watermarks from other apps" with "Find by text"; a failure, the error box "Couldn't look for watermarks", the reason on its second line, the search icon button and "Try again". It shows the background scan behind the button's dot, so opening the dialog doesn't scan again. Remove applies at once as page edits (one undo step) and the dialog stays open; Cancel then closes without touching the app's watermark and keeps the removal.
  - **Find by text** turns the row into a framed box (`p-2`) holding Nova's search field ("Text to find"), a framed Find and a bare close button, with one Meta-rank line under them: "Removes only rotated or see-through text, so body text stays." Find or Enter closes it and the row shows that phrase's result ("No watermarks found for “SAMPLE”", or the count with "with matching text" in its detail); Esc or the close button drops what was typed. Opened with text from the Inspector's "Remove everywhere", the dialog looks in that document for that phrase at once.
  - **Preview and form side by side,** as in option A: the preview well at the left (180 × 220px, `bg-content`, `p-2`, the page centred), the form at the right in a 262px column whose height matches the well. This departs from Nova › Dialogs › A picture's dialog (picture on top) on purpose (Jasper, 2026-12-14): the narrow column keeps the form's controls from running wide. The status row and the footer run the full width.
  - **Text field** with its clear × and, past a `line-subtle` divider, a 30px chevron that opens the five presets as a Nova menu (callout, 28px rows, the current one checked). Arrow keys, Home and End move through it, Esc closes it and leaves the dialog open, a pick closes it and puts the cursor back in the field. The secondary grid of preset buttons went.
  - **Form:** Typeface (select, then Bold and Italic), Size, Angle, Opacity (Nova sliders), Colour (swatches plus Custom), as even 32px rows 4px apart, one 64px label column and one right edge for every control and value. In 262px the select is 98px wide and a slider's track 134px.
  - **Footer:** Remove watermark (framed danger, far left, only when one is set), then Cancel and "Add watermark" or "Change watermark" (accent) at the right. Esc cancels.

  480 × 410px with the find field closed, 428px open: it never scrolls in a 1280 × 800 window.
- **Compress PDF** (v0.5.0 merge, 2026-12-14, for Jasper's review): v0.5.0's dialog as a Nova dialog, 440px. Title "Compress PDF", body "Saves a smaller copy with your changes. The open document stays as it is." Three options as a radio list, each a framed row (`rounded-lg`, `line` edge; picked: `accent` edge on a 10% accent fill, a filled accent dot) with the name at the Item rank and its detail at the Meta rank: Balanced (first and picked), Smallest file, Lossless. Buttons: Cancel, "Compress and save…" (accent), then the Save dialog. Esc and the scrim cancel. No button for it on the bars: Commands and File › Compress PDF… reach it, since it is a kind of Save as and the top bar has no room for a Save menu. Open for Jasper.
- **Printing** (v0.5.0 merge, 2026-12-14, for Jasper's review): "Preparing to print", body "Page 3 of 12. The print dialog opens when every page is ready.", Nova's meter (4px track, `accent` fill) as the progress bar, and Cancel (framed). It stays a dialog, unlike the other waits, because printing is modal: its renders use every worker, the interactive one included, and thumbnails and Home covers wait. Esc cancels, the scrim doesn't.
- **Password:** title "Enter password", the file name in medium `fg`, the field with an eye icon button inside it (show / hide) in place of today's checkbox, the error as an error message box. Buttons: Cancel, Open (accent). "2 more files waiting" at the Meta rank left of the buttons.
- **Unsaved changes:** Nova dialogs in the app for closing a tab, closing the window (and quitting) and installing an update (CI monitor, 2026-12-11, for Jasper's review). Today they are system dialogs (`ask()`). Each close waits for the answer. Esc and a click on the scrim mean "stay", never "discard", and the default action (focus, Enter) never discards: the box takes focus, "Keep editing" is the accent button, "Close without saving" is a framed danger button. Tests cover all three.
- **Commands:** a dialog without buttons, 560px wide, near the top. The search field (Nova's), then menu rows (28px, Nova › Callouts and menus) with the icon, title, and the key caps at the right. Today's coloured tag pills ("Action", "View", "Tool") go; the footer of key hints goes. Only commands that can run now are listed. Besides the buttons' actions it holds what has no button of its own or sits behind a fold (Jasper, 2026-12-14): Open recent: name (one per recent file, folder as the description, while the list is on; with no search only the 3 newest show, then "More recent files…", which searches for all of them; Jasper, 2026-12-14), Previous tab, Go to page… (the page field, while the bar shows it), Zoom in, Zoom out, Fit width, Actual size, the interface size steps, turning recent files on or off, Import Word file… (with Word import), Print… and Compress PDF… (v0.5.0 merge, 2026-12-14, for Jasper's review), and Settings: General, Documents, Comments, Appearance, Shortcuts and About, each opening Settings at that section.

### Toasts

Nova's toasts with their five kinds. Today there are two (info, error), any number stack, errors stay until dismissed, and a click anywhere on a toast closes it.

The rewrites below follow Nova › Words (outcome in the past tense, no period, "Couldn't …", the raw error on the second line). About 30 texts; examples:

| Today | Proposed |
|---|---|
| Opened 2 files | (none: the new tab says it opened) |
| report.pdf is already open | report.pdf already open |
| Saved /Users/…/report.pdf | Saved to Documents (the folder name) |
| Saved …. It opens with the same password. | Saved to Documents / line 2: "Opens with the same password" |
| Removed 3 watermark items from 2 pages | Removed 3 watermark items (2 pages) |
| Even with narrower letters this text is too long for the space. Shorten it, or let it overlap. | Text doesn't fit / line 2: "Shorten it or let it overlap" (warning) |
| This paragraph has a highlight on it. The highlight stays… | Highlight kept in place (warning) |
| Couldn't check for updates: <error> | Couldn't check for updates / line 2: the error |
| NovaQuire is up to date (version 0.3.0). | NovaQuire is up to date |
| Copied | Text copied |

No toast confirms what the screen already shows (Jasper, 2026-12-11): an opened file shows as its tab. "Already open" stays, as no tab appears then, and so does "Merged …", as merged pages can land out of view. Update news ("… available", "New update downloaded", "up to date", "can't update itself") stays off the toasts while Settings is open with About marked in its nav: the version row says the same there (Jasper, 2026-12-14).

The busy line in the old app's status bar ("Opening…", "Saving…", "Installing update…") becomes a progress toast (CI monitor, 2026-12-11, for Jasper's review). A compressed save's toast gives the sizes on its second line, "12 MB → 3.1 MB (75% smaller)", before any password note (v0.5.0 merge, 2026-12-14, for Jasper's review). v0.4.0's Converting dialog is the same kind of wait, so it is a progress toast too (v0.4.0 merge, 2026-12-14, for Jasper's review): "Converting plan.docx…", the detail "Large files can take up to half a minute" ("1 of 3. …" for several). Then "Converted plan.docx from Word" with "The layout may differ a little from Word's" (info), a warning when fonts had to be replaced, naming them. Toasts hang 8px under the tab bar's bottom edge (94px), and under the top bar (53px) while Settings hides the tab bar (Jasper, 2026-12-14; Nova's rule says "under the bar", and here the tab bar is the lowest docked bar).

One at a time with Nova's timings and the X (CI monitor, 2026-12-11, for Jasper's review). One exception inside Nova's rule: an error that can cost work (save, write to disk) carries an action (Retry or Save as), so it stays until closed. A failed save never goes away on its own.

### Settings

Today: a popover from the sliders button with Sanitize on save, Remember recent files and Theme (System | Light | Dark). Update settings live only in Commands. The comment author name lives in the Comments panel.

One page (Nova › Settings), opened by the gear. Nav: General, Documents, Comments, Appearance, Shortcuts, About. ⌘ , opens it (v0.4.0's key), listed under Shortcuts › Views.

- **General:** "Sanitize on save" (toggle, "Removes scripts, media, attachments and unsafe links from saved files"; stored since v0.4.0). "Remember recent files" (toggle, "The Open menu shows the last files you opened"). Turning it off still clears the list, as today, and hides the Open button's chevron. Then, from v0.4.0's Settings dialog (v0.4.0 merge, 2026-12-14, for Jasper's review): "Recent files" ("2 files on the list", a framed "Clear list", shown while the list is on); "At launch" (segmented "Home | Last file"; Last file is off while recent files are off, and the description then says so); and "Home shows" as before.
- **Documents** (v0.4.0 merge, 2026-12-14, for Jasper's review): v0.4.0's Viewing and General rows about opening files. "Open files in" ("New tab | Replace tab": the file takes the place of the tab in front unless that tab has unsaved changes or Home covers it), "Start in" ("Read | Edit | Organize", the view the first file opens in), "Default zoom" ("Fit width | Fit page | 100%"; 100% is the printed size at every interface size). Stored in `novapdf.prefs`, upstream's key, so a choice made in 0.4.0 carries over (Library reads as Home; Read and Edit as they were; 0.5.x's merged view as Read).
- **Left out of v0.4.0's dialog** (v0.4.0 merge, 2026-12-14, for Jasper's review): Theme "System" (Behaviour changes 1 dropped System mode) and "Show page thumbnails" (the sidebar is always pinned, Document view › Sidebar). Both would undo a recorded decision.
- **Comments:** "Sign new comments" (text field, placeholder "Your name", no description: the two say it).
- **Appearance:** Nova's Custom themes as built in Lumia, NovaFinder, NovaPad and NovaCirrus: "Show theme button", "Choose theme" (when the button is hidden), "Choose accent", "Choose dark base" or "Choose light base". Last, "Choose interface size" (100% | 110% | 125% | 150%, "Makes text, icons and controls larger").
- **About:** "Version 0.5.0", the update rows (Nova › Updates: Check, Update, Restart), "Auto-update NovaQuire" (toggle), and "Files stay on this computer." as a line that stands apart. The updater itself does what it did (CI monitor, 2026-12-11, for Jasper's review): automatic updates stay on by default and install when the app quits. About, the "New update downloaded" toast with Restart and the dot on the gear are built on top of that (Differs).
- **Shortcuts:** the fixed keys as a read-only list, a label and its key caps per row, grouped (Files, Views, Pages, Comments, Edit) (CI monitor, 2026-12-11, for Jasper's review). Nothing to record; the list shows people the keys.
- No Release notes section (CI monitor, 2026-12-11, for Jasper's review).

### Interface size

- NovaQuire uses ⌘ + / − / 0 for the document's zoom (`DocumentView.tsx`), with ⌃ wheel. Those keys stay with the document, as Lumia's stay with its canvas, so the setting is the Appearance row and three Commands (Make interface larger, Make interface smaller, Reset interface size, stepping through the row's sizes): no keys and no View menu items (Nova › Settings › Interface size).
- Built as NovaCirrus's `feat/interface-size` (`src-tauri/src/interface_size.rs`, `src/lib/cirrus/interface-size.ts`): Rust keeps the value in `interface-size.json` in the app data folder, builds the window at that zoom before it shows, sets the minimum size (720 × 480 today, grown by the factor up to the work area) and moves the traffic lights through AppKit. The window moves to `titleBarStyle` Overlay with a hidden title (today it has the native title bar).
- **Document zoom:** "100%" stays the printed size at every interface size: the reader divides by the factor (CI monitor, 2026-12-11, for Jasper's review).
- Page renders must follow the zoom's device pixel ratio so pages stay sharp; to be measured in the running app.

### Drop overlay

Today: a blurred backdrop with a card "Drop PDFs to open". Proposed: `bg-scrim` with Nova's empty state centred in an `elevated` box: the upload icon, "Drop to open", "Each file opens in its own tab." at the Caption rank. With Word import the line reads "Each file opens in its own tab. Word files are converted to PDF first." (v0.4.0 merge, 2026-12-14, for Jasper's review).

### Cursors

The arrow on every control (before: the pointing hand on most buttons), the I-beam only over text that can be edited: text fields, and with the Pointer a paragraph of the page (not other text on it, not a bar's labels; Jasper, 2026-12-11), the open / closed hand for moving notes, drawings and text boxes, with Highlight over text the I-beam on a vertical band of the current highlight colour (drawn at runtime per colour, `lib/cursors.ts`; the arrow elsewhere), for Note the add cursor: the standard macOS pointer (with its stem) and a small green add badge, 28px so the badge clears the outline (`.cursor-add`, hotspot on the tip; the system copy cursor as fallback), for Add text the same add cursor as Note (Jasper, 2026-12-11), and a pencil for Draw in the macOS cursor style (solid black, white outline, soft shadow, like the system arrow; tip on the hotspot at bottom-left; the crosshair as fallback; `.cursor-pen` in `document.css`). macOS has no pen cursor to ask for, so it is an image: PNG at 1x and 2x, since WebKit doesn't draw SVG cursors. The Pointer keeps the arrow off text: it doesn't pan (the page scrolls with the wheel). Text on the page is selectable with the Pointer.

## Inventory

For brief step 7. 97 states by area; counted from the code, to be checked in the running app in both themes.

| Area | Count | States |
|---|---|---|
| Window and bars | 9 | top bar (macOS), top bar (Windows), tab bar (tabs; locked, merged, unsaved tab; no tabs), bottom bar, drop overlay, tooltips |
| Open and recent files | 6 | Open group (chevron closed, open), Recent files menu (files, a row under the pointer with its ×, empty), Open alone with the list off |
| Home | 10 | covers (card, card under the pointer with its arrows, flipped "2 / 3", cover still drawing), lock card, failed card, empty states ("No recent files", recent files off, "No PDFs in this folder"), missing folder |
| Menu bar (macOS) | 4 | File (with recent files, no tab, a dialog open), Open Recent empty |
| Document view | 24 | document bar per tool (Pointer, Add text, Note, Highlight, Draw with its three opacities), swatches, folded stages, page area, panel tabs, page thumbnails (current, edited, loading, failed), Outline (tree, loading, empty, error, cut short), Comments (list, scanning, error, overflow, empty, no match), comment card (new, existing, read-only), text selection bar, Find bar (searching, results, no results) |
| Editing text | 14 | floating inspector (text box, paragraph, loose object, linked paragraph, link editor and its error), page overlays (selected, linked, hover, turned page), inline editor, line budget (fits, over), text error with Retry, pick banner |
| Organize view | 8 | page bar (nothing selected, selection, folded), selection rectangle, page cards (selected, check), dragging, failed render, empty after delete-all |
| Dialogs | 12 | Watermark (empty, set, preview error, presets menu; status row: scanning, found, none, removed, error, Find by text), Password (first, wrong, waiting), Commands (list, no match), unsaved-changes (close tab, close window, install update) |
| Settings | 4 | General, Comments, Appearance, About (checking, up to date, update found, downloaded, failed) |
| Toasts | 5 kinds | success, error with reason, warning, info with Restart, progress; about 30 texts |
| Placeholder | 1 | "No pages to show" (a view with no document) |

## Preview

`design/preview/index.html` runs the real UI in a plain browser with a faked backend (`mock.ts`; pages are drawn on a canvas, not by PDFium), through the Vite dev server: `http://localhost:1420/design/preview/index.html`. Query options: `?update=available|downloaded`, `?locked=1`, `?openFails=1`, `?saveFails=1`, `?isize=1.5`, and slow or failing answers for loading and error states: `?outline=slow|error`, `?comments=slow|error`, `?text=error`, `?layout=over`, `?check=slow|error`. The restyle's computed-style audit and screenshots ran on it in headless WebKit, which shows nothing on screen. It isn't part of the app build.

## Base

Brief step 3 for an app with no Tailwind.

- **Roles first:** Nova's role table as CSS variables in one file, light and dark, with the custom-theme overrides on top. `App.css`'s Alexandria tokens (`--surface-*`, `--primary*`, `--tertiary*`, `--shadow-*`, `--glass`) go.
- Tailwind 4 through `@tailwindcss/vite`, build time only (CI monitor, 2026-12-11, for Jasper's review). The CSS it writes is a static file, so the CSP is unchanged.
- Manrope self-hosted (`@fontsource-variable/manrope`), set once on `body`. Inter and Noto Serif leave the UI. Noto Serif stays only if a PDF font fallback needs it (`fontCss.ts` doesn't use it today, so it goes).
- Lucide through `lucide-react` and one `Icon` component with the non-scaling stroke. Today `Icon.tsx` holds hand-copied Lucide-style paths; the ISC licence joins `THIRD-PARTY-NOTICES.txt`.
- The focus ring 2px inside; no `::-webkit-scrollbar` (today's 10px custom bars go); `user-select: none` stays.
- Motion: today's `pop-in`, `fade-in`, `shimmer`, the button transitions and the dnd-kit drop glide go. Left: the toggle knob, the segmented pill, toasts, spinners.

## Differs from Nova

| NovaQuire does | Nova says | Why |
|---|---|---|
| Keeps today's app icon, and the top bar shows the name with no logo (CI monitor, 2026-12-11, for Jasper's review) | The kit's icon; `logo.svg` at 30px in the top bar | The icon kit is paused since 2026-12-03 and not approved. Both come in once it is. |
| ⌘ + / − / 0 zoom the document; Interface size is the Settings row alone | The keys and View menu items move the interface size | The document's zoom owns those keys, as in Lumia's editor. |
| A tab bar under the top bar (NovaPad's compact one) | No tabs rule | One document per tab, as today; copied from NovaPad and NovaFinder. |
| Side panels: page thumbnails, outline and comments at the left, the inspector at the right | Nova has no panel rule | Copied from NovaPad's sidebar. |
| Keyboard shortcuts are fixed; Settings › Shortcuts lists them read-only (CI monitor, 2026-12-11, for Jasper's review) | Every key changeable in Settings | No shortcut recorder today; out of scope for the restyle. |
| No Release notes section (CI monitor, 2026-12-11, for Jasper's review) | Release notes as a Settings section | NovaQuire keeps no notes file. |
| On Windows, keeps the native title bar (CI monitor, 2026-12-11, for Jasper's review) | Windows: the top bar with the native controls at its right | Tauri has no overlay for Windows' controls (NovaCirrus draws its own). This restyle was built on a Mac and can't check a Windows frame; NovaQuire's E2E runs on Windows. |
| Automatic updates on by default, installed when the app quits (CI monitor, 2026-12-11, for Jasper's review) | A check isn't consent: off by default, nothing installs on quit | The updater keeps today's behaviour until Jasper decides. About, the toast and the dot follow Nova. NovaGitX and NovaFinder carry the same row. |
| Organize cards' status tags sit on a small pill | Status tags are bare icons, pills only in list rows | A bare grey icon on the white page all but vanished in dark mode. |
| The Inspector's fields sit in 44px rows | Settings rows are at least 50px | The 296px panel holds nine fields; 50px rows ran off the screen. |
| `theme-colors.ts` keeps `clampAccent`'s last fallback under a `v8 ignore` comment that says why no input reaches it (CI monitor, 2026-12-11, for Jasper's review) | Pure logic is fully tested (98% gate for `src/lib/**`) | The luminance window always fits inside the accent band, so the branch never runs. The maths stays as Lumia, NovaCirrus and NovaFinder share it; the same lines can take the same comment there. |
| An error that can cost work (a failed save) stays until closed, with Retry or Save as (CI monitor, 2026-12-11, for Jasper's review) | An error with a reason shows 4 seconds | A failed save must never vanish. A toast with an action stays until closed, which Nova allows. |
| The document's own zoom (25% to 400%) in the reading bar | Pinch zoom off; interface size in steps | That's the content's zoom, not the interface's. Listed so it's on record. |

## Behaviour changes

Provisional, each (CI monitor, 2026-12-11, for Jasper's review):

1. **Theme:** the moon / sun with two states; the first launch (or a saved "system") takes the system's appearance once and saves it. System mode goes. Today: System | Light | Dark, default System, following the OS live.
2. **Updates:** the updater is unchanged (on by default, installs on quit). Added on top: Settings › About with Check, Update and Restart, the "New update downloaded" toast with Restart, and the dot on the gear.
3. **Toasts:** one at a time (a new one replaces it), results 2.5 seconds, errors with a reason 4 seconds, closed by the X only. Today they stack, errors stay until closed, and a click anywhere closes one. Errors that can cost work stay, with an action.
4. **Busy state:** a progress toast instead of the old status bar's spinner and label.
5. **Remove watermarks:** Esc cancels (today it does nothing). Now part of the Watermark dialog (Jasper, 2026-12-12).
6. **Unsaved-changes prompts:** Nova dialogs instead of system dialogs, with Esc and the scrim meaning "stay".
7. **Comment author:** moves from the Comments panel to Settings › Comments. Same value, same storage key (`novapdf.author`).
8. **Library:** gone (Jasper, 2026-12-14). Its recent files are in the Open button's menu and macOS's File › Open Recent; its document cards are the tabs; Merge PDFs is in Commands (⇧ ⌘ O) and the macOS File menu; Add and Remove watermarks are the document bar's Watermark button and Commands. Home is back as covers only (see Home): with no tab open the window shows it, with "No recent files" when the list is empty.
9. **Quit on macOS asks too:** the app menu's Quit (⌘ Q) now goes through the unsaved-changes dialog. Before, it ended the app at once and unsaved work was lost; only the window's close button asked. Rust replaces the menu item and the UI calls `quit_app` once it may go.
10. **Pointer cursor:** the arrow, the I-beam over a paragraph (see Cursors).
