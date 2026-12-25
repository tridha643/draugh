import { describe, expect, it } from "vitest";
import { createFrameBatch, type FrameClock } from "./frameBatch";

function manualClock(): FrameClock & { readonly frame: () => void; readonly pending: () => number; readonly cancelled: number[] } {
  let next = 1;
  const queue = new Map<number, () => void>();
  const cancelled: number[] = [];
  return {
    request: (run) => {
      queue.set(next, run);
      return next++;
    },
    cancel: (handle) => {
      cancelled.push(handle);
      queue.delete(handle);
    },
    frame: () => {
      const due = [...queue.values()];
      queue.clear();
      for (const run of due) run();
    },
    pending: () => queue.size,
    cancelled,
  };
}

describe("createFrameBatch", () => {
  it("runs a burst of schedules once on the next frame", () => {
    const clock = manualClock();
    let runs = 0;
    const batch = createFrameBatch(clock, () => runs++);
    batch.schedule();
    batch.schedule();
    batch.schedule();
    expect(clock.pending()).toBe(1);
    expect(runs).toBe(0);
    clock.frame();
    expect(runs).toBe(1);
    clock.frame();
    expect(runs).toBe(1);
  });

  it("queues a fresh run for each later frame", () => {
    const clock = manualClock();
    let runs = 0;
    const batch = createFrameBatch(clock, () => runs++);
    batch.schedule();
    clock.frame();
    batch.schedule();
    expect(clock.pending()).toBe(1);
    clock.frame();
    expect(runs).toBe(2);
  });

  it("cancel drops a queued run and is a no-op when idle", () => {
    const clock = manualClock();
    let runs = 0;
    const batch = createFrameBatch(clock, () => runs++);
    batch.cancel();
    expect(clock.cancelled).toEqual([]);
    batch.schedule();
    batch.cancel();
    expect(clock.cancelled).toEqual([1]);
    clock.frame();
    expect(runs).toBe(0);
    batch.schedule();
    expect(clock.pending()).toBe(1);
  });
});
