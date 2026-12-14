# Copy review

Every string a user can see or hear in NovaQuire, checked against Nova › Words, `design/STYLEGUIDE.md` › Words and the stop-slop rules. Reviewed 2026-12-14 on `style/nova-restyle`. Only strings worth changing are listed.

**Status:** Jasper approved every proposal on 2026-12-14, the Redundant section included. All of them are applied and marked as such below. Line numbers are from before the change. Where the applied text differs from the proposal, the row says so.

Applied first (approved by Jasper):

| Where | Was | Now |
|---|---|---|
| src/components/FileWatermarks.tsx:28 | 1 tagged, 1 comment, 4 large text | 1 tagged, 1 comment, 4 in large text |
| src/App.tsx:825 (Go to page…) | Type a page number in the document bar | Jump to a page by its number |
| src/App.tsx:838 | Turn off / Turn on remembering recent files | Turn off recent files / Turn on recent files |
| src/App.tsx:804 (Settings: Shortcuts) | The keyboard shortcuts | Every keyboard shortcut |

Conventions the proposals follow:

- Sentence case everywhere except the native macOS menu (Apple's Title Case).
- "…" after a command that asks for more before it acts (a file dialog, the Watermark dialog, a pick on the page), as the macOS menu already does ("Open…", "Save As…").
- One verb per action: **Delete** for pages, paragraphs, text boxes and comments; **Remove** for watermarks and list entries; **Save as…** for writing a file.
- "Couldn't …" with no article, the reason on the second line, no closing period on either.

## Redundant (applied)

Copy that repeats what the screen already shows or says. Jasper approved all 21 rows on 2026-12-14, and all are applied. aria-labels stay as they are: screen readers need them. None of the tooltips on text buttons is listed, because each one adds the key ("Save (⌘ ↩)").

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/components/Inspector.tsx:247 | Drag the box to move it. | drop | The open hand cursor over the box says it | applied |
| src/components/Inspector.tsx:356 | Page 3 keeps its 12 lines. The rest flows to page 4. | drop | The two meters under the text field show both pages' lines | applied |
| src/components/Inspector.tsx:258 | the paragraph's text quoted in the panel | drop | The selected paragraph is on the page beside the panel | applied |
| src/components/Inspector.tsx:295 | Tagged as watermark (tag under the heading "Watermark") | drop that tag; keep Rotated, Transparent | The heading already says it | applied |
| src/components/WatermarkDialog.tsx:329 | Text on all 12 pages, tagged so it can be removed later. | Text on every page, tagged so you can remove it later. | The page count is in the document bar | applied |
| src/components/Settings.tsx:439 | Files stay on this computer. Nothing is uploaded. | Files stay on this computer. | Both sentences say the same thing | applied |
| src/components/Settings.tsx:204 | Sign new comments / Your name on new comments (field placeholder "Your name") | drop the description | Label and placeholder already say it | applied |
| src/components/PasswordDialog.tsx:68 | placeholder "Password" under the title "Enter password" | drop the placeholder | The title names the field | applied |
| src/components/UnsavedDialog.tsx:25 | Close a.pdf without saving? / You'll lose your changes. | drop the body | Title and button both say "without saving" | applied; the box still takes focus (found from the Keep editing button now) |
| src/components/OrganizeBar.tsx:82 | 3 selected (beside the Delete button's "3" badge) | drop the line or the badge | Same count twice; Jasper added the line on 2026-12-14, so his call | applied: the "3 selected" line went; the badge stays. Tests read the count from the Delete button's name ("Delete 3 pages"); e2e helper `selectedCount` became `deleteSelected` |
| src/components/PageGrid.tsx:188 | file name tooltip on every merged page card | only when the name is cut short, as TabBar does | Repeats the visible name | applied: the tooltip is set on pointerover only while the name is cut (`tipIfCut`), so the grid gets no ResizeObserver per card |
| src/App.tsx:815 | Close tab / Close the current document | drop the description | Restates the title | applied; a row without a description shows the title alone (no empty span), and search then matches the title only |
| src/App.tsx:816-817 | Next tab / Switch to the next open document; Previous tab / Switch to the previous open document | drop | Restates the title | applied |
| src/App.tsx:818 | Save as… / Save the document as a new PDF | drop | Restates the title | applied |
| src/App.tsx:826-827 | Undo / Undo the last change; Redo / Redo the last undone change | drop | Restates the title | applied |
| src/App.tsx:829 | Find in document / Search the text of the document | drop | Restates the title | applied |
| src/App.tsx:831-833 | Zoom in / Make the pages larger; Zoom out / Make the pages smaller; Fit width / Fit the pages to the width of the window | drop | Restates the title | applied |
| src/App.tsx:836-837 | Switch to light theme / Light window and bars (and dark) | drop | Restates the title | applied |
| src/App.tsx:844 | Check for updates / Look for a newer version of NovaQuire | drop | Restates the title | applied |
| src/App.tsx:483, :480 | toast "NovaQuire is up to date", "This build can't update itself" after Check in Settings › About | no toast while About is on screen | The version row's description says the same (house rule: no toast for what the screen shows) | applied. Signal: Settings is open and its nav marks About (the nav's own scroll tracking, reported through `onSection`). In a window tall enough to show About while the nav marks an earlier section, the toast still shows. Errors still toast |
| src/App.tsx:232-233 | toasts "New update downloaded", "NovaQuire 0.4.0 available" while About is on screen | no toast then | The row shows the version with Update or Restart and the dot | applied, same signal; covers the automatic download and About's Update button |

## Long paragraphs (applied)

**Link editor body** (src/components/Inspector.tsx:355)
- Now: "Edit it as one paragraph. Page 3 keeps its 12 lines, the rest flows to page 4. The pages show a live preview."
- Proposed: "Page 3 keeps its 12 lines. The rest flows to page 4."
- Why: the text box already says "one paragraph", and you can see the preview.

**Linked paragraph notice** (src/components/Inspector.tsx:151-155)
- Now: "This paragraph runs across two pages" / "Text and style changes apply to both halves and flow between them."
- Applied: the box is gone. The heading already says "Linked paragraph (pages 3–4)".

**Text box footnote** (src/components/Inspector.tsx:247)
- Now: "Drag the box to move it. The page shows the real PDF output."
- Proposed: "Drag the box to move it."
- Why: the second sentence explains the app's internals.

**Mixed styles notice** (src/components/Inspector.tsx:268)
- Now: "Mixed fonts, sizes or colours" / "Editing applies one style to the whole paragraph."
- Proposed: "Mixed fonts, sizes or colours" / "Your edit gives the whole paragraph one style"

**Link editor overflow** (src/components/Inspector.tsx:392-393)
- Now: "2 lines too long" / "There's no free space left on page 4. Shorten the text or cancel."
- Proposed: "2 lines too long" / "Page 4 is full. Shorten the text."
- Why: Cancel sits right under it, so the text doesn't need to mention it.

**Line budget pill** (src/components/PageSurface.tsx:509)
- Now: "12 / 10 lines, 2 lines will overlap the text below"
- Proposed: "12 / 10 lines, 2 overlap the text below"

**Linked paragraph toast** (src/components/DocumentView.tsx:539)
- Now: "Text doesn't fit" / "2 lines would run past the free space on page 4"
- Proposed: "Text doesn't fit" / "2 lines too long for page 4"
- Why: matches the link editor's "2 lines too long".

**Find by text hint** (src/components/FileWatermarks.tsx:164; also listed under Wrong)
- Now: "Only rotated or see-through matches are removed, so body text stays."
- Applied: the code now matches the hint (Wrong #1), and the hint reads "Removes only rotated or see-through text, so body text stays."

**Save warning, mixed passwords** (src-tauri/src/commands.rs:726)
- Now: "These pages come from files with different passwords. The saved file opens with the password of the first of them in the page order."
- Proposed: "Opens with the first page's password (the files had different ones)"
- Why: it replaces "Opens with the same password" on that toast (see Wrong).

**Save warning, rebuilt page** (src-tauri/src/worker/edit.rs:591)
- Now: "Page 3 could not be edited in place, so its content was rewritten. Check its layout and spacing."
- Applied: "NovaQuire rebuilt page 3. Check the layout." ("NovaQuire rebuilt pages 1, 3, 10." for several)

**Engine timeout** (src-tauri/src/host.rs:197)
- Now: "The PDF engine took too long and was restarted. The file may be very complex or malformed."
- Proposed: "The file took too long to read. It may be very complex or damaged."

**Engine crash** (src-tauri/src/host.rs:199)
- Now: "The PDF engine stopped while processing this file and was restarted. The file may be damaged or malicious."
- Proposed: "The PDF engine stopped on this file. It may be damaged or unsafe."

**Recent file gone** (src-tauri/src/commands.rs:190)
- Now: "This file was moved or deleted, so it was taken off the recent list."
- Proposed: "It was moved or deleted, so it's off the list now"

**Command descriptions** (src/App.tsx)
- 815, Remove existing watermarks. Now: "Find tagged watermarks, watermark comments and matching text in the Watermark dialog". Proposed: "Find watermarks other apps left in the file".
- 840, Restart to install. Now: "Install the downloaded update now instead of when NovaQuire quits". Proposed: "Install now, not when NovaQuire quits".
- 841, Turn on automatic updates. Now: "Download updates in the background and install them when NovaQuire quits". Proposed: "Download updates and install them when NovaQuire quits". This matches the Settings row.

## Wrong, not just wordy (all applied)

1. **Find by text hint promises more than the code does.** FileWatermarks.tsx:164 says only rotated or see-through matches are removed. In `find_watermarks` (src-tauri/src/worker/extract.rs:612-620), a text object whose whole text equals the phrase counts as `exact` and is removed even when it's upright and opaque. Only partial matches need `!t.upright || t.transparent`. So a body-text line that reads just "SAMPLE" goes too. Proposed text is under Long paragraphs. You could also change the code to match the old text.
   Applied: the code now matches the hint. `watermark_styled` (extract.rs) holds the candidates' rule (turned more than `WM_AXIS_TOLERANCE_DEG` off the axes, or see-through), and a search match must pass it too, whole phrase or part. Tests: a unit test for `watermark_styled`; pipeline.rs section 11 now expects an upright opaque exact match ("Second Paragraph") to stay unmatched, plus "Body text stays" in section 19.
2. **"Couldn't open ?"** `recent_target` (src-tauri/src/commands.rs:184) and `unlock_file` (commands.rs:358) return `OpenOutcome::failed("?".into(), …)`, and `addOutcomes` (src/App.tsx:276-280) prints `Couldn't open ${fileName}`. A stale recent entry or an expired password wait therefore shows "Couldn't open ?". Fix: App knows the name in both cases (`file.fileName` in `submitPassword`, the row's `fileName` for recent), or use "Couldn't open file".
   Applied: Rust sends an empty name when it doesn't know the file. App fills it in from the password dialog's file or the recent list, and otherwise says "Couldn't open file". With several failures, a reason line without a name has no stray colon.
3. **Save toast contradicts itself with mixed passwords.** App.tsx:558 adds "Opens with the same password" whenever `saved.protected`. When the pages came from files with different passwords, commands.rs:726 adds a warning that the file opens with the first one's password. The toast then reads "Opens with the same password. These pages come from files with different passwords…". Fix: leave out "same password" when that warning is present (e.g. a `mixedPasswords` flag on `SaveOutcome`).
   Applied: `SaveOutcome` carries `mixedPasswords`, and App leaves out "Opens with the same password" when it is set.
4. **Shortcuts list (src/lib/shortcuts.ts) doesn't match the key handlers.**
   - :58 "Back to Hand" (Esc): there is no Hand tool, and Esc never changes the tool. DocumentView.tsx:1157-1163 only closes the innermost open thing; the guide says "Esc only closes what is open". Remove the row ("Cancel comment" already covers Esc). The code comment at DocumentView.tsx:1158 ("with nothing open, back to the Pointer") is stale too.
   - :71 "Leave Edit" (Esc): Esc clears the selection (`setSel(null)`); the view stays. Proposed: "Deselect".
   - :66 "Select and edit" (V): the tool is called "Pointer" everywhere else (src/lib/tools.ts:11). Proposed: "Pointer".
   - :68 "Edit paragraph" (Enter): Enter only opens a selected text box (`sel?.sel.kind === "block"`, DocumentView.tsx:1168). A paragraph opens with one click. Proposed: "Edit text box".
   - :56-57 "Move note" / "Move note farther" (arrows): arrows move drawings too (`isMovable`; annots.rs:407 "Only notes and drawings can be moved"). Proposed: "Move note or drawing" / "Move in larger steps".
   Applied: "Back to Hand" removed; "Deselect", "Pointer", "Edit text box", "Move note or drawing" and "Move in larger steps" in place. A test pins them.
5. **Sanitize command description ignores the toggle state.** App.tsx:823 shows "Remove scripts, launch links, media and attachments when saving" for both "Turn on" and "Turn off". Under "Turn off" it describes the opposite of what happens. Proposed: on "Remove scripts, media, attachments and unsafe links from saved files"; off "Keep everything in the file when saving". This matches how the recent files toggle does it.
   Applied, with a test.
6. **"Organize pages" says merge.** App.tsx:817 "Reorder, rotate, delete and merge pages", but the Organize view has no merge control (OrganizeBar.tsx:64-97). Merging is Merge PDFs. Proposed: "Reorder, rotate and delete pages".
   Applied.
7. **An edited paragraph shows as "Text box".** After you edit an existing paragraph, `finishEditing` selects the new block (DocumentView.tsx:451-456), and the Inspector titles every block "Text box" (Inspector.tsx:149), with "Drag the box to move it". The user typed into a paragraph, not a text box. Proposed: "Paragraph" for blocks that came from a paragraph. That needs a flag on the block or the selection, so check with Jasper first.
   Applied without a new flag: DocumentView already gives a block made from a paragraph an id starting "para-". The Inspector titles those "Paragraph", and placed boxes stay "Text box".
8. **"Open settings" description leaves out two sections.** App.tsx:833 "Sanitize, recent files, appearance and updates" skips Comments and Shortcuts. Proposed: "Saving, recent files, comments, appearance and updates".
   Applied.

## Top bar & tabs

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/components/TopBar.tsx:168-169 | Save as (tooltip, label) | Save as… | Opens the save dialog; matches menu "Save As…" | applied |

## Document bar & tools

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/components/DocumentBar.tsx:163, :168 | Watermark, 6 found in this file | Watermark (6 found) | Short tooltip; no comma splice | applied to the tooltip; the dot's aria-label keeps "6 found in this file" |

## Comments

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/components/MarksPanel.tsx:142 | 3 more comments not shown (too many on one page) | 3 more comments hidden (too many on one page) | Shorter | applied |

## Watermark dialog

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/components/FileWatermarks.tsx:29 | 2 matching text | 2 with matching text | Reads with "4 in large text" | applied |
| src/components/FileWatermarks.tsx:164 | Only rotated or see-through matches are removed, so body text stays. | Removes only rotated or see-through text, so body text stays. | Jasper chose to fix the code instead (see Wrong #1) | applied: code changed, hint tightened |
| src/components/WatermarkDialog.tsx:411 | Couldn't show the preview | Couldn't show preview | No articles | applied |

## Organize

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/App.tsx:817 | Reorder, rotate, delete and merge pages | Reorder, rotate and delete pages | Wrong (see above) | applied |
| src/lib/shortcuts.ts:46 | Edit page | Show page in Edit | Enter opens the page in the Edit view; edits nothing | applied |

## Inspector & text editing

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/components/Inspector.tsx:279 | Runs across a page break? | Continues on another page | A heading, not a question | applied |
| src/components/Inspector.tsx:282 | Continues on next page… | Link to next page… | Says what the button does | applied |
| src/components/Inspector.tsx:285 | Continued from previous… | Link to previous page… | Same | applied |
| src/components/Inspector.tsx:311 | Delete here | Delete | "here" adds nothing beside the second button | applied |
| src/components/Inspector.tsx:315 | Remove on all pages… | Remove from all pages… | Plain English | applied |
| src/components/Inspector.tsx:351-352 | Paragraph across pages 3–4 | Linked paragraph (pages 3–4) | Same name as the Inspector heading (:149) | applied |
| src/components/Inspector.tsx:396 | Couldn't lay out the text | Couldn't lay out text | No articles | applied |
| src/components/DocumentView.tsx:549 | Couldn't reflow text | Couldn't lay out text | Same failure, same words | applied |
| src/components/DocumentView.tsx:1384 | Click the paragraph on page 4 where this text continues | Click where this text continues on page 4 | Shorter | applied |
| src/components/Inspector.tsx:247, 268, 151-155, 355, 392-393; PageSurface.tsx:509; DocumentView.tsx:539 | | See Long paragraphs | | applied |

## Find

No changes. "Find", "3 of 12", "Searching…", "No results" and the Previous / Next / Close tooltips follow the guide.

## Command palette (src/App.tsx)

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| :808 | Open PDF / Open one or more PDF files, each in its own tab | Open PDF… / Each file opens in its own tab | Opens a dialog; drop "one or more" | applied |
| :809 | Merge PDFs into this document / Append pages from more files to the current tab | Merge PDFs… / Add pages from other files to this document | Matches menu "Merge PDFs…"; plainer verb | applied |
| :809 (no tab) | Merge PDFs / Combine several files into one new tab | Merge PDFs… / Combine files into one new tab | Same title both ways | applied |
| :813 | Save as new PDF / Write the document to a new file | Save as… / Save the document as a new PDF | One name for Save as across bar, menu, shortcuts | applied; the description later went (Redundant) |
| :814 | Add or change the watermark / Text on every page: typeface, size, angle and opacity | Add watermark… (Change watermark… when set) / Text on every page | Guide's words; the dialog shows the options | applied |
| :815 | Remove existing watermarks | Remove watermarks… | Guide's words ("Remove watermarks") | applied |
| :823 | (description for both states) | See Wrong #5 | Wrong | applied |
| :817 | Reorder, rotate, delete and merge pages | Reorder, rotate and delete pages | Wrong | applied |
| :821 | Step back one change | Undo the last change | Plainer | applied, then dropped (Redundant) |
| :822 | Step forward one change | Redo the last undone change | Plainer | applied, then dropped (Redundant) |
| :831-832 | Light interface / Dark interface | Light window and bars / Dark window and bars | Says what changes; "interface" is vague | applied, then dropped (Redundant) |
| :833 | Sanitize, recent files, appearance and updates | Saving, recent files, comments, appearance and updates | Missing sections | applied |
| :840, :841 | | See Long paragraphs | | applied |

## Settings (src/components/Settings.tsx, src/lib/shortcuts.ts)

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| Settings.tsx:153 | Removes scripts, launch links, media and attachments from saved files | Removes scripts, media, attachments and unsafe links from saved files | "launch links" is PDF jargon; the code also drops unsafe web links | applied |
| Settings.tsx:274 | Switches light and dark in the top bar | Adds a light and dark switch to the top bar | Toggle says what happens while on | applied |
| Settings.tsx:293 | Selected items, on states and main buttons | Colours selected items and main buttons | "on states" is design jargon | applied |
| shortcuts.ts:58 | Back to Hand | (remove) | Wrong (see above) | applied |
| shortcuts.ts:66 | Select and edit | Pointer | Wrong: the tool's name | applied |
| shortcuts.ts:68 | Edit paragraph | Edit text box | Wrong | applied |
| shortcuts.ts:71 | Leave Edit | Deselect | Wrong | applied |
| shortcuts.ts:56 | Move note | Move note or drawing | Wrong: drawings move too | applied |
| shortcuts.ts:57 | Move note farther | Move in larger steps | Clearer | applied |
| shortcuts.ts:19 | Save as | Save as… | Same name everywhere | applied |

## Dialogs: password / unsaved / clean

The clean dialog is gone (merged into Watermark), so nothing to review there.

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/components/PasswordDialog.tsx:57 | report.pdf is protected with a password. | report.pdf needs a password to open. | Says what the user has to do | applied |
| src/App.tsx:323, src-tauri/src/commands.rs:337 | Wrong password. Try again. | Wrong password | A message box reads like a toast: no period; the field is right there | applied |
| src-tauri/src/protocol.rs:570 | Enter the password. | Enter a password | Message box style | applied |
| src/components/UnsavedDialog.tsx:27 | Your changes to report.pdf will be lost. | You'll lose your changes. | The title already names the file; active voice | applied |

## Toasts & errors

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src/App.tsx:276-280 | Couldn't open ? | Couldn't open report.pdf (or "Couldn't open file") | Wrong (see above) | applied |
| src/App.tsx:558 | Opens with the same password (with the mixed-password warning) | Leave it out when the warning shows | Wrong (see above) | applied |
| src/App.tsx:77, src/lib/api.ts:108 | Something went wrong. | No details | It's the reason line under "Couldn't …"; says what's known | applied |
| src/components/DocumentView.tsx:549 | Couldn't reflow text | Couldn't lay out text | Same as Inspector | applied |

## Native macOS menu (src-tauri/src/menu.rs)

No changes. Open…, Open Recent, Clear Menu, Merge PDFs…, Close Tab, Save As…, Edit Document, Organize Pages, Quit NovaQuire and Close Window follow Apple's Title Case and ellipsis rules and match the app's names.

## Rust error messages that reach the UI

These end up as the second line of a "Couldn't …" toast. Use "couldn't", one short sentence, no internal names (PDFium, request, engine where avoidable).

| Where | Now | Proposed | Why | Status |
|---|---|---|---|---|
| src-tauri/src/host.rs:197 | The PDF engine took too long and was restarted. The file may be very complex or malformed. | See Long paragraphs | Shorter; "malformed" is jargon | applied |
| src-tauri/src/host.rs:199 | The PDF engine stopped while processing this file and was restarted. The file may be damaged or malicious. | See Long paragraphs | Shorter | applied |
| src-tauri/src/host.rs:209 | The PDF engine sent an invalid reply and was restarted. | The PDF engine sent a bad reply. Try again. | Says what to do | applied |
| src-tauri/src/worker/pdf.rs:74 | PDFium could not process this document. | NovaQuire couldn't read this file. | No library name | applied |
| src-tauri/src/worker/pdf.rs:69 | The file could not be read. | The file couldn't be read. | Contraction, as elsewhere | applied |
| src-tauri/src/worker/pdf.rs:72 | This PDF uses an unsupported security handler. | This PDF uses a kind of protection NovaQuire can't open. | No jargon | applied |
| src-tauri/src/worker/mod.rs:78 | Internal error while processing the PDF | Something broke while reading this file | Plainer | applied |
| src-tauri/src/commands.rs:184 | This file is no longer in the recent list. | It's no longer in recent files. | Matches the menu's "Recent files" | applied |
| src-tauri/src/commands.rs:190 | This file was moved or deleted, so it was taken off the recent list. | See Long paragraphs | Shorter | applied |
| src-tauri/src/commands.rs:266 | Not a regular file. | This isn't a file. | Plain English | applied |
| src-tauri/src/commands.rs:269 | Files larger than 512 MB are not supported. | Files over 512 MB can't be opened. | Says what happens | applied |
| src-tauri/src/commands.rs:274 | This file is not a PDF. | This file isn't a PDF. | Contraction | applied |
| src-tauri/src/commands.rs:358 | This file is no longer waiting for a password. Open it again. | Open the file again. | The first sentence is internal state | applied |
| src-tauri/src/commands.rs:726 | These pages come from files with different passwords. … | See Long paragraphs | Shorter | applied |
| src-tauri/src/commands.rs:828 | Could not save {full path}: {e} | Couldn't write the file: {e} | The toast already says "Couldn't save"; a full path is long | applied |
| src-tauri/src/worker/edit.rs:591 | Page 3 could not be edited in place, so its content was rewritten. Check its layout and spacing. | See Long paragraphs | Shorter | applied as "NovaQuire rebuilt page 3. Check the layout." ("pages 1, 3" for several) |
| src-tauri/src/worker/encrypt.rs:20, :38, :41 | The file could not be password-protected: {e} | Couldn't add the password: {e} | Active, shorter | applied |
| src-tauri/src/update.rs:104, :127 | No update is pending. Check for updates first. | No update found. Check for updates first. | "pending" is internal | applied |
| src-tauri/src/recent.rs:196 | Could not save the recent files list: {e} | Couldn't save recent files: {e} | Contraction, shorter | applied |

Not listed: validation errors in protocol.rs (e.g. "Text block has invalid geometry") and Windows sandbox failures. They guard against bad input, and the user won't see them while the UI behaves.
