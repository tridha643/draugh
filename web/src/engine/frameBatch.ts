/** `requestAnimationFrame` / `cancelAnimationFrame`, injectable so tests step frames by hand. */
export interface FrameClock {
  readonly request: (run: () => void) => number;
  readonly cancel: (handle: number) => void;
}

export interface FrameBatch {
  /** Queue one run for the next frame; further calls before that frame join it. */
  readonly schedule: () => void;
  /** Drop a queued run. */
  readonly cancel: () => void;
}

/**
 * Coalesces a burst of high-frequency input (120 Hz trackpad wheel events arrive several per frame) into at most
 * one `run` per animation frame. The caller folds each event into its own state; `run` publishes the latest.
 */
export function createFrameBatch(clock: FrameClock, run: () => void): FrameBatch {
  let handle: number | null = null;
  return {
    schedule: () => {
      if (handle !== null) return;
      handle = clock.request(() => {
        handle = null;
        run();
      });
    },
    cancel: () => {
      if (handle === null) return;
      clock.cancel(handle);
      handle = null;
    },
  };
}
