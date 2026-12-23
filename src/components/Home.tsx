import { memo, useEffect, useRef, useState } from "react";
import { OnStrip } from "./nova/OnStrip";
import type { CoverRequest } from "../lib/api";
import { COVER_RANK, type Cover, type Rank, cachedCover, coverKey, requestCover } from "../lib/renderCache";
import { letGo, releaseNow, takeHold } from "../lib/coverHold";
import type { HomeItem, HomeView } from "../lib/types";
import { A4_RATIO, CardBody, edgeClass, renderWidth, useVisible } from "./PageGrid";
import { Icon, type IconName } from "./nova/Icon";
import { BUTTON } from "./nova/button-classes";
import { isWeb } from "../lib/platform";
import { Welcome } from "./Welcome";

/** Organize's default card width, for Home when none is passed. */
export const COVER_W = 170;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const SHOWN: Rank = () => COVER_RANK.shown;
const PRELOAD: Rank = () => COVER_RANK.preload;

const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

/** Page 1 is a plain cover; any other page is a flip, which keeps the file loaded. */
function coverRequest(item: HomeItem, width: number, pageIndex: number, hold = pageIndex > 0): CoverRequest {
  return { id: item.id, stamp: item.stamp, pageIndex, width: renderWidth(width), hold };
}

/** What the well shows: the page, the lock, the Word icon or the failed card. */
type Shown = { key: string; cover: Cover };

const FAILED: Cover = { failed: true };

const sameCover = (a: Cover, b: Cover) =>
  "url" in a ? "url" in b && a.url === b.url : !("url" in b) && ("locked" in a) === ("locked" in b) && ("word" in a) === ("word" in b);

/** Covers are drawn only near the screen (`useVisible`); an <img> that scrolled
 *  away stays mounted, as Organize's do. */
const HomeCard = memo(function HomeCard(p: { item: HomeItem; width: number; onOpen: (item: HomeItem) => void }) {
  const { item } = p;
  const [wellRef, visible] = useVisible<HTMLDivElement>();
  const [page, setPage] = useState(0);
  const height = Math.round(p.width * A4_RATIO);
  const req = coverRequest(item, p.width, page);
  const key = coverKey(req);
  const [first] = useState(() => cachedCover(req));
  const [shown, setShown] = useState<Shown | null>(first ? { key, cover: first } : null);
  const [pages, setPages] = useState<number | null>(first && "pages" in first ? first.pages : null);
  const hovered = useRef(false);
  const preloads = useRef<AbortController | null>(null);

  useEffect(() => {
    const hit = cachedCover(req);
    if (hit) {
      // Scrolling past a drawn card changes nothing: keep the state, skip the render.
      setShown((s) => (s?.key === key && sameCover(s.cover, hit) ? s : { key, cover: hit }));
      // The render may have finished while the card was off screen, its result dropped.
      if ("pages" in hit) setPages(hit.pages);
      return;
    }
    if (!visible) return;
    const ctrl = new AbortController();
    requestCover(req, ctrl.signal, SHOWN).then(
      (cover) => {
        if (ctrl.signal.aborted) return;
        setShown({ key, cover });
        if ("pages" in cover) setPages(cover.pages);
      },
      (e) => {
        if (!isAbort(e) && !ctrl.signal.aborted) setShown({ key, cover: FAILED });
      },
    );
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, visible]);

  // A flip shows a page drawn ahead: the pages either side of `at` render in the
  // background at preload rank, behind covers still missing on screen.
  const preload = (at: number) => {
    if (!pages) return;
    const ctrl = (preloads.current ??= new AbortController());
    for (const q of [at + 1, at - 1]) {
      if (q < 0 || q >= pages || cachedCover(coverRequest(item, p.width, q))) continue;
      requestCover(coverRequest(item, p.width, q, true), ctrl.signal, PRELOAD).catch(() => {});
    }
  };
  const stopPreloads = () => {
    preloads.current?.abort();
    preloads.current = null;
  };
  const multi = pages !== null && pages > 1;

  const enter = () => {
    takeHold(item.id);
    preload(page);
  };
  // The count can arrive after the pointer came in.
  useEffect(() => {
    if (multi && hovered.current) enter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multi]);
  useEffect(() => stopPreloads, []);

  const flip = (by: number) => {
    if (!multi) return;
    const to = Math.min(pages - 1, Math.max(0, page + by));
    if (to === page) return;
    setPage(to);
    takeHold(item.id);
    // Flipped by key with the pointer elsewhere: let go after the linger.
    if (!hovered.current) letGo(item.id);
    preload(to);
  };

  const current = shown?.key === key ? shown.cover : cachedCover(req);
  const failed = current !== undefined && "failed" in current;
  const locked = current !== undefined && "locked" in current;
  // A Word file on the recent list: no cover until it is opened (converted).
  const word = current !== undefined && "word" in current;
  const url = current && "url" in current ? current.url : undefined;
  const meta = locked || !pages ? null : page === 0 ? plural(pages, "page") : `${page + 1} / ${pages}`;

  return (
    <div
      role="listitem"
      className="group/card relative flex-shrink-0 rounded-lg bg-toolbar overflow-hidden"
      style={{ width: p.width }}
      onPointerEnter={() => {
        hovered.current = true;
        if (multi) enter();
      }}
      onPointerLeave={() => {
        hovered.current = false;
        stopPreloads();
        letGo(item.id);
      }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={item.fileName}
        aria-current={item.open || undefined}
        className="home-card block"
        onClick={() => p.onOpen(item)}
        onKeyDown={(e) => {
          if (e.key === "Enter") p.onOpen(item);
          else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            e.stopPropagation();
            flip(e.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <CardBody
          boxRef={wellRef}
          height={height}
          url={url}
          error={failed}
          extra={
            locked ? <WellIcon icon="lock" label="Protected" /> : word ? <WellIcon icon="file_text" label="Word file" /> : undefined
          }
          title={item.fileName}
          meta={meta}
        />
      </div>
      {multi && !locked && (
        // Over the well, beside the card body: an arrow press never opens the file.
        <div className="absolute inset-x-0 top-0 pointer-events-none" style={{ height }}>
          <Arrow side="left" disabled={page === 0} onClick={() => flip(-1)} />
          <Arrow side="right" disabled={page === pages - 1} onClick={() => flip(1)} />
        </div>
      )}
      <span className={`absolute inset-0 z-[1] rounded-lg pointer-events-none ${edgeClass(false, false)}`} />
      {/* A file open in a tab gets the on strip along its bottom edge, like a toggle
          or the tab itself (Jasper, 2026-12-14). */}
      {item.open && (
        <span className="absolute inset-0 z-[1] pointer-events-none">
          <OnStrip rounded="rounded-[7px]" />
        </span>
      )}
    </div>
  );
});

function WellIcon(p: { icon: IconName; label: string }) {
  return (
    <span className="absolute inset-0 flex items-center justify-center" role="img" aria-label={p.label} data-tip={p.label}>
      <Icon name={p.icon} className="text-[20px] text-fg-tertiary" />
    </span>
  );
}

/** One of the card's hover buttons (like Organize's check). */
function Arrow(p: { side: "left" | "right"; disabled: boolean; onClick: () => void }) {
  const left = p.side === "left";
  return (
    <button
      type="button"
      aria-label={left ? "Previous page" : "Next page"}
      tabIndex={-1}
      disabled={p.disabled}
      className={`absolute top-1/2 -translate-y-1/2 ${left ? "left-2" : "right-2"} z-[2] w-6 h-6 rounded-full bg-toolbar border border-line-strong inline-flex items-center justify-center pointer-events-auto text-fg-secondary enabled:hover:text-fg disabled:text-fg-disabled invisible group-hover/card:visible`}
      onClick={(e) => {
        e.stopPropagation();
        p.onClick();
      }}
    >
      <Icon name={left ? "chevron_left" : "chevron_right"} className="text-[14px]" />
    </button>
  );
}

/** Lumia's empty state: the icon over a Caption line. */
function Empty(p: { icon: IconName; text: string; children?: React.ReactNode }) {
  return (
    <div className="home home-empty h-full flex flex-col items-center justify-center bg-content text-center">
      <div className="flex mb-2">
        <Icon name={p.icon} className="text-[24px] text-fg-tertiary" />
      </div>
      <p className="text-xs font-medium text-fg-secondary">{p.text}</p>
      {p.children}
    </div>
  );
}

/** The Meta rank under the Caption line. */
const NOTE = "mt-1 text-[10px] font-medium text-fg-secondary";

/** The recent files or a folder's PDFs as cards with their first page. */
export function Home(props: {
  view: HomeView | null;
  width?: number;
  onOpen: (item: HomeItem) => void;
  onChooseFolder: () => void;
  /** The web version: lets the browser read Home's folder again. */
  onAllow?: () => void;
  /** Open PDF, for the web version's first visit (Welcome). */
  onOpenFile?: () => void;
}) {
  // Home hid: the flipped file goes at once, not after the linger.
  useEffect(() => () => releaseNow(), []);

  const { view } = props;
  if (!view) return null;
  if (view.source === "folder" && view.state === "missing") {
    return (
      <Empty icon="home_folder" text="Can't find this folder">
        {view.folderName && <p className={NOTE}>{view.folderName}</p>}
        <button type="button" className={`${BUTTON} mt-2`} onClick={props.onChooseFolder}>
          Choose folder…
        </button>
      </Empty>
    );
  }
  if (view.source === "folder" && view.state === "ask") {
    return (
      <Empty icon="home_folder" text="Allow access to this folder">
        {view.folderName && <p className={NOTE}>{view.folderName}</p>}
        <button type="button" className={`${BUTTON} mt-2`} onClick={props.onAllow}>
          Allow access
        </button>
      </Empty>
    );
  }
  // The web version with no recent files: a visitor, most likely new, gets the welcome.
  if (isWeb() && view.source === "recent" && view.items.length === 0) {
    return <Welcome onOpen={() => props.onOpenFile?.()} />;
  }
  if (view.source === "recent" && view.state === "off") {
    return (
      <Empty icon="home_recent" text="No recent files">
        <p className={NOTE}>Recent files are off in Settings</p>
      </Empty>
    );
  }
  if (view.items.length === 0) {
    return view.source === "folder" ? (
      <Empty icon="home_folder" text="No PDFs in this folder" />
    ) : (
      <Empty icon="home_recent" text="No recent files" />
    );
  }
  return (
    <div
      className="home h-full overflow-y-auto bg-content p-5 flex flex-wrap content-start items-start gap-3"
      role="list"
      aria-label="Home"
    >
      {view.items.map((item) => (
        <HomeCard key={`${item.id}:${item.stamp}`} item={item} width={props.width ?? COVER_W} onOpen={props.onOpen} />
      ))}
    </div>
  );
}
