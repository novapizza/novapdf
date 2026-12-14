import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "./nova/Dialog";
import { ACCENT_BUTTON, DANGER_BUTTON } from "./nova/button-classes";
import { APP_NAME } from "../lib/brand";

/* The unsaved-changes prompts (design/STYLEGUIDE.md › Dialogs › Unsaved
   changes): closing a tab, closing the window or quitting, and installing an
   update. This is where work gets lost, so nothing here discards by default:
   Esc and a click on the scrim keep editing, the box itself takes focus on
   open (Enter does nothing until a button has focus), and "Keep editing" is
   the accent button. */

export type UnsavedPrompt =
  | { kind: "close"; name: string }
  | { kind: "quit"; count: number }
  | { kind: "restart"; count: number };

const documents = (n: number) => (n === 1 ? "1 document has" : `${n} documents have`);

function texts(p: UnsavedPrompt): { title: string; body?: ReactNode; discard: string } {
  switch (p.kind) {
    case "close":
      return {
        title: `Close ${p.name} without saving?`,
        discard: "Close without saving",
      };
    case "quit":
      return { title: "Quit without saving?", body: `${documents(p.count)} unsaved changes.`, discard: "Quit without saving" };
    case "restart":
      return {
        title: "Restart without saving?",
        body: `${documents(p.count)} unsaved changes. ${APP_NAME} restarts to install the update.`,
        discard: "Restart without saving",
      };
  }
}

export function UnsavedDialog(props: { prompt: UnsavedPrompt; onAnswer: (discard: boolean) => void }) {
  const { title, body, discard } = texts(props.prompt);
  const mark = useRef<HTMLButtonElement>(null);
  const keep = useCallback(() => props.onAnswer(false), [props]);

  // Focus on open: the box itself (Nova › Dialogs), never the discard button.
  useEffect(() => {
    const box = mark.current?.closest<HTMLElement>('[role="dialog"]');
    if (!box) return;
    box.tabIndex = -1;
    box.style.outline = "none";
    box.focus();
  }, []);

  // The dialog has the keyboard to itself: no app or document shortcut (Enter,
  // Delete) reaches the window behind it. A focused button's Enter and Space,
  // and Tab, are default actions and still work; Esc is the Dialog's own.
  useEffect(() => {
    const swallow = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener("keydown", swallow, true);
    return () => window.removeEventListener("keydown", swallow, true);
  }, []);

  return (
    <Dialog
      title={title}
      body={body}
      onCancel={keep}
      buttons={
        <>
          <button type="button" className={DANGER_BUTTON} onClick={() => props.onAnswer(true)}>
            {discard}
          </button>
          <button ref={mark} type="button" className={ACCENT_BUTTON} onClick={keep}>
            Keep editing
          </button>
        </>
      }
    />
  );
}

/** The prompt to render and a function that shows it and resolves true when the
 *  user chose to discard. A second prompt while one is open answers the first
 *  "keep editing". */
export function useUnsavedPrompt(): [ReactNode, (p: UnsavedPrompt) => Promise<boolean>, boolean] {
  const [open, setOpen] = useState<{ prompt: UnsavedPrompt; resolve: (discard: boolean) => void } | null>(null);
  const current = useRef(open);
  current.current = open;

  const ask = useCallback(
    (prompt: UnsavedPrompt) =>
      new Promise<boolean>((resolve) => {
        current.current?.resolve(false);
        setOpen({ prompt, resolve });
      }),
    [],
  );

  const element = open ? (
    <UnsavedDialog
      prompt={open.prompt}
      onAnswer={(discard) => {
        open.resolve(discard);
        setOpen(null);
      }}
    />
  ) : null;
  return [element, ask, open !== null];
}
