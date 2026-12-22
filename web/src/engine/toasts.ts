export const TOAST_MS = 2600;
export const TOAST_EXIT_MS = 160;
export const MAX_TOASTS = 3;

export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

export interface ToastInput {
  readonly text: string;
  readonly action?: ToastAction;
  readonly ms?: number;
  readonly key?: string;
  readonly onExpire?: () => void;
}

export interface Toast {
  readonly id: number;
  readonly key: string | null;
  readonly text: string;
  readonly action: ToastAction | null;
  readonly onExpire: (() => void) | null;
  readonly remaining: number;
  readonly leaving: boolean;
}

export type ToastQueue = readonly Toast[];

const leave = (t: Toast): Toast => ({ ...t, leaving: true, remaining: TOAST_EXIT_MS });

const keyOf = (input: ToastInput): string | null => input.key ?? (input.action ? null : input.text);

function slotFor(queue: ToastQueue, input: ToastInput): Toast | undefined {
  const key = keyOf(input);
  return key === null ? undefined : queue.find((t) => !t.leaving && t.key === key && (input.action !== undefined || t.action === null));
}

export function pushToast(queue: ToastQueue, input: ToastInput, id: number): ToastQueue {
  const fresh: Toast = { id, key: keyOf(input), text: input.text, action: input.action ?? null, onExpire: input.onExpire ?? null, remaining: input.ms ?? TOAST_MS, leaving: false };
  const slot = slotFor(queue, input);
  if (slot) return queue.map((t) => (t === slot ? { ...fresh, id: slot.id } : t));
  const next = [...queue, fresh];
  const over = next.filter((t) => !t.leaving).length - MAX_TOASTS;
  const evicted = new Set(next.filter((t) => !t.leaving && t.action === null).slice(0, Math.max(0, over)));
  return next.map((t) => (evicted.has(t) ? leave(t) : t));
}

export function dismissToast(queue: ToastQueue, id: number): ToastQueue {
  return queue.some((t) => t.id === id && !t.leaving) ? queue.map((t) => (t.id === id ? leave(t) : t)) : queue;
}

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

export function nextToastDeadline(queue: ToastQueue, paused: boolean): number | null {
  const ticking = queue.filter((t) => t.leaving || !paused).map((t) => t.remaining);
  return ticking.length === 0 ? null : Math.min(...ticking);
}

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

  show(input: ToastInput): number {
    const queue = this.settled();
    const id = slotFor(queue, input)?.id ?? this.nextId++;
    this.commit(pushToast(queue, input, id));
    return id;
  }

  dismiss(id: number): void {
    this.commit(dismissToast(this.settled(), id));
  }

  pause(reason: string, on: boolean): void {
    if (this.pauses.has(reason) === on) {
      if (this.timer !== null || nextToastDeadline(this.queue, this.pauses.size > 0) === null) return;
    }
    const queue = this.settled();
    if (on) this.pauses.add(reason);
    else this.pauses.delete(reason);
    this.commit(queue);
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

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
