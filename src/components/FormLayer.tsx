import { memo, useEffect, useRef, useState } from "react";

import {
  type FieldValue,
  cachedPageFields,
  fieldChecked,
  fieldEdited,
  fieldFontSize,
  fieldSelected,
  fieldText,
  loadPageFields,
  withField,
} from "../lib/forms";
import { rotationTransform } from "../lib/textSelect";
import type { FieldInfo, PageEdits, Rotation } from "../lib/types";
import type { PageItem } from "../state/workspace";
import { composing } from "../lib/keys";

interface Props {
  page: PageItem;
  /** The page as in the file, unturned, in points. */
  width: number;
  height: number;
  scale: number;
  rotation: Rotation;
  edits: PageEdits;
  /** Fields can be filled in (the Pointer is picked and nothing else has the page). */
  active: boolean;
  /** The page's edits with a field filled in. Changes with the same `merge` key
   *  are one undo step. */
  onFill(pageId: string, edits: PageEdits, merge: string): void;
}

/**
 * The form fields of a page, as real controls placed over the page image.
 *
 * The image already shows each field as it is in the file, so a field that was not
 * filled in is see-through. One that was filled in is drawn here, on the paper's
 * white: the page image is not rendered again for it (`viewEdits`). The layer turns
 * with the page, like the edit layer.
 */
export const FormLayer = memo(function FormLayer(p: Props) {
  const { page } = p;
  const [fields, setFields] = useState<FieldInfo[]>(
    () => cachedPageFields(page.docId, page.pageIndex)?.fields ?? [],
  );
  useEffect(() => {
    let alive = true;
    loadPageFields(page.docId, page.pageIndex).then(
      (f) => alive && setFields(f.fields),
      // The page still reads without its fields; a render error says what is wrong.
      () => alive && setFields([]),
    );
    return () => {
      alive = false;
    };
  }, [page.docId, page.pageIndex]);
  /** Counts visits to fields: typing during one visit is one undo step. */
  const visit = useRef(0);

  const shown = fields.filter((f) => !f.readOnly);
  if (shown.length === 0) return null;
  const w = p.width * p.scale;
  const h = p.height * p.scale;
  return (
    <div
      // Above the comment layer's text capture (z 2), so a field takes its own
      // presses; the layer itself lets the rest through.
      className={`form-layer absolute top-0 left-0 z-[3] origin-top-left pointer-events-none${p.active ? " active" : ""}`}
      style={{ width: w, height: h, transform: rotationTransform(p.rotation, w, h) }}
    >
      {shown.map((f) => (
        <Field
          key={f.index}
          f={f}
          fields={fields}
          edits={p.edits}
          scale={p.scale}
          active={p.active}
          onFocus={() => (visit.current += 1)}
          onFill={(value) =>
            p.onFill(page.id, withField(p.edits, fields, f, value), `field:${page.id}:${f.index}:${visit.current}`)
          }
        />
      ))}
    </div>
  );
});

const ALIGN = ["left", "center", "right"] as const;

function Field(props: {
  f: FieldInfo;
  fields: FieldInfo[];
  edits: PageEdits;
  scale: number;
  active: boolean;
  onFocus: () => void;
  onFill: (value: FieldValue) => void;
}) {
  const { f, edits, scale, active } = props;
  const edited = fieldEdited(f, props.fields, edits);
  const common = {
    className: `form-field form-${f.kind}${edited ? " edited" : ""}`,
    "aria-label": f.name || "Form field",
    tabIndex: active ? 0 : -1,
    onFocus: props.onFocus,
    // A press on a field is not a press on the page under it.
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
  };
  const box = {
    left: f.rect.x * scale,
    top: f.rect.y * scale,
    width: f.rect.width * scale,
    height: f.rect.height * scale,
  };
  // A field's border is usually drawn just inside its box, as part of the page
  // image. What is drawn here stays clear of it, so the border never disappears.
  const edge = Math.min(1, f.rect.width / 6, f.rect.height / 6) * scale;

  if (f.kind === "checkbox" || f.kind === "radio") {
    const checked = fieldChecked(f, props.fields, edits);
    const radio = f.kind === "radio";
    return (
      <button
        {...common}
        type="button"
        role={radio ? "radio" : "checkbox"}
        aria-checked={checked}
        style={box}
        onClick={(e) => {
          e.stopPropagation();
          // A radio button only turns on: another one of its group turns it off.
          props.onFill({ checked: radio ? true : !checked });
        }}
      >
        {edited && (
          // Covers the mark in the page image, inside the box's own edge.
          <span className="form-mark">
            {checked && (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                {radio ? <circle cx="8" cy="8" r="5" /> : <path d="M2.5 8.5l3.5 3.5 7.5-9" />}
              </svg>
            )}
          </span>
        )}
      </button>
    );
  }

  const text = {
    left: box.left + edge,
    top: box.top + edge,
    width: box.width - 2 * edge,
    height: box.height - 2 * edge,
    fontSize: fieldFontSize(f) * scale,
    textAlign: ALIGN[f.align] ?? "left",
  };
  if (f.kind === "combo" || f.kind === "list") {
    const selected = fieldSelected(f, edits);
    return (
      <select
        {...common}
        style={text}
        value={selected ?? ""}
        onChange={(e) => props.onFill({ selected: Number(e.target.value) })}
      >
        {selected == null && <option value="" />}
        {f.options.map((label, i) => (
          <option key={i} value={i}>
            {label}
          </option>
        ))}
      </select>
    );
  }

  const value = fieldText(f, edits);
  const onChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    props.onFill({ text: e.target.value });
  // Esc, and Enter in a one-line field, leave the field; what was typed stays.
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (composing(e)) return;
    if (e.key === "Escape" || (e.key === "Enter" && !f.multiline)) e.currentTarget.blur();
  };
  const maxLength = f.maxLen ?? undefined;
  return f.multiline ? (
    <textarea {...common} style={text} value={value} maxLength={maxLength} onChange={onChange} onKeyDown={onKeyDown} />
  ) : (
    <input
      {...common}
      type={f.password ? "password" : "text"}
      style={text}
      value={value}
      maxLength={maxLength}
      // The field's name says what goes in it better than the browser's guess.
      autoComplete="off"
      spellCheck={false}
      onChange={onChange}
      onKeyDown={onKeyDown}
    />
  );
}
