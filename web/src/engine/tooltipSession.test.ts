import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTooltipSession, TOOLTIP_DELAY_MS, TOOLTIP_GRACE_MS, type TooltipSession } from "./tooltipSession";

const zoomIn = { id: "zoom-in", text: "Zoom in", shortcut: "⌘+" };
const pen = { id: "pen", text: "Pen", shortcut: "P" };
const arrow = { id: "arrow", text: "Arrow", shortcut: "A" };

describe("tooltip hover session", () => {
  let session: TooltipSession;
  beforeEach(() => {
    vi.useFakeTimers();
    session = createTooltipSession();
  });
  afterEach(() => vi.useRealTimers());

  it("waits out the delay before the first tooltip, which animates in", () => {
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS - 1);
    expect(session.current()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(session.current()).toEqual({ ...pen, instant: false });
  });

  it("never shows a tooltip for a pointer that only passed over the button", () => {
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS / 2);
    session.leave("pen");
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS * 4);
    expect(session.current()).toBeNull();
  });

  it("switches instantly when gliding to an adjacent button", () => {
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    session.leave("pen");
    expect(session.current()).toBeNull();
    session.enter(arrow);
    expect(session.current()).toEqual({ ...arrow, instant: true });
  });

  it("stays warm across the gap between two toolbars, then cools after the grace window", () => {
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    session.leave("pen");
    vi.advanceTimersByTime(TOOLTIP_GRACE_MS - 1);
    session.enter(zoomIn);
    expect(session.current()?.instant).toBe(true);

    session.leave("zoom-in");
    vi.advanceTimersByTime(TOOLTIP_GRACE_MS);
    session.enter(pen);
    expect(session.current()).toBeNull();
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(session.current()).toEqual({ ...pen, instant: false });
  });

  it("re-entering inside the grace window cancels the cooldown", () => {
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    session.leave("pen");
    vi.advanceTimersByTime(TOOLTIP_GRACE_MS / 2);
    session.enter(arrow);
    vi.advanceTimersByTime(TOOLTIP_GRACE_MS * 2);
    session.leave("arrow");
    session.enter(pen);
    expect(session.current()).toEqual({ ...pen, instant: true });
  });

  it("ignores a stale leave from a button that is not the one showing", () => {
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    session.enter(arrow);
    session.leave("pen");
    expect(session.current()).toEqual({ ...arrow, instant: true });
  });

  it("a stale leave does not cancel another button's pending tooltip", () => {
    session.enter(arrow);
    session.leave("pen");
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(session.current()?.id).toBe("arrow");
  });

  it("dismiss hides at once and cools the session so the next hover waits again", () => {
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    session.dismiss();
    expect(session.current()).toBeNull();
    session.enter(arrow);
    expect(session.current()).toBeNull();
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(session.current()).toEqual({ ...arrow, instant: false });
  });

  it("dismiss cancels a pending tooltip", () => {
    session.enter(pen);
    session.dismiss();
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(session.current()).toBeNull();
  });

  it("notifies subscribers on show and hide, and stops after unsubscribe", () => {
    const seen: (string | null)[] = [];
    const off = session.subscribe(() => seen.push(session.current()?.id ?? null));
    session.enter(pen);
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    session.leave("pen");
    off();
    session.enter(arrow);
    expect(seen).toEqual(["pen", null]);
  });

  it("uses injected timers and durations", () => {
    const queue: { run: () => void; ms: number }[] = [];
    const custom = createTooltipSession({ set: (run, ms) => queue.push({ run, ms }), clear: () => undefined }, 10, 20);
    custom.enter(pen);
    expect(queue.map((t) => t.ms)).toEqual([10]);
    queue[0]!.run();
    custom.leave("pen");
    expect(queue.map((t) => t.ms)).toEqual([10, 20]);
  });

  it("subscribeFor notifies only the affected button ids rather than broadcasting to every subscriber", () => {
    const counts = new Map<string, number>();
    const ids = Array.from({ length: 20 }, (_, i) => `btn-${i}`);
    const unsubs = ids.map((id) =>
      session.subscribeFor(id, () => {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }),
    );

    session.enter({ id: "btn-0", text: "Button 0" });
    vi.advanceTimersByTime(TOOLTIP_DELAY_MS);
    expect(session.currentFor("btn-0")?.text).toBe("Button 0");
    expect(session.currentFor("btn-1")).toBeNull();
    expect(counts.get("btn-0")).toBe(1);
    expect(counts.size).toBe(1);

    counts.clear();
    session.enter({ id: "btn-1", text: "Button 1" });
    expect(session.currentFor("btn-0")).toBeNull();
    expect(session.currentFor("btn-1")?.text).toBe("Button 1");
    expect(counts.get("btn-0")).toBe(1);
    expect(counts.get("btn-1")).toBe(1);
    expect(counts.size).toBe(2);

    counts.clear();
    session.leave("btn-1");
    expect(counts.get("btn-1")).toBe(1);
    expect(counts.size).toBe(1);

    for (const off of unsubs) off();
  });
});
