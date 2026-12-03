import { Icon } from "./Icon";

/** Shown while a Word file is converted to PDF: a conversion can take many seconds,
 *  so it says plainly what is happening, to which file, and that it is still going. */
export function ConvertingDialog(props: {
  fileName: string;
  /** Which file this is (1-based) when several are imported at once. */
  index: number;
  total: number;
}) {
  const count = props.total > 1 ? ` (${props.index} of ${props.total})` : "";
  return (
    <div className="modal-backdrop">
      <div
        className="modal converting-dialog"
        role="dialog"
        aria-modal="true"
        aria-busy="true"
        aria-labelledby="converting-title"
        aria-describedby="converting-desc"
      >
        <div className="studio-head">
          <span className="tile-icon">
            <Icon name="fileText" />
          </span>
          <div>
            <h2 id="converting-title">Converting to PDF{count}</h2>
            <p id="converting-desc">
              <b>{props.fileName}</b> is being converted from Word. Large files can take up to half a minute.
            </p>
          </div>
        </div>
        <div className="progress-track" role="progressbar" aria-label={`Converting ${props.fileName}`}>
          <span className="progress-bar" />
        </div>
      </div>
    </div>
  );
}
