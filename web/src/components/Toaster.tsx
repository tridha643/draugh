import { useEffect, useSyncExternalStore, type CSSProperties, type ReactElement } from "react";
import type { ToastStore } from "../engine/toasts";

/**
 * The toast stack at the top of the board: newest at the bottom, so a toast you are reaching for never moves when
 * another arrives. Countdowns hold while the pointer or keyboard focus is on a toast and while the page is hidden.
 */
export function Toaster({ store }: { readonly store: ToastStore }): ReactElement {
  const queue = useSyncExternalStore(store.subscribe, store.snapshot);

  useEffect(() => {
    const onVisibility = (): void => store.pause("hidden", document.hidden);
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      store.dispose();
    };
  }, [store]);

  let row = 0;
  return (
    <div
      className="toaster"
      role="region"
      aria-label="Notifications"
      onPointerEnter={() => store.pause("hover", true)}
      onPointerLeave={() => store.pause("hover", false)}
      onFocus={() => store.pause("focus", true)}
      onBlur={() => store.pause("focus", false)}
    >
      {queue.map((toast) => {
        // A leaving toast fades where it stood while the ones below slide up into its row.
        const at = toast.leaving ? row : row++;
        return (
          <div key={toast.id} className="toast" role="status" data-leaving={toast.leaving || undefined} style={{ "--row": at } as CSSProperties}>
            <span className="toast__text">{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                className="toast__action"
                disabled={toast.leaving}
                onClick={() => {
                  store.dismiss(toast.id);
                  toast.action?.run();
                }}
              >
                {toast.action.label}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
