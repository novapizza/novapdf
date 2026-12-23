import { Icon, type IconName } from "./nova/Icon";
import { ACCENT_BUTTON } from "./nova/button-classes";

/** What the editor does, in three lines under the drop box. */
const FEATURES: { icon: IconName; title: string; text: string }[] = [
  { icon: "edit", title: "Edit the text", text: "Change words where they are, in the file's own font" },
  { icon: "comment", title: "Comment and fill in", text: "Highlight, add notes, draw, and fill in forms" },
  { icon: "grid", title: "Organize pages", text: "Merge files, and reorder, rotate or delete pages" },
];

/** Home on a first visit to the web version: no tab open and no recent files. It
 *  says what the site is, that files stay on the device, and where to start.
 *  A file dropped anywhere opens, as on the desktop (the drop box only shows where). */
export function Welcome(props: { onOpen: () => void }) {
  return (
    <div className="home home-welcome h-full overflow-y-auto bg-content flex flex-col items-center justify-center p-5 text-center">
      <div className="w-full max-w-[560px] flex flex-col items-center">
        <h1 className="text-[21px] font-extrabold text-fg">Edit PDFs in your browser</h1>
        <p className="mt-1 text-xs font-medium text-fg-secondary">
          Your files never leave this device: nothing is uploaded, and there's no account.
        </p>
        <div className="mt-5 w-full px-10 py-8 rounded-lg bg-elevated border border-line flex flex-col items-center gap-2">
          <Icon name="upload" className="text-[24px] text-fg-tertiary" />
          <p className="text-xs font-semibold text-fg">Drop a PDF here</p>
          <button type="button" className={`${ACCENT_BUTTON} mt-1`} onClick={props.onOpen}>
            Open PDF
          </button>
        </div>
        <ul className="mt-5 w-full grid grid-cols-3 gap-3 text-left" aria-label="What you can do">
          {FEATURES.map((f) => (
            <li key={f.title} className="flex gap-2">
              <Icon name={f.icon} className="mt-px text-[16px] text-fg-tertiary flex-shrink-0" />
              <div>
                <p className="text-xs font-semibold text-fg">{f.title}</p>
                <p className="text-[10px] font-medium text-fg-secondary">{f.text}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
