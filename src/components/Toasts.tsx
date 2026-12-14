import type { ReactNode } from "react";
import { ToastBox, ToastSlot, useLeaving } from "./nova/Toast";
import { useToast } from "../lib/nova/toast";

/** The main window's toasts (Nova › Toasts): the kit's ToastHost, with the `toast`
 *  class and the kind on each toast for the tests. Centred 8px under the lowest
 *  docked bar, `top` px down: the tab bar's bottom (94px) normally, the top bar's
 *  (53px) while Settings hides the tab bar (Jasper, 2026-12-14). First `children`
 *  (the update toast), then the one current toast (lib/nova/toast.ts), 8px apart. */
export function Toasts({ children, top = 94 }: { children?: ReactNode; top?: number }) {
  const { shown: t, leaving } = useLeaving(useToast(), (x) => x.id);
  return (
    <div className="toast-host fixed inset-x-0 z-[80] pt-2 pb-3 overflow-hidden flex flex-col items-center gap-2 pointer-events-none" style={{ top }}>
      {children}
      {t && (
        <ToastSlot key={t.id} leaving={leaving}>
          <div className={`toast ${t.kind}`}>
            <ToastBox
              kind={t.kind}
              icon={t.icon}
              message={t.message}
              detail={t.detail}
              action={t.action}
              onClose={t.onClose}
              closeLabel={t.closeLabel}
              closeAria={t.closeAria}
            />
          </div>
        </ToastSlot>
      )}
    </div>
  );
}
