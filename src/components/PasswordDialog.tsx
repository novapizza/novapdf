import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "./nova/Icon";
import { MessageBox } from "./nova/MessageBox";
import { ACCENT_BUTTON, BUTTON, TEXT_FIELD } from "./nova/button-classes";
import { useModalEsc } from "../hooks/use-modal-esc";

/** Asks for the password of a protected PDF. The password goes to Rust and is not kept here. */
export function PasswordDialog(props: {
  fileName: string;
  /** Why the last try failed ("Wrong password"), or null. */
  error: string | null;
  busy: boolean;
  /** Further files waiting for a password after this one. */
  waiting: number;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const errorId = useId();

  // A failed try, or the next file: start over with an empty box.
  useEffect(() => {
    setPassword("");
    input.current?.focus();
  }, [props.error, props.fileName]);

  useModalEsc(true, props.onCancel);

  const submit = () => {
    if (password && !props.busy) props.onSubmit(password);
  };

  return (
    // A click on the scrim does nothing: a stray click must not drop the file.
    <div className="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-scrim">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-[400px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-32px)] overflow-y-auto rounded-lg bg-elevated border border-line p-3"
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-2">
            <h2 id={titleId} className="text-sm font-semibold text-fg">
              Enter password
            </h2>
            <p className="text-xs text-fg-secondary">
              <strong className="font-medium text-fg break-all">{props.fileName}</strong> needs a password to open.
            </p>
          </div>
          <div className="relative">
            <input
              ref={input}
              className={`${TEXT_FIELD} w-full pr-8`}
              type={show ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-label="Password"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={props.error ? true : undefined}
              aria-describedby={props.error ? errorId : undefined}
              disabled={props.busy}
            />
            <button
              type="button"
              className="absolute right-1.5 top-1.5 w-5 h-5 inline-flex items-center justify-center rounded-md text-fg-secondary hover:text-fg"
              onClick={() => setShow(!show)}
              data-tip={show ? "Hide" : "Show"}
              aria-label={show ? "Hide password" : "Show password"}
              aria-pressed={show}
            >
              <Icon name={show ? "eye_off" : "eye"} className="text-[14px]" />
            </button>
          </div>
          {props.error && (
            <div id={errorId} role="alert">
              <MessageBox kind="error" message={props.error} />
            </div>
          )}
          <div className="flex items-center gap-3">
            {props.waiting > 0 && (
              <span className="text-[10px] font-medium text-fg-secondary">
                {props.waiting} more file{props.waiting === 1 ? "" : "s"} waiting
              </span>
            )}
            <div className="ml-auto flex gap-3">
              <button type="button" className={BUTTON} onClick={props.onCancel} disabled={props.busy}>
                Cancel
              </button>
              <button type="submit" className={ACCENT_BUTTON} disabled={!password || props.busy}>
                {props.busy && <Icon name="spinner" className="text-[16px] animate-spin" />}
                Open
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
