import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "./nova/Icon";
import { Kbd } from "./nova/Kbd";
import { TEXT_FIELD } from "./nova/button-classes";
import { MENU_ROW, MENU_ROW_ACTIVE } from "./nova/menu-classes";
import { composing } from "../lib/keys";

export interface Command {
  id: string;
  title: string;
  /** Left out when the title says it all; the row then shows the title alone. */
  description?: string;
  icon: IconName;
  /** In lib/keys.ts format ("Mod+Shift+O"). */
  shortcut?: string;
  /** Missing when the command cannot run right now (no document, nothing selected). */
  run?: () => void;
  /** Listed only with an empty search ("browse") or only while searching ("search"). */
  when?: "browse" | "search";
  /** Running it searches for this instead of closing the palette. */
  search?: string;
}

/* Commands (design/STYLEGUIDE.md › Dialogs › Commands): Nova's dialog box
   without buttons, 560px, near the top. The search field, then menu rows
   (Nova › Callouts and menus): icon, title, the key caps at the right. */

/** MENU_ROW without its text colour: a row here is a div (`enabled:` never
 *  matches), its colour set per state below, so no two colours fight. */
const ROW = MENU_ROW.replace(" text-fg-secondary ", " ");

/** Mod+K: search tools and actions by name. */
export function CommandPalette(props: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? props.commands.filter((c) => c.when !== "browse" && (c.description ? `${c.title} ${c.description}` : c.title).toLowerCase().includes(q))
      : props.commands.filter((c) => c.when !== "search");
    // Only what can run now (Jasper, 2026-12-14: greyed-out rows were noise).
    return list.filter((c) => c.run);
  }, [props.commands, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = (c: Command | undefined) => {
    if (!c?.run) return;
    if (c.search != null) {
      setQuery(c.search);
      return;
    }
    props.onClose();
    c.run();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (composing(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(matches.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(matches[active]);
    } else if (e.key === "Escape" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) {
      e.preventDefault();
      props.onClose();
    }
  };

  return (
    <div
      className="modal-backdrop fixed inset-0 z-[60] flex justify-center items-start pt-20 bg-scrim"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div
        className="w-[560px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-112px)] rounded-lg bg-elevated border border-line p-3 flex flex-col gap-3"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onKey}
      >
        <div className="relative flex-shrink-0">
          <Icon
            name="search"
            className="absolute left-[7px] top-1/2 -translate-y-1/2 text-[16px] text-fg-tertiary pointer-events-none"
          />
          <input
            className={`query ${TEXT_FIELD} w-full pl-[30px]`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Commands"
            aria-label="Search commands"
            spellCheck={false}
            autoFocus
          />
        </div>
        <div className="-mx-1 min-h-0 overflow-y-auto flex flex-col" ref={listRef} role="listbox" aria-label="Commands">
          {matches.length === 0 && (
            <p className="h-7 px-2.5 flex items-center text-xs font-medium text-fg-secondary">No commands found</p>
          )}
          {matches.map((c, i) => {
            const on = i === active;
            return (
              <div
                key={c.id}
                data-index={i}
                role="option"
                aria-selected={i === active}
                aria-description={c.description || undefined}
                className={`${ROW} flex-shrink-0 ${on ? MENU_ROW_ACTIVE : "text-fg-secondary"}`}
                onMouseMove={() => setActive(i)}
                onClick={() => run(c)}
              >
                <Icon name={c.icon} className="text-[16px]" />
                {/* The description follows the title only while it fits on
                    the row's one line: a wrapped description falls to a
                    second line, which the row's height cuts off. */}
                <span className="flex-1 min-w-0 h-7 flex flex-wrap items-center content-start overflow-hidden gap-x-2">
                  <span className="h-7 leading-7 truncate max-w-full">{c.title}</span>
                  {c.description && (
                    <span className="h-7 leading-7 whitespace-nowrap text-[10px] font-medium text-fg-secondary" aria-hidden>
                      {c.description}
                    </span>
                  )}
                </span>
                {c.shortcut && <Kbd small shortcut={c.shortcut} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
