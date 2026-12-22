import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { EXIT_MS } from "../components/motion";
import { dismissToast, elapseToasts, MAX_TOASTS, nextToastDeadline, pushToast, TOAST_EXIT_MS, TOAST_MS, ToastStore, type ToastQueue } from "./toasts";

const undo = { label: "Undo", run: () => undefined };
const live = (q: ToastQueue): string[] => q.filter((t) => !t.leaving).map((t) => t.text);

describe("toast queue", () => {
  it("stacks new toasts below the ones already showing", () => {
    const q = pushToast(pushToast([], { text: "Tidied into tree" }, 1), { text: "Pasted Plan" }, 2);
    expect(live(q)).toEqual(["Tidied into tree", "Pasted Plan"]);
    expect(q.map((t) => t.remaining)).toEqual([TOAST_MS, TOAST_MS]);
  });

  it("never lets a status toast overwrite or evict an Undo toast", () => {
    let q = pushToast([], { text: "Deleted 2 cards", action: undo, ms: 5000 }, 1);
    for (let i = 0; i < 6; i++) q = pushToast(q, { text: `Status ${i}` }, 10 + i);
    expect(live(q)).toContain("Deleted 2 cards");
    expect(q.find((t) => t.id === 1)?.action).toBe(undo);
    expect(live(q)).toHaveLength(MAX_TOASTS);
    expect(live(q).slice(-2)).toEqual(["Status 4", "Status 5"]);
  });

  it("keeps every Undo toast, even past the visible cap", () => {
    let q: ToastQueue = [];
    for (let i = 0; i < MAX_TOASTS + 2; i++) q = pushToast(q, { text: `Deleted “Board ${i}”`, action: undo, key: `delete:${i}` }, i + 1);
    expect(live(q)).toHaveLength(MAX_TOASTS + 2);
  });

  it("updates a repeated status toast in place instead of stacking a copy", () => {
    const first = elapseToasts(pushToast([], { text: "Tool lock on" }, 1), 2000, false).queue;
    const again = pushToast(first, { text: "Tool lock on" }, 2);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: 1, remaining: TOAST_MS });
  });

  it("replaces a keyed toast in its slot and keeps its id", () => {
    const q = pushToast(pushToast([], { text: "Deleted 1 card", action: undo, key: "card-delete" }, 1), { text: "Saved" }, 2);
    const next = pushToast(q, { text: "Deleted 3 cards", action: undo, key: "card-delete", ms: 5000 }, 3);
    expect(next.map((t) => [t.id, t.text])).toEqual([
      [1, "Deleted 3 cards"],
      [2, "Saved"],
    ]);
    expect(next[0]?.remaining).toBe(5000);
  });

  it("does not let a status toast take a keyed Undo toast's slot", () => {
    const q = pushToast([], { text: "Deleted 1 card", action: undo, key: "card-delete" }, 1);
    const next = pushToast(q, { text: "Card delete synced", key: "card-delete" }, 2);
    expect(next.map((t) => t.text)).toEqual(["Deleted 1 card", "Card delete synced"]);
    expect(next[0]?.action).toBe(undo);
  });

  it("counts live toasts down, plays their exit, then drops them", () => {
    const q = pushToast([], { text: "Saved", ms: 1000 }, 1);
    const mid = elapseToasts(q, 400, false);
    expect(mid.queue[0]).toMatchObject({ remaining: 600, leaving: false });
    expect(mid.expired).toEqual([]);
    const out = elapseToasts(mid.queue, 600, false);
    expect(out.queue[0]).toMatchObject({ leaving: true, remaining: TOAST_EXIT_MS });
    expect(out.expired.map((t) => t.id)).toEqual([1]);
    const partway = elapseToasts(out.queue, TOAST_EXIT_MS - 1, false);
    expect(partway.queue).toHaveLength(1);
    expect(partway.expired).toEqual([]);
    expect(elapseToasts(partway.queue, 1, false).queue).toEqual([]);
  });

  it("holds live countdowns while paused but still finishes exits", () => {
    const q = dismissToast(pushToast(pushToast([], { text: "Saved", ms: 1000 }, 1), { text: "Gone" }, 2), 2);
    const held = elapseToasts(q, 60_000, true);
    expect(held.queue).toEqual([q[0]]);
    expect(held.expired).toEqual([]);
    expect(nextToastDeadline(q, true)).toBe(TOAST_EXIT_MS);
    expect(nextToastDeadline(held.queue, true)).toBeNull();
    expect(nextToastDeadline(held.queue, false)).toBe(1000);
    expect(nextToastDeadline([], false)).toBeNull();
  });

  it("dismisses silently and ignores unknown or already leaving toasts", () => {
    const q = pushToast([], { text: "Deleted 1 card", action: undo }, 1);
    const gone = dismissToast(q, 1);
    expect(gone[0]?.leaving).toBe(true);
    expect(dismissToast(gone, 1)).toBe(gone);
    expect(dismissToast(q, 99)).toBe(q);
    expect(pushToast(gone, { text: "Deleted 1 card", action: undo }, 2).filter((t) => !t.leaving)).toHaveLength(1);
  });
});

describe("ToastStore", () => {
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    vi.useFakeTimers();
    const store = new ToastStore(() => Date.now());
    const seen: string[][] = [];
    const stop = store.subscribe(() => seen.push(live(store.snapshot())));
    return { store, seen, stop };
  };

  it("expires a toast on its own timer, runs onExpire once, and removes it after the exit", () => {
    const { store } = setup();
    const expired: string[] = [];
    store.show({ text: "Deleted 1 card", action: undo, ms: 5000, onExpire: () => expired.push("card") });
    vi.advanceTimersByTime(4999);
    expect(expired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(expired).toEqual(["card"]);
    expect(store.snapshot()[0]?.leaving).toBe(true);
    vi.advanceTimersByTime(TOAST_EXIT_MS);
    expect(store.snapshot()).toEqual([]);
    vi.advanceTimersByTime(60_000);
    expect(expired).toEqual(["card"]);
  });

  it("pauses on hover or a hidden page and resumes with the time that was left", () => {
    const { store } = setup();
    const expired: string[] = [];
    store.show({ text: "Deleted 1 card", action: undo, ms: 5000, onExpire: () => expired.push("card") });
    vi.advanceTimersByTime(3000);
    store.pause("hover", true);
    store.pause("hidden", true);
    vi.advanceTimersByTime(60_000);
    store.pause("hover", false);
    vi.advanceTimersByTime(60_000);
    expect(live(store.snapshot())).toEqual(["Deleted 1 card"]);
    store.pause("hidden", false);
    vi.advanceTimersByTime(1999);
    expect(expired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(expired).toEqual(["card"]);
  });

  it("does not run onExpire for a dismissed toast or one replaced in its slot", () => {
    const { store } = setup();
    const expired: string[] = [];
    const id = store.show({ text: "Deleted 1 card", action: undo, key: "card-delete", ms: 5000, onExpire: () => expired.push("first") });
    expect(store.show({ text: "Deleted 2 cards", action: undo, key: "card-delete", ms: 5000, onExpire: () => expired.push("second") })).toBe(id);
    store.dismiss(id);
    vi.advanceTimersByTime(60_000);
    expect(expired).toEqual([]);
    expect(store.snapshot()).toEqual([]);
  });

  it("tells subscribers what is showing after each change, until they unsubscribe", () => {
    const { store, seen, stop } = setup();
    store.show({ text: "Saved", ms: 1000 });
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([["Saved"], []]);
    stop();
    store.show({ text: "Later" });
    expect(seen).toEqual([["Saved"], []]);
    expect(live(store.snapshot())).toEqual(["Later"]);
  });

  it("keeps a status toast from clobbering an Undo toast end to end", () => {
    const { store, seen } = setup();
    store.show({ text: "Deleted 1 card", action: undo, key: "card-delete", ms: 5000 });
    store.show({ text: "Tool lock on" });
    store.show({ text: "Tool lock off" });
    expect(seen.at(-1)).toEqual(["Deleted 1 card", "Tool lock on", "Tool lock off"]);
    vi.advanceTimersByTime(TOAST_MS);
    expect(live(store.snapshot())).toEqual(["Deleted 1 card"]);
    store.dispose();
    vi.advanceTimersByTime(60_000);
    expect(live(store.snapshot())).toEqual(["Deleted 1 card"]);
  });
});

it("keeps toasts and panels mounted until their CSS exit ends", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const cssExitMs = Number(/--dur-exit: (\d+)ms;/.exec(css)?.[1]);
  expect(Math.min(TOAST_EXIT_MS, EXIT_MS)).toBeGreaterThanOrEqual(cssExitMs);
});
