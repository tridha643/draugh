/**
 * Runs the real `createFrameBatch` (`web/src/engine/frameBatch.ts`), which folds a burst of pointer or wheel events
 * into one run per animation frame. The browser clock is a fake that keeps every queued callback, so a frame can
 * arrive between any two calls. Each call runs without yielding, so it is one step.
 *
 * Left out: what `run` draws.
 */
import { createFrameBatch } from "../web/src/engine/frameBatch.ts";

let queued: { handle: number; run: () => void }[] = [];
let nextHandle = 1;
let seen = 0;
let drawn = 0;
let cancelled = false;

const batch = createFrameBatch(
  {
    request: (run) => {
      const handle = nextHandle;
      nextHandle = nextHandle === 1 ? 2 : 1;
      queued = [...queued, { handle, run }];
      return handle;
    },
    cancel: (handle) => {
      queued = queued.filter((frame) => frame.handle !== handle);
    },
  },
  () => {
    drawn = seen;
  },
);

export const inputArrives = () => {
  if (seen === 3) return;
  seen += 1;
  cancelled = false;
  batch.schedule();
};

export const frameRuns = () => {
  const frame = queued[0];
  if (frame === undefined) return;
  queued = queued.slice(1);
  frame.run();
};

export const gestureEnds = () => {
  batch.cancel();
  cancelled = true;
};

export const atMostOneRunWaits = () => queued.length <= 1;

export const cancelledRunNeverDraws = () => !cancelled || queued.length === 0;

export const lastInputIsDrawn = () => cancelled || queued.length > 0 || drawn === seen;
