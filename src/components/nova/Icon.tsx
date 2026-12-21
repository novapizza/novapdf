import type { ComponentType, CSSProperties, ReactNode, SVGProps } from "react";
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, ArrowRight, Bold, BookOpen, Bookmark, Check, ChevronDown, ChevronLeft,
  ChevronRight, ChevronUp, CircleAlert, CircleCheck, Clock, Command, Copy, CornerDownLeft, Download, Ellipsis, Eraser,
  ExternalLink, Eye, EyeOff, File, FileInput, FilePlus, FileText, FileX, Folder, FolderOpen, GripVertical, Hand, Highlighter, ImageUp, Info, Italic,
  Keyboard, ListChevronsUpDown, Minimize2, Printer, ListIndentIncrease, TextWrap, UnfoldHorizontal, LayoutGrid, Link, ListClock, ListTree, ListX, LoaderCircle, Lock, Merge, MessageSquare, MessageSquareText, Minus,
  MousePointer2,
  Move, MoveHorizontal, Palette, PanelLeft, PenLine, Pipette, Plus, Redo2, RotateCcw, RotateCcwSquare,
  RotateCwSquare, Save, Search, Settings, ShieldCheck, Sigma, SlidersHorizontal, SquareDashed, SquarePen, Stamp, Sun,
  TextCursor, TextSelect, Trash2, TriangleAlert, Type, Undo2, Unlink, Upload, X, ZoomIn, ZoomOut,
} from "lucide-react";

/* The one icon component (Nova › Icons). Copied from NovaCirrus's
   components/nova/Icon.tsx (itself NovaFinder's, from Lumia's) on
   2026-12-11, with NovaQuire's names. Size comes from the font size, one of
   four: text-[14px] (tags), text-[16px] (icon buttons), text-[20px],
   text-[24px]. The line width comes from `.icon` in index.css, so never
   pass strokeWidth. Add an icon by mapping a name here.
   Licence: Lucide, ISC (THIRD-PARTY-NOTICES.txt). */

type SvgIcon = ComponentType<SVGProps<SVGSVGElement>>;

/** A custom icon on Lucide's grid (24 units, round caps and joins). */
const lucideSvg =
  (children: ReactNode): SvgIcon =>
  (props) => (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {children}
    </svg>
  );

/** Lumia's slim moon (lumia-app/src/components/Icon.tsx): Lucide's moon
 *  with a bigger, closer cut-out. */
const MoonSlim = lucideSvg(<path d="M20.98 12.597A9 9 0 1 1 11.403 3.02A6.773 6.773 0 1 0 20.98 12.597Z" />);

const ICONS = {
  // Top bar
  commands: Command,
  open: FolderOpen,
  save: Save,
  undo: Undo2,
  redo: Redo2,
  dark_mode: MoonSlim,
  light_mode: Sun,
  settings: Settings,
  back: ChevronLeft,
  // Documents and pages
  file: File,
  file_text: FileText,
  file_plus: FilePlus,
  file_x: FileX,
  /** Import Word file. */
  import_word: FileInput,
  printer: Printer,
  /** Compress PDF. */
  compress: Minimize2,
  merge: Merge,
  upload: Upload,
  download: Download,
  grid: LayoutGrid,
  thumbnails: PanelLeft,
  outline: ListTree,
  bookmark: Bookmark,
  lock: Lock,
  list_x: ListX,
  clock: Clock,
  // Home's sources (the tab bar's Home button and the empty states)
  home_recent: ListClock,
  home_folder: Folder,
  // Tools
  hand: Hand,
  text_select: TextSelect,
  highlight: Highlighter,
  note: MessageSquare,
  comment: MessageSquareText,
  draw: PenLine,
  select: MousePointer2,
  move: Move,
  /** The handle that moves a paragraph, picture or equation of the file. */
  grip: GripVertical,
  text_box: Type,
  text_cursor: TextCursor,
  read: BookOpen,
  edit: SquarePen,
  stamp: Stamp,
  eraser: Eraser,
  shield: ShieldCheck,
  rotate_left: RotateCcwSquare,
  rotate_right: RotateCwSquare,
  deselect: SquareDashed,
  copy: Copy,
  trash: Trash2,
  image_replace: ImageUp,
  sigma: Sigma,
  link: Link,
  unlink: Unlink,
  bold: Bold,
  italic: Italic,
  align_left: AlignLeft,
  align_center: AlignCenter,
  align_right: AlignRight,
  align_justify: AlignJustify,
  // The text callout's fields (Jasper, 2026-12-14).
  line_height: ListChevronsUpDown,
  wrap_width: TextWrap,
  indent: ListIndentIncrease,
  letter_width: UnfoldHorizontal,
  pipette: Pipette,
  eye: Eye,
  eye_off: EyeOff,
  // Reading bar
  zoom_in: ZoomIn,
  zoom_out: ZoomOut,
  fit_width: MoveHorizontal,
  // Small parts
  search: Search,
  chevron_left: ChevronLeft,
  chevron_right: ChevronRight,
  chevron_down: ChevronDown,
  chevron_up: ChevronUp,
  arrow_right: ArrowRight,
  enter: CornerDownLeft,
  close: X,
  plus: Plus,
  minus: Minus,
  check: Check,
  spinner: LoaderCircle,
  external: ExternalLink,
  more: Ellipsis,
  // Toasts and messages
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
  // Settings
  general: SlidersHorizontal,
  appearance: Palette,
  keyboard: Keyboard,
  reset: RotateCcw,
} satisfies Record<string, SvgIcon>;

export type IconName = keyof typeof ICONS;

type IconProps = {
  name: IconName;
  className?: string;
  style?: CSSProperties;
  /** Names the icon for screen readers; without it the icon is decoration. */
  title?: string;
};

export function Icon({ name, className = "", style, title }: IconProps) {
  const Svg: SvgIcon = ICONS[name];
  return (
    <Svg
      className={`icon inline-block w-[1em] h-[1em] shrink-0 align-middle ${className}`}
      style={style}
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      aria-label={title}
    />
  );
}
