/* Settings › Shortcuts (design/STYLEGUIDE.md › Settings): the app's fixed
   keys, read-only. Taken from the key handlers in App.tsx (files, tabs,
   undo, the Organize view), DocumentView.tsx (zoom, comments, the Edit
   view), FindBar.tsx, AnnotationLayer.tsx, PageSurface.tsx and
   Inspector.tsx. Change a key there, change it here. Keys in lib/keys.ts
   format ("Mod+Shift+O"); a row with two keys takes either. */

export interface ShortcutGroup {
  group: string;
  items: { label: string; keys: string[] }[];
}

export const SHORTCUTS: ShortcutGroup[] = [
  {
    group: "Files",
    items: [
      { label: "Open PDF", keys: ["Mod+O"] },
      { label: "Merge PDFs", keys: ["Mod+Shift+O"] },
      { label: "Save as…", keys: ["Mod+S"] },
      { label: "Print", keys: ["Mod+P"] },
      { label: "Close tab", keys: ["Mod+W"] },
      // Ctrl on every platform: ⌘ Tab belongs to macOS.
      { label: "Next tab", keys: ["Ctrl+Tab"] },
      { label: "Previous tab", keys: ["Ctrl+Shift+Tab"] },
    ],
  },
  {
    group: "Views",
    items: [
      { label: "Open commands", keys: ["Mod+K"] },
      { label: "Open settings", keys: ["Mod+,"] },
      { label: "Find in document", keys: ["Mod+F"] },
      { label: "Find next", keys: ["Enter"] },
      { label: "Find previous", keys: ["Shift+Enter"] },
      { label: "Zoom in", keys: ["Mod+Plus"] },
      { label: "Zoom out", keys: ["Mod+Minus"] },
      { label: "Fit width", keys: ["Mod+0"] },
    ],
  },
  {
    group: "Pages",
    items: [
      { label: "Rotate right", keys: ["R"] },
      { label: "Rotate left", keys: ["Shift+R"] },
      { label: "Delete pages", keys: ["Delete"] },
      { label: "Select all pages", keys: ["Mod+A"] },
      { label: "Deselect pages", keys: ["Esc"] },
      { label: "Show page in Edit", keys: ["Enter"] },
    ],
  },
  {
    group: "Comments",
    items: [
      { label: "Copy text", keys: ["Mod+C"] },
      { label: "Save comment", keys: ["Mod+Enter"] },
      { label: "Cancel comment", keys: ["Esc"] },
      { label: "Delete comment", keys: ["Delete"] },
      { label: "Move note or drawing", keys: ["Arrows"] },
      { label: "Move in larger steps", keys: ["Shift+Arrows"] },
    ],
  },
  {
    group: "Edit",
    items: [
      { label: "Undo", keys: ["Mod+Z"] },
      { label: "Redo", keys: ["Mod+Y", "Mod+Shift+Z"] },
      { label: "Pointer", keys: ["V"] },
      { label: "Add text", keys: ["T"] },
      { label: "Edit text box", keys: ["Enter"] },
      { label: "Save text", keys: ["Mod+Enter"] },
      { label: "Delete selection", keys: ["Delete"] },
      { label: "Deselect", keys: ["Esc"] },
    ],
  },
];
