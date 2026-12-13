import { Icon } from "./Icon";

/** Shown while the pages are made ready for the print dialog: a long document takes a
 *  while, so it counts the pages and can be canceled. */
export function PrintingDialog(props: { done: number; total: number; onCancel: () => void }) {
  const pct = props.total ? Math.round((props.done / props.total) * 100) : 0;
  return (
    <div className="modal-backdrop">
      <div
        className="modal converting-dialog"
        role="dialog"
        aria-modal="true"
        aria-busy="true"
        aria-labelledby="printing-title"
        aria-describedby="printing-desc"
      >
        <div className="studio-head">
          <span className="tile-icon">
            <Icon name="printer" />
          </span>
          <div>
            <h2 id="printing-title">Preparing to print</h2>
            <p id="printing-desc">
              Page {props.done} of {props.total}. The print dialog opens when every page is ready.
            </p>
          </div>
        </div>
        <div
          className="progress-track"
          role="progressbar"
          aria-label="Pages ready"
          aria-valuemin={0}
          aria-valuemax={props.total}
          aria-valuenow={props.done}
        >
          <span className="progress-bar determinate" style={{ width: `${pct}%` }} />
        </div>
        <div className="modal-actions">
          <div className="spacer" />
          <button className="secondary" onClick={props.onCancel} autoFocus>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
