import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { DocInfo } from "../state/workspace";
import { type Tab, isDirty } from "../state/tabs";
import { Icon } from "./nova/Icon";
import { OnStrip } from "./nova/OnStrip";
import { TAB, TOOL_BUTTON } from "./nova/button-classes";
import { withKey } from "../lib/keys";

/* The tab bar (design/STYLEGUIDE.md › Tab bar, NovaPad's compact one): 41px
   on content, a tab per document, then New tab. Tabs scroll
   sideways when they overflow, with a shadow on each side that has tabs out
   of view. */

export function TabBar(props: {
  tabs: Tab[];
  activeId: string | null;
  docs: Map<number, DocInfo>;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  /** The Home page is on screen: its button has the on state, and the tab in
   *  front stays selected but loses its own. */
  homeShown: boolean;
  /** Which icon Home wears: the recent list or the open folder. */
  homeSource: "recent" | "folder";
  onHome: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const left = el.scrollLeft > 0;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setClipped((c) => (c.left === left && c.right === right ? c : { left, right }));
  }, []);
  // The strip and every tab: a tab can change width (unsaved dot, on screen)
  // while the strip, already at full width, does not.
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const tab of el.children) ro.observe(tab);
    return () => ro.disconnect();
  }, [props.tabs, measure]);
  /* Black on the dark theme's near-black barely shows, so dark takes the full
     scrim and light half of it. */
  const shadow = "pointer-events-none absolute top-1/2 -translate-y-1/2 h-7 w-4 from-scrim [html.light_&]:from-scrim/50 to-transparent";
  return (
    <div className="relative h-[41px] pb-px px-2.5 flex-shrink-0 flex items-center gap-2 bg-content edge-b">
      <button
        type="button"
        className={`home-button group/on relative w-7 h-7 inline-flex items-center justify-center rounded-md bg-elevated border border-line flex-shrink-0 hover:bg-elevated-hover hover:text-fg ${props.homeShown ? "text-fg" : "text-fg-secondary"}`}
        data-tip="Home"
        aria-label="Home"
        aria-pressed={props.homeShown}
        onClick={props.onHome}
      >
        <Icon name={props.homeSource === "folder" ? "home_folder" : "home_recent"} className="text-[16px]" />
        {props.homeShown && <OnStrip rounded="rounded-[5px]" />}
      </button>
      {props.tabs.length > 0 && (
        <div className="relative min-w-0 h-full flex">
          <div
            ref={strip}
            className="min-w-0 h-full flex items-center gap-2 overflow-x-auto"
            role="tablist"
            aria-label="Open documents"
            onScroll={measure}
          >
            {props.tabs.map((t) => (
              <DocTab
                key={t.id}
                tab={t}
                docs={props.docs}
                active={t.id === props.activeId}
                onScreen={t.id === props.activeId && !props.homeShown}
                onActivate={() => props.onActivate(t.id)}
                onClose={() => props.onClose(t.id)}
              />
            ))}
          </div>
          {clipped.left && <div className={`tabs-clip-left left-0 bg-linear-to-r ${shadow}`} aria-hidden />}
          {clipped.right && <div className={`tabs-clip-right right-0 bg-linear-to-l ${shadow}`} aria-hidden />}
        </div>
      )}
      <button type="button" className={TOOL_BUTTON} onClick={props.onNew} data-tip={withKey("Open", "Mod+O")} aria-label="Open in new tab">
        <Icon name="plus" className="text-[14px]" />
      </button>
    </div>
  );
}

/** A tab's widest: the first one ends where the sidebar does (Jasper, 2026-12-14).
 *  The sidebar's right edge is 10 + 236 = 246px in (DocumentView's SIDEBAR_W);
 *  the first tab starts after the bar's 10px padding, the 28px Home button
 *  and the 8px gap. */
const TAB_MAX_W = 246 - 10 - 28 - 8;

/** One tab. Middle-click closes it, like a browser tab. */
/** `active`: the document in front (aria-selected; the one the commands act
 *  on). `onScreen`: it is also what the window shows, not Home (the on strip). */
function DocTab(props: { tab: Tab; docs: Map<number, DocInfo>; active: boolean; onScreen: boolean; onActivate: () => void; onClose: () => void }) {
  const { tab, active, onScreen } = props;
  const files = new Set(tab.history.present.pages.map((p) => p.docId));
  files.delete(tab.docId);
  const merged = files.size;
  const dirty = isDirty(tab);
  /* Nothing to show at the end (not on screen, no unsaved dot): the name
     gets that room, and the × lays over its end under the pointer, so the
     tab keeps its width. */
  const idle = !onScreen && !dirty;
  /* A name too long for the tab fades out at the padding instead of ending in
     "…": the ellipsis goes after the last whole letter and leaves the rest of
     the room empty, so the right gap came out wider than the left. */
  const name = useRef<HTMLSpanElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = name.current!;
    const measure = () => setLong(el.scrollWidth > el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab.title]);
  return (
    <div
      className={`doc-tab${active ? " active" : ""} ${TAB} ${idle ? "pr-2.5" : "pr-1"} ${active ? "text-fg" : "text-fg-secondary"}`}
      style={{ maxWidth: TAB_MAX_W }}
      // The full name when the tab fades it out.
      data-tip={long ? tab.title : undefined}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={props.onActivate}
      onAuxClick={(e) => e.button === 1 && props.onClose()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && props.onActivate()}
    >
      {props.docs.get(tab.docId)?.protected && (
        <span className="inline-flex text-fg-tertiary" role="img" data-tip="Protected" aria-label="Protected">
          <Icon name="lock" className="text-[14px]" />
        </span>
      )}
      <span
        ref={name}
        className={`name min-w-0 overflow-hidden whitespace-nowrap ${long ? "[mask-image:linear-gradient(to_right,#000_calc(100%-20px),transparent)]" : ""}`}
      >
        {tab.title}
      </span>
      {merged > 0 && <span className="count text-[10px] font-medium text-fg-secondary">+{merged}</span>}
      <span
        className={`w-5 h-5 items-center justify-center ${
          idle
            ? "absolute right-1 top-1/2 -translate-y-1/2 hidden group-hover/on:flex bg-elevated-hover before:absolute before:right-full before:inset-y-0 before:w-3 before:bg-linear-to-l before:from-elevated-hover before:to-transparent"
            : "relative flex-shrink-0 flex"
        }`}
      >
        {dirty && <span className="w-1.5 h-1.5 rounded-full bg-fg-secondary group-hover/on:hidden" role="img" aria-label="Unsaved" />}
        <button
          type="button"
          // Its press area runs on to the tab's right edge and past its top and
          // bottom (the before: box): off the × to the right, the pointer leaves
          // the tab instead of crossing a strip of it, which flashed the name's
          // tooltip.
          className={`absolute inset-0 items-center justify-center rounded text-fg-secondary hover:text-fg hover:bg-toolbar-hover before:absolute before:-top-1 before:-bottom-1 before:left-0 before:-right-[5px] ${
            dirty ? "hidden group-hover/on:inline-flex" : "inline-flex"
          }`}
          data-tip="Close"
          aria-label={`Close ${tab.title}`}
          onClick={(e) => {
            e.stopPropagation();
            props.onClose();
          }}
        >
          <Icon name="close" className="text-[14px]" />
        </button>
      </span>
      {onScreen && <OnStrip rounded="rounded-[5px]" />}
    </div>
  );
}
