import { useEffect, useState } from "react";
import { errorMessage } from "../lib/api";
import {
  dropWatermarkScan,
  ensureWatermarkScan,
  pendingCount,
  pendingWatermarks,
  scanWatermarks,
  useWatermarkScans,
  viewScans,
  type Pending,
  type ScanResult,
  type ScanView,
} from "../lib/watermarkScan";
import type { DocInfo, PageItem } from "../state/workspace";
import { Icon } from "./nova/Icon";
import { MessageBox } from "./nova/MessageBox";
import { BARE_ICON_BUTTON, BUTTON, ICON_BUTTON } from "./nova/button-classes";
import { useModalEsc } from "../hooks/use-modal-esc";
import { composing } from "../lib/keys";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What was found, by kind, leaving out kinds with none: "3 tagged, 1 comment". */
const breakdown = (p: Pending) =>
  [
    p.tagged ? `${p.tagged} tagged` : "",
    p.annots ? plural(p.annots, "comment") : "",
    p.large ? `${p.large} in large text` : "",
    p.text ? `${p.text} with matching text` : "",
  ]
    .filter(Boolean)
    .join(", ");


/** The Watermark dialog's status row: watermarks other tools left in the documents
 *  (tagged text, watermark comments, large untagged text that repeats across pages,
 *  and text matching a phrase), found when the dialog opens and removed as page
 *  edits. One message box with its actions inside; "Find by text" turns it into the
 *  search field. Without a phrase it shows the scan the Watermark button's dot uses,
 *  so opening the dialog doesn't scan again. */
export function FileWatermarks(props: {
  docs: DocInfo[];
  /** The workspace's pages: what is found counts only where they still hold it. */
  pages: PageItem[];
  initialText: string;
  onRemove: (results: ScanResult[]) => void;
}) {
  const [text, setText] = useState(props.initialText);
  /** The phrase the shown result is for. */
  const [query, setQuery] = useState(props.initialText.trim());
  /** The search field is open in place of the status. */
  const [finding, setFinding] = useState(false);
  const [local, setLocal] = useState<ScanView>({ status: "scanning" });
  const [again, setAgain] = useState(0);
  const [removed, setRemoved] = useState<number | null>(null);
  const shared = useWatermarkScans();
  const docIds = props.docs.map((d) => d.docId);

  // The plain scan: usually done in the background already.
  useEffect(() => {
    if (!query) for (const d of props.docs) ensureWatermarkScan(d.docId, d.pages.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, again]);

  // A phrase: its own scan, dropped when the phrase changes or the dialog closes.
  useEffect(() => {
    if (!query) return;
    const ctl = new AbortController();
    setLocal({ status: "scanning" });
    (async () => {
      try {
        const results: ScanResult[] = [];
        for (const d of props.docs) {
          const scan = await scanWatermarks(d.docId, d.pages.length, query, ctl.signal);
          if (!scan) return;
          results.push({ docId: d.docId, scan });
        }
        setLocal({ status: "done", results });
      } catch (e) {
        if (!ctl.signal.aborted) setLocal({ status: "error", error: errorMessage(e) });
      }
    })();
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, again]);

  const view = query ? local : viewScans(shared, docIds);
  const results = view.status === "done" ? view.results : [];
  const pending = pendingWatermarks(results, props.pages);
  const found = pendingCount(pending);

  /** Shows the result for `q`: a new phrase scans, the same one scans again only
   *  after an error. */
  const run = (q: string) => {
    setFinding(false);
    setText(q);
    if (q !== query) {
      setRemoved(null);
      setQuery(q);
      return;
    }
    if (view.status !== "error") return;
    if (!query) for (const id of docIds) if (shared.get(id)?.status === "error") dropWatermarkScan(id);
    setAgain((n) => n + 1);
  };
  const closeFind = () => {
    setFinding(false);
    setText(query);
  };
  // Esc closes the search field first, then the dialog.
  useModalEsc(finding, closeFind);

  const findButton = (
    <button type="button" className={BUTTON} onClick={() => setFinding(true)}>
      <Icon name="search" className="text-[16px]" />
      Find by text
    </button>
  );
  const findIcon = (
    <button type="button" className={ICON_BUTTON} onClick={() => setFinding(true)} data-tip="Find by text" aria-label="Find by text">
      <Icon name="search" className="text-[16px]" />
    </button>
  );
  // Every state keeps one height: two lines of text, or a 32px button, in py-2.
  const box = "min-h-[52px]";

  return (
    <section aria-label="Watermarks from other apps" className="flex flex-col">
      {finding ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-elevated p-2">
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0 h-8 flex items-center rounded-lg bg-elevated border border-line has-[input:focus]:border-accent">
              <Icon name="search" className="ml-[7px] -mr-[3px] text-[16px] text-fg-secondary" />
              <input
                className="flex-1 min-w-0 h-full px-2.5 bg-transparent text-xs font-medium text-fg placeholder:text-fg-tertiary outline-none focus-visible:outline-none"
                value={text}
                maxLength={500}
                placeholder="Text to find"
                aria-label="Text to find"
                autoFocus
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => !composing(e) && e.key === "Enter" && run(text.trim())}
              />
              {text && (
                <button
                  type="button"
                  className="mr-1 w-5 h-5 inline-flex items-center justify-center rounded-md text-fg-secondary hover:text-fg"
                  onClick={() => setText("")}
                  data-tip="Clear"
                  aria-label="Clear text to find"
                >
                  <Icon name="close" className="text-[14px]" />
                </button>
              )}
            </div>
            <button type="button" className={BUTTON} onClick={() => run(text.trim())}>
              Find
            </button>
            <button type="button" className={BARE_ICON_BUTTON} onClick={closeFind} data-tip="Close" aria-label="Close find">
              <Icon name="close" className="text-[16px]" />
            </button>
          </div>
          <p className="px-0.5 text-[10px] leading-[14px] font-medium text-fg-secondary">
            Removes only rotated or see-through text, so body text stays.
          </p>
        </div>
      ) : view.status === "scanning" ? (
        <MessageBox
          kind="progress"
          className={box}
          message={query ? `Looking for “${query}”…` : "Looking for other watermarks…"}
        />
      ) : view.status === "error" ? (
        <MessageBox
          kind="error"
          className={box}
          message="Couldn't look for watermarks"
          detail={view.error}
          actions={
            <>
              {findIcon}
              <button type="button" className={BUTTON} onClick={() => run(query)}>
                Try again
              </button>
            </>
          }
        />
      ) : found > 0 ? (
        <MessageBox
          kind="info"
          className={box}
          icon={<span aria-hidden="true" className="mx-1 w-1.5 h-1.5 rounded-full bg-accent flex-shrink-0" />}
          message={`${plural(found, "watermark")} from other apps`}
          detail={`${breakdown(pending)} (${plural(pending.pages, "page")})`}
          actions={
            <>
              {findIcon}
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  setRemoved(found);
                  props.onRemove(results);
                }}
              >
                Remove {found}
              </button>
            </>
          }
        />
      ) : removed !== null ? (
        <MessageBox
          kind="success"
          className={box}
          message={`Removed ${plural(removed, "watermark")} from other apps`}
          actions={findButton}
        />
      ) : (
        <MessageBox
          kind="plain"
          className={box}
          message={query ? `No watermarks found for “${query}”` : "No other watermarks in this file"}
          actions={findButton}
        />
      )}
    </section>
  );
}
