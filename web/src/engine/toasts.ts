/** Default lifetime of a status toast. */
export const TOAST_MS = 2600;
/** How long a leaving toast stays mounted for its exit; matches `--dur-exit` in styles.css. */
export const TOAST_EXIT_MS = 160;
/** Status toasts on screen at once; a toast with an action never counts against another's slot. */
export const MAX_TOASTS = 3;

export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

export interface ToastInput {
  readonly text: string;
  /** A way back (Undo). A toast that carries one is never replaced or evicted by a status toast. */
  readonly action?: ToastAction;
  readonly ms?: number;
  /** A later toast with the same key takes this one's slot instead of stacking. Status toasts key on their text. */
  readonly key?: string;
  /** Runs once if the toast times out unused: the moment its action stops being offered. */
  readonly onExpire?: () => void;
}

export interface Toast {
  readonly id: number;
  readonly key: string | null;
  readonly text: string;
  readonly action: ToastAction | null;
  readonly onExpire: (() => void) | null;
  /** Milliseconds left: of its lifetime while live, of its exit once `leaving`. */
  readonly remaining: number;
  readonly leaving: boolean;
}

export type ToastQueue = readonly Toast[];

const leave = (t: Toast): Toast => ({ ...t, leaving: true, remaining: TOAST_EXIT_MS });

const keyOf = (input: ToastInput): string | null => input.key ?? (input.action ? null : input.text);

/** The live toast a new one would update in place. A status toast never takes the slot of one that offers an action. */
function slotFor(queue: ToastQueue, input: ToastInput): Toast | undefined {
  const key = keyOf(input);
  return key === null ? undefined : queue.find((t) => !t.leaving && t.key === key && (input.action !== undefined || t.action === null));
}

/**
 * Adds a toast below the ones already showing. One with the same key takes that toast's slot and id, so it
 * updates in place; past `MAX_TOASTS` the oldest status toast leaves, and toasts that offer an action never do.
 */
export function pushToast(queue: ToastQueue, input: ToastInput, id: number): ToastQueue {
  const fresh: Toast = { id, key: keyOf(input), text: input.text, action: input.action ?? null, onExpire: input.onExpire ?? null, remaining: input.ms ?? TOAST_MS, leaving: false };
  const slot = slotFor(queue, input);
  if (slot) return queue.map((t) => (t === slot ? { ...fresh, id: slot.id } : t));
  const next = [...queue, fresh];
  const over = next.filter((t) => !t.leaving).length - MAX_TOASTS;
  const evicted = new Set(next.filter((t) => !t.leaving && t.action === null).slice(0, Math.max(0, over)));
  return next.map((t) => (evicted.has(t) ? leave(t) : t));
}

/** Starts a toast's exit without running `onExpire`; unknown or already leaving ids change nothing. */
export function dismissToast(queue: ToastQueue, id: number): ToastQueue {
  return queue.some((t) => t.id === id && !t.leaving) ? queue.map((t) => (t.id === id ? leave(t) : t)) : queue;
}

/**
 * Advances the queue by `ms`. Live toasts count down only while not `paused` and start leaving at zero; leaving
 * toasts always finish their exit. `expired` lists the toasts that just timed out, so their `onExpire` can run.
 */
export function elapseToasts(queue: ToastQueue, ms: number, paused: boolean): { readonly queue: ToastQueue; readonly expired: readonly Toast[] } {
  const expired: Toast[] = [];
  const next: Toast[] = [];
  for (const t of queue) {
    if (t.leaving) {
      if (t.remaining > ms) next.push({ ...t, remaining: t.remaining - ms });
    } else if (paused) next.push(t);
    else if (t.remaining > ms) next.push({ ...t, remaining: t.remaining - ms });
    else {
      expired.push(t);
      next.push(leave(t));
    }
  }
  return { queue: next, expired };
}

/** Milliseconds until the queue next changes by itself, or null when nothing is counting down. */
export function nextToastDeadline(queue: ToastQueue, paused: boolean): number | null {
  const ticking = queue.filter((t) => t.leaving || !paused).map((t) => t.remaining);
  return ticking.length === 0 ? null : Math.min(...ticking);
}

/**
 * The live toast queue behind `<Toaster>`: `show` and `dismiss` from anywhere, `pause` while the pointer rests on
 * a toast or the page is hidden. One timer runs to the next deadline, so an idle queue costs nothing.
 */
export class ToastStore {
  private queue: ToastQueue = [];
  private readonly listeners = new Set<() => void>();
  private readonly pauses = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last: number;
  private nextId = 1;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.last = now();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): ToastQueue => this.queue;

  /** Shows a toast and returns the id to `dismiss` it by (the id of the toast it updated in place, if any). */
  show(input: ToastInput): number {
    const queue = this.settled();
    const id = slotFor(queue, input)?.id ?? this.nextId++;
    this.commit(pushToast(queue, input, id));
    return id;
  }

  dismiss(id: number): void {
    this.commit(dismissToast(this.settled(), id));
  }

  /** Holds every countdown while any reason is set (`hover`, `focus`, `hidden`). */
  pause(reason: string, on: boolean): void {
    // Strict Mode can replay setup with unchanged visibility after cleanup stopped the timer.
    if (this.pauses.has(reason) === on) {
      if (this.timer !== null || nextToastDeadline(this.queue, this.pauses.size > 0) === null) return;
    }
    const queue = this.settled();
    if (on) this.pauses.add(reason);
    else this.pauses.delete(reason);
    this.commit(queue);
  }

  /** Stops the timer; the queue keeps its toasts for a later `show`, `dismiss` or `pause`. */
  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The queue brought up to the present: timed-out toasts are leaving and their `onExpire` has run. */
  private settled(): ToastQueue {
    const now = this.now();
    const { queue, expired } = elapseToasts(this.queue, Math.max(0, now - this.last), this.pauses.size > 0);
    this.last = now;
    for (const t of expired) t.onExpire?.();
    return queue;
  }

  private commit(next: ToastQueue): void {
    this.queue = next;
    if (this.timer !== null) clearTimeout(this.timer);
    const due = nextToastDeadline(next, this.pauses.size > 0);
    this.timer = due === null ? null : setTimeout(() => this.commit(this.settled()), due);
    for (const listener of this.listeners) listener();
  }
}
