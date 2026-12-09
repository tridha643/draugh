/**
 * The camera zoom as it is painted this frame, ahead of the React `camera` state that only commits once the camera
 * settles. Screen-constant chrome (rigging handles, hairlines, snap guides) subscribes so it stays the same size on
 * screen through a pinch or wheel zoom instead of scaling with the world and popping back on settle.
 */
export interface LiveZoom {
  readonly get: () => number;
  /** Publish the painted zoom; listeners run only when it changed. */
  readonly set: (z: number) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createLiveZoom(initial: number): LiveZoom {
  let z = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => z,
    set: (next) => {
      if (next === z || !(next > 0)) return;
      z = next;
      for (const l of listeners) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
