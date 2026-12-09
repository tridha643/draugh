import { describe, expect, it } from "vitest";
import { applyWheel, IDENTITY, type Camera } from "./camera";
import { createFrameBatch, type FrameClock } from "./frameBatch";

/** A hand-stepped animation clock: `frame()` runs every callback queued since the last frame. */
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

  it("publishes 120 Hz trackpad wheel input once per 60 Hz frame with the fully folded camera", () => {
    const clock = manualClock();
    let camera: Camera = IDENTITY;
    const published: Camera[] = [];
    const batch = createFrameBatch(clock, () => published.push(camera));
    const events = [
      { deltaX: 3, deltaY: 8, deltaMode: 0, ctrlKey: false, metaKey: false, x: 400, y: 300 },
      { deltaX: 2, deltaY: 6, deltaMode: 0, ctrlKey: false, metaKey: false, x: 400, y: 300 },
      { deltaX: 0, deltaY: -4, deltaMode: 0, ctrlKey: true, metaKey: false, x: 400, y: 300 },
      { deltaX: 0, deltaY: -3, deltaMode: 0, ctrlKey: true, metaKey: false, x: 400, y: 300 },
    ];
    for (const [i, input] of events.entries()) {
      camera = applyWheel(camera, input);
      batch.schedule();
      if (i % 2 === 1) clock.frame();
    }
    const sequential = events.reduce(applyWheel, IDENTITY);
    expect(published).toHaveLength(2);
    expect(published[0]).toEqual(applyWheel(applyWheel(IDENTITY, events[0]!), events[1]!));
    expect(published[1]).toEqual(sequential);
  });
});

describe("drag pointermove batching", () => {
  it("a 240 Hz pointer paints a drag once per 60 Hz frame, at the newest sample", () => {
    const clock = manualClock();
    const painted: number[] = [];
    let latest = 0;
    const batch = createFrameBatch(clock, () => painted.push(latest));
    for (let sample = 1; sample <= 12; sample++) {
      latest = sample;
      batch.schedule();
      if (sample % 4 === 0) clock.frame();
    }
    expect(painted).toEqual([4, 8, 12]);
  });

  it("Escape mid-drag drops the queued paint so nothing lands after the revert", () => {
    const clock = manualClock();
    const painted: number[] = [];
    const batch = createFrameBatch(clock, () => painted.push(1));
    batch.schedule();
    batch.cancel();
    clock.frame();
    expect(painted).toEqual([]);
    expect(clock.pending()).toBe(0);
  });
});
