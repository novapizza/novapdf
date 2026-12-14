import { useEffect, useMemo, useState } from "react";

import { errorMessage } from "../lib/api";
import {
  cachedOutline,
  currentEntry,
  entryTargets,
  hasChildren,
  initiallyCollapsed,
  loadOutline,
  pagePositions,
  visibleRows,
} from "../lib/outline";
import type { DocId, Outline } from "../lib/types";
import type { DocInfo, PageItem } from "../state/workspace";
import { Icon } from "./nova/Icon";
import { MessageBox } from "./nova/MessageBox";
import { EmptyNote } from "./Shell";

type Loaded = { outline: Outline } | { error: string };

/**
 * The Outline tab: the bookmarks of each document in the tab, as a tree. Each entry
 * goes to its page where that page is now in the tab (pages may have been moved or
 * removed since the file was opened).
 */
export function OutlinePanel(props: {
  pages: PageItem[];
  docs: Map<number, DocInfo>;
  /** Index of the page being read. */
  current: number;
  /** Goes to a page of the tab; `y` is where on the page, in display space. */
  onJump: (index: number, y: number | null) => void;
}) {
  const { pages } = props;
  const docIds = useMemo(() => [...new Set(pages.map((p) => p.docId))], [pages]);
  const key = docIds.join(",");
  const [loaded, setLoaded] = useState<Map<DocId, Loaded>>(() => {
    const m = new Map<DocId, Loaded>();
    for (const id of docIds) {
      const o = cachedOutline(id);
      if (o) m.set(id, { outline: o });
    }
    return m;
  });

  useEffect(() => {
    let alive = true;
    for (const id of docIds) {
      if (loaded.has(id)) continue;
      loadOutline(id).then(
        (outline) => alive && setLoaded((m) => new Map(m).set(id, { outline })),
        (e) => alive && setLoaded((m) => new Map(m).set(id, { error: errorMessage(e) })),
      );
    }
    return () => {
      alive = false;
    };
    // Only new documents need loading; `loaded` already holds the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const positions = useMemo(() => pagePositions(pages), [pages]);
  const pending = docIds.filter((id) => !loaded.has(id));
  const withEntries = docIds.filter((id) => {
    const l = loaded.get(id);
    return l && ("error" in l || l.outline.items.length > 0);
  });

  if (withEntries.length === 0) {
    return pending.length > 0 ? <Reading /> : <EmptyNote icon="outline" title="No outline" />;
  }

  return (
    <div className="bookmarks flex flex-col gap-2">
      {withEntries.map((id) => (
        <DocOutline
          key={id}
          docId={id}
          title={docIds.length > 1 ? props.docs.get(id)?.fileName ?? "Document" : null}
          loaded={loaded.get(id)!}
          positions={positions}
          current={props.current}
          onJump={props.onJump}
        />
      ))}
      {pending.length > 0 && <Reading />}
    </div>
  );
}

/** Nova's wait: the grey 16px spinner with a label. */
function Reading() {
  return (
    <div className="py-6 flex items-center justify-center gap-2 text-xs font-medium text-fg-secondary" role="status">
      <Icon name="spinner" className="text-[16px] text-fg-tertiary animate-spin" />
      Reading the outline…
    </div>
  );
}

function DocOutline(p: {
  docId: DocId;
  /** Shown when the tab holds pages of more than one file. */
  title: string | null;
  loaded: Loaded;
  positions: Map<string, number>;
  current: number;
  onJump: (index: number, y: number | null) => void;
}) {
  const items = "outline" in p.loaded ? p.loaded.outline.items : [];
  const [collapsed, setCollapsed] = useState(() => initiallyCollapsed(items));
  const targets = useMemo(() => entryTargets(p.docId, items, p.positions), [p.docId, items, p.positions]);
  const rows = useMemo(() => visibleRows(items, collapsed), [items, collapsed]);
  const shown = useMemo(() => new Set(rows), [rows]);
  const active = currentEntry(items, targets, p.current, shown);

  const toggle = (i: number) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(i)) next.add(i);
      return next;
    });

  return (
    <section className="outline-doc" aria-label={p.title ? `Outline of ${p.title}` : "Outline"}>
      {p.title && <div className="h-7 px-2.5 flex items-center text-xs font-medium text-fg-secondary truncate">{p.title}</div>}
      {"error" in p.loaded ? (
        <MessageBox kind="error" message="Couldn't read outline" detail={p.loaded.error} />
      ) : (
        <>
          <ul className="outline-list" role="tree" aria-label={p.title ? `Bookmarks of ${p.title}` : "Bookmarks"}>
            {rows.map((i) => {
              const it = items[i];
              const target = targets[i];
              const parent = hasChildren(items, i);
              const open = parent && !collapsed.has(i);
              const on = i === active;
              const tip = it.pageIndex == null ? "No page" : target == null ? "Page removed" : undefined;
              const text = on ? "text-on-accent" : target == null ? "text-fg-disabled" : "text-fg-secondary";
              return (
                <li
                  key={i}
                  role="treeitem"
                  aria-level={it.depth + 1}
                  aria-expanded={parent ? open : undefined}
                  aria-selected={on}
                  className={`outline-row h-7 pr-2.5 flex items-center gap-1 rounded-md ${
                    on ? "bg-accent" : target != null || parent ? "hover:bg-toolbar-hover" : ""
                  }`}
                  // NovaPad's tree: 10px in, then 12px per level.
                  style={{ paddingLeft: 10 + Math.min(it.depth, 12) * 12 }}
                >
                  {parent ? (
                    <button
                      className={`w-4 h-4 flex-shrink-0 inline-flex items-center justify-center rounded ${
                        on ? "text-on-accent" : "text-fg-secondary hover:text-fg"
                      }`}
                      onClick={() => toggle(i)}
                      aria-label={`${open ? "Collapse" : "Expand"} ${it.title || "bookmark"}`}
                    >
                      <Icon name={open ? "chevron_down" : "chevron_right"} className="text-[14px]" />
                    </button>
                  ) : (
                    <span className="w-4 h-4 flex-shrink-0" />
                  )}
                  <button
                    className={`flex-1 min-w-0 h-full flex items-center gap-2 text-left ${text} ${
                      on || target == null ? "" : "hover:text-fg"
                    }`}
                    disabled={target == null}
                    data-tip={tip}
                    onClick={() => target != null && p.onJump(target, it.y)}
                  >
                    <span className="flex-1 min-w-0 truncate text-[11px] font-medium">{it.title || "Untitled"}</span>
                    {target != null && (
                      <span className="flex-shrink-0 text-[10px] font-medium tabular-nums">{target + 1}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {p.loaded.outline.truncated && (
            <p className="px-2.5 pt-2 text-xs font-medium text-fg-secondary">Some bookmarks are not shown (the outline is too large or damaged).</p>
          )}
        </>
      )}
    </section>
  );
}
