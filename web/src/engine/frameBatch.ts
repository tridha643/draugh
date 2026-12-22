export interface FrameClock {
  readonly request: (run: () => void) => number;
  readonly cancel: (handle: number) => void;
}

export interface FrameBatch {
  readonly schedule: () => void;
  readonly cancel: () => void;
}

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
