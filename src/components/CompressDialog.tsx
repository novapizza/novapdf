import { useState } from "react";
import type { CompressLevel } from "../lib/types";
import { Icon } from "./Icon";

const LEVELS: { key: CompressLevel; title: string; detail: string }[] = [
  {
    key: "balanced",
    title: "Balanced",
    detail: "Pictures sharper than 150 ppi are reduced to 150 ppi. Good on screen and for home printing.",
  },
  {
    key: "smallest",
    title: "Smallest file",
    detail: "Pictures sharper than 96 ppi are reduced to 96 ppi, with stronger compression. For email and upload limits.",
  },
  {
    key: "lossless",
    title: "Lossless",
    detail: "Pictures stay exactly as they are. Only the file's structure is compressed, so it shrinks less.",
  },
];

/** Picks how hard to compress, then saves a compressed copy through the Save dialog. */
export function CompressDialog(props: { onCompress: (level: CompressLevel) => void; onClose: () => void }) {
  const [level, setLevel] = useState<CompressLevel>("balanced");

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal compress-dialog" role="dialog" aria-label="Compress PDF">
        <header className="studio-head">
          <span className="tile-icon">
            <Icon name="compress" />
          </span>
          <div>
            <h2>Compress PDF</h2>
            <p>Saves a smaller copy of this document, with your changes. The open document stays as it is.</p>
          </div>
        </header>
        <div className="level-list" role="radiogroup" aria-label="Compression">
          {LEVELS.map((l) => (
            <label key={l.key} className={`level-option${level === l.key ? " active" : ""}`}>
              <input
                type="radio"
                name="compress-level"
                value={l.key}
                checked={level === l.key}
                onChange={() => setLevel(l.key)}
              />
              <span>
                <b>{l.title}</b>
                <small>{l.detail}</small>
              </span>
            </label>
          ))}
        </div>
        <div className="modal-actions">
          <div className="spacer" />
          <button className="secondary" onClick={props.onClose}>
            Cancel
          </button>
          <button className="primary" onClick={() => props.onCompress(level)} autoFocus>
            <Icon name="save" size={16} /> Compress and save…
          </button>
        </div>
      </div>
    </div>
  );
}
