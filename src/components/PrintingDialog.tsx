import { Dialog } from "./nova/Dialog";
import { BUTTON } from "./nova/button-classes";

/** Shown while the pages are made ready for the print dialog (design/STYLEGUIDE.md ›
 *  Dialogs › Printing): a long document takes a while, so it counts the pages, fills
 *  Nova's meter and can be cancelled. Printing is modal: the workers it uses include
 *  the interactive one. */
export function PrintingDialog(props: { done: number; total: number; onCancel: () => void }) {
  const pct = props.total ? Math.round((props.done / props.total) * 100) : 0;
  return (
    <Dialog
      title="Preparing to print"
      body={`Page ${props.done} of ${props.total}. The print dialog opens when every page is ready.`}
      onCancel={props.onCancel}
      scrimCancels={false}
      buttons={
        <button type="button" className={BUTTON} onClick={props.onCancel} autoFocus>
          Cancel
        </button>
      }
    >
      <div
        className="meter"
        role="progressbar"
        aria-label="Pages ready"
        aria-valuemin={0}
        aria-valuemax={props.total}
        aria-valuenow={props.done}
      >
        <span className="bg-accent" style={{ width: `${pct}%` }} />
      </div>
    </Dialog>
  );
}
