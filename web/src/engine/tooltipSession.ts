/**
 * One hover session for every chrome tooltip (dock, view controls, selection toolbar). The first tooltip waits
 * `delayMs` so a pointer passing over the chrome never pops one by accident. Once one has shown, the session is warm:
 * gliding to any other chrome button shows its tooltip at once with `instant` set (0ms delay, 0ms transition). The
 * warmth outlives a leave by `graceMs`, so the gap between two buttons, or between two toolbars, does not cool it.
 */

export interface TooltipTip {
  readonly id: string;
  readonly text: string;
  readonly shortcut?: string;
}

export interface ShownTooltip extends TooltipTip {
  /** Shown while the session was warm: render with no entrance transition. */
  readonly instant: boolean;
}

export interface TooltipTimers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

export interface TooltipSession {
  readonly current: () => ShownTooltip | null;
  readonly subscribe: (listener: () => void) => () => void;
  /** Snapshot for one button id: the shown tooltip when it belongs to `id`, else null. */
  readonly currentFor: (id: string) => ShownTooltip | null;
  /** Narrow subscription: fires only when `id` becomes active, updates, or stops being active. */
  readonly subscribeFor: (id: string, listener: () => void) => () => void;
  /** Pointer or focus arrived on the button that owns `tip`. */
  readonly enter: (tip: TooltipTip) => void;
  /** Pointer or focus left the button with this id; a stale leave for another id changes nothing. */
  readonly leave: (id: string) => void;
  /** A click or press: hide at once and cool the session, so the next hover waits again. */
  readonly dismiss: () => void;
}

export const TOOLTIP_DELAY_MS = 350;
export const TOOLTIP_GRACE_MS = 300;

const browserTimers: TooltipTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createTooltipSession(timers: TooltipTimers = browserTimers, delayMs = TOOLTIP_DELAY_MS, graceMs = TOOLTIP_GRACE_MS): TooltipSession {
  let shown: ShownTooltip | null = null;
  let pending: { readonly id: string; readonly handle: unknown } | null = null;
  let cooling: unknown = null;
  let warm = false;
  const listeners = new Set<() => void>();
  const byId = new Map<string, Set<() => void>>();

  const notifyId = (id: string | null): void => {
    if (id === null) return;
    const set = byId.get(id);
    if (!set) return;
    for (const listener of set) listener();
  };

  const show = (next: ShownTooltip | null): void => {
    if (shown === null && next === null) return;
    const prevId = shown?.id ?? null;
    const nextId = next?.id ?? null;
    shown = next;
    for (const listener of listeners) listener();
    if (prevId !== nextId) notifyId(prevId);
    notifyId(nextId);
  };
  const cancelPending = (): void => {
    if (pending) timers.clear(pending.handle);
    pending = null;
  };
  const cancelCooling = (): void => {
    if (cooling !== null) timers.clear(cooling);
    cooling = null;
  };

  return {
    current: () => shown,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    currentFor: (id) => (shown?.id === id ? shown : null),
    subscribeFor: (id, listener) => {
      let set = byId.get(id);
      if (!set) {
        set = new Set();
        byId.set(id, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) byId.delete(id);
      };
    },
    enter: (tip) => {
      cancelPending();
      cancelCooling();
      if (warm) {
        show({ ...tip, instant: true });
        return;
      }
      const handle = timers.set(() => {
        pending = null;
        warm = true;
        show({ ...tip, instant: false });
      }, delayMs);
      pending = { id: tip.id, handle };
    },
    leave: (id) => {
      if (pending?.id === id) cancelPending();
      if (shown?.id !== id) return;
      show(null);
      cancelCooling();
      cooling = timers.set(() => {
        cooling = null;
        warm = false;
      }, graceMs);
    },
    dismiss: () => {
      cancelPending();
      cancelCooling();
      warm = false;
      if (shown) show(null);
    },
  };
}
