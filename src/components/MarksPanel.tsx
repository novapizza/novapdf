import { useEffect, useMemo, useState } from "react";

import {
  annotBounds,
  cachedPageAnnots,
  kindLabel,
  scanDocument,
  visibleAnnots,
} from "../lib/annotations";
import { errorMessage } from "../lib/api";
import type { RGB, Rect } from "../lib/types";
import type { DocInfo, PageItem } from "../state/workspace";
import type { AnnotRef } from "./AnnotationLayer";
import { Icon, type IconName } from "./nova/Icon";
import { SearchField } from "./FindBar";
import { EmptyNote } from "./Shell";

interface Item {
  key: string;
  pageNumber: number;
  pageId: string;
  ref: AnnotRef;
  rect: Rect;
  kind: string;
  /** The comment's own colour (content), when it has one. */
  color: RGB | null;
  author: string;
  text: string;
  replies: number;
  /** Made in this session, not saved yet. */
  unsaved: boolean;
}

const ICONS: Record<string, IconName> = { Text: "note", note: "note", Highlight: "highlight", highlight: "highlight", Ink: "draw", ink: "draw" };

/**
 * The Marks tab: every comment in the open document (the file's and the ones made in
 * this session), grouped by page. Comments in the file are found with a background
 * scan, so a long document fills in as it goes.
 */
export function MarksPanel(props: {
  pages: PageItem[];
  docs: Map<number, DocInfo>;
  onOpen: (pageId: string, ref: AnnotRef, rect: Rect) => void;
  /** The scan has read every page (the tab's comment count is known). */
  onScanned?: () => void;
}) {
  const { pages, docs } = props;
  const [filter, setFilter] = useState("");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);

  const docIds = useMemo(() => [...new Set(pages.map((p) => p.docId))].join(","), [pages]);
  useEffect(() => {
    const ctrl = new AbortController();
    const ids = docIds ? docIds.split(",").map(Number) : [];
    const counts = ids.map((id) => docs.get(id)?.pages.length ?? 0);
    const total = counts.reduce((a, b) => a + b, 0);
    setProgress({ done: 0, total });
    setError(null);
    (async () => {
      let before = 0;
      for (let i = 0; i < ids.length; i++) {
        const base = before;
        await scanDocument(ids[i], counts[i], (n) => setProgress({ done: base + n, total }), ctrl.signal);
        before += counts[i];
      }
      if (!ctrl.signal.aborted) props.onScanned?.();
    })().catch((e) => !ctrl.signal.aborted && setError(errorMessage(e)));
    return () => ctrl.abort();
    // The page count of a document never changes, so the ids are enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docIds]);

  const items = useMemo(() => {
    const out: Item[] = [];
    let hidden = 0;
    pages.forEach((page, i) => {
      const listed = cachedPageAnnots(page.docId, page.pageIndex);
      hidden += listed?.more ?? 0;
      const file = visibleAnnots(listed?.annots ?? [], page.edits);
      for (const a of file) {
        if (a.inReplyTo != null) continue;
        out.push({
          key: `${page.id}/f${a.index}`,
          pageNumber: i + 1,
          pageId: page.id,
          ref: { kind: "file", index: a.index },
          rect: a.rect,
          kind: a.subtype,
          color: a.color,
          author: a.author,
          text: a.contents,
          replies: file.filter((r) => r.inReplyTo === a.index).length,
          unsaved: false,
        });
      }
      for (const a of page.edits.annotations ?? []) {
        out.push({
          key: `${page.id}/n${a.id}`,
          pageNumber: i + 1,
          pageId: page.id,
          ref: { kind: "new", id: a.id },
          rect: annotBounds(a),
          kind: a.kind,
          color: a.color,
          author: a.author,
          text: a.contents,
          replies: 0,
          unsaved: true,
        });
      }
    });
    return { list: out, hidden };
    // `progress` changes as the scan fills the cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, progress]);

  const q = filter.trim().toLowerCase();
  const shown = q
    ? items.list.filter((it) => it.text.toLowerCase().includes(q) || it.author.toLowerCase().includes(q))
    : items.list;
  const scanning = progress.done < progress.total && !error;

  return (
    <div className="marks flex flex-col gap-2">
      <SearchField role="searchbox" value={filter} onChange={setFilter} placeholder="Filter by text or author" label="Filter comments" />
      {scanning && (
        <div className="py-2 flex items-center justify-center gap-2 text-xs font-medium text-fg-secondary" role="status">
          <Icon name="spinner" className="text-[16px] text-fg-tertiary animate-spin" />
          Looking for comments ({progress.done} of {progress.total} pages)…
        </div>
      )}
      {error && (
        <div className="px-2.5" role="alert">
          <p className="text-xs font-medium text-danger-text">Couldn't read comments</p>
          <p className="mt-0.5 text-[11px] font-medium text-fg-secondary break-words">{error}</p>
        </div>
      )}
      {items.hidden > 0 && (
        <p className="px-2.5 text-xs font-medium text-fg-secondary">
          {items.hidden} more comment{items.hidden === 1 ? "" : "s"} hidden (too many on one page)
        </p>
      )}
      {shown.length === 0 && !scanning ? (
        // After a failed read the error says it all: "No comments yet" would
        // claim the file has none.
        error ? null : <EmptyNote icon="comment" title={q ? "No matching comments" : "No comments yet"} />
      ) : (
        <ul className="marks-list" aria-label="Comments">
          {shown.map((it, i) => (
            <li key={it.key}>
              {(i === 0 || shown[i - 1].pageNumber !== it.pageNumber) && (
                <div className="px-2.5 pt-2 pb-1 text-xs font-medium text-fg-secondary">Page {it.pageNumber}</div>
              )}
              <button
                className="w-full px-2.5 py-1.5 flex items-start gap-2 rounded-md text-left hover:bg-toolbar-hover"
                onClick={() => props.onOpen(it.pageId, it.ref, it.rect)}
                aria-label={[
                  kindLabel(it.kind),
                  it.text,
                  it.author,
                  it.replies > 0 && `${it.replies} repl${it.replies === 1 ? "y" : "ies"}`,
                  it.unsaved && "Unsaved",
                ]
                  .filter(Boolean)
                  .join(", ")}
              >
                {/* The kind's icon in the comment's own colour (content). */}
                <span className="h-4 flex items-center" style={it.color ? { color: rgb(it.color) } : undefined}>
                  <Icon
                    name={ICONS[it.kind] ?? "note"}
                    className={`text-[14px] ${it.color ? "" : "text-fg-secondary"}`}
                  />
                </span>
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                  <span
                    className={`text-[11px] font-medium leading-4 line-clamp-2 whitespace-pre-wrap break-words ${
                      it.text ? "text-fg" : "text-fg-secondary"
                    }`}
                  >
                    {it.text || kindLabel(it.kind)}
                  </span>
                  {(it.author || it.replies > 0) && (
                    <span className="text-[10px] font-medium text-fg-secondary truncate">
                      {[it.author, it.replies > 0 && `${it.replies} repl${it.replies === 1 ? "y" : "ies"}`]
                        .filter(Boolean)
                        .join(", ")}
                    </span>
                  )}
                </span>
                {it.unsaved && (
                  <span className="h-4 flex items-center" data-tip="Unsaved">
                    <span className="w-1.5 h-1.5 rounded-full bg-fg-secondary" />
                    <span className="sr-only">Unsaved</span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const rgb = (c: RGB) => `rgb(${c[0]},${c[1]},${c[2]})`;
